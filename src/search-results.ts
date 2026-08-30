import type {
    MergedItem,
    SearchApiResponse,
    SearchDeps,
    SearchResult,
    SearchResultsElements,
    SourcePayload,
    SourceState,
} from './types';
import { redirectToGoogleSearch } from './query-bangs';
import { asRecord, isRecord, readArray, readBoolean, readString } from './unknown';

type Page1Source = 'exa' | 'rest';
type FetchSource = 'exa' | 'brave' | 'marginalia' | 'wiby';

function isAbortError(error: unknown): boolean {
    return isRecord(error) && readString(error, 'name') === 'AbortError';
}

export function createSearchResultsComponent(elements: SearchResultsElements, deps: SearchDeps) {
    let currentQuery = '';
    let searchSessionId = 0;
    let sessionAbort: AbortController | null = null;
    let exaState: SourceState = emptySourceState();
    let braveState: SourceState = emptySourceState();
    let marginaliaState: SourceState = emptySourceState();
    let wibyState: SourceState = emptySourceState();
    let mergedState = { loading: false };
    let renderedCommercialUrls = new Set<string>();
    let renderedNoncommercialUrls = new Set<string>();
    let renderedMergedUrls = new Set<string>();
    let googleFallbackRedirected = false;
    let page1Settled: Record<Page1Source, boolean> = createPage1Settled();

    function resetPage1Settled() {
        page1Settled = createPage1Settled();
    }

    function abortActiveSession() {
        if (sessionAbort) {
            sessionAbort.abort();
            sessionAbort = null;
        }
    }

    function beginSession(): AbortSignal {
        abortActiveSession();
        sessionAbort = new AbortController();
        return sessionAbort.signal;
    }

    function resetSourceStates() {
        exaState = emptySourceState();
        braveState = emptySourceState();
        marginaliaState = emptySourceState();
        wibyState = emptySourceState();
        mergedState = { loading: false };
        renderedCommercialUrls = new Set();
        renderedNoncommercialUrls = new Set();
        renderedMergedUrls = new Set();
        googleFallbackRedirected = false;
        resetPage1Settled();
    }

    function reset() {
        abortActiveSession();
        searchSessionId += 1;
        currentQuery = '';
        resetSourceStates();
        elements.commercialResults.innerHTML = `<div class="empty-state"><p>Commercial results will appear here</p></div>`;
        elements.noncommercialResults.innerHTML = `<div class="empty-state"><p>Non-commercial results will appear here</p></div>`;
        elements.mergedResults.innerHTML = `<div class="empty-state"><p>Search results will appear here</p></div>`;
        elements.commercialCount.textContent = '';
        elements.noncommercialCount.textContent = '';
    }

    function initInfiniteScroll() {
        const observerOptions: IntersectionObserverInit = { root: null, rootMargin: '100px', threshold: 0 };
        const commercialSentinel = document.createElement('div');
        commercialSentinel.className = 'scroll-sentinel';
        const noncommercialSentinel = document.createElement('div');
        noncommercialSentinel.className = 'scroll-sentinel';
        const mergedSentinel = document.createElement('div');
        mergedSentinel.className = 'scroll-sentinel';

        const commercialObserver = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting && currentQuery && !deps.isMergedView()) void loadMoreCommercial();
            });
        }, observerOptions);
        const noncommercialObserver = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (
                    entry.isIntersecting &&
                    !marginaliaState.loading &&
                    !wibyState.loading &&
                    (marginaliaState.hasMore || wibyState.hasMore) &&
                    currentQuery &&
                    !deps.isMergedView()
                ) {
                    void loadMoreNoncommercial();
                }
            });
        }, observerOptions);
        const mergedObserver = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting && !mergedState.loading && currentQuery && deps.isMergedView()) {
                    void loadMoreMergedResults();
                }
            });
        }, observerOptions);
        window.scrollObservers = { commercialObserver, noncommercialObserver, mergedObserver };
        window.sentinels = { commercialSentinel, noncommercialSentinel, mergedSentinel };
    }

    function applyPayload(state: SourceState, sourceData: SourcePayload | undefined) {
        if (sourceData?.error) {
            state.hasMore = false;
            state.error = sourceData.error;
            return;
        }
        if (!sourceData) return;
        state.hasMore = sourceData.hasMore;
        state.results = [...state.results, ...sourceData.results];
        state.error = null;
    }

    async function fetchSource(
        source: FetchSource,
        query: string,
        page: number,
        sessionId: number,
        signal: AbortSignal
    ) {
        if (sessionId !== searchSessionId || query !== currentQuery) return;
        const state = getState(source);
        state.loading = true;
        try {
            let response: Response;
            const fetchInit = { signal };
            if (page === 1 && source === 'exa') {
                const early = await deps.takeEarlyFetch('exa', query);
                response =
                    early ??
                    (await deps.apiFetch(
                        `/api/search?q=${encodeURIComponent(query)}&page=${page}&source=exa`,
                        fetchInit
                    ));
            } else {
                response = await deps.apiFetch(
                    `/api/search?q=${encodeURIComponent(query)}&page=${page}&source=${source}`,
                    fetchInit
                );
            }
            if (!response.ok) throw new Error(`Search failed: ${response.status}`);
            const raw: unknown = await response.json();
            const data = parseSearchApiResponse(raw);
            if (sessionId !== searchSessionId || query !== currentQuery) return;
            applyPayload(state, data[source]);
        } catch (error) {
            if (isAbortError(error)) return;
            state.hasMore = false;
            state.error = error instanceof Error ? error.message : String(error);
        } finally {
            if (sessionId === searchSessionId && query === currentQuery) state.loading = false;
        }

        if (sessionId !== searchSessionId || query !== currentQuery) return;
        if (page === 1 && source === 'exa') {
            page1Settled.exa = true;
            updatePage1Views();
            return;
        }
        if (source === 'marginalia' || source === 'wiby') renderNoncommercialResults();
        else {
            renderCommercialResults();
            if (!deps.isMergedView() && (marginaliaState.results.length > 0 || wibyState.results.length > 0))
                renderNoncommercialResults();
        }
        if (deps.isMergedView()) {
            renderMergedResults();
        }
    }

    async function fetchRest(query: string, sessionId: number, signal: AbortSignal) {
        if (sessionId !== searchSessionId || query !== currentQuery) return;
        braveState.loading = true;
        marginaliaState.loading = true;
        wibyState.loading = true;
        try {
            const response = await deps.apiFetch(`/api/search?q=${encodeURIComponent(query)}&page=1`, { signal });
            if (!response.ok) throw new Error(`Search failed: ${response.status}`);
            const raw: unknown = await response.json();
            const data = parseSearchApiResponse(raw);
            if (sessionId !== searchSessionId || query !== currentQuery) return;
            applyPayload(braveState, data.brave);
            applyPayload(marginaliaState, data.marginalia);
            applyPayload(wibyState, data.wiby);
        } catch (error) {
            if (isAbortError(error)) return;
            const errMsg = error instanceof Error ? error.message : String(error);
            for (const state of [braveState, marginaliaState, wibyState]) {
                state.hasMore = false;
                state.error = errMsg;
            }
        } finally {
            if (sessionId === searchSessionId && query === currentQuery) {
                braveState.loading = false;
                marginaliaState.loading = false;
                wibyState.loading = false;
            }
        }

        if (sessionId !== searchSessionId || query !== currentQuery) return;
        page1Settled.rest = true;
        maybeRedirectToGoogleFallback(query, sessionId);
        updatePage1Views();
    }

    async function startSearch(query: string): Promise<boolean> {
        currentQuery = query;
        searchSessionId += 1;
        const sessionId = searchSessionId;
        const signal = beginSession();
        resetSourceStates();
        showLoading(elements.commercialResults);
        showLoading(elements.noncommercialResults);
        showLoading(elements.mergedResults);
        elements.commercialCount.textContent = '';
        elements.noncommercialCount.textContent = '';
        await fetchSource('exa', query, 1, sessionId, signal);
        const stillCurrent = sessionId === searchSessionId && query === currentQuery;
        if (stillCurrent) void fetchRest(query, sessionId, signal);
        return stillCurrent;
    }

    function updatePage1Views() {
        if (deps.isMergedView()) {
            updateMergedPage1();
            return;
        }
        updateCommercialPage1();
        updateNoncommercialPage1();
    }

    function updateCommercialPage1() {
        if (!page1Settled.exa) return;
        if (!page1Settled.rest) {
            renderCommercialExaPartial();
            return;
        }
        renderCommercialResults();
    }

    function updateNoncommercialPage1() {
        if (!page1Settled.rest) return;
        renderNoncommercialResults();
    }

    function updateMergedPage1() {
        if (!page1Settled.exa) return;
        if (!page1Settled.rest) {
            renderMergedExaPartial();
            return;
        }
        renderMergedResults();
    }

    function renderCommercialExaPartial() {
        const exaResults = deduplicateResults(exaState.results);
        if (exaResults.length === 0) {
            showLoading(elements.commercialResults);
            elements.commercialCount.textContent = '';
            return;
        }
        elements.commercialResults.innerHTML =
            exaResults.map((result, index) => renderStandardResultArticle(result, index, 'exa', 'Exa')).join('') +
            generateSkeletonHTML(3);
        applyNoAnimateToRenderedItems(elements.commercialResults, renderedCommercialUrls);
        attachPrefetchListeners(elements.commercialResults);
        updateCount(elements.commercialCount, exaResults.length, true);
    }

    function renderMergedExaPartial() {
        const exaResults = deduplicateResults(exaState.results);
        if (exaResults.length === 0) {
            showLoading(elements.mergedResults);
            return;
        }
        elements.mergedResults.innerHTML =
            exaResults
                .map((result, index) =>
                    renderStandardResultArticle(result, index, 'commercial', 'Exa', 'result-source')
                )
                .join('') + generateSkeletonHTML(3);
        applyNoAnimateToRenderedItems(elements.mergedResults, renderedMergedUrls);
        attachPrefetchListeners(elements.mergedResults);
    }

    function maybeRedirectToGoogleFallback(query: string, sessionId: number): boolean {
        if (googleFallbackRedirected) return false;
        if (sessionId !== searchSessionId || query !== currentQuery) return false;
        if (!page1Settled.exa || !page1Settled.rest) return false;
        if (exaState.loading || braveState.loading) return false;
        if (exaState.results.length > 0 || braveState.results.length > 0) return false;
        if (!exaState.error || !braveState.error) return false;

        googleFallbackRedirected = true;
        redirectToGoogleSearch(query);
        return true;
    }

    function forceRenderMergedIfNeeded() {
        if (!deps.isMergedView() || !currentQuery) return;
        if (!page1Settled.exa) return;
        if (!page1Settled.rest) {
            renderMergedExaPartial();
            return;
        }
        renderMergedResults();
    }

    function getCurrentQuery() {
        return currentQuery;
    }

    async function loadMoreCommercial() {
        const braveNeedsMore = braveState.hasMore && !braveState.loading;
        if (!braveNeedsMore) return;
        if (!sessionAbort) return;
        const signal = sessionAbort.signal;
        showLoadingMore(elements.commercialResults);
        braveState.page += 1;
        await fetchSource('brave', currentQuery, braveState.page, searchSessionId, signal);
        removeLoadingMore(elements.commercialResults);
    }

    async function loadMoreNoncommercial() {
        if (marginaliaState.loading || wibyState.loading) return;
        if (!marginaliaState.hasMore && !wibyState.hasMore) return;
        if (!sessionAbort) return;
        const signal = sessionAbort.signal;
        showLoadingMore(elements.noncommercialResults);
        const promises: Promise<void>[] = [];
        if (marginaliaState.hasMore && !marginaliaState.loading) {
            marginaliaState.page += 1;
            promises.push(fetchSource('marginalia', currentQuery, marginaliaState.page, searchSessionId, signal));
        }
        if (wibyState.hasMore && !wibyState.loading) {
            wibyState.page += 1;
            promises.push(fetchSource('wiby', currentQuery, wibyState.page, searchSessionId, signal));
        }
        await Promise.all(promises);
        removeLoadingMore(elements.noncommercialResults);
    }

    async function loadMoreMergedResults() {
        const braveNeedsMore = braveState.hasMore && !braveState.loading;
        const marginaliaNeedsMore = marginaliaState.hasMore && !marginaliaState.loading;
        const wibyNeedsMore = wibyState.hasMore && !wibyState.loading;
        if (!braveNeedsMore && !marginaliaNeedsMore && !wibyNeedsMore) return;
        if (!sessionAbort) return;
        const signal = sessionAbort.signal;
        mergedState.loading = true;
        showLoadingMore(elements.mergedResults);
        const promises: Promise<void>[] = [];
        if (braveNeedsMore) {
            braveState.page += 1;
            promises.push(fetchSource('brave', currentQuery, braveState.page, searchSessionId, signal));
        }
        if (marginaliaNeedsMore) {
            marginaliaState.page += 1;
            promises.push(fetchSource('marginalia', currentQuery, marginaliaState.page, searchSessionId, signal));
        }
        if (wibyNeedsMore) {
            wibyState.page += 1;
            promises.push(fetchSource('wiby', currentQuery, wibyState.page, searchSessionId, signal));
        }
        await Promise.all(promises);
        removeLoadingMore(elements.mergedResults);
        mergedState.loading = false;
    }

    function renderCommercialResults() {
        const interleaved = deduplicateResults([...exaState.results, ...braveState.results]);
        const anyLoading = braveState.loading || exaState.loading;
        if (interleaved.length === 0) {
            if (!anyLoading) {
                elements.commercialResults.innerHTML =
                    exaState.error && braveState.error
                        ? `<div class="error-state"><span class="error-icon">⚠</span><span class="error-message">Something went wrong</span></div>`
                        : `<div class="empty-state"><p>No results found</p></div>`;
            }
            return;
        }
        elements.commercialResults.innerHTML = interleaved
            .map((result, index) => {
                const dataSource = result.source === 'exa' ? 'exa' : 'brave';
                const label = dataSource === 'exa' ? 'Exa' : 'Brave';
                return renderStandardResultArticle(result, index, dataSource, label);
            })
            .join('');
        applyNoAnimateToRenderedItems(elements.commercialResults, renderedCommercialUrls);
        attachPrefetchListeners(elements.commercialResults);
        const totalResults = exaState.results.length + braveState.results.length;
        const hasMore = braveState.hasMore;
        updateCount(elements.commercialCount, totalResults, hasMore);
        if (hasMore) attachSentinel(elements.commercialResults, 'commercial');
    }

    function renderNoncommercialResults() {
        const combinedRaw = deduplicateResults([...marginaliaState.results, ...wibyState.results]);
        const commercialUrls = collectCommercialUrlKeys();
        const results = combinedRaw.filter((result) => !commercialUrls.has(getDedupeKey(result.url)));
        const anyNcLoading = marginaliaState.loading || wibyState.loading;
        const rawCount = marginaliaState.results.length + wibyState.results.length;
        if (results.length === 0) {
            if (anyNcLoading) return;
            const noData = marginaliaState.results.length === 0 && wibyState.results.length === 0;
            const bothFailed = Boolean(marginaliaState.error && wibyState.error && noData);
            const anyFailed = Boolean(marginaliaState.error || wibyState.error);
            elements.noncommercialResults.innerHTML = bothFailed
                ? `<div class="error-state"><span class="error-icon">⚠</span><span class="error-message">Something went wrong</span></div>`
                : rawCount > 0
                  ? `<div class="empty-state"><p>All results match commercial results</p></div>`
                  : anyFailed
                    ? `<div class="error-state"><span class="error-icon">⚠</span><span class="error-message">Something went wrong</span></div>`
                    : `<div class="empty-state"><p>No results found</p></div>`;
            elements.noncommercialCount.textContent = '';
            return;
        }
        elements.noncommercialResults.innerHTML = results
            .map((result, index) => {
                const dataSource = result.source === 'wiby' ? 'wiby' : 'marginalia';
                const label = result.source === 'wiby' ? 'Wiby' : 'Marginalia';
                return renderStandardResultArticle(result, index, dataSource, label);
            })
            .join('');
        applyNoAnimateToRenderedItems(elements.noncommercialResults, renderedNoncommercialUrls);
        attachPrefetchListeners(elements.noncommercialResults);
        const ncHasMore = marginaliaState.hasMore || wibyState.hasMore;
        updateCount(elements.noncommercialCount, results.length, ncHasMore);
        if (ncHasMore) attachSentinel(elements.noncommercialResults, 'noncommercial');
    }

    function renderMergedResults() {
        const allResults: MergedItem[] = [];
        const seen = new Set<string>();
        pushExaMarginaliaPair(seen, allResults);
        const rest = interleaveArrays(braveState.results, wibyState.results);
        for (const result of rest) {
            const type = result.source === 'wiby' ? 'noncommercial' : 'commercial';
            maybePushMerged(type, result, seen, allResults);
        }
        const anyLoading =
            exaState.loading ||
            braveState.loading ||
            marginaliaState.loading ||
            wibyState.loading;
        const allErrors = Boolean(
            exaState.error && marginaliaState.error && braveState.error && wibyState.error
        );
        if (allResults.length === 0) {
            if (!anyLoading) {
                elements.mergedResults.innerHTML = allErrors
                    ? `<div class="error-state"><span class="error-icon">⚠</span><span class="error-message">Something went wrong</span></div>`
                    : `<div class="empty-state"><p>No results found</p></div>`;
            }
            return;
        }
        elements.mergedResults.innerHTML = allResults
            .map((item, index) => {
                const sourceLabel =
                    item.type === 'commercial'
                        ? item.result.source === 'exa'
                            ? 'Exa'
                            : 'Brave'
                        : item.result.source === 'wiby'
                          ? 'Wiby'
                          : 'Marginalia';
                return renderStandardResultArticle(
                    item.result,
                    index,
                    item.type === 'commercial' ? 'commercial' : 'noncommercial',
                    sourceLabel,
                    'result-source'
                );
            })
            .join('');
        applyNoAnimateToRenderedItems(elements.mergedResults, renderedMergedUrls);
        attachPrefetchListeners(elements.mergedResults);
        if (braveState.hasMore || marginaliaState.hasMore || wibyState.hasMore)
            attachSentinel(elements.mergedResults, 'merged');
    }

    function collectCommercialUrlKeys() {
        const commercialUrls = new Set<string>();
        for (const result of exaState.results) commercialUrls.add(getDedupeKey(result.url));
        for (const result of braveState.results) commercialUrls.add(getDedupeKey(result.url));
        return commercialUrls;
    }

    function pushExaMarginaliaPair(seen: Set<string>, allResults: MergedItem[]) {
        const exaKeys = new Set<string>();
        for (const result of exaState.results) {
            exaKeys.add(getDedupeKey(result.url));
        }
        const maxLen = Math.max(exaState.results.length, marginaliaState.results.length);
        for (let i = 0; i < maxLen; i++) {
            const exaItem = exaState.results[i];
            if (exaItem !== undefined) maybePushMerged('commercial', exaItem, seen, allResults);
            const margItem = marginaliaState.results[i];
            if (margItem === undefined) continue;
            if (exaKeys.has(getDedupeKey(margItem.url))) continue;
            maybePushMerged('noncommercial', margItem, seen, allResults);
        }
    }

    function maybePushMerged(
        type: 'commercial' | 'noncommercial',
        result: SearchResult,
        seen: Set<string>,
        allResults: MergedItem[]
    ) {
        const key = getDedupeKey(result.url);
        if (seen.has(key)) return;
        seen.add(key);
        allResults.push({ type, result, urlKey: key });
    }

    function getState(source: FetchSource): SourceState {
        if (source === 'exa') return exaState;
        if (source === 'brave') return braveState;
        if (source === 'wiby') return wibyState;
        return marginaliaState;
    }

    return {
        reset,
        initInfiniteScroll,
        startSearch,
        forceRenderMergedIfNeeded,
        getCurrentQuery,
    };
}

