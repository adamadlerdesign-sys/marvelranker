/* One "My lists": the tab and the header open the same page, and a list's own page can switch to another. Needs jsdom, like site.test.js. */
const { boot } = require('./page.js'), assert = require('assert');
const mk = (id, title, seen, final) => ({ id, title, seen, final, rank: null, tier: {}, met: {}, rankStats: final ? { comps: 9, at: 1 } : null });
const save = lists => ({ marvelRankerV2: JSON.stringify({ v: 2, name: 'Sam', friends: [], grades: {}, takes: {}, active: 'a', lists }) });
const lists = () => [mk('a', 'First', [0, 1, 2, 3, 4], [4, 3, 2, 1, 0]), mk('b', '<i>Second</i>', [5, 6, 7], [5, 6, 7]), mk('c', 'Third', [8, 9, 10], null)];
(async () => {
  const s = boot('', save(lists())); await s.wait(20);
  const tab = k => s.$(`#tabs [data-go="${k}"]`), title = () => s.$('#res-h1').textContent, now = () => s.$$('#tabs [aria-current]').map(x => x.textContent).join(), pick = n => s.$$('#modal .menu button')[n].click();

  assert.equal(tab('home').textContent, 'My lists'); s.T.show('versus'); assert.equal(now(), 'Versus');
  tab('home').click(); assert.equal(s.T.CUR, 'home'); assert.equal(now(), 'My lists');
  s.T.show('versus'); s.$('#nav-results').click(); assert.equal(s.T.CUR, 'home'); assert.equal(s.$('#nav-results').getAttribute('aria-current'), 'page');
  console.log('ok  the tab and the header open the same page');

  await s.click('View list'); assert.equal(s.T.CUR, 'results'); assert.equal(title(), 'First'); assert.equal(now(), 'My lists');
  s.$('#res-search').value = 'iron'; s.$('#res-search').dispatchEvent(new s.w.Event('input'));
  await s.click('Switch list'); assert.deepEqual(s.$$('#modal .menu b').map(x => x.textContent), ['<i>Second</i>', 'Third', 'All my lists']);
  pick(0); assert(!s.open()); assert.equal(s.T.CUR, 'results'); assert.equal(title(), '<i>Second</i>'); assert.equal(s.$$('.row[data-pos]').length, 3); assert.equal(s.$('#res-search').value, ''); assert.equal(s.w.history.state.list, 'b');
  console.log('ok  switching stays on the list view and starts clean');

  tab('board').click(); assert(/Second/.test(s.$('#scr-board .kicker').textContent));
  s.w.history.back(); await s.wait(60); assert.equal(s.T.CUR, 'results'); assert.equal(title(), '<i>Second</i>');
  s.w.history.back(); await s.wait(60); assert.equal(s.T.CUR, 'home');
  console.log('ok  Tiers uses the chosen list, and Back returns to it, then to all lists');

  s.T.show('results'); await s.click('Switch list'); pick(1); assert.equal(s.T.CUR, 'pick'); assert.equal(s.T.L().id, 'c');
  s.T.show('home'); await s.click('View list'); await s.click('Switch list'); pick(2); assert.equal(s.T.CUR, 'home');
  console.log('ok  an unfinished list carries on where it was, and all lists are one press away');

  s.T.show('home'); await s.click('View list'); s.T.L().final = null; s.T.L().rank = { queues: [[2, 3]], sorted: [[4, 1]], cur: null, comps: 1, hist: [] }; s.T.show('results');
  assert(/placed so far/.test(s.text())); assert(s.$('#ra-switch')); assert.deepEqual(s.errs, []);
  const one = boot('', save(lists().slice(0, 1))); await one.wait(20); one.T.show('results'); assert(!one.$('#ra-switch')); assert.deepEqual(one.errs, []);
  console.log('ok  shown on a half-ranked list too, and left out with only one list'); console.log('5 switch checks passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
