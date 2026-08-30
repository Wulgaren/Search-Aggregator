import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSearchResultsComponent } from './search-results';
import type { SearchApiResponse, SearchDeps, SearchResult, SearchResultsElements, SourcePayload } from './types';

vi.mock('./query-bangs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./query-bangs')>();
    return {
        ...actual,
        redirectToGoogleSearch: vi.fn(),
    };
});

import { redirectToGoogleSearch } from './query-bangs';

class StubIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] {
        return [];
    }
}

function makeResult(partial: Partial<SearchResult> & Pick<SearchResult, 'url' | 'title'>): SearchResult {
    return {
        snippet: 'A snippet',
        displayUrl: partial.url.replace(/^https?:\/\//, ''),
        ...partial,
    };
}

function sourcePayload(partial: Partial<SourcePayload> = {}): SourcePayload {
    return {
        hasMore: false,
        results: [],
        ...partial,
    };
}

function jsonResponse(body: SearchApiResponse, ok = true, status = ok ? 200 : 500): Response {
    return {
        ok,
        status,
        json: async () => body,
    } as Response;
}

function resultTitles(container: HTMLElement): string[] {
    return [...container.querySelectorAll('.result-title')].map((el) => el.textContent ?? '');
}

function makeElements(): SearchResultsElements {
    return {
        commercialResults: document.createElement('div'),
        noncommercialResults: document.createElement('div'),
        mergedResults: document.createElement('div'),
        commercialCount: document.createElement('span'),
        noncommercialCount: document.createElement('span'),
    };
}

function makeDeps(overrides: Partial<SearchDeps> = {}): SearchDeps {
    return {
        apiFetch: vi.fn(async () => jsonResponse({})),
        takeEarlyFetch: vi.fn(async () => null),
        isMergedView: vi.fn(() => false),
        ...overrides,
    };
}

function sourceFromPath(path: string): string | null {
    return new URL(path, 'https://example.test').searchParams.get('source');
}

function apiFetchBySource(
    handlers: Partial<
        Record<'exa' | 'rest' | 'brave' | 'marginalia' | 'wiby', () => Response | Promise<Response>>
    >
) {
    return vi.fn(async (path: string) => {
        const source = sourceFromPath(path);
        const key = source === null || source === '' ? 'rest' : source;
        const handler = handlers[key as keyof typeof handlers];
        if (!handler) return jsonResponse({});
        return handler();
    });
}

describe('createSearchResultsComponent', () => {
    let elements: SearchResultsElements;
    let deps: SearchDeps;

    beforeEach(() => {
        vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);
        elements = makeElements();
        deps = makeDeps();
        document.body.replaceChildren(
            elements.commercialResults,
            elements.noncommercialResults,
            elements.mergedResults,
            elements.commercialCount,
            elements.noncommercialCount
        );
        vi.mocked(redirectToGoogleSearch).mockClear();
    });

    afterEach(() => {
        vi.clearAllMocks();
        document.body.replaceChildren();
        delete window.scrollObservers;
        delete window.sentinels;
    });

    it('startSearch shows skeleton items in all result containers', () => {
        const never = new Promise<Response>(() => {});
        deps.apiFetch = vi.fn(() => never);
        deps.takeEarlyFetch = vi.fn(async () => null);
        const component = createSearchResultsComponent(elements, deps);

        void component.startSearch('cats');

        expect(elements.commercialResults.querySelectorAll('.skeleton-item')).toHaveLength(5);
        expect(elements.noncommercialResults.querySelectorAll('.skeleton-item')).toHaveLength(5);
        expect(elements.mergedResults.querySelectorAll('.skeleton-item')).toHaveLength(5);
        expect(component.getCurrentQuery()).toBe('cats');
    });

    it('fetches Exa first, then one unscoped rest request', async () => {
        const order: string[] = [];
        deps.apiFetch = vi.fn(async (path: string) => {
            const source = sourceFromPath(path);
            order.push(source ?? 'rest');
            if (source === 'exa') {
                return jsonResponse({
                    exa: sourcePayload({
                        results: [makeResult({ title: 'Exa Hit', url: 'https://exa.example/a', source: 'exa' })],
                    }),
                });
            }
            return jsonResponse({
                brave: sourcePayload({
                    results: [makeResult({ title: 'Brave Hit', url: 'https://brave.example/a', source: 'brave' })],
                }),
                marginalia: sourcePayload({
                    results: [makeResult({ title: 'Marg Hit', url: 'https://marg.example/a', source: 'marginalia' })],
                }),
                wiby: sourcePayload({
                    results: [makeResult({ title: 'Wiby Hit', url: 'https://wiby.example/a', source: 'wiby' })],
                }),
            });
        });
        deps.takeEarlyFetch = vi.fn(async () => null);
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('cats');
        await vi.waitFor(() => {
            expect(elements.commercialResults.querySelector('.result-item')).toBeTruthy();
            expect(elements.noncommercialResults.querySelectorAll('.result-item').length).toBeGreaterThan(0);
        });

        expect(order).toEqual(['exa', 'rest']);
        expect(elements.commercialResults.textContent).toContain('Exa Hit');
        expect(elements.commercialResults.textContent).toContain('Brave Hit');
        expect(elements.noncommercialResults.textContent).toMatch(/Marg Hit|Wiby Hit/);
        expect(resultTitles(elements.commercialResults)[0]).toContain('Exa Hit');
    });

    it('does not start the rest request until Exa settles', async () => {
        let resolveExa!: (value: Response) => void;
        let resolveRest!: (value: Response) => void;
        const exaPromise = new Promise<Response>((resolve) => {
            resolveExa = resolve;
        });
        const restPromise = new Promise<Response>((resolve) => {
            resolveRest = resolve;
        });
        let restStarted = false;
        deps.apiFetch = vi.fn(async (path: string) => {
            const source = sourceFromPath(path);
            if (source === 'exa') return exaPromise;
            restStarted = true;
            return restPromise;
        });
        const component = createSearchResultsComponent(elements, deps);
        void component.startSearch('hold');

        await vi.waitFor(() => {
            expect(vi.mocked(deps.apiFetch).mock.calls.length).toBeGreaterThan(0);
        });
        expect(restStarted).toBe(false);
        expect(elements.noncommercialResults.querySelectorAll('.skeleton-item').length).toBeGreaterThan(0);

        resolveExa(
            jsonResponse({
                exa: sourcePayload({
                    results: [makeResult({ title: 'Exa Hit', url: 'https://exa.example/a', source: 'exa' })],
                }),
            })
        );

        await vi.waitFor(() => {
            expect(restStarted).toBe(true);
            expect(elements.commercialResults.textContent).toContain('Exa Hit');
        });
        expect(elements.commercialResults.querySelectorAll('.skeleton-item').length).toBeGreaterThan(0);

        resolveRest(
            jsonResponse({
                brave: sourcePayload(),
                marginalia: sourcePayload(),
                wiby: sourcePayload(),
            })
        );

        await vi.waitFor(() => {
            expect(elements.commercialResults.querySelectorAll('.skeleton-item')).toHaveLength(0);
        });
    });

    it('uses takeEarlyFetch for page-1 Exa when present', async () => {
        const early = jsonResponse({
            exa: sourcePayload({
                results: [makeResult({ title: 'Early Exa', url: 'https://exa.example/early', source: 'exa' })],
            }),
        });
        deps.takeEarlyFetch = vi.fn(async (key) => (key === 'exa' ? early : null));
        deps.apiFetch = apiFetchBySource({
            rest: () => jsonResponse({ brave: sourcePayload(), marginalia: sourcePayload(), wiby: sourcePayload() }),
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('early');
        await vi.waitFor(() => {
            expect(elements.commercialResults.textContent).toContain('Early Exa');
        });

        expect(deps.takeEarlyFetch).toHaveBeenCalledWith('exa', 'early');
        const exaApiCalls = vi
            .mocked(deps.apiFetch)
            .mock.calls.filter(([path]) => String(path).includes('source=exa'));
        expect(exaApiCalls).toHaveLength(0);
        expect(vi.mocked(deps.apiFetch).mock.calls.some(([path]) => !sourceFromPath(String(path)))).toBe(true);
    });

    it('paints Exa first then waits for rest before Brave', async () => {
        let resolveRest!: (value: Response) => void;
        const restPromise = new Promise<Response>((resolve) => {
            resolveRest = resolve;
        });
        deps.apiFetch = apiFetchBySource({
            exa: () =>
                jsonResponse({
                    exa: sourcePayload({
                        results: [makeResult({ title: 'Exa Hit', url: 'https://exa.example/a', source: 'exa' })],
                    }),
                }),
            rest: () => restPromise,
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        void component.startSearch('gate');

        await vi.waitFor(() => {
            expect(elements.commercialResults.textContent).toContain('Exa Hit');
        });
        expect(elements.commercialResults.querySelectorAll('.skeleton-item').length).toBeGreaterThan(0);
        expect(elements.commercialResults.textContent).not.toContain('Brave Hit');
        expect(elements.noncommercialResults.querySelectorAll('.skeleton-item').length).toBeGreaterThan(0);

        resolveRest(
            jsonResponse({
                brave: sourcePayload({
                    results: [makeResult({ title: 'Brave Hit', url: 'https://brave.example/a', source: 'brave' })],
                }),
                marginalia: sourcePayload(),
                wiby: sourcePayload(),
            })
        );

        await vi.waitFor(() => {
            expect(elements.commercialResults.textContent).toContain('Brave Hit');
        });
        expect(elements.commercialResults.querySelectorAll('.skeleton-item')).toHaveLength(0);
        expect(resultTitles(elements.commercialResults)).toEqual(['Exa Hit', 'Brave Hit']);
    });

    it('holds noncommercial until the rest request settles', async () => {
        let resolveRest!: (value: Response) => void;
        const restPromise = new Promise<Response>((resolve) => {
            resolveRest = resolve;
        });
        deps.apiFetch = apiFetchBySource({
            exa: () =>
                jsonResponse({
                    exa: sourcePayload({
                        results: [makeResult({ title: 'Exa Hit', url: 'https://exa.example/a', source: 'exa' })],
                    }),
                }),
            rest: () => restPromise,
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        void component.startSearch('gate');

        await vi.waitFor(() => {
            expect(elements.commercialResults.textContent).toContain('Exa Hit');
        });
        expect(elements.noncommercialResults.textContent).not.toContain('Marg Hit');
        expect(elements.noncommercialResults.querySelectorAll('.skeleton-item').length).toBeGreaterThan(0);

        resolveRest(
            jsonResponse({
                brave: sourcePayload(),
                marginalia: sourcePayload({
                    results: [makeResult({ title: 'Marg Hit', url: 'https://marg.example/a', source: 'marginalia' })],
                }),
                wiby: sourcePayload(),
            })
        );

        await vi.waitFor(() => {
            expect(elements.noncommercialResults.textContent).toContain('Marg Hit');
        });
        expect(elements.noncommercialResults.querySelectorAll('.skeleton-item')).toHaveLength(0);
    });

    it('appends Wiby under Marginalia instead of zipping them', async () => {
        deps.apiFetch = apiFetchBySource({
            exa: () => jsonResponse({ exa: sourcePayload() }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload(),
                    marginalia: sourcePayload({
                        results: [
                            makeResult({ title: 'Marg 1', url: 'https://marg.example/1', source: 'marginalia' }),
                            makeResult({ title: 'Marg 2', url: 'https://marg.example/2', source: 'marginalia' }),
                        ],
                    }),
                    wiby: sourcePayload({
                        results: [
                            makeResult({ title: 'Wiby 1', url: 'https://wiby.example/1', source: 'wiby' }),
                            makeResult({ title: 'Wiby 2', url: 'https://wiby.example/2', source: 'wiby' }),
                        ],
                    }),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('append');
        await vi.waitFor(() => {
            expect(resultTitles(elements.noncommercialResults)).toEqual(['Marg 1', 'Marg 2', 'Wiby 1', 'Wiby 2']);
        });
    });

    it('entwines Exa and Marginalia on merged view then zips the rest underneath', async () => {
        deps.isMergedView = vi.fn(() => true);
        let resolveRest!: (value: Response) => void;
        const restPromise = new Promise<Response>((resolve) => {
            resolveRest = resolve;
        });
        deps.apiFetch = apiFetchBySource({
            exa: () =>
                jsonResponse({
                    exa: sourcePayload({
                        results: [
                            makeResult({ title: 'E1', url: 'https://exa.example/1', source: 'exa' }),
                            makeResult({ title: 'E2', url: 'https://exa.example/2', source: 'exa' }),
                        ],
                    }),
                }),
            rest: () => restPromise,
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        void component.startSearch('braid');

        await vi.waitFor(() => {
            expect(resultTitles(elements.mergedResults)).toEqual(['E1', 'E2']);
        });
        expect(elements.mergedResults.querySelectorAll('.skeleton-item').length).toBeGreaterThan(0);

        resolveRest(
            jsonResponse({
                brave: sourcePayload({
                    results: [
                        makeResult({ title: 'B1', url: 'https://brave.example/1', source: 'brave' }),
                        makeResult({ title: 'B2', url: 'https://brave.example/2', source: 'brave' }),
                    ],
                }),
                marginalia: sourcePayload({
                    results: [
                        makeResult({ title: 'M1', url: 'https://marg.example/1', source: 'marginalia' }),
                        makeResult({ title: 'M2', url: 'https://marg.example/2', source: 'marginalia' }),
                    ],
                }),
                wiby: sourcePayload({
                    results: [
                        makeResult({ title: 'W1', url: 'https://wiby.example/1', source: 'wiby' }),
                        makeResult({ title: 'W2', url: 'https://wiby.example/2', source: 'wiby' }),
                    ],
                }),
            })
        );

        await vi.waitFor(() => {
            expect(resultTitles(elements.mergedResults)).toEqual(['E1', 'M1', 'E2', 'M2', 'B1', 'W1', 'B2', 'W2']);
        });
        expect(elements.mergedResults.querySelectorAll('.skeleton-item')).toHaveLength(0);
    });

    it('lets Exa win URL duplicates in the merged Exa/Marginalia braid', async () => {
        deps.isMergedView = vi.fn(() => true);
        deps.apiFetch = apiFetchBySource({
            exa: () =>
                jsonResponse({
                    exa: sourcePayload({
                        results: [
                            makeResult({ title: 'Exa Dup', url: 'https://dup.example/x', source: 'exa' }),
                            makeResult({ title: 'E2', url: 'https://exa.example/2', source: 'exa' }),
                        ],
                    }),
                }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload(),
                    marginalia: sourcePayload({
                        results: [
                            makeResult({ title: 'Marg Dup', url: 'https://dup.example/x', source: 'marginalia' }),
                            makeResult({ title: 'M2', url: 'https://marg.example/2', source: 'marginalia' }),
                        ],
                    }),
                    wiby: sourcePayload(),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('dup');
        await vi.waitFor(() => {
            expect(resultTitles(elements.mergedResults)).toEqual(['Exa Dup', 'E2', 'M2']);
        });
        expect(elements.mergedResults.textContent).not.toContain('Marg Dup');
    });

    it('shows commercial error-state when exa and brave both fail', async () => {
        deps.apiFetch = apiFetchBySource({
            exa: () => jsonResponse({ exa: sourcePayload({ error: 'exa down', hasMore: false }) }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload({ error: 'brave down', hasMore: false }),
                    marginalia: sourcePayload(),
                    wiby: sourcePayload(),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('fail');
        await vi.waitFor(() => {
            expect(elements.commercialResults.querySelector('.error-state')).toBeTruthy();
        });
        expect(elements.commercialResults.textContent).toContain('Something went wrong');
    });

    it('shows commercial empty-state when sources return no results', async () => {
        deps.apiFetch = apiFetchBySource({
            exa: () => jsonResponse({ exa: sourcePayload() }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload(),
                    marginalia: sourcePayload(),
                    wiby: sourcePayload(),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);

        await component.startSearch('empty');
        await vi.waitFor(() => {
            expect(elements.commercialResults.querySelector('.empty-state')).toBeTruthy();
        });
        expect(elements.commercialResults.textContent).toContain('No results found');
    });

    it('shows noncommercial error-state when marginalia and wiby both fail', async () => {
        deps.apiFetch = apiFetchBySource({
            exa: () => jsonResponse({ exa: sourcePayload() }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload(),
                    marginalia: sourcePayload({ error: 'marg fail', hasMore: false }),
                    wiby: sourcePayload({ error: 'wiby fail', hasMore: false }),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);

        await component.startSearch('nc-fail');
        await vi.waitFor(() => {
            expect(elements.noncommercialResults.querySelector('.error-state')).toBeTruthy();
        });
        expect(elements.noncommercialResults.textContent).toContain('Something went wrong');
    });

    it('shows noncommercial empty-state when both return no results', async () => {
        deps.apiFetch = apiFetchBySource({
            exa: () => jsonResponse({ exa: sourcePayload() }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload(),
                    marginalia: sourcePayload(),
                    wiby: sourcePayload(),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);

        await component.startSearch('nc-empty');
        await vi.waitFor(() => {
            expect(elements.noncommercialResults.querySelector('.empty-state')).toBeTruthy();
        });
        expect(elements.noncommercialResults.textContent).toContain('No results found');
    });

    it('aborts in-flight page-1 fetches when a new search starts', async () => {
        const abortErrors: AbortSignal[] = [];
        deps.apiFetch = vi.fn((_path: string, init?: RequestInit) => {
            const signal = init?.signal;
            if (signal) abortErrors.push(signal);
            return new Promise<Response>((_resolve, reject) => {
                if (signal?.aborted) {
                    reject(new DOMException('Aborted', 'AbortError'));
                    return;
                }
                signal?.addEventListener('abort', () => {
                    reject(new DOMException('Aborted', 'AbortError'));
                });
            });
        });
        deps.takeEarlyFetch = vi.fn(async () => null);
        const component = createSearchResultsComponent(elements, deps);

        void component.startSearch('first');
        void component.startSearch('second');

        await vi.waitFor(() => {
            expect(abortErrors.some((signal) => signal.aborted)).toBe(true);
        });
    });

    it('reset clears query and restores placeholder empty-states', async () => {
        deps.apiFetch = apiFetchBySource({
            exa: () =>
                jsonResponse({
                    exa: sourcePayload({
                        results: [makeResult({ title: 'Keep', url: 'https://exa.example/k', source: 'exa' })],
                    }),
                }),
            rest: () => jsonResponse({ brave: sourcePayload(), marginalia: sourcePayload(), wiby: sourcePayload() }),
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('keep');
        await vi.waitFor(() => {
            expect(elements.commercialResults.textContent).toContain('Keep');
        });
        elements.commercialCount.textContent = '1 results';
        elements.noncommercialCount.textContent = '0 results';

        component.reset();

        expect(component.getCurrentQuery()).toBe('');
        expect(elements.commercialResults.querySelector('.empty-state')?.textContent).toContain(
            'Commercial results will appear here'
        );
        expect(elements.noncommercialResults.querySelector('.empty-state')?.textContent).toContain(
            'Non-commercial results will appear here'
        );
        expect(elements.mergedResults.querySelector('.empty-state')?.textContent).toContain(
            'Search results will appear here'
        );
        expect(elements.commercialCount.textContent).toBe('');
        expect(elements.noncommercialCount.textContent).toBe('');
    });

    it('renders merged results when isMergedView is true', async () => {
        deps.isMergedView = vi.fn(() => true);
        deps.apiFetch = apiFetchBySource({
            exa: () =>
                jsonResponse({
                    exa: sourcePayload({
                        results: [makeResult({ title: 'Exa M', url: 'https://exa.example/m', source: 'exa' })],
                    }),
                }),
            rest: () =>
                jsonResponse({
                    brave: sourcePayload({
                        results: [makeResult({ title: 'Brave M', url: 'https://brave.example/m', source: 'brave' })],
                    }),
                    marginalia: sourcePayload({
                        results: [makeResult({ title: 'Marg M', url: 'https://marg.example/m', source: 'marginalia' })],
                    }),
                    wiby: sourcePayload(),
                }),
        });
        const component = createSearchResultsComponent(elements, deps);
        component.initInfiniteScroll();

        await component.startSearch('merge');
        await vi.waitFor(() => {
            expect(elements.mergedResults.querySelectorAll('.result-item').length).toBeGreaterThanOrEqual(2);
        });
        expect(resultTitles(elements.mergedResults)).toEqual(['Exa M', 'Marg M', 'Brave M']);
    });

    it('network failure on commercial sources yields error-state', async () => {
        deps.apiFetch = vi.fn(async (path: string) => {
            const source = sourceFromPath(path);
            if (source === 'exa' || source === null) {
                throw new Error('network down');
            }
            return jsonResponse({});
        });
        deps.takeEarlyFetch = vi.fn(async () => null);
        const component = createSearchResultsComponent(elements, deps);

        await component.startSearch('net');
        await vi.waitFor(() => {
            expect(elements.commercialResults.querySelector('.error-state')).toBeTruthy();
        });
    });
});
