import { resolveQueryForBangHandling, redirectForBang } from './query-bangs';
import { searchApiFetch } from './search-fetch';
import type { EarlyFetchState } from './types';
import { detectUtilityIntent } from './utility-intent';
import { buildUtilityEarlyFetchPath } from './utility-early-path';

/**
 * Starts `?q=` fetches ASAP (wired from HTML before deferred `script.js`).
 * Web search: Exa only. Marginalia/Brave/Wiby/images/infobox wait for the second wave
 * after Exa settles in `startSearch`.
 * Utility intents skip web search early fetches (search is opt-in via UI).
 */
export function bootstrapEarlyFetch(): void {
    const q = new URLSearchParams(window.location.search).get('q');
    if (!q) return;
    const resolved = resolveQueryForBangHandling(q);
    if (resolved.kind === 'redirect') {
        redirectForBang(resolved.q);
        return;
    }
    const searchQ = resolved.q;
    if (!searchQ.trim()) return;

    const intent = detectUtilityIntent(searchQ);
    if (intent) {
        const early: EarlyFetchState = { query: searchQ };
        const utilityPath = buildUtilityEarlyFetchPath(intent);
        if (utilityPath) {
            early.utility = searchApiFetch(utilityPath);
        }
        window.__earlyFetch = early;
        return;
    }

    window.__earlyFetch = {
        query: searchQ,
        exa: searchApiFetch(`/api/search?q=${encodeURIComponent(searchQ)}&page=1&source=exa`),
    };
}
