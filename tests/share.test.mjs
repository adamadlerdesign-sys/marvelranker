// Checks links with a personal preview: the code in the link, the tags, the picture and the hand-over. No packages needed: node tests/share.test.mjs
import assert from 'assert'; import fs from 'fs'; import path from 'path'; import { createRequire } from 'module'; import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url)), dir = path.join(here, '../share'), { Core } = createRequire(import.meta.url)('./load.js');
const W = await import('../share/_worker.js'), O = 'https://share.marvelranker.com'; let n = 0; const ok = t => { n++; console.log('ok   ' + t); };
let gone = new Set(), waits = [];
const env = { ASSETS: { fetch: async r => { const f = new URL(r.url).pathname, p = path.join(dir, f); return gone.has(f) || !fs.existsSync(p) ? new Response('', { status: 404 }) : new Response(fs.readFileSync(p)); } } };
const get = (p, o) => W.default.fetch(new Request(O + p, o), env, { waitUntil: x => waits.push(x) }), code = (name, ord) => Core.encodePreview(name, ord);
const tag = (h, k) => { const m = h.match(new RegExp(`<meta (?:property|name)="${k}" content="([^"]*)">`)); return m && m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); };

const titles = JSON.parse(fs.readFileSync(path.join(dir, 'previews/titles.json'), 'utf8'));
assert.deepStrictEqual(titles, Core.CATALOG.map(c => c.t)); ok('previews know every title by the same number as the site');
const design = +fs.readFileSync(path.join(dir, '_worker.js'), 'utf8').match(/DESIGN = (\d+)/)[1];
Core.CATALOG.forEach((c, i) => { const b = fs.readFileSync(path.join(dir, `previews/${i}.bin`)); assert.equal(b.toString('latin1', 0, 3), 'MRP'); assert.equal(b[3], design); }); ok('every title has its picture pieces');

for (const [name, want] of [['Sam', 'Sam'], ['Zoë 🎬', 'Zoë 🎬'], ['محمد', 'محمد'], ['', ''], ['<b>"x\'&', '<b>"x\'&'], ['buy at evil.com', ''], ['a\u202eb\u0000c', 'ab c'], ['12345678901234567890', '123456789012345678']]) assert.deepStrictEqual(W.readCode(code(name, [21, 18, 12, 0])), { of: 4, top: [21, 18, 12], name: want });
assert.equal(code('Sam', [1, 2]), null); assert.equal(code('Sam', null), null);
for (const bad of ['', 'x', 'ok', '../../etc', '%00', code('Sam', [1, 2, 3]).slice(0, 8), 'A'.repeat(200), Buffer.from([1, 0, 3, 0, 1, 0, 1, 0, 2, 65]).toString('base64url'), Buffer.from([2, 0, 3, 0, 1, 0, 3, 0, 2, 65]).toString('base64url'), Buffer.from([1, 0, 3, 0, 1, 0, 3, 0, 2, 255, 254]).toString('base64url'), Buffer.from([1, 0, 3, 9, 1, 0, 3, 0, 2, 65]).toString('base64url')]) assert.equal(W.readCode(bad), null, bad); ok('codes read back, and made-up ones are turned down');

let r = await get('/s/' + code('Sam', [21, 18, 12, 5, 6])), h = await r.text();
assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/); assert.equal(tag(h, 'og:title'), 'Sam’s Marvel top three');
assert.equal(tag(h, 'og:description'), '1. Avengers: Endgame, 2. Avengers: Infinity War, 3. Captain America: Civil War. See all 5 and how yours compares.');
assert.equal(tag(h, 'og:image'), O + `/s/${design}-21-18-12.jpg`); assert.equal(tag(h, 'og:url'), O + '/s/' + code('Sam', [21, 18, 12, 5, 6])); assert.equal(tag(h, 'twitter:card'), 'summary_large_image');
for (const k of ['og:type', 'og:site_name', 'og:image:width', 'og:image:height', 'og:image:alt', 'twitter:title', 'twitter:image', 'theme-color', 'description']) assert(tag(h, k), k);
assert(h.indexOf('theme-color') < 4000 && h.length < 9000); ok('tags carry the name and the top three');

