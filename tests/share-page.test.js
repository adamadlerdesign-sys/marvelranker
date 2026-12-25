// Walks the share buttons with the preview service up, down, slow and switched off. Needs jsdom, like site.test.js: node tests/share-page.test.js
const assert = require('assert'), { boot } = require('./page.js'), { Core } = require('./load.js'), O = 'https://share.marvelranker.com';
const store = final => { const l = { id: 'a', title: 'MCU', seen: final.slice(), final: final.slice() }; return { marvelRankerV2: JSON.stringify({ v: 2, name: 'Sam', lists: [l], cur: 'a', friends: [] }) }; };
let n = 0; const ok = t => { n++; console.log('ok   ' + t); }, asked = [];
const answers = {
  up: u => { asked.push(String(u)); return Promise.resolve({ ok: true, status: 200, text: async () => 'ok', json: async () => ({}) }); },
  down: () => Promise.reject(new Error('down')),
  full: () => Promise.resolve({ ok: true, status: 200, text: async () => '<!DOCTYPE html>' }),
  slow: () => new Promise(() => {})
};
(async () => {
  const order = [21, 18, 12, 5, 6];
  const go = async (opt, final = order) => {
    const b = boot('', store(final), opt); await b.wait(20); b.T.show('results'); await b.wait(5); await b.click('Share'); await b.wait(10);
    const text = b.$('#modal').textContent; await b.click('#ra-link'); assert.deepStrictEqual(b.errs, []); return { b, text, link: b.copied.at(-1) };
  };
  let r = await go({ share: O, fetch: answers.up }); assert(r.link.startsWith(O + '/s/'), r.link);
  assert(/name and top three, sent through our server but not kept/.test(r.text)); assert.deepStrictEqual(asked.filter(u => u.startsWith(O)), [O + '/s/ok']);
  const [front, back] = r.link.split('#'); assert(front.length < 90, front); assert.deepStrictEqual(Core.decodeShare('#' + back).order, order);
  assert.equal(front.split('/s/')[1], Core.encodePreview('Sam', order)); ok('service up: the link carries the preview, the list stays after the #');
  for (const k of ['down', 'full', 'slow']) { r = await go({ share: O, fetch: answers[k] }); assert(r.link.startsWith('https://marvelranker.com/#c=MR1.'), k); assert.deepStrictEqual(Core.decodeShare(r.link).order, order); }
  ok('service down, over its allowance or slow: the plain link goes out');
  asked.length = 0; r = await go({ fetch: answers.up }); assert(r.link.startsWith('https://marvelranker.com/#c=')); assert(!/our server/.test(r.text)); assert(!asked.some(u => /\/s\//.test(u)));
  r.b.T.show('about'); assert(!/preview service/.test(r.b.text())); ok('switched off: as before, and nothing is asked');
  r = await go({ share: O, fetch: answers.up }, [21, 18]); assert(r.link.startsWith('https://marvelranker.com/#c=')); ok('two titles: the plain link');
  const c = boot('', store(order), { share: O, fetch: answers.up }); await c.wait(20); c.T.show('compare'); await c.wait(10); assert(/sent through our server/.test(c.text()));
  await c.click('Send them my link'); assert(c.copied[0].startsWith(O + '/s/')); c.T.show('about'); assert(/does not keep it/.test(c.text())); ok('Compare sends the same link, and About says what happens');
  const f = boot('#' + c.copied[0].split('#')[1], {}, { share: O, fetch: answers.up }); await f.wait(30); assert.equal(f.T.CUR, 'compare'); assert.equal(f.$$('.fl-row').length, 5); ok('the friend sees the whole list');
  console.log(n + ' flows passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
