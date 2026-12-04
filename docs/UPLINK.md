# Uplink

The site reads its Search & sharing settings from [Uplink](https://www.uplinkcms.com)
(workspace "TerrenceXtract"). Nothing a visitor sees on the page comes from
Uplink: the look and the music videos are all in `public/`.

Uplink's installer is written for Next.js. This site is plain HTML, so its files
are adapted into Vercel Functions:

| File | What it does |
|---|---|
| `middleware.js` | Sends `/` to `api/page.mjs` (Vercel serves `public/index.html` before any rewrite otherwise). |
| `api/page.mjs` | `public/index.html` unchanged, with the home page's title, description, share cards, canonical link, JSON-LD and search engine verification from Uplink written into `<head>`. If Uplink can't be reached it serves the file untouched. |
| `api/seo-files.mjs` | `/robots.txt`, `/sitemap.xml`, `/llms.txt` and `/llms/<page>.md`, built by Uplink. |
| `api/media.mjs` | `/api/media/<id>`: Uplink images from the site's own address (used for the share image). |
| `api/revalidate.mjs` | Uplink's webhook. Expires the cached pages on Vercel's CDN when something changes in Uplink. |
| `api/_lib/uplink.mjs` | The server-side API helper (reads `UPLINK_API_KEY`). |
| `public/uplink/index.html` | `/uplink`: the Uplink studio, hidden from search engines. |

Environment variables (Vercel project settings, never committed): `UPLINK_API_KEY`
(the site's read-only key) and `UPLINK_WEBHOOK_SECRET`. See `.env.example`.

Local preview (`node tools/serve.js`) and video rendering serve `public/` directly
and never call Uplink.
