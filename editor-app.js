"use strict";
/* Video Editor panel. On the Mac everything talks to the local server only.
   The same file also runs on studio.gali-management.com/editor.html (SITE mode): web/editor-site.js sets window.VE_SITE
   before this script loads, and answers api() from the clip's edit data. The site video is the already CUT light proxy,
   so SITE.base = the pieces it was built from, and the player maps edit time -> source -> proxy time. */
const SITE = window.VE_SITE || null;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const IG_W = 1080, IG_H = 1920;

const state = {
  pid: null, proj: null, caps: [], style: null, presets: null, fonts: null,
  variant: "original", prevTasks: {}, poll: null, homePoll: null,
  styleDirty: false, capsDirty: false, saving: false, playUntil: null,
  pps: 50, minPps: 10, activeIdx: -1, listening: null,
};

// ---------------- helpers ----------------
async function api(path, opts = {}) {
  if (SITE) return SITE.api(path, opts);
  const o = { ...opts };
  if (o.json !== undefined) {
    o.body = JSON.stringify(o.json);
    o.headers = { "Content-Type": "application/json", ...(o.headers || {}) };
    delete o.json;
  }
  const r = await fetch(path, o);
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("json") ? await r.json() : await r.blob();
  if (r.status === 401 && data && data.login) { location.href = "/login"; throw new Error(data.error); }
  if (!r.ok) throw new Error((data && data.error) || `שגיאה ${r.status}`);
  return data;
}
function toast(msg, ms = 2200) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}
function fmt(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}
function fmtShort(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}
function parseTime(s) {
  s = String(s).trim().replace(",", ".");
  if (!s) return NaN;
  const parts = s.split(":").map(Number);
  if (parts.some(isNaN)) return NaN;
  return parts.reduce((a, v) => a * 60 + v, 0);
}
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
const uid = () => "n" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const vid = () => $("#vid");

// ---------------- routing ----------------
window.addEventListener("hashchange", route);
function route() {
  if (SITE) { if (state.pid !== SITE.pid) openProject(SITE.pid); return; }
  const sc = location.hash.match(/^#\/s(?:\/([\w-]+))?(?:\/new\/([\w-]+))?/);
  $("#sched").classList.add("hidden");
  stopSchedPoll();
  if (sc) return openSched(sc[1] || "", sc[2]);
  const m = location.hash.match(/^#\/p\/([\w-]+)/);
  const c = location.hash.match(/^#\/c\/([\w-]+)/);
  const k = location.hash.match(/^#\/k\/([\w-]+)/);
  if (m) openProject(m[1]);
  else if (c) openCollection(c[1]);
  else if (k) openClient(k[1]);
  else showHome();
}

// ================= HOME =================
function showHome() {
  stopPoll();
  vid().pause();
  state.pid = null;
  stopCollPoll();
  $("#editor").classList.add("hidden");
  $("#collection").classList.add("hidden");
  $("#client").classList.add("hidden");
  $("#home").classList.remove("hidden");
  document.title = "עורך רילס";
  loadClients().then(() => { loadProjects(); loadCollections(); });
}

async function loadProjects() {
  const list = await api("/api/projects?loose=1");
  const grid = $("#projList");
  grid.innerHTML = "";
  $("#projEmpty").classList.toggle("hidden", list.length > 0);
  let busy = false;
  for (const p of list) {
    const t = p.tasks || {};
    let chip = "מוכן", ok = false;
    const run = Object.entries(t).find(([, v]) => v.state === "running" || v.state === "queued");
    if (run) {
      busy = true;
      const pct = Math.round((run[1].progress || 0) * 100);
      chip = ({ prepare: "מכין", transcribe: "מתמלל", enhance: "משפר אודיו", export: "מייצא" }[run[0]] || "עובד") + (pct ? ` ${pct}%` : "…");
    } else if (t.prepare && t.prepare.state === "error") chip = "שגיאה";
    else if (p.exported) { chip = "יוצא ✓"; ok = true; }
    const el = document.createElement("div");
    el.className = "proj";
    const thumb = p.thumb ? `style="background-image:url('/api/projects/${p.id}/media/thumb.jpg?${Math.round(p.created)}')"` : "";
    el.innerHTML = `<div class="thumb" ${thumb}>${p.thumb ? "" : "מכין…"}</div>
      <span class="chip ${ok ? "ok" : ""}">${esc(chip)}</span>
      <button class="del" title="מחיקת הפרויקט">✕</button>
      <div class="meta"><div class="name" title="${esc(p.name)}">${esc(p.name)}</div>
      <div class="muted small">${p.duration ? p.duration.toFixed(1) + " שנ׳" : ""} · ${new Date(p.created * 1000).toLocaleDateString("he-IL")}</div></div>`;
    el.onclick = () => (location.hash = `#/p/${p.id}`);
    $(".del", el).onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`למחוק את "${p.name}" מהתוכנה? (הקובץ המקורי שלך לא נמחק)`)) return;
      await api(`/api/projects/${p.id}`, { method: "DELETE" });
      loadProjects();
    };
    grid.appendChild(el);
  }
  clearTimeout(state.homePoll);
  if (busy && !state.pid) state.homePoll = setTimeout(loadProjects, 2000);
}

function setupUpload() {
  const drop = $("#drop"), input = $("#fileInput");
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) uploadFile(f); });
  input.addEventListener("change", () => { if (input.files[0]) uploadFile(input.files[0]); input.value = ""; });
  // allow dropping anywhere on the home screen
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    if (!$("#home").classList.contains("hidden") && e.target.closest("#drop") == null && e.target.closest("#collection") == null) {
      const f = e.dataTransfer.files[0];
      if (f) uploadFile(f);
    }
  });
}

function uploadFile(file) {
  const bar = $("#uploadBar"), msg = $("#uploadMsg");
  bar.classList.remove("hidden");
  msg.textContent = `מעתיק את "${file.name}" לתוכנה…`;
  const xhr = new XMLHttpRequest();
  xhr.open("POST", `/api/upload?name=${encodeURIComponent(file.name)}`);
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) $("i", bar).style.width = (e.loaded / e.total) * 100 + "%"; };
  xhr.onload = () => {
    bar.classList.add("hidden");
    $("i", bar).style.width = "0";
    let j = {};
    try { j = JSON.parse(xhr.responseText); } catch (_) {}
    if (xhr.status !== 200) { msg.textContent = j.error || "ההעלאה נכשלה"; return; }
    msg.textContent = "";
    location.hash = `#/p/${j.id}`;
  };
  xhr.onerror = () => { msg.textContent = "ההעלאה נכשלה. השרת פועל?"; };
  xhr.send(file);
}

// ================= EDITOR =================
async function openProject(pid) {
  clearTimeout(state.homePoll);
  if (state.pid !== pid) {
    state.prevTasks = {};
    state.activeIdx = -1;
  }
  state.pid = pid;
  stopCollPoll();
  $("#home").classList.add("hidden");
  $("#collection").classList.add("hidden");
  $("#client").classList.add("hidden");
  $("#editor").classList.remove("hidden");
  let p;
  try { p = await api(`/api/projects/${pid}`); }
  catch (e) { toast("הפרויקט לא נמצא"); location.hash = ""; return; }
  state.proj = p;
  state.caps = (p.captions || []).map((c) => ({ ...c }));
  state.style = { ...p.style };
  state.variant = p.audio.selected;
  state.styleDirty = state.capsDirty = false;
  state.pieces = (p.pieces || []).map((x) => [...x]);
  state.rev = p.rev || 0;
  state.hist = []; state.future = [];
  state.selPiece = -1; state.range = null; state.pendingSwitch = false;
  const vv = vid(); vv.dataset.url = ""; vv.dataset.mode = "";
  document.title = `${p.name} · עורך רילס`;
  $("#projName").textContent = p.name;
  $("#projName").title = p.name;
  renderTag();
  renderNav();
  state.presets = await api("/api/presets");
  if (!state.fonts) state.fonts = await api("/api/fonts");
  buildStyleForm();
  loadVideo(false);
  renderList();
  renderAudio();
  renderSpeakers();
  renderMulticam();
  fitTimeline();
  applyTasks(p.tasks || {}, true);
  setSaveState("");
  renderApprove();
  if (SITE) { SITE.opened(); return; }
  startPoll();
  api(`/api/projects/${pid}/proxyfull`, { method: "POST" }).catch(() => {});
}

function renderTag() {
  const p = state.proj, i = p.info || {};
  const parts = [];
  if (i.width) parts.push(`<bdi dir="ltr">${i.width}×${i.height}</bdi>`);
  parts.push(`${(p.duration || 0).toFixed(1)} שנ׳`);
  if (i.hdr) parts.push("HDR");
  $("#projTag").innerHTML = parts.join(" · ");
}

function renderNav() {
  const nav = state.proj.nav || {}, c = nav.collection;
  $("#navBox").classList.toggle("hidden", !c);
  $("#backBtn").textContent = c ? `→ ${c.name}` : "→ כל הסרטונים";
  if (!c) return;
  $("#navPos").textContent = `${c.index + 1}/${c.count}`;
  $("#prevBtn").disabled = !nav.prev;
  $("#nextBtn").disabled = !nav.next;
}
async function goNeighbour(which) {
  const id = state.proj.nav && state.proj.nav[which];
  if (!id) return;
  if (state.capsDirty || state.styleDirty) await saveAll();
  location.hash = `#/p/${id}`;
}

function proxyUrl(v) {
  const p = state.proj;
  return `/api/projects/${p.id}/media/proxy_${v}.mp4?v=${(p.proxy_mtime || {})[v] || 0}`;
}
function fullUrl(v) {
  const p = state.proj;
  return `/api/projects/${p.id}/media/proxyfull_${v}.mp4?v=${(p.proxyfull || {})[v] || 0}`;
}

// The light proxy matches the timeline only after the server rebuilt it. Until then the player
// plays the whole-source proxy and jumps over the removed ranges ("skip" mode), so every edit
// can be watched right away.
function wantedSource() {
  if (SITE) return { mode: "skip", url: SITE.videoUrl, variant: "original" };
  const p = state.proj;
  const has = (v) => p.proxies[v];
  const variant = has(state.variant) ? state.variant : (has("original") ? "original" : state.variant);
  const fresh = p.proxy_rev === state.rev && has(variant);
  if (fresh) return { mode: "cut", url: proxyUrl(variant), variant };
  const fv = (p.proxyfull || {})[state.variant] ? state.variant : ((p.proxyfull || {}).original ? "original" : null);
  if (fv) return { mode: "skip", url: fullUrl(fv), variant: fv };
  if (has(variant) && !(state.proj.cuts || []).length && state.pieces.length <= 1 && spd() === 1)
    return { mode: "cut", url: proxyUrl(variant), variant };   // nothing cut yet: same thing
  return null;
}

function loadVideo(keepTime = true) {
  const v = vid(), p = state.proj;
  const w = wantedSource();
  const msg = $("#stageMsg");
  if (!w) {
    if (state.pieces.length && !(p.tasks || {}).prepare) {
      msg.classList.remove("hidden");
      $("#stageMsgText").textContent = "מעדכן את התצוגה אחרי העריכה…";
    }
    return;
  }
  if (SITE) $("#tlWave").classList.toggle("stale", !SITE.sameAsBase(state.pieces));
  if (v.dataset.url === w.url) return;
  if (!v.paused && v.dataset.mode === "skip" && w.mode === "cut") { state.pendingSwitch = true; return; }
  const t = keepTime && v.dataset.url ? curT() : 0, playing = !v.paused;
  state.pendingSwitch = false;
  v.dataset.url = w.url;
  v.dataset.mode = w.mode;
  state.playMode = w.mode;
  v.src = w.url;
  v.addEventListener("loadedmetadata", function once() {
    v.removeEventListener("loadedmetadata", once);
    v.playbackRate = w.mode === "skip" && !SITE ? spd() : 1;
    v.preservesPitch = true;
    seek(Math.min(t, editDur()));
    if (playing) v.play();
    updateOverlay();
  });
  if ((p.tasks || {}).prepare === undefined || p.proxies.original) msg.classList.add("hidden");
  const wave = $("#tlWave");
  if (SITE) { wave.style.backgroundImage = SITE.waveUrl ? `url('${SITE.waveUrl}')` : ""; return; }
  wave.style.backgroundImage = `url('/api/projects/${p.id}/media/wave_${w.variant}.png?v=${(p.proxy_mtime || {})[w.variant] || 0}')`;
  wave.classList.toggle("stale", w.mode === "skip");
}

// ---------------- polling background tasks ----------------
function startPoll() {
  stopPoll();
  state.poll = setInterval(pollOnce, 1000);
}
function stopPoll() { clearInterval(state.poll); state.poll = null; }

async function pollOnce() {
  if (!state.pid) return;
  let p;
  try { p = await api(`/api/projects/${state.pid}`); } catch (_) { return; }
  if (p.id !== state.pid) return;
  const old = state.proj;
  state.proj = { ...p, captions: old.captions };
  if ((p.rev || 0) > state.rev && !state.committing) {
    // someone else (a batch job) changed the timeline / captions: take theirs
    toast("הסרטון עודכן ברקע ונטען מחדש");
    state.caps = (p.captions || []).map((c) => ({ ...c }));
    state.pieces = (p.pieces || []).map((x) => [...x]);
    state.rev = p.rev || 0;
    state.capsDirty = false;
    state.hist = []; state.future = [];
    renderList();
    renderTag();
    fitTimeline();
  }
  applyTasks(p.tasks || {}, false, p);
  loadVideo(true);
}

