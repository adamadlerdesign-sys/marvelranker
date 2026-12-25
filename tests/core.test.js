/* Run with: node tests/core.test.js
   Checks the ranking rules, and that saves and links made by the first version of the site still open.
   tests/v1/ holds that first version's own code, used here to make real old saves and links. */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const C = require('./load.js').Core, CAT = C.CATALOG;
let n = 0; const test = (name, fn) => { fn(); n++; console.log('ok  ' + name); };
const rng = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const range = k => [...Array(k).keys()];

/* ---- the first version, running for real in a pretend page ---- */
const oldSrc = fs.readFileSync(path.join(__dirname, 'v1/engine.js'), 'utf8');
function oldSite() {
  const ctx = { console, Math, Date, JSON, TextEncoder, TextDecoder, Uint8Array, btoa, atob, setTimeout: () => 0, CATALOG: CAT.slice(0, 119) };
  vm.createContext(ctx); vm.runInContext(oldSrc, ctx); return ctx;
}
const truth = seed => { const o = C.shuffle(range(CAT.length), rng(seed)), pos = new Map(o.map((x, k) => [x, k])); return (a, b) => pos.get(a) < pos.get(b) ? a : b; };
const inOrder = (o, better) => o.every((x, k) => !k || better(o[k - 1], x) === o[k - 1]);

