"use strict";
/* The studio editor on the site (editor.html?pid=...). The screen itself is editor/static/app.js, the same file the Mac runs.
   This adapter gives it what the Mac's server gives it locally: the clip's edit data (private bucket, written by worker.sync_edits),
   the cut light video, the caption images (editor-caps.js) - and collects the changes into ONE `clip_edit` action for the Mac.
   Changes are kept as a draft in this browser until they are sent. Nothing is edited on the site itself. */
(async () => {
  const SB_URL = "https://ewayhwzvalgrxkihxxhb.supabase.co", SB_KEY = "sb_publishable_wfwh_7EB-621cIwJe1nodg_e0b_pW73", MOCK = SB_URL.startsWith("__");
  const q = (s) => document.querySelector(s), pid = new URLSearchParams(location.search).get("pid") || "";
  const BACK = "./?view=clips", copy = (x) => JSON.parse(JSON.stringify(x)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const cover = document.createElement("div");
  cover.className = "site-cover"; cover.innerHTML = '<div class="spinner"></div><p>טוען את הסרטון…</p>';
  document.body.append(cover);
  const stop = (msg) => { cover.innerHTML = "<p></p>"; cover.firstChild.textContent = msg;
    const a = document.createElement("a"); a.className = "btn"; a.href = BACK; a.textContent = "חזרה לסרטונים"; cover.append(a); cover.classList.remove("hidden"); };

  // ---- who, which clip, its edit data ----
  let sb = null, clip = null, edit = null, videoUrl = "", waveUrl = "";
  const COLS = "pid,name,client,edit_sig,fix_state,hint,sent";
  const getClip = async () => (await sb.from("clips").select(COLS).eq("pid", pid).maybeSingle()).data;
  try {
    if (!/^[\w-]{6,60}$/.test(pid)) return stop("חסר מספר סרטון בקישור");
    if (MOCK) {
      const dir = `mock_editor/${pid}/`;
      edit = await (await fetch(dir + "edit.json")).json();
      clip = { pid, name: edit.name, client: "mock", edit_sig: edit.sig };
      videoUrl = dir + "proxy.mp4"; waveUrl = dir + "wave.png";
    } else {
      const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
      sb = createClient(SB_URL, SB_KEY);
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return stop("צריך להתחבר קודם באתר, ואז לפתוח שוב את העורך");
      const { data: me } = await sb.from("members").select("role").eq("email", (session.user.email || "").toLowerCase()).maybeSingle();
      if (!me || !["admin", "manager"].includes(me.role)) return stop("אין לחשבון הזה הרשאת עריכה");
      clip = await getClip();
      if (!clip) return stop("הסרטון לא נמצא, או שאין לך גישה אליו");
      if (["queued", "running"].includes(clip.fix_state)) return stop("הסרטון נמצא עכשיו בתיקון במק. כשהוא יחזור אפשר יהיה לערוך אותו שוב");
      if (!clip.edit_sig) return stop("הסרטון עוד לא מוכן לעריכה באתר. אפשר לכתוב בקשה לתיקון במסך הסרטון");
      const sign = async (p) => { const { data, error } = await sb.storage.from("previews").createSignedUrl(p, 6 * 3600); if (error) throw error; return data.signedUrl; };
      const r = await fetch(await sign(`${pid}/${clip.edit_sig}/edit.json`));
      if (!r.ok) throw new Error("edit.json " + r.status);
      edit = await r.json();
      videoUrl = await sign(edit.video);
      waveUrl = edit.wave ? await sign(edit.wave).catch(() => "") : "";
    }
    await VECaps.loadFont(edit.style.font);
  } catch (e) { console.error(e); return stop("הטעינה נכשלה. אפשר לרענן ולנסות שוב"); }

  // ---- draft (this browser only) ----
  const KEY = "veDraft:" + pid, orig = { pieces: edit.pieces, captions: edit.captions, style: edit.style };
  let draft = null, lost = false, restored = false, sending = false;
  try { draft = JSON.parse(localStorage.getItem(KEY)); } catch (_) {}
  if (draft && draft.sig !== edit.sig) { draft = null; lost = true; localStorage.removeItem(KEY); }
  restored = !!draft;
  const now = () => ({ ...orig, ...(draft || {}) });
  const put = (o) => {
    if (sending) return;
    draft = { ...(draft || {}), ...copy(o), sig: edit.sig };
    try { localStorage.setItem(KEY, JSON.stringify(draft)); } catch (_) { toast("הדפדפן לא שומר טיוטה. כדאי לשלוח לפני שסוגרים"); }
  };
  const dur = (P) => P.reduce((a, [s, e]) => a + e - s, 0) / (edit.speed || 1);
  const words = (c) => (c.text || "").replace(/\s+/g, " ").trim();
  function changes() {
    const n = now(), out = {}, txt = [];
    if (!same(n.pieces, orig.pieces)) { out.pieces = n.pieces; txt.push(`נמחקו ${(dur(orig.pieces) - dur(n.pieces)).toFixed(1)} שנ׳`); }
    if (!same(n.captions, orig.captions)) {
      out.captions = n.captions;
      const old = new Map(orig.captions.map((c) => [c.id, c]));
      const k = n.captions.filter((c) => { const o = old.get(c.id); return !o || words(o) !== words(c) || (!out.pieces && (o.start !== c.start || o.end !== c.end)); }).length
        + (out.pieces ? 0 : orig.captions.filter((c) => !n.captions.some((x) => x.id === c.id)).length);
      if (k) txt.push(`${k} כתוביות`);
    }
    if (!same(n.style, orig.style)) { out.style = n.style; txt.push("עיצוב הכתוביות"); }
    if (Object.keys(out).length && !txt.length) txt.push("תזמון הכתוביות");
    return { out, txt };
  }

  const project = () => {
    const n = copy(now());
    return { id: pid, name: edit.name, info: edit.info, duration: dur(n.pieces), speed: edit.speed || 1, pieces: n.pieces, cuts: n.pieces, captions: n.captions, style: n.style,
      speakers: edit.speakers || {}, audio: { selected: "original", variants: ["original"] }, proxies: { original: true }, proxyfull: {}, proxy_mtime: {}, proxy_rev: 0,
      rev: 0, tasks: {}, nav: {}, mics: [], cams: ["A"], multicam: {} };
  };
  const NAME = "העיצוב המקורי של הסרטון";
  async function api(path, opts = {}) {
    const m = (opts.method || "GET").toUpperCase(), j = opts.json || {}, p = path.split("?")[0];
    if (m === "GET" && p === `/api/projects/${pid}`) return project();
    if (m === "GET" && p === "/api/presets") return { default: NAME, presets: { [NAME]: copy(orig.style) } };
    if (m === "GET" && p === "/api/fonts") return [{ id: edit.style.font, name: edit.style.font.split("/").pop().replace(/\.\w+$/, ""), group: "project" }];
    if (m === "PUT" && p.endsWith("/captions")) { put({ captions: j.captions }); return { ok: true }; }
    if (m === "PUT" && p.endsWith("/style")) { put({ style: j.style }); return { ok: true }; }
    if (m === "PUT" && p.endsWith("/timeline")) { put({ pieces: j.cuts, captions: j.captions }); return { rev: 0 }; }
    throw new Error("הפעולה הזו זמינה רק במחשב של הסטודיו");
  }

  async function act(type, payload, label) {
    if (MOCK) { window.__sent = { type, payload, label }; return true; }
    const fresh = await getClip();
    if (!fresh || fresh.edit_sig !== edit.sig || ["queued", "running"].includes(fresh.fix_state)) {
      alert("הסרטון השתנה או נכנס לתיקון בזמן שערכת. כדי לא לדרוס את השינוי, צריך לרענן ולערוך את הגרסה החדשה."); return false; }
    const { error } = await sb.from("actions").insert({ type, client: clip.client, target: pid, payload });
    if (error) { toast("לא נשלח: " + error.message, 6000); return false; }
    return true;
  }
  const done = (msg) => { sending = true; localStorage.removeItem(KEY); stop(msg); };
  async function sendAll(note) {
    vid().pause();
    await saveAll();
    const { out, txt } = changes();
    if (note) txt.push("בקשה לתיקון גדול");
    if (!txt.length) { toast("אין שינויים לשלוח"); return false; }
    const live = clip.hint || (clip.sent || []).length ? "\n\nשימי לב: הסרטון כבר בפרסומים. אחרי התיקון צריך לתזמן מחדש את הגרסה המתוקנת." : "";
    if (!confirm(`לשלוח את התיקון של "${edit.name}"?\n${txt.join(" · ")}${live}`)) return false;
    const btns = document.querySelectorAll("#siteSend,#bigGo"); btns.forEach((b) => (b.disabled = true));
    try {
      const ok = Object.keys(out).length
        ? await act("clip_edit", { sig: edit.sig, ...out, note: note || "", summary: txt.join(" · ") }, "עריכה")
        : await act("clip_fix", { caps: {}, cuts: [], note }, "תיקון");
      if (ok) done("נשלח. המק מייצא את הגרסה המתוקנת, והיא תחזור לאתר לאישור עם התראה בפעמון" + (note ? " (עד כשעה)" : " (בערך 5-20 דקות)"));
      return ok;
    } catch (e) { console.error(e); toast("לא נשלח. אפשר לנסות שוב, הטיוטה שמורה", 5000); return false; }
    finally { btns.forEach((b) => (b.disabled = false)); }
  }

  window.VE_SITE = {
    pid, base: copy(edit.pieces), videoUrl, waveUrl, api,
    sameAsBase: (P) => same(P, edit.pieces),
    async capImg(text, hl, hc, bc, style) {
      const r = await VECaps.render(text, style, hl, hc, bc);
      if (!r) return { url: "data:,", l: 0, t: 0, w: 1, h: 1 };
      const blob = await new Promise((res) => r.canvas.toBlob(res));
      return { url: URL.createObjectURL(blob), l: r.l, t: r.t, w: r.w, h: r.h };
    },
    saveText: (s) => (/נשמר/.test(s) && !/לא נשמר/.test(s) ? "טיוטה (עוד לא נשלח)" : s),
    opened() {
      cover.classList.add("hidden");
      if (restored) { restored = false; setSaveState("טיוטה (עוד לא נשלח)"); toast("נטענה הטיוטה שלך. ל\"התחלה מחדש\" יש כפתור למעלה", 4500); }
      if (lost) { lost = false; toast("הסרטון התעדכן מאז הטיוטה הקודמת, אז נטענה הגרסה החדשה", 5000); }
    },
  };

  // ---- the site's own buttons, then the editor itself ----
  document.body.classList.add("site-mode");
  const bar = q("#editor .tb-left");
  bar.insertAdjacentHTML("beforeend", `<button id="siteReset" class="btn ghost">התחלה מחדש</button>
    <button id="siteBig" class="btn" title="החזרת קטע שנחתך, זום, גרפיקה, סאונד, שינוי מבנה - כל מה שאין לו כפתור כאן">בקשה לתיקון גדול</button>
    <button id="siteSend" class="btn primary">שמירה ושליחה</button>`);
  document.body.insertAdjacentHTML("beforeend", `<div id="bigModal" class="modal hidden"><div class="modal-card"><button class="modal-x" data-close>✕</button>
    <h3>בקשה לתיקון גדול</h3><p class="muted small">למשל: הסרטון נגמר מוקדם מדי, להוסיף משפט שנחתך, זום, גרפיקה או סאונד. קלוד מבצע את זה במק. מה שכבר תוקן כאן במסך נשלח יחד עם הבקשה.</p>
    <textarea id="bigNote" rows="5" maxlength="1000" placeholder="מה לתקן ובאיזו שנייה"></textarea>
    <div class="btn-row"><button id="bigGo" class="btn primary">שליחה</button><button class="btn ghost" data-close>ביטול</button></div></div></div>`);
  q("#styleDefaultBtn").textContent = "חזרה לעיצוב המקורי";
  const s = document.createElement("script");
  s.src = "editor-app.js?v=f11f562";
  s.onload = () => {
    q("#backBtn").textContent = "→ חזרה לסרטונים";
    q("#backBtn").onclick = async () => { await saveAll(); location.href = BACK; };
    q("#siteSend").onclick = () => sendAll("");
    q("#siteBig").onclick = () => { q("#bigModal").classList.remove("hidden"); q("#bigNote").focus(); };
    q("#bigGo").onclick = async () => { const n = q("#bigNote").value.replace(/\u05be/g, "-").trim(); if (!n) return toast("צריך לכתוב מה לתקן"); await sendAll(n); };
    q("#siteReset").onclick = () => { if (!confirm("למחוק את כל השינויים שעוד לא נשלחו?")) return; sending = true; localStorage.removeItem(KEY); location.reload(); };
  };
  s.onerror = () => stop("הטעינה נכשלה. אפשר לרענן ולנסות שוב");
  document.body.append(s);
})();
