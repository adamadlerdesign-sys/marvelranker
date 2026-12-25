/* Kept as it was: the ranking, saving and sharing code of the first version of the site (commit 431f9e7).
   The tests run it to make real old saves and links. The live site does not load this file. */
function el(){return {}} function toast(){} function confetti(){} function show(){} function renderRank(){} function $(){return null} var resFilter,resQuery,resEditing,CUR="x"; var localStorage={getItem(){return null},setItem(){}};
function shuffle(a){ a=[...a]; for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function log2ceil(n){ return n<=1 ? 0 : Math.ceil(Math.log2(n)); }

/* ---------- state: multiple lists ---------- */
let PERSIST = true, warned = false, saveN = 0;
function blankState(){ return { v:2, name:'', active:null, lists:[], friends:[] }; }
function newListObj(title){
  return { id: 'l'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
           title: title || 'My List', seen:[], tierQueue:null, tierOf:{}, tierHist:[],
           rank:null, final:null, rankStats:null };
}
function migrateV1(old){
  const st = blankState();
  st.name = old.name || '';
  st.friends = (old.friends||[]).map(f=>({name:f.name, title:f.title||'', order:f.order, at:f.at||Date.now()}));
  if((old.seen||[]).length || old.final || old.rank){
    const l = newListObj('My Ranking');
    ['seen','tierQueue','tierOf','tierHist','rank','final','rankStats'].forEach(k=>{ if(old[k]!==undefined) l[k]=old[k]; });
    st.lists = [l]; st.active = l.id;
  }
  return st;
}
var S = blankState();
let justMigrated = false;
function tryLoad(k){ try{ const r = localStorage.getItem(k); if(!r) return null; const p = JSON.parse(r); return (p && p.v===2) ? p : null; }catch(e){ return null; } }
try{
  const p = tryLoad(KEY) || tryLoad(KEY+'.bak');
  if(p){ S = Object.assign(blankState(), p); }
  else {
    const raw1 = localStorage.getItem(KEY_V1);
    if(raw1){ const p1 = JSON.parse(raw1); if(p1 && p1.v===1){ S = migrateV1(p1); justMigrated = true; } }
  }
}catch(e){ PERSIST=false; }
function L(){ return S.lists.find(l=>l.id===S.active) || null; }
function completedListsA(){ return S.lists.filter(l=>l.final && l.final.length>1); }
function unionSeen(){ const u = new Set(); S.lists.forEach(l=>{ if(l.final || l.rank || l.tierQueue) l.seen.forEach(i=>u.add(i)); }); return u; }
function save(){
  S.updatedAt = Date.now();
  if(!PERSIST) return;
  try{
    const j = JSON.stringify(S);
    localStorage.setItem(KEY, j);
    if(++saveN % 20 === 0) localStorage.setItem(KEY+'.bak', j);
  }
  catch(e){ PERSIST=false; if(!warned){ warned=true; toast('Saving is blocked in this browser. Open the site in Safari or Chrome to keep your progress.'); } }
}
if(justMigrated) save();

function buildRankFromTiers(){
  const tiers = [[],[],[],[]];
  if(Object.keys(L().tierOf).length){
    L().seen.forEach(i=>{ tiers[L().tierOf[i] ?? 1].push(i); });
  } else {
    tiers[0] = [...L().seen];
  }
  const queues = tiers.map(t=>shuffle(t));
  L().rank = { queues, sorted:[[],[],[],[]], cur:null, comps:0, hist:[] };
  L().tierQueue = null; save();
  show('rank');
}

/* ---------- RANK engine ---------- */
var PAIR = null, LOCK = false;

function pushSnapshot(){
  const r = L().rank;
  r.hist.push(JSON.stringify({queues:r.queues, sorted:r.sorted, cur:r.cur, comps:r.comps, seen:L().seen}));
  if(r.hist.length > 40) r.hist.shift();
}
function popSnapshot(){
  const r = L().rank;
  if(!r || !r.hist.length) return false;
  const s = JSON.parse(r.hist.pop());
  r.queues=s.queues; r.sorted=s.sorted; r.cur=s.cur; r.comps=s.comps; L().seen=s.seen;
  return true;
}
function ensureCur(){
  const r = L().rank;
  while(true){
    if(r.cur) return true;
    let t = -1;
    for(let i=0;i<4;i++){ if(r.queues[i].length){ t=i; break; } }
    if(t<0) return false;
    const item = r.queues[t].shift();
    if(!r.sorted[t].length){ r.sorted[t].push(item); continue; }
    r.cur = { item, t, lo:0, hi:r.sorted[t].length };
    return true;
  }
}
function estRemaining(){
  const r = L().rank; if(!r) return 0;
  let rem = 0;
  if(r.cur) rem += log2ceil(r.cur.hi - r.cur.lo + 1);
  for(let t=0;t<4;t++){
    let s = r.sorted[t].length + (r.cur && r.cur.t===t ? 1 : 0);
    r.queues[t].forEach(()=>{ rem += log2ceil(s+1); s++; });
  }
  return rem;
}
function pick(winnerIdx){
  if(LOCK || !L().rank || !L().rank.cur) return;
  LOCK = true;
  const r = L().rank, c = r.cur;
  const mid = (c.lo + c.hi) >> 1;
  pushSnapshot();
  if(winnerIdx === c.item) c.hi = mid; else c.lo = mid + 1;
  r.comps++;
  if(c.lo >= c.hi){ r.sorted[c.t].splice(c.lo, 0, c.item); r.cur = null; }
  save();
  const win = $(`#scr-rank .duel[data-side="${PAIR.left===winnerIdx?'left':'right'}"]`);
  const lose = $(`#scr-rank .duel[data-side="${PAIR.left===winnerIdx?'right':'left'}"]`);
  if(win){ win.classList.add('win'); lose.classList.add('lose'); }
  setTimeout(()=>{ if(CUR==='rank') renderRank(); }, 220);
}
function markUnseen(idx){
  if(LOCK || !L().rank) return;
  const r = L().rank, c = r.cur;
  pushSnapshot();
  L().seen = L().seen.filter(i=>i!==idx);
  delete L().tierOf[idx];
  if(c && idx === c.item){ r.cur = null; }
  else if(c){
    const mid = (c.lo + c.hi) >> 1;
    r.sorted[c.t].splice(mid, 1);
    c.hi--;
    if(c.lo >= c.hi){ r.sorted[c.t].splice(c.lo, 0, c.item); r.cur = null; }
  }
  save();
  renderRank();
  toast(`Took “${CATALOG[idx].t}” off this list`, { label:'Undo', fn:()=>{ if(CUR==='rank' && popSnapshot()){ save(); renderRank(); } } });
}
function finishRanking(){
  const r = L().rank;
  L().final = r.sorted.flat();
  L().rankStats = { comps: r.comps, at: Date.now() };
  L().rank = null;
  save();
  resFilter='all'; resQuery=''; resEditing=false;
  confetti();
  show('results');
  toast('Done. That’s your ranking.');
}

/* ---------- share codec ---------- */
function b64encode(bytes){ let s=''; bytes.forEach(b=>s+=String.fromCharCode(b)); return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function b64decode(str){ str=String(str).replace(/-/g,'+').replace(/_/g,'/'); while(str.length%4)str+='='; const bin=atob(str); return Uint8Array.from(bin, c=>c.charCodeAt(0)); }
function encodeShare(list){
  list = list || L();
  const name = new TextEncoder().encode(S.name || 'A friend').slice(0,24);
  const title = new TextEncoder().encode(list.title || 'Ranking').slice(0,40);
  const o = list.final || [];
  return 'MR1.' + b64encode(Uint8Array.from([2, name.length, ...name, title.length, ...title, o.length, ...o]));
}
function decodeShare(raw){
  let str = String(raw).trim();
  const m = str.match(/#c=([^&\s]+)/); if(m) str = m[1];
  str = decodeURIComponent(str);
  if(str.startsWith('MR1.')) str = str.slice(4);
  const b = b64decode(str);
  const v = b[0];
  if(v!==1 && v!==2) throw new Error('version');
  let p = 1;
  const nl = b[p++];
  const name = new TextDecoder().decode(b.slice(p, p+nl)) || 'A friend'; p += nl;
  let title = 'their ranking';
  if(v===2){ const tl = b[p++]; title = new TextDecoder().decode(b.slice(p, p+tl)) || title; p += tl; }
  const n = b[p++];
  const order = [...b.slice(p, p+n)];
  if(order.length!==n || n<2) throw new Error('length');
  const seen = new Set();
  for(const i of order){ if(i>=CATALOG.length || seen.has(i)) throw new Error('bad idx'); seen.add(i); }
  return { name, title, order };
}
