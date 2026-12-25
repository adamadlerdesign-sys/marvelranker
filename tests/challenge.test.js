/* A friend's link as a challenge: the same titles, a list of its own, then the match. Needs jsdom, like site.test.js. */
const { boot } = require('./page.js'), { Core } = require('./load.js'), assert = require('assert');
let n = 0; const ok = m => { n++; console.log('ok  ' + m); };
const theirs = [7, 2, 9, 4, 0, 11], link = '#c=' + Core.encodeShare('Sam', 'MCU Movies', theirs);
const mk = (id, title, order) => ({ id, title, seen: order, final: order, rank: null, tier: { [order[0]]: 'S' }, met: {}, rankStats: { comps: 9, at: 1 } });
const save = lists => ({ marvelRankerV2: JSON.stringify({ v: 2, name: 'Pat', friends: [], grades: {}, takes: {}, active: lists[0].id, lists }) });
const rankAll = async a => { let k = 0; while (a.T.CUR === 'rank' && k++ < 99) { a.T.pick(Math.min(a.T.PAIR.left, a.T.PAIR.right)); await a.wait(225); } };
const pct = a => a.$('h1.pct').textContent;
(async () => {
  const a = boot(link); await a.wait(30);
  assert(/Sam ranked 6/.test(a.text())); assert.equal(a.$$('.fl-row').length, 6); await a.click('Rank the same 6');
  assert.equal(a.$$('.tile').length, 6); assert.equal(a.$$('.tile.sel').length, 6); a.$('.tile[data-idx="11"]').click(); await a.click('Start ranking');
  assert.equal(a.T.CUR, 'rank'); a.T.pick(a.T.PAIR.left); await a.wait(230); ok('the link offers the same titles, and one can be left out');

  const b = boot(link, { marvelRankerV2: JSON.stringify(a.state()) }); await b.wait(30);
  await b.click('Keep going'); assert.equal(b.T.CUR, 'rank'); assert.equal(b.state().lists.length, 1); assert.equal(b.state().lists[0].rank.comps, 1); ok('the same link later carries on with the same list');

  // the pick above may have gone either way, so the order is only checked for its titles
  await rankAll(b); assert.equal(b.T.CUR, 'compare'); const mine = b.state().lists[0]; assert.deepEqual([...mine.final].sort((x, y) => x - y), [0, 2, 4, 7, 9]);
  assert.equal(pct(b), Core.compare(mine.final, theirs).match + '%'); assert(/5 titles in common/.test(b.text())); ok('finishing opens the match');
  await b.click('See my list'); assert.equal(b.T.CUR, 'results'); b.$('#scr-results [data-nav="compare"]').click(); assert.equal(b.T.CUR, 'compare'); assert(b.$('h1.pct')); ok('Compare on that list goes back to the friend');

  const own = [mk('a', 'Mine', [2, 7, 30]), mk('b', 'Other', [40, 41])], c = boot(link, save(own)); await c.wait(30);
  assert(c.$('h1.pct')); assert(/2 of the 6/.test(c.text())); const was = JSON.stringify(c.state().lists); await c.click('Rank the same 6');
  assert.equal(JSON.stringify(c.state().lists.slice(0, 2)), was); assert.equal(c.state().lists.length, 3); assert.equal(c.state().lists[2].title, 'MCU Movies vs Sam'); ok('lists that were there stay as they are');

  const s = c.state(), kept = [Core.merge(null, Core.cleanState(s), Core.cleanState(s)).state, Core.decodeBackup(Core.encodeBackup(s))];
  kept.forEach(x => assert.deepEqual(x.lists[2].vs, { name: 'Sam', title: 'MCU Movies', order: theirs }));
  s.lists[2].vs = { order: ['x'] }; assert(!('vs' in Core.cleanState(s).lists[2])); ok('other devices and backups keep the friend, and a damaged one is dropped');

  [a, b, c].forEach(x => assert.deepEqual(x.errs, [])); console.log(n + ' challenge checks passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