function emptySourceState(): SourceState {
    return { page: 1, hasMore: true, loading: false, results: [], error: null };
}

function createPage1Settled(): Record<Page1Source, boolean> {
    return { exa: false, rest: false };
}

function interleaveArrays(...arrays: SearchResult[][]): SearchResult[] {
    const result: SearchResult[] = [];
    const maxLen = Math.max(0, ...arrays.map((arr) => arr.length));
    for (let i = 0; i < maxLen; i++) {
        for (const arr of arrays) {
            const item = arr[i];
            if (item !== undefined) result.push(item);
        }
    }
    return result;
}

function deduplicateResults(results: SearchResult[]): SearchResult[] {
    const seen = new Set<string>();
    return results.filter((result) => {
        try {
            const url = new URL(result.url);
            const key = url.hostname + url.pathname.replace(/\/$/, '');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        } catch {
            return true;
        }
    });
}

function getDedupeKey(url: string) {
    try {
        const parsed = new URL(url);
        return parsed.hostname + parsed.pathname.replace(/\/$/, '');
    } catch {
        return url;
    }
}

function getDomain(url: string) {
    try {
        return new URL(url).hostname;
    } catch {
        return url;
    }
}

function getFaviconUrl(url: string) {
    try {
        return `https://www.google.com/s2/favicons?sz=32&domain=${new URL(url).hostname}`;
    } catch {
        return '';
    }
}