test('the first 119 titles are where old saves expect them', () => {
  const old = JSON.parse(fs.readFileSync(path.join(__dirname, 'v1/titles.json'), 'utf8'));
  assert.strictEqual(old.length, 119); old.forEach((t, i) => assert.strictEqual(CAT[i].t + '|' + CAT[i].y + '|' + CAT[i].c, t));
  assert(CAT.every(t => t.t && t.y && t.d && !/[—–]/.test(JSON.stringify(t))));
});
for (const size of [2, 5, 6, 30, 60, 119]) test(`picks sort ${size} titles correctly, in few enough picks`, () => {
  for (const seed of [3, 11, 99]) {
    const better = truth(seed), l = C.newList(); l.seen = C.shuffle(range(CAT.length), rng(seed + 1)).slice(0, size); C.startRank(l, false, rng(seed));
    let q, k = 0; while ((q = C.question(l))) { assert(C.pick(l, better(q.item, q.other))); k++; }
    assert(C.finish(l)); assert(inOrder(l.final, better)); assert.strictEqual(new Set(l.final).size, size); assert(k <= C.estFull(size)); assert.strictEqual(C.checksLeft(l), 0);
  }
});
test('a new title on a list of 30 takes about five picks', () => {
  const better = truth(5), l = C.newList(); l.final = range(30).sort((a, b) => better(a, b) === a ? -1 : 1); l.seen = l.final.slice();
  C.addTitles(l, [40]); let k = 0, q; while ((q = C.question(l))) { C.pick(l, better(q.item, q.other)); k++; } C.finish(l); assert(k >= 4 && k <= 5); assert(inOrder(l.final, better));
});
test('the rough sort keeps every title and asks about the joins afterwards', () => {
  const better = truth(8), l = C.newList(); l.seen = range(40); l.seen.forEach(i => { l.tierOf[i] = i % 4; }); C.startRank(l, true, rng(2));
  let q; while ((q = C.question(l))) C.pick(l, better(q.item, q.other)); C.finish(l); assert.strictEqual(l.final.length, 40);
  let c, k = 0; while ((c = C.nextCheck(l))) { assert(C.pickCheck(l, better(c.a, c.b))); assert(++k < 2000); } assert.strictEqual(C.checksLeft(l), 0);
});
test('undo goes back exactly, and after a reload too', () => {
  const l = C.newList(); l.seen = range(12); C.startRank(l, false, rng(4)); C.question(l);
  const trail = []; for (let k = 0; k < 15; k++) { const q = C.question(l); if (!q) break; trail.push(JSON.stringify([C.order(l), l.rank.cur, l.seen])); C.pick(l, k % 2 ? q.item : q.other); }
  const again = C.cleanList(C.clone(l)); while (trail.length) { assert(C.undoPick(again)); assert.strictEqual(JSON.stringify([C.order(again), again.rank.cur, again.seen]), trail.pop()); }
});
test('taking titles off mid-round never loses or repeats one', () => {
  for (let seed = 1; seed < 60; seed++) {
    const r = rng(seed), l = C.newList(); l.seen = range(20); if (seed % 2) l.seen.forEach(i => { l.tierOf[i] = Math.floor(r() * 4); }); C.startRank(l, !!(seed % 2), r);
    const gone = new Set(); let q, guard = 0;
    while ((q = C.question(l)) && guard++ < 500) {
      const x = r(); if (x < .15) { const i = r() < .5 ? q.item : q.other; gone.add(i); C.unseen(l, i); } else if (x < .22) C.move(l, C.order(l)[Math.floor(r() * C.order(l).length)], Math.floor(r() * C.order(l).length)); else if (x < .27) { const i = 20 + Math.floor(r() * 90); C.addTitles(l, [i], r); gone.delete(i); } else if (x < .3) { const i = C.order(l)[0]; C.askAgain(l, i); } else C.pick(l, r() < .5 ? q.item : q.other);
      const all = C.order(l).concat(l.rank.cur ? [l.rank.cur.item] : [], ...l.rank.queues, l.rank.later); assert.strictEqual(new Set(all).size, all.length, 'repeat'); assert.deepStrictEqual([...all].sort(), [...l.seen].sort());
    }
    C.finish(l); assert.strictEqual(l.final.length, new Set(l.final).size); gone.forEach(i => assert(!l.final.includes(i) || i >= 20));
  }
});
test('moving, placing and taking off a finished list', () => {
  const l = C.newList(); l.final = range(6); l.seen = range(6); C.move(l, 5, 0); assert.deepStrictEqual(l.final, [5, 0, 1, 2, 3, 4]); C.insertAt(l, 9, 2); assert.deepStrictEqual(l.final, [5, 0, 9, 1, 2, 3, 4]); C.remove(l, 0); assert.deepStrictEqual(l.final, [5, 9, 1, 2, 3, 4]); assert.deepStrictEqual([...l.seen].sort(), [...l.final].sort());
  assert.strictEqual(C.rankOf(l, 0), null); assert.strictEqual(C.move(l, 5, 0), false);
});
test('movement counts from the last sitting, not the last drag', () => {
  const l = C.newList(), t = 1e12; l.final = range(5); l.seen = range(5); assert.strictEqual(C.delta(l, 0), undefined);
  C.move(l, 4, 2, t); C.move(l, 4, 0, t + 1000); assert.strictEqual(C.delta(l, 4), 4); assert.strictEqual(C.delta(l, 0), -1); C.insertAt(l, 9, 0, t + 2000); assert.strictEqual(C.delta(l, 9), 'new');
  C.move(l, 0, 0, t + C.SESSION_GAP * 3); assert.strictEqual(C.delta(l, 0), 2); assert.strictEqual(C.delta(l, 9), -1);
});
test('tiers never touch the order, and keep list order inside a lane', () => {
  const l = C.newList(); l.final = [3, 1, 2, 0]; l.seen = l.final.slice(); C.setTier(l, 0, 'S'); C.setTier(l, 3, 'S'); assert.deepStrictEqual(l.final, [3, 1, 2, 0]); assert.deepStrictEqual(C.lanes(l).S, [3, 0]); assert.deepStrictEqual(C.lanes(l).none, [1, 2]); C.fillTiers(l); assert.strictEqual(C.lanes(l).none.length, 0); assert.strictEqual(l.tier[0], 'S');
});
test('scores run from the top to the bottom of the list', () => { assert.strictEqual(C.score(1, 100), 10); assert(C.score(1, 5) > C.score(2, 5)); assert(C.score(5, 5) >= 1); assert.strictEqual(C.score(3, 5), 5.5); });

