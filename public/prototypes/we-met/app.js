"use strict";
/* ============================================================================
   PROTOTYPE-ONLY STATE — in memory, resets on reload, no network, no storage.
   Fictional demo members; never real application data.
   ========================================================================== */

const ICON = {
  coffee:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9h12v6a5 5 0 01-5 5h-2a5 5 0 01-5-5V9zM17 10h2a3 3 0 010 6h-2M8 3v3m4-3v3"/></svg>',
  lock:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/></svg>',
  check:'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  x:'<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  spark:'<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5l1.9 5.6 5.6 1.9-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9L12 2.5z"/></svg>'
};

function esc(s){
  return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

/* ── fictional scenarios ────────────────────────────────────────────────────
   ageDays / reciprocal are DEMO fixture values used only to mirror the
   eligibility gates in this walkthrough. No production rule is implemented. */
const SCENARIOS = {
  amara:{
    id:"amara", name:"Amara", initial:"A", grad:"linear-gradient(135deg,#ef5e5e,#a82834)",
    city:"Port Harcourt", verified:false, active:true, ageDays:0, reciprocal:false,
    time:"now", unread:0, matchedFresh:true,
    messages:[]
  },
  maya:{
    id:"maya", name:"Maya", initial:"M", grad:"linear-gradient(135deg,#d9a752,#d0805f)",
    city:"Brooklyn", verified:true, active:true, ageDays:8, reciprocal:true,
    time:"2h", unread:2,
    messages:[
      {day:"YESTERDAY", mine:false, text:"That little spot on 5th is perfect"},
      {day:"YESTERDAY", mine:true,  text:"Deal — but I'm picking the playlist on the walk there."},
      {day:"YESTERDAY", mine:false, text:"Bold of you to assume I'll agree to the walk 😄"},
      {day:"TODAY",     mine:true,  text:"You'll agree for the coffee. Everyone does."},
      {day:"TODAY",     mine:false, text:"We'll see. Free Saturday?"},
      {day:"TODAY",     mine:true,  text:"Free Saturday. It's a plan."}
    ],
    /* We Met state machine for this demo thread */
    we:{ stage:"checkin", wantAgain:null }   /* checkin | hidden | outcome | saved */
  },
  jonah:{
    id:"jonah", name:"Jonah", initial:"J", grad:"linear-gradient(135deg,#4fb8a7,#1e6e8c)",
    city:"Queens", verified:false, active:false, ageDays:3, reciprocal:true,
    time:"1d", unread:0,
    messages:[
      {day:"YESTERDAY", mine:false, text:"Okay important question — what's your ideal Sunday?"},
      {day:"YESTERDAY", mine:true,  text:"Long walk, good coffee, no plans after 2pm."},
      {day:"YESTERDAY", mine:false, text:"A person of taste. There's a place on 5th you'd love."},
      {day:"TODAY",     mine:true,  text:"Bold claim. I'll be the judge."}
    ]
  },
  elena:{
    id:"elena", name:"Elena", initial:"E", grad:"linear-gradient(135deg,#8a6ef2,#5d40c9)",
    city:"Abuja", verified:true, active:false, ageDays:12, reciprocal:false,
    time:"3d", unread:0,
    messages:[
      {day:"LAST WEEK", mine:true, text:"Hi Elena! Your answer about second chances made me smile."},
      {day:"LAST WEEK", mine:true, text:"No pressure at all — just saying hello."},
      {day:"LAST WEEK", mine:true, text:"Hope your week is off to a good start."}
    ]
  }
};
const ORDER = ["amara","maya","jonah","elena"];

const state = {
  screen:"list",
  current:null,
  peerView:false,
  box:"inbox",
  search:"",
  weMetDismissed:{},   /* scenarioId -> true after dismiss / "Not yet" */
  weMetAnswered:{}     /* scenarioId -> {wantAgain:bool} after outcome answered */
};

/* eligibility mirror (demo only) */
function eligible(sc){
  if(state.weMetDismissed[sc.id]) return false;
  if(state.weMetAnswered[sc.id]) return false;
  return sc.ageDays >= 7 && sc.reciprocal;   /* ≥7 days AND genuine two-way */
}
function whyNot(sc){
  if(state.weMetDismissed[sc.id]) return {label:"dismissed by member", cls:"no"};
  if(state.weMetAnswered[sc.id]) return {label:"answered — private", cls:"ok"};
  if(sc.ageDays < 7 && !sc.reciprocal) return {label:"under 7 days · no reciprocity yet", cls:"no"};
  if(sc.ageDays < 7) return {label:"under 7 days", cls:"no"};
  if(!sc.reciprocal) return {label:"one-sided — not reciprocal", cls:"no"};
  return {label:"eligible — check-in shown", cls:"ok"};
}

/* ── dom ── */
const $ = id => document.getElementById(id);
const feed = $("feed"), wmSlot = $("wm-slot"), toastEl = $("toast");

let toastTimer = null;
function toast(msg){
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>toastEl.classList.remove("show"), 2400);
}

