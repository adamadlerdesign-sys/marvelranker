/* The ask to count a list when it is finished. Needs jsdom, like site.test.js.
   Every answer here is made up: nothing reaches the real service. */
const { boot } = require('./page.js'), assert = require('assert');
let n = 0; const ok = m => { n++; console.log('ok  ' + m); };
const KEY = 'marvelRankerV2', AT = 'https://s.test', day = 864e5, now = Date.now();
const upTo = k => Array.from({ length: k }, (_, i) => i);
const list = (id, title, size, at) => ({ id, title, seen: upTo(size), final: upTo(size), rank: null, tier: {}, met: {}, rankStats: { comps: 9, at } });
const save = (lists, more) => ({ [KEY]: JSON.stringify({ v: 2, name: 'Test', lists, active: lists[0].id, friends: [], ...more }) });

// mode: ok, down, lost (it arrives, but the answer doesn't come back), busy
function service() {
  const s = { mode: 'ok', sent: [], rows: new Map() }, reply = (status, d) => Promise.resolve({ ok: status < 300, status, json: async () => d });
  s.fetch = (u, i) => {
    if (i.method === 'GET') return reply(200, /takes/.test(u) ? { takes: [] } : { updated: 1, people: 0, titles: {} });
    const b = JSON.parse(i.body); s.sent.push([i.method, b]);
    if (s.mode === 'down') return Promise.reject(new Error('down'));
    if (s.mode === 'busy') return reply(429, {});
    if (i.method === 'PUT') s.rows.set(b.key, b.order); else s.rows.delete(b.key);
    return s.mode === 'lost' ? Promise.reject(new Error('lost')) : reply(i.method === 'PUT' ? 200 : 204, {});
  };
  return s;
}
const go = a => { a.T.show('home'); a.T.show('results'); };
const open = async (store, s) => { const a = boot('', store, { url: AT, fetch: s.fetch }); await a.wait(20); a.T.show('results'); await a.wait(5); return a; };
const ask = a => a.$('.screen.active .ask'), says = a => ask(a).innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, ' ');
const rankAll = async a => { let k = 0; while (a.T.CUR === 'rank' && k++ < 900) { a.T.pick(Math.min(a.T.PAIR.left, a.T.PAIR.right)); await a.wait(225); } assert.equal(a.T.CUR, 'results'); };
// a new list with these titles, ranked to the end
const finish = async (a, titles, id) => {
  const l = a.T.Core.newList('Next ' + id); l.id = id; l.seen = titles; a.T.S.lists.push(l); a.T.S.active = id;
  a.T.Core.startRank(l, false); a.T.show('rank'); await rankAll(a);
};

