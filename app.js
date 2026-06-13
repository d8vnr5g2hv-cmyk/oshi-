/* ============================================================
   推し祭壇  app.js
   - IndexedDB によるローカル完結ストレージ
   - 外部送信なし。画像はブラウザ内に保存。
   ============================================================ */

/* ---------- constants ---------- */
const PHASES = ["面識なし","知り合い","顔なじみ","気になる存在","特別な人","両想い","恋人"];
const PHASE_THRESHOLDS = [0,10,30,60,100,160,250]; // points needed to reach phase index
const TIMEBANDS = ["朝","昼","夜","深夜"];
const SPECIALS = [
  {key:"rankup",   label:"ランクアップ",  hint:"好感度の段階が上がった瞬間に表示"},
  {key:"birthday", label:"誕生日",        hint:"推しの誕生日に開いたとき"},
  {key:"longtime", label:"久しぶり",      hint:"3日以上あけて会いに来たとき"},
  {key:"tap",      label:"おまけ(連打)",  hint:"立ち絵を長押し/連打したとき"},
];
const TONE_PRESETS = {
  "blue_archive": {label:"ブルアカ系（先生）", call:"先生"},
  "persona":      {label:"ペルソナ系",        call:"あなた"},
  "general_game": {label:"ゲーム全般",          call:"あなた"},
  "anime":        {label:"アニメ",              call:"あなた"},
  "idol":         {label:"アイドル/VTuber",     call:"あなた"},
  "custom":       {label:"自由（口調指定なし）", call:"あなた"},
};
const MEDIA_TYPES = ["ゲーム","アニメ","マンガ","アイドル/VTuber","その他"];
const PALETTE = ["#6a8dff","#b46aff","#ff6a9c","#ff8a5c","#ffd15c","#5cff9d","#5cd9ff","#8a7bff","#ff5e8a","#41d8c4","#c084fc","#fb7185"];
const DAILY_CAP = 24; // 1日に稼げる好感度上限

