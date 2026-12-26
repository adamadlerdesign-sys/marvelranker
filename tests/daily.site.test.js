/* Today's matchup on the page, with a made-up service. Needs jsdom, like site.test.js. */
const { boot } = require('./page.js'), { Core } = require('./load.js'), assert = require('assert');
let n = 0; const ok = m => { n++; console.log('ok  ' + m); };
const order = [5, 8, 21, 18, 0, 16], list = { id: 'a', title: 'Mine', seen: order, final: order, rank: null, tier: {}, met: {}, rankStats: { comps: 9, at: 1 } };
const save = over => ({ marvelRankerV2: JSON.stringify({ v: 2, name: 'Pat', friends: [], grades: {}, takes: {}, active: 'a', lists: [list], ...over }) });
const reply = (d, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(JSON.parse(JSON.stringify(d))) });
const day1 = () => ({ day: '2026-12-26', left: 18000, a: 18, b: 21, votes: [30, 70], last: { a: 8, b: 12, votes: [2, 1] } });
// a service whose answers a test can change on the way
const service = over => {
  const s = { d: day1(), sent: [], fail: 0, ...over };
  s.fetch = (u, i) => {
    if (/\/v1\/daily/.test(u)) {
      if (s.fail === 'gone') return Promise.reject(new Error('down'));
      if (s.fail && (s.fail !== 409 || i.method === 'PUT')) return reply({ error: 'x' }, s.fail);
      if (i.method === 'GET') return reply(s.d);
      const b = JSON.parse(i.body); s.sent.push(b); s.d.votes[b.pick === s.d.a ? 0 : 1]++; return reply(s.d);
    }
    return reply(/takes/.test(u) ? { takes: [] } : { people: 1, titles: {} });
  };
  return s;
};
const open = async (s, store) => { const p = boot('', store, { url: 'https://s.test', fetch: s.fetch }); await p.wait(30); return p; };
const shares = p => p.$$('.screen.active .dm-p').map(x => x.textContent);
(async () => {
  // someone new, with no list yet, can vote from the first page
  let s = service(), p = await open(s);
  assert.equal(p.$$('.screen.active .dm-pick').length, 2); assert(/100 votes so far/.test(p.text())); assert.deepEqual(shares(p), ['', '']); assert(p.$('.dm-bar').hidden);
  assert(/New one in 5 hours/.test(p.text())); assert(/Captain America: The Winter Soldier beat Captain America: Civil War, 67% to 33%, from 3 votes/.test(p.text())); ok('percentages stay covered until a vote');
  await p.click('[data-vote="21"]'); await p.wait(20);
  assert.deepEqual(Object.keys(s.sent[0]).sort(), ['day', 'key', 'pick']); assert.equal(s.sent[0].pick, 21); assert(/^[0-9a-f]{32}$/.test(s.sent[0].key));
  assert.deepEqual(shares(p), ['30%', '70%']); assert(/Most people agree with you\. 101 votes/.test(p.text())); assert.equal(p.$('[data-vote="21"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(p.state().daily, { day: '2026-12-26', pick: 21 }); assert.equal(p.state().lists.length, 0); ok('a vote goes out with no name and shows the split');
  await p.click('[data-vote="21"]'); assert.equal(s.sent.length, 1); await p.click('[data-vote="18"]'); await p.wait(20);
  assert.equal(s.sent.length, 2); assert.equal(s.sent[1].key, s.sent[0].key); assert.equal(p.state().daily.pick, 18); assert(/Most people picked the other one/.test(p.text())); ok('a vote can be changed, and the same one is not sent again');
  const kept = { marvelRankerV2: JSON.stringify(p.state()) }, again = await open(s, kept); assert.equal(again.$('[data-vote="18"]').getAttribute('aria-pressed'), 'true');
  s.d = { ...day1(), day: '2026-12-27', a: 8, b: 12 }; const next = await open(s, kept); assert.equal(next.$$('.dm-you').length, 0); assert.deepEqual(shares(next), ['', '']); ok('a vote is remembered for its day only');

  // with lists: a line on the lists page, and the whole thing on Global
  s = service(); p = await open(s, save()); assert(/Avengers: Infinity War or Avengers: Endgame\?/.test(p.$('.dm-line').textContent));
  await p.click('.dm-line'); await p.wait(30); assert.equal(p.T.CUR, 'everyone'); assert(/Global ranking/.test(p.text())); assert(/Count my list/.test(p.text()));
  await p.click('.screen.active [data-peek]'); await p.wait(20); assert.deepEqual(shares(p), ['30%', '70%']); assert.equal(s.sent.length, 0);
  await p.click('.screen.active [data-vote="21"]'); await p.wait(20); assert.equal(s.sent.length, 1);
  const art = p.$('.screen.active .dm-art .poster'); s.d.votes = [50, 50]; p.T.do('Daily.fill()'); p.T.do('Daily.load(true)'); await p.wait(20); assert.deepEqual(shares(p), ['50%', '50%']); assert.equal(p.$('.screen.active .dm-art .poster'), art); ok('new counts change the figures and leave the posters alone');
  s.d.votes = [30, 70]; p.T.do('Daily.load(true)'); await p.wait(20); p.T.show('home'); await p.wait(20); assert(/Avengers: Endgame leads, 70% to 30%/.test(p.$('.dm-line').textContent)); ok('the lists page leads to Global, and the votes can be seen without voting');

  // honest with few votes
  for (const [votes, want, say] of [[[0, 0], ['100%', '0%'], /Yours is the first vote today/], [[0, 999], ['1%', '99%'], /1,000 votes/], [[1, 2], ['50%', '50%'], /even split/]]) {
    s = service(); s.d.votes = votes.slice(); p = await open(s); if (!votes[1]) assert(/Nobody has voted yet today/.test(p.text()));
    await p.click('[data-vote="18"]'); await p.wait(20); assert.deepEqual(shares(p), want); assert(say.test(p.text()), p.text());
  }
  ok('first votes, near misses and ties are told as they are');

  // nothing there, or something else there: the page is as it was
  for (const fail of ['gone', 404, 500]) {
    s = service({ fail }); p = await open(s, save()); assert.equal(p.$('.dm-line'), null); await p.click('Global'); await p.wait(30);
    assert(!/Today’s matchup/.test(p.text())); assert(/Count my list/.test(p.text())); assert.equal(p.toast(), ''); assert.deepEqual(p.errs, []);
  }
  for (const d of [null, {}, { people: 1, titles: {} }, { ...day1(), a: 9999 }, { ...day1(), votes: ['<b>', 1] }, { ...day1(), b: 18 }]) {
    s = service({ d }); p = await open(s); assert.equal(p.$('.dm-pick'), null); assert(/Make my first list/.test(p.text())); assert.deepEqual(p.errs, []);
  }
  p = boot('', save()); await p.wait(20); assert.equal(p.$('.dm-line'), null); ok('without the service, or with an answer it can’t use, the page works as before');

  s = service(); p = await open(s);
  for (const [fail, say] of [['gone', /Couldn’t count your vote/], [429, /Too many votes/]]) {
    s.fail = fail; await p.click('[data-vote="18"]'); await p.wait(20); assert(say.test(p.toast())); assert(!p.state().daily); assert.equal(p.$$('.dm-you').length, 0);
  }
  ok('a vote that fails is never shown as counted');
  s.fail = 409; s.d = { ...day1(), day: '2026-12-27', a: 8, b: 12 }; await p.click('[data-vote="18"]'); await p.wait(30); assert(/just ended/.test(p.toast())); assert(p.$('[data-vote="8"]')); assert(!p.state().daily); ok('a vote after midnight brings the new matchup');

  // other devices and backups
  const st = Core.cleanState(JSON.parse(save({ daily: { day: '2026-12-26', pick: 18 } }).marvelRankerV2)), other = Core.cleanState(JSON.parse(save().marvelRankerV2));
  assert.deepEqual(Core.decodeBackup(Core.encodeBackup(st)).daily, st.daily); assert.deepEqual(Core.merge(null, st, other).state.daily, st.daily);
  s = service(); p = await open(s, save({ daily: 'junk' })); assert(p.$('.dm-line')); assert.deepEqual(p.errs, []); ok('the vote travels with a save, and a damaged one is ignored');
  console.log(n + ' matchup checks passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
