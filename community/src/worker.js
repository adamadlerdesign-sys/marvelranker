/* The shared part of Marvel Ranker: global scores, takes and agrees. One Cloudflare Worker and one D1 database.

   What it keeps: one ranking per person, as title numbers in order, and the takes people chose to post,
   both under a scrambled form of a random key that only that person's browser knows. A take also has the
   name its writer typed. No email, no account, no IP address.

   GET    /v1/scores                 counts for every title, and scores for titles with 20 or more rankings
   PUT    /v1/list   {key,order}     add or replace your list
   DELETE /v1/list   {key}           take your list out
   GET    /v1/takes?title=8          takes on a title, or the newest ones without a title
   PUT    /v1/take   {key,title,text,name,rank,of,grade}
   DELETE /v1/take   {key,title}     remove your take
   PUT    /v1/agree  {key,id,on}
   PUT    /v1/report {key,id}        three reports hide a take until it has been looked at
   /admin                            the page for looking at reported takes, opened with ADMIN_KEY */

const MIN_LIST = 5, MAX_LIST = 500, MAX_TITLE = 999, MAX_BODY = 6000;
const LIMIT = { list: 60, fresh: 10, take: 20, agree: 200, report: 20, admin: 60 };   // a day, per connection
const TAKE_MAX = 280, REPORTS_HIDE = 3;
const REFRESH = 10 * 60, KEEP_DAYS = 548;         // seconds between recounts, days an untouched list stays

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, ord TEXT NOT NULL, day TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS hits (who TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (who, kind)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS takes (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title INTEGER NOT NULL, text TEXT NOT NULL, name TEXT NOT NULL, rank INTEGER NOT NULL, of INTEGER NOT NULL, grade REAL, day TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, UNIQUE (owner, title)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS takes_title ON takes (title, state)',
  'CREATE TABLE IF NOT EXISTS marks (take TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (take, kind, who)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS blocked (owner TEXT PRIMARY KEY) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID'
];
let ready = null;
const setup = db => ready || (ready = db.batch(SCHEMA.map(s => db.prepare(s))).catch(e => { ready = null; throw e; }));

const today = (ago = 0) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10);
const hex = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => (b + 256).toString(16).slice(1)).join('');

function origin(req, env) {
  const from = req.headers.get('Origin') || '', ok = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  return ok.includes('*') ? '*' : ok.includes(from) ? from : null;
}
function answer(body, status, allow, extra) {
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin', ...extra };
  if (allow) h['Access-Control-Allow-Origin'] = allow;
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: h });
}
const no = (status, why, allow, extra) => answer({ error: why }, status, allow, extra);

export function checkOrder(o) {
  return Array.isArray(o) && o.length >= MIN_LIST && o.length <= MAX_LIST &&
    o.every(i => Number.isInteger(i) && i >= 0 && i <= MAX_TITLE) && new Set(o).size === o.length;
}

// The connection is only ever stored scrambled with a secret that is made up fresh each day and thrown away after.
async function who(req, db) {
  const day = today();
  await db.prepare("INSERT OR IGNORE INTO meta (k, v, at) VALUES (?, ?, 0)").bind('salt-' + day, crypto.randomUUID() + crypto.randomUUID()).run();
  const salt = await db.prepare('SELECT v FROM meta WHERE k = ?').bind('salt-' + day).first('v');
  return hex(salt + '|' + (req.headers.get('CF-Connecting-IP') || 'unknown'));
}

// Counts one action and says whether it is still inside today's limit.
async function spend(req, db, kind) {
  const hit = await db.prepare('INSERT INTO hits (who, kind, day, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (who, kind) DO UPDATE SET n = n + 1 RETURNING n').bind(await who(req, db), kind, today()).first('n');
  return hit <= LIMIT[kind];
}
const slow = allow => no(429, 'too many today', allow, { 'Retry-After': '86400' });
async function body(req) {
  const text = await req.text(); if (text.length > MAX_BODY) return { status: 413 };
  try { const b = JSON.parse(text); return b && /^[0-9a-f]{32}$/.test(b.key) ? { b, id: await hex('list|' + b.key) } : { status: 400 }; } catch { return { status: 400 }; }
}

async function putList(req, db, allow) {
  const { b, id, status } = await body(req);
  if (status) return no(status, 'bad request', allow);
  if (req.method === 'PUT' && !checkOrder(b.order)) return no(400, 'bad list', allow);
  const isNew = req.method === 'PUT' && !(await db.prepare('SELECT 1 AS x FROM lists WHERE id = ?').bind(id).first('x'));
  if (!(await spend(req, db, 'list')) || (isNew && !(await spend(req, db, 'fresh')))) return slow(allow);
  if (req.method === 'DELETE') { await db.prepare('DELETE FROM lists WHERE id = ?').bind(id).run(); return answer(null, 204, allow); }
  await db.prepare('INSERT INTO lists (id, ord, day) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET ord = excluded.ord, day = excluded.day').bind(id, JSON.stringify(b.order), today()).run();
  return answer({ ok: true }, 200, allow);
}