r = await get('/s/' + code('<img src=x>"\'', [0, 1, 2])); h = await r.text(); assert(!h.includes('<img src=x>')); assert.equal(tag(h, 'og:title'), '<img src=x>"\'’s Marvel top three'); assert.match(r.headers.get('content-security-policy'), /default-src 'none'/); ok('a name can’t become code');
r = await get('/s/' + code('win at evil.com', [0, 1, 2])); assert.equal(tag(await r.text(), 'og:title'), 'A friend’s Marvel top three'); ok('a name can’t be a web address');

r = await get(`/s/${design}-21-18-12.jpg`); const jpg = Buffer.from(await r.arrayBuffer()); assert.equal(r.headers.get('content-type'), 'image/jpeg');
assert.equal(jpg.readUInt16BE(0), 0xffd8); assert.equal(jpg.readUInt16BE(jpg.length - 2), 0xffd9); const sof = jpg.indexOf(Buffer.from([0xff, 0xc0])); assert.deepEqual([jpg.readUInt16BE(sof + 7), jpg.readUInt16BE(sof + 5)], [1200, 630]);
const marks = []; for (let i = jpg.indexOf(Buffer.from([0xff, 0xda])); i < jpg.length - 2; i++) if (jpg[i] === 255 && jpg[i + 1] >= 0xd0 && jpg[i + 1] <= 0xd7) marks.push(jpg[i + 1] - 0xd0);
assert.equal(marks.length, 2999); marks.forEach((m, i) => assert.equal(m, i % 8)); if (process.argv[2]) fs.writeFileSync(process.argv[2], jpg); ok('the picture is a whole 1200 by 630 JPEG');
let most = 0; { const part = Core.CATALOG.map((c, i) => { const b = fs.readFileSync(path.join(dir, `previews/${i}.bin`)); return [b.readUInt32BE(6), b.readUInt32BE(10), b.readUInt32BE(14)]; }); most = [0, 1, 2].reduce((a, s) => a + Math.max(...part.map(p => p[s])), 700); } assert(most < 600000, 'largest ' + most); ok(`no picture can pass WhatsApp’s 600 KB (largest ${Math.round(most / 1000)} KB)`);

for (const p of [`/s/${design}-21-21-12.jpg`, '/s/1-2-3.jpg', '/s/nothing', '/s/']) { r = await get(p); assert.equal(r.status, 200); assert.equal(tag(await r.text(), 'og:title'), 'A friend’s Marvel ranking'); }
gone.add('/previews/21.bin'); r = await get(`/s/${design}-18-21-12.jpg`); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/og.jpg'); gone.clear();
r = await get(`/s/${design}-999-21-12.jpg`); assert.equal(r.status, 302); r = await get('/s/' + code('Sam', [900, 1, 2])); assert.equal(tag(await r.text(), 'og:title'), 'Sam’s Marvel ranking'); ok('a new title without a picture, or a broken code, falls back to the general one');
r = await get('/s/ok'); assert.equal(await r.text(), 'ok'); assert.equal(r.headers.get('access-control-allow-origin'), '*'); for (const m of ['POST', 'PUT', 'DELETE']) assert.equal((await get('/s/ok', { method: m })).status, 405);
r = await get('/s/' + code('Sam', [1, 2, 3]), { method: 'HEAD' }); assert.equal(r.status, 200); assert.equal(await r.text(), ''); ok('nothing can be sent in');

// the hand-over, run the way a browser runs it
const go = h.match(/<script>([\s\S]*?)<\/script>/)[1], stat = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const run = (js, hash) => { const L = { hash, to: null, replace(u) { this.to = u; } }; new Function('location', 'document', js)(L, { documentElement: {} }); return L.to; };
const full = '#c=' + Core.encodeShare('Sam', 'MCU', [21, 18, 12, 5], { grades: { 21: 9.5 }, takes: { 21: 'Best one' } });
for (const js of [go, stat]) { assert.equal(run(js, full), 'https://marvelranker.com/' + full); assert.equal(new URL(run(js, '#c=//evil.test/@x')).host, 'marvelranker.com'); } assert.equal(run(go, ''), null); assert.equal(run(go, '#x'), null); assert.equal(run(stat, ''), 'https://marvelranker.com/'); ok('people go on to the site with the whole list, and nowhere else');
const link = O + '/s/' + code('Sam', [21, 18, 12, 5]) + full; assert.deepStrictEqual(Core.decodeShare(link).order, [21, 18, 12, 5]); assert.equal(Core.decodeShare(link).takes[21], 'Best one'); ok('a new link can be pasted on the Compare page too');
console.log(n + ' checks passed');
