/* The shared part of Marvel Ranker: global scores, takes and agrees. One Cloudflare Worker and one D1 database.

   What it keeps: one ranking per person, as title numbers in order, and the takes people chose to post,
   both under a scrambled form of a random key that only that person's browser knows. A take also has the
   name its writer typed. No email, no account, no IP address.
   For people who sign in to use several devices it also keeps their save, which it can't read.

   GET    /v1/scores                 counts for every title, and scores for titles with 20 or more rankings
   PUT    /v1/list   {key,order}     add or replace your list
   DELETE /v1/list   {key}           take your list out
   GET    /v1/takes?title=8          takes on a title, or the newest ones without a title
   PUT    /v1/take   {key,title,text,name,rank,of,grade}
   DELETE /v1/take   {key,title}     remove your take
   PUT    /v1/agree  {key,id,on}
   PUT    /v1/report {key,id}        three reports hide a take until it has been looked at
   GET    /v1/daily                  today's matchup, its votes so far, and how yesterday's ended
   PUT    /v1/daily  {key,day,pick}  vote in it, or change your vote
   POST   /v1/sync   {key,do,...}       one person's own saves, scrambled in their browser before they get here, see "saves" below
   POST   /v1/count  {from,phone,got}   adds to today's visitor totals, see "how many people come"
   /admin                            the page for looking at reported takes, opened with ADMIN_KEY
   /stats                            the visitor numbers, opened with ADMIN_KEY */