/* ---------- takes: plain text only, no links ---------- */
export function cleanText(t, max) {
  return Array.from(String(t == null ? '' : t).normalize('NFC').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/\p{M}{3,}/gu, '').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}
export const hasLink = t => /https?:|www\.|:\/\/|\b[a-z0-9-]{2,}\.(com|net|org|io|co|gg|me|tv|app|dev|xyz|ru|cn|link|site|shop|info|ly|to)\b/i.test(t);
const isTitle = i => Number.isInteger(i) && i >= 0 && i <= MAX_TITLE;

async function putTake(req, db, allow) {
  const { b, id: owner, status } = await body(req);
  if (status || !isTitle(b.title)) return no(status || 400, 'bad request', allow);
  if (req.method === 'DELETE') {
    if (!(await spend(req, db, 'list'))) return slow(allow);
    const old = await db.prepare('SELECT id FROM takes WHERE owner = ? AND title = ?').bind(owner, b.title).first('id');
    if (old) await db.batch([db.prepare('DELETE FROM marks WHERE take = ?').bind(old), db.prepare('DELETE FROM takes WHERE id = ?').bind(old)]);
    return answer(null, 204, allow);
  }
  const text = cleanText(b.text, TAKE_MAX), name = cleanText(b.name, 18).replace(/\|/g, ''), grade = b.grade === null || b.grade === undefined ? null : Math.round(b.grade * 10) / 10;
  if (!text.replace(/[|\s]/g, '') || !name || !Number.isInteger(b.rank) || !Number.isInteger(b.of) || b.rank < 1 || b.rank > b.of || b.of > MAX_LIST || (grade !== null && !(grade >= 0 && grade <= 10))) return no(400, 'bad take', allow);
  if (hasLink(text) || hasLink(name)) return no(422, 'no links', allow);
  if (!(await spend(req, db, 'take'))) return slow(allow);
  if (await db.prepare('SELECT 1 AS x FROM blocked WHERE owner = ?').bind(owner).first('x')) return no(403, 'blocked', allow);
  const now = Math.floor(Date.now() / 1000), old = await db.prepare('SELECT id, text FROM takes WHERE owner = ? AND title = ?').bind(owner, b.title).first();
  // new words start with no agrees, and a take that was hidden stays hidden however it is edited
  if (old && old.text !== text) await db.prepare("DELETE FROM marks WHERE take = ? AND kind = 'agree'").bind(old.id).run();
  const id = await db.prepare(`INSERT INTO takes (id, owner, title, text, name, rank, of, grade, day, at, state) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'up')
    ON CONFLICT (owner, title) DO UPDATE SET text = ?4, name = ?5, rank = ?6, of = ?7, grade = ?8, day = ?9, at = ?10, state = CASE WHEN state = 'ok' AND text <> ?4 THEN 'up' ELSE state END RETURNING id`)
    .bind(crypto.randomUUID(), owner, b.title, text, name, b.rank, b.of, grade, today(), now).first('id');
  return answer({ id }, 200, allow);
}
const TAKE = "t.id, t.title, t.text, t.name, t.rank, t.of, t.grade, t.day, (SELECT COUNT(*) FROM marks m WHERE m.take = t.id AND m.kind = 'agree') AS agrees";
async function getTakes(url, db, allow) {
  const q = url.searchParams.get('title'), one = q !== null; if (one && !(/^\d{1,3}$/.test(q))) return no(400, 'bad title', allow);
  const st = one ? db.prepare(`SELECT ${TAKE} FROM takes t WHERE t.title = ? AND t.state <> 'hidden' ORDER BY agrees DESC, t.at DESC LIMIT 30`).bind(+q) : db.prepare(`SELECT ${TAKE} FROM takes t WHERE t.state <> 'hidden' ORDER BY t.at DESC LIMIT 60`);
  return answer({ takes: (await st.all()).results }, 200, allow, { 'Cache-Control': 'public, max-age=30' });
}
async function mark(req, db, allow, kind) {
  const { b, id: me, status } = await body(req);
  if (status || !/^[0-9a-f-]{36}$/.test(b.id)) return no(status || 400, 'bad request', allow);
  if (!(await spend(req, db, kind))) return slow(allow);
  const t = await db.prepare('SELECT owner, state FROM takes WHERE id = ?').bind(b.id).first();
  if (!t) return no(404, 'gone', allow);
  if (t.owner === me) return no(400, 'your own', allow);
  if (kind === 'agree' && b.on === false) await db.prepare("DELETE FROM marks WHERE take = ? AND who = ? AND kind = 'agree'").bind(b.id, me).run();
  else {
    // reports count once per connection, so one person with many keys can't hide a take alone
    await db.prepare('INSERT OR IGNORE INTO marks (take, who, kind) VALUES (?, ?, ?)').bind(b.id, kind === 'report' ? await who(req, db) : me, kind).run();
    if (kind === 'report' && t.state === 'up') await db.prepare("UPDATE takes SET state = 'hidden' WHERE id = ?1 AND (SELECT COUNT(*) FROM marks WHERE take = ?1 AND kind = 'report') >= ?2").bind(b.id, REPORTS_HIDE).run();
  }
  return answer({ ok: true }, 200, allow);
}

