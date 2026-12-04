// GET /api/media/<id>?v=...&w=...  (vercel.json rewrites it here with ?id=)
//
// Uplink images served from this site's own address, so the API key stays on
// the server and Vercel's CDN keeps each size it sends. Used for the share
// image (og:image) the home page gets from Uplink.
//
// Adapted from app/api/media/[id]/route.ts that the Uplink installer writes for
// Next.js sites. Only versioned (?v=) URLs are served: their bytes never change.
// A private image is refused, because this route answers anyone.

const FORWARDED_PARAMS = ['v', 'w', 'h', 'q', 'original', 'poster', 'pt'];
const FORWARDED_REQUEST_HEADERS = ['accept', 'range', 'if-none-match'];
const PASSED_RESPONSE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'vary'];
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(request) {
  const incoming = new URL(request.url).searchParams;
  const id = incoming.get('id') || '';
  if (!MEDIA_ID.test(id) || !/^[0-9]+$/.test(incoming.get('v') ?? '')) {
    return new Response('Not found', { status: 404, headers: NO_STORE });
  }

  const host = process.env.UPLINK_HOST || 'https://www.uplinkcms.com';
  const apiKey = process.env.UPLINK_API_KEY;
  if (!apiKey) return new Response('UPLINK_API_KEY must be set', { status: 500, headers: NO_STORE });

  const upstream = new URL('/api/v1/media/' + id + '/image', host);
  for (const name of FORWARDED_PARAMS) {
    const value = incoming.get(name);
    if (value !== null) upstream.searchParams.set(name, value);
  }

  const headers = new Headers({ Authorization: 'Bearer ' + apiKey });
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (process.env.UPLINK_PROTECTION_BYPASS) headers.set('x-vercel-protection-bypass', process.env.UPLINK_PROTECTION_BYPASS);

  let res;
  try {
    res = await fetch(upstream, { headers, redirect: 'manual', cache: 'no-store' });
  } catch {
    return new Response('Uplink could not be reached', { status: 502, headers: NO_STORE });
  }

  const cacheControl = res.headers.get('cache-control') ?? '';
  if (/\bprivate\b/.test(cacheControl)) {
    await res.body?.cancel();
    return new Response('Not found', { status: 404, headers: NO_STORE });
  }
  if (res.status !== 200 && res.status !== 206 && res.status !== 304) {
    await res.body?.cancel();
    return new Response(null, { status: res.status >= 500 || res.status < 400 ? 502 : res.status, headers: NO_STORE });
  }

  const out = new Headers();
  for (const name of PASSED_RESPONSE_HEADERS) {
    const value = res.headers.get(name);
    if (value) out.set(name, value);
  }
  if (res.status === 200 && /\bpublic\b/.test(cacheControl) && /\bimmutable\b/.test(cacheControl)) {
    out.set('CDN-Cache-Control', cacheControl);
  }
  return new Response(res.status === 304 ? null : res.body, { status: res.status, headers: out });
}
