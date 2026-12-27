"use strict";
/* Caption drawing for the site editor: a port of editor/app/captions.py (render_words / _render_he) and bidi_layout.py.
   It only draws the PREVIEW in the browser. The burned-in captions always come from the Python engine on the Mac.
   scripts/caps_compare.py checks that both draw the same thing - run it after any change here or in captions.py. */
(() => {
  const W = 1080, H = 1920;
  const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "«": "»", "»": "«", "‹": "›", "›": "‹" };
  const isMark = (ch) => /\p{Mn}/u.test(ch);
  function btype(ch) {
    if (isMark(ch)) return "NSM";
    if (/\s/.test(ch)) return "WS";
    if (/[0-9]/.test(ch)) return "EN";
    if (/[+\-\u2212]/.test(ch)) return "ES";
    if (/[,.:/\u00a0\u060c]/.test(ch)) return "CS";
    if (/[#$%\u00a2-\u00a5\u00b0\u00b1\u20a0-\u20bf\u2030-\u2034\u2213]/.test(ch)) return "ET";
    if (/[\u0660-\u0669\u066b\u066c]/.test(ch)) return "AN";
    if (/[\u200f]|(?=[\p{L}\p{P}\p{S}])[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(ch)) return "R";
    if (/\u200e|\p{L}/u.test(ch)) return "L";
    return "ON";
  }
  function levels(chars) {
    const t = chars.map(btype), n = t.length, rtl = t.includes("R"), emb = rtl ? "R" : "L";
    for (let i = 0; i < n; i++) if (t[i] === "NSM") t[i] = i ? t[i - 1] : emb;
    for (let i = 1; i < n - 1; i++) {
      if (t[i] === "ES" && t[i - 1] === "EN" && t[i + 1] === "EN") t[i] = "EN";
      else if (t[i] === "CS" && t[i - 1] === t[i + 1] && (t[i - 1] === "EN" || t[i - 1] === "AN")) t[i] = t[i - 1];
    }
    for (let i = 0; i < n; i++) if (t[i] === "ET") {
      let j = i;
      while (j < n && t[j] === "ET") j++;
      if ((i > 0 && t[i - 1] === "EN") || (j < n && t[j] === "EN")) for (let k = i; k < j; k++) t[k] = "EN";
    }
    for (let i = 0; i < n; i++) if (["ES", "ET", "CS"].includes(t[i])) t[i] = "ON";
    let last = emb;
    for (let i = 0; i < n; i++) {
      if (t[i] === "L" || t[i] === "R") last = t[i];
      else if (t[i] === "EN" && last === "L") t[i] = "L";
    }
    const strong = (x) => (["R", "EN", "AN"].includes(x) ? "R" : x), neutral = (x) => x === "WS" || x === "ON";
    for (let i = 0; i < n;) {
      if (!neutral(t[i])) { i++; continue; }
      let j = i;
      while (j < n && neutral(t[j])) j++;
      const a = i > 0 ? strong(t[i - 1]) : emb, b = j < n ? strong(t[j]) : emb, d = a === b ? a : emb;
      for (let k = i; k < j; k++) t[k] = d;
      i = j;
    }
    const lv = t.map((x) => (rtl ? (x === "R" ? 1 : 2) : x === "L" ? 0 : x === "R" ? 1 : 2));
    for (let k = n - 1; k >= 0 && /\s/.test(chars[k]); k--) lv[k] = rtl ? 1 : 0;
    return lv;
  }
  function visualOrder(chars) {
    const lv = levels(chars), order = chars.map((_, i) => i);
    for (let lev = Math.max(0, ...lv); lev > 0; lev--) {
      for (let i = 0; i < order.length;) {
        if (lv[order[i]] < lev) { i++; continue; }
        let j = i;
        while (j < order.length && lv[order[j]] >= lev) j++;
        order.splice(i, j - i, ...order.slice(i, j).reverse());
        i = j;
      }
    }
    return [order, lv];
  }
  function pieces(text) {                        // [[[visual string, word index], ...], ...] left to right
    const chars = [...text], widx = [];
    let w = -1, sp = true;
    for (const ch of chars) {
      if (/\s/.test(ch)) { widx.push(-1); sp = true; } else { if (sp) w++; widx.push(w); sp = false; }
    }
    const [order, lv] = visualOrder(chars), out = [];
    let cur = [];
    for (const i of order) {
      let ch = chars[i];
      if (/\s/.test(ch)) { if (cur.length) { out.push(cur); cur = []; } continue; }
      if (lv[i] % 2) ch = MIRROR[ch] || ch;
      if (cur.length && cur[cur.length - 1][1] === widx[i]) cur[cur.length - 1][0] += ch;
      else cur.push([ch, widx[i]]);
    }
    if (cur.length) out.push(cur);
    return out;
  }
  const words = (t) => (t || "").replace(/\|/g, " ").split(/\s+/).filter(Boolean);
  const len = (l) => [...l.join(" ")].length;
  function bestSplit(ws, f) {
    let best = 1, bv = Infinity;
    for (let k = 1; k < ws.length; k++) { const v = Math.max(f(ws.slice(0, k)), f(ws.slice(k))); if (v < bv) { bv = v; best = k; } }
    return [ws.slice(0, best), ws.slice(best)];
  }
  function splitLines(text, st) {
    if (st.layout !== "groups") return [words(text)];
    const parts = (text || "").split("|").map((p) => p.split(/\s+/).filter(Boolean)).filter((p) => p.length);
    if (parts.length === 1 && len(parts[0]) > st.max_chars && parts[0].length > 1) return bestSplit(parts[0], len);
    return parts;
  }

  // ---- fonts: whole-pixel glyph advances and no pair kerning, like Pillow's BASIC layout ----
  const mctx = document.createElement("canvas").getContext("2d");
  const fam = (id) => "ve-" + String(id).split("/").pop().replace(/\.\w+(#\d+)?$/, "");
  const loaded = new Map();
  function loadFont(id, base = "fonts/") {
    const f = fam(id);
    if (!loaded.has(f)) loaded.set(f, new FontFace(f, `url("${base}${String(id).split("/").pop()}")`).load().then((x) => document.fonts.add(x)));
    return loaded.get(f);
  }
  function setFont(c, f, px) { c.font = `${px}px "${f}"`; c.fontKerning = "none"; c.textBaseline = "alphabetic"; c.textAlign = "left"; c.direction = "ltr"; }
  const adv = new Map(), ratio = new Map();
  function glyphs(s) {                           // a niqqud mark is drawn together with its letter
    const out = []; let m = "";
    for (const ch of s) { if (isMark(ch)) m += ch; else { out.push(ch + m); m = ""; } }
    return out;
  }
  function advance(g, f, px) {
    const k = f + "|" + px + "|" + g;
    if (!adv.has(k)) { setFont(mctx, f, px); adv.set(k, Math.round(mctx.measureText(g).width)); }
    return adv.get(k);
  }
  const width = (s, f, px) => glyphs(s).reduce((a, g) => a + advance(g, f, px), 0);
  function bbox(s, f, px) {
    setFont(mctx, f, px);
    let x = 0, l = 0, t = Infinity, r = 0, b = -Infinity;   // Pillow's bbox also covers the origin and the full advance
    for (const g of glyphs(s)) {
      const m = mctx.measureText(g);
      l = Math.min(l, x - m.actualBoundingBoxLeft); r = Math.max(r, x + m.actualBoundingBoxRight);
      t = Math.min(t, -m.actualBoundingBoxAscent); b = Math.max(b, m.actualBoundingBoxDescent);
      x += advance(g, f, px);
    }
    r = Math.max(r, x);
    return [Math.floor(l), Math.floor(t), Math.ceil(r), Math.ceil(b)];
  }
  function letterRatio(f) {
    if (!ratio.has(f)) { const [, t, , b] = bbox("ה", f, 400); ratio.set(f, Math.max(0.2, (b - t) / 400)); }
    return ratio.get(f);
  }
  function draw(c, s, f, px, x, y, fill, stroke, strokeColor) {
    setFont(c, f, px);
    const gs = glyphs(s);
    let q = x;
    if (stroke > 0) {
      c.lineWidth = 2 * stroke; c.lineJoin = c.lineCap = "round"; c.strokeStyle = strokeColor;
      for (const g of gs) { c.strokeText(g, q, y); q += advance(g, f, px); }
    }
    c.fillStyle = fill; q = x;
    for (const g of gs) { c.fillText(g, q, y); q += advance(g, f, px); }
  }
  const mk = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };

  function renderSync(text, st, hl = -1, hc = "", bc = "") {
    text = (text || "").trim();
    if (!words(text).length) return null;
    const f = fam(st.font), px = Math.max(6, Math.round((st.size / 100) * H / letterRatio(f)));
    const wordsMode = st.layout === "groups" || !!st.highlight || !!hc || !!bc || st.box > 0;
    const blur = (st.shadow_blur / 100) * px, dy = (st.shadow_dy / 100) * px, dx = wordsMode ? (st.shadow_dx / 100) * px : 0;
    const outline = Math.round((st.outline / 100) * px), stroke = wordsMode ? Math.round((st.stroke / 100) * px) : 0;
    const op = st.shadow / 100, baseY = (st.y / 100) * H, items = [];
    if (!wordsMode) {                            // plain one-line caption, ink centred on the frame
      const [order, lv] = visualOrder([...words(text).join(" ")]), chars = [...words(text).join(" ")];
      const v = order.map((i) => (lv[i] % 2 ? MIRROR[chars[i]] || chars[i] : chars[i])).join("");
      const [l, , r] = bbox(v, f, px);
      items.push([px, v, W / 2 - (l + r) / 2, baseY, -9]);
    } else {
      let lines = splitLines(text, st);
      const gap0 = (st.word_gap / 100) * px, maxw = (st.max_width / 100) * W;
      const slot = (s) => /^@(\d+)$/.exec(s.replace(/^[.,?!:;]+|[.,?!:;]+$/g, ""));
      const wOf = (s, p) => { const m = slot(s); return m ? +m[1] * 0.4 * p : width(s, f, p); };
      const lineW = (ln) => { const pc = pieces(ln.join(" ")); return pc.reduce((a, x) => a + x.reduce((q, [s]) => q + wOf(s, px), 0), 0) + gap0 * (pc.length - 1); };
      if (st.layout === "groups" && lines.length === 1 && lines[0].length > 1 && lineW(lines[0]) > maxw) lines = bestSplit(lines[0], lineW);
      const widest = Math.max(...lines.map(lineW)), cap = widest > 0 ? Math.min(1, maxw / widest) : 1, lh = st.line_h * px;
      let k = 0;
      lines.forEach((ln, li) => {
        const pc = pieces(ln.join(" ")), p = cap >= 0.999 ? px : Math.max(6, Math.floor(px * cap)), gap = (gap0 * p) / px;
        const total = pc.reduce((a, x) => a + x.reduce((q, [s]) => q + wOf(s, p), 0), 0) + gap * (pc.length - 1);
        const y = st.anchor === "top" ? baseY + lh * li : baseY - lh * (lines.length - 1 - li);
        let x = ((st.cx ?? 50) / 100) * W - total / 2;
        for (const one of pc) {
          for (const [s, wi] of one) { if (!slot(s)) items.push([p, s, x, y, k + wi]); x += wOf(s, p); }
          x += gap;
        }
        k += ln.length;
      });
    }
    if (!items.length) return null;
    const bpad = wordsMode && st.box > 0 ? (st.box_pad / 100) * px : 0;
    const pad = Math.ceil(Math.max(blur * 3 + outline + stroke + Math.max(Math.abs(dx), Math.abs(dy)), bpad) + 4);
    const boxes = items.map(([p, s, x, y]) => { const [l, t, r, b] = bbox(s, f, p); return [x + l, y + t, x + r, y + b]; });
    const rows = [];
    if (wordsMode && st.box > 0) {
      for (const y of [...new Set(items.map((i) => i[3]))].sort((a, b) => a - b)) {
        const [, ft, , fb] = bbox("אבגדהלמקשת", f, items.find((i) => i[3] === y)[0]);
        const xs = boxes.filter((_, i) => items[i][3] === y);
        rows.push([Math.min(...xs.map((b) => b[0])) - bpad, y + ft - bpad * 0.8, Math.max(...xs.map((b) => b[2])) + bpad, y + fb + bpad * 0.8]);
      }
    }
    const all = boxes.concat(rows);
    const left = Math.floor(Math.min(...all.map((b) => b[0]))) - pad, top = Math.floor(Math.min(...all.map((b) => b[1]))) - pad;
    const cw = Math.ceil(Math.max(...all.map((b) => b[2]))) + pad - left, ch = Math.ceil(Math.max(...all.map((b) => b[3]))) + pad - top;
    const cv = mk(cw, ch), c = cv.getContext("2d");
    if (rows.length) {
      c.globalAlpha = Math.round((st.box / 100) * 255) / 255; c.fillStyle = st.box_color;
      for (const [a, b, d, e] of rows) { c.beginPath(); c.roundRect(a - left, b - top, d - a, e - b, (st.box_radius / 100) * px); c.fill(); }
      c.globalAlpha = 1;
    }
    if (op > 0) {
      const m = mk(cw, ch), g = m.getContext("2d");
      for (const [p, s, x, y] of items) draw(g, s, f, p, x - left + dx, y - top + dy, "#000", outline + stroke, "#000");
      c.globalAlpha = op;
      if (blur > 0.3) {                          // canvas shadow: sigma = shadowBlur / 2. The mask itself is drawn off-canvas.
        c.shadowColor = "#000"; c.shadowBlur = 2 * blur; c.shadowOffsetX = cw + 50;
        c.drawImage(m, -(cw + 50), 0);
        c.shadowColor = "transparent"; c.shadowBlur = 0; c.shadowOffsetX = 0;
      } else c.drawImage(m, 0, 0);
      c.globalAlpha = 1;
    }
    let base = bc || st.color;
    if (wordsMode && st.spk_text && hl < 0 && hc) base = hc;
    const hi = hc || st.highlight || base;
    for (const [p, s, x, y, k] of items) draw(c, s, f, p, x - left, y - top, k === hl ? hi : base, stroke, st.stroke_color);
    return { canvas: cv, l: left, t: top, w: cw, h: ch };
  }
  async function render(text, st, hl, hc, bc) { await loadFont(st.font); return renderSync(text, st, hl, hc, bc); }
  window.VECaps = { render, renderSync, loadFont, pieces, splitLines };
})();