/* ---------- looking at reported takes ---------- */
async function adminApi(req, env, db) {
  if (new URL(req.url).origin !== req.headers.get('Origin')) return no(403, 'not from this page', null);
  if (!env.ADMIN_KEY || String(env.ADMIN_KEY).length < 12) return no(403, 'Set ADMIN_KEY first, with 12 or more characters.', null);
  if (!(await spend(req, db, 'admin'))) return slow(null);
  let b; try { b = JSON.parse((await req.text()).slice(0, 2000)); } catch { return no(400, 'not json', null); }
  if (await hex('admin|' + b.pass) !== await hex('admin|' + env.ADMIN_KEY)) return no(401, 'That key is wrong.', null);
  if (b.do && !/^[0-9a-f-]{36}$/.test(b.id)) return no(400, 'bad take', null);
  if (b.do === 'keep') await db.batch([db.prepare("UPDATE takes SET state = 'ok' WHERE id = ?").bind(b.id), db.prepare("DELETE FROM marks WHERE take = ? AND kind = 'report'").bind(b.id)]);
  if (b.do === 'block') await db.prepare('INSERT OR IGNORE INTO blocked (owner) SELECT owner FROM takes WHERE id = ?').bind(b.id).run();
  if (b.do === 'remove') await db.batch([db.prepare('DELETE FROM marks WHERE take = ?').bind(b.id), db.prepare('DELETE FROM takes WHERE id = ?').bind(b.id)]);
  if (b.do === 'block') await db.batch([db.prepare('DELETE FROM marks WHERE take IN (SELECT id FROM takes WHERE owner IN (SELECT owner FROM blocked))'), db.prepare('DELETE FROM takes WHERE owner IN (SELECT owner FROM blocked)')]);
  const list = await db.prepare(`SELECT ${TAKE}, t.state, (SELECT COUNT(*) FROM marks m WHERE m.take = t.id AND m.kind = 'report') AS reports FROM takes t ORDER BY reports DESC, t.at DESC LIMIT 200`).all();
  return answer({ takes: list.results }, 200, null, { 'Cache-Control': 'no-store' });
}
function adminPage() {
  const n = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Takes to look at</title>
<style nonce="${n}">body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px 16px;background:#141012;color:#fcf7f2}h1{font-size:26px}input,button{font:inherit;min-height:44px;border-radius:10px;border:0;padding:0 14px}input{width:min(100%,300px);background:#2e262a;color:inherit}button{background:#d5202a;color:#fff;font-weight:700;margin:6px 6px 0 0}button.q{background:#2e262a}article{background:#211b1e;border-radius:12px;padding:14px;margin:12px 0}small{color:#cabfc1}p{margin:6px 0;overflow-wrap:anywhere}</style>
<h1>Takes to look at</h1><form><label>Admin key<br><input type="password" autocomplete="current-password" required></label> <button>Open</button></form><p id="say" role="status"></p><main></main>
<script nonce="${n}">let pass='';const $=s=>document.querySelector(s);async function go(d,id){const r=await fetch('/admin/api',{method:'POST',body:JSON.stringify({pass,do:d,id})}),j=await r.json();if(!r.ok){$('#say').textContent=j.error;return}$('form').hidden=true;$('#say').textContent=j.takes.length?'Reported ones come first.':'No takes yet.';$('main').replaceChildren(...j.takes.map(t=>{const a=document.createElement('article'),s=document.createElement('small'),p=document.createElement('p');s.textContent='Title '+t.title+', '+t.name+' ranks it #'+t.rank+' of '+t.of+', '+t.agrees+' agree, '+t.reports+' report'+(t.reports===1?'':'s')+(t.state==='hidden'?', hidden for now':t.state==='ok'?', you kept it':'');p.textContent=t.text;a.append(s,p);for(const [x,l,c] of [['remove','Remove',''],['keep','Keep it','q'],['block','Remove and block writer','q']]){const b=document.createElement('button');b.textContent=l;b.className=c;b.onclick=()=>{if(x!=='block'||confirm('Remove every take by this writer and stop new ones?'))go(x,t.id)};a.append(b)}return a}))}
$('form').onsubmit=e=>{e.preventDefault();pass=$('input').value;go()}</script></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'` } });
}