function escapeHtml(text: string) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function sanitizeSnippet(html: string) {
    if (!html) return '';
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const allowedTags = ['b', 'strong', 'i', 'em', 'br', 'span', 'mark'];
    function sanitizeNode(node: Node): void {
        for (const child of Array.from(node.childNodes)) {
            if (child instanceof Element) {
                const el = child;
                const tagName = el.tagName.toLowerCase();
                if (!allowedTags.includes(tagName)) {
                    const text = document.createTextNode(el.textContent || '');
                    node.replaceChild(text, child);
                } else {
                    for (const attr of Array.from(el.attributes)) {
                        if (attr.name !== 'class') el.removeAttribute(attr.name);
                    }
                    sanitizeNode(el);
                }
            }
        }
    }
    sanitizeNode(temp);
    return temp.innerHTML.replace(/\s*\.{3}\s*/g, '<span class="snippet-separator">···</span>');
}

function getResultEngine(result: SearchResult, dataSource: string): string {
    const s = result.source;
    if (s === 'exa' || s === 'brave' || s === 'marginalia' || s === 'wiby') return s;
    if (dataSource === 'exa' || dataSource === 'brave' || dataSource === 'marginalia' || dataSource === 'wiby')
        return dataSource;
    return 'exa';
}

function renderStandardResultArticle(
    result: SearchResult,
    index: number,
    dataSource: string,
    sourceLabel: string,
    sourceClassName = 'result-source-tag',
    animate = true
) {
    const faviconUrl = getFaviconUrl(result.url);
    const urlKey = getDedupeKey(result.url);
    const engine = getResultEngine(result, dataSource);
    const animateStyle = animate ? ` style="animation-delay: ${index * 0.02}s"` : '';
    const className = animate ? 'result-item' : 'result-item no-animate';
    return `
        <article class="${className}" data-source="${dataSource}" data-engine="${escapeHtml(engine)}" data-url-key="${escapeHtml(urlKey)}"${animateStyle}>
            <div class="result-url-row">
                <img class="result-favicon" src="${escapeHtml(faviconUrl)}" alt="" loading="lazy" onerror="this.classList.add('error')">
                <div class="result-url">${escapeHtml(result.displayUrl || getDomain(result.url))}</div>
                <div class="${sourceClassName}">${sourceLabel}</div>
            </div>
            <h3 class="result-title"><a href="${escapeHtml(result.url)}">${escapeHtml(result.title)}</a></h3>
            ${result.snippet ? `<p class="result-snippet">${sanitizeSnippet(result.snippet)}</p>` : ''}
        </article>
    `;
}