function applyTasks(tasks, initial, fresh) {
  const prev = state.prevTasks;
  const became = (name, st) => tasks[name] && tasks[name].state === st && (!prev[name] || prev[name].state !== st);
  const running = (name) => tasks[name] && (tasks[name].state === "running" || tasks[name].state === "queued");

  // preparing (proxy + first transcription)
  const prep = tasks.prepare;
  const stageMsg = $("#stageMsg");
  if (running("prepare") && !state.proj.proxies.original) {
    stageMsg.classList.remove("hidden");
    $("#stageMsgText").textContent = prep.msg || "מכין את הסרטון…";
    $("#stageBar").style.width = Math.round((prep.progress || 0) * 100) + "%";
  } else stageMsg.classList.add("hidden");
  if (fresh && fresh.proxies.original && !vid().dataset.url) { loadVideo(false); fitTimeline(); }

  // transcription notices
  const tr = running("prepare") && state.proj.proxies.original ? prep : (running("transcribe") ? tasks.transcribe : null);
  const cs = $("#capsStatus");
  if (tr) {
    cs.classList.remove("hidden", "err");
    cs.textContent = `${tr.msg || "מתמלל"}… ${Math.round((tr.progress || 0) * 100)}%`;
  } else if ((tasks.prepare && tasks.prepare.state === "error") || (tasks.transcribe && tasks.transcribe.state === "error")) {
    const t = tasks.transcribe && tasks.transcribe.state === "error" ? tasks.transcribe : tasks.prepare;
    cs.classList.remove("hidden");
    cs.classList.add("err");
    cs.textContent = "משהו נכשל: " + (t.msg || "");
  } else cs.classList.add("hidden");
  if (!initial && (became("prepare", "done") || became("transcribe", "done"))) {
    reloadFromServer(true);
  }

  // speaker detection
  const sk = tasks.speakers;
  if (running("speakers")) $("#spkStatus").textContent = `${sk.msg || "מזהה דוברים"}… ${Math.round((sk.progress || 0) * 100)}%`;
  else if (sk && sk.state === "error") $("#spkStatus").textContent = "הזיהוי נכשל: " + (sk.msg || "");
  if (!initial && became("speakers", "done")) {
    $("#spkStatus").textContent = "";
    reloadFromServer(true).then(() => {
      state.style = { ...state.proj.style };
      buildStyleForm();
      renderSpeakers();
      renderMulticam();
      renderList();
      toast("הדוברים זוהו. אפשר לתקן דובר בלחיצה על התגית בשורה");
    });
  }

  // filler cleaning
  const fl = tasks.fillers, fi = state.proj.fillers || {};
  $("#fillersUndoBtn").classList.toggle("hidden", !(fi.before || fi.removed) || fi.undone);
  if (running("fillers")) {
    $("#fillersBtn").disabled = true;
    cs.classList.remove("hidden", "err");
    cs.textContent = `🧹 ${fl.msg || "מנקה היסוסים"}… ${Math.round((fl.progress || 0) * 100)}%`;
  } else {
    $("#fillersBtn").disabled = false;
    if (fl && fl.state === "error") { cs.classList.remove("hidden"); cs.classList.add("err"); cs.textContent = "הניקוי נכשל: " + (fl.msg || ""); }
  }
  if (!initial && became("fillers", "done")) {
    const k = fi.kinds || {};
    toast(fi.undone ? "הוחזר כל מה שנחתך" :
      `נחתכו ${Object.values(k).reduce((a, b) => a + b, 0)} מקומות, ${fi.removed || 0} שנ׳` + (fi.vetoed ? ` (${fi.vetoed} בוטלו כי פגעו במילה)` : ""), 4500);
  }

  // enhancement
  const en = tasks.enhance, btn = $("#enhanceBtn");
  const enhanced = state.proj.audio.variants.includes("enhanced");
  if (running("enhance")) {
    btn.disabled = true;
    btn.classList.remove("done");
    btn.textContent = `✨ משפר… ${Math.round((en.progress || 0) * 100)}%`;
    $("#audioProgress").classList.remove("hidden");
    $("#audioProgMsg").textContent = en.msg || "משפר את הקול…";
    $("#audioBar").style.width = Math.round((en.progress || 0) * 100) + "%";
  } else {
    btn.disabled = false;
    btn.classList.toggle("done", enhanced);
    btn.textContent = enhanced ? "✓ אודיו משופר" : "✨ שיפור איכות אודיו";
    $("#audioProgress").classList.toggle("hidden", !(en && en.state === "error") && !running("custom_audio"));
    if (en && en.state === "error") $("#audioProgMsg").textContent = "השיפור נכשל: " + (en.msg || "");
    if (running("custom_audio")) $("#audioProgMsg").textContent = tasks.custom_audio.msg || "מעבד את קובץ הקול…";
  }
  if (!initial && (became("enhance", "done") || became("custom_audio", "done"))) {
    state.variant = state.proj.audio.selected;
    loadVideo(true);
    renderAudio();
    toast(became("enhance", "done") ? "האודיו המשופר מוכן, והוא מה שמתנגן עכשיו" : "קובץ הקול שלך נטען");
  }
  if (!initial && became("custom_audio", "error")) toast("לא הצלחתי לקרוא את קובץ הקול");

  // export
  const ex = tasks.export;
  if (ex && !$("#exportModal").classList.contains("hidden")) {
    if (running("export")) {
      $("#exportProgress").classList.remove("hidden");
      $("#exportDone").classList.add("hidden");
      $("#exportMsg").textContent = ex.msg || "מייצא…";
      $("#exportBar").style.width = Math.round((ex.progress || 0) * 100) + "%";
    } else if (ex.state === "done" && (became("export", "done") || initial)) showExportDone();
    else if (ex.state === "error") {
      $("#exportProgress").classList.add("hidden");
      $("#exportErr").classList.remove("hidden");
      $("#exportErr").textContent = "הייצוא נכשל:\n" + (ex.msg || "");
    }
  }
  state.prevTasks = JSON.parse(JSON.stringify(tasks));
}

async function reloadFromServer(capsToo) {
  const p = await api(`/api/projects/${state.pid}`);
  state.proj = p;
  state.rev = p.rev || 0;
  state.pieces = (p.pieces || []).map((x) => [...x]);
  if (capsToo) {
    state.caps = (p.captions || []).map((c) => ({ ...c }));
    state.capsDirty = false;
    renderList();
  }
  renderTag();
  loadVideo(true);
  fitTimeline();
}

// ---------------- caption overlay (server-rendered, identical to export) ----------------
const capCache = new Map();
function styleStr() { return JSON.stringify(state.style); }
function baseColor(c) { return (c && ((state.style && state.style.spk_base) || {})[c.spk]) || ""; }
function getCapImg(text, hl = -1, hc = "", ar = "", bc = "") {
  const key = styleStr() + "|" + hl + "|" + hc + "|" + text + "|" + ar + "|" + bc;
  if (capCache.has(key)) return capCache.get(key);
  const pr = SITE ? SITE.capImg(text, hl, hc, bc, state.style) : fetch(`/api/capimg?text=${encodeURIComponent(text)}&hl=${hl}&hc=${encodeURIComponent(hc || "")}&bc=${encodeURIComponent(bc || "")}&style=${encodeURIComponent(styleStr())}&ar=${encodeURIComponent(ar || "")}`)
    .then(async (r) => ({
      url: URL.createObjectURL(await r.blob()),
      l: +r.headers.get("X-Left"), t: +r.headers.get("X-Top"),
      w: +r.headers.get("X-W"), h: +r.headers.get("X-H"),
    }));
  capCache.set(key, pr);
  if (capCache.size > 600) {
    const first = capCache.keys().next().value;
    capCache.get(first).then((c) => URL.revokeObjectURL(c.url));
    capCache.delete(first);
  }
  return pr;
}

function capIndexAt(t) {
  const c = state.caps;
  for (let i = 0; i < c.length; i++) if (t >= c[i].start && t < c[i].end) return i;
  return -1;
}

let overlayToken = 0;
function updateOverlay() {
  const t = curT();
  const i = capIndexAt(t);
  const img = $("#capImg");
  setActive(i);
  if (i < 0 || !textWords(state.caps[i].text).length) { img.style.display = "none"; img.dataset.key = ""; return; }
  const text = state.caps[i].text.trim();
  let hl = -1;
  if (state.style.highlight) {
    const st = wordStates(state.caps[i]).find(([a, b]) => t >= a && t < b);
    hl = st ? st[2] : -1;
  }
  const hc = wordColor(state.caps[i], hl);
  const ar = state.caps[i].ar || "";
  const bc = baseColor(state.caps[i]);
  const key = styleStr() + "|" + hl + "|" + hc + "|" + text + "|" + ar + "|" + bc;
  if (img.dataset.key === key) return;
  const tok = ++overlayToken;
  getCapImg(text, hl, hc, ar, bc).then((c) => {
    if (tok !== overlayToken) return;
    img.src = c.url;
    img.style.left = (c.l / IG_W) * 100 + "%";
    img.style.top = (c.t / IG_H) * 100 + "%";
    img.style.width = (c.w / IG_W) * 100 + "%";
    img.style.display = "block";
    img.dataset.key = key;
  });
}

// --- same rules as app/captions.py (split_lines / word_states) ---
const textWords = (t) => (t || "").replace(/\|/g, " ").split(/\s+/).filter(Boolean);
function splitLines(text, st) {
  if (st.layout !== "groups") return [textWords(text)];
  let parts = (text || "").split("|").map((p) => p.trim().split(/\s+/).filter(Boolean)).filter((p) => p.length);
  if (parts.length === 1 && parts[0].join(" ").length > st.max_chars && parts[0].length > 1) {
    const ws = parts[0];
    let best = 1, bv = 1e9;
    for (let k = 1; k < ws.length; k++) {
      const v = Math.max(ws.slice(0, k).join(" ").length, ws.slice(k).join(" ").length);
      if (v < bv) { bv = v; best = k; }
    }
    parts = [ws.slice(0, best), ws.slice(best)];
  }
  return parts;
}
// ---------------- speakers (podcast) ----------------
function spkIds() { return Object.keys((state.proj && state.proj.speakers) || {}); }
function spkColor(id) { return ((state.style && state.style.spk_colors) || {})[id] || ""; }
function wordColor(c, k) {
  const sc = (state.style && state.style.spk_colors) || {};
  if (!Object.keys(sc).length || (k < 0 && !state.style.spk_text)) return "";
  const w = (c.words || [])[k];
  return sc[(w && w.spk) || c.spk] || "";
}
function setCapSpeaker(i, id) {
  const c = state.caps[i];
  pushHist();
  c.spk = id;
  (c.words || []).forEach((w) => (w.spk = id));
  $("#capImg").dataset.key = "";
  renderList();
  markCapsDirty();
}
function renderSpeakers() {
  const ids = spkIds(), box = $("#spkList");
  const mics = (state.proj && state.proj.mics) || [];
  $("#spkMicsBtn").classList.toggle("hidden", mics.length < 2);
  $("#spkMicABtn").textContent = "מיקרופון של דובר 1" + (mics.includes("A") ? " ✓" : "");
  $("#spkMicBBtn").textContent = "מיקרופון של דובר 2" + (mics.includes("B") ? " ✓" : "");
  if (!ids.length) { box.innerHTML = ""; return; }
  const count = (id) => state.caps.filter((c) => c.spk === id).length;
  box.innerHTML = ids.map((id) => `<div class="spk-row" data-id="${esc(id)}">
      <input type="color" value="${spkColor(id) || "#8fd3ff"}" title="צבע ההדגשה של הדובר">
      <input type="text" value="${esc(state.proj.speakers[id])}" placeholder="שם הדובר">
      <span class="muted small">${count(id)} כתוביות</span></div>`).join("");
  $$(".spk-row", box).forEach((row) => {
    const id = row.dataset.id;
    $("input[type=color]", row).addEventListener("input", (e) => setStyle({ spk_colors: { ...(state.style.spk_colors || {}), [id]: e.target.value.toUpperCase() } }));
    $("input[type=text]", row).addEventListener("change", async (e) => {
      state.proj.speakers[id] = e.target.value.trim() || id;
      await api(`/api/projects/${state.pid}/speakers`, { method: "PUT", json: { speakers: state.proj.speakers } });
      renderList();
    });
  });
}

function longestLine(text) { return Math.max(0, ...splitLines(text, state.style).map((l) => l.join(" ").length)); }
function wordStates(c) {
  const toks = textWords(c.text), n = toks.length;
  if (!n) return [];
  const ws = c.words || [];
  let starts;
  if (ws.length === n) starts = ws.map((w) => Math.max(c.start, Math.min(w.s, c.end)));
  else {
    const tot = toks.reduce((a, t) => a + t.length + 1, 0);
    let acc = 0;
    starts = toks.map((t) => { const s = c.start + (c.end - c.start) * acc / tot; acc += t.length + 1; return s; });
  }
  starts[0] = c.start;
  const out = [];
  for (let k = 0; k < n; k++) {
    const a = starts[k], b = k + 1 < n ? starts[k + 1] : c.end;
    if (b > a + 0.0005) out.push([a, b, k]);
  }
  return out;
}

const prefetchCaps = debounce(() => {
  const jobs = [];
  for (const c of state.caps) {
    const t = c.text.trim();
    if (!textWords(t).length) continue;
    if (state.style.highlight) wordStates(c).forEach(([, , k]) => jobs.push([t, k, wordColor(c, k), c.ar || "", baseColor(c)]));
    else jobs.push([t, -1, wordColor(c, -1), c.ar || "", baseColor(c)]);
  }
  const texts = [...new Map(jobs.map((j) => [j[1] + "|" + j[2] + "|" + j[0] + "|" + j[3] + "|" + j[4], j])).values()].slice(0, 400);
  let k = 0;
  const next = () => { if (k < texts.length) { const [t, h, hc, a, b] = texts[k++]; getCapImg(t, h, hc, a, b).then(next, next); } };
  for (let n = 0; n < 4; n++) next();
}, 400);

function tick() {
  const v = vid();
  if (state.playMode === "skip" && !v.paused) skipGaps();
  const t = curT();
  if (state.playUntil != null && t >= state.playUntil) { v.pause(); state.playUntil = null; }
  $("#timeLbl").textContent = `${fmtShort(t)} / ${fmtShort(editDur())}`;
  updateOverlay();
  placeHead(t);
  if (!v.paused) requestAnimationFrame(tick);
}

function setActive(i) {
  if (i === state.activeIdx) return;
  state.activeIdx = i;
  $$("#capList .cap.active").forEach((el) => el.classList.remove("active"));
  $$("#tlCaps .tl-cap.active").forEach((el) => el.classList.remove("active"));
  if (i < 0) return;
  const row = $(`#capList .cap[data-i="${i}"]`);
  const blk = $(`#tlCaps .tl-cap[data-i="${i}"]`);
  if (row) {
    row.classList.add("active");
    const editing = document.activeElement && document.activeElement.closest(".cap");
    if (!vid().paused && !editing) row.scrollIntoView({ block: "nearest" });
  }
  if (blk) blk.classList.add("active");
}

// ---------------- player ----------------
function togglePlay() {
  const v = vid();
  if (!v.src) return;
  stopListening();
  if (v.paused) { state.playUntil = null; v.play(); } else v.pause();
}
function seek(t) {
  const v = vid();
  t = Math.max(0, Math.min(t, editDur()));
  if (SITE) v.currentTime = srcToEditP(editToSrc(t + 0.0005), SITE.base);
  else if (state.playMode === "skip") v.currentTime = editToSrc(t) + 0.0005;
  else v.currentTime = t;
  tick();
}
function setupPlayer() {
  const v = vid();
  v.addEventListener("play", () => { $("#playBtn").textContent = "❚❚ עצור"; requestAnimationFrame(tick); });
  v.addEventListener("pause", () => { $("#playBtn").textContent = "▶ נגן"; tick(); if (state.pendingSwitch) loadVideo(true); });
  v.addEventListener("seeked", tick);
  v.addEventListener("timeupdate", () => { if (v.paused) tick(); });
  $("#playBtn").onclick = togglePlay;
  $("#stage").addEventListener("click", togglePlay);
  $("#enhanceBtn").onclick = startEnhance;
}

async function startEnhance() {
  if (state.proj.audio.variants.includes("enhanced")) { switchTab("audio"); return; }
  if (!state.proj.info.has_audio) { toast("בסרטון הזה אין קול"); return; }
  await api(`/api/projects/${state.pid}/enhance`, { method: "POST" });
  switchTab("audio");
  pollOnce();
}

// ---------------- captions list ----------------
function maxChars() { return (state.style && state.style.max_chars) || 19; }