/* ── list rendering ── */
function renderList(){
  const wrap = $("conv-list");
  if(state.box !== "inbox"){
    wrap.innerHTML = '<div class="list-empty"><h3>Nothing '+(state.box==="archived"?"archived":"hidden")+' yet</h3><p>Conversations you '+(state.box==="archived"?"archive":"hide")+' will appear here.</p></div>';
    updateUnreadBadge();
    return;
  }
  const q = state.search.trim().toLowerCase();
  const rows = ORDER.map(id=>SCENARIOS[id]).filter(sc=>!q || sc.name.toLowerCase().includes(q));
  if(!rows.length){
    wrap.innerHTML = '<div class="list-empty"><h3>No conversations found</h3><p>Try another name.</p></div>';
    updateUnreadBadge();
    return;
  }
  wrap.innerHTML = rows.map(sc=>{
    const last = sc.messages[sc.messages.length-1];
    const preview = sc.matchedFresh && !last ? "New match — say hello"
      : last ? (last.mine ? "You: "+last.text : last.text) : "";
    const unread = sc.unread > 0;
    return `
    <button class="conv-row${unread?" unread":""}" data-open="${sc.id}" aria-label="Open conversation with ${esc(sc.name)}">
      <span class="avatar" style="background:${sc.grad}">${sc.initial}${sc.active?'<span class="dot"></span>':""}</span>
      <span class="conv-meta">
        <span class="conv-name">${esc(sc.name)}${sc.verified?'<span class="verified" title="Verified member"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 1.8l2.5 1.9 3.1-.3 1.2 2.9 2.9 1.2-.3 3.1 1.9 2.5-1.9 2.5.3 3.1-2.9 1.2-1.2 2.9-3.1-.3L12 22.2l-2.5-1.9-3.1.3-1.2-2.9-2.9-1.2.3-3.1L.7 12l1.9-2.5-.3-3.1 2.9-1.2 1.2-2.9 3.1.3L12 1.8z"/><path d="M8.2 12.2l2.4 2.4 4.8-5" stroke="#151724" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span>':""}</span>
        <span class="conv-preview">${esc(preview)}</span>
      </span>
      <span class="conv-side">
        <span class="conv-time">${sc.time}</span>
        ${unread?`<span class="unread-badge">${sc.unread}</span>`:""}
      </span>
    </button>`;
  }).join("");
  updateUnreadBadge();
}

function updateUnreadBadge(){
  const total = ORDER.reduce((n,id)=>n+(SCENARIOS[id].unread||0),0);
  const el = $("tab-unread");
  el.textContent = total > 99 ? "99+" : String(total);
  el.hidden = total === 0;
}

