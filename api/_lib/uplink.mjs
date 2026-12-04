// Uplink API helper for the TerrenceXtract site (server side only).
//
// Adapted from the lib/uplink.ts file the Uplink installer writes for Next.js
// sites. This site is plain HTML served by Vercel, so instead of Next.js fetch
// tags it returns the cache tags a response depends on: the caller puts them in
// a Vercel-Cache-Tag header, and api/revalidate.mjs expires them when Uplink
// sends a change.
//
// Needs UPLINK_API_KEY in the Vercel project's environment variables (the
// site's read-only key from Uplink). UPLINK_HOST only overrides Uplink's
// address (a preview or local Uplink).

export const SITE_KIT_GENERATION = 1;

/** Browsers always re-check the page; Vercel's CDN keeps it until Uplink says it changed. */
export const CDN_SECONDS = 3600;

export class UplinkError extends Error {
  constructor(message, kind, status, code) {
    super(message);
    this.name = 'UplinkError';
    this.kind = kind; // config | not_found | offline | server | network
    this.status = status;
    this.code = code;
  }
}

function kindForStatus(status) {
  if (status === 401 || status === 403) return 'config';
  if (status === 404) return 'not_found';
  if (status === 423) return 'offline';
  return 'server';
}

/** Must stay in step with the tags Uplink's webhook sends. */
export function uplinkCacheTags(pathname, searchParams = {}) {
  const tags = ['uplink'];
  if (pathname.includes('/media')) tags.push('uplink:media');
  else if (pathname.includes('/documents')) tags.push('uplink:documents');
  else if (pathname.includes('/settings')) tags.push('uplink:settings');
  else if (pathname.includes('/business-info')) tags.push('uplink:business-info');
  else if (pathname.includes('/integrations')) tags.push('uplink:integrations', 'uplink:content');
  else if (pathname.endsWith('/agency')) tags.push('uplink:agency');
  else if (pathname.endsWith('/theme')) tags.push('uplink:theme');
  else if (pathname.endsWith('/seo')) tags.push('uplink:seo', 'uplink:content', 'uplink:business-info');
  else if (pathname.endsWith('/forms')) tags.push('uplink:forms');
  else if (pathname.includes('/reviews')) tags.push('uplink:reviews');
  else if (pathname.endsWith('/announcements')) tags.push('uplink:announcements');
  else {
    tags.push('uplink:content');
    if (searchParams.slug) tags.push('uplink:content:' + String(searchParams.slug));
    if (searchParams.parent_id) tags.push('uplink:list:' + String(searchParams.parent_id));
  }
  return tags;
}

/** GET an Uplink API path and return its JSON. Throws UplinkError. */
export async function getUplinkJson(pathname, { searchParams } = {}) {
  const host = process.env.UPLINK_HOST || 'https://www.uplinkcms.com';
  const apiKey = process.env.UPLINK_API_KEY;
  if (!apiKey) throw new UplinkError('Missing UPLINK_API_KEY.', 'config', 0);

  const url = new URL(pathname, host.endsWith('/') ? host : host + '/');
  for (const [key, value] of Object.entries(searchParams || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }

  const headers = {
    Authorization: 'Bearer ' + apiKey,
    Accept: 'application/json',
    'Uplink-Site-Kit': 'uplink=' + SITE_KIT_GENERATION,
  };
  if (process.env.UPLINK_PROTECTION_BYPASS) headers['x-vercel-protection-bypass'] = process.env.UPLINK_PROTECTION_BYPASS;

  let response;
  try {
    // Never follow a redirect: a cross-origin one drops the Authorization header.
    response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(4000) });
  } catch (cause) {
    throw new UplinkError('Could not reach Uplink at ' + url.origin + ': ' + (cause?.message || cause), 'network', 0);
  }

  if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') {
    throw new UplinkError('UPLINK_HOST (' + url.origin + ') answered with a redirect. Set it to the exact Uplink host.', 'config', response.status);
  }
  if (!response.ok) {
    let detail = response.statusText;
    let code;
    try {
      const body = await response.json();
      if (body.error) detail = body.error;
      code = body.code;
    } catch {}
    throw new UplinkError('Uplink API error ' + response.status + ' for ' + url.pathname + ': ' + detail, kindForStatus(response.status), response.status, code);
  }
  return response.json();
}

/** Headers for a response built from Uplink data. */
export function cacheHeaders(tags, contentType) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Vercel-CDN-Cache-Control': 'public, max-age=' + CDN_SECONDS + ', stale-while-revalidate=86400',
    'Vercel-Cache-Tag': [...new Set(tags)].join(','),
  };
}