function renderList() {
  const list = $("#capList");
  list.innerHTML = "";
  const mx = maxChars();
  $("#pipeHint").classList.toggle("hidden", state.style.layout !== "groups");
  state.caps.forEach((c, i) => {
    const row = document.createElement("div");
    const L = longestLine(c.text);
    const ids = spkIds();
    row.className = "cap" + (L > mx ? " long" : "") + (ids.length ? " has-spk" : "");
    row.dataset.i = i;
    const chip = ids.length ? `<button class="spk" title="לחיצה מחליפה דובר" style="background:${spkColor(c.spk) || "#e5e2dc"}">${esc((state.proj.speakers || {})[c.spk] || c.spk || "?")}</button>` : "";
    row.innerHTML = `<span class="num">${i + 1}</span>${chip}
      <div class="txt-wrap"><input class="txt" dir="rtl" value="${esc(c.text)}"><span class="cnt">${L}/${mx}</span></div>
      <input class="tm st" value="${fmt(c.start)}" title="התחלה">
      <input class="tm en" value="${fmt(c.end)}" title="סיום">
      <div class="acts"><button class="pl" title="ניגון השורה">▶</button><button class="sp" title="פיצול במקום הסמן">פצל</button><button class="mg" title="איחוד עם השורה הבאה">אחד</button><button class="cut" title="מחיקת המשפט גם מהווידאו">✂</button><button class="x" title="מחיקת הכתובית בלבד">✕</button></div>`;
    const txt = $(".txt", row);
    txt.addEventListener("input", () => {
      c.text = txt.value;
      const L2 = longestLine(c.text), long = L2 > mx;
      row.classList.toggle("long", long);
      $(".cnt", row).textContent = `${L2}/${mx}`;
      const blk = $(`#tlCaps .tl-cap[data-i="${i}"]`);
      if (blk) { blk.textContent = c.text.replace(/\s*\|\s*/g, " / "); blk.classList.toggle("long", long); }
      $("#capImg").dataset.key = "";
      updateOverlay();
      markCapsDirty(row);
    });
    txt.addEventListener("focus", () => { state.typedSinceFocus = false; if (vid().paused) seek(c.start + 0.01); });
    txt.addEventListener("beforeinput", () => { if (!state.typedSinceFocus) { pushHist(); state.typedSinceFocus = true; } });
    txt.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const next = $(`#capList .cap[data-i="${i + 1}"] .txt`);
        if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
        else txt.blur();
      }
    });
    for (const [cls, key] of [["st", "start"], ["en", "end"]]) {
      const inp = $("." + cls, row);
      inp.addEventListener("change", () => {
        const v = parseTime(inp.value);
        const prevEnd = i > 0 ? state.caps[i - 1].end : 0;
        const nextStart = i < state.caps.length - 1 ? state.caps[i + 1].start : (editDur() || 1e9);
        let ok = !isNaN(v);
        if (ok && key === "start") ok = v < c.end;
        if (ok && key === "end") ok = v > c.start;
        if (!ok) { inp.classList.add("bad"); toast("זמן לא תקין"); inp.value = fmt(c[key]); return; }
        inp.classList.remove("bad");
        let nv = v;
        if (key === "start" && nv < prevEnd) { nv = prevEnd; toast("הוזז כדי לא לחפוף לשורה הקודמת"); }
        if (key === "end" && nv > nextStart) { nv = nextStart; toast("הוזז כדי לא לחפוף לשורה הבאה"); }
        c[key] = Math.round(nv * 1000) / 1000;
        inp.value = fmt(c[key]);
        renderTimelineCaps();
        markCapsDirty(row);
        seek(c.start + 0.01);
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); });
    }
    $(".pl", row).onclick = () => { stopListening(); seek(c.start + 0.001); state.playUntil = c.end; vid().play(); };
    $(".sp", row).onclick = () => splitCap(i, txt.selectionStart);
    $(".mg", row).onclick = () => mergeCap(i);
    $(".x", row).onclick = () => deleteCap(i);
    const sb = $(".spk", row);
    if (sb) sb.onclick = () => { const ids = spkIds(); setCapSpeaker(i, ids[(ids.indexOf(c.spk) + 1) % ids.length]); };
    $(".cut", row).onclick = () => { pushHist(); cutEditRange(c.start, c.end, "המשפט נמחק מהווידאו"); };
    list.appendChild(row);
  });
  $("#capsCount").textContent = state.caps.length ? `${state.caps.length} שורות` : "";
  state.activeIdx = -1;
  renderTimelineCaps();
  updateOverlay();
  prefetchCaps();
}

function wordsMatch(c) {
  return !!(c.words && c.words.length && textWords(c.text).length === c.words.length);
}
const trimPipes = (s) => s.replace(/^[\s|]+|[\s|]+$/g, "");

function splitCap(i, pos) {
  pushHist();
  const c = state.caps[i], text = c.text;
  if (pos == null || pos <= 0 || pos >= text.length) {
    // nearest space to the middle
    const mid = text.length / 2;
    let best = -1;
    for (let k = 0; k < text.length; k++) if (text[k] === " " && (best < 0 || Math.abs(k - mid) < Math.abs(best - mid))) best = k;
    pos = best;
  } else {
    // snap the cursor to a word boundary
    let a = text.lastIndexOf(" ", pos), b = text.indexOf(" ", pos);
    if (text[pos] === " ") a = pos;
    pos = a < 0 ? b : b < 0 ? a : (pos - a <= b - pos ? a : b);
  }
  const left = pos > 0 ? trimPipes(text.slice(0, pos)) : "", right = pos > 0 ? trimPipes(text.slice(pos)) : "";
  if (!textWords(left).length || !textWords(right).length) { toast("אין מה לפצל בשורה של מילה אחת"); return; }
  let tSplit, lw, rw;
  if (wordsMatch(c)) {
    const n = textWords(left).length;
    lw = c.words.slice(0, n); rw = c.words.slice(n);
    tSplit = rw[0].s;
    if (!(tSplit > c.start && tSplit < c.end)) tSplit = null;
  }
  if (!tSplit) tSplit = c.start + (c.end - c.start) * (left.length / (left.length + right.length));
  tSplit = Math.round(tSplit * 1000) / 1000;
  const a = { ...c, end: tSplit, text: left, words: lw };
  const b = { id: uid(), start: tSplit, end: c.end, text: right, words: rw };
  state.caps.splice(i, 1, a, b);
  structuralChange();
}

function mergeCap(i) {
  pushHist();
  if (i >= state.caps.length - 1) { toast("אין שורה הבאה לאחד איתה"); return; }
  const a = state.caps[i], b = state.caps[i + 1];
  const joiner = state.style.layout === "groups" && !a.text.includes("|") && !b.text.includes("|") ? " | " : " ";
  const m = { ...a, end: b.end, text: (a.text.trim() + joiner + b.text.trim()).trim(),
    words: a.words && b.words ? a.words.concat(b.words) : undefined };
  state.caps.splice(i, 2, m);
  structuralChange();
}

function deleteCap(i) {
  pushHist();
  state.caps.splice(i, 1);
  structuralChange();
}

function addLine() {
  const t = curT(), D = editDur();
  let i = capIndexAt(t), start = t, insertAt;
  if (i >= 0) { start = state.caps[i].end; insertAt = i + 1; }
  else { insertAt = state.caps.findIndex((c) => c.start > t); if (insertAt < 0) insertAt = state.caps.length; }
  const nextStart = insertAt < state.caps.length ? state.caps[insertAt].start : D;
  const end = Math.min(start + 1.5, nextStart);
  if (end - start < 0.15) { toast("אין כאן רווח פנוי. אפשר לפצל שורה קיימת"); return; }
  pushHist();
  state.caps.splice(insertAt, 0, { id: uid(), start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text: "" });
  structuralChange();
  const inp = $(`#capList .cap[data-i="${insertAt}"] .txt`);
  if (inp) { inp.focus(); inp.scrollIntoView({ block: "center" }); }
}

function structuralChange() {
  renderList();
  markCapsDirty();
}

function markCapsDirty(row) {
  state.capsDirty = true;
  setSaveState("שינויים לא שמורים");
  saveCapsSoon(row);
}
const saveCapsSoon = debounce((row) => saveCaps().then(() => {
  if (row && row.isConnected) { row.classList.add("saved"); setTimeout(() => row.classList.remove("saved"), 700); }
}), 600);

async function saveCaps() {
  if (!state.capsDirty || !state.pid) return;
  state.capsDirty = false;
  setSaveState("שומר…");
  try {
    await api(`/api/projects/${state.pid}/captions`, { method: "PUT", json: { captions: state.caps, rev: state.rev } });
    setSaveState(state.styleDirty ? "העיצוב עוד לא נשמר" : "נשמר ✓");
  } catch (e) {
    if (/ברקע/.test(e.message)) { toast(e.message); reloadFromServer(true); return; }
    state.capsDirty = true; setSaveState("השמירה נכשלה");
  }
}
async function saveStyle() {
  await api(`/api/projects/${state.pid}/style`, { method: "PUT", json: { style: state.style } });
  state.styleDirty = false;
}
async function saveAll() {
  state.capsDirty = true;
  await saveCaps();
  await saveStyle();
  setSaveState("נשמר ✓");
}
function setSaveState(s) { $("#saveState").textContent = SITE ? SITE.saveText(s) : s; }

async function retranscribe() {
  if (!confirm("לתמלל מחדש? השורות הנוכחיות יוחלפו בתמלול חדש.")) return;
  await api(`/api/projects/${state.pid}/transcribe`, { method: "POST" });
  pollOnce();
}

// ---------------- style tab ----------------
const SWATCHES = ["#FFFFFF", "#FFE14D", "#FF9C9C", "#8FE7FF", "#B9F28C", "#1B1B1F"];
const STYLE_FIELDS = {
  size: (v) => `${(+v).toFixed(2)}%`, y: (v) => `${(+v).toFixed(1)}%`, shadow: (v) => `${v}%`,
  shadow_blur: (v) => v, outline: (v) => v, stroke: (v) => (+v).toFixed(1), line_h: (v) => (+v).toFixed(2), max_chars: (v) => v,
  max_width: (v) => `${(+v).toFixed(1)}%`, cx: (v) => `${(+v).toFixed(1)}%`,
};
const HL_SWATCHES = ["", "#80E0FF", "#FFE14D", "#FF9C9C", "#B9F28C"];

function buildStyleForm() {
  const ps = $("#presetSel");
  ps.innerHTML = `<option value="">— בחירת תבנית —</option>` + Object.keys(state.presets.presets)
    .map((n) => `<option value="${esc(n)}">${esc(n)}${n === state.presets.default ? " (ברירת מחדל)" : ""}</option>`).join("");
  const fs = $("#fontSel");
  const groups = { project: "פונטים של התוכנה", system: "פונטים של המחשב" };
  fs.innerHTML = Object.entries(groups).map(([g, label]) =>
    `<optgroup label="${label}">` + state.fonts.filter((f) => f.group === g)
      .map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("") + "</optgroup>").join("");
  if (![...fs.options].some((o) => o.value === state.style.font)) {
    fs.insertAdjacentHTML("afterbegin", `<option value="${esc(state.style.font)}">${esc(state.style.font.split("/").pop())}</option>`);
  }
  $("#swatches").innerHTML = SWATCHES.map((c) => `<span class="sw" data-c="${c}" style="background:${c}" title="${c}"></span>`).join("");
  $("#hlSwatches").innerHTML = HL_SWATCHES.map((c) => c
    ? `<span class="sw" data-c="${c}" style="background:${c}" title="${c}"></span>`
    : `<span class="sw" data-c="" title="בלי הדגשה" style="background:linear-gradient(135deg,#fff 45%,#d64545 45%,#d64545 55%,#fff 55%)"></span>`).join("");
  fillStyleForm();
}

function fillStyleForm() {
  const s = state.style;
  $("#fontSel").value = s.font;
  for (const k of Object.keys(STYLE_FIELDS)) {
    $("#st_" + k).value = s[k];
    $(`output[data-for="st_${k}"]`).textContent = STYLE_FIELDS[k](s[k]);
  }
  $("#st_color").value = s.color.toLowerCase();
  $$("#swatches .sw").forEach((el) => el.classList.toggle("on", el.dataset.c.toLowerCase() === s.color.toLowerCase()));
  $("#st_layout").value = s.layout || "line";
  $("#st_anchor").value = s.anchor || "bottom";
  $("#st_highlight").value = (s.highlight || "#80e0ff").toLowerCase();
  $$("#hlSwatches .sw").forEach((el) => el.classList.toggle("on", el.dataset.c.toLowerCase() === (s.highlight || "").toLowerCase()));
  const match = Object.entries(state.presets.presets).find(([, p]) => JSON.stringify(normStyle(p)) === JSON.stringify(normStyle(s)));
  $("#presetSel").value = match ? match[0] : "";
}
function normStyle(s) { const o = {}; Object.keys(s).sort().forEach((k) => (o[k] = String(s[k]).toLowerCase())); return o; }

const styleChanged = debounce(() => {
  $("#capImg").dataset.key = "";
  updateOverlay();
  prefetchCaps();
}, 120);

function setStyle(patch) {
  Object.assign(state.style, patch);
  state.styleDirty = true;
  setSaveState("העיצוב עוד לא נשמר");
  fillStyleForm();
  styleChanged();
  if (SITE) saveStyle().then(() => setSaveState("נשמר ✓"));   // a draft in the browser
  if ("max_chars" in patch || "layout" in patch || "font" in patch) renderList();
}

function setupStyleTab() {
  for (const k of Object.keys(STYLE_FIELDS)) {
    $("#st_" + k).addEventListener("input", (e) => setStyle({ [k]: +e.target.value }));
  }
  $("#fontSel").onchange = (e) => setStyle({ font: e.target.value });
  $("#st_layout").onchange = (e) => setStyle({ layout: e.target.value });
  $("#st_anchor").onchange = (e) => setStyle({ anchor: e.target.value });
  $("#st_highlight").addEventListener("input", (e) => setStyle({ highlight: e.target.value.toUpperCase() }));
  $("#hlSwatches").addEventListener("click", (e) => { const c = e.target.dataset.c; if (c !== undefined) setStyle({ highlight: c }); });
  $("#st_color").addEventListener("input", (e) => setStyle({ color: e.target.value.toUpperCase() }));
  $("#swatches").addEventListener("click", (e) => { const c = e.target.dataset.c; if (c) setStyle({ color: c }); });
  $("#presetSel").onchange = (e) => {
    const p = state.presets.presets[e.target.value];
    if (p) setStyle({ ...p });
  };
  $("#styleDefaultBtn").onclick = () => setStyle({ ...state.presets.presets[state.presets.default] });
  $("#styleSaveBtn").onclick = async () => { await saveStyle(); setSaveState("נשמר ✓"); toast("העיצוב נשמר לסרטון הזה"); };
  $("#presetSaveBtn").onclick = () => { $("#presetForm").classList.toggle("hidden"); $("#presetName").focus(); };
  $("#presetCancel").onclick = () => $("#presetForm").classList.add("hidden");
  $("#presetConfirm").onclick = savePreset;
  $("#presetName").addEventListener("keydown", (e) => { if (e.key === "Enter") savePreset(); });
  $("#exactBtn").onclick = exactFrame;
}

async function savePreset() {
  const name = $("#presetName").value.trim();
  if (!name) { toast("צריך לתת שם לתבנית"); return; }
  try {
    state.presets = await api("/api/presets", { method: "POST", json: { name, style: state.style, make_default: $("#presetDefault").checked } });
  } catch (e) { toast(e.message); return; }
  $("#presetForm").classList.add("hidden");
  $("#presetName").value = "";
  $("#presetDefault").checked = false;
  buildStyleForm();
  toast(`התבנית "${name}" נשמרה`);
}

async function exactFrame() {
  const m = $("#frameModal");
  m.classList.remove("hidden");
  $("#frameImg").removeAttribute("src");
  $("#frameLoading").classList.remove("hidden");
  try {
    const blob = await api(`/api/projects/${state.pid}/preview-frame`, { method: "POST", json: { t: curT(), style: state.style } });
    $("#frameImg").src = URL.createObjectURL(blob);
  } catch (e) { toast("לא הצלחתי להכין את הפריים: " + e.message, 4000); m.classList.add("hidden"); }
  $("#frameLoading").classList.add("hidden");
}

// ---------------- audio tab ----------------
const VARIANT_LABEL = {
  original: ["מקורי", "הקול כפי שהוקלט"],
  enhanced: ["משופר", "ללא רעשים וללא הד, עוצמה מאוזנת"],
  custom: ["קובץ הקול שלי", "הקובץ שהעלית"],
};
function renderAudio() {
  const p = state.proj, box = $("#audioOptions");
  const enhanced = p.audio.variants.includes("enhanced");
  $("#audioIntro").classList.toggle("hidden", enhanced);
  box.innerHTML = "";
  if (!enhanced) {
    const b = document.createElement("button");
    b.className = "btn enhance";
    b.textContent = "✨ שיפור איכות אודיו";
    b.onclick = startEnhance;
    box.appendChild(b);
  }
  if (p.audio.variants.length < 2) return;
  for (const v of p.audio.variants) {
    const [title, sub0] = VARIANT_LABEL[v] || [v, ""];
    let sub = sub0;
    const ei = p.audio.enhanced_info;
    if (v === "enhanced" && ei) sub = `ניקוי רעשים: ${ei.denoise}${ei.dereverb ? " · הסרת הד" : ""} · ⁦${ei.lufs != null ? ei.lufs.toFixed(1) : "-16"} LUFS⁩`;
    const el = document.createElement("div");
    el.className = "aopt" + (v === state.variant ? " on" : "");
    el.innerHTML = `<span class="radio"></span><div class="lbl"><b>${title}</b><span class="muted small">${esc(sub)}</span></div>
      <button class="btn sm listen">${state.listening === v ? "■ עצירה" : "▶ האזנה"}</button>`;
    el.onclick = () => selectVariant(v);
    $(".listen", el).onclick = (e) => { e.stopPropagation(); toggleListen(v); };
    box.appendChild(el);
  }
}