/* ── thread rendering ── */
function renderThread(){
  const sc = SCENARIOS[state.current];
  $("head-name").textContent = sc.name;
  $("head-avatar").textContent = sc.initial;
  $("head-avatar").style.background = sc.grad;
  $("head-verified").hidden = !sc.verified;
  const st = $("head-status");
  st.className = "chat-status" + (sc.active ? " is-active" : "");
  st.innerHTML = sc.active ? '<span class="pulse-dot"></span>Active now' : esc(sc.city || "Freeborn member");

  $("peer-banner").hidden = !state.peerView;

  /* feed */
  const msgs = sc.messages;
  if(!msgs.length){
    feed.innerHTML = `
      <div class="empty-thread">
        <h2>Start with something real.</h2>
        <p>Your conversation is open. Choose a thought below or write your own.</p>
        <div class="openers">
          <button data-opener="What's a value you'll never compromise on?">What's a value you'll never compromise on?</button>
          <button data-opener="What does your ideal Sunday look like?">What does your ideal Sunday look like?</button>
          <button data-opener="Best meal you've had this month?">Best meal you've had this month?</button>
          <button data-opener="What's something you're building right now?">What's something you're building right now?</button>
        </div>
      </div>`;
  } else {
    let html = "", lastDay = null;
    for(const m of msgs){
      if(m.day !== lastDay){ html += `<div class="day">${esc(m.day)}</div>`; lastDay = m.day; }
      html += `<div class="msg ${m.mine?"out":"in"}"><div class="bubble">${esc(m.text)}</div></div>`;
    }
    feed.innerHTML = html;
  }
  renderWeMet();
  requestAnimationFrame(()=>{ feed.scrollTop = feed.scrollHeight; });
}

/* ── We Met zone ──────────────────────────────────────────────────────────
   Three in-flow states — NEVER a modal, never blocking the composer. */
function renderWeMet(){
  const sc = SCENARIOS[state.current];
  const inPeer = state.peerView;

  /* peer view: absolutely nothing private renders */
  if(inPeer){ wmSlot.hidden = true; wmSlot.innerHTML = ""; return; }

  const answered = state.weMetAnswered[sc.id];
  const dismissed = state.weMetDismissed[sc.id];

  /* saved (answered) state */
  if(answered){
    wmSlot.hidden = false;
    wmSlot.innerHTML = `
      <div class="wm-card wm-slim" role="status" aria-label="Private date note">
        <span class="wm-dot" aria-hidden="true"></span>
        <p>Date noted privately — similar intros ${answered.wantAgain?"on":"off"}.</p>
        <button class="wm-mini" id="wm-change">Change</button>
        <button class="wm-x" id="wm-hide" aria-label="Hide date note">${ICON.x}</button>
      </div>`;
    $("wm-change").onclick = ()=>{
      /* reopen the private outcome question only */
      state.weMetAnswered[sc.id] = null;
      sc.we = sc.we || {}; sc.we.stage = "outcome";
      renderWeMet(); renderPanel();
    };
    $("wm-hide").onclick = ()=>{
      state.weMetAnswered[sc.id] = null;
      state.weMetDismissed[sc.id] = true;
      toast("Private note hidden.");
      renderWeMet(); renderPanel();
    };
    return;
  }

  /* dismissed: nothing renders */
  if(dismissed || !eligible(sc)){ wmSlot.hidden = true; wmSlot.innerHTML = ""; return; }

  const stage = (sc.we && sc.we.stage) || "checkin";

  /* stage: outcome question (ONLY reachable after explicit "Yes, we met") */
  if(stage === "outcome"){
    wmSlot.hidden = false;
    wmSlot.innerHTML = `
      <div class="wm-card" role="status" aria-label="Private date outcome">
        <button class="wm-x" id="wm-x" aria-label="Dismiss outcome question">${ICON.x}</button>
        <div class="wm-row">
          <span class="wm-ic" aria-hidden="true">${ICON.lock}</span>
          <div class="wm-body">
            <p class="wm-eyebrow">Only you can see this</p>
            <p class="wm-title">Would you like to be introduced to similar people?</p>
            <p class="wm-sub">Your answer stays private and is never shown to them.</p>
            <div class="wm-actions">
              <button class="wm-btn brand" id="wm-yes">Yes</button>
              <button class="wm-btn ghost" id="wm-no">No thanks</button>
            </div>
          </div>
        </div>
      </div>`;
    $("wm-yes").onclick = ()=>answerOutcome(sc, true);
    $("wm-no").onclick  = ()=>answerOutcome(sc, false);
    $("wm-x").onclick   = ()=>{ sc.we.stage="checkin"; renderWeMet(); renderPanel(); };
    return;
  }

  /* stage: the subtle check-in (default for eligible threads) */
  wmSlot.hidden = false;
  wmSlot.innerHTML = `
    <div class="wm-card" role="status" aria-label="We Met check-in">
      <button class="wm-x" id="wm-x" aria-label="Dismiss check-in">${ICON.x}</button>
      <div class="wm-row">
        <span class="wm-ic" aria-hidden="true">${ICON.coffee}</span>
        <div class="wm-body">
          <p class="wm-eyebrow">A private check-in</p>
          <p class="wm-title">Have you met up in person?</p>
          <p class="wm-sub">Optional — your answer is private and never shown to them.</p>
          <div class="wm-actions">
            <button class="wm-btn brand" id="wm-met">Yes, we met</button>
            <button class="wm-btn ghost" id="wm-notyet">Not yet</button>
          </div>
        </div>
      </div>
    </div>`;

  $("wm-met").onclick = ()=>{
    /* explicit offline report → date-outcome questions begin.
       No toast here: the card's own "ONLY YOU CAN SEE THIS" copy is the
       acknowledgment, and a toast would cover the privacy copy on arrival. */
    sc.we = sc.we || {}; sc.we.stage = "outcome";
    renderWeMet(); renderPanel();
  };
  $("wm-notyet").onclick = ()=>{
    state.weMetDismissed[sc.id] = true;
    toast("No report recorded. We won't ask again here.");
    renderWeMet(); renderPanel();
  };
  $("wm-x").onclick = ()=>{
    state.weMetDismissed[sc.id] = true;
    toast("Check-in dismissed.");
    renderWeMet(); renderPanel();
  };
}

