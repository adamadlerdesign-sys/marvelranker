/* Today's matchup in the service: the pair, the votes and the limits. Needs miniflare: npm i --no-save miniflare@4 */
import { Miniflare } from 'miniflare'; import fs from 'fs'; import assert from 'assert'; import { createRequire } from 'module';
import { PAIRS, pairFor, dayLeft } from '../community/src/worker.js';
const { scripts } = createRequire(import.meta.url)('./load.js'), size = new Function(scripts.find(s => s.includes('const CATALOG')) + ';return CATALOG.length')();
// the list itself
assert(PAIRS.every(p => p.length === 2 && p[0] !== p[1] && p.every(i => Number.isInteger(i) && i >= 0 && i < size))); assert.equal(new Set(PAIRS.map(p => [...p].sort((x, y) => x - y).join())).size, PAIRS.length);
assert.deepEqual(pairFor('2026-12-26'), PAIRS[0]); assert.deepEqual(pairFor('2026-12-27'), PAIRS[1]); assert(PAIRS.includes(pairFor('2026-12-01'))); assert.deepEqual(pairFor(new Date(Date.parse('2026-12-26') + PAIRS.length * 864e5).toISOString().slice(0, 10)), PAIRS[0]); console.log('ok every pair is two real titles, none twice, and the list starts over');
// midnight in Toronto, and the days the clocks change
assert.equal(dayLeft(Date.parse('2026-12-26T04:59:00Z')), 60); assert.equal(dayLeft(Date.parse('2026-12-26T05:00:00Z')), 86400); assert.equal(dayLeft(Date.parse('2026-07-01T03:00:00Z')), 3600); assert.equal(dayLeft(Date.parse('2027-03-14T05:00:00Z')), 23 * 3600); assert.equal(dayLeft(Date.parse('2026-11-01T04:00:00Z')), 25 * 3600); console.log('ok the day changes at midnight in Toronto');

const mf = new Miniflare({ modules: true, script: fs.readFileSync(new URL('../community/src/worker.js', import.meta.url), 'utf8'), compatibilityDate: '2026-06-01', d1Databases: ['DB'], bindings: { ALLOWED_ORIGINS: 'https://x.test', MIN_RANKINGS: '20', ADMIN_KEY: 'a-long-admin-key' } });
const O = 'https://x.test', db = await mf.getD1Database('DB'), hexk = n => n.toString(16).padStart(32, '0');
const get = async () => { const r = await mf.dispatchFetch('http://s/v1/daily', { headers: { Origin: O } }); assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('access-control-allow-origin'), O); return r.json(); };
const vote = (k, pick, over = {}, ip = '1.1.1.' + k, origin = O) => mf.dispatchFetch('http://s/v1/daily', { method: 'PUT', headers: { Origin: origin, 'CF-Connecting-IP': ip }, body: JSON.stringify({ key: hexk(k), day: d.day, pick, ...over }) });
let d = await get(); const { a, b } = d; assert.deepEqual([a, b], pairFor(d.day)); assert.deepEqual(d.votes, [0, 0]); assert.equal(d.last, null); assert(d.left > 0 && d.left <= 25 * 3600);
assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM daily').first('n')), 0); console.log('ok a new day opens at zero, and looking writes nothing');

let r = await vote(1, a); assert.equal(r.status, 200); assert.deepEqual((await r.json()).votes, [1, 0]);
for (const k of [2, 3]) await vote(k, b); assert.deepEqual((await get()).votes, [1, 2]);
for (let k = 0; k < 3; k++) await vote(1, a); assert.deepEqual((await get()).votes, [1, 2]); await vote(1, b); assert.deepEqual((await get()).votes, [0, 3]); await vote(1, a); assert.deepEqual((await get()).votes, [1, 2]); console.log('ok one vote each, and it can be changed');
await Promise.all(Array.from({ length: 8 }, () => vote(4, a))); assert.deepEqual((await get()).votes, [2, 2]); await Promise.all([vote(5, a), vote(5, b), vote(5, a), vote(5, b)]); d = await get(); assert.equal(d.votes[0] + d.votes[1], 5);
const real = (await db.prepare('SELECT SUM(pick = ?1) AS x, SUM(pick = ?2) AS y FROM votes').bind(a, b).first()); assert.deepEqual(d.votes, [real.x, real.y]); console.log('ok the same vote sent many times at once counts once');

for (const [over, status] of [[{ pick: 999 }, 400], [{ pick: String(a) }, 400], [{ key: 'zz' }, 400], [{ day: 5 }, 400], [{ day: '2020-01-01' }, 409]]) assert.equal((await vote(9, a, over)).status, status, JSON.stringify(over));
assert.equal((await vote(9, a, {}, '9', 'https://evil.test')).status, 403); assert.equal((await mf.dispatchFetch('http://s/v1/daily', { method: 'PUT', headers: { Origin: O }, body: 'x' })).status, 400); assert.deepEqual((await get()).votes, d.votes); console.log('ok other titles, old days, broken messages and other sites are refused');
let no = 0; for (let k = 100; k < 135; k++) if ((await vote(k, a, {}, '7.7.7.7')).status === 429) no++; assert.equal(no, 5); no = 0; for (let k = 200; k < 235; k++) if ((await vote(k, a, {}, '2001:db8:1:2::' + k.toString(16))).status === 429) no++; assert.equal(no, 5);
no = 0; for (let k = 0; k < 110; k++) if ((await vote(300, k % 2 ? a : b, {}, '7.7.7.8')).status === 429) no++; assert(no > 0); console.log('ok 30 voters and 100 changes a day per connection');

const dump = JSON.stringify((await db.prepare('SELECT * FROM votes').all()).results); assert(!dump.includes(hexk(1)) && !/\d\.\d\.\d\.\d/.test(dump));
await mf.dispatchFetch('http://s/v1/list', { method: 'PUT', headers: { Origin: O, 'CF-Connecting-IP': '1' }, body: JSON.stringify({ key: hexk(1), order: [1, 2, 3, 4, 5] }) }); const who = await db.prepare('SELECT id FROM lists').first('id'); assert(!dump.includes(who)); console.log('ok a vote can not be tied to a list');

// yesterday, an older day, and a pair that was changed in the code after voting began
const before = n => new Date(Date.parse(d.day + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);
await db.batch([db.prepare('INSERT INTO daily VALUES (?, 8, 12, 3, 1)').bind(before(1)), db.prepare('INSERT INTO daily VALUES (?, 1, 2, 9, 9)').bind(before(2)), db.prepare("INSERT INTO votes VALUES (?, 'old', 8)").bind(before(1))]);
d = await get(); assert.deepEqual(d.last, { a: 8, b: 12, votes: [3, 1] });
await mf.dispatchFetch('http://s/v1/scores').then(x => x.text()); assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM votes WHERE who = 'old'").first('n'), 0); assert.deepEqual((await get()).last.votes, [3, 1]); assert.deepEqual((await get()).votes, d.votes); console.log('ok yesterday shows its totals, and its votes are deleted');
await db.prepare('UPDATE daily SET a = 50, b = 51 WHERE day = ?').bind(d.day).run(); d = await get(); assert.deepEqual([d.a, d.b], [50, 51]); assert.equal((await vote(9, 50)).status, 200); assert.equal((await vote(9, a)).status, 400); console.log('ok a day keeps the pair it opened with');
await mf.dispose(); console.log('daily service checks passed');