const parts = {
  async first() {
    const s = service(), a = boot('', {}, { url: AT, fetch: s.fetch }); await a.wait(20);
    a.$('#inp-name').value = 'Test'; await a.click('Make my first list'); await a.click('Quick start');
    for (const k of [0, 5, 8, 16, 17]) a.$(`.tile[data-idx="${k}"]`).click();
    await a.click('Start ranking'); await rankAll(a);
    assert(ask(a).classList.contains('now'));
    assert.match(says(a), /Count it in the global ranking\?.*Only the order is sent, never your name.*new order is sent too/);
    assert.equal(s.sent.length, 0); ok('asked at the finish, and finishing sends nothing');
    await a.click('Edit order'); assert(!ask(a).classList.contains('now')); await a.click('Done'); assert.equal(s.sent.length, 0);
    await a.click('Count my list'); await a.wait(20); assert.equal(s.sent.length, 1);
    assert.deepEqual(Object.keys(s.sent[0][1]).sort(), ['key', 'order']); assert.deepEqual(s.sent[0][1].order, [0, 5, 8, 16, 17]);
    assert.match(says(a), /Your list counts now/); assert.equal(a.w.document.activeElement.id, 'ask-h');
    await a.click('Close'); assert(!ask(a)); go(a); assert(!ask(a)); ok('one press sends the order and a random key, then it stays away');
    await a.click('Edit order'); await a.click('.row[data-pos="1"] [data-mv="-1"]'); await a.wait(8100);
    assert.equal(s.sent.length, 2); assert.equal(s.sent[1][1].key, s.sent[0][1].key); assert.deepEqual(s.sent[1][1].order.slice(0, 2), [5, 0]);
    assert.equal(s.rows.size, 1); assert.deepEqual(a.errs, []); ok('a changed list replaces its own entry');
  },
  async notNow() {
    const s = service(), a = await open(save([list('a', 'First', 8, now - day), list('b', 'Second', 6, now - 2 * day)]), s);
    assert(ask(a)); assert(!ask(a).classList.contains('now')); ok('a list finished before this existed gets the quiet version');
    await a.click('Not now'); assert(!ask(a)); assert.match(a.toast(), /Global page/); go(a); assert(!ask(a));
    a.T.S.active = 'b'; go(a); assert(!ask(a)); ok('Not now hides it on every list there is');
    await finish(a, [0, 5, 8, 16, 17], 'c'); assert.match(says(a), /Count “First” in the global ranking\?.*longest list, and one counts per person/);
    ok('it comes back once, at the next finish, and names the longest list');
    await a.click('Not now'); await finish(a, [0, 5, 8, 16, 18], 'd'); assert(!ask(a)); assert.match(a.toast(), /Done/);
    assert.equal(s.sent.length, 0); assert.equal(a.state().askedCount.n, 2); ok('after a second Not now it never asks again');
    a.T.show('everyone'); await a.wait(40); await a.click('Count my list'); await a.wait(20); assert.equal(s.sent[0][1].order.length, 8);
    assert.match(a.text(), /“First” is counted/); await a.click('Take my list out'); await a.wait(20); assert.equal(s.rows.size, 0);
    a.T.show('results'); assert(!ask(a)); assert.deepEqual(a.errs, []); ok('the Global page still works, and taking a list out is never followed by an ask');
  },
  async several() {
    const key = 'a'.repeat(32), A = list('a', 'Short', 6, now - day), B = list('b', 'Long', 9, now), s = service(); s.rows.set(key, A.final);
    const a = await open(save([A, B], { crowd: { on: true, key, sent: A.final.join() } }), s); assert(!ask(a));
    a.T.S.active = 'b'; go(a); assert.match(says(a), /Count this list instead\? “Short” counts now/);
    await a.click('Edit order'); await a.click('.row[data-pos="1"] [data-mv="-1"]'); await a.wait(8100); assert.equal(s.sent.length, 0);
    ok('a longer list never takes over without a press');
    await a.click('Count my list'); await a.wait(20); assert.equal(s.rows.get(key).length, 9); assert.equal(s.rows.size, 1);
    a.T.S.active = 'a'; go(a); assert(!ask(a)); ok('one press swaps it, and a shorter list is not offered');
    a.T.S.lists.splice(1, 1); go(a); assert.match(says(a), /isn’t here any more/);
    a.T.show('everyone'); await a.wait(40); assert.match(a.text(), /last order you sent is still counted/); assert.equal(s.sent.length, 1);
    assert.deepEqual(a.errs, []); ok('the counted list was deleted');
  },
  async noAnswer() {
    const one = () => save([list('a', 'First', 8, now)]);
    let s = service(), a = await open(one(), s); s.mode = 'lost'; await a.click('Count my list'); await a.wait(20);
    assert.match(says(a), /didn’t answer.*won’t count it twice/); assert(!a.T.S.crowd.on);
    s.mode = 'ok'; await a.click('Try again'); await a.wait(20); assert.equal(s.rows.size, 1); assert.match(says(a), /counts now/); ok('the answer got lost, then another try: still one entry');
    s = service(); a = await open(one(), s); s.mode = 'lost'; await a.click('Count my list'); await a.wait(20); assert.equal(s.rows.size, 1);
    s.mode = 'ok'; await a.click('Not now'); await a.wait(20); assert.equal(s.rows.size, 0); ok('giving up after no answer leaves nothing behind');
    s = service(); a = await open(one(), s); s.mode = 'busy'; await a.click('Count my list'); await a.wait(20); assert.match(says(a), /Too many changes/);
    s.mode = 'down'; await a.click('Try again'); await a.wait(20); assert.match(says(a), /didn’t answer/); assert.equal(a.state().lists[0].final.length, 8); assert.deepEqual(a.errs, []); ok('service down or busy');
    // looking at something else while it is on its way
    s = service(); a = await open(one(), s); let let_go; const real = s.fetch; a.w.fetch = (u, i) => i.method === 'PUT' ? new Promise(r => { let_go = () => r(real(u, i)); }) : real(u, i);
    a.$('#ask-yes').click(); assert.match(says(a), /Sending/); a.$('#ask-yes').click(); await a.click('Edit order'); assert(!ask(a)); let_go(); await a.wait(20);
    assert.equal(s.sent.length, 1); assert.match(a.toast(), /counts now/); go(a); assert(!ask(a)); ok('two taps send once, and changing the page meanwhile is fine');
  },
  async away() {
    const s = service(), a = await open(save([list('a', 'Tiny', 4, now)]), s); assert(!ask(a));
    const off = boot('', save([list('a', 'First', 8, now)])); await off.wait(20); off.T.show('results'); assert(!ask(off));
    const evil = await open(save([list('a', 'Tiny', 4, now), list('b', '<img src=x onerror=1>', 9, now)]), s); assert(ask(evil)); assert(!ask(evil).querySelector('img'));
    ok('lists under five, no service, names are never run as code');
  }
};
Promise.all(Object.values(parts).map(f => f())).then(() => { console.log(n + ' checks passed'); process.exit(0); }, e => { console.error(e); process.exit(1); });
