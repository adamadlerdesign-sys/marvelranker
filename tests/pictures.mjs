import c from '@sparticuz/chromium'; import { chromium } from 'playwright'; import fs from 'fs';
const [,, site, out, only] = process.argv; fs.mkdirSync(out, { recursive: true });
const html = fs.readFileSync(site + '/index.html', 'utf8'), p = await c.executablePath();
const b = await chromium.launch({ executablePath: p, args: ['--no-sandbox', '--headless=shell'].concat(c.args.filter(a => !/single-process|headless|zygote/.test(a))) });
const seq = k => Array.from({ length: k }, (_, i) => i), now = Date.now();
const nearlyDone = theme => { const l = { id: 'a', title: 'MCU movies', seen: seq(24), final: null, tier: {}, met: {}, rank: { sorted: [seq(23), [], [], []], cur: { item: 23, t: 0, lo: 22, hi: 23 }, queues: [[], [], [], []], later: [], comps: 90, hist: [] } }; return { v: 2, name: 'Sam', lists: [l], active: 'a', friends: [] }; };
const W = [[390, 844, true], [320, 568, true], [768, 1024, true], [1280, 800, false], [1728, 1000, false]], bad = [];
await Promise.all(W.flatMap(([w, h, touch]) => ['dark', 'light'].map(async theme => {
  const cx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, deviceScaleFactor: w < 700 ? 2 : 1 }), pg = await cx.newPage(), tag = `${w}-${theme}`, puts = [];
  let mode = 'down';
  await cx.route('**/*', r => { const u = r.request().url();
    if (u === 'https://marvelranker.com/') return r.fulfill({ contentType: 'text/html', body: html });
    if (u.includes('workers.dev')) { const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }; if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h }); if (r.request().method() === 'PUT') { puts.push(r.request().postData()); return mode === 'down' ? r.abort() : r.fulfill({ json: { ok: true }, headers: h }); } return r.fulfill({ json: /takes/.test(u) ? { takes: [] } : { updated: 1, people: 0, titles: {} }, headers: h }); }
    return r.abort(); });
  pg.on('pageerror', e => bad.push(tag + ' ' + e.message));
  await pg.addInitScript(([s, t]) => { if (!localStorage.getItem('marvelRankerV2')) { localStorage.setItem('marvelRankerV2', s); localStorage.setItem('marvelRankerTheme', t); } }, [JSON.stringify(nearlyDone()), theme]);
  await pg.goto('https://marvelranker.com/'); await pg.evaluate(() => show('rank')); await pg.waitForSelector('.duel'); await pg.waitForTimeout(300);
  for (let k = 0; k < 6 && await pg.evaluate(() => CUR) === 'rank'; k++) { await pg.keyboard.press('ArrowRight'); await pg.waitForTimeout(350); }
  await pg.waitForSelector('.ask.now'); await pg.waitForTimeout(4200);
  const m = await pg.evaluate(() => { const r = document.querySelector('.ask').getBoundingClientRect(), t = document.querySelector('.tabs').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: r.height, tabs: t.height ? t.top : innerHeight, wide: document.documentElement.scrollWidth - innerWidth, btn: Math.min(...[...document.querySelectorAll('.ask .btn-row button')].map(x => x.getBoundingClientRect().height)), toast: document.querySelector('#toast').classList.contains('show') }; });
  if (m.bottom > m.tabs || m.top < 60 || m.wide > 0 || m.btn < 44 || m.toast) bad.push(tag + ' layout ' + JSON.stringify(m)); console.log(tag, JSON.stringify(m));
  await pg.screenshot({ path: `${out}/${tag}-1-finish.png` });
  // keyboard only
  let hit = false; for (let k = 0; k < 25 && !hit; k++) { await pg.keyboard.press('Tab'); hit = await pg.evaluate(() => document.activeElement.id === 'ask-yes'); } if (!hit) bad.push(tag + ' tab never reached the button');
  if (w === 390 || w === 1280) await pg.screenshot({ path: `${out}/${tag}-2-focus.png` });
  await pg.keyboard.press('Enter'); await pg.waitForFunction(() => /didn’t answer/.test(document.querySelector('.ask').textContent)); if (!await pg.evaluate(() => document.activeElement.id === 'ask-yes')) bad.push(tag + ' focus lost on error'); await pg.waitForTimeout(150); await pg.screenshot({ path: `${out}/${tag}-3-down.png` });
  mode = 'ok'; await pg.keyboard.press('Enter'); await pg.waitForFunction(() => /counts now/.test(document.querySelector('.ask').textContent)); if (!await pg.evaluate(() => document.activeElement.id === 'ask-h')) bad.push(tag + ' focus lost on success'); await pg.screenshot({ path: `${out}/${tag}-4-done.png` });
  if (puts.length !== 2 || JSON.parse(puts[0]).key !== JSON.parse(puts[1]).key) bad.push(tag + ' sends ' + puts.length);
  // the quiet version, later
  await pg.evaluate(() => { S.crowd = null; save(); show('home'); show('results'); }); await pg.waitForTimeout(400); await pg.evaluate(() => { const r = document.querySelector('.ask').getBoundingClientRect(); scrollBy(0, r.top - 200); }); await pg.waitForTimeout(200); await pg.screenshot({ path: `${out}/${tag}-5-page.png` });
  await pg.click('#ask-no'); await pg.waitForTimeout(200); if (await pg.$('.ask')) bad.push(tag + ' still there');
  await cx.close();
})));
await b.close(); console.log(bad.length ? 'PROBLEMS\n' + bad.join('\n') : 'all good');