const prefetchedUrls = new Set<string>();
function prefetchLink(url: string) {
    if (prefetchedUrls.has(url)) return;
    prefetchedUrls.add(url);
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = url;
    document.head.appendChild(link);
}

function attachPrefetchListeners(container: HTMLElement) {
    container.querySelectorAll('.result-title a').forEach((link) => {
        if (!(link instanceof HTMLAnchorElement)) return;
        const a = link;
        const url = a.href;
        a.addEventListener('mousedown', () => prefetchLink(url), { once: true });
        a.addEventListener('touchstart', () => setTimeout(() => prefetchLink(url), 0), { once: true, passive: true });
    });
}

function applyNoAnimateToRenderedItems(container: HTMLElement, renderedUrls: Set<string>) {
    container.querySelectorAll('.result-item').forEach((item) => {
        if (!(item instanceof HTMLElement)) return;
        const el = item;
        const urlKey = el.dataset['urlKey'];
        if (!urlKey) return;
        if (renderedUrls.has(urlKey)) el.classList.add('no-animate');
        else renderedUrls.add(urlKey);
    });
}

function attachSentinel(container: HTMLElement, source: 'commercial' | 'noncommercial' | 'merged') {
    const sentinelKey =
        source === 'commercial' ? 'commercialSentinel' : source === 'noncommercial' ? 'noncommercialSentinel' : 'mergedSentinel';
    const observerKey =
        source === 'commercial' ? 'commercialObserver' : source === 'noncommercial' ? 'noncommercialObserver' : 'mergedObserver';
    const sentinel = window.sentinels?.[sentinelKey];
    const observer = window.scrollObservers?.[observerKey];
    if (!sentinel || !observer) return;
    const existingSentinel = container.querySelector('.scroll-sentinel');
    if (existingSentinel) {
        observer.unobserve(existingSentinel);
        existingSentinel.remove();
    }
    const newSentinel = sentinel.cloneNode(false);
    if (!(newSentinel instanceof HTMLElement)) return;
    container.appendChild(newSentinel);
    observer.observe(newSentinel);
}