function answerOutcome(sc, wantAgain){
  state.weMetAnswered[sc.id] = { wantAgain };
  toast("Saved privately. Never shown to them.");
  renderWeMet(); renderPanel();
}

/* ── navigation ── */
function openThread(id){
  state.current = id;
  state.screen = "thread";
  document.body.dataset.screen = "thread";
  const sc = SCENARIOS[id];
  sc.unread = 0;
  $("screen-list").classList.remove("active");
  $("screen-thread").classList.add("active");
  renderThread(); renderList(); renderPanel();
}
function openList(){
  state.screen = "list";
  state.current = null;
  document.body.dataset.screen = "list";
  $("screen-thread").classList.remove("active");
  $("screen-list").classList.add("active");
  renderList(); renderPanel();
}

/* ── prototype panel (shared markup for desktop column + mobile sheet) ── */
function panelHTML(){
  const sc = state.current ? SCENARIOS[state.current] : null;
  const rows = [
    {id:"amara", n:"1", t:"Fresh match", s:"Day 0 · no prompt expected"},
    {id:"jonah", n:"2", t:"Under seven days", s:"Day 3 · no prompt expected"},
    {id:"elena", n:"3", t:"One-sided, day 12", s:"Age ok, reciprocity fails"},
    {id:"maya",  n:"4", t:"Eligible · day 8", s:"Two-way talk → check-in"}
  ];
  const meter = sc ? `
    <div class="meter">
      <div class="meter-row"><span class="k">Match age</span><span class="v ${sc.ageDays>=7?"ok":"no"}">${sc.ageDays} day${sc.ageDays===1?"":"s"} — needs ≥7 ${sc.ageDays>=7?"✓":"✗"}</span></div>
      <div class="meter-row"><span class="k">Reciprocity</span><span class="v ${sc.reciprocal?"ok":"no"}">${sc.reciprocal?"genuine two-way ✓":"one-sided ✗"}</span></div>
      <div class="meter-row"><span class="k">Check-in</span><span class="v ${whyNot(sc).cls}">${whyNot(sc).label}</span></div>
      <div class="meter-note">Reciprocity threshold: <b style="color:#e9c37c">REQUIRES PRODUCT-SPEC CONFIRMATION</b> — no message count is assumed anywhere in this prototype.</div>
    </div>` : `
    <div class="meter"><div class="meter-row"><span class="k">Open a conversation</span><span class="v wait">—</span></div>
    <div class="meter-note">Eligibility needs ≥7 days since the match <b>and</b> a genuine reciprocal conversation. Reciprocity threshold: <b style="color:#e9c37c">REQUIRES PRODUCT-SPEC CONFIRMATION</b>.</div></div>`;

  return `
    <div class="p-label">Jump to scenario</div>
    <div class="scenario-list">
      ${rows.map(r=>`<button class="scenario-btn" data-scenario="${r.id}" aria-current="${state.current===r.id}">
        <span class="n">${r.n}</span><span class="t"><b>${r.t}</b><span>${r.s}</span></span>
      </button>`).join("")}
    </div>
    <div class="p-label">Privacy</div>
    <button class="p-toggle" id="peer-toggle" aria-pressed="${state.peerView}">
      <span>View as them (peer)</span><span class="sw" aria-hidden="true"></span>
    </button>
    <div class="p-label">Eligibility — current thread</div>
    ${meter}
    <div class="p-label">&nbsp;</div>
    <button class="p-reset" id="reset-demo">Reset demo state</button>
    <p class="p-foot">Prototype-only state: fictional members, in-memory, no network or storage. Production eligibility logic is not implemented by this file.</p>`;
}