async function selectVariant(v) {
  if (v === state.variant) return;
  state.variant = v;
  renderAudio();
  loadVideo(true);
  try { await api(`/api/projects/${state.pid}/audio`, { method: "PUT", json: { selected: v } }); state.proj.audio.selected = v; }
  catch (e) { toast("לא נשמר: " + e.message); }
}

function toggleListen(v) {
  const a = $("#listenAudio");
  if (state.listening === v) { stopListening(); return; }
  vid().pause();
  const fresh = state.proj.proxy_rev === state.rev;
  a.src = fresh ? proxyUrl(v) : fullUrl(v);
  a.currentTime = fresh ? curT() : editToSrc(curT());
  a.play();
  state.listening = v;
  a.onended = stopListening;
  renderAudio();
}
function stopListening() {
  if (!state.listening) return;
  const a = $("#listenAudio");
  a.pause();
  state.listening = null;
  renderAudio();
}

function renderMulticam() {
  const p = state.proj || {}, mc = p.multicam || {}, cams = p.cams || ["A"], ids = spkIds();
  $("#mcOn").checked = !!mc.on;
  $("#mcMin").value = mc.min_shot || 2;
  $("#camBBtn").textContent = cams.length > 1 ? "החלפת המצלמה הנוספת ✓" : "העלאת מצלמה נוספת";
  const camName = (c) => (c === "A" ? "המצלמה של הסרטון" : `מצלמה ${c}`);
  $("#mcMap").innerHTML = cams.length < 2 || !ids.length ? "" : ids.map((id) => `<div class="mc-row"><span>${esc(p.speakers[id])}</span>
      <select data-spk="${esc(id)}">${cams.map((c) => `<option value="${c}"${(mc.map || {})[id] === c ? " selected" : ""}>${camName(c)}</option>`).join("")}</select></div>`).join("");
  $$("#mcMap select").forEach((s) => (s.onchange = saveMulticam));
}
async function saveMulticam() {
  const map = {};
  $$("#mcMap select").forEach((s) => (map[s.dataset.spk] = s.value));
  await api(`/api/projects/${state.pid}/multicam`, { method: "PUT", json: { on: $("#mcOn").checked, min_shot: +$("#mcMin").value || 2, map } });
  state.rev += 1;
  toast($("#mcOn").checked ? "החלפת מצלמות לפי הדובר פעילה. התצוגה מתעדכנת." : "החלפת המצלמות כבויה");
  pollOnce();
}

function setupSpeakers() {
  $("#mcOn").onchange = saveMulticam;
  $("#mcMin").onchange = saveMulticam;
  $("#camBBtn").onclick = () => $("#camInput").click();
  $("#camInput").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    toast("מעלה את המצלמה הנוספת…");
    const status = await new Promise((res) => {
      const x = new XMLHttpRequest();
      x.open("POST", `/api/projects/${state.pid}/camera?cam=B&name=${encodeURIComponent(f.name)}`);
      x.onload = () => res([x.status, x.responseText]);
      x.onerror = () => res([0, ""]);
      x.send(f);
    });
    let j = {};
    try { j = JSON.parse(status[1]); } catch (_) {}
    if (status[0] !== 200) { toast(j.error || "ההעלאה נכשלה"); return; }
    if (j.warn) toast(j.warn, 6000); else toast("המצלמה הנוספת נשמרה. בוחרים מצלמה לכל דובר ומסמנים החלפה.");
    await reloadFromServer(false);
    renderMulticam();
  });
  const go = async (method) => {
    await saveAll();
    try { await api(`/api/projects/${state.pid}/speakers/detect`, { method: "POST", json: { method } }); }
    catch (e) { toast(e.message); return; }
    $("#spkStatus").textContent = "מזהה דוברים…";
    pollOnce();
  };
  $("#spkVoiceBtn").onclick = () => go("voice");
  $("#spkMicsBtn").onclick = () => go("mics");
  let which = "A";
  ["#spkMicABtn", "#spkMicBBtn"].forEach((sel) => ($(sel).onclick = (e) => { which = e.currentTarget.dataset.spk; $("#micInput").click(); }));
  $("#micInput").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    toast("מעלה את קובץ המיקרופון…");
    const r = await fetch(`/api/projects/${state.pid}/mic?spk=${which}`, { method: "POST", body: f });
    const j = await r.json();
    if (!r.ok) { toast(j.error || "ההעלאה נכשלה"); return; }
    state.proj.mics = j.mics;
    renderSpeakers();
    toast(j.mics.length >= 2 ? "יש מיקרופון לכל דובר. אפשר ללחוץ 'זיהוי לפי המיקרופונים'" : "נשמר. עכשיו המיקרופון של הדובר השני");
  });
}

function setupAudioTab() {
  $("#customAudioBtn").onclick = () => $("#customAudioInput").click();
  $("#customAudioInput").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    toast("מעלה את קובץ הקול…");
    await fetch(`/api/projects/${state.pid}/custom-audio?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
    $("#audioProgress").classList.remove("hidden");
    $("#audioProgMsg").textContent = "מעבד את קובץ הקול…";
    pollOnce();
  });
}

// ---------------- tabs ----------------
function switchTab(name) {
  $$(".tab[data-tab]").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  $$(".tab-body").forEach((b) => b.classList.toggle("hidden", b.id !== "tab-" + name));
}

// ---------------- timeline ----------------
const MAX_PPS = 320;

// ---------------- timeline model (same rules as app/project.py) ----------------
const r3 = (x) => Math.round(x * 1000) / 1000;
function spd() { return (state.proj && state.proj.speed) || 1; }
function fps() { return (state.proj && state.proj.info && state.proj.info.fps) || 25; }
function snapF(t) { const f = fps(); return Math.round(t * f) / f; }
function piecesDur(P) { return P.reduce((a, [s, e]) => a + (e - s), 0) / spd(); }
function editDur() { return state.pieces && state.pieces.length ? piecesDur(state.pieces) : ((state.proj && state.proj.duration) || 0); }
function editToSrcP(t, P) {
  t *= spd(); let acc = 0;
  for (const [s, e] of P) { const L = e - s; if (t <= acc + L) return s + (t - acc); acc += L; }
  return P.length ? P[P.length - 1][1] : t;
}
function srcToEditP(t, P) {
  let acc = 0;
  for (const [s, e] of P) { if (t < s) return acc / spd(); if (t <= e) return (acc + (t - s)) / spd(); acc += e - s; }
  return acc / spd();
}
const editToSrc = (t) => editToSrcP(t, state.pieces);
const srcToEdit = (t) => srcToEditP(t, state.pieces);
function curT() {
  const v = vid();
  if (SITE) return srcToEdit(editToSrcP(v.currentTime || 0, SITE.base));
  return state.playMode === "skip" ? srcToEdit(v.currentTime || 0) : (v.currentTime || 0);
}
let _mp = {};
function mergedPieces() {
  if (_mp.src === state.pieces) return _mp.out;
  const out = [], tol = SITE ? 3e-3 : 1e-4;
  // on the site: the kept ranges in the time of the cut proxy, so untouched cuts need no jump
  const P = SITE ? state.pieces.map((x) => x.map((t) => srcToEditP(t, SITE.base))) : state.pieces;
  _mp = { src: state.pieces, out };
  for (const [s, e] of P) {
    if (out.length && Math.abs(s - out[out.length - 1][1]) < tol) out[out.length - 1][1] = e;
    else out.push([s, e]);
  }
  return out;
}
function skipGaps() {
  const v = vid(), s = v.currentTime;
  const P = mergedPieces();
  if (P.some(([a, b]) => s >= a - 0.02 && s < b - 0.02)) return;
  const nxt = P.find(([a]) => a > s - 0.02);
  if (nxt) v.currentTime = nxt[0] + 0.001;
  else v.pause();
}
function pieceRanges() {          // [edit start, edit end] of every piece
  let acc = 0;
  return state.pieces.map(([s, e]) => { const a = acc; acc += (e - s) / spd(); return [a, acc]; });
}
function removeEditRange(P, a, b) {
  a *= spd(); b *= spd();
  const out = []; let acc = 0;
  for (const [s, e] of P) {
    const L = e - s, lo = acc, hi = acc + L;
    if (b <= lo || a >= hi) out.push([s, e]);
    else { if (a > lo) out.push([s, s + (a - lo)]); if (b < hi) out.push([s + (b - lo), e]); }
    acc += L;
  }
  return out.filter(([s, e]) => e - s > 1e-3).map(([s, e]) => [r3(s), r3(e)]);
}
// captions follow the video: map every time through the old and the new pieces
function remapCaps(oldP, newP) {
  const m = (t) => srcToEditP(editToSrcP(t, oldP), newP);
  const out = [];
  for (const c of state.caps) {
    const s = m(c.start), e = m(c.end);
    if (e - s < 0.08) continue;
    const nc = { ...c, start: r3(s), end: r3(e) };
    if (c.words) nc.words = c.words.map((w) => ({ ...w, s: r3(m(w.s)), e: r3(m(w.e)) }));
    out.push(nc);
  }
  state.caps = out;
}

// ---------------- undo / redo ----------------
function snapshot() { return JSON.stringify({ p: state.pieces, c: state.caps }); }
function pushHist() {
  state.hist.push(snapshot());
  if (state.hist.length > 120) state.hist.shift();
  state.future = [];
  updEditButtons();
}
function restore(snap) {
  const { p, c } = JSON.parse(snap);
  const piecesChanged = JSON.stringify(p) !== JSON.stringify(state.pieces);
  state.pieces = p; state.caps = c;
  renderList();
  if (piecesChanged) commitTimeline(); else markCapsDirty();
  renderTimeline();
}
function undo() {
  if (!state.hist.length) { toast("אין מה לבטל"); return; }
  state.future.push(snapshot());
  restore(state.hist.pop());
  toast("בוטל");
}
function redo() {
  if (!state.future.length) return;
  state.hist.push(snapshot());
  restore(state.future.pop());
}

// ---------------- timeline edits ----------------
async function commitTimeline() {
  state.committing = true;
  setSaveState("שומר…");
  try {
    const r = await api(`/api/projects/${state.pid}/timeline`, { method: "PUT", json: { cuts: state.pieces, captions: state.caps, rev: state.rev } });
    state.rev = r.rev;
    state.capsDirty = false;
    setSaveState("נשמר ✓");
  } catch (e) {
    toast(e.message);
    if (/ברקע/.test(e.message)) await reloadFromServer(true);
  } finally { state.committing = false; }
  renderTag();
  loadVideo(true);
}
function applyPieces(newP, msg) {
  const oldP = state.pieces.map((x) => [...x]);
  if (!newP.length) { toast("אי אפשר למחוק את כל הסרטון"); state.hist.pop(); return; }
  const t = curT();
  state.pieces = newP;
  remapCaps(oldP, newP);
  state.selPiece = -1; state.range = null;
  renderList();
  fitTimeline();
  seek(Math.min(srcToEditP(editToSrcP(t, oldP), newP), editDur()));
  if (msg) toast(msg);
  commitTimeline();
}
function cutEditRange(a, b, msg) {
  a = Math.max(0, a); b = Math.min(editDur(), b);
  if (b - a < 0.02) return;
  // snap to frames in source time so picture and sound stay together
  const sa = snapF(editToSrc(a)), sb = snapF(editToSrc(b));
  applyPieces(removeEditRange(state.pieces, srcToEdit(sa), srcToEdit(sb)), msg || `נמחקו ${(b - a).toFixed(1)} שנ׳`);
}
function splitAtPlayhead() {
  const t = curT(), src = snapF(editToSrc(t));
  const i = state.pieces.findIndex(([s, e]) => src > s + 0.04 && src < e - 0.04);
  if (i < 0) { toast("הסמן על גבול של קטע"); return; }
  pushHist();
  const [s, e] = state.pieces[i];
  const newP = state.pieces.map((x) => [...x]);
  newP.splice(i, 1, [s, src], [src, e]);
  state.pieces = newP;          // captions don't move on a split
  state.selPiece = i + 1;
  renderTimeline();
  commitTimeline();
  toast("פוצל. אפשר לסמן קטע וללחוץ Delete");
}
function deleteSelection() {
  if (state.range && state.range[1] - state.range[0] > 0.02) {
    pushHist(); cutEditRange(state.range[0], state.range[1]); return;
  }
  if (state.selPiece >= 0 && state.selPiece < state.pieces.length) {
    if (state.pieces.length === 1) { toast("זה הקטע היחיד. אפשר לסמן טווח בתוכו"); return; }
    const [a, b] = pieceRanges()[state.selPiece];
    pushHist(); cutEditRange(a, b, "הקטע נמחק"); return;
  }
  toast("קודם מסמנים קטע (לחיצה על פס הווידאו) או טווח (Shift+גרירה, או I ו-O)");
}
function cropToRange() {
  if (!state.range || state.range[1] - state.range[0] < 0.2) { toast("קודם מסמנים טווח (Shift+גרירה, או I ו-O)"); return; }
  const [a, b] = state.range, D = editDur();
  pushHist();
  let P = removeEditRange(state.pieces, b, D);
  P = removeEditRange(P, 0, a);
  applyPieces(P, "נשאר רק הטווח המסומן");
}
function trimTo(which) {
  const t = curT();
  pushHist();
  if (which === "start") cutEditRange(0, t, "נמחק מההתחלה עד הסמן");
  else cutEditRange(t, editDur(), "נמחק מהסמן עד הסוף");
}
function setRangeEdge(edge) {
  const t = curT();
  let [a, b] = state.range || [t, t];
  if (edge === "in") a = t; else b = t;
  if (b < a) [a, b] = [b, a];
  state.range = [a, b];
  renderSel();
}
function updEditButtons() {
  $("#tlUndo").disabled = !state.hist.length;
  $("#tlRedo").disabled = !state.future.length;
  const r = state.range, cut = state.pieces.length > 1 || (state.proj && (state.proj.cuts || []).length);
  const removed = state.proj && state.proj.info ? (state.proj.info.duration / spd() - editDur()) : 0;
  $("#tlInfo").textContent = (r && r[1] - r[0] > 0.02 ? `מסומן ${(r[1] - r[0]).toFixed(2)} שנ׳ · ` : "") +
    (cut ? `${state.pieces.length} קטעים · נחתכו ${Math.max(0, removed).toFixed(1)} שנ׳` : "");
}

// ---------------- timeline view ----------------
function fitTimeline() {
  const D = editDur() || 1;
  const W = $("#tl").clientWidth || 800;
  state.minPps = Math.max(2, (W - 16) / D);
  const z = +$("#zoomRange").value;
  state.pps = zoomToPps(z);
  renderTimeline();
}
function zoomToPps(z) { return state.minPps * Math.pow(Math.max(1, MAX_PPS / state.minPps), z / 100); }
function ppsToZoom(p) { const r = Math.max(1.0001, MAX_PPS / state.minPps); return Math.max(0, Math.min(100, (Math.log(p / state.minPps) / Math.log(r)) * 100)); }

function renderTimeline() {
  const D = editDur(), pps = state.pps;
  $("#tlInner").style.width = Math.max($("#tl").clientWidth, D * pps + 16) + "px";
  const ruler = $("#tlRuler");
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  const step = steps.find((s) => s * pps >= 72) || 120;
  let html = "";
  for (let t = 0; t <= D + 1e-6; t += step) html += `<div class="tick" style="left:${t * pps}px">${fmtTick(t, step)}</div>`;
  const minor = step / 5;
  if (minor * pps >= 9) for (let t = minor; t < D; t += minor) if (Math.abs(t / step - Math.round(t / step)) > 1e-3) html += `<div class="tick minor" style="left:${t * pps}px"></div>`;
  ruler.innerHTML = html;
  renderPieces();
  renderTimelineCaps();
  renderSel();
  placeHead(curT());
}
function renderPieces() {
  const pps = state.pps;
  $("#tlVideo").innerHTML = pieceRanges().map(([a, b], i) => {
    const w = Math.max(3, (b - a) * pps - 1);
    const [s, e] = state.pieces[i];
    return `<div class="tl-piece${i === state.selPiece ? " sel" : ""}" data-i="${i}" style="left:${a * pps}px;width:${w}px" title="מקור ${fmt(s)}–${fmt(e)}">
      <span class="h l" data-edge="l"></span>${w > 60 ? `<span class="lbl">${fmtShort(s)}</span>` : ""}<span class="h r" data-edge="r"></span></div>`;
  }).join("");
  updEditButtons();
}
function renderSel() {
  const el = $("#tlSel"), r = state.range;
  if (!r || r[1] - r[0] < 0.01) { el.classList.add("hidden"); updEditButtons(); return; }
  el.classList.remove("hidden");
  el.style.left = r[0] * state.pps + "px";
  el.style.width = (r[1] - r[0]) * state.pps + "px";
  updEditButtons();
}
function fmtTick(t, step) {
  const m = Math.floor(t / 60), s = t - m * 60;
  const dec = step < 1 ? 1 : 0;
  return `${m}:${s.toFixed(dec).padStart(dec ? 4 : 2, "0")}`;
}
function renderTimelineCaps() {
  const pps = state.pps, mx = maxChars();
  $("#tlCaps").innerHTML = state.caps.map((c, i) =>
    `<div class="tl-cap${longestLine(c.text) > mx ? " long" : ""}${i === state.activeIdx ? " active" : ""}${spkColor(c.spk) ? " spk" : ""}" data-i="${i}" style="left:${c.start * pps}px;width:${Math.max(3, (c.end - c.start) * pps - 2)}px;--spk:${spkColor(c.spk)}" title="${esc(c.text)}">${esc(c.text.replace(/\s*\|\s*/g, " / "))}</div>`).join("");
}
function placeHead(t) {
  const x = t * state.pps;
  $("#tlHead").style.left = x + "px";
  const tl = $("#tl");
  if (!vid().paused && (x < tl.scrollLeft || x > tl.scrollLeft + tl.clientWidth - 40)) tl.scrollLeft = x - 60;
}
function setupTimeline() {
  const tl = $("#tl");
  const tAt = (clientX) => Math.max(0, Math.min(editDur(), (clientX - $("#tlInner").getBoundingClientRect().left) / state.pps));
  tl.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const t0 = tAt(e.clientX);
    const handle = e.target.closest(".h");
    const piece = e.target.closest(".tl-piece");
    const blk = e.target.closest(".tl-cap");
    // drag the edge of a video piece = trim / extend it (ripple)
    if (handle && piece) {
      e.preventDefault();
      const i = +piece.dataset.i, edge = handle.dataset.edge;
      const [s0, e0] = state.pieces[i];
      let lo = i > 0 ? state.pieces[i - 1][1] : 0;
      let hi = i < state.pieces.length - 1 ? state.pieces[i + 1][0] : state.proj.info.duration;
      if (SITE) {                                   // only footage that is in the proxy can come back here
        const b = SITE.base.find(([x, y]) => s0 >= x - 2e-3 && e0 <= y + 2e-3);
        if (b) { lo = Math.max(lo, b[0]); hi = Math.min(hi, b[1]); }
      }
      let ns = s0, ne = e0;
      const tip = $("#tlInfo");
      const move = (ev) => {
        const d = ((ev.clientX - e.clientX) / state.pps) * spd();
        if (edge === "l") ns = snapF(Math.min(e0 - 0.1, Math.max(lo, s0 + d)));
        else ne = snapF(Math.max(s0 + 0.1, Math.min(hi, e0 + d)));
        piece.style.outline = "2px solid #ffd666";
        tip.textContent = `קטע ${i + 1}: ${((ne - ns) / spd()).toFixed(2)} שנ׳ (${((ne - ns) - (e0 - s0)) >= 0 ? "+" : ""}${(((ne - ns) - (e0 - s0)) / spd()).toFixed(2)})`;
      };
      const up = () => {
        window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up);
        if (SITE && ((edge === "l" && ns <= lo + 0.05) || (edge === "r" && ne >= hi - 0.05))) toast("להחזיר קטע שכבר נחתך אי אפשר כאן. כותבים את זה ב\"בקשה לתיקון גדול\"", 4500);
        if (Math.abs(ns - s0) < 1e-4 && Math.abs(ne - e0) < 1e-4) { renderPieces(); return; }
        pushHist();
        const P = state.pieces.map((x) => [...x]); P[i] = [r3(ns), r3(ne)];
        applyPieces(P, "הקטע עודכן");
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
      return;
    }
    if (blk && !e.shiftKey) {
      const i = +blk.dataset.i;
      seek(state.caps[i].start + 0.001);
      const row = $(`#capList .cap[data-i="${i}"]`);
      if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    if (piece && !e.shiftKey) { state.selPiece = +piece.dataset.i; state.range = null; renderPieces(); renderSel(); }
    else if (!e.shiftKey) { state.selPiece = -1; renderPieces(); }
    // Shift+drag = range selection, plain drag = scrub
    if (e.shiftKey) {
      e.preventDefault();
      const a0 = state.range && Math.abs(state.range[0] - t0) > Math.abs(state.range[1] - t0) ? state.range[0] : t0;
      state.range = [Math.min(a0, t0), Math.max(a0, t0)];
      renderSel();
      const move = (ev) => { const t = tAt(ev.clientX); state.range = [Math.min(a0, t), Math.max(a0, t)]; renderSel(); };
      const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
      return;
    }
    if (!piece) { state.range = null; renderSel(); }
    seek(t0);
    const move = (ev) => seek(tAt(ev.clientX));
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  tl.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = tl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const tAtMouse = (tl.scrollLeft + mx) / state.pps;
      const factor = Math.exp(-e.deltaY * 0.006);
      setPps(state.pps * factor);
      tl.scrollLeft = tAtMouse * state.pps - mx;
    } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      tl.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  const zoomBy = (f) => {
    const center = (tl.scrollLeft + tl.clientWidth / 2) / state.pps;
    setPps(state.pps * f);
    tl.scrollLeft = center * state.pps - tl.clientWidth / 2;
  };
  $("#zoomIn").onclick = () => zoomBy(1.5);
  $("#zoomOut").onclick = () => zoomBy(1 / 1.5);
  $("#zoomFit").onclick = () => { $("#zoomRange").value = 0; fitTimeline(); };
  $("#zoomRange").addEventListener("input", (e) => { state.pps = zoomToPps(+e.target.value); renderTimeline(); });
  window.addEventListener("resize", debounce(fitTimeline, 150));
  $("#tlSplit").onclick = splitAtPlayhead;
  $("#tlDelete").onclick = deleteSelection;
  $("#tlCrop").onclick = cropToRange;
  $("#tlTrimStart").onclick = () => trimTo("start");
  $("#tlTrimEnd").onclick = () => trimTo("end");
  $("#tlUndo").onclick = undo;
  $("#tlRedo").onclick = redo;
}
function setPps(p) {
  state.pps = Math.max(state.minPps, Math.min(MAX_PPS, p));
  $("#zoomRange").value = ppsToZoom(state.pps);
  renderTimeline();
}

