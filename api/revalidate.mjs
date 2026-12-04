// POST /api/revalidate
//
// Receives change notifications from Uplink and expires the cached pages they
// affect on Vercel's CDN, so an edit in Uplink shows on the site within
// seconds. Every response built from Uplink carries a Vercel-Cache-Tag header
// (see api/_lib/uplink.mjs) with the same tags Uplink sends here.
//
// Register https://terrencextract.vercel.app/api/revalidate under Uplink ->
// Developer -> API keys -> Webhooks; its signing secret goes in the Vercel
// environment variable UPLINK_WEBHOOK_SECRET.
//
// Adapted from app/api/revalidate/route.ts that the Uplink installer writes
// for Next.js sites (which calls revalidateTag instead).

const TOLERANCE_SECONDS = 300;

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function expectedSignature(secret, timestamp, rawBody) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = await crypto.subtle.sign('HMAC', key, enc.encode(timestamp + '.' + rawBody));
  return Array.from(new Uint8Array(signed)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Same as invalidateByTag() from @vercel/functions (which reads Vercel's
// request context the same way), without adding a package to a site that has
// no install step.
async function invalidateByTag(tags) {
  const context = globalThis[Symbol.for('@vercel/request-context')]?.get?.() ?? {};
  if (!context.purge) return false;
  await context.purge.invalidateByTag(tags);
  return true;
}

const json = (body, status = 200) => Response.json(body, { status });

export async function POST(request) {
  const secret = process.env.UPLINK_WEBHOOK_SECRET;
  if (!secret) return json({ error: 'UPLINK_WEBHOOK_SECRET is not set' }, 503);

  // The signature covers the bytes as sent, so read the raw text first.
  const rawBody = await request.text();
  const signatureHeader = request.headers.get('x-uplink-signature');
  const timestampHeader = request.headers.get('x-uplink-timestamp');
  if (!signatureHeader || !timestampHeader) return json({ error: 'Missing signature headers' }, 401);

  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) return json({ error: 'Malformed timestamp' }, 401);
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > TOLERANCE_SECONDS) {
    return json({ error: 'Timestamp outside tolerance window' }, 401);
  }

  const [version, provided] = signatureHeader.split('=', 2);
  if (version !== 'v1' || !provided) return json({ error: 'Unsupported signature version' }, 401);
  const expected = await expectedSignature(secret, timestampHeader, rawBody);
  if (!timingSafeEqual(provided, expected)) return json({ error: 'Invalid signature' }, 401);

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: 'Malformed body' }, 400);
  }
  const tags = Array.isArray(payload.tags) ? payload.tags.filter((t) => typeof t === 'string' && t && !t.includes(',')) : [];
  const purged = tags.length ? await invalidateByTag(tags) : false;
  if (tags.length && !purged) console.error('[uplink] revalidate: no Vercel cache context, tags not expired', tags);

  return json({ revalidated: purged ? tags.length : 0, event: payload.event ?? null });
}
