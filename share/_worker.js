/* Shared links with a personal preview: https://share.marvelranker.com/s/<short code>#c=<the whole list>

   Preview robots never see what follows the #, so the short code before it holds what a preview shows:
   the name, the top three as title numbers, and how many titles were ranked. This page turns the code into
   preview tags and a picture, and sends a real visitor on to the site with everything after the #.

   Nothing is stored. There is no database, no log line and no way to send anything in. The only free text is
   the name: 18 characters, no links, escaped. The picture is joined from pieces made beforehand in previews/
   (see tools/make-previews.py), so it can only ever show posters from the site's own list of titles.

   GET /s/<code>            tags for robots, a hand-over for people
   GET /s/1-21-18-12.jpg    the picture: design, then first, second and third title
   GET /s/ok                lets the site check that this answers before it makes such a link */

const SITE = 'https://marvelranker.com', DESIGN = 1, ROWS = 40, ORDER = [0, 1, 2];   // ORDER: which rank stands left, middle, right
const WAIT = 4000;

export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// the same cleaning the takes service uses
export function cleanName(t) {
  t = Array.from(String(t).normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/\p{M}{3,}/gu, '').replace(/\s+/g, ' ').trim()).slice(0, 18).join('').trim();
  return /https?:|www\.|:\/\/|[\p{L}\p{N}-]{2,}\s?\.\s?(com|net|org|io|co|gg|me|tv|app|dev|xyz|ru|cn|link|site|shop|info|ly|to)(?![\p{L}\p{N}])/iu.test(t) ? '' : t;
}
export function readCode(code) {   // [1, count, first, second, third (2 bytes each), name in UTF-8], or null
  if (!/^[\w-]{12,120}$/.test(code)) return null;
  try {
    const b = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), n = p => b[p] * 256 + b[p + 1];
    const of = n(1), top = [n(3), n(5), n(7)];
    if (b.length < 9 || b[0] !== 1 || of < 3 || of > 500 || top.some(i => i > 999) || new Set(top).size !== 3) return null;
    return { of, top, name: cleanName(new TextDecoder('utf-8', { fatal: true }).decode(b.slice(9))) };
  } catch { return null; }
}

const asset = (env, req, path) => env.ASSETS.fetch(new Request(new URL(path, req.url), { signal: AbortSignal.timeout(WAIT) }));
let names = null;
async function titles(env, req) {
  if (!names) { const r = await asset(env, req, '/previews/titles.json').catch(() => null); if (r && r.ok) { const j = await r.json().catch(() => null); if (Array.isArray(j)) names = j; } }
  return names || [];
}

export function page(url, d, all) {
  const t = d ? d.top.map(i => all[i]) : [], known = t.length === 3 && t.every(Boolean), who = d && d.name ? d.name + '’s' : 'A friend’s';
  const title = known ? who + ' Marvel top three' : who + ' Marvel ranking';
  const list = known ? t.map((x, k) => (k + 1) + '. ' + x).join(', ') + '. ' : '';
  const about = list + (d && d.of > 3 ? 'See all ' + d.of + ' and how yours compares.' : 'See how yours compares.');
  const pic = url.origin + (d ? '/s/' + [DESIGN, ...d.top].join('-') + '.jpg' : '/og.jpg'), alt = known ? 'Posters of ' + t.map((x, k) => x + ' at number ' + (k + 1)).join(', ') : 'Marvel posters';
  const m = (k, v) => `<meta ${k.startsWith('twitter:') ? 'name' : 'property'}="${k}" content="${esc(v)}">\n`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(about)}">
${m('og:type', 'website') + m('og:site_name', 'Marvel Ranker') + m('og:title', title) + m('og:description', about) + m('og:url', url.origin + url.pathname)
  + m('og:image', pic) + m('og:image:type', 'image/jpeg') + m('og:image:width', '1200') + m('og:image:height', '630') + m('og:image:alt', alt)
  + m('twitter:card', 'summary_large_image') + m('twitter:title', title) + m('twitter:description', about) + m('twitter:image', pic) + m('twitter:image:alt', alt)}<meta name="theme-color" content="#d5202a">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/png" href="/icon.png">