// ---------------- approval (fast review of a collection) ----------------
function renderApprove() {
  const on = !!(state.proj && state.proj.approved);
  const b = $("#approveBtn");
  b.classList.toggle("on", on);
  b.textContent = on ? "✓ מאושר" : "✓ אישור";
}
async function toggleApprove() {
  const on = !(state.proj && state.proj.approved);
  await saveAll();
  await api(`/api/projects/${state.pid}/approve`, { method: "PUT", json: { approved: on } });
  state.proj.approved = on;
  renderApprove();
  toast(on ? "סומן כמאושר" : "האישור הוסר");
}
async function approveAndNext() {
  if (!(state.proj && state.proj.approved)) await toggleApprove();
  const nxt = state.proj.nav && state.proj.nav.next;
  if (nxt) location.hash = `#/p/${nxt}`; else toast("זה היה האחרון במקבץ");
}

// export in the background + approve when it finishes + jump to the next clip
async function exportApproveNext() {
  await saveAll();
  const r = await api(`/api/projects/${state.pid}/export-approve`, { method: "POST" });
  if (!r.started) { toast("הסרטון כבר בייצוא או בעיבוד אחר. נסי שוב בעוד רגע"); return; }
  toast("נשלח לייצוא ברקע. יסומן כמאושר כשהייצוא יסתיים ✓", 4000);
  const nxt = state.proj.nav && state.proj.nav.next;
  if (nxt) location.hash = `#/p/${nxt}`;
  else if (state.proj.nav && state.proj.nav.collection) location.hash = `#/c/${state.proj.nav.collection.id}`;
}

// ---------------- export ----------------
async function startExport() {
  await saveAll();
  const m = $("#exportModal");
  m.classList.remove("hidden");
  $("#exportDone").classList.add("hidden");
  $("#exportErr").classList.add("hidden");
  $("#exportProgress").classList.remove("hidden");
  $("#exportMsg").textContent = "מתחיל…";
  $("#exportBar").style.width = "0";
  state.prevTasks.export = null;
  await api(`/api/projects/${state.pid}/export`, { method: "POST" });
  pollOnce();
}
async function showExportDone() {
  const p = await api(`/api/projects/${state.pid}`);
  const ex = p.exports || {};
  $("#exportProgress").classList.add("hidden");
  $("#exportDone").classList.remove("hidden");
  const info = (e, label) => !e ? "" :
    `${e.width}×${e.height} · ${label} · ${(e.size / 1e6).toFixed(1)}MB · איכות מול המקור: ${e.psnr} dB ${e.psnr_ok ? "✓" : "⚠️ נמוך מ-45"}`;
  $("#dlInfoIg").textContent = info(ex.instagram, "H.264");
  $("#dlInfoSrc").textContent = info(ex.source, ex.source && ex.source.codec === "hevc" ? "HEVC 10 ביט" : "H.264");
  const t = Date.now();
  $("#dlIg").href = `/api/projects/${state.pid}/download/instagram?t=${t}`;
  $("#dlSrc").href = `/api/projects/${state.pid}/download/source?t=${t}`;
  // the source-quality file is no longer exported by default (11.11): offer it on request
  $("#dlSrc").classList.toggle("hidden", !ex.source);
  $("#mkSrc").classList.toggle("hidden", !!ex.source);
  if (!ex.source) $("#dlInfoSrc").textContent = "לא נוצרה. לא נחוצה לרשתות, רק לארכיון או להקרנה";
  $("#mkSrc").onclick = async () => {
    $("#exportDone").classList.add("hidden");
    $("#exportProgress").classList.remove("hidden");
    $("#exportMsg").textContent = "מייצא גרסה באיכות מקור…";
    $("#exportBar").style.width = "0";
    state.prevTasks.export = null;
    await api(`/api/projects/${state.pid}/export-source`, { method: "POST" });
    pollOnce();
  };
}

// ---------------- global keys / wiring ----------------
function setupGlobal() {
  document.addEventListener("keydown", (e) => {
    if ($("#editor").classList.contains("hidden")) return;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod && key === "s") { e.preventDefault(); saveAll().then(() => toast("נשמר")); return; }
    if (SITE && mod && e.key === "Enter") { e.preventDefault(); return; }
    if (mod && e.shiftKey && e.key === "Enter") { e.preventDefault(); exportApproveNext(); return; }
    if (mod && e.key === "Enter") { e.preventDefault(); approveAndNext(); return; }
    if (e.key === "Escape") {
      $$(".modal").forEach((m) => m.classList.add("hidden"));
      state.range = null; state.selPiece = -1; renderSel(); renderPieces();
    }
    const tag = (e.target.tagName || "").toLowerCase();
    const typing = ["input", "textarea", "select"].includes(tag) || e.target.isContentEditable;
    if (typing) return;
    if (mod && key === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && key === "y") { e.preventDefault(); redo(); return; }
    if (mod) return;
    const t = curT(), f = 1 / fps();
    const go = (x) => { e.preventDefault(); seek(x); };
    switch (e.code) {
      case "Space": e.preventDefault(); togglePlay(); return;
      case "KeyK": e.preventDefault(); togglePlay(); return;
      case "KeyJ": return go(t - 3);
      case "KeyL": return go(t + 3);
      case "ArrowLeft": return go(t - (e.shiftKey ? 1 : f));
      case "ArrowRight": return go(t + (e.shiftKey ? 1 : f));
      case "ArrowUp": { const i = [...state.caps].reverse().find((c) => c.start < t - 0.05); return go(i ? i.start + 0.001 : 0); }
      case "ArrowDown": { const i = state.caps.find((c) => c.start > t + 0.05); if (i) go(i.start + 0.001); return; }
      case "KeyS": e.preventDefault(); splitAtPlayhead(); return;
      case "KeyI": e.preventDefault(); setRangeEdge("in"); return;
      case "KeyO": e.preventDefault(); setRangeEdge("out"); return;
      case "Delete": case "Backspace": e.preventDefault(); deleteSelection(); return;
      case "BracketLeft": e.preventDefault(); trimTo("start"); return;
      case "BracketRight": e.preventDefault(); trimTo("end"); return;
    }
    if (e.key === "?") $("#helpModal").classList.remove("hidden");
  });
  $("#helpBtn").onclick = () => $("#helpModal").classList.remove("hidden");
  $("#approveBtn").onclick = toggleApprove;
  $$(".tab[data-tab]").forEach((t) => (t.onclick = () => switchTab(t.dataset.tab)));
  $("#backBtn").onclick = async () => {
    if (state.capsDirty || state.styleDirty) await saveAll();
    const c = state.proj && state.proj.nav && state.proj.nav.collection;
    location.hash = c ? `#/c/${c.id}` : "";
  };
  $("#prevBtn").onclick = () => goNeighbour("prev");
  $("#nextBtn").onclick = () => goNeighbour("next");
  $("#saveBtn").onclick = () => saveAll().then(() => toast("נשמר"));
  $("#exportBtn").onclick = startExport;
  $("#exportApproveBtn").onclick = exportApproveNext;
  $("#addLineBtn").onclick = addLine;
  $("#retransBtn").onclick = retranscribe;
  $("#fillersBtn").onclick = async () => {
    await saveAll();
    await api(`/api/projects/${state.pid}/fillers`, { method: "POST" });
    toast("מחפש אההה, אממ והיסוסים. זה לוקח כדקה.");
    pollOnce();
  };
  $("#fillersUndoBtn").onclick = async () => {
    if (!confirm("להחזיר את כל מה שניקוי ההיסוסים חתך?")) return;
    await api(`/api/projects/${state.pid}/fillers-undo`, { method: "POST" });
    pollOnce();
  };
  $("#revealBtn").onclick = () => api(`/api/projects/${state.pid}/reveal`, { method: "POST" });
  $$(".modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m || e.target.hasAttribute("data-close")) m.classList.add("hidden"); }));
  window.addEventListener("beforeunload", () => {
    if (SITE) { if (state.pid && state.capsDirty) saveCaps(); return; }
    if (state.pid && state.capsDirty) {
      fetch(`/api/projects/${state.pid}/captions`, { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captions: state.caps, rev: state.rev }) });
    }
  });
}

// ================= COLLECTIONS =================
const TASK_LABEL = { prepare: "מכין", transcribe: "מתמלל", enhance: "משפר קול", export: "מייצא", auto: "עיבוד מלא",
  tighten: "מהדק שתיקות", speed: "משנה מהירות", custom_audio: "קול שלי", fillers: "מנקה היסוסים",
  proxy: "מעדכן תצוגה", proxyfull: "מכין תצוגה" };

