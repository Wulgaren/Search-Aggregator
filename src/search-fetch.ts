/** Shared fetch for `/api/search` and `/api/ai` (browser → Vercel Edge). */

export async function searchApiFetch(path: string, init?: RequestInit): Promise<Response> {
    const url = new URL(path, window.location.origin);
    return fetch(url.toString(), init);
}
