# Search Engine Aggregator

A modern, privacy-focused search engine that aggregates results from multiple sources, providing both commercial and non-commercial search results side-by-side.

## Features

- **Multi-Source Search**: Exa first, then Brave, Marginalia, and Wiby
- **Dual Column Layout**: Desktop view shows commercial and non-commercial results side-by-side
- **Responsive Design**: Merged interleaved view on mobile devices
- **Image Search**: Brave image search with slider and preview
- **Knowledge Panel**: Wikipedia infobox with entity information and external links
- **DDG Bang Support**: DuckDuckGo-style bang syntax (e.g., `!g`, `!yt`) redirects to unduck.link
- **AI Answer**: Groq-powered streaming answers (optional API key)
- **Infinite Scroll**: Automatic pagination for seamless browsing
- **Dark Theme**: Modern, minimal dark interface

## Tech Stack

- **Frontend**: TypeScript (Vite), HTML, CSS — sources in `src/`, bundles in `public/`
- **Hosting**: [Vercel](https://vercel.com/) — static files plus Edge routes under `api/` (`vercel.json` for build and headers)
- **Tests**: Vitest + jsdom (`npm test`)
- **APIs**:
  - [Exa Search API](https://exa.ai/docs/reference/search) (`EXA_SPEED`: normal → `auto`, or `fast` / `instant`)
  - [Brave Search API](https://brave.com/search/api/)
  - [Marginalia Search API](https://about.marginalia-search.com/article/api/) (`api2.marginalia-search.com`)
  - [Wikipedia API](https://www.mediawiki.org/wiki/API:Main_page)

## Setup

### Prerequisites

- Node.js 22+ (npm for install/build/test)
- Exa API key ([dashboard.exa.ai](https://dashboard.exa.ai))
- Brave Search API key ([Get one here](https://brave.com/search/api/))

### Installation

1. Clone this repository:

```bash
git clone <repository-url>
cd Search
```

2. Install dependencies and build the client:

```bash
npm install
npm run build
```

This writes `early-fetch-entry.js`, `script.js`, and `style.css` under `public/`. Vercel runs the same steps via `vercel.json`.

3. Deploy to Vercel:
   - Import the repo in the Vercel dashboard (or use `vercel link` / `vercel deploy`)
   - Set environment variables (see below)

## Project Structure

```
.
├── index.html              # Main HTML file (copied into public/ on build)
├── public/                 # Vercel output (built JS/CSS + static assets)
├── api/
│   ├── search.ts           # Vercel Edge — GET /api/search
│   ├── ai.ts               # Vercel Edge — POST /api/ai
│   └── lib/                # Shared Edge handler logic (see top-level lib/)
├── src/                    # Client TypeScript + style.css
├── scripts/
│   └── build.ts            # Vite IIFE builds + asset sync → public/
├── vite.config.ts          # Vite + Vitest (jsdom)
├── vercel.json             # Vercel build + headers
└── README.md
```

## Configuration

### Vercel environment variables

Set these in **Project → Settings → Environment Variables** so `/api/search` and `/api/ai` work:

| Variable | Purpose |
| -------- | ------- |
| `EXA_API_KEY` | Exa web search (first request) |
| `EXA_SPEED` | Exa latency preset: `normal` (default, maps to API `auto`), `fast`, or `instant` |
| `BRAVE_API_KEY` | Brave web + image search |
| `MARGINALIA_API_KEY` | [Marginalia Search API v2](https://about.marginalia-search.com/article/api/) (`API-Key` header). If unset, the handler falls back to the sample key `public` (shared rate limit). |
| `GROQ_API_KEY` | Optional streaming AI answers |

`vercel.json` configures install/build commands, output directory, security headers, and cache headers for static assets.

## Usage

### Search Syntax

- **Regular search**: Just type your query and press Enter
- **DDG Bangs**: Use `!g`, `!yt`, `!w` etc. at the start or end of your query
  - Example: `!g javascript tutorial` or `javascript tutorial !g`
- **Keyboard shortcuts**:
  - `/` - Focus search input
  - `Esc` - Close image preview
  - Arrow keys - Navigate images in preview mode

### Result Sources

- **Commercial**: Exa first (page 1), then Brave from the second request
- **Non-commercial**: Marginalia and Wiby from the second request

Fetch order: `/api/search?source=exa`, then one unscoped `/api/search` for Brave + Marginalia + Wiby. Images and infobox start after Exa settles.

## Development

### Local Development

1. Install dependencies and build the client (or use `npm run watch` to rebuild on save):

```bash
npm install
npm run build
```

2. Serve `public/` with any static server (e.g. `npx serve public`) and open `index.html`. Same-origin `/api/*` routes require `vercel dev` or a deployed preview.

Use `npm run typecheck` for TypeScript-only checks. Use `npm run watch` to rebuild client bundles when editing `src/`. Use `npm test` / `npm run test:watch` for Vitest. Use `npm run check` to run typecheck + lint + tests (also runs via Husky on `git commit`).

### Code Structure

- **UI** (`src/script.ts` → `public/script.js`): DOM, search state, infinite scroll, image previews
- **Search + AI** (`api/search.ts`, `api/ai.ts`, `lib/search-route.ts`): Vercel Edge handlers for same-origin `/api` paths
- **Styles** (`src/style.css` → `public/style.css`)

## API Endpoints (in-bundle)

The app issues `fetch()` calls to same-origin paths handled by Vercel Edge:

### `/api/search`

**Query Parameters:**

- `q` (required) - Search query
- `page` (optional) - Page number (default: 1)
- `source` (optional) - Filter by source: `exa`, `brave`, `marginalia`, `wiby`, `images`, `infobox` (omit for Brave + Marginalia + Wiby together)
- `imageSource` (optional) - For image search: `brave` (default)

**Example:**

```
GET /api/search?q=javascript&page=1&source=exa
```

## Browser Support

- Modern browsers (Chrome, Firefox, Safari, Edge)
- Mobile browsers (iOS Safari, Chrome Mobile)

## Privacy

- No tracking or analytics
- No cookies
- Search queries are sent from the browser to the Edge handler, which calls third-party search APIs
- Optional response caching (Cache Storage / CDN headers for repeat queries)

## Third-Party Services

### Marginalia Search

The Edge handler calls [`api2.marginalia-search.com`](https://about.marginalia-search.com/article/api/) with the `API-Key` header (from `MARGINALIA_API_KEY`, or the documented sample key `public` if unset). Response data is licensed [CC-BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) per Marginalia.

### unduck.link

This project redirects DDG bang queries to [unduck.link](https://unduck.link). This is a client-side redirect, so no API calls are made from your server.

## Legal & Ethical Considerations

- **Attribution**: All search sources are labeled in the UI
- **Terms of Service**: Comply with Exa, Brave, and Marginalia terms
- **Rate Limiting**: Use caching where appropriate

## License

This project is open source. Feel free to use, modify, and distribute as needed.

## Acknowledgments

- [Exa](https://exa.ai/) - Search API
- [Brave Search](https://brave.com/search/) - Search API
- [Marginalia Search](https://search.marginalia.nu/) - Non-commercial search
- [Wikipedia](https://www.wikipedia.org/) - Knowledge panel data
- [Vercel](https://vercel.com/) - Hosting

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.