async function loadCollections() {
  const list = await api("/api/collections");
  const grid = $("#collList");
  $("#collEmpty").classList.toggle("hidden", list.length > 0);
  grid.innerHTML = list.map((c) => `<div class="coll" data-id="${c.id}">
      <div class="mosaic">${[0, 1, 2, 3].map((k) => c.thumbs[k] ? `<i style="background-image:url('/api/projects/${c.thumbs[k]}/media/thumb.jpg')"></i>` : "<i></i>").join("")}</div>
      <div class="meta"><div class="name">${esc(c.name)}</div>
      <div class="muted small">${c.count} סרטונים · ${Math.round(c.duration / 60)} דק׳ · יוצאו ${c.exported}/${c.count}${c.busy ? ` · <b>${c.busy} בעבודה</b>` : ""}</div></div></div>`).join("");
  $$(".coll", grid).forEach((el) => (el.onclick = () => (location.hash = `#/c/${el.dataset.id}`)));
  $$(".coll .meta", grid).forEach((el, i) => {
    const cl = list[i].client;
    if (cl) el.insertAdjacentHTML("afterbegin", `<div class="muted small">${esc(clientName(cl))}</div>`);
  });
  if (list.some((c) => c.busy) && !state.pid && !state.cid) { clearTimeout(state.collsPoll); state.collsPoll = setTimeout(loadCollections, 3000); }
}

function setupHomeCollections() {
  $("#newCollBtn").onclick = () => { $("#newCollForm").classList.toggle("hidden"); $("#newCollName").focus(); };
  $("#newCollCancel").onclick = () => $("#newCollForm").classList.add("hidden");
  const create = async () => {
    const name = $("#newCollName").value.trim();
    if (!name) { toast("צריך לתת שם למקבץ"); return; }
    const c = await api("/api/collections", { method: "POST", json: { name } });
    location.hash = `#/c/${c.id}`;
  };
  $("#newCollOk").onclick = create;
  $("#newCollName").addEventListener("keydown", (e) => { if (e.key === "Enter") create(); });
}

state.cid = null;
state.sel = new Set();
function stopCollPoll() { clearTimeout(state.collPoll); state.collPoll = null; state.cid = null; }

async function openCollection(cid) {
  stopPoll();
  vid().pause();
  state.pid = null;
  if (state.cid !== cid) state.sel = new Set();
  state.cid = cid;
  $("#home").classList.add("hidden");
  $("#editor").classList.add("hidden");
  $("#client").classList.add("hidden");
  $("#collection").classList.remove("hidden");
  state.presets = await api("/api/presets");
  if (!state.clients) await loadClients();
  switchCollTab("clips");
  await refreshCollection(true);
}

async function refreshCollection(first) {
  if (!state.cid) return;
  let c;
  try { c = await api(`/api/collections/${state.cid}`); } catch (e) { toast("המקבץ לא נמצא"); location.hash = ""; return; }
  if (c.id !== state.cid) return;
  state.coll = c;
  document.title = `${c.name} · עורך רילס`;
  $("#collName").textContent = c.name;
  const dur = c.items.reduce((a, p) => a + (p.duration || 0), 0);
  $("#collTag").textContent = `${c.items.length} סרטונים · ${Math.round(dur / 60)} דק׳`;
  if (first) {
    $("#collPreset").innerHTML = Object.keys(state.presets.presets).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    $("#collPreset").value = c.preset || state.presets.default;
    const opts = `<option value="">ללא לקוח</option>` + (state.clients || []).map((x) => `<option value="${x.id}">${esc(x.name || x.id)}</option>`).join("");
    $("#collClient").innerHTML = opts;
    $("#collClient").value = c.client || "";
    $("#planClient").innerHTML = opts;
    $("#planClient").value = c.client || "";
    $("#collSpeed").value = String(c.speed || 1);
    $("#collOut").textContent = c.out_dir ? `ייצוא לתיקייה: ${c.out_dir.split("/").slice(-2).join("/")}` : "";
    $("#collOpenOut").classList.toggle("hidden", !c.out_dir);
  }
  renderCollRows(c.items);
  const busy = c.items.some((p) => Object.values(p.tasks || {}).some((t) => t.state === "running" || t.state === "queued"));
  clearTimeout(state.collPoll);
  state.collPoll = setTimeout(() => refreshCollection(false), busy ? 2000 : 6000);
}

function statusOf(p) {
  const t = p.tasks || {};
  const run = Object.entries(t).find(([, v]) => v.state === "running");
  if (run) return { cls: "run", label: TASK_LABEL[run[0]] || "עובד", pct: run[1].progress || 0, msg: run[1].msg || "" };
  const q = Object.entries(t).find(([, v]) => v.state === "queued");
  if (q) return { cls: "", label: "בתור", msg: TASK_LABEL[q[0]] || "" };
  const err = Object.entries(t).find(([, v]) => v.state === "error");
  if (err) return { cls: "err", label: "שגיאה", msg: err[1].msg || "" };
  if (p.exported && p.export_stale) return { cls: "stale", label: "שונה אחרי הייצוא – לייצא שוב" };
  if (p.exported) return { cls: "ok", label: "מיוצא ✓" };
  if (p.captions) return { cls: "", label: "יש כתוביות" };
  return { cls: "", label: "ממתין" };
}

function renderCollRows(items) {
  const tb = $("#collRows");
  const ids = new Set(items.map((p) => p.id));
  state.sel.forEach((id) => { if (!ids.has(id)) state.sel.delete(id); });
  tb.innerHTML = items.map((p, i) => {
    const st = statusOf(p), ch = p.checks || {}, w = ch.words, r = ch.reference, ex = p.exports || {};
    const psnr = (e) => e && e.psnr != null ? `<span class="${e.psnr_ok ? "good" : "warn"}">${e.psnr}</span>` : "–";
    return `<tr data-id="${p.id}" class="${state.sel.has(p.id) ? "sel" : ""}">
      <td><input type="checkbox" class="rowSel" ${state.sel.has(p.id) ? "checked" : ""}></td>
      <td><div class="th-img" style="${p.thumb ? `background-image:url('/api/projects/${p.id}/media/thumb.jpg?${Math.round(p.created)}')` : ""}"></div></td>
      <td><div class="nm" title="${esc(p.name)}">${esc(p.name)}</div><div class="muted small">${p.preset ? esc(p.preset) : ""}${p.speed !== 1 ? ` · ${p.speed}x` : ""}</div></td>
      <td class="num">${p.duration ? p.duration.toFixed(1) + " שנ׳" : ""}</td>
      <td><span class="st-chip ${st.cls}">${esc(st.label)}${st.pct ? " " + Math.round(st.pct * 100) + "%" : ""}</span>
        ${st.pct != null && st.cls === "run" ? `<div class="mini-bar"><i style="width:${Math.round(st.pct * 100)}%"></i></div>` : ""}
        ${st.msg ? `<div class="st-msg" title="${esc(st.msg)}">${esc(st.msg)}</div>` : ""}</td>
      <td class="small">${p.enhanced ? (p.audio_selected === "enhanced" ? "<span class='good'>משופר</span>" : "מקורי") : "–"}</td>
      <td class="num small">${p.tightened ? `−${p.tightened.removed_secs} שנ׳` : "–"}</td>
      <td class="num small">${p.fillers && p.fillers.removed != null && !p.fillers.undone ? `−${p.fillers.removed} שנ׳` : "–"}</td>
      <td class="small">${w ? (w.missing && w.missing.length ? `<span class="warn" title="${esc(w.missing.join(", "))}">⚠ ${w.missing.length} חסרות</span>` : "<span class='good'>✓ שלמות</span>") : "–"}</td>
      <td class="small">${r ? (r.used ? `<span class="good">✓ ${Math.round(r.ratio * 100)}%</span>` : `<span class="warn" title="הטקסט המתוקן לא התאים לדיבור">אוטומטי</span>`) : "–"}</td>
      <td class="num small">${p.captions ? (p.long_lines ? `<span class="warn">${p.long_lines}</span>` : "0") : "–"}</td>
      <td class="num small">${ex.instagram ? `${psnr(ex.instagram)} / ${psnr(ex.source)}` : "–"}</td>
      <td class="small">${p.approved ? "<span class='good'>✓</span>" : (p.approve_pending ? "<span class='muted' title='יאושר כשהייצוא יסתיים'>⏳</span>" : "")}</td>
      <td><button class="btn xs ghost open">עריכה</button></td></tr>`;
  }).join("");
  $$("tr", tb).forEach((tr) => {
    const id = tr.dataset.id;
    $(".rowSel", tr).onchange = (e) => { e.target.checked ? state.sel.add(id) : state.sel.delete(id); tr.classList.toggle("sel", e.target.checked); updSelCount(); };
    $(".open", tr).onclick = () => (location.hash = `#/p/${id}`);
    $(".nm", tr).onclick = () => (location.hash = `#/p/${id}`);
  });
  $("#selAll").checked = items.length > 0 && state.sel.size === items.length;
  updSelCount();
}
function updSelCount() {
  $("#selCount").textContent = state.sel.size ? `${state.sel.size} מסומנים` : "כל הסרטונים";
}

async function bulk(action, extra = {}) {
  const ids = [...state.sel];
  const body = { action, ids, ...extra };
  try {
    const r = await api(`/api/collections/${state.cid}/bulk`, { method: "POST", json: body });
    const n = ids.length || state.coll.items.length;
    if (action === "replace") toast(r.replaced ? `הוחלפו ${r.replaced} מופעים ב-${r.done} סרטונים` : "לא נמצא הטקסט");
    else if (["preset", "audio"].includes(action)) toast(`עודכן ב-${r.done} סרטונים`);
    else if (action === "remove") toast(`${r.done} הוסרו מהמקבץ`);
    else toast(r.done ? `נכנסו לתור ${r.done} סרטונים` : `כבר בתור (${n})`);
  } catch (e) { toast(e.message); }
  refreshCollection(false);
}

function setupCollection() {
  $("#collBackBtn").onclick = () => (location.hash = "");
  $("#selAll").onchange = (e) => {
    state.sel = e.target.checked ? new Set(state.coll.items.map((p) => p.id)) : new Set();
    renderCollRows(state.coll.items);
  };
  $$("[data-bulk]").forEach((b) => (b.onclick = () => {
    const a = b.dataset.bulk;
    if (a === "replace") {
      const find = $("#findTxt").value;
      if (!find) { toast("מה לחפש?"); return; }
      return bulk("replace", { find, repl: $("#replTxt").value });
    }
    if (a === "remove" && !confirm("להסיר את הסרטונים המסומנים מהמקבץ? (הם נשארים ברשימת הסרטונים)")) return;
    if (a === "remove" && !state.sel.size) { toast("קודם מסמנים סרטונים"); return; }
    if (a === "transcribe" && !confirm("תמלול מחדש מחליף את הכתוביות הקיימות. להמשיך?")) return;
    bulk(a);
  }));
  $("#collRunBtn").onclick = () => { state.sel = new Set(); bulk("auto"); };
  $("#collPreset").onchange = (e) => {
    const n = state.sel.size || state.coll.items.length;
    if (confirm(`להחיל את התבנית "${e.target.value}" על ${n} סרטונים?`)) bulk("preset", { value: e.target.value });
  };
  $("#collSpeed").onchange = (e) => bulk("speed", { value: +e.target.value });
  $("#collAudio").onchange = (e) => bulk("audio", { value: e.target.value });
  $("#collOpenOut").onclick = () => api(`/api/collections/${state.cid}/reveal`, { method: "POST" });
  $("#collAddBtn").onclick = () => $("#collFileInput").click();
  $("#collFileInput").addEventListener("change", (e) => { uploadMany([...e.target.files]); e.target.value = ""; });
  $("#collection").addEventListener("dragover", (e) => e.preventDefault());
  $("#collection").addEventListener("drop", (e) => { e.preventDefault(); uploadMany([...e.dataTransfer.files]); });
}

async function uploadMany(files) {
  files = files.filter((f) => /^video\/|\.(mov|mp4|m4v|mkv)$/i.test(f.type || f.name));
  const box = $("#collUpload");
  box.classList.remove("hidden");
  let ok = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const status = await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/collections/${state.cid}/upload?name=${encodeURIComponent(f.name)}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) box.textContent = `מעתיק ${i + 1}/${files.length}: ${f.name} (${Math.round((e.loaded / e.total) * 100)}%)`;
      };
      xhr.onload = () => resolve(xhr.status);
      xhr.onerror = () => resolve(0);
      xhr.send(f);
    });
    if (status === 200) ok++;
    refreshCollection(false);
  }
  box.textContent = ok === files.length ? `נוספו ${ok} סרטונים.` : `נוספו ${ok} מתוך ${files.length}. חלק מהקבצים לא נקראו כסרטון.`;
  setTimeout(() => box.classList.add("hidden"), 5000);
}

// ================= CLIENTS =================
const NET_HE = { instagram: "אינסטגרם", facebook: "פייסבוק", tiktok: "טיקטוק", youtube_shorts: "יוטיוב", linkedin: "לינקדאין", x: "X", threads: "Threads" };
const NET_SHORT = { instagram: "IG", facebook: "FB", tiktok: "TT", youtube_shorts: "YT", linkedin: "in", x: "X", threads: "TH" };
const SYS_HE = { oneup: "OneUp", zernio: "Zernio", make: "Make" };
const PY_DAYS = [["א׳", 6], ["ב׳", 0], ["ג׳", 1], ["ד׳", 2], ["ה׳", 3], ["ו׳", 4], ["ש׳", 5]];   // python weekday numbers
const HE_WD = ["א", "ב", "ג", "ד", "ה", "ו", "ש"];

async function loadClients() {
  const list = await api("/api/clients");
  state.clients = list;
  const box = $("#clientList");
  if (!box) return list;
  box.innerHTML = list.map((c) => `<div class="client-card" data-id="${c.id}" style="--cl:${c.color || "#ccc"}">
      <div class="name">${esc(c.name || c.id)}</div>
      <div class="muted small">${c.collections.length} מקבצים · ${c.videos} סרטונים</div>
      <div class="badges">${Object.entries(c.connected).filter(([, v]) => v).map(([k]) => `<span class="badge on">${SYS_HE[k]}</span>`).join("") || '<span class="badge">אין חיבור תזמון</span>'}</div></div>`).join("");
  $$(".client-card", box).forEach((el) => (el.onclick = () => (location.hash = `#/k/${el.dataset.id}`)));
  return list;
}
function clientName(id) { const c = (state.clients || []).find((x) => x.id === id); return c ? c.name || c.id : ""; }
function toggles(el, all, on, label = (x) => x) {
  el.innerHTML = all.map((x) => `<span class="tgl${on.includes(x) ? " on" : ""}" data-v="${x}">${esc(label(x))}</span>`).join("");
  $$(".tgl", el).forEach((t) => (t.onclick = () => t.classList.toggle("on")));
}
const toggled = (el) => $$(".tgl.on", el).map((t) => t.dataset.v);