const MIN_LIST = 5, MAX_LIST = 500, MAX_TITLE = 999, MAX_BODY = 6000;
const LIMIT = { list: 60, fresh: 10, take: 20, agree: 200, report: 20, admin: 60, save: 10, area: 100, saves: 3000, vote: 100, voter: 30 };   // a day, per connection
const TAKE_MAX = 280, REPORTS_HIDE = 3;
const SAVE_MAX = 90000, SAVES_A_DAY = 600, DB_FULL = 380e6, DB_STOP = 450e6;   // letters in one save, changes to it a day, and the bytes from which no new saves, then no bigger ones, are taken
const REFRESH = 10 * 60, KEEP_DAYS = 548;         // the least seconds between recounts, days an untouched list stays
const READS = 1500000;                            // database rows a day that recounts may read, of the 5 million the free plan has
// A recount reads every list, so it costs more as lists are added. The dearer the last one was, the longer until the next.
export const gap = read => Math.max(REFRESH, Math.ceil(864e2 * read / READS));

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, ord TEXT NOT NULL, day TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS hits (who TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (who, kind)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS takes (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title INTEGER NOT NULL, text TEXT NOT NULL, name TEXT NOT NULL, rank INTEGER NOT NULL, of INTEGER NOT NULL, grade REAL, day TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, UNIQUE (owner, title)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS takes_title ON takes (title, state)',
  'CREATE TABLE IF NOT EXISTS marks (take TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (take, kind, who)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS blocked (owner TEXT PRIMARY KEY) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS saves (id TEXT PRIMARY KEY, rev TEXT NOT NULL, data TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS saves_day ON saves (day)',
  'CREATE TABLE IF NOT EXISTS tally (day TEXT NOT NULL, src TEXT NOT NULL, dev TEXT NOT NULL, visits INTEGER NOT NULL DEFAULT 0, fresh INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0, picked INTEGER NOT NULL DEFAULT 0, ranking INTEGER NOT NULL DEFAULT 0, finished INTEGER NOT NULL DEFAULT 0, shared INTEGER NOT NULL DEFAULT 0, counted INTEGER NOT NULL DEFAULT 0, more INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, src, dev)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS daily (day TEXT PRIMARY KEY, a INTEGER NOT NULL, b INTEGER NOT NULL, na INTEGER NOT NULL DEFAULT 0, nb INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS votes (day TEXT NOT NULL, who TEXT NOT NULL, pick INTEGER NOT NULL, PRIMARY KEY (day, who)) WITHOUT ROWID'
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
async function who(req, db, part = ip => ip) {
  const day = today();
  await db.prepare("INSERT OR IGNORE INTO meta (k, v, at) VALUES (?, ?, 0)").bind('salt-' + day, crypto.randomUUID() + crypto.randomUUID()).run();
  const salt = await db.prepare('SELECT v FROM meta WHERE k = ?').bind('salt-' + day).first('v');
  return hex(salt + '|' + part(req.headers.get('CF-Connecting-IP') || 'unknown'));
}

// Counts one action and says whether it is still inside today's limit.
async function spend(req, db, kind, part) {
  const hit = await db.prepare('INSERT INTO hits (who, kind, day, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (who, kind) DO UPDATE SET n = n + 1 RETURNING n').bind(await who(req, db, part), kind, today()).first('n');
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

/* ---------- the daily matchup ----------
   One pair a day for everyone, changing at midnight in Toronto. PAIRS holds title numbers, as in CATALOG in index.html. The list starts over
   when it runs out. A day keeps the pair it opened with, so changing PAIRS never touches a day that already has votes.
   Who voted is kept only until that day is over, under a code that is different each day. After that only the two totals are left. */
export const PAIRS = [
  [18, 21], [8, 12], [76, 26], [9, 31], [71, 67], [81, 84], [0, 5], [16, 17], [69, 33], [40, 38],
  [105, 113], [75, 78], [13, 24], [92, 69], [35, 36], [15, 22], [60, 65], [43, 56], [4, 20], [48, 50],
  [10, 12], [11, 0], [2, 6], [71, 21], [77, 79], [23, 39], [106, 107], [3, 7], [26, 33], [80, 82],
  [42, 44], [61, 36], [14, 9], [17, 29], [51, 105], [84, 18], [25, 32], [64, 66], [16, 28], [49, 38],
  [59, 75], [8, 5], [19, 30], [103, 104], [72, 69], [13, 27], [94, 100], [93, 92], [45, 52], [31, 16],
  [62, 70], [81, 76], [41, 54], [1, 95], [12, 18], [96, 101], [108, 40], [34, 39], [67, 60], [87, 83],
  [110, 5], [24, 17], [22, 78], [47, 46], [65, 4], [21, 26], [114, 115], [35, 9], [73, 62], [57, 56],
  [71, 8], [20, 23], [86, 80], [11, 15], [85, 98], [0, 75], [37, 26], [63, 61], [55, 45], [10, 5]
];
const PAIRS_FROM = Date.parse('2026-12-26T00:00:00Z');
export const pairFor = day => { const n = Math.round((Date.parse(day + 'T00:00:00Z') - PAIRS_FROM) / 864e5); return PAIRS[((n % PAIRS.length) + PAIRS.length) % PAIRS.length]; };
const dayBefore = day => new Date(Date.parse(day + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);
// seconds until the day changes in Toronto, also on the two days a year when the clocks do
export function dayLeft(now) {
  const next = new Date(Date.parse(statDay(now) + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  for (const h of ['04', '05']) { const t = Date.parse(next + 'T' + h + ':00:00Z'); if (statDay(t) === next) return Math.max(1, Math.ceil((t - now) / 1000)); }
}
async function dailyNow(db) {
  const now = Date.now(), day = statDay(now), last = dayBefore(day), of = r => ({ a: r.a, b: r.b, votes: [r.na, r.nb] });
  const rows = (await db.prepare('SELECT day, a, b, na, nb FROM daily WHERE day IN (?, ?)').bind(day, last).all()).results;
  const t = rows.find(r => r.day === day), y = rows.find(r => r.day === last && r.na + r.nb > 0), [a, b] = pairFor(day);
  return { day, left: dayLeft(now), ...of(t || { a, b, na: 0, nb: 0 }), last: y ? of(y) : null };
}
const FRESH = { 'Cache-Control': 'no-store' };
async function putVote(req, db, allow) {
  const { b, status } = await body(req);
  if (status || !isTitle(b.pick) || typeof b.day !== 'string') return no(status || 400, 'bad request', allow);
  const d = await dailyNow(db);
  if (b.day !== d.day) return no(409, 'a new day', allow, FRESH);
  if (b.pick !== d.a && b.pick !== d.b) return no(400, 'not in this matchup', allow);
  // the code is mixed with the day, so votes can't be tied to a list, a take or another day's vote
  const id = await hex('vote|' + d.day + '|' + b.key), was = await db.prepare('SELECT pick FROM votes WHERE day = ? AND who = ?').bind(d.day, id).first('pick');
  if (was === b.pick) return answer(d, 200, allow, FRESH);
  if (!(await spend(req, db, 'vote')) || (was === null && !(await spend(req, db, 'voter', near(4))))) return slow(allow);
  // all or nothing, and worked out from the vote that is stored, so a vote sent twice counts once
  const had = t => `(SELECT COUNT(*) FROM votes WHERE day = ?1 AND who = ?2 AND pick = ${t})`;
  const done = await db.batch([
    db.prepare('INSERT OR IGNORE INTO daily (day, a, b) VALUES (?, ?, ?)').bind(d.day, d.a, d.b),
    db.prepare(`UPDATE daily SET na = na + (a = ?3) - ${had('daily.a')}, nb = nb + (b = ?3) - ${had('daily.b')} WHERE day = ?1 RETURNING na, nb`).bind(d.day, id, b.pick),
    db.prepare('INSERT INTO votes (day, who, pick) VALUES (?1, ?2, ?3) ON CONFLICT (day, who) DO UPDATE SET pick = ?3').bind(d.day, id, b.pick)
  ]);
  const t = done[1].results[0];
  return answer({ ...d, votes: [t.na, t.nb] }, 200, allow, FRESH);
}

/* ---------- how many people come ----------
   Totals for a day, by the site people came from and phone or computer. There is no row for a visitor, and no code, address or time.
   One message is one row written. After COUNT_MAX messages in a day nothing more is written, so counting can't use up the database's free limit. */
const STEPS = ['visits', 'fresh', 'started', 'picked', 'ranking', 'finished', 'shared', 'counted', 'more'];
const COUNT_MAX = 30000, SOURCES_MAX = 60, FLOOD = 60;   // messages a day, sources a day, messages a minute from one connection
const ROBOT = /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|python|curl|wget/i;
const statDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const BRANDS = ['google', 'bing', 'duckduckgo', 'yahoo', 'ecosia', 'facebook', 'instagram', 'threads', 'tiktok', 'youtube', 'reddit', 'linkedin', 'pinterest', 'discord', 'slack', 'whatsapp', 'telegram', 'snapchat'];
const SHORT = { 't.co': 'x', 'x.com': 'x', 'twitter.com': 'x', 'youtu.be': 'youtube', 'lnkd.in': 'linkedin', 'mail.google.com': 'gmail', 'com.google.android.gm': 'gmail', 'discordapp.com': 'discord' };

// only a site's name or a link's own label is kept, never an address with a path
export function sourceName(s) {
  s = String(s || '').toLowerCase().trim().replace(/^(www|m|l|lm|old|out|mobile)\./, '');
  if (!s) return 'direct';
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(s)) return 'other';
  return SHORT[s] || BRANDS.find(b => s.split('.').includes(b)) || s;
}
let tally = { day: '', at: 0, sent: 0, srcs: new Set() }, minute = 0, lately = new Map();
async function count(req, db, ctx, allow) {
  const done = () => answer(null, 204, allow), h = k => req.headers.get(k) || '';
  if (h('DNT') === '1' || h('Sec-GPC') === '1' || ROBOT.test(h('User-Agent'))) return done();
  // the connection is looked at in memory for a minute, to stop floods, and written nowhere
  const now = Date.now(), m = Math.floor(now / 6e4), ip = h('CF-Connecting-IP'); if (m !== minute) { minute = m; lately = new Map(); }
  lately.set(ip, (lately.get(ip) || 0) + 1); if (lately.get(ip) > FLOOD) return done();
  const text = await req.text(); let b; if (text.length > 600) return no(413, 'too long', allow);
  try { b = JSON.parse(text); } catch { return no(400, 'not json', allow); }
  const got = STEPS.filter(k => b && Array.isArray(b.got) && b.got.includes(k)); if (!got.length) return no(400, 'bad count', allow);
  // the page sending this is closing, and Cloudflare drops unfinished work when it hangs up, so the write is kept going on its own
  ctx.waitUntil(addUp(db, b, got, now).catch(e => console.error(e)));
  return done();
}
async function addUp(db, b, got, now) {
  await setup(db);
  const day = statDay(now);
  if (tally.day !== day || now - tally.at > 6e4) {
    const rows = (await db.prepare('SELECT src, sent FROM tally WHERE day = ?').bind(day).all()).results;
    tally = { day, at: now, sent: rows.reduce((a, r) => a + r.sent, 0), srcs: new Set(rows.map(r => r.src)) };
  }
  if (tally.sent >= COUNT_MAX) return;
  let src = sourceName(b.from); if (!tally.srcs.has(src) && tally.srcs.size >= SOURCES_MAX) src = 'other';
  tally.sent++; tally.srcs.add(src);
  // the names in got come from STEPS above, never from the message
  await db.prepare(`INSERT INTO tally (day, src, dev, ${got.join(', ')}, sent) VALUES (?1, ?2, ?3, ${got.map(() => '?4').join(', ')}, 1)
    ON CONFLICT (day, src, dev) DO UPDATE SET ${got.map(k => `${k} = ${k} + ?4`).join(', ')}, sent = sent + 1`).bind(day, src, b.phone === true ? 'phone' : 'computer', b.every === 10 ? 10 : 1).run();
}
async function statsApi(req, env, db) {
  const { stop } = await admitted(req, env, db); if (stop) return stop;
  const day = statDay(Date.now()), from = new Date(Date.parse(day + 'T12:00:00Z') - 181 * 864e5).toISOString().slice(0, 10);
  const rows = (await db.prepare(`SELECT day, src, dev, ${STEPS.join(', ')}, sent FROM tally WHERE day >= ? ORDER BY day`).bind(from).all()).results, sent = {};
  for (const r of rows) sent[r.day] = (sent[r.day] || 0) + r.sent;
  return answer({ today: day, steps: STEPS, rows: rows.map(r => [r.day, r.src, r.dev, ...STEPS.map(k => r[k])]), full: Object.keys(sent).filter(d => sent[d] >= COUNT_MAX) }, 200, null, { 'Cache-Control': 'no-store' });
}
const STATS_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><meta name="color-scheme" content="dark light"><title>Visitors, Marvel Ranker</title>
<style nonce="@N@">
:root{--bg:#141012;--card:#211b1e;--in:#2e262a;--txt:#fcf7f2;--mut:#cabfc1;--line:#3d3438;--red:#e8323c;--btn:#d5202a;--link:#ff8a8f;--sh:#d5202a}
@media (prefers-color-scheme:light){:root{--bg:#f6f0ea;--card:#fff;--in:#efe6df;--txt:#1d1517;--mut:#63565a;--line:#dfd4cd;--red:#d5202a;--link:#b3141d;--sh:#f0b9bb}}
*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;margin:0;background:var(--bg);color:var(--txt)}
.w{max-width:760px;margin:0 auto;padding:22px 16px 48px}
h1{font:italic 900 40px/1 "Barlow Condensed","Arial Narrow",system-ui,sans-serif;text-transform:uppercase;letter-spacing:.012em;margin:0;text-shadow:.035em .035em 0 var(--sh)}
h2{font-size:18px;line-height:1.3;margin:0 0 4px}p{margin:0;overflow-wrap:anywhere}a{color:var(--link)}small,.m{color:var(--mut);font-size:14px}
[hidden]{display:none!important}
input,button,select{font:inherit;min-height:44px;border-radius:10px;border:0;padding:0 14px;color:var(--txt);background:var(--in)}
input{width:min(100%,320px);border:1px solid var(--line)}button{cursor:pointer;font-weight:700}button.go{background:var(--btn);color:#fff}
:focus-visible{outline:3px solid var(--link);outline-offset:2px}
form{margin-top:22px;display:flex;flex-wrap:wrap;gap:10px;align-items:end}form label{flex:1 1 220px}
.top{display:flex;justify-content:space-between;align-items:end;gap:12px}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 14px}.seg{display:flex;background:var(--in);border-radius:10px;flex:1 1 300px}.seg button{flex:1;background:none;padding:0 6px;white-space:nowrap}.seg button[aria-pressed=true]{background:var(--btn);color:#fff}
.bar select{flex:1 1 140px;min-width:0}
.card{background:var(--card);border-radius:14px;padding:16px;margin:12px 0}
.hero b{display:block;font-size:56px;line-height:1.05;font-weight:700;letter-spacing:-.02em}
.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.tiles .card{margin:0;padding:12px 14px}.tiles b{display:block;font-size:26px;line-height:1.2}.tiles span{display:block;font-size:14px;line-height:1.3;color:var(--mut)}
.lose{margin:2px 0 12px;font-weight:600}
.f{padding:9px 0}.f .r{display:flex;justify-content:space-between;gap:12px;align-items:baseline}.f b{font-size:18px;font-variant-numeric:tabular-nums}.f .t{height:14px;margin:5px 0 3px;border-bottom:0;background:var(--in);border-radius:0 4px 4px 0}.f i{display:block;height:100%;background:var(--red);border-radius:0 4px 4px 0}
.after{border-top:1px solid var(--line);margin-top:8px;padding-top:12px}
.ch{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}.ch .card{margin:0}
.plot{position:relative;margin-top:10px;padding-left:34px}.grid{position:absolute;inset:0 0 auto 34px;height:120px;pointer-events:none}.grid s{position:absolute;left:0;right:0;border-top:1px solid var(--line);text-decoration:none}.grid s u{position:absolute;right:100%;top:-9px;margin-right:8px;font-size:12px;line-height:18px;color:var(--mut);text-decoration:none;font-variant-numeric:tabular-nums}
.cols{position:relative;display:flex;height:120px;align-items:stretch}.cols button{flex:1 1 0;min-width:0;min-height:0;padding:0 1px;background:none;border-radius:0;display:flex;align-items:flex-end;justify-content:center}.cols i{display:block;width:100%;max-width:24px;background:var(--red);border-radius:4px 4px 0 0}.cols button:hover i,.cols button[aria-pressed=true] i{background:var(--txt)}
.ax{display:flex;justify-content:space-between;font-size:12px;color:var(--mut);margin-top:6px}.say{min-height:24px;margin-top:2px}
.sc{overflow-x:auto;margin-top:8px}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:9px 0 9px 12px;border-top:1px solid var(--line);white-space:nowrap}thead th{border-top:0;color:var(--mut);font-weight:500;font-size:14px;vertical-align:bottom;white-space:normal}th:first-child{text-align:left;padding-left:0;font-weight:600;white-space:normal;overflow-wrap:anywhere;min-width:5.6em}
summary{min-height:44px;margin:-8px 0;display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-weight:700;list-style:none}summary::-webkit-details-marker{display:none}summary::after{content:'Show';color:var(--link);font-weight:500}details[open] summary::after{content:'Hide'}ul{margin:8px 0 0;padding-left:20px;color:var(--mut);font-size:15px}li{margin:6px 0}
@media (max-width:360px){th,td{padding-left:8px}th:first-child{min-width:4.8em}}
@media (max-width:420px){.hero b{font-size:48px}.tiles{gap:8px}.tiles .card{padding:10px}.tiles b{font-size:22px}.tiles span{font-size:13px}}
</style>
<div class="w"><div class="top"><h1>Visitors</h1><a href="/admin">Takes</a></div>
<form><input type="text" autocomplete="username" value="admin" hidden><label>Admin password<br><input type="password" id="pw" autocomplete="current-password" required></label><button class="go">Open</button></form>
<p id="say" role="status" class="m"></p><main hidden></main></div>
<script nonce="@N@">
const SITE='@SITE@',$=s=>document.querySelector(s),num=n=>Math.round(n).toLocaleString('en-US');
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e};
const add=(p,...k)=>{p.append(...k);return p};
const LABEL={direct:'Typed in, or no source given',friend:'A friend’s list',moved:'The old address',x:'X (Twitter)',google:'Google',gmail:'Gmail',tiktok:'TikTok',youtube:'YouTube',linkedin:'LinkedIn',duckduckgo:'DuckDuckGo',whatsapp:'WhatsApp',other:'Other places'};
const nice=s=>LABEL[s]||(s.includes('.')?s:s[0].toUpperCase()+s.slice(1));
const back=(d,n)=>new Date(Date.parse(d+'T12:00:00Z')-n*864e5).toISOString().slice(0,10);
const short=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const pct=(a,b)=>!b?'–':a&&a/b<.01?'under 1%':Math.round(100*a/b)+'%';
let pass='',D=null,days=7,dev='',src='';
const sum=rows=>{const o={};D.steps.forEach((k,i)=>o[k]=rows.reduce((a,r)=>a+r[i+3],0));return o};
const pickRows=(from,to,s)=>D.rows.filter(r=>r[0]>=from&&r[0]<=to&&(!dev||r[2]===dev)&&(!s||r[1]===s));

function funnel(t){
  const c=add(el('section','card'),el('h2','','From a first visit to a finished list'));
  const S=[['fresh','New visits','No list in that browser yet','opened the site'],['started','Started a first list','','started a list'],['picked','Picked titles','','picked titles'],['ranking','Began ranking','','began ranking'],['finished','Finished it','','']];
  let worst=null;S.forEach((s,i)=>{if(!i)return;const a=t[S[i-1][0]],b=t[s[0]];if(a>=30&&b<a){const lost=1-b/a;if(!worst||lost>worst.lost)worst={lost,i}}});
  const no=['','never start a list','never pick their titles','never make a first choice','haven’t finished'];
  c.append(el('p','lose',worst?'Biggest drop: '+Math.round(100*worst.lost)+'% of people who '+S[worst.i-1][3]+' '+no[worst.i]+'.':t.fresh<30?'Under 30 new visits so far, too few to say where people leave.':'No clear drop at any step yet.'));
  const row=(k,name,note,of,ofWhat,max)=>{const f=el('div','f'),r=add(el('div','r'),el('span','',name),el('b','',num(t[k]))),bar=el('div','t'),i=el('i');i.style.width=(max?Math.min(100,100*t[k]/max):0)+'%';bar.append(i);return add(f,r,bar,el('small','',note||pct(t[k],of)+' of '+ofWhat))};
  S.forEach((s,i)=>c.append(row(s[0],s[1],s[2],i?t[S[i-1][0]]:0,'the step before'+(i===4?', '+pct(t.finished,t.fresh)+' of new visits':''),t.fresh)));
  const a=add(el('div','after'),el('h2','','After finishing'),row('shared','Shared a list','',t.finished,'first lists finished',t.fresh),row('counted','Joined the global ranking','',t.finished,'first lists finished',t.fresh),el('small','',num(t.more)+' more list'+(t.more===1?' was':'s were')+' finished by people who already had one.'));
  return add(c,a);
}
function chart(title,key,cols){
  const c=add(el('section','card'),el('h2','',title)),top=Math.max(...cols.map(x=>x.t[key]),0);
  const step=[1,2,5,10,20,50,100,200,500,1e3,2e3,5e3,1e4,2e4,5e4,1e5,1e6].find(s=>top/s<=3)||1e6,max=Math.max(step,Math.ceil(top/step)*step);
  const p=el('div','plot'),g=el('div','grid'),b=el('div','cols'),say=el('p','say m','Tap a bar for its number.');say.setAttribute('role','status');
  for(let v=0;v<=max;v+=step){const s=el('s');s.style.bottom=100*v/max+'%';s.append(el('u','',v>=1e4?v/1e3+'K':num(v)));g.append(s)}
  cols.forEach(x=>{const k=el('button'),i=el('i'),words=num(x.t[key])+', '+x.name;k.type='button';k.setAttribute('aria-label',words);i.style.height=100*x.t[key]/max+'%';k.append(i);const tell=()=>{b.querySelectorAll('[aria-pressed]').forEach(q=>q.removeAttribute('aria-pressed'));k.setAttribute('aria-pressed','true');say.replaceChildren(add(el('b','',num(x.t[key])),document.createTextNode(' '+x.name)))};k.onclick=k.onfocus=k.onpointerenter=tell;b.append(k)});
  const n=cols.length;return add(c,add(p,g,b,add(el('div','ax'),el('span','',cols[0].tag),el('span','',cols[n-1].tag))),say);
}
function table(head,rows){
  const t=el('table'),h=el('tr');head.forEach(x=>{const th=el('th','',x);th.scope='col';h.append(th)});t.append(add(el('thead'),h));
  const b=el('tbody');rows.forEach(r=>b.append(add(el('tr'),...r.map((x,i)=>{const c=el(i?'td':'th','',x);if(!i)c.scope='row';return c}))));
  return add(el('div','sc'),add(t,b));
}
const split=(title,note,keys)=>{const c=add(el('section','card'),el('h2','',title));if(note)c.append(el('p','m',note));return add(c,table(['','Visits','Finished','Finish rate'],keys.map(k=>[k.name,num(k.t.visits),num(k.t.finished),pct(k.t.finished,k.t.fresh)])))};

function draw(){
  const to=D.today,from=back(to,days-1),t=sum(pickRows(from,to,src)),m=$('main'),first=D.rows.length?D.rows[0][0]:to;m.replaceChildren();
  const bar=el('div','bar'),seg=el('div','seg');seg.setAttribute('role','group');seg.setAttribute('aria-label','Period');
  [[1,'Today'],[7,'7 days'],[28,'28 days'],[90,'90 days']].forEach(([n,x])=>{const b=el('button','',x);b.type='button';b.setAttribute('aria-pressed',days===n);b.onclick=()=>{days=n;draw();$('.seg [aria-pressed=true]').focus()};seg.append(b)});
  const pickBox=(name,val,opts,set)=>{const s=el('select');s.setAttribute('aria-label',name);opts.forEach(([v,x])=>{const o=el('option','',x);o.value=v;s.append(o)});s.value=val;s.onchange=()=>{set(s.value);draw();$('select[aria-label="'+name+'"]').focus()};return s};
  const by={};pickRows(from,to,'').forEach(r=>{(by[r[1]]=by[r[1]]||[]).push(r)});const srcs=Object.keys(by).map(k=>({k,name:nice(k),t:sum(by[k])})).sort((a,b)=>b.t.visits-a.t.visits||b.t.finished-a.t.finished);
  if(src&&!by[src])srcs.push({k:src,name:nice(src),t:sum([])});
  add(bar,seg,pickBox('Device',dev,[['','Every device'],['phone','Phones and tablets'],['computer','Computers']],v=>dev=v),pickBox('Source',src,[['','Every source'],...srcs.map(s=>[s.k,s.name])],v=>src=v));m.append(bar);
  const full=D.rows.filter(r=>r[0]>=from&&D.full.includes(r[0])).length;if(full)m.append(el('p','card','Counting stopped partway through at least one of these days, because it reached the daily limit. The real numbers are higher.'));
  const h=add(el('section','card hero'),el('span','',days===1?'Visits today':'Visits in the last '+days+' days'),el('b','',num(t.visits)));
  const pf=back(from,days),pt=sum(pickRows(pf,back(from,1),src));
  let line=num(t.fresh)+' of them from browsers with no list yet.';if(days>1&&first<=pf&&pt.visits)line+=' '+(t.visits===pt.visits?'As many visits as':Math.abs(Math.round(100*(t.visits-pt.visits)/pt.visits))+'% '+(t.visits>pt.visits?'more':'fewer')+' visits than')+' in the '+days+' days before.';
  if(!D.rows.length)line='Nothing is counted yet. A visit shows up here once someone leaves the site or switches to another tab.';
  m.append(add(h,el('p','m',line)));if(!D.rows.length)bar.hidden=true;
  const tile=(v,x)=>add(el('div','card'),el('b','',v),el('span','',x));if(D.rows.length)m.append(add(el('div','tiles'),tile(num(t.finished),'first lists finished'),tile(pct(t.finished,t.fresh),'of new visits finish'),tile(num(t.shared),'visits with a share')));
  if(D.rows.length){m.append(funnel(t));
  const cols=[];if(days>1){const w=days===90?7:1;for(let e=days-1;e>=0;e-=w){const a=back(to,Math.min(e,days-1)),z=back(to,Math.max(0,e-w+1));if(z<first&&cols.length===0&&e-w>=6)continue;cols.push({name:w>1?short(a)+' to '+short(z):short(a),tag:short(a),t:sum(pickRows(a,z,src))})}
    m.append(add(el('div','ch'),chart(days===90?'Visits by week':'Visits by day','visits',cols),chart(days===90?'First lists finished by week':'First lists finished by day','finished',cols)));
    m.append(add(el('details','card'),el('summary','',days===90?'The numbers by week':'The numbers by day'),table(['','Visits','New','Started','Finished','Shared'],[...cols].reverse().map(x=>[x.name,num(x.t.visits),num(x.t.fresh),num(x.t.started),num(x.t.finished),num(x.t.shared)]))))}}
  if(srcs.length)m.append(split('Where they came from','Finish rate is first lists finished for every hundred new visits.',srcs.filter(s=>!src||s.k===src)));
  const base=pickRows(from,to,src);if(D.rows.length&&!dev)m.append(split('Phone or computer','',[['phone','Phones and tablets'],['computer','Computers']].map(([k,name])=>({name,t:sum(base.filter(r=>r[2]===k))}))));
  const me=el('a','','Leave this browser out');me.href=SITE+'/#leave-me-out';me.target='_blank';me.rel='noopener';
  const notes=el('ul');['Days run from midnight to midnight in Toronto.','A visit is one opening of the site. A reload isn’t a new visit, but the same person coming back later is.','Each step counts a person’s first list only. Someone who starts on Monday and finishes on Wednesday shows up on both days, so read finish rates over a week or more.','To name a link you post, end it with ?utm_source= and a word, like '+SITE+'/?utm_source=tiktok. Apps often hide where a visitor came from.','Browsers that ask not to be tracked aren’t counted, nor are known robots.'].forEach(x=>notes.append(el('li','',x)));
  m.append(add(el('section','card'),el('h2','','Your own visits'),el('p','m','Open this once in every browser you use, and your visits there stop counting.'),me),add(el('details','card'),el('summary','','How this is counted'),notes));
}
async function load(){
  $('#say').textContent='Opening…';
  try{const r=await fetch('/stats/api',{method:'POST',body:JSON.stringify({pass})}),j=await r.json();if(!r.ok){$('#say').textContent=j.error;return}D=j;$('form').hidden=true;$('#say').textContent='';$('main').hidden=false;draw()}
  catch(e){$('#say').textContent='Couldn’t get the numbers. Try again.'}
}
$('form').onsubmit=e=>{e.preventDefault();pass=$('#pw').value;load()};
</script></html>`;
function statsPage(env) {
  const n = crypto.randomUUID(), site = String(env.ALLOWED_ORIGINS || '').split(',')[0].trim();
  return new Response(STATS_PAGE.replaceAll('@N@', n).replaceAll('@SITE@', /^https:\/\/[a-z0-9.-]+$/.test(site) ? site : ''), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'` } });
}

/* ---------- saves: one sealed copy per person, so their lists reach their other devices ----------
   The key is made in the browser from a secret that never comes here, and only a scrambled form of it is stored. The data is
   encrypted with a second key from the same secret, so nobody can read it from this database.
     do:'get'  {have}       the save, or same:true when the device already has that version, or none:true
     do:'put'  {rev, data}  replaces version rev, or starts one when rev is ''. Out of date: 409 with the current save, and nothing changes
     do:'drop'              deletes it */
let size = 0;                                     // bytes in the database, as last reported
const near = n => ip => ip.includes(':') ? ip.split('::')[0].split(':').slice(0, n).join(':') : ip;   // one home or phone has a whole range of new-style addresses
async function sync(req, db, allow) {
  if (+req.headers.get('Content-Length') > SAVE_MAX + 500) return no(413, 'too big', allow);
  const text = await req.text(); if (text.length > SAVE_MAX + 500) return no(413, 'too big', allow);
  let b; try { b = JSON.parse(text); } catch { b = null; }
  if (!b || typeof b.key !== 'string' || !/^[0-9a-f]{32}$/.test(b.key)) return no(400, 'bad request', allow);
  const id = await hex('save|' + b.key), day = today(), fresh = { 'Cache-Control': 'no-store' };
  const read = have => db.prepare('SELECT rev, day, CASE WHEN rev = ?2 THEN NULL ELSE data END AS data FROM saves WHERE id = ?1').bind(id, String(have || '')).first();
  const give = (row, status) => answer(!row ? { none: true } : row.data === null ? { rev: row.rev, same: true } : { rev: row.rev, data: row.data }, row ? status : 200, allow, fresh);
  if (b.do === 'get') {
    const row = await read(b.have);
    if (row && row.day < today(30)) await db.prepare('UPDATE saves SET day = ?, n = 0 WHERE id = ?').bind(day, id).run();   // opening it counts as using it
    return give(row, 200);
  }
  if (b.do === 'drop') { await db.prepare('DELETE FROM saves WHERE id = ?').bind(id).run(); return answer({ none: true }, 200, allow, fresh); }
  if (b.do !== 'put' || typeof b.rev !== 'string' || b.rev.length > 40 || typeof b.data !== 'string' || b.data.length > SAVE_MAX || !/^[\w-]{24,}$/.test(b.data)) return no(400, 'bad request', allow);
  const rev = crypto.randomUUID();
  if (!b.rev) {
    const row = await read(); if (row) return give(row, 409);
    if (!(await spend(req, db, 'save', near(4))) || !(await spend(req, db, 'area', near(3))) || !(await spend(req, db, 'saves', () => 'everyone'))) return slow(allow);
    size = (await db.prepare('SELECT 1').run()).meta.size_after || size;
    if (size > DB_FULL) return no(507, 'full', allow);
    const made = await db.prepare('INSERT INTO saves (id, rev, data, day, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT (id) DO NOTHING').bind(id, rev, b.data, day).run();
    return made.meta.changes ? answer({ rev }, 200, allow, fresh) : give(await read(), 409);
  }
  const done = await db.prepare(`UPDATE saves SET data = ?3, rev = ?4, day = ?5, n = CASE WHEN day = ?5 THEN n + 1 ELSE 1 END
    WHERE id = ?1 AND rev = ?2 AND (day <> ?5 OR n < ?6) AND (?7 = 0 OR length(data) >= length(?3))`).bind(id, b.rev, b.data, rev, day, SAVES_A_DAY, size > DB_STOP ? 1 : 0).run();
  size = done.meta.size_after || size;
  if (done.meta.changes) return answer({ rev }, 200, allow, fresh);
  const row = await read();
  return !row || row.rev !== b.rev ? give(row, 409) : size > DB_STOP ? no(507, 'full', allow) : slow(allow);
}

/* ---------- looking at reported takes ---------- */
// the checks for both pages behind the password: { stop } holds the refusal, { b } what was sent
async function admitted(req, env, db) {
  const no1 = (status, why) => ({ stop: no(status, why, null) });
  if (new URL(req.url).origin !== req.headers.get('Origin')) return no1(403, 'not from this page');
  if (!env.ADMIN_KEY || String(env.ADMIN_KEY).length < 12) return no1(403, 'Set ADMIN_KEY first, with 12 or more characters.');
  if (!(await spend(req, db, 'admin'))) return { stop: slow(null) };
  let b; try { b = JSON.parse((await req.text()).slice(0, 2000)); } catch { return no1(400, 'not json'); }
  if (!b || await hex('admin|' + b.pass) !== await hex('admin|' + env.ADMIN_KEY)) return no1(401, 'That key is wrong.');
  return { b };
}
async function adminApi(req, env, db) {
  const { b, stop } = await admitted(req, env, db); if (stop) return stop;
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
<style nonce="${n}">body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px 16px;background:#141012;color:#fcf7f2}h1{font-size:26px}input,button{font:inherit;min-height:44px;border-radius:10px;border:0;padding:0 14px}input{width:min(100%,300px);background:#2e262a;color:inherit}button{background:#d5202a;color:#fff;font-weight:700;margin:6px 6px 0 0}button.q{background:#2e262a}article{background:#211b1e;border-radius:12px;padding:14px;margin:12px 0}small{color:#cabfc1}p{margin:6px 0;overflow-wrap:anywhere}a{color:#ff8a8f}</style>
<h1>Takes to look at</h1><form><label>Admin key<br><input type="password" autocomplete="current-password" required></label> <button>Open</button></form><p id="say" role="status"></p><main></main><p><a href="/stats">Visitor numbers</a></p>
<script nonce="${n}">let pass='';const $=s=>document.querySelector(s);async function go(d,id){const r=await fetch('/admin/api',{method:'POST',body:JSON.stringify({pass,do:d,id})}),j=await r.json();if(!r.ok){$('#say').textContent=j.error;return}$('form').hidden=true;$('#say').textContent=j.takes.length?'Reported ones come first.':'No takes yet.';$('main').replaceChildren(...j.takes.map(t=>{const a=document.createElement('article'),s=document.createElement('small'),p=document.createElement('p');s.textContent='Title '+t.title+', '+t.name+' ranks it #'+t.rank+' of '+t.of+', '+t.agrees+' agree, '+t.reports+' report'+(t.reports===1?'':'s')+(t.state==='hidden'?', hidden for now':t.state==='ok'?', you kept it':'');p.textContent=t.text;a.append(s,p);for(const [x,l,c] of [['remove','Remove',''],['keep','Keep it','q'],['block','Remove and block writer','q']]){const b=document.createElement('button');b.textContent=l;b.className=c;b.onclick=()=>{if(x!=='block'||confirm('Remove every take by this writer and stop new ones?'))go(x,t.id)};a.append(b)}return a}))}
$('form').onsubmit=e=>{e.preventDefault();pass=$('input').value;go()}</script></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'` } });
}

// A title scores 1 to 10 from its place in each list, the same sum the site uses for "You".
const COUNT = `SELECT j.value AS i, COUNT(*) AS n,
  AVG(1 + 9.0 * (json_array_length(l.ord) - j.key - 0.5) / json_array_length(l.ord)) AS s
  FROM lists l, json_each(l.ord) j GROUP BY j.value`;

async function recount(db, min) {
  const day = today(), count = await db.prepare(COUNT).all(), rows = count.results;
  const all = await db.prepare('SELECT COUNT(*) AS n FROM lists').all(), people = all.results[0].n;
  const old = await db.prepare('SELECT v FROM days WHERE day <= ? ORDER BY day DESC LIMIT 1').bind(today(7)).first('v');
  const was = old ? JSON.parse(old) : {}, titles = {}, scores = {};
  for (const r of rows) {
    if (r.n < min) { titles[r.i] = [r.n]; continue; }   // small counts never leave with a score
    const s = Math.round(r.s * 100) / 100;
    scores[r.i] = s; titles[r.i] = was[r.i] === undefined ? [r.n, s] : [r.n, s, was[r.i]];
  }
  const tidy = await db.batch([
    db.prepare('INSERT INTO days (day, v) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET v = ?2').bind(day, JSON.stringify(scores)),
    db.prepare('DELETE FROM days WHERE day < ?').bind(today(21)),
    db.prepare('DELETE FROM hits WHERE day < ?').bind(day),
    db.prepare('DELETE FROM votes WHERE day < ?').bind(statDay(Date.now())),
    db.prepare("DELETE FROM meta WHERE k LIKE 'salt-%' AND k < ?").bind('salt-' + day),
    db.prepare('DELETE FROM lists WHERE day < ?').bind(today(KEEP_DAYS)),
    db.prepare('DELETE FROM saves WHERE day < ?').bind(today(KEEP_DAYS)),
    db.prepare('DELETE FROM marks WHERE take IN (SELECT id FROM takes WHERE day < ?)').bind(today(KEEP_DAYS)),
    db.prepare('DELETE FROM takes WHERE day < ?').bind(today(KEEP_DAYS))
  ]);
  const read = [count, all, ...tidy].reduce((n, r) => n + (r.meta.rows_read || 0), 0);
  const out = JSON.stringify({ every: gap(read), updated: Date.now(), people, titles });
  await db.prepare("INSERT INTO meta (k, v, at) VALUES ('scores', ?1, ?2) ON CONFLICT (k) DO UPDATE SET v = ?1, at = ?2").bind(out, Math.floor(Date.now() / 1000)).run();
  return out;
}

async function getScores(db, env, ctx, allow) {
  const min = Math.max(2, +env.MIN_RANKINGS || 20);
  const c = await db.prepare("SELECT v, at FROM meta WHERE k = 'scores'").first(), age = c ? Date.now() / 1000 - c.at : Infinity;
  const every = c && +(/^\{"every":(\d+)/.exec(c.v) || [])[1] || REFRESH;
  let body = c && c.v;
  if (!c) body = await recount(db, min);
  else if (age > every) {
    // whoever moves the clock does the recount, everyone else gets the last one straight away. If it fails, someone tries again in ten minutes
    const mine = await db.prepare("UPDATE meta SET at = ? WHERE k = 'scores' AND at = ?").bind(Math.floor(Date.now() / 1000) - every + REFRESH, c.at).run();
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
      if (pathname === '/v1/daily' && (req.method === 'GET' || req.method === 'PUT')) {
        if (req.method === 'PUT' && !allow) return no(403, 'not from this site', null);
        await setup(env.DB); return req.method === 'PUT' ? await putVote(req, env.DB, allow) : answer(await dailyNow(env.DB), 200, allow, FRESH);
      }
      if (pathname === '/v1/count' && req.method === 'POST') { if (!allow) return no(403, 'not from this site', null); return await count(req, env.DB, ctx, allow); }
      if (pathname === '/stats' && req.method === 'GET') return statsPage(env);
      if (pathname === '/stats/api' && req.method === 'POST') { await setup(env.DB); return await statsApi(req, env, env.DB); }
      if (pathname === '/v1/sync' && req.method === 'POST') {
        if (!allow) return no(403, 'not from this site', null);
        await setup(env.DB); return await sync(req, env.DB, allow);
      }
      if (pathname === '/admin' && req.method === 'GET') return adminPage();
      if (pathname === '/admin/api' && req.method === 'POST') { await setup(env.DB); return await adminApi(req, env, env.DB); }
      if (pathname === '/') return new Response('Marvel Ranker community scores are running. Put this address in index.html as communityUrl.', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      return no(404, 'nothing here', allow);
    } catch (e) { console.error(e); return no(500, 'try again', allow); }
  }
};
