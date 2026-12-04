// Vercel Routing Middleware: sends the home page through api/page.mjs, which
// adds the Search & sharing set in Uplink to <head>. Vercel would otherwise
// serve public/index.html directly, before any rewrite in vercel.json.
// Only "/" is matched; every other file (songs, scripts, audio) is untouched.
export const config = { matcher: ['/', '/index.html'] };

export default function middleware(request) {
  const url = new URL(request.url);
  // The function reads public/index.html itself, so it never loops back here.
  const target = new URL('/api/page', url);
  return new Response(null, { headers: { 'x-middleware-rewrite': target.toString() } });
}