// A title scores 1 to 10 from its place in each list, the same sum the site uses for "You".
const COUNT = `SELECT j.value AS i, COUNT(*) AS n,
  AVG(1 + 9.0 * (json_array_length(l.ord) - j.key - 0.5) / json_array_length(l.ord)) AS s
  FROM lists l, json_each(l.ord) j GROUP BY j.value`;

async function recount(db, min) {
  const day = today(), rows = (await db.prepare(COUNT).all()).results;
  const people = await db.prepare('SELECT COUNT(*) AS n FROM lists').first('n');
  const old = await db.prepare('SELECT v FROM days WHERE day <= ? ORDER BY day DESC LIMIT 1').bind(today(7)).first('v');
  const was = old ? JSON.parse(old) : {}, titles = {}, scores = {};
  for (const r of rows) {
    if (r.n < min) { titles[r.i] = [r.n]; continue; }   // small counts never leave with a score
    const s = Math.round(r.s * 100) / 100;
    scores[r.i] = s; titles[r.i] = was[r.i] === undefined ? [r.n, s] : [r.n, s, was[r.i]];
  }
  const out = JSON.stringify({ updated: Date.now(), people, titles });
  await db.batch([
    db.prepare("INSERT INTO meta (k, v, at) VALUES ('scores', ?1, ?2) ON CONFLICT (k) DO UPDATE SET v = ?1, at = ?2").bind(out, Math.floor(Date.now() / 1000)),
    db.prepare('INSERT INTO days (day, v) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET v = ?2').bind(day, JSON.stringify(scores)),
    db.prepare('DELETE FROM days WHERE day < ?').bind(today(21)),
    db.prepare('DELETE FROM hits WHERE day < ?').bind(day),
    db.prepare("DELETE FROM meta WHERE k LIKE 'salt-%' AND k < ?").bind('salt-' + day),
    db.prepare('DELETE FROM lists WHERE day < ?').bind(today(KEEP_DAYS)),
    db.prepare('DELETE FROM marks WHERE take IN (SELECT id FROM takes WHERE day < ?)').bind(today(KEEP_DAYS)),
    db.prepare('DELETE FROM takes WHERE day < ?').bind(today(KEEP_DAYS))
  ]);
  return out;
}

async function getScores(db, env, ctx, allow) {
  const min = Math.max(2, +env.MIN_RANKINGS || 20);
  const c = await db.prepare("SELECT v, at FROM meta WHERE k = 'scores'").first(), age = c ? Date.now() / 1000 - c.at : Infinity;
  let body = c && c.v;
  if (!c) body = await recount(db, min);
  else if (age > REFRESH) {
    // whoever moves the clock does the recount, everyone else gets the last one straight away
    const mine = await db.prepare("UPDATE meta SET at = ? WHERE k = 'scores' AND at = ?").bind(Math.floor(Date.now() / 1000), c.at).run();
    if (mine.meta.changes) ctx.waitUntil(recount(db, min));
  }
  return new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin', ...(allow ? { 'Access-Control-Allow-Origin': allow } : {}) } });
}

export default {
  async fetch(req, env, ctx) {
    const { pathname } = new URL(req.url), allow = origin(req, env);
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: allow ? 204 : 403, headers: allow ? { 'Access-Control-Allow-Origin': allow, 'Access-Control-Allow-Methods': 'GET, PUT, DELETE', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : {} });
      if (pathname === '/v1/scores' && req.method === 'GET') { await setup(env.DB); return await getScores(env.DB, env, ctx, allow); }
      if (pathname === '/v1/list' && (req.method === 'PUT' || req.method === 'DELETE')) {
        if (!allow) return no(403, 'not from this site', null);
        await setup(env.DB); return await putList(req, env.DB, allow);
      }
      if (pathname === '/v1/takes' && req.method === 'GET') { await setup(env.DB); return await getTakes(new URL(req.url), env.DB, allow); }
      if ((pathname === '/v1/take' && (req.method === 'PUT' || req.method === 'DELETE')) || ((pathname === '/v1/agree' || pathname === '/v1/report') && req.method === 'PUT')) {
        if (!allow) return no(403, 'not from this site', null);
        await setup(env.DB); return await (pathname === '/v1/take' ? putTake(req, env.DB, allow) : mark(req, env.DB, allow, pathname.slice(4)));
      }
      if (pathname === '/admin' && req.method === 'GET') return adminPage();
      if (pathname === '/admin/api' && req.method === 'POST') { await setup(env.DB); return await adminApi(req, env, env.DB); }
      if (pathname === '/') return new Response('Marvel Ranker community scores are running. Put this address in index.html as communityUrl.', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      return no(404, 'nothing here', allow);
    } catch (e) { console.error(e); return no(500, 'try again', allow); }
  }
};