function showLoading(container: HTMLElement) {
    container.innerHTML = generateSkeletonHTML(5);
}

function generateSkeletonHTML(count = 5) {
    return Array(count)
        .fill(0)
        .map(
            () => `
        <article class="skeleton-item">
            <div class="skeleton-url-row"><div class="skeleton-favicon"></div><div class="skeleton-url"></div><div class="skeleton-tag"></div></div>
            <div class="skeleton-title"></div>
            <div class="skeleton-snippet"><div class="skeleton-line"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>
        </article>
    `
        )
        .join('');
}

function showLoadingMore(container: HTMLElement) {
    removeLoadingMore(container);
    const loadingEl = document.createElement('div');
    loadingEl.className = 'loading-more';
    loadingEl.innerHTML = `<div class="loading-spinner small"></div><span>Loading more...</span>`;
    container.appendChild(loadingEl);
}

function removeLoadingMore(container: HTMLElement) {
    const loadingEl = container.querySelector('.loading-more');
    if (loadingEl) loadingEl.remove();
}

function updateCount(element: HTMLElement, count: number, hasMore: boolean) {
    element.textContent = hasMore ? `${count}+ results` : `${count} results`;
}

function parseSearchResult(value: unknown): SearchResult | null {
    const record = asRecord(value);
    if (!record) return null;
    const title = readString(record, 'title');
    const url = readString(record, 'url');
    if (!title || !url) return null;
    const result: SearchResult = { title, url };
    const displayUrl = readString(record, 'displayUrl');
    if (displayUrl !== undefined) result.displayUrl = displayUrl;
    const snippet = readString(record, 'snippet');
    if (snippet !== undefined) result.snippet = snippet;
    const source = readString(record, 'source');
    if (source !== undefined) result.source = source;
    return result;
}

function parseSourcePayload(value: unknown): SourcePayload | undefined {
    if (!isRecord(value)) return undefined;
    const resultsRaw = readArray(value, 'results');
    if (!resultsRaw) return undefined;
    const results = resultsRaw.flatMap((r) => {
        const result = parseSearchResult(r);
        return result ? [result] : [];
    });
    const payload: SourcePayload = {
        hasMore: readBoolean(value, 'hasMore') ?? false,
        results,
    };
    const error = readString(value, 'error');
    if (error !== undefined) payload.error = error;
    return payload;
}

const SEARCH_API_KEYS: Array<keyof SearchApiResponse> = ['exa', 'brave', 'marginalia', 'wiby'];

function parseSearchApiResponse(value: unknown): SearchApiResponse {
    if (!isRecord(value)) return {};
    const out: SearchApiResponse = {};
    for (const key of SEARCH_API_KEYS) {
        const payload = parseSourcePayload(value[key]);
        if (payload) out[key] = payload;
    }
    return out;
}