function renderPanel(){
  const html = panelHTML();
  $("panel-box").innerHTML = html;
  $("sheet-box").innerHTML = html;
  for(const box of [$("panel-box"),$("sheet-box")]){
    box.querySelectorAll("[data-scenario]").forEach(b=>{
      b.onclick = ()=>{ openThread(b.dataset.scenario); closeSheet(); };
    });
    const pt = box.querySelector("#peer-toggle");
    if(pt) pt.onclick = togglePeer;
    const rs = box.querySelector("#reset-demo");
    if(rs) rs.onclick = resetDemo;
  }
}

function togglePeer(){
  state.peerView = !state.peerView;
  toast(state.peerView ? "Peer view on — private answers are hidden." : "Back to your view.");
  if(state.screen==="thread") renderThread();
  renderPanel();
}

function resetDemo(){
  state.weMetDismissed = {};
  state.weMetAnswered = {};
  for(const id of ORDER){
    const sc = SCENARIOS[id];
    if(sc.we){ sc.we.stage = "checkin"; sc.we.wantAgain = null; }
  }
  SCENARIOS.amara.messages = [];
  SCENARIOS.amara.unread = 0;
  SCENARIOS.amara.matchedFresh = true;
  restoreMessages();
  state.peerView = false;
  state.search = ""; $("conv-search").value = "";
  state.box = "inbox";
  document.querySelectorAll(".tab-chip").forEach(c=>c.setAttribute("aria-pressed", String(c.dataset.box==="inbox")));
  toast("Demo state reset.");
  openList();
}

/* keep canned threads pristine across resets */
const PRISTINE = JSON.parse(JSON.stringify({
  maya:SCENARIOS.maya.messages, jonah:SCENARIOS.jonah.messages, elena:SCENARIOS.elena.messages
}));
function restoreMessages(){
  SCENARIOS.maya.messages = JSON.parse(JSON.stringify(PRISTINE.maya));
  SCENARIOS.jonah.messages = JSON.parse(JSON.stringify(PRISTINE.jonah));
  SCENARIOS.elena.messages = JSON.parse(JSON.stringify(PRISTINE.elena));
  SCENARIOS.maya.unread = 2; SCENARIOS.jonah.unread = 0; SCENARIOS.elena.unread = 0;
}

/* ── composer ── */
const input = $("composer-input"), sendBtn = $("btn-send");
function syncSend(){ sendBtn.disabled = input.value.trim().length === 0; }
input.addEventListener("input", ()=>{
  input.style.height = "41px";
  input.style.height = Math.min(input.scrollHeight, 140) + "px";
  syncSend();
});
input.addEventListener("keydown", e=>{
  if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); sendMessage(); }
});
sendBtn.addEventListener("click", sendMessage);