/* ---------- IndexedDB ---------- */
const DB_NAME = "oshi-altar", DB_VER = 1;
let _db = null;
function openDB(){
  return new Promise((res,rej)=>{
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = e=>{
      const db = e.target.result;
      if(!db.objectStoreNames.contains("works"))   db.createObjectStore("works",{keyPath:"id"});
      if(!db.objectStoreNames.contains("chars"))   {const s=db.createObjectStore("chars",{keyPath:"id"});s.createIndex("workId","workId");}
      if(!db.objectStoreNames.contains("lines"))   {const s=db.createObjectStore("lines",{keyPath:"id"});s.createIndex("charId","charId");}
      if(!db.objectStoreNames.contains("photos"))  {const s=db.createObjectStore("photos",{keyPath:"id"});s.createIndex("charId","charId");}
      if(!db.objectStoreNames.contains("images"))  db.createObjectStore("images",{keyPath:"id"}); // big blobs
      if(!db.objectStoreNames.contains("settings"))db.createObjectStore("settings",{keyPath:"key"});
    };
    r.onsuccess = e=>{_db=e.target.result;res(_db);};
    r.onerror = e=>rej(e.target.error);
  });
}
function tx(store,mode="readonly"){return _db.transaction(store,mode).objectStore(store);}
function idbAll(store){return new Promise((res,rej)=>{const r=tx(store).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function idbGet(store,key){return new Promise((res,rej)=>{const r=tx(store).get(key);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function idbPut(store,val){return new Promise((res,rej)=>{const r=tx(store,"readwrite").put(val);r.onsuccess=()=>res(val);r.onerror=()=>rej(r.error);});}
function idbDel(store,key){return new Promise((res,rej)=>{const r=tx(store,"readwrite").delete(key);r.onsuccess=()=>res();r.onerror=()=>rej(r.error);});}
function idbByIndex(store,idx,val){return new Promise((res,rej)=>{const r=tx(store).index(idx).getAll(val);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}

/* ---------- image store (separate, returns id) ---------- */
async function saveImage(dataUrl){
  const id = uid();
  await idbPut("images",{id,data:dataUrl});
  return id;
}
async function getImage(id){ if(!id) return null; const r = await idbGet("images",id); return r?r.data:null; }
async function delImage(id){ if(id) try{await idbDel("images",id);}catch(e){} }

/* ---------- utils ---------- */
function uid(){return Date.now().toString(36)+Math.random().toString(36).slice(2,8);}
function todayStr(d=new Date()){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function daysBetween(a,b){return Math.floor((new Date(b)-new Date(a))/86400000);}
function currentTimeband(){const h=new Date().getHours();if(h>=5&&h<10)return 0;if(h>=10&&h<17)return 1;if(h>=17&&h<23)return 2;return 3;}
function phaseFromPoints(p){let ph=0;for(let i=0;i<PHASE_THRESHOLDS.length;i++){if(p>=PHASE_THRESHOLDS[i])ph=i;}return ph;}
function nextThreshold(ph){return PHASE_THRESHOLDS[ph+1]??null;}
function esc(s){return (s||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}
function $(sel,root=document){return root.querySelector(sel);}
function el(html){const t=document.createElement("template");t.innerHTML=html.trim();return t.content.firstChild;}

let _toastT;
function toast(msg){const t=$("#toast");t.textContent=msg;t.classList.add("show");clearTimeout(_toastT);_toastT=setTimeout(()=>t.classList.remove("show"),2200);}

/* downscale + compress image file -> dataURL (jpeg) */
function fileToDataUrl(file, maxDim=1600, quality=0.86){
  return new Promise((res,rej)=>{
    const img=new Image();
    const url=URL.createObjectURL(file);
    img.onload=()=>{
      let {width:w,height:h}=img;
      const scale=Math.min(1,maxDim/Math.max(w,h));
      w=Math.round(w*scale);h=Math.round(h*scale);
      const c=document.createElement("canvas");c.width=w;c.height=h;
      const ctx=c.getContext("2d");ctx.drawImage(img,0,0,w,h);
      URL.revokeObjectURL(url);
      // keep png transparency if small & png, else jpeg
      const isPng=file.type==="image/png" && (w*h)<700000;
      res(c.toDataURL(isPng?"image/png":"image/jpeg", isPng?undefined:quality));
    };
    img.onerror=e=>{URL.revokeObjectURL(url);rej(e);};
    img.src=url;
  });
}
function pickImage(maxDim=1600){
  return new Promise(res=>{
    const inp=document.createElement("input");
    inp.type="file";inp.accept="image/*";
    inp.onchange=async()=>{const f=inp.files[0];if(!f){res(null);return;}
      try{res(await fileToDataUrl(f,maxDim));}catch(e){toast("画像の読み込みに失敗");res(null);}};
    inp.click();
  });
}

/* ---------- color helpers ---------- */
function colorsOf(ch){
  const c1=ch.colors?.[0]||"#6a8dff";
  const c2=ch.colors?.[1]||c1;
  return [c1,c2];
}
function applyTheme(c1,c2){
  document.documentElement.style.setProperty("--c1",c1);
  document.documentElement.style.setProperty("--c2",c2||c1);
}

/* ---------- global state ---------- */
const State = {
  works:[], chars:[], settings:{},
  currentWorkId:null,
  currentCharId:null,
};
async function loadAll(){
  State.works = (await idbAll("works")).sort((a,b)=>a.order-b.order);
  State.chars = await idbAll("chars");
  const st = await idbAll("settings");
  State.settings = {}; st.forEach(s=>State.settings[s.key]=s.value);
}
async function setSetting(k,v){State.settings[k]=v;await idbPut("settings",{key:k,value:v});}
function charsOfWork(wid){return State.chars.filter(c=>c.workId===wid).sort((a,b)=>(a.order||0)-(b.order||0));}
function getChar(id){return State.chars.find(c=>c.id===id);}
function getWork(id){return State.works.find(w=>w.id===id);}

/* ============================================================
   セリフエンジン
   ============================================================ */
async function linesOfChar(charId){ return await idbByIndex("lines","charId",charId); }

function fillVars(text, ch){
  const call = ch.callName || TONE_PRESETS[ch.tonePreset||"custom"]?.call || "あなた";
  return (text||"").replace(/\{先生\}/g,call).replace(/\{名前\}/g,call).replace(/\{call\}/g,call);
}

/* pick a line for the current context */
async function pickLine(ch, opts={}){
  const all = await linesOfChar(ch.id);
  const phase = phaseFromPoints(ch.affectionPoints||0);
  const tb = currentTimeband();

  // special priority
  if(opts.special){
    const sp = all.filter(l=>l.timeband==="special" && l.specialType===opts.special && l.text.trim());
    if(sp.length) return fillVars(sp[Math.floor(Math.random()*sp.length)].text, ch);
  }
  // phase+timeband exact
  let pool = all.filter(l=>l.phase===phase && l.timeband===tb && l.text.trim());
  // fallback: same phase any timeband
  if(!pool.length) pool = all.filter(l=>l.phase===phase && typeof l.timeband==="number" && l.text.trim());
  // fallback: nearest lower phase same timeband
  if(!pool.length){for(let p=phase-1;p>=0&&!pool.length;p--){pool=all.filter(l=>l.phase===p&&l.timeband===tb&&l.text.trim());}}
  // fallback: any line
  if(!pool.length) pool = all.filter(l=>typeof l.timeband==="number" && l.text.trim());
  if(!pool.length) return null;
  return fillVars(pool[Math.floor(Math.random()*pool.length)].text, ch);
}

/* ============================================================
   好感度システム
   ============================================================ */
function affToday(ch){ const t=todayStr(); return (ch.affDate===t) ? (ch.affToday||0) : 0; }

async function addAffection(ch, amount, reason){
  const t=todayStr();
  const earnedToday = affToday(ch);
  const room = Math.max(0, DAILY_CAP - earnedToday);
  const gain = Math.min(amount, room);
  const before = phaseFromPoints(ch.affectionPoints||0);
  ch.affectionPoints = (ch.affectionPoints||0) + gain;
  ch.affDate = t;
  ch.affToday = earnedToday + gain;
  const after = phaseFromPoints(ch.affectionPoints);
  await idbPut("chars", ch);
  if(after>before){
    // record lover anniversary
    if(after===6 && !ch.becameLover){ ch.becameLover = t; await idbPut("chars",ch); }
    await triggerRankup(ch, after);
    return {gain, rankup:true};
  }
  return {gain, rankup:false};
}

async function triggerRankup(ch, phase){
  const line = await pickLine(ch, {special:"rankup"});
  $("#ru-rank").textContent = PHASES[phase];
  $("#ru-line").textContent = line || (phase===6 ? "やっと…言えました。これからも、ずっとそばにいてください。" : "なんだか、あなたとの距離が縮まった気がします。");
  $("#rankup").classList.add("on");
  launchConfetti();
}
function closeRankup(){ $("#rankup").classList.remove("on"); if(State.currentCharId===( getChar(State.currentCharId)||{}).id) renderLobby(getChar(State.currentCharId)); }

/* ============================================================
   訪問・記念日
   ============================================================ */
async function registerVisit(ch){
  const t=todayStr();
  let firstVisitOfDay=false, longTime=false;
  if(ch.lastVisit!==t){
    firstVisitOfDay=true;
    // streak
    if(ch.lastVisit && daysBetween(ch.lastVisit,t)===1) ch.streak=(ch.streak||0)+1;
    else ch.streak=1;
    if(ch.lastVisit && daysBetween(ch.lastVisit,t)>=3) longTime=true;
    ch.visits=(ch.visits||0)+1;
    ch.lastVisit=t;
    await idbPut("chars",ch);
  }
  return {firstVisitOfDay,longTime};
}
function isBirthdayToday(ch){
  const b=ch.profileFixed?.birthday; if(!b)return false;
  const d=new Date(); const mmdd=String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  // birthday stored as YYYY-MM-DD or MM-DD
  const parts=b.split("-"); const bm=parts.length===3?parts[1]:parts[0], bd=parts.length===3?parts[2]:parts[1];
  return (bm+"-"+bd)===mmdd;
}
function daysUntilBirthday(ch){
  const b=ch.profileFixed?.birthday; if(!b)return null;
  const parts=b.split("-"); const bm=+(parts.length===3?parts[1]:parts[0]), bd=+(parts.length===3?parts[2]:parts[1]);
  if(!bm||!bd)return null;
  const now=new Date(); let next=new Date(now.getFullYear(),bm-1,bd);
  if(next< new Date(now.getFullYear(),now.getMonth(),now.getDate())) next=new Date(now.getFullYear()+1,bm-1,bd);
  return daysBetween(todayStr(),todayStr(next));
}

/* ============================================================
   confetti
   ============================================================ */
function launchConfetti(){
  const cv=$("#confetti");cv.classList.remove("hide");
  const ctx=cv.getContext("2d");cv.width=innerWidth;cv.height=innerHeight;
  const colors=["#ff7eb3","#ff5e8a","#ffd15c","#6a8dff","#b46aff","#5cff9d"];
  const N=120, parts=[];
  for(let i=0;i<N;i++)parts.push({x:Math.random()*cv.width,y:-20-Math.random()*cv.height*.3,
    vx:(Math.random()-.5)*4,vy:2+Math.random()*4,s:5+Math.random()*7,
    c:colors[i%colors.length],r:Math.random()*Math.PI,vr:(Math.random()-.5)*.3});
  let frame=0;
  (function anim(){
    ctx.clearRect(0,0,cv.width,cv.height);frame++;
    parts.forEach(p=>{p.x+=p.vx;p.y+=p.vy;p.vy+=.06;p.r+=p.vr;
      ctx.save();ctx.translate(p.x,p.y);ctx.rotate(p.r);ctx.fillStyle=p.c;
      ctx.fillRect(-p.s/2,-p.s/2,p.s,p.s*.6);ctx.restore();});
    if(frame<160)requestAnimationFrame(anim);else cv.classList.add("hide");
  })();
}

/* ============================================================
   background particles
   ============================================================ */
function initParticles(){
  const box=$("#bg-particles");box.innerHTML="";
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  for(let i=0;i<26;i++){
    const p=document.createElement("div");p.className="pt";
    const s=2+Math.random()*4;
    p.style.width=p.style.height=s+"px";
    p.style.left=Math.random()*100+"%";
    p.style.bottom=(-10-Math.random()*20)+"%";
    p.style.animationDuration=(14+Math.random()*16)+"s";
    p.style.animationDelay=(-Math.random()*20)+"s";
    box.appendChild(p);
  }
}

/* ============================================================
   ルーター / 画面描画
   ============================================================ */
const APP = ()=>$("#app");
function setBgForChar(ch){ if(!ch)return; const [c1,c2]=colorsOf(ch); applyTheme(c1,c2); }
function setBgNeutral(){ applyTheme("#6a8dff","#b46aff"); }

function go(screen, data){
  // screen render functions return HTML, set into #app
  window.scrollTo(0,0);
  if(screen==="launch")      renderLaunch();
  else if(screen==="home")   renderHome();
  else if(screen==="work")   renderWork(data);
  else if(screen==="lobby")  { State.currentCharId=data; renderLobby(getChar(data)); }
  else if(screen==="gallery")renderGallery(data);
  else if(screen==="profile")renderProfile(data);
  else if(screen==="admin")  renderAdmin(data);
  else if(screen==="settings")renderSettings();
}

/* ---------- LAUNCH ---------- */
async function renderLaunch(){
  setBgNeutral();
  const lcId = State.settings.launchCharId;
  const lch = lcId?getChar(lcId):null;
  let imgHtml = `<div class="ph">🎴</div>`;
  if(lch){
    setBgForChar(lch);
    const imgId = State.settings.launchImageId || lch.standingPortraitId || lch.iconId;
    const url = await getImage(imgId);
    if(url) imgHtml = `<img src="${url}">`;
    else imgHtml = `<div class="ph">${esc((lch.name||"?")[0])}</div>`;
  }
  const word = lch ? (await pickLine(lch) || "おかえりなさい。待っていました。") : "ようこそ、あなただけの祭壇へ";
  const name = lch ? lch.name : "推し祭壇";
  APP().innerHTML = `
    <div id="launch" class="screen active">
      <div>
        <div class="portrait" id="launch-portrait">${imgHtml}</div>
        <div class="launch-word">${esc(lch?fillVars(word,lch):word)}</div>
        <div class="launch-name">${esc(name)}</div>
        <button class="btn" id="enter-btn">${lch?"会いに行く":"はじめる"}</button>
      </div>
    </div>`;
  $("#enter-btn").onclick=()=>{ if(lch){ go("lobby",lch.id);} else go("home"); };
  $("#launch-portrait").onclick=()=>{ if(lch) go("lobby",lch.id); };
}

/* ---------- HOME ---------- */
async function renderHome(){
  setBgNeutral();
  if(State.works.length===0){
    APP().innerHTML = `
    <div class="screen active">
      <div class="topbar"><div class="grow"><div class="eyebrow">OSHI ALTAR</div><h1 style="font-size:22px;margin-top:2px;">推し祭壇</h1></div>
        <button class="iconbtn" onclick="go('settings')">⚙︎</button></div>
      <div class="empty">
        <div class="big">🎴</div>
        <div><b>まだ誰もいません</b><br><span class="dim">作品を追加して、推しを迎えましょう</span></div>
        <button class="btn" onclick="openWorkEditor()">＋ 作品を追加</button>
      </div>
    </div>`;
    return;
  }
  // pick today's one
  const todays = pickTodaysOne();
  let heroHtml="";
  if(todays){
    setBgForChar(todays);
    const url = await getImage(todays.standingPortraitId||todays.iconId);
    const phase = phaseFromPoints(todays.affectionPoints||0);
    const bday = isBirthdayToday(todays);
    heroHtml = `
      <div class="glass" style="overflow:hidden;border-radius:24px;margin:0 16px 18px;position:relative;" onclick="go('lobby','${todays.id}')">
        <div style="aspect-ratio:16/12;position:relative;">
          ${url?`<img src="${url}" style="width:100%;height:100%;object-fit:cover;">`:`<div style="height:100%;display:grid;place-items:center;font-size:54px;background:linear-gradient(160deg,var(--c1),var(--c2));">${esc(todays.name[0])}</div>`}
          <div style="position:absolute;inset:auto 0 0 0;padding:40px 18px 16px;background:linear-gradient(0deg,rgba(0,0,0,.85),transparent);">
            <div class="eyebrow" style="color:#fff;opacity:.8;">${bday?"🎂 今日は誕生日":"今日の一人"}</div>
            <div style="font-size:24px;font-weight:900;margin-top:3px;">${esc(todays.name)}</div>
            <div class="dim" style="color:#fff;opacity:.75;font-size:12px;">${esc(getWork(todays.workId)?.name||"")}・${PHASES[phase]}</div>
          </div>
        </div>
      </div>`;
  }
  const tabs = State.works.map(w=>`<button class="tab" onclick="go('work','${w.id}')">${esc(w.name)}</button>`).join("");
  APP().innerHTML = `
    <div class="screen active">
      <div class="topbar">
        <div class="grow"><div class="eyebrow">OSHI ALTAR</div><h1 style="font-size:22px;margin-top:2px;">ただいま</h1></div>
        <button class="iconbtn" onclick="go('settings')">⚙︎</button>
      </div>
      ${heroHtml}
      <div style="padding:0 16px 10px;"><div class="eyebrow">作品を選ぶ</div></div>
      <div class="pad" style="padding-top:8px;">
        <div class="col gap10">
          ${State.works.map(w=>workRow(w)).join("")}
          <button class="btn ghost block" onclick="openWorkEditor()" style="margin-top:6px;">＋ 作品を追加</button>
        </div>
      </div>
    </div>`;
}
function workRow(w){
  const cnt = charsOfWork(w.id).length;
  return `<button class="glass" style="display:flex;align-items:center;gap:14px;padding:14px;text-align:left;width:100%;" onclick="go('work','${w.id}')">
    <div style="width:54px;height:54px;border-radius:14px;overflow:hidden;flex:none;background:linear-gradient(135deg,var(--c1),var(--c2));display:grid;place-items:center;font-size:22px;" id="wr-${w.id}">🎴</div>
    <div class="grow"><div style="font-weight:800;font-size:16px;">${esc(w.name)}</div>
      <div class="dim" style="font-size:12px;">${esc(w.mediaType||"")} ・ 推し ${cnt}人</div></div>
    <div class="dim" style="font-size:20px;">›</div>
  </button>`;
}
function pickTodaysOne(){
  if(State.settings.todaysMode==="pinned" && State.settings.todaysCharId){
    const c=getChar(State.settings.todaysCharId); if(c)return c;
  }
  if(State.chars.length===0)return null;
  // bias toward birthday char
  const bday=State.chars.find(isBirthdayToday); if(bday)return bday;
  // stable per-day random
  const seed=todayStr().split("-").join("")|0;
  return State.chars[seed%State.chars.length];
}

/* ---------- WORK (character grid) ---------- */
async function renderWork(wid){
  const w=getWork(wid); if(!w){go("home");return;}
  State.currentWorkId=wid;
  setBgNeutral();
  const chars=charsOfWork(wid);
  const tabs=State.works.map(x=>`<button class="tab ${x.id===wid?"active":""}" onclick="go('work','${x.id}')">${esc(x.name)}</button>`).join("");
  APP().innerHTML=`
    <div class="screen active">
      <div class="topbar">
        <button class="iconbtn" onclick="go('home')">‹</button>
        <div class="grow"><div class="eyebrow">${esc(w.mediaType||"")}</div><h1 style="font-size:20px;">${esc(w.name)}</h1></div>
        <button class="iconbtn" onclick="openWorkEditor('${w.id}')">⋯</button>
      </div>
      <div class="tabs">${tabs}</div>
      <div class="pad" style="padding-top:6px;">
        <div class="grid" id="char-grid"></div>
      </div>
    </div>`;
  const grid=$("#char-grid");
  for(const c of chars){ grid.appendChild(await charCard(c)); }
  const add=el(`<button class="addcard"><div class="plus">＋</div><div>推しを迎える</div></button>`);
  add.onclick=()=>openCharEditor(null,wid);
  grid.appendChild(add);
}
async function charCard(c){
  const [c1,c2]=colorsOf(c);
  const url=await getImage(c.iconId||c.standingPortraitId);
  const phase=phaseFromPoints(c.affectionPoints||0);
  const next=nextThreshold(phase);
  const pct= next? Math.min(100,Math.round(((c.affectionPoints-PHASE_THRESHOLDS[phase])/(next-PHASE_THRESHOLDS[phase]))*100)) :100;
  const card=el(`<button class="ccard" style="--cc1:${c1};--cc2:${c2};">
    ${url?`<img src="${url}">`:`<div class="ph">${esc(c.name[0]||"?")}</div>`}
    ${c.pinned?'<div class="pin">★</div>':''}
    <div class="meta">
      <div class="cname">${esc(c.name)}</div>
      <div class="crank">${PHASES[phase]}</div>
      <div class="heartbar"><i style="width:${pct}%"></i></div>
    </div>
  </button>`);
  card.onclick=()=>go("lobby",c.id);
  return card;
}

/* ---------- LOBBY (memorial lobby / 会う画面) ---------- */
let _lobbyOrient="portrait"; // or 'landscape'
let _tapCount=0, _tapTimer=null;

async function renderLobby(ch){
  if(!ch){go("home");return;}
  setBgForChar(ch);
  State.currentCharId=ch.id;

  // visit logic
  const {longTime}=await registerVisit(ch);
  // small affection for visiting
  const visitGain = await addAffection(ch, 3, "visit");

  const phase=phaseFromPoints(ch.affectionPoints||0);
  const next=nextThreshold(phase);
  const pct= next? Math.min(100,Math.round(((ch.affectionPoints-PHASE_THRESHOLDS[phase])/(next-PHASE_THRESHOLDS[phase]))*100)) :100;

  // choose orientation: per-char default
  _lobbyOrient = ch.lobbyOrient || "portrait";
  const portId = _lobbyOrient==="landscape" ? (ch.standingLandId||ch.standingPortraitId) : (ch.standingPortraitId||ch.standingLandId);
  const url=await getImage(portId);

  // first line: special context
  let special=null;
  if(isBirthdayToday(ch)) special="birthday";
  else if(longTime) special="longtime";
  const firstLine = await pickLine(ch,{special}) || await pickLine(ch);

  const work=getWork(ch.workId);
  const bdayCount=daysUntilBirthday(ch);
  const loverDays = ch.becameLover? daysBetween(ch.becameLover,todayStr()) : null;

  let subParts=[];
  if(work) subParts.push(esc(work.name));
  if(ch.streak>1) subParts.push(`🔥${ch.streak}日連続`);
  if(loverDays!=null) subParts.push(`💞付き合って${loverDays}日`);
  else if(bdayCount===0) subParts.push("🎂今日は誕生日");
  else if(bdayCount!=null && bdayCount<=14) subParts.push(`🎂誕生日まで${bdayCount}日`);

  APP().innerHTML=`
    <div id="lobby" class="screen active">
      <div class="lobby-stage ${_lobbyOrient==='landscape'?'land':''}" id="lobby-stage">
        ${url?`<img class="lobby-portrait ${_lobbyOrient==='landscape'?'land':''}" src="${url}" id="lobby-img">`
             :`<div class="lobby-noimg">${esc(ch.name[0]||"🎴")}</div>`}
      </div>
      ${url?'':'<div class="tap-hint">立ち絵を登録するとここに表示されます</div>'}
      ${url?'<div class="tap-hint" id="tap-hint">タップで話す</div>':''}
      <div class="lobby-ui">
        <div class="lobby-top">
          <button class="iconbtn" onclick="backFromLobby()">‹</button>
          <div class="grow"></div>
          <button class="iconbtn" onclick="toggleOrient('${ch.id}')" title="画面の向き">⤢</button>
          <button class="iconbtn" onclick="go('gallery','${ch.id}')" title="写真">🖼</button>
          <button class="iconbtn" onclick="openCharMenu('${ch.id}')">⋯</button>
        </div>
        <div class="lobby-bottom">
          <div class="bubble" id="lobby-bubble">
            <div class="who">${esc(ch.name)}</div>
            <div id="bubble-text">${esc(firstLine||"……（セリフを登録してみましょう）")}</div>
          </div>
          <div>
            <div class="lobby-name">${esc(ch.name)}</div>
            ${subParts.length?`<div class="lobby-sub">${subParts.join(" ・ ")}</div>`:''}
          </div>
          <div class="aff-wrap">
            <div class="aff-head"><span class="aff-rank">${PHASES[phase]}</span>
              <span>${next?`${ch.affectionPoints} / ${next}`:'MAX 💞'}</span></div>
            <div class="aff-bar"><i style="width:${pct}%"></i></div>
          </div>
          <div class="lobby-actions">
            <button class="btn" onclick="talkTo('${ch.id}')">💬 話しかける</button>
            <button class="btn ghost" onclick="praiseTo('${ch.id}')">💗 褒める</button>
          </div>
        </div>
      </div>
    </div>`;

  // tap to talk
  const stage=$("#lobby-stage");
  if(url){
    stage.onclick=()=>talkTo(ch.id);
    // long-press / rapid tap -> omake
    let pressTimer;
    stage.addEventListener("touchstart",()=>{pressTimer=setTimeout(()=>omakeTo(ch.id),650);},{passive:true});
    stage.addEventListener("touchend",()=>clearTimeout(pressTimer));
  }
  if(visitGain.gain>0 && !visitGain.rankup){ /* silent */ }
}

function backFromLobby(){ if(State.currentWorkId) go("work",State.currentWorkId); else go("home"); }

async function setBubble(chId, special){
  const ch=getChar(chId);
  const line=await pickLine(ch,special?{special}:{});
  const tx=$("#bubble-text");
  if(!tx)return;
  const bub=$("#lobby-bubble");
  bub.style.animation="none"; void bub.offsetWidth; bub.style.animation="";
  tx.textContent = line || "……（このフェーズのセリフはまだ空です）";
}

async function talkTo(chId){
  const ch=getChar(chId);
  const r=await addAffection(ch,2,"talk");
  if(!r.rankup) await refreshAff(ch);
  await setBubble(chId);
}
async function praiseTo(chId){
  const ch=getChar(chId);
  const r=await addAffection(ch,5,"praise");
  if(!r.rankup){await refreshAff(ch);await setBubble(chId);toast(r.gain>0?`好感度 +${r.gain}`:"今日はもう十分仲良くなりました");}
}
async function omakeTo(chId){
  const ch=getChar(chId);
  const line=await pickLine(ch,{special:"tap"});
  const tx=$("#bubble-text"); if(tx&&line){const bub=$("#lobby-bubble");bub.style.animation="none";void bub.offsetWidth;bub.style.animation="";tx.textContent=line;}
}
async function refreshAff(ch){
  const phase=phaseFromPoints(ch.affectionPoints||0);
  const next=nextThreshold(phase);
  const pct= next? Math.min(100,Math.round(((ch.affectionPoints-PHASE_THRESHOLDS[phase])/(next-PHASE_THRESHOLDS[phase]))*100)) :100;
  const bar=$(".aff-bar>i"); if(bar)bar.style.width=pct+"%";
  const head=$(".aff-head"); if(head)head.innerHTML=`<span class="aff-rank">${PHASES[phase]}</span><span>${next?`${ch.affectionPoints} / ${next}`:'MAX 💞'}</span>`;
}

async function toggleOrient(chId){
  const ch=getChar(chId);
  ch.lobbyOrient = (ch.lobbyOrient==="landscape")?"portrait":"landscape";
  await idbPut("chars",ch);
  renderLobby(ch);
}

function openCharMenu(chId){
  const ch=getChar(chId);
  openSheet(`
    <h2>${esc(ch.name)}</h2>
    <div class="sub">${esc(getWork(ch.workId)?.name||"")}</div>
    <div class="col gap10">
      <button class="btn ghost block" onclick="closeSheet();go('profile','${chId}')">📋 プロフィールを見る・編集</button>
      <button class="btn ghost block" onclick="closeSheet();go('gallery','${chId}')">🖼 写真ギャラリー</button>
      <button class="btn ghost block" onclick="closeSheet();go('admin','${chId}')">💬 セリフを管理する</button>
      <button class="btn ghost block" onclick="closeSheet();startSlideshow('${chId}')">▶︎ スライドショーで眺める</button>
      <button class="btn ghost block" onclick="closeSheet();openCharEditor('${chId}','${ch.workId}')">⚙︎ 基本設定（名前・色・立ち絵）</button>
      <button class="linkbtn danger" onclick="confirmDeleteChar('${chId}')">この推しを削除</button>
    </div>`);
}

/* ============================================================
   シート（モーダル）管理
   ============================================================ */
function openSheet(html, center=false){
  closeSheet();
  const ov=el(`<div class="overlay ${center?'center':''}" id="active-sheet"><div class="sheet">${center?'':'<div class="sheet-grab"></div>'}${html}</div></div>`);
  ov.addEventListener("click",e=>{if(e.target===ov)closeSheet();});
  document.body.appendChild(ov);
}
function closeSheet(){const s=$("#active-sheet");if(s)s.remove();}

/* ============================================================
   作品エディタ
   ============================================================ */
let _workImgTmp=null;
function openWorkEditor(wid){
  const w=wid?getWork(wid):null;
  _workImgTmp=null;
  const tone=Object.entries(TONE_PRESETS).map(([k,v])=>`<option value="${k}" ${w&&w.tonePreset===k?"selected":""}>${v.label}</option>`).join("");
  const media=MEDIA_TYPES.map(m=>`<option ${w&&w.mediaType===m?"selected":""}>${m}</option>`).join("");
  openSheet(`
    <h2>${w?"作品を編集":"作品を追加"}</h2>
    <div class="sub">ブルアカ・ペルソナ…推しのいる世界を追加</div>
    <div class="field"><label>タイトル</label><input class="input" id="w-name" value="${w?esc(w.name):""}" placeholder="例：ブルーアーカイブ"></div>
    <div class="field"><label>媒体</label><select class="input" id="w-media">${media}</select></div>
    <div class="field"><label>口調プリセット（新規キャラの初期値）</label><select class="input" id="w-tone">${tone}</select></div>
    <div class="field"><label>タイトル画像（任意）</label>
      <div class="imgpick"><div class="prev" id="w-prev">${w&&w.titleImageId?'<span>🖼</span>':'＋'}</div>
        <button class="btn ghost sm" onclick="pickWorkImg()">画像を選ぶ</button></div></div>
    <button class="btn block" onclick="saveWork('${wid||""}')">${w?"保存する":"追加する"}</button>
    ${w?`<button class="linkbtn danger" onclick="confirmDeleteWork('${wid}')">この作品を削除</button>`:""}
  `);
  if(w&&w.titleImageId) getImage(w.titleImageId).then(u=>{if(u){const p=$("#w-prev");if(p)p.innerHTML=`<img src="${u}">`;}});
}
async function pickWorkImg(){const u=await pickImage(1400);if(u){_workImgTmp=u;$("#w-prev").innerHTML=`<img src="${u}">`;}}
async function saveWork(wid){
  const name=$("#w-name").value.trim(); if(!name){toast("タイトルを入れてください");return;}
  let w=wid?getWork(wid):null;
  if(!w){w={id:uid(),order:State.works.length,createdAt:todayStr()};}
  w.name=name; w.mediaType=$("#w-media").value; w.tonePreset=$("#w-tone").value;
  if(_workImgTmp){ if(w.titleImageId)await delImage(w.titleImageId); w.titleImageId=await saveImage(_workImgTmp);}
  await idbPut("works",w);
  await loadAll(); closeSheet();
  toast(wid?"保存しました":"作品を追加しました");
  if(State.currentWorkId===wid)go("work",wid); else go("home");
}
function confirmDeleteWork(wid){
  const cnt=charsOfWork(wid).length;
  openSheet(`<h2 class="danger">作品を削除</h2>
    <div class="sub">この作品と、中の推し${cnt}人・写真・セリフがすべて消えます。元に戻せません。</div>
    <button class="btn block" style="background:linear-gradient(135deg,#ff5e5e,#ff8a5c)" onclick="doDeleteWork('${wid}')">削除する</button>
    <button class="linkbtn" onclick="closeSheet()">やめる</button>`,true);
}
async function doDeleteWork(wid){
  const w=getWork(wid);
  for(const c of charsOfWork(wid)) await purgeChar(c.id);
  if(w.titleImageId)await delImage(w.titleImageId);
  await idbDel("works",wid);
  await loadAll();closeSheet();go("home");toast("削除しました");
}

/* ============================================================
   キャラエディタ（基本設定）
   ============================================================ */
let _charTmp={icon:null,port:null,land:null,colors:null};
function openCharEditor(cid,wid){
  const c=cid?getChar(cid):null;
  _charTmp={icon:null,port:null,land:null,colors: c?colorsOf(c).slice():["#6a8dff","#b46aff"]};
  const w=getWork(wid);
  const tone=Object.entries(TONE_PRESETS).map(([k,v])=>`<option value="${k}" ${ (c?c.tonePreset:w?.tonePreset)===k?"selected":""}>${v.label}</option>`).join("");
  openSheet(`
    <h2>${c?"基本設定":"推しを迎える"}</h2>
    <div class="sub">${esc(w?.name||"")}</div>
    <div class="field"><label>名前</label><input class="input" id="c-name" value="${c?esc(c.name):""}" placeholder="例：空崎ヒナ"></div>
    <div class="field"><label>あなたの呼ばれ方（セリフ内に反映）</label>
      <input class="input" id="c-call" value="${c?esc(c.callName||""):""}" placeholder="例：先生"></div>
    <div class="field"><label>口調プリセット</label><select class="input" id="c-tone">${tone}</select></div>

    <div class="field"><label>推しカラー（2色でグラデ。同じ色でもOK）</label>
      <div class="swatches" id="c-swatches">${PALETTE.map(p=>`<button class="swatch" style="background:${p}" data-c="${p}" onclick="addCharColor('${p}')"></button>`).join("")}</div>
      <div class="color-row" style="margin-top:10px;">
        <span class="dim" style="font-size:12px;">選択中</span>
        <input type="color" id="c-col1" value="${_charTmp.colors[0]}" oninput="setCharColor(0,this.value)">
        <input type="color" id="c-col2" value="${_charTmp.colors[1]}" oninput="setCharColor(1,this.value)">
        <span id="c-col-prev" style="flex:1;height:32px;border-radius:8px;background:linear-gradient(135deg,${_charTmp.colors[0]},${_charTmp.colors[1]})"></span>
      </div></div>

    <div class="field"><label>アイコン（一覧で表示）</label>
      <div class="imgpick"><div class="prev" id="c-prev-icon">＋</div><button class="btn ghost sm" onclick="pickCharImg('icon')">選ぶ</button></div></div>
    <div class="field"><label>立ち絵・縦（会う画面）</label>
      <div class="imgpick"><div class="prev" id="c-prev-port">＋</div><button class="btn ghost sm" onclick="pickCharImg('port')">選ぶ</button></div></div>
    <div class="field"><label>立ち絵・横（ワイド構図／任意）</label>
      <div class="imgpick"><div class="prev" id="c-prev-land">＋</div><button class="btn ghost sm" onclick="pickCharImg('land')">選ぶ</button></div></div>

    <button class="btn block" onclick="saveChar('${cid||""}','${wid}')">${c?"保存する":"迎える"}</button>
  `);
  if(c){
    if(c.iconId)getImage(c.iconId).then(u=>u&&($("#c-prev-icon").innerHTML=`<img src="${u}">`));
    if(c.standingPortraitId)getImage(c.standingPortraitId).then(u=>u&&($("#c-prev-port").innerHTML=`<img src="${u}">`));
    if(c.standingLandId)getImage(c.standingLandId).then(u=>u&&($("#c-prev-land").innerHTML=`<img src="${u}">`));
  }
}
function setCharColor(i,v){_charTmp.colors[i]=v;updateColPrev();}
function addCharColor(c){ // first click sets c1, keeps c2; tap second swatch logic simple: set c1 then c2 alternation
  if(_charTmp._next==null||_charTmp._next===1){_charTmp.colors[0]=c;_charTmp._next=2;}
  else{_charTmp.colors[1]=c;_charTmp._next=1;}
  $("#c-col1").value=_charTmp.colors[0];$("#c-col2").value=_charTmp.colors[1];updateColPrev();
}
function updateColPrev(){const p=$("#c-col-prev");if(p)p.style.background=`linear-gradient(135deg,${_charTmp.colors[0]},${_charTmp.colors[1]})`;applyTheme(_charTmp.colors[0],_charTmp.colors[1]);}
async function pickCharImg(kind){
  const max= kind==="icon"?900:1700;
  const u=await pickImage(max);
  if(!u)return;
  _charTmp[kind]=u;
  const map={icon:"#c-prev-icon",port:"#c-prev-port",land:"#c-prev-land"};
  $(map[kind]).innerHTML=`<img src="${u}">`;
}
async function saveChar(cid,wid){
  const name=$("#c-name").value.trim(); if(!name){toast("名前を入れてください");return;}
  let c=cid?getChar(cid):null;
  if(!c){
    c={id:uid(),workId:wid,affectionPoints:0,visits:0,streak:0,
       order:charsOfWork(wid).length,createdAt:todayStr(),firstMet:todayStr(),
       profileFixed:{},profileCustom:[]};
  }
  c.name=name;
  c.callName=$("#c-call").value.trim();
  c.tonePreset=$("#c-tone").value;
  c.colors=[..._charTmp.colors];
  if(_charTmp.icon){ if(c.iconId)await delImage(c.iconId); c.iconId=await saveImage(_charTmp.icon);}
  if(_charTmp.port){ if(c.standingPortraitId)await delImage(c.standingPortraitId); c.standingPortraitId=await saveImage(_charTmp.port);}
  if(_charTmp.land){ if(c.standingLandId)await delImage(c.standingLandId); c.standingLandId=await saveImage(_charTmp.land);}
  await idbPut("chars",c);

  // seed empty line slots for new char
  if(!cid) await seedLineSlots(c.id);

  await loadAll();closeSheet();
  toast(cid?"保存しました":`${name} を迎えました`);
  if(cid) renderLobby(getChar(cid)); else go("work",wid);
}

/* create empty line records so admin shows the matrix; we actually create on demand, so just no-op seed */
async function seedLineSlots(charId){ /* lines are created on demand in admin; nothing to pre-seed */ }

function confirmDeleteChar(chId){
  const ch=getChar(chId);
  openSheet(`<h2 class="danger">${esc(ch.name)} を削除</h2>
    <div class="sub">この推しの写真・セリフ・好感度がすべて消えます。元に戻せません。</div>
    <button class="btn block" style="background:linear-gradient(135deg,#ff5e5e,#ff8a5c)" onclick="doDeleteChar('${chId}')">削除する</button>
    <button class="linkbtn" onclick="closeSheet()">やめる</button>`,true);
}
async function purgeChar(chId){
  const ch=getChar(chId); if(!ch)return;
  for(const ph of await linesOfChar(chId)) await idbDel("lines",ph.id);
  for(const p of await idbByIndex("photos","charId",chId)){ if(p.imageId)await delImage(p.imageId); await idbDel("photos",p.id);}
  for(const k of ["iconId","standingPortraitId","standingLandId"]) if(ch[k])await delImage(ch[k]);
  await idbDel("chars",chId);
}
async function doDeleteChar(chId){
  const ch=getChar(chId); const wid=ch.workId;
  await purgeChar(chId);
  if(State.settings.launchCharId===chId)await setSetting("launchCharId",null);
  await loadAll();closeSheet();go("work",wid);toast("削除しました");
}

/* ============================================================
   プロフィール画面
   ============================================================ */
async function renderProfile(chId){
  const ch=getChar(chId); if(!ch){go("home");return;}
  setBgForChar(ch);
  const f=ch.profileFixed||{};
  const custom=ch.profileCustom||[];
  const phase=phaseFromPoints(ch.affectionPoints||0);
  const bdayCount=daysUntilBirthday(ch);
  const url=await getImage(ch.iconId||ch.standingPortraitId);
  const loverDays=ch.becameLover?daysBetween(ch.becameLover,todayStr()):null;
  const metDays=ch.firstMet?daysBetween(ch.firstMet,todayStr()):null;

  function row(label,val){return val?`<div class="row" style="justify-content:space-between;padding:11px 0;border-bottom:1px solid var(--glass-line);">
    <span class="dim" style="font-size:13px;">${esc(label)}</span><span style="font-weight:600;">${esc(val)}</span></div>`:"";}

  APP().innerHTML=`
  <div class="screen active">
    <div class="topbar"><button class="iconbtn" onclick="go('lobby','${chId}')">‹</button>
      <div class="grow"><h1 style="font-size:20px;">プロフィール</h1></div>
      <button class="iconbtn" onclick="openProfileEditor('${chId}')">✎</button></div>
    <div class="pad" style="padding-top:6px;">
      <div class="center" style="margin-bottom:18px;">
        <div style="width:120px;height:120px;border-radius:30px;overflow:hidden;margin:0 auto 12px;background:linear-gradient(135deg,var(--c1),var(--c2));display:grid;place-items:center;font-size:46px;box-shadow:0 14px 36px color-mix(in srgb,var(--c1) 40%,transparent);">
          ${url?`<img src="${url}" style="width:100%;height:100%;object-fit:cover;">`:esc(ch.name[0]||"?")}</div>
        <h2 style="font-size:24px;">${esc(ch.name)}</h2>
        <div class="dim" style="font-size:13px;">${esc(getWork(ch.workId)?.name||"")}</div>
      </div>

      <div class="stat-row glass" style="margin-bottom:14px;">
        <div class="stat"><div class="n">${PHASES[phase]}</div><div class="l">関係</div></div>
        <div class="stat"><div class="n">${ch.visits||0}</div><div class="l">会った回数</div></div>
        <div class="stat"><div class="n">🔥${ch.streak||0}</div><div class="l">連続日数</div></div>
      </div>

      <div class="glass" style="padding:4px 16px;margin-bottom:14px;">
        ${row("誕生日", f.birthday? f.birthday + (bdayCount===0?"（今日！）":bdayCount!=null?`（あと${bdayCount}日）`:"") : "")}
        ${row("身長", f.height)}
        ${row("CV", f.cv)}
        ${row("所属", f.affiliation)}
        ${custom.map(c=>row(c.k,c.v)).join("")}
        ${(!f.birthday&&!f.height&&!f.cv&&!f.affiliation&&custom.length===0)?'<div class="dim center" style="padding:18px;font-size:13px;">右上の ✎ からプロフィールを記録できます</div>':''}
      </div>

      <div class="glass" style="padding:14px 16px;margin-bottom:14px;">
        <div class="eyebrow" style="margin-bottom:8px;">記念日</div>
        ${row("出会った日", ch.firstMet? `${ch.firstMet}（${metDays}日前）` : "")}
        ${loverDays!=null?row("恋人になった日", `${ch.becameLover}（${loverDays}日目）`):""}
      </div>

      <button class="btn ghost block" onclick="openProfileEditor('${chId}')">プロフィールを編集</button>
    </div>
  </div>`;
}
function openProfileEditor(chId){
  const ch=getChar(chId); const f=ch.profileFixed||{}; const custom=ch.profileCustom||[];
  openSheet(`
    <h2>プロフィール編集</h2><div class="sub">${esc(ch.name)}</div>
    <div class="field"><label>誕生日（MM-DD でも可）</label><input class="input" id="p-bday" value="${esc(f.birthday||"")}" placeholder="例：08-15"></div>
    <div class="field"><label>身長</label><input class="input" id="p-height" value="${esc(f.height||"")}" placeholder="例：149cm"></div>
    <div class="field"><label>CV（声優）</label><input class="input" id="p-cv" value="${esc(f.cv||"")}"></div>
    <div class="field"><label>所属</label><input class="input" id="p-aff" value="${esc(f.affiliation||"")}" placeholder="例：ゲヘナ学園"></div>
    <div class="eyebrow" style="margin:10px 0;">自由項目</div>
    <div id="custom-fields">${custom.map((c,i)=>customFieldRow(c.k,c.v,i)).join("")}</div>
    <button class="addline" onclick="addCustomField()">＋ 項目を追加</button>
    <button class="btn block" style="margin-top:10px;" onclick="saveProfile('${chId}')">保存する</button>
  `);
}
function customFieldRow(k,v,i){return `<div class="line-item" data-cf>
  <input class="input" placeholder="項目名" value="${esc(k||"")}" data-k style="flex:.8;">
  <input class="input" placeholder="内容" value="${esc(v||"")}" data-v style="flex:1.2;">
  <button class="line-del" onclick="this.parentNode.remove()">✕</button></div>`;}
function addCustomField(){$("#custom-fields").appendChild(el(customFieldRow("","")));}
async function saveProfile(chId){
  const ch=getChar(chId);
  ch.profileFixed={birthday:$("#p-bday").value.trim(),height:$("#p-height").value.trim(),cv:$("#p-cv").value.trim(),affiliation:$("#p-aff").value.trim()};
  ch.profileCustom=[...document.querySelectorAll("[data-cf]")].map(r=>({k:r.querySelector("[data-k]").value.trim(),v:r.querySelector("[data-v]").value.trim()})).filter(x=>x.k||x.v);
  await idbPut("chars",ch);await loadAll();closeSheet();renderProfile(chId);toast("保存しました");
}

/* ============================================================
   ギャラリー
   ============================================================ */
let _galFilter="all";
async function renderGallery(chId){
  const ch=getChar(chId);if(!ch){go("home");return;}
  setBgForChar(ch);
  let photos=await idbByIndex("photos","charId",chId);
  photos.sort((a,b)=>(b.pinned?1:0)-(a.pinned?1:0)||(b.createdAt>a.createdAt?1:-1));
  const tags=[...new Set(photos.flatMap(p=>p.tags||[]))];
  if(_galFilter!=="all"&&_galFilter!=="pin"&&!tags.includes(_galFilter))_galFilter="all";
  let shown=photos;
  if(_galFilter==="pin")shown=photos.filter(p=>p.pinned);
  else if(_galFilter!=="all")shown=photos.filter(p=>(p.tags||[]).includes(_galFilter));

  APP().innerHTML=`
  <div class="screen active">
    <div class="topbar"><button class="iconbtn" onclick="go('lobby','${chId}')">‹</button>
      <div class="grow"><div class="eyebrow">${esc(ch.name)}</div><h1 style="font-size:20px;">写真 ${photos.length}</h1></div>
      ${photos.length?`<button class="iconbtn" onclick="startSlideshow('${chId}')">▶︎</button>`:""}
      <button class="iconbtn" onclick="addPhoto('${chId}')">＋</button></div>
    <div style="padding:0 16px;">
      <div class="filterbar">
        <button class="chip ${_galFilter==='all'?'on':''}" onclick="setGalFilter('${chId}','all')">すべて</button>
        <button class="chip ${_galFilter==='pin'?'on':''}" onclick="setGalFilter('${chId}','pin')">★ピン</button>
        ${tags.map(t=>`<button class="chip ${_galFilter===t?'on':''}" onclick="setGalFilter('${chId}','${esc(t)}')">${esc(t)}</button>`).join("")}
      </div>
    </div>
    <div class="pad" style="padding-top:4px;">
      ${shown.length?`<div class="gal-grid" id="gal-grid"></div>`:`<div class="empty"><div class="big">🖼</div><div><b>まだ写真がありません</b><br><span class="dim">右上の ＋ から推しの写真を追加</span></div><button class="btn" onclick="addPhoto('${chId}')">＋ 写真を追加</button></div>`}
    </div>
  </div>`;
  if(shown.length){
    const grid=$("#gal-grid");
    for(const p of shown){
      const u=await getImage(p.imageId);
      const item=el(`<div class="gal-item">${u?`<img src="${u}">`:""}${p.pinned?'<div class="gpin">★</div>':''}</div>`);
      item.onclick=()=>openPhotoViewer(chId,p.id);
      grid.appendChild(item);
    }
  }
}
function setGalFilter(chId,f){_galFilter=f;renderGallery(chId);}
async function addPhoto(chId){
  const u=await pickImage(1800);if(!u)return;
  const imageId=await saveImage(u);
  const p={id:uid(),charId:chId,imageId,tags:[],memo:"",pinned:false,createdAt:new Date().toISOString()};
  await idbPut("photos",p);
  // photo viewing gives a little affection
  const ch=getChar(chId);await addAffection(ch,1,"photo");
  toast("写真を追加しました");renderGallery(chId);
}
async function openPhotoViewer(chId,pid){
  const p=await idbGet("photos",pid);const u=await getImage(p.imageId);
  openSheet(`
    <h2>写真</h2>
    <div style="border-radius:16px;overflow:hidden;margin-bottom:14px;background:#000;">
      ${u?`<img src="${u}" style="width:100%;max-height:50vh;object-fit:contain;">`:""}</div>
    <div class="field"><label>タグ（カンマ区切り）</label><input class="input" id="ph-tags" value="${esc((p.tags||[]).join(", "))}" placeholder="例：フィギュア, イラスト, グッズ"></div>
    <div class="field"><label>メモ</label><textarea class="input" id="ph-memo" placeholder="この写真の思い出…">${esc(p.memo||"")}</textarea></div>
    <div class="seg" style="margin-bottom:14px;">
      <button class="${p.pinned?'on':''}" id="ph-pin-on" onclick="setPin(true)">★ ピン留め</button>
      <button class="${!p.pinned?'on':''}" id="ph-pin-off" onclick="setPin(false)">通常</button></div>
    <button class="btn block" onclick="savePhoto('${pid}','${chId}')">保存する</button>
    <button class="linkbtn" onclick="setAsPortrait('${pid}','${chId}')">この写真を立ち絵にする</button>
    <button class="linkbtn danger" onclick="delPhoto('${pid}','${chId}')">写真を削除</button>
  `);
  window._tmpPin=p.pinned;
}
function setPin(v){window._tmpPin=v;$("#ph-pin-on").classList.toggle("on",v);$("#ph-pin-off").classList.toggle("on",!v);}
async function savePhoto(pid,chId){
  const p=await idbGet("photos",pid);
  p.tags=$("#ph-tags").value.split(",").map(s=>s.trim()).filter(Boolean);
  p.memo=$("#ph-memo").value.trim();p.pinned=!!window._tmpPin;
  await idbPut("photos",p);closeSheet();renderGallery(chId);toast("保存しました");
}
async function delPhoto(pid,chId){
  const p=await idbGet("photos",pid);if(p.imageId)await delImage(p.imageId);
  await idbDel("photos",pid);closeSheet();renderGallery(chId);toast("削除しました");
}
async function setAsPortrait(pid,chId){
  const p=await idbGet("photos",pid);const u=await getImage(p.imageId);
  const ch=getChar(chId);
  const newId=await saveImage(u);
  if(ch.standingPortraitId)await delImage(ch.standingPortraitId);
  ch.standingPortraitId=newId;await idbPut("chars",ch);await loadAll();
  closeSheet();toast("立ち絵にしました");
}

/* ============================================================
   スライドショー
   ============================================================ */
let _ssTimer=null;
async function startSlideshow(chId){
  const photos=await idbByIndex("photos","charId",chId);
  if(!photos.length){toast("写真がありません");return;}
  const ss=$("#slideshow");
  [...ss.querySelectorAll("img")].forEach(i=>i.remove());
  const urls=[];for(const p of photos){const u=await getImage(p.imageId);if(u)urls.push(u);}
  let idx=0;
  const imgA=el(`<img>`),imgB=el(`<img>`);ss.appendChild(imgA);ss.appendChild(imgB);
  let cur=imgA,nxt=imgB;
  cur.src=urls[0];cur.classList.add("show");
  ss.classList.add("on");
  _ssTimer=setInterval(()=>{
    idx=(idx+1)%urls.length;
    nxt.src=urls[idx];nxt.classList.add("show");cur.classList.remove("show");
    [cur,nxt]=[nxt,cur];
  },3500);
}
function stopSlideshow(){clearInterval(_ssTimer);$("#slideshow").classList.remove("on");}

/* ============================================================
   セリフ管理画面（マトリクス）
   ── 好感度フェーズ × 時間帯 + 特殊枠
   ============================================================ */
async function renderAdmin(chId){
  const ch=getChar(chId);if(!ch){go("home");return;}
  setBgForChar(ch);
  const lines=await linesOfChar(chId);
  // group
  const byKey={};
  lines.forEach(l=>{const k=l.timeband==="special"?("sp:"+l.specialType):(l.phase+":"+l.timeband);(byKey[k]=byKey[k]||[]).push(l);});

  const call=ch.callName||TONE_PRESETS[ch.tonePreset||"custom"]?.call||"あなた";

  let phaseBlocks="";
  for(let ph=0;ph<PHASES.length;ph++){
    const thr=PHASE_THRESHOLDS[ph];
    let tbGroups="";
    for(let tb=0;tb<TIMEBANDS.length;tb++){
      const arr=byKey[ph+":"+tb]||[];
      tbGroups+=`<div class="tb-group"><label>${TIMEBANDS[tb]}</label>
        <div id="slot-${ph}-${tb}">${arr.map(l=>lineItem(l)).join("")}</div>
        <button class="addline" onclick="addLine('${chId}',${ph},${tb})">＋ セリフを追加</button></div>`;
    }
    phaseBlocks+=`<div class="phase-block ${ph===phaseFromPoints(ch.affectionPoints||0)?'open':''}">
      <button class="phase-head" onclick="this.parentNode.classList.toggle('open')">
        <span>${ph}. ${PHASES[ph]}</span>
        <span class="lock">${thr>0?`好感度 ${thr}〜`:"最初から"}</span>
      </button>
      <div class="phase-body">${tbGroups}</div></div>`;
  }
  // specials
  let spBlocks="";
  for(const sp of SPECIALS){
    const arr=byKey["sp:"+sp.key]||[];
    spBlocks+=`<div class="phase-block">
      <button class="phase-head" onclick="this.parentNode.classList.toggle('open')">
        <span>✦ ${sp.label}</span><span class="lock">${sp.hint}</span></button>
      <div class="phase-body"><div class="tb-group">
        <div id="slot-sp-${sp.key}">${arr.map(l=>lineItem(l)).join("")}</div>
        <button class="addline" onclick="addSpLine('${chId}','${sp.key}')">＋ セリフを追加</button>
      </div></div></div>`;
  }

  APP().innerHTML=`
  <div class="screen active">
    <div class="topbar"><button class="iconbtn" onclick="go('lobby','${chId}')">‹</button>
      <div class="grow"><div class="eyebrow">${esc(ch.name)}</div><h1 style="font-size:20px;">セリフ管理</h1></div></div>
    <div class="pad" style="padding-top:6px;">
      <div class="glass" style="padding:14px 16px;margin-bottom:16px;font-size:13px;line-height:1.7;">
        各マスに複数登録でき、表示時にランダムで選ばれます。空のマスは飛ばされます。<br>
        文中の <b>{先生}</b> は「<b>${esc(call)}</b>」に置き換わります（呼ばれ方は基本設定で変更）。
      </div>
      <div class="eyebrow" style="margin-bottom:10px;">好感度フェーズ × 時間帯</div>
      <div class="mtx">${phaseBlocks}</div>
      <div class="eyebrow" style="margin:20px 0 10px;">特殊なセリフ</div>
      <div class="mtx">${spBlocks}</div>
      <div class="center dim" style="font-size:12px;margin-top:20px;">入力は自動保存されます</div>
    </div>
  </div>`;
}
function lineItem(l){
  return `<div class="line-item" data-id="${l.id}">
    <textarea class="input" onchange="updateLine('${l.id}',this.value)" placeholder="セリフ…">${esc(l.text)}</textarea>
    <button class="line-del" onclick="deleteLine('${l.id}',this)">✕</button></div>`;
}
async function addLine(chId,phase,tb){
  const l={id:uid(),charId:chId,phase,timeband:tb,text:"",createdAt:Date.now()};
  await idbPut("lines",l);
  $("#slot-"+phase+"-"+tb).appendChild(el(lineItem(l)));
  $("#slot-"+phase+"-"+tb).lastChild.querySelector("textarea").focus();
}
async function addSpLine(chId,spKey){
  const l={id:uid(),charId:chId,phase:-1,timeband:"special",specialType:spKey,text:"",createdAt:Date.now()};
  await idbPut("lines",l);
  $("#slot-sp-"+spKey).appendChild(el(lineItem(l)));
  $("#slot-sp-"+spKey).lastChild.querySelector("textarea").focus();
}
async function updateLine(id,text){
  const l=await idbGet("lines",id);if(!l)return;l.text=text;await idbPut("lines",l);
}
async function deleteLine(id,btn){await idbDel("lines",id);btn.parentNode.remove();}

/* ============================================================
   設定 / バックアップ / 起動画面設定
   ============================================================ */
async function renderSettings(){
  setBgNeutral();
  const lc=State.settings.launchCharId?getChar(State.settings.launchCharId):null;
  const allChars=State.chars;
  const charOpts=`<option value="">（なし・通常起動）</option>`+allChars.map(c=>`<option value="${c.id}" ${State.settings.launchCharId===c.id?"selected":""}>${esc(c.name)} / ${esc(getWork(c.workId)?.name||"")}</option>`).join("");
  const todaysOpts=`<option value="random" ${State.settings.todaysMode!=="pinned"?"selected":""}>毎日ランダム</option><option value="pinned" ${State.settings.todaysMode==="pinned"?"selected":""}>固定する</option>`;
  const pinOpts=allChars.map(c=>`<option value="${c.id}" ${State.settings.todaysCharId===c.id?"selected":""}>${esc(c.name)}</option>`).join("");

  // storage estimate
  let usage="";
  try{ if(navigator.storage?.estimate){const e=await navigator.storage.estimate();usage=`${(e.usage/1048576).toFixed(1)}MB 使用中`;} }catch(e){}

  APP().innerHTML=`
  <div class="screen active">
    <div class="topbar"><button class="iconbtn" onclick="go('home')">‹</button>
      <div class="grow"><h1 style="font-size:20px;">設定</h1></div></div>
    <div class="pad" style="padding-top:6px;">

      <div class="eyebrow" style="margin-bottom:10px;">起動画面</div>
      <div class="glass" style="padding:16px;margin-bottom:18px;">
        <div class="field"><label>アプリを開いたとき最初に会う推し</label>
          <select class="input" id="set-launch" onchange="saveLaunch()">${charOpts}</select></div>
        <div class="field" id="launch-img-field" style="margin-bottom:0;${lc?'':'display:none;'}">
          <label>起動画面の画像</label>
          <div class="imgpick"><div class="prev" id="launch-prev">＋</div>
            <button class="btn ghost sm" onclick="pickLaunchImg()">画像を選ぶ</button>
            <button class="btn ghost sm" onclick="useStandingForLaunch()">立ち絵を使う</button></div></div>
      </div>

      <div class="eyebrow" style="margin-bottom:10px;">ホームの「今日の一人」</div>
      <div class="glass" style="padding:16px;margin-bottom:18px;">
        <div class="field"><label>選び方</label><select class="input" id="set-todays" onchange="saveTodays()">${todaysOpts}</select></div>
        <div class="field" id="todays-pin" style="margin-bottom:0;${State.settings.todaysMode==="pinned"?'':'display:none;'}">
          <label>固定する推し</label><select class="input" id="set-todays-char" onchange="saveTodays()">${pinOpts}</select></div>
      </div>

      <div class="eyebrow" style="margin-bottom:10px;">バックアップ（命綱）</div>
      <div class="glass" style="padding:16px;margin-bottom:18px;font-size:13px;line-height:1.7;">
        <p class="dim" style="margin-top:0;">データはこの端末のブラウザ内だけに保存されています。機種変更やデータ削除に備えて、定期的に書き出してください。iPhoneはホーム画面に追加すると長持ちします。</p>
        <button class="btn block" onclick="exportData()" style="margin-bottom:10px;">⬇︎ データを書き出す（JSON）</button>
        <button class="btn ghost block" onclick="importData()">⬆︎ バックアップから復元</button>
        <div class="dim center" style="margin-top:12px;font-size:11px;">${usage}</div>
      </div>

      <button class="linkbtn danger" onclick="confirmWipe()">すべてのデータを消去</button>
      <div class="center dim" style="font-size:11px;margin-top:20px;line-height:1.6;">推し祭壇 ・ あなただけのローカル保管庫<br>画像もデータも、この端末の外には出ません。</div>
    </div>
  </div>`;
  if(lc){const id=State.settings.launchImageId||lc.standingPortraitId||lc.iconId;getImage(id).then(u=>{if(u){const p=$("#launch-prev");if(p)p.innerHTML=`<img src="${u}">`;}});}
}
async function saveLaunch(){
  const v=$("#set-launch").value;
  await setSetting("launchCharId",v||null);
  if(!v){await setSetting("launchImageId",null);}
  $("#launch-img-field").style.display=v?"flex":"none";
  if(v){const c=getChar(v);const id=c.standingPortraitId||c.iconId;getImage(id).then(u=>{const p=$("#launch-prev");if(p)p.innerHTML=u?`<img src="${u}">`:"＋";});}
  toast("保存しました");
}
async function pickLaunchImg(){const u=await pickImage(1600);if(!u)return;const id=await saveImage(u);
  if(State.settings.launchImageId)await delImage(State.settings.launchImageId);
  await setSetting("launchImageId",id);$("#launch-prev").innerHTML=`<img src="${u}">`;toast("設定しました");}
async function useStandingForLaunch(){const c=getChar(State.settings.launchCharId);if(!c)return;
  await setSetting("launchImageId",null);const u=await getImage(c.standingPortraitId||c.iconId);
  $("#launch-prev").innerHTML=u?`<img src="${u}">`:"＋";toast("立ち絵を使います");}
async function saveTodays(){
  const m=$("#set-todays").value;await setSetting("todaysMode",m);
  $("#todays-pin").style.display=m==="pinned"?"flex":"none";
  if(m==="pinned"){const cs=$("#set-todays-char");if(cs)await setSetting("todaysCharId",cs.value);}
  toast("保存しました");
}

/* ---------- export / import ---------- */
async function exportData(){
  const data={version:1,exportedAt:new Date().toISOString(),
    works:await idbAll("works"),chars:await idbAll("chars"),
    lines:await idbAll("lines"),photos:await idbAll("photos"),
    images:await idbAll("images"),settings:await idbAll("settings")};
  const blob=new Blob([JSON.stringify(data)],{type:"application/json"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download=`oshi-altar-backup-${todayStr()}.json`;a.click();
  URL.revokeObjectURL(url);toast("書き出しました");
}
function importData(){
  const inp=document.createElement("input");inp.type="file";inp.accept="application/json,.json";
  inp.onchange=async()=>{const f=inp.files[0];if(!f)return;
    try{const data=JSON.parse(await f.text());
      openSheet(`<h2>復元の確認</h2><div class="sub">現在のデータは上書きされます。${data.chars?.length||0}人の推しを復元しますか？</div>
        <button class="btn block" onclick='doImport()'>復元する</button>
        <button class="linkbtn" onclick="closeSheet()">やめる</button>`,true);
      window._importData=data;
    }catch(e){toast("ファイルを読めませんでした");}};
  inp.click();
}
async function doImport(){
  const data=window._importData;if(!data)return;
  for(const s of ["works","chars","lines","photos","images","settings"]){
    const store=tx(s,"readwrite");await new Promise(r=>{const c=store.clear();c.onsuccess=r;c.onerror=r;});
    if(data[s])for(const item of data[s])await idbPut(s,item);
  }
  await loadAll();closeSheet();go("home");toast("復元しました");
}
function confirmWipe(){
  openSheet(`<h2 class="danger">すべて消去</h2><div class="sub">全ての推し・写真・セリフ・記録が消えます。元に戻せません。先に書き出しておくことをおすすめします。</div>
    <button class="btn block" style="background:linear-gradient(135deg,#ff5e5e,#ff8a5c)" onclick="doWipe()">消去する</button>
    <button class="linkbtn" onclick="closeSheet()">やめる</button>`,true);
}
async function doWipe(){
  for(const s of ["works","chars","lines","photos","images","settings"]){
    const store=tx(s,"readwrite");await new Promise(r=>{const c=store.clear();c.onsuccess=r;c.onerror=r;});
  }
  await loadAll();closeSheet();go("home");toast("消去しました");
}

/* ============================================================
   起動
   ============================================================ */
async function boot(){
  try{ await openDB(); }
  catch(e){ APP().innerHTML=`<div class="empty"><div class="big">⚠️</div><div>ブラウザのデータ保存が使えません。<br>プライベートモードを解除すると使えます。</div></div>`; return; }
  await loadAll();
  initParticles();
  // launch screen if a launch char set & there are chars; else home
  if(State.settings.launchCharId && getChar(State.settings.launchCharId)) renderLaunch();
  else go("home");
  // persistent storage request (helps iOS retention)
  if(navigator.storage?.persist){ try{await navigator.storage.persist();}catch(e){} }
}
window.addEventListener("resize",()=>{const cv=$("#confetti");if(cv){cv.width=innerWidth;cv.height=innerHeight;}});
boot();