<link rel="apple-touch-icon" sizes="180x180" href="/icon.png">
<script>${GO}</script>
<style>${LOOK}</style>
</head>
<body><main><h1>${esc(title)}</h1>${d ? `<img src="${esc(new URL(pic).pathname)}" width="1200" height="630" alt="${esc(alt)}">` : ''}
<p>${esc(list || 'Rank every Marvel movie and show.')}</p><p>The link lost its second half, so the full list can’t open. Ask for the link again, or start your own.</p><a href="${SITE}/">Rank your own</a></main></body>
</html>`;
}
// A visitor with the whole link goes straight on. The address is fixed, so a link can't send anyone elsewhere.
const GO = `if(/^#c=/.test(location.hash)){document.documentElement.hidden=true;location.replace('${SITE}/'+location.hash)}`;
const LOOK = `html{background:#d5202a;color:#fff;font:17px/1.5 system-ui,sans-serif}main{max-width:640px;margin:0 auto;padding:32px 20px}h1{font-size:34px;line-height:1.1;overflow-wrap:anywhere}img{display:block;width:100%;height:auto;border-radius:12px}a{display:inline-block;background:#fff;color:#a5131c;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:12px}`;
const csp = (async () => { const h = async s => "'sha256-" + btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))))) + "'"; return `default-src 'none'; img-src 'self'; style-src ${await h(LOOK)}; script-src ${await h(GO)}; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`; });
let policy = null;

/* Every piece is 40 rows of finished JPEG blocks, already carrying the right restart numbers for its place.
   Joining them row by row gives a normal 1200 x 630 JPEG without decoding or drawing anything. */
export function join(files) {
  const rows = [], heads = []; let size = 2;
  for (let s = 0; s < 3; s++) {
    const f = files[ORDER[s]], v = new DataView(f.buffer, f.byteOffset, f.byteLength);
    if (f.length < 18 || f[0] !== 77 || f[1] !== 82 || f[2] !== 80 || f[3] !== DESIGN) return null;
    const head = v.getUint16(4); let o = 18 + head; for (let k = 0; k < s; k++) o += v.getUint32(6 + k * 4);
    let at = o + ROWS * 2; const mine = [];
    for (let r = 0; r < ROWS; r++) { const n = v.getUint16(o + r * 2); if (at + n > f.length) return null; mine.push(f.subarray(at, at + n)); at += n; size += n; }
    rows.push(mine); heads.push(f.subarray(18, 18 + head));
  }
  const out = new Uint8Array(size + heads[0].length); let p = heads[0].length; out.set(heads[0]);
  for (let r = 0; r < ROWS; r++) for (let s = 0; s < 3; s++) { out.set(rows[s][r], p); p += rows[s][r].length; }
  out[p] = 255; out[p + 1] = 217; return out;
}
async function picture(req, env, ctx, top) {
  const key = new Request(new URL('/s/' + [DESIGN, ...top].join('-') + '.jpg', req.url)), store = typeof caches === 'undefined' ? null : caches.default;
  const had = store && await store.match(key).catch(() => null); if (had) return had;
  const files = await Promise.all(top.map(async i => { const r = await asset(env, req, '/previews/' + i + '.bin'); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; })).catch(() => [null]);
  const jpg = files.every(Boolean) && join(files);
  if (!jpg) return new Response(null, { status: 302, headers: { Location: '/og.jpg', 'Cache-Control': 'no-store' } });   // the general picture, until this title has a piece
  const res = new Response(jpg, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(jpg.length), 'Cache-Control': 'public, max-age=2592000', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' } });
  if (store) ctx.waitUntil(store.put(key, res.clone()).catch(() => {}));
  return res;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), bare = req.method === 'HEAD';
    if (!url.pathname.startsWith('/s/')) return env.ASSETS.fetch(req);
    if (req.method !== 'GET' && !bare) return new Response('Only reading is possible here.', { status: 405, headers: { Allow: 'GET, HEAD' } });
    const code = url.pathname.slice(3), pic = code.match(/^\d{1,3}-(\d{1,3})-(\d{1,3})-(\d{1,3})\.jpg$/);
    let res;
    if (code === 'ok') res = new Response('ok', { headers: { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
    else if (pic && new Set(pic.slice(1).map(Number)).size === 3) res = await picture(req, env, ctx, pic.slice(1).map(Number));
    else {
      const d = readCode(code), all = d ? await titles(env, req) : []; if (!policy) policy = await csp();
      res = new Response(page(url, d, all), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'Content-Security-Policy': policy, 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' } });
    }
    return bare ? new Response(null, res) : res;
  }
};