async function openClient(id) {
  stopPoll(); stopCollPoll(); vid().pause();
  state.pid = null; state.clientId = id;
  ["#home", "#editor", "#collection"].forEach((s) => $(s).classList.add("hidden"));
  $("#client").classList.remove("hidden");
  state.presets = await api("/api/presets");
  await loadClients();
  const c = state.clients.find((x) => x.id === id);
  if (!c) { toast("הלקוח לא נמצא"); location.hash = ""; return; }
  document.title = `${c.name || c.id} · עורך רילס`;
  $("#clName").textContent = c.name || c.id;
  $("#client").style.setProperty("--cl", c.color || "#ccc");
  $("#clTag").textContent = `${c.collections.length} מקבצים · ${c.videos} סרטונים`;
  $("#cf_name").value = c.name || "";
  $("#cf_color").value = (c.color || "#cccccc").toLowerCase();
  $("#cf_preset").innerHTML = `<option value="">—</option>` + Object.keys(state.presets.presets).map((n) => `<option>${esc(n)}</option>`).join("");
  $("#cf_preset").value = c.preset || "";
  $("#cf_speed").value = String(c.speed || 1);
  $("#cf_time").value = c.post_time || "18:00";
  $("#cf_fillers").checked = !!c.fillers;
  $("#cf_cat").value = c.oneup_category || "";
  toggles($("#cf_nets"), Object.keys(NET_HE), c.networks_effective, (x) => NET_HE[x]);
  toggles($("#cf_days"), PY_DAYS.map((d) => String(d[1])), (c.post_days || [0, 1, 2, 3, 4, 5, 6]).map(String), (v) => PY_DAYS.find((d) => String(d[1]) === v)[0]);
  $("#cf_sched").innerHTML = Object.entries(c.schedulers).map(([n, s]) => `<span class="badge${s ? " on" : ""}">${NET_HE[n] || n}: ${SYS_HE[s] || "אין"}</span>`).join(" ");
  $("#cfTestOut").textContent = "";
  const colls = (await api("/api/collections")).filter((x) => x.client === id);
  $("#clColls").innerHTML = colls.map((x) => `<div class="coll" data-id="${x.id}"><div class="meta"><div class="name">${esc(x.name)}</div>
      <div class="muted small">${x.count} סרטונים · יוצאו ${x.exported}/${x.count}</div></div></div>`).join("") || '<div class="muted small">אין עדיין מקבצים ללקוח הזה</div>';
  $$("#clColls .coll").forEach((el) => (el.onclick = () => (location.hash = `#/c/${el.dataset.id}`)));
  // combined gantt
  const rows = [];
  for (const x of colls) {
    const p = await api(`/api/collections/${x.id}/plan`);
    for (const it of (p.plan && p.plan.items) || []) rows.push({ ...it, group: x.name, exported: p.exported[it.pid] });
  }
  let remote = [];
  if (Object.values(c.connected).some(Boolean)) {
    try { remote = await api(`/api/clients/${id}/remote`); } catch (_) {}
  }
  renderGantt($("#clGantt"), rows, Array.isArray(remote) ? remote : []);
}

function setupClients() {
  $("#newClientBtn").onclick = () => { $("#newClientForm").classList.toggle("hidden"); $("#newClientName").focus(); };
  $("#newClientCancel").onclick = () => $("#newClientForm").classList.add("hidden");
  const mk = async () => {
    const name = $("#newClientName").value.trim();
    if (!name) { toast("צריך שם ללקוח"); return; }
    try { const c = await api("/api/clients", { method: "POST", json: { name } }); location.hash = `#/k/${c.id}`; }
    catch (e) { toast(e.message); }
  };
  $("#newClientOk").onclick = mk;
  $("#newClientName").addEventListener("keydown", (e) => { if (e.key === "Enter") mk(); });
  $("#clBackBtn").onclick = () => (location.hash = "");
  $("#cfSave").onclick = async () => {
    const body = {
      name: $("#cf_name").value.trim(), color: $("#cf_color").value.toUpperCase(), preset: $("#cf_preset").value,
      speed: +$("#cf_speed").value, post_time: $("#cf_time").value, fillers: $("#cf_fillers").checked,
      oneup_category: $("#cf_cat").value.trim(), networks: toggled($("#cf_nets")), post_days: toggled($("#cf_days")).map(Number),
    };
    await api(`/api/clients/${state.clientId}`, { method: "PUT", json: body });
    toast("הגדרות הלקוח נשמרו");
    openClient(state.clientId);
  };
  $("#cfTest").onclick = async () => {
    $("#cfTestOut").textContent = "בודק חיבור (קריאה בלבד)…";
    try {
      const r = await api(`/api/clients/${state.clientId}/test`, { method: "POST" });
      const parts = Object.entries(r).map(([k, v]) => `${SYS_HE[k] || k}: ${v.ok ? "✓ מחובר" : "✗ " + (v.error || "נכשל")}${v.accounts ? " · " + v.accounts.join(" · ") : ""}${v.note ? " · " + v.note : ""}`);
      $("#cfTestOut").textContent = parts.join("\n") || "אין ללקוח מערכת תזמון מחוברת (אפשר להוסיף מפתח OneUp או Zernio בקובץ המפתחות)";
    } catch (e) { $("#cfTestOut").textContent = "הבדיקה נכשלה: " + e.message; }
  };
  $("#clNewColl").onclick = async () => {
    const name = prompt("שם המקבץ החדש:");
    if (!name) return;
    const c = await api("/api/collections", { method: "POST", json: { name, client: state.clientId } });
    location.hash = `#/c/${c.id}`;
  };
}

// ================= PUBLISHING PLAN (GANTT) =================
function switchCollTab(name) {
  $$("[data-ctab]").forEach((t) => t.classList.toggle("active", t.dataset.ctab === name));
  $("#ctab-clips").classList.toggle("hidden", name !== "clips");
  $("#ctab-plan").classList.toggle("hidden", name !== "plan");
  if (name === "plan") loadPlan();
}
function isoDay(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }

function renderGantt(el, rows, remote) {
  const dates = rows.map((r) => (r.when || "").slice(0, 10)).concat((remote || []).map((r) => (r.when || "").slice(0, 10))).filter(Boolean).sort();
  if (!dates.length) { el.innerHTML = '<div class="muted small" style="padding:14px">אין עדיין לוח פרסום. בוחרים תאריך ושעה ולוחצים "יצירת לוח פרסום".</div>'; return; }
  const today = isoDay(new Date());
  const start = new Date((dates[0] < today ? dates[0] : today) + "T12:00");
  const end = new Date(dates[dates.length - 1] + "T12:00");
  const days = [];
  for (let d = new Date(start); d <= end && days.length < 160; d.setDate(d.getDate() + 1)) days.push(isoDay(d));
  const wd = (s) => new Date(s + "T12:00").getDay();
  let h = `<table class="gantt"><thead><tr><th></th>${days.map((d) => `<th class="${wd(d) === 6 ? "sat" : ""}${d === today ? " today" : ""}">${HE_WD[wd(d)]}<br>${+d.slice(8)}/${+d.slice(5, 7)}</th>`).join("")}</tr></thead><tbody>`;
  if (remote && remote.length) {
    const by = {};
    remote.forEach((r) => { const d = (r.when || "").slice(0, 10); (by[d] = by[d] || []).push(r); });
    h += `<tr class="remote"><td class="nm">כבר מתוזמן במערכת</td>${days.map((d) => `<td class="${wd(d) === 6 ? "sat" : ""}">${by[d] ? `<span class="mk ext" title="${esc(by[d].map((r) => `${r.when.slice(11)} ${NET_SHORT[r.network] || r.network || ""} ${r.title}`).join("\n"))}">${by[d].length}</span>` : ""}</td>`).join("")}</tr>`;
  }
  for (const r of rows.slice().sort((a, b) => (a.when || "").localeCompare(b.when || ""))) {
    const d0 = (r.when || "").slice(0, 10);
    const cls = r.status === "sent" || r.status === "scheduled" ? "sent" : (!r.exported || !(r.text || "").trim() ? "warn" : "");
    const tip = `${r.name}\n${r.when}\n${(r.networks || []).map((n) => NET_HE[n] || n).join(", ")}${!r.exported ? "\n⚠ עוד לא יוצא" : ""}${!(r.text || "").trim() ? "\n⚠ חסר טקסט" : ""}`;
    h += `<tr><td class="nm" title="${esc(r.name)}">${r.group ? `<span class="muted small">${esc(r.group)} · </span>` : ""}${esc(r.name)}</td>${days.map((d) => `<td class="${wd(d) === 6 ? "sat" : ""}">${d === d0 ? `<span class="mk ${cls}" title="${esc(tip)}">${(r.when || "").slice(11, 16)}<br>${(r.networks || []).map((n) => NET_SHORT[n] || n).join(" ")}</span>` : ""}</td>`).join("")}</tr>`;
  }
  el.innerHTML = h + "</tbody></table>";
}

async function loadPlan(refreshRemote = false) {
  const p = await api(`/api/collections/${state.cid}/plan`);
  state.planData = p;
  const cl = p.client;
  if (!$("#planStart").value) { const t = new Date(); t.setDate(t.getDate() + 1); $("#planStart").value = isoDay(t); }
  if (cl && cl.post_time && !state.planTimeTouched) $("#planTime").value = cl.post_time;
  const daysOn = (p.plan && p.plan.days) || (cl && cl.post_days) || [0, 1, 2, 3, 4, 5, 6];
  if (!state.planDaysBuilt) { toggles($("#planDays"), PY_DAYS.map((d) => String(d[1])), daysOn.map(String), (v) => PY_DAYS.find((d) => String(d[1]) === v)[0]); state.planDaysBuilt = true; }
  $("#planNote").textContent = !cl ? "קודם בוחרים לקוח למקבץ (הלקוח קובע רשתות, שעה ומערכת תזמון)." :
    "תזמון: " + Object.entries(cl.schedulers).map(([n, s]) => `${NET_HE[n]} → ${SYS_HE[s] || "אין מערכת"}`).join(" · ");
  let remote = [];
  if (cl && Object.values(cl.connected).some(Boolean)) {
    try { remote = await api(`/api/clients/${cl.id}/remote${refreshRemote ? "?refresh=1" : ""}`); } catch (_) {}
  }
  const items = ((p.plan && p.plan.items) || []).map((it) => ({ ...it, exported: p.exported[it.pid] }));
  state.planRemote = Array.isArray(remote) ? remote : [];
  renderGantt($("#ganttBox"), items, state.planRemote);
  renderPlanTable(items, cl);
  if (p.report) showReport(p.report);
}

function renderPlanTable(items, cl) {
  const nets = (cl && cl.networks_effective) || [];
  const box = $("#planTable");
  box.innerHTML = items.map((it) => {
    const locked = it.status === "sent" || it.status === "scheduled";
    return `<div class="plan-row" data-pid="${it.pid}">
      <div class="nm">${esc(it.name)}${it.exported ? "" : '<div class="warn small">עוד לא יוצא</div>'}</div>
      <input type="datetime-local" value="${(it.when || "").replace(" ", "T")}" ${locked ? "disabled" : ""}>
      <div class="nets">${nets.map((n) => `<span class="tgl${(it.networks || []).includes(n) ? " on" : ""}" data-v="${n}">${NET_HE[n] || n}</span>`).join("")}</div>
      <textarea class="${(it.text || "").trim() ? "" : "empty"}" placeholder="טקסט לפוסט (2-3 שורות, בלי אימוג'ים)" ${locked ? "disabled" : ""}>${esc(it.text || "")}</textarea>
      <div class="small">${locked ? '<span class="good">✓ נשלח</span>' : "מתוכנן"}</div></div>`;
  }).join("");
  $$(".plan-row", box).forEach((row) => {
    const pid = row.dataset.pid;
    const save = debounce(() => {
      const when = $("input", row).value.replace("T", " ");
      api(`/api/collections/${state.cid}/plan`, { method: "PUT", json: { changes: [{ pid, when, text: $("textarea", row).value, networks: toggled($(".nets", row)) }] } })
        .then((plan) => { const items = plan.items.map((x) => ({ ...x, exported: state.planData.exported[x.pid] })); renderGantt($("#ganttBox"), items, state.planRemote || []); });
    }, 700);
    $("input", row).addEventListener("change", save);
    $("textarea", row).addEventListener("input", (e) => { e.target.classList.toggle("empty", !e.target.value.trim()); save(); });
    $$(".tgl", row).forEach((t) => (t.onclick = () => { t.classList.toggle("on"); save(); }));
  });
}

function showReport(rep) {
  const el = $("#planReport");
  el.classList.remove("hidden");
  const lines = [rep.dry ? "בדיקה בלבד. שום דבר לא נשלח:" : "נשלח:"];
  for (const it of rep.items || []) lines.push(`• ${it.when}  ${it.name}\n    ${Object.entries(it.sent).map(([k, v]) => `${SYS_HE[k] || k}: ${v}`).join("\n    ")}`);
  if ((rep.make_rows || []).length) lines.push(`\n${rep.make_rows.length} שורות מוכנות לתור Make. כדי להוסיף אותן כותבים לי בצ'אט "תוסיף את התור של ${rep.client} ל-Make".`);
  if (rep.oneup_log) lines.push("\nOneUp:\n" + rep.oneup_log);
  el.textContent = lines.join("\n");
}

function setupPlan() {
  $$("[data-ctab]").forEach((t) => (t.onclick = () => switchCollTab(t.dataset.ctab)));
  $("#planTime").addEventListener("change", () => (state.planTimeTouched = true));
  const setClient = async (v) => {
    await api(`/api/collections/${state.cid}`, { method: "PUT", json: { client: v } });
    $("#collClient").value = v; $("#planClient").value = v;
    toast(v ? `המקבץ שויך ל${clientName(v)}` : "השיוך ללקוח הוסר");
    if (!$("#ctab-plan").classList.contains("hidden")) loadPlan();
  };
  $("#collClient").onchange = (e) => setClient(e.target.value);
  $("#planClient").onchange = (e) => setClient(e.target.value);
  $("#planMake").onclick = async () => {
    const days = toggled($("#planDays")).map(Number);
    if (!days.length) { toast("צריך לבחור לפחות יום אחד"); return; }
    try {
      await api(`/api/collections/${state.cid}/plan`, { method: "POST", json: { start: $("#planStart").value, time: $("#planTime").value, days } });
      toast("לוח הפרסום נוצר. פריטים שכבר נשלחו לא זזו.");
      loadPlan();
    } catch (e) { toast(e.message); }
  };
  $("#planTexts").onclick = () => $("#planTextsInput").click();
  $("#planTextsInput").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    const r = await fetch(`/api/collections/${state.cid}/texts`, { method: "POST", body: f });
    const j = await r.json();
    toast(`נטענו טקסטים ל-${j.matched} מתוך ${j.total} פריטים`);
    loadPlan();
  });
  $("#planRefresh").onclick = () => loadPlan(true);
  $("#planDry").onclick = async () => {
    try { showReport(await api(`/api/collections/${state.cid}/publish`, { method: "POST", json: { dry: true } })); }
    catch (e) { toast(e.message, 4500); }
  };
  $("#planSend").onclick = async () => {
    const p = state.planData;
    const items = ((p.plan && p.plan.items) || []).filter((x) => x.status === "planned");
    if (!items.length) { toast("אין פריטים מתוכננים"); return; }
    const first = items.map((x) => x.when).sort()[0], last = items.map((x) => x.when).sort().slice(-1)[0];
    const msg = `לשלוח לתזמון ${items.length} פוסטים של ${p.client ? p.client.name || p.client.id : ""}?\nמ-${first} עד ${last}\n\nהסרטונים יועלו לאחסון עם קישור ישיר ויתוזמנו לרשתות המסומנות. זה אמיתי ויפורסם בזמן שנקבע.`;
    if (!confirm(msg)) return;
    try {
      await api(`/api/collections/${state.cid}/publish`, { method: "POST", json: { dry: false, confirm: "שליחה" } });
      toast("השליחה התחילה. אפשר לעקוב בטבלה.");
    } catch (e) { toast(e.message, 4500); }
  };
}

setupUpload();
setupClients();
setupPlan();
setupHomeCollections();
setupCollection();
setupPlayer();
setupStyleTab();
setupAudioTab();
setupSpeakers();
setupTimeline();
setupGlobal();
// ================= SCHEDULING =================
const SC = { data: null, client: "", view: "up", q: "", poll: null, cands: [], sel: null, openText: {} };
const DAY_HE = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
// the main server may still be running an older version (busy queue, not restarted): fall back to the side server
async function sapi(path, opts) {
  if (SC.base === undefined) {
    try { const r = await fetch("/api/schedule/jobs"); SC.base = r.ok && (r.headers.get("content-type") || "").includes("json") ? "" : "http://127.0.0.1:7868"; }
    catch (_) { SC.base = "http://127.0.0.1:7868"; }
  }
  return api(SC.base + path, opts);
}
function stopSchedPoll() { clearInterval(SC.poll); SC.poll = null; }

