// GET /robots.txt, /sitemap.xml, /llms.txt and /llms/<page>.md
// (vercel.json rewrites those addresses here with ?file=...)
//
// Built by Uplink from Search & sharing, including the "Let AI tools read this
// site" switch. Adapted from app/robots.ts, app/sitemap.ts, app/llms.txt and
// app/llms/[...path] that the Uplink installer writes for Next.js sites.
import { getUplinkJson, uplinkCacheTags, cacheHeaders } from './_lib/uplink.mjs';

const TAGS = uplinkCacheTags('/api/v1/seo');
const FALLBACK_ROBOTS = 'User-agent: *\nAllow: /\nDisallow: /uplink\n';

function xmlEsc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function seo(searchParams) {
  try {
    return (await getUplinkJson('/api/v1/seo', { searchParams }))?.data;
  } catch (error) {
    console.error('[uplink] seo', JSON.stringify(searchParams), error?.message || error);
    return undefined;
  }
}

function send(body, type, status = 200, short = false) {
  const headers = cacheHeaders(TAGS, type);
  if (short) headers['Vercel-CDN-Cache-Control'] = 'public, max-age=60';
  return new Response(body, { status, headers });
}

async function robots() {
  const data = await seo({ format: 'robots' });
  if (!Array.isArray(data?.rules)) return send(FALLBACK_ROBOTS, 'text/plain; charset=utf-8', 200, data === undefined);
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const blocks = data.rules.map((rule) => [
    ...list(rule.user_agent).map((ua) => 'User-agent: ' + ua),
    ...list(rule.allow).map((p) => 'Allow: ' + p),
    ...list(rule.disallow).map((p) => 'Disallow: ' + p),
  ].join('\n'));
  let text = blocks.join('\n\n') + '\n';
  if (data.sitemap) text += '\nSitemap: ' + data.sitemap + '\n';
  return send(text, 'text/plain; charset=utf-8');
}

async function sitemap() {
  const data = await seo({ format: 'sitemap' });
  const entries = Array.isArray(data) ? data.filter((e) => typeof e?.url === 'string') : [];
  const urls = entries.map((e) => '  <url><loc>' + xmlEsc(e.url) + '</loc>' + (e.last_modified ? '<lastmod>' + xmlEsc(e.last_modified) + '</lastmod>' : '') + '</url>');
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.join('\n') + (urls.length ? '\n' : '') + '</urlset>\n';
  return send(xml, 'application/xml; charset=utf-8', 200, data === undefined);
}

async function llms(page) {
  let params = { format: 'llms' };
  if (page !== null) {
    if (!/^[\w\-/]+\.md$/.test(page)) return send('Not found', 'text/plain; charset=utf-8', 404);
    const path = page === 'index.md' ? '/' : '/' + page.slice(0, -3);
    params = { format: 'page_md', path };
  }
  const data = await seo(params);
  if (typeof data !== 'string') return send('Not found', 'text/plain; charset=utf-8', 404, data === undefined);
  return send(data, page === null ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8');
}

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  switch (params.get('file')) {
    case 'robots': return robots();
    case 'sitemap': return sitemap();
    case 'llms': return llms(null);
    case 'llms-page': return llms(params.get('page') || '');
    default: return new Response('Not found', { status: 404 });
  }
}