function sendMessage(){
  const text = input.value.trim();
  if(!text || !state.current) return;
  const sc = SCENARIOS[state.current];
  const last = sc.messages[sc.messages.length-1];
  sc.messages.push({ day: last ? last.day : "TODAY", mine:true, text });
  sc.matchedFresh = false;
  input.value = ""; input.style.height = "41px"; syncSend();
  renderThread(); renderList();
}

/* ── wiring ── */
$("conv-list").addEventListener("click", e=>{
  const row = e.target.closest("[data-open]");
  if(row) openThread(row.dataset.open);
});
feed.addEventListener("click", e=>{
  const op = e.target.closest("[data-opener]");
  if(op){ input.value = op.dataset.opener; input.focus(); syncSend(); }
});
$("btn-back").addEventListener("click", openList);
$("btn-search").addEventListener("click", ()=>{ $("conv-search").focus(); });
$("btn-bell").addEventListener("click", ()=>toast("Notifications are not part of this prototype."));
$("btn-manage").addEventListener("click", ()=>toast("Conversation management is not part of this prototype."));
$("btn-peer-profile").addEventListener("click", ()=>toast("Profile view is not part of this prototype."));
$("menu-profile").addEventListener("click", ()=>{ $("more-wrap").removeAttribute("open"); toast("Profile & safety are not part of this prototype."); });
$("btn-voice").addEventListener("click", ()=>toast("Calls are not part of this prototype."));
$("btn-video").addEventListener("click", ()=>toast("Calls are not part of this prototype."));
$("btn-mic").addEventListener("click", ()=>toast("Voice notes are not part of this prototype."));
document.querySelectorAll(".tab").forEach(t=>{
  t.addEventListener("click", ()=>{
    if(t.dataset.tab === "Messages"){ if(state.screen!=="list") openList(); return; }
    toast(t.dataset.tab + " is not part of this prototype — Messages only.");
  });
});
document.querySelectorAll(".tab-chip").forEach(c=>{
  c.addEventListener("click", ()=>{
    state.box = c.dataset.box;
    document.querySelectorAll(".tab-chip").forEach(x=>x.setAttribute("aria-pressed", String(x===c)));
    renderList();
  });
});
$("conv-search").addEventListener("input", e=>{ state.search = e.target.value; renderList(); });

/* attach menu */
const attachBtn = $("btn-attach"), attachMenu = $("attach-menu");
attachBtn.addEventListener("click", ()=>{
  const open = attachMenu.hidden;
  attachMenu.hidden = !open;
  attachBtn.setAttribute("aria-expanded", String(open));
  if(open){
    const scrim = document.createElement("div");
    scrim.className = "scrim"; scrim.id = "attach-scrim";
    scrim.addEventListener("click", closeAttach);
    $("screen-thread").appendChild(scrim);
  } else closeAttach();
});
function closeAttach(){
  attachMenu.hidden = true;
  attachBtn.setAttribute("aria-expanded","false");
  const s = $("attach-scrim"); if(s) s.remove();
}
attachMenu.addEventListener("click", e=>{
  const b = e.target.closest("[data-scope]");
  if(b){ closeAttach(); toast(b.dataset.scope + " is not part of this prototype."); }
});

/* more menu closes on outside click */
document.addEventListener("click", e=>{
  const mw = $("more-wrap");
  if(mw && mw.hasAttribute("open") && !mw.contains(e.target)) mw.removeAttribute("open");
});

/* prototype sheet (narrow screens) */
function closeSheet(){ $("proto-sheet").classList.remove("open"); $("proto-fab").setAttribute("aria-expanded","false"); }
$("proto-fab").addEventListener("click", ()=>{
  const sheet = $("proto-sheet");
  const open = !sheet.classList.contains("open");
  sheet.classList.toggle("open", open);
  $("proto-fab").setAttribute("aria-expanded", String(open));
});
$("sheet-close").addEventListener("click", closeSheet);
$("proto-sheet").addEventListener("click", e=>{ if(e.target === $("proto-sheet")) closeSheet(); });

/* boot */
document.body.dataset.screen = "list";
renderList();
renderPanel();
