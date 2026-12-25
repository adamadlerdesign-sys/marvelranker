// Opens the site in jsdom for site.test.js
const { JSDOM, VirtualConsole } = require('jsdom'), { html, scripts } = require('./load.js');
exports.boot = function (hash, store, opt) {
  opt = opt || {}; const errs = [], vc = new VirtualConsole(); vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) errs.push(e.message + (e.detail && e.detail.stack || '')); });
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style>[\s\S]*?<\/style>/, ''), { url: 'https://marvelranker.com/' + (hash || ''), runScripts: 'outside-only', referrer: opt.referrer, pretendToBeVisual: true, virtualConsole: vc }), w = dom.window;
  Object.assign(w, { matchMedia: q => ({ matches: !!(opt.media && opt.media.test(q)), addEventListener() {} }), scrollTo() {}, scrollBy() {}, TextEncoder, TextDecoder });
  w.Element.prototype.scrollIntoView = function () {}; Object.defineProperty(w.HTMLElement.prototype, 'offsetParent', { get() { return this.parentNode; } });
  if (opt.before) opt.before(w);
  if (opt.fetch) w.fetch = opt.fetch; for (const k in store || {}) w.localStorage.setItem(k, store[k]);
  if (opt.blocked) Object.defineProperty(w, 'localStorage', { get() { throw new Error('blocked'); } });
  let copied = []; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: t => { copied.push(t); return Promise.resolve(); } }, configurable: true });
  w.eval((opt.short ? scripts.slice(1).join('\n').replace(/(const CATALOG = \[[\s\S]*?)\n\];/, '$1\n]; CATALOG.pop();').replace('[[118,', '[[0,') : scripts.slice(1).join('\n')).replace(/communityUrl: '[^']*'/, "communityUrl: '" + (opt.url || '') + "'").replace(/shareUrl: '[^']*'/, "shareUrl: '" + (opt.share || '') + "'") + '\n;window.T={get CUR(){return CUR},get S(){return S},get PAIR(){return PAIR},CATALOG,Core,PLOTS,pick,show,L,do:x=>eval(x)};');
  const $ = s => w.document.querySelector(s), $$ = s => [...w.document.querySelectorAll(s)], wait = ms => new Promise(r => setTimeout(r, ms));
  const open = () => $('#modal-wrap').classList.contains('show');
  const click = async t => {
    let e = t; if (typeof t === 'string') { const pool = (open() ? $$('#modal button') : $$('.screen.active button,#toast button,.pick-foot button,.tabs button,header button')).filter(b => !b.hidden); e = /^[#.\[]/.test(t) ? $(t) : pool.find(b => b.textContent.trim() === t) || pool.find(b => b.textContent.trim().startsWith(t)); }
    if (!e) throw new Error('no button "' + t + '" on ' + w.T.CUR + ': ' + $('.screen.active').textContent.replace(/\s+/g, ' ').slice(0, 300) + (open() ? ' | dialog: ' + $('#modal').textContent.slice(0, 200) : '')); if (e.disabled) throw new Error('off: ' + t); e.click(); return wait(5);
  };
  const key = k => { w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true })); return wait(5); };
  return { w, T: w.T, $, $$, click, wait, key, open, text: () => $('.screen.active').textContent, state: () => JSON.parse(w.localStorage.getItem('marvelRankerV2')), errs, copied, toast: () => $('#toast').textContent };
};