async function openSched(client, newPid) {
  stopPoll(); stopCollPoll(); vid().pause(); state.pid = null;
  ["#home", "#editor", "#collection", "#client"].forEach((s) => $(s).classList.add("hidden"));
  $("#sched").classList.remove("hidden");
  document.title = "תזמונים · עורך רילס";
  SC.client = client || "";
  await loadSched(false);
  SC.poll = setInterval(pollSchedJobs, 4000);
  pollSchedJobs();
  if (newPid) openNewPost(newPid);
}

async function loadSched(refresh) {
  $("#scTag").textContent = refresh ? "מרענן מכל המערכות…" : "טוען…";
  try {
    SC.data = await sapi("/api/schedule" + (refresh ? "?refresh=1" : ""));
  } catch (e) { $("#scList").innerHTML = `<div class="sc-err">${esc(e.message)}</div>`; return; }
  renderSched();
}

function scClient(id) { return (SC.data.clients || []).find((c) => c.id === id) || { name: id, color: "#999" }; }

function renderSched() {
  const d = SC.data;
  $("#scClients").innerHTML = `<button class="sc-chip${SC.client ? "" : " on"}" data-c="">כל הלקוחות</button>` +
    d.clients.map((c) => `<button class="sc-chip${SC.client === c.id ? " on" : ""}" data-c="${c.id}"><i style="background:${c.color}"></i>${esc(c.name)}</button>`).join("");
  $$("#scClients .sc-chip").forEach((b) => (b.onclick = () => { SC.client = b.dataset.c; location.hash = SC.client ? `#/s/${SC.client}` : "#/s"; }));
  $$("#scViews .sc-chip").forEach((b) => { b.classList.toggle("on", b.dataset.v === SC.view); b.onclick = () => { SC.view = b.dataset.v; renderSched(); }; });
  $("#scErrors").innerHTML = (d.errors || []).map((e) => `<div class="sc-err">לא הצלחתי לקרוא: ${esc(e)}</div>`).join("");
  const today = d.now.slice(0, 10);
  const q = SC.q.trim();
  let items = d.items.filter((it) => !SC.client || it.client === SC.client);
  if (q) items = items.filter((it) => (it.text + " " + it.clip + " " + it.title).includes(q));
  const bad = (it) => ["failed", "waiting", "publishing"].includes(it.status);
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  if (SC.view === "up") items = items.filter((it) => it.status === "scheduled" || (bad(it) && it.when >= weekAgo));
  else if (SC.view === "pub") items = items.filter((it) => it.status === "published").reverse();
  else if (SC.view === "bad") items = items.filter(bad);
  const counts = { up: d.items.filter((it) => (!SC.client || it.client === SC.client) && it.status === "scheduled").length,
                   bad: d.items.filter((it) => (!SC.client || it.client === SC.client) && bad(it) && it.when >= weekAgo).length };
  $("#scTag").textContent = `${counts.up} מתוזמנים` + (counts.bad ? ` · ${counts.bad} דורשים טיפול` : "");
  if (!items.length) { $("#scList").innerHTML = `<div class="muted empty">אין כאן פוסטים.</div>`; return; }
  let html = "", day = "";
  for (const it of items) {
    const dd = (it.when || "").slice(0, 10);
    if (dd !== day) {
      day = dd;
      const dt = new Date(dd + "T12:00");
      const rel = dd === today ? "היום" : "";
      const yr = dd.slice(0, 4) !== today.slice(0, 4) ? "." + dd.slice(0, 4) : "";
      html += `<div class="sc-day">יום ${DAY_HE[dt.getDay()] || ""} ${dd.slice(8, 10)}.${dd.slice(5, 7)}${yr}<span class="muted">${rel}</span></div>`;
    }
    html += schedRow(it);
  }
  $("#scList").innerHTML = html;
  bindSchedRows();
}

function schedRow(it) {
  const c = scClient(it.client), L = SC.data.status_labels;
  const nets = it.networks.map((n) => it.urls[n] ? `<a class="sc-net" target="_blank" href="${esc(it.urls[n])}">${NET_HE[n] || n} ↗</a>` : `<span class="sc-net">${NET_HE[n] || n}</span>`).join("");
  const a = it.can, uid = esc(it.uid);
  const acts = [
    a.now ? `<button class="btn sm" data-a="now">⚡ עכשיו</button>` : "",
    a.move ? `<button class="btn sm" data-a="move">🕒 זמן</button>` : "",
    a.edit ? `<button class="btn sm" data-a="text">✎ טקסט</button>` : "",
    a.cancel ? `<button class="btn sm ghost" data-a="cancel">✕ ביטול</button>` : "",
    it.pid ? `<a class="btn sm ghost" href="#/p/${it.pid}">פתיחה בעורך</a>` : "",
  ].join("");
  const note = it.system === "make" && it.status === "scheduled" ? `<span class="sc-sys" title="Make מפרסם בזמן המדויק כשהעורך פתוח, ואם הוא סגור - בתור היומי של ${scClient(it.client).queue_time || "18:00"}">⏱ Make</span>` : `<span class="sc-sys">${SYS_HE[it.system] || it.system}</span>`;
  return `<div class="sc-item st-${it.status}" style="--cl:${c.color}" data-uid="${uid}">
    <div class="sc-time">${(it.when || "").slice(11, 16)}</div>
    <div class="sc-who"><b>${esc(c.name)}</b>${esc(it.clip || it.title || "")}</div>
    <div class="sc-main"><div class="sc-text${SC.openText[it.uid] ? " open" : ""}">${esc(it.text || "(בלי טקסט)")}</div>
      <div class="sc-meta"><span class="sc-st ${it.status}">${L[it.status] || it.status}</span>${nets}${note}${it.error ? `<span class="sc-err">${esc(it.error)}</span>` : ""}</div></div>
    <div class="sc-acts">${acts}</div>
  </div>`;
}

function bindSchedRows() {
  $$("#scList .sc-item").forEach((row) => {
    const uid = row.dataset.uid;
    const it = SC.data.items.find((x) => x.uid === uid);
    row.querySelector(".sc-text").onclick = () => { SC.openText[uid] = !SC.openText[uid]; row.querySelector(".sc-text").classList.toggle("open"); };
    row.querySelectorAll("[data-a]").forEach((b) => (b.onclick = () => schedAction(row, it, b.dataset.a)));
  });
}

function toLocalInput(when) { return (when || "").replace(" ", "T").slice(0, 16); }
function fromLocalInput(v) { return (v || "").replace("T", " ").slice(0, 16); }

async function schedAction(row, it, a) {
  const nets = it.networks.map((n) => NET_HE[n] || n).join(", ");
  const old = row.querySelector(".sc-edit");
  if (old) old.remove();
  if (a === "text" || a === "move") {
    const box = document.createElement("div");
    box.className = "sc-edit";
    box.innerHTML = a === "text"
      ? `<textarea rows="5">${esc(it.text)}</textarea><button class="btn sm primary">שמירת הטקסט</button><button class="btn sm ghost" data-x>ביטול</button>`
      : `<input type="datetime-local" value="${toLocalInput(it.when)}"><button class="btn sm primary">שמירת הזמן</button><button class="btn sm ghost" data-x>ביטול</button>` +
        (it.system === "oneup" ? `<span class="muted small">ב-OneUp הזזה = יצירה מחדש בזמן החדש ומחיקת הישן</span>` : "");
    row.appendChild(box);
    box.querySelector("[data-x]").onclick = () => box.remove();
    box.querySelector(".primary").onclick = async () => {
      const body = { uid: it.uid, action: a };
      if (a === "text") body.text = box.querySelector("textarea").value;
      else body.when = fromLocalInput(box.querySelector("input").value);
      await runSchedAction(body, a === "text" ? "הטקסט עודכן" : "הזמן עודכן");
    };
    return;
  }
  const q = a === "now" ? `לפרסם עכשיו את "${it.clip || it.text.slice(0, 40)}" ב${nets}?` : `לבטל את הפוסט "${it.clip || it.text.slice(0, 40)}" (${nets}, ${it.when})?`;
  if (!confirm(q)) return;
  await runSchedAction({ uid: it.uid, action: a, confirm: "כן" }, a === "now" ? "נשלח לפרסום מיידי" : "הפוסט בוטל");
}

async function runSchedAction(body, okMsg) {
  toast("שולח…", 8000);
  try {
    await sapi("/api/schedule/action", { method: "POST", json: body });
    toast(okMsg);
    await loadSched(false);
    setTimeout(() => loadSched(true), 20000);
  } catch (e) { toast("לא הצליח: " + e.message, 8000); }
}

async function pollSchedJobs() {
  let js = [];
  try { js = await sapi("/api/schedule/jobs"); } catch (_) { return; }
  const was = SC.jobsRunning || 0;
  const running = js.filter((j) => j.state === "running").length;
  $("#scJobs").innerHTML = js.slice(0, 6).map((j) => `<div class="sc-job ${j.state}"><b>${esc(j.label)}</b> · ${esc(j.msg)}</div>`).join("");
  if (was && !running) loadSched(true);
  SC.jobsRunning = running;
}

// ---- new post dialog ----
function nextSlot(c) {
  const t = new Date(); t.setDate(t.getDate() + 1);
  const p = (n) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${c.post_time || "18:00"}`;
}

async function openNewPost(pid) {
  const d = SC.data;
  $("#nwClient").innerHTML = d.clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  $("#nwClient").value = SC.client || (d.clients[0] || {}).id;
  $("#scModal").classList.remove("hidden");
  $("#nwMsg").textContent = "";
  await newPostClient(pid);
}

async function newPostClient(pid) {
  const c = scClient($("#nwClient").value);
  $("#nwClips").innerHTML = `<div class="muted small" style="padding:8px">טוען סרטונים מיוצאים…</div>`;
  SC.cands = await sapi(`/api/schedule/candidates/${c.id}`);
  SC.sel = pid ? SC.cands.find((x) => x.pid === pid) || null : null;
  $("#nwNets").innerHTML = c.networks.map((n) => {
    const s = c.schedulers[n];
    return `<label class="chk"><input type="checkbox" value="${n}" ${s ? "checked" : "disabled"}> ${NET_HE[n] || n} <span class="sc-sys">(${s ? SYS_HE[s] : "אין חיבור"})</span></label>`;
  }).join(" ");
  $("#nwAt").value = nextSlot(c);
  renderClips();
  fillClip();
  newPostNote();
}

function renderClips() {
  const q = $("#nwFilter").value.trim();
  const list = SC.cands.filter((x) => !q || (x.name + x.collection).includes(q));
  $("#nwClips").innerHTML = list.map((x) => `<div class="sc-clip${SC.sel && SC.sel.pid === x.pid ? " on" : ""}" data-pid="${x.pid}">
      <span>${esc(x.name)}</span><span class="muted">${[x.sent.length ? "✓ נשלח " + esc(x.sent[x.sent.length - 1].when) : "", x.approved ? "" : "לא אושר"].filter(Boolean).join(" · ")}</span></div>`).join("") ||
    `<div class="muted small" style="padding:8px">אין סרטונים מיוצאים ללקוח הזה</div>`;
  $$("#nwClips .sc-clip").forEach((el) => (el.onclick = () => { SC.sel = SC.cands.find((x) => x.pid === el.dataset.pid); renderClips(); fillClip(); }));
  const on = $("#nwClips .sc-clip.on");
  if (on) on.scrollIntoView({ block: "nearest" });
}

function fillClip() {
  const x = SC.sel;
  $("#nwTitle").value = x ? x.title : "";
  $("#nwText").value = x ? x.text : "";
}

function newPostNote() {
  const c = scClient($("#nwClient").value);
  const now = document.querySelector('input[name="nwWhen"]:checked').value === "now";
  const nets = $$("#nwNets input:checked").map((i) => i.value);
  const make = nets.filter((n) => c.schedulers[n] === "make");
  $("#nwGo").textContent = now ? "לפרסם עכשיו" : "לתזמן";
  $("#nwAt").disabled = now;
  $("#nwNote").textContent = make.length && !now
    ? `${make.map((n) => NET_HE[n]).join(", ")} עוברים דרך Make: הם יוצאים בדקה שנבחרה כשהעורך פתוח במחשב. אם הוא סגור באותו זמן, הם יוצאים בתור היומי הבא (${c.queue_time || "18:00"}).`
    : "";
}

async function submitNewPost() {
  const c = scClient($("#nwClient").value);
  const x = SC.sel;
  if (!x) return toast("בחרי סרטון");
  const nets = $$("#nwNets input:checked").map((i) => i.value);
  if (!nets.length) return toast("בחרי לפחות רשת אחת");
  const text = $("#nwText").value.trim();
  if (!text) return toast("חסר טקסט לפוסט");
  const now = document.querySelector('input[name="nwWhen"]:checked').value === "now";
  const when = now ? "now" : fromLocalInput($("#nwAt").value);
  const sent = x.sent.length ? `\n\nשימי לב: הסרטון הזה כבר נשלח (${x.sent.map((s) => s.when).join(", ")}).` : "";
  const unapproved = x.approved ? "" : "\n\nהסרטון עוד לא סומן כמאושר בעורך.";
  if (!confirm(`${now ? "לפרסם עכשיו" : "לתזמן ל-" + when}:\n${x.name}\nב${nets.map((n) => NET_HE[n]).join(", ")} (${c.name})?${sent}${unapproved}`)) return;
  $("#nwGo").disabled = true;
  try {
    await sapi("/api/schedule/create", { method: "POST", json: { client: c.id, pid: x.pid, networks: nets, when, text, title: $("#nwTitle").value, confirm: "כן" } });
    $("#scModal").classList.add("hidden");
    toast("התחלתי. ההתקדמות מופיעה למעלה", 4000);
    pollSchedJobs();
  } catch (e) { $("#nwMsg").textContent = e.message; }
  $("#nwGo").disabled = false;
}

$("#scBack").onclick = () => (location.hash = "");
$("#scRefresh").onclick = () => loadSched(true);
$("#scNew").onclick = () => openNewPost();
$("#scClose").onclick = () => $("#scModal").classList.add("hidden");
$("#scModal").onclick = (e) => { if (e.target.id === "scModal") $("#scModal").classList.add("hidden"); };
$("#scSearch").oninput = (e) => { SC.q = e.target.value; renderSched(); };
$("#nwClient").onchange = () => newPostClient();
$("#nwFilter").oninput = renderClips;
$("#nwGo").onclick = submitNewPost;
document.querySelectorAll('input[name="nwWhen"]').forEach((r) => (r.onchange = newPostNote));
$("#nwNets").onchange = newPostNote;
$("#schedBtn").onclick = async () => {
  const pid = state.pid;
  const colls = await api("/api/collections");
  const c = colls.find((x) => x.ids.includes(pid) && x.client);
  if (!c) return toast("הסרטון לא שייך למקבץ של לקוח. משייכים מקבץ ללקוח במסך הלקוח");
  location.hash = `#/s/${c.client}/new/${pid}`;
};
$("#clSched").onclick = () => (location.hash = `#/s/${state.clientId}`);

// remote gate (7869): who is logged in. On the local panel /api/me does not exist -> nothing changes.
const ME = { role: "admin", remote: false };
if (!SITE) fetch("/api/me").then(r => r.ok ? r.json() : null).then(me => {
  if (!me) return;
  Object.assign(ME, me);
  document.body.classList.add("remote", "role-" + me.role);
  const bar = document.createElement("div");
  bar.className = "remote-bar";
  bar.innerHTML = `<span>${esc(me.name || me.email)}</span><form method="post" action="/logout"><button class="btn xs ghost">יציאה</button></form>`;
  document.body.appendChild(bar);
  if (me.role !== "admin" && /^#\/s/.test(location.hash)) location.hash = "";
}).catch(() => {});
route();
