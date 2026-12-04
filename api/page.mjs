// GET /  (middleware.js rewrites the home page here)
//
// Serves public/index.html exactly as it is, with the home page's Search &
// sharing from Uplink (title, description, share cards, schema.org JSON-LD,
// search engine verification) written into <head>. Anything Uplink leaves
// unset keeps the page's own tag, and if Uplink can't be reached the page is
// served untouched. Nothing visible on the page changes.
//
// Adapted from lib/uplink-seo.tsx (uplinkMetadata + UplinkPageSeo) that the
// Uplink installer writes for Next.js sites.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getUplinkJson, uplinkCacheTags, cacheHeaders } from './_lib/uplink.mjs';

const PATH = '/';

function esc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** JSON for a <script> tag: "<" escaped, so no value can close the tag. */
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function isPageSeo(v) {
  return !!v && typeof v === 'object' && typeof v.path === 'string' && !!v.robots && !!v.open_graph && !!v.faq && Array.isArray(v.json_ld);
}

const UPLINK_IMAGE = /\/api\/v1\/media\/([0-9a-f-]{36})\/image$/i;

/**
 * A share image as an absolute URL on this site, through api/media.mjs at
 * 1200 px (Uplink's image address needs the API key, which stays on the server).
 */
function shareImage(image, origin) {
  if (!image || typeof image.image_url !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(image.image_url, 'http://site.invalid');
  } catch {
    return null;
  }
  const match = UPLINK_IMAGE.exec(parsed.pathname);
  if (!match || !parsed.searchParams.has('v')) return null;
  const original = parsed.searchParams.has('original') || /^image\/(svg\+xml|gif)$/.test(image.mime_type || '');
  const url = origin + '/api/media/' + match[1] + parsed.search + (original ? '' : '&w=1200');
  const scale = image.width && image.width > 1200 ? 1200 / image.width : 1;
  return {
    url,
    width: image.width ? Math.round(image.width * scale) : null,
    height: image.height ? Math.round(image.height * scale) : null,
    alt: image.alt_text || null,
  };
}

/** Replace the tag matching `pattern`, or add `tag` before </head> when the page has none. */
function setTag(html, pattern, tag) {
  if (pattern && pattern.test(html)) return html.replace(pattern, () => tag);
  return html.replace('</head>', () => '  ' + tag + '\n</head>');
}

const meta = (attr, key, content) => `<meta ${attr}="${key}" content="${esc(content)}">`;
const metaRe = (attr, key) => new RegExp(`<meta\\s+${attr}="${key.replace(/[.:]/g, '\\$&')}"[^>]*>`, 'i');

export function applySeo(html, seo, origin) {
  const ownTitle = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || null;
  const title = seo.title || (ownTitle && seo.title_template ? seo.title_template.replace('%s', ownTitle) : null);
  const description = seo.description || null;
  const og = seo.open_graph || {};
  const x = seo.x || {};
  const image = shareImage(og.image || (seo.x && seo.x.image), seo.canonical ? new URL(seo.canonical).origin : origin);

  if (title) html = setTag(html, /<title>[^<]*<\/title>/i, `<title>${esc(title)}</title>`);
  if (description) html = setTag(html, metaRe('name', 'description'), meta('name', 'description', description));
  if (seo.canonical) html = setTag(html, /<link\s+rel="canonical"[^>]*>/i, `<link rel="canonical" href="${esc(seo.canonical)}">`);
  if (seo.robots && !seo.robots.index) {
    html = setTag(html, metaRe('name', 'robots'), meta('name', 'robots', 'noindex' + (seo.robots.follow ? ', follow' : ', nofollow')));
  }

  // Open Graph and X cards: Uplink's value where it has one, otherwise the page's own.
  html = setTag(html, metaRe('property', 'og:type'), meta('property', 'og:type', og.type === 'article' ? 'article' : 'website'));
  if (og.title) html = setTag(html, metaRe('property', 'og:title'), meta('property', 'og:title', og.title));
  const ogDescription = og.description || description;
  if (ogDescription) html = setTag(html, metaRe('property', 'og:description'), meta('property', 'og:description', ogDescription));
  if (og.url) html = setTag(html, metaRe('property', 'og:url'), meta('property', 'og:url', og.url));
  if (og.site_name) html = setTag(html, metaRe('property', 'og:site_name'), meta('property', 'og:site_name', og.site_name));
  if (og.published_time) html = setTag(html, metaRe('property', 'article:published_time'), meta('property', 'article:published_time', og.published_time));
  if (og.modified_time) html = setTag(html, metaRe('property', 'article:modified_time'), meta('property', 'article:modified_time', og.modified_time));
  if (image) {
    html = setTag(html, metaRe('property', 'og:image'), meta('property', 'og:image', image.url));
    if (image.width) html = setTag(html, metaRe('property', 'og:image:width'), meta('property', 'og:image:width', image.width));
    if (image.height) html = setTag(html, metaRe('property', 'og:image:height'), meta('property', 'og:image:height', image.height));
    if (image.alt) html = setTag(html, metaRe('property', 'og:image:alt'), meta('property', 'og:image:alt', image.alt));
  }
  html = setTag(html, metaRe('name', 'twitter:card'), meta('name', 'twitter:card', x.card === 'summary_large_image' && image ? 'summary_large_image' : 'summary'));
  if (x.site) html = setTag(html, metaRe('name', 'twitter:site'), meta('name', 'twitter:site', x.site));
  if (x.title || og.title) html = setTag(html, metaRe('name', 'twitter:title'), meta('name', 'twitter:title', x.title || og.title));
  const xDescription = x.description || description;
  if (xDescription) html = setTag(html, metaRe('name', 'twitter:description'), meta('name', 'twitter:description', xDescription));
  if (image) html = setTag(html, metaRe('name', 'twitter:image'), meta('name', 'twitter:image', image.url));

  const verification = seo.verification || {};
  if (verification.google) html = setTag(html, metaRe('name', 'google-site-verification'), meta('name', 'google-site-verification', verification.google));
  if (verification.bing) html = setTag(html, metaRe('name', 'msvalidate.01'), meta('name', 'msvalidate.01', verification.bing));

  // The page's schema.org JSON-LD. The FAQ is left out: Google only allows FAQ
  // markup for questions a visitor can see, and this page shows none yet.
  for (const node of seo.json_ld) {
    html = setTag(html, null, `<script type="application/ld+json">${scriptJson(node)}</script>`);
  }
  return html;
}

export async function GET(request) {
  const html = await readFile(join(process.cwd(), 'public', 'index.html'), 'utf8');
  const tags = uplinkCacheTags('/api/v1/seo');
  try {
    const body = await getUplinkJson('/api/v1/seo', { searchParams: { path: PATH } });
    if (isPageSeo(body?.data)) {
      return new Response(applySeo(html, body.data, new URL(request.url).origin), { headers: cacheHeaders(tags, 'text/html; charset=utf-8') });
    }
  } catch (error) {
    console.error('[uplink] home page served without Uplink:', error?.message || error);
  }
  // Uplink unreachable or not set up: the page as it is, cached briefly so the next visit tries again.
  return new Response(html, {
    headers: { ...cacheHeaders(tags, 'text/html; charset=utf-8'), 'Vercel-CDN-Cache-Control': 'public, max-age=60' },
  });
}