/* ---- old saves, links and backups ---- */
function playOld(size, picks, piles) { // the first version's own code builds the list
  const o = oldSite(); return JSON.parse(vm.runInContext(`(function(){ S = blankState(); S.name='Sam'; const l=newListObj('Full MCU'); S.lists.push(l); S.active=l.id; l.seen=shuffle([...Array(119).keys()]).slice(0,${size});
    if(${piles !== 'false'}){ l.tierQueue=shuffle(l.seen); while(l.tierQueue.length){ const i=l.tierQueue.shift(); l.tierOf[i]=i%4; l.tierHist.push(i); if(${piles === 'half'} && l.tierQueue.length<=l.seen.length/2) return JSON.stringify(S); } } buildRankFromTiers();
    for(let k=0;k<${picks};k++){ if(!ensureCur()){ finishRanking(); break; } const r=L().rank,c=r.cur,m=(c.lo+c.hi)>>1; PAIR={left:c.item,right:r.sorted[c.t][m]}; LOCK=false; if(k%11===7) markUnseen(k%2?PAIR.left:PAIR.right); else pick(Math.random()<.5?PAIR.left:PAIR.right); }
    return JSON.stringify(S); })()`, o));
}
const store = o => k => o[k] || null;
test('old finished and half-finished saves open with every title in place', () => {
  for (const [size, picks, piles] of [[60, 9999, 'false'], [60, 80, 'false'], [90, 9999, 'true'], [90, 120, 'true'], [119, 40, 'true'], [2, 1, 'false'], [5, 3, 'false']]) {
    const s = playOld(size, picks, piles), l0 = s.lists[0], got = C.loadFrom(store({ [C.KEY]: JSON.stringify(s) })), l = got.state.lists[0];
    assert.strictEqual(got.state.name, 'Sam'); assert.deepStrictEqual(C.order(l), l0.final || l0.rank.sorted.flat()); assert.deepStrictEqual([...l.seen].sort(), [...l0.seen].sort());
    if (l0.rank) { assert.deepStrictEqual(l.rank.cur, l0.rank.cur); if (l0.rank.hist.length) assert(C.undoPick(l)); let q; while ((q = C.question(l))) C.pick(l, q.item); C.finish(l); assert.strictEqual(l.final.length, l.seen.length); }
  }
});
test('an old save left in the middle of the rough sort carries on', () => { const s = playOld(40, 0, 'half'), l = C.loadFrom(store({ [C.KEY]: JSON.stringify(s) })).state.lists[0]; assert.strictEqual(C.status(l), 'warmup'); assert.deepStrictEqual(l.tierQueue, s.lists[0].tierQueue); assert.deepStrictEqual(l.tierOf, s.lists[0].tierOf); });
test('the single-list format from the very first release still moves over', () => {
  const l = playOld(30, 9999, 'false').lists[0], v1 = { v: 1, name: 'Sam', seen: l.seen, final: l.final, rank: null, tierOf: {}, tierHist: [], tierQueue: null, friends: [{ name: 'Jo', order: [3, 1, 2] }] };
  const g = C.loadFrom(store({ [C.KEY_V1]: JSON.stringify(v1) })); assert(g.migrated); assert.deepStrictEqual(g.state.lists[0].final, l.final); assert.strictEqual(g.state.friends[0].name, 'Jo'); assert.strictEqual(g.state.active, g.state.lists[0].id);
  const o = oldSite(), code = vm.runInContext(`'MRSAVE1.'+b64encode(new TextEncoder().encode(${JSON.stringify(JSON.stringify(v1))}))`, o); assert.deepStrictEqual(C.decodeBackup(code).lists[0].final, l.final);
});
test('the first version can still open a save made here', () => {
  const s = C.blankState(), l = C.newList('New'); s.lists.push(l); s.active = l.id; l.seen = range(20); C.startRank(l, false, rng(3)); for (let k = 0; k < 30; k++) { const q = C.question(l); C.pick(l, q.item); } C.setTier(l, 3, 'S');
  const o = oldSite(); vm.runInContext(`S = Object.assign(blankState(), JSON.parse(${JSON.stringify(JSON.stringify(s))})); while(ensureCur()){ const c=L().rank.cur; PAIR={left:c.item,right:0}; LOCK=false; pick(c.item);} finishRanking();`, o); assert.strictEqual(vm.runInContext('L().final.length', o), 20);
});
test('a damaged save is reported and kept, and a good spare copy is used', () => {
  assert.strictEqual(C.loadFrom(store({ [C.KEY]: '{"v":2,"li' })).broken, '{"v":2,"li'); const good = JSON.stringify(playOld(10, 999, 'false')); assert.strictEqual(C.loadFrom(store({ [C.KEY]: '{oops', [C.KEY + '.bak']: good })).state.lists.length, 1); assert(C.loadFrom(store({})).fresh);
});
test('links made by the first version open, and new links open there', () => {
  const s = playOld(119, 9999, 'false'), o = oldSite(); vm.runInContext(`S = JSON.parse(${JSON.stringify(JSON.stringify(s))})`, o);
  const link = 'https://adamadlerdesign-sys.github.io/marvel-ranker/#c=' + vm.runInContext('encodeShare(L())', o), f = C.decodeShare(link); assert.deepStrictEqual(f.order, s.lists[0].final); assert.strictEqual(f.name, 'Sam'); assert.strictEqual(f.title, 'Full MCU');
  assert.strictEqual(C.encodeShare('Sam', 'Full MCU', f.order), vm.runInContext('encodeShare(L())', o));
  const v1 = 'MR1.' + vm.runInContext(`b64encode(Uint8Array.from([1,2,74,111,3,5,6,7]))`, o); assert.deepStrictEqual(C.decodeShare(v1), { name: 'Jo', title: '', order: [5, 6, 7] });
});
test('odd names and broken links', () => {
  const f = C.decodeShare(C.encodeShare('Zoë 🎬 with a very long name indeed', 'Título', [1, 2, 118])); assert(f.name.startsWith('Zoë 🎬')); assert(!f.name.includes('\uFFFD')); assert.deepStrictEqual(f.order, [1, 2, 118]);
  for (const bad of ['', 'x', 'MR1.', 'https://a.b/#c=MR1.AgA', C.encodeShare('a', 'b', [1, 2, 3]).slice(0, -3)]) assert.throws(() => C.decodeShare(bad), undefined, bad);
});
test('a backup comes back the same', () => { const s = C.cleanState(playOld(30, 50, 'true')), code = C.encodeBackup(s); assert.deepStrictEqual(C.decodeBackup(code), s); assert.deepStrictEqual(C.decodeBackup(code.replace(/(.{70})/g, '$1\n')), s); assert.throws(() => C.decodeBackup('MRSAVE2.nope')); });
test('an old backup code opens', () => { const s = playOld(30, 9999, 'false'), o = oldSite(), code = vm.runInContext(`'MRSAVE2.'+b64encode(new TextEncoder().encode(${JSON.stringify(JSON.stringify(s))}))`, o); assert.deepStrictEqual(C.decodeBackup(code).lists[0].final, s.lists[0].final); });
test('borrowing the order of a finished list', () => {
  const s = C.blankState(), a = C.newList('A'), b = C.newList('B'); a.final = [4, 2, 9, 7, 1, 3]; a.seen = a.final.slice(); a.tier[9] = 'S'; b.seen = [1, 2, 4, 9, 7]; s.lists = [a, b]; const d = C.bestDonor(s, b, b.seen); assert.strictEqual(d.n, 5); C.copyOrder(b, a); assert.deepStrictEqual(b.final, [4, 2, 9, 7, 1]); assert.strictEqual(b.tier[9], 'S'); assert.strictEqual(C.checksLeft(b), 0);
  const c = C.newList('C'); c.seen = [1, 2, 4, 9, 7, 50, 51]; C.headStart(c, a); let q; while ((q = C.question(c))) C.pick(c, q.other); C.finish(c); assert.deepStrictEqual(c.final.filter(i => i < 50), [4, 2, 9, 7, 1]); assert.strictEqual(c.final.length, 7);
});
test('comparing two lists', () => { assert.strictEqual(C.compare([1, 2, 3], [1, 2, 3]).match, 100); assert.strictEqual(C.compare([1, 2, 3], [3, 2, 1]).match, 0); assert.strictEqual(C.compare([1], [2]).match, null); const r = C.compare([5, 1, 2], [2, 1]); assert.strictEqual(r.n, 2); assert.strictEqual(r.rows[0].dir, 1); });
test('search', () => { assert(C.matches(8, 'winter sol')); assert(C.matches(8, '2014')); assert(!C.matches(8, 'wintr')); assert(C.matches(103, 'shield')); });
test('grades and takes ride in a link, and the first version still opens it', () => {
  const x = { grades: { 5: 9.4, 6: 0, 50: 7 }, takes: { 5: 'Zoë says ||he lives|| ok', 50: 'not on this list' } }, code = C.encodeShare('Sam', 'MCU', [5, 6, 7], x), f = C.decodeShare(code);
  assert.deepStrictEqual(f, { name: 'Sam', title: 'MCU', order: [5, 6, 7], grades: { 5: 9.4, 6: 0 }, takes: { 5: 'Zoë says ||he lives|| ok' } });
  const old = vm.runInContext('decodeShare(' + JSON.stringify(code) + ')', oldSite()); assert.deepStrictEqual([...old.order], [5, 6, 7]); assert.strictEqual(old.name, 'Sam');
  const many = {}; range(119).forEach(i => { many[i] = 'x'.repeat(280); }); assert(C.encodeShare('a', 'b', range(119), { takes: many }).length < 4200);
  for (const cut of [1, 5, 20]) { const d = C.decodeShare(code.slice(0, -cut)); assert.deepStrictEqual(d.order, [5, 6, 7]); }
});
test('takes are one line of plain text with paired spoiler marks', () => {
  assert.strictEqual(C.cleanTake('  a\n\nb\u202e '), 'a b'); assert.strictEqual(C.cleanTake('x ||y'), 'x ||y||'); assert.strictEqual(C.cleanTake('||||'), ''); assert.strictEqual(C.cleanTake('a'.repeat(400)).length, 280);
  assert.deepStrictEqual(C.takeParts('a ||b|| c'), [{ text: 'a', spoiler: false }, { text: 'b', spoiler: true }, { text: 'c', spoiler: false }]);
  const s = C.cleanState({ v: 2, grades: { 1: 9.44, 2: 'x', 3: 11, 999: 4, 4: null }, takes: { 1: { t: ' hi ', at: 5 }, 2: 'old', 3: null } }); assert.deepStrictEqual(s.grades, { 1: 9.4 }); assert.deepStrictEqual(s.takes, { 1: { t: 'hi', at: 5 } });
});
test('too close puts the two side by side, and undo takes it back', () => {
  const l = C.newList(); l.seen = range(20); C.startRank(l, false, rng(4)); let q; for (let k = 0; k < 25; k++) { q = C.question(l); C.pick(l, Math.min(q.item, q.other)); }
  q = C.question(l); const was = JSON.stringify([l.rank.sorted, l.rank.cur]); assert(C.tooClose(l)); const o = C.order(l); assert.strictEqual(o.indexOf(q.item), o.indexOf(q.other) + 1); C.undoPick(l); assert.strictEqual(JSON.stringify([l.rank.sorted, l.rank.cur]), was);
  while ((q = C.question(l))) C.tooClose(l); C.finish(l); assert.strictEqual(new Set(l.final).size, 20);
});
test('locking keeps the order and movement counts from it', () => {
  const l = C.newList(); l.final = [1, 2, 3, 4]; l.seen = l.final.slice(); assert(C.lock(l, 5)); assert.strictEqual(C.cleanList(C.clone(l)).locked, 5); assert(C.unlock(l)); assert(!l.locked); C.move(l, 4, 0); assert.strictEqual(C.delta(l, 4), 3); assert.strictEqual(C.delta(l, 1), -1);
});
console.log(n + ' checks passed');
