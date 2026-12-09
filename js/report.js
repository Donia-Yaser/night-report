// Report: data model, layout, pagination and drawing on <canvas>.
// The browser's own text engine (canvas fillText) shapes Arabic correctly,
// and since we lay everything out ourselves, page-break rules are exact.
// The same drawing code is used for the on-screen preview and for the PDF.

const COL = {
  navy: "#0b2c4a", blue: "#0a5a8c", sky: "#6fa3d6", pale: "#eaf2fa", line: "#cfdceb",
  ink: "#1d2939", mut: "#5b6b7f", b3: "#2f7fbf", zebra: "#f6f9fc",
};
// Tag next to the status on every fault that isn't fixed (urgency was removed in 1.3.0;
// old faults may still carry an "urgency" field, which is ignored).
const FOLLOW = { label: "مطلوب متابعة", bg: "#fdebd3", fg: "#b45309" };
const STATUS = {
  done: { label: "تم الإصلاح", bg: "#e3f5ea", fg: "#1a7f45", icon: "check" },
  open: { label: "تحت المتابعة", bg: "#e8f1fb", fg: "#0a5a8c" },
  parts: { label: "يحتاج قطع غيار", bg: "#f1e9fb", fg: "#6b3fa0" },
  rep: { label: "تم الإبلاغ", bg: "#eef0f3", fg: "#475467" },
};
const AR_DAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const AR_MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const COMPANY_AR = "شركة إيدن لإدارة المنشآت";
const NO_FAULTS_TXT = "لا توجد أعطال مسجلة في هذه الوردية";

function arNum(v) {
  return String(v).replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);
}
function parseIso(iso) {
  const [y, m, d] = (iso || "").split("-").map(Number);
  if (!y || !m || !d) return null;
  return { y, m, d, wd: new Date(y, m - 1, d).getDay() };
}
function longDateAr(iso) {
  const p = parseIso(iso);
  if (!p) return "";
  return `${AR_DAYS[p.wd]} ${arNum(p.d)} ${AR_MONTHS[p.m - 1]} ${arNum(p.y)}`;
}
function shortDateAr(iso) {
  const p = parseIso(iso);
  return p ? `${arNum(p.d)} / ${arNum(p.m)} / ${arNum(p.y)}` : "";
}
function faultsWord(n) {
  return n >= 3 && n <= 10 ? "أعطال" : "عطل";
}

// Look up current names from settings (so renames apply), falling back to
// the copy saved with the fault (so deleted items still show).
function resolveFault(settings, f) {
  const site = settings.sites.find((s) => s.id === f.siteId);
  const cat = settings.categories.find((c) => c.id === f.catId);
  const ft = cat && f.faultId !== "other" ? cat.faults.find((x) => x.id === f.faultId) : null;
  const faultName = f.faultId === "other" ? (f.otherText || "أخرى") : (ft ? ft.name : f.faultName || "");
  const isBreaker = ft ? ft.isBreaker : !!f.isBreaker;
  let title = faultName;
  if (isBreaker) {
    const b = [f.breakerType, f.rating ? f.rating + " A" : ""].filter(Boolean).join(" ");
    if (b) title += " " + b;
  }
  if (f.place) title += " – " + f.place;
  return {
    siteName: site ? site.name : f.siteName || "—",
    siteDetails: site ? site.details : f.siteDetails || "",
    catName: cat ? cat.name : f.catName || "",
    catIcon: cat ? cat.icon : f.catIcon || "tag",
    faultName, isBreaker, title,
  };
}

// Faults grouped by site (settings order), numbered in that order.
function groupFaults(settings, faults) {
  const order = new Map(settings.sites.map((s, i) => [s.id, i]));
  const groups = new Map();
  faults.forEach((f, idx) => {
    if (!groups.has(f.siteId)) groups.set(f.siteId, { siteId: f.siteId, first: idx, items: [] });
    groups.get(f.siteId).items.push(f);
  });
  const list = [...groups.values()].sort((a, b) => {
    const oa = order.has(a.siteId) ? order.get(a.siteId) : 1e6 + a.first;
    const ob = order.has(b.siteId) ? order.get(b.siteId) : 1e6 + b.first;
    return oa - ob;
  });
  let n = 0;
  list.forEach((g) => g.items.forEach((f) => (f._num = ++n)));
  return list;
}

function buildModel(settings, draft) {
  const groups = groupFaults(settings, draft.faults);
  const sites = groups.map((g) => {
    const r0 = resolveFault(settings, g.items[0]);
    return {
      name: r0.siteName, details: r0.siteDetails,
      faults: g.items.map((f) => {
        const r = resolveFault(settings, f);
        return {
          num: f._num, catName: r.catName, catIcon: r.catIcon, title: r.title,
          status: f.status, time: f.time || "", note: f.note || "",
          photos: (f.photos || []).slice(), siteName: r.siteName,
          // old drafts have no parts (or a separate unit: cleanParts joins it); names come from the saved list (renames apply)
          parts: cleanParts(f.parts).map((p) => {
            const list = settings.parts || [];
            // rows from the first 1.1.0 build have no partId: match by name
            const sp = p.partId ? list.find((x) => x.id === p.partId) : list.find((x) => x.name === p.name);
            return sp ? { ...p, name: sp.name } : p;
          }),
        };
      }),
    };
  });
  const all = sites.flatMap((s) => s.faults);
  const catCounts = [];
  settings.categories.forEach((c) => {
    const n = draft.faults.filter((f) => f.catId === c.id).length;
    if (n) catCounts.push({ name: c.name, n });
  });
  // faults whose category was deleted from settings
  const known = new Set(settings.categories.map((c) => c.id));
  const orphan = new Map();
  draft.faults.filter((f) => !known.has(f.catId)).forEach((f) => {
    const k = f.catName || "أخرى";
    orphan.set(k, (orphan.get(k) || 0) + 1);
  });
  orphan.forEach((n, name) => catCounts.push({ name, n }));
  return {
    title: settings.reportTitle || "تقرير المرور الليلي",
    sub: [longDateAr(draft.date), draft.shift].filter(Boolean).join(" · "),
    date: draft.date,
    dateShort: shortDateAr(draft.date),
    preparedBy: (settings.preparedBy || "").trim(),
    genTime: nowTime(),
    sites, catCounts,
    total: all.length,
    fixed: all.filter((f) => f.status === "done").length,
  };
}

// ---------------- drawing helpers ----------------
const PAGE = { W: 794, H: 1123, ML: 45, MR: 45, MT: 50, MB: 62 };
const CW = PAGE.W - PAGE.ML - PAGE.MR;
const XL = PAGE.ML, XR = PAGE.ML + CW;
const TOP = PAGE.MT, BOTTOM = PAGE.H - PAGE.MB;
const FONT_FAMILY = "Cairo, 'Segoe UI', Tahoma, sans-serif";
const BASE_ADJ = 0.06; // fine-tunes vertical centring of Cairo on textBaseline "middle"

const _paths = {};
function iconPath(name) {
  if (!_paths[name]) _paths[name] = new Path2D((ICONS[name] || ICONS.tag)[2]);
  return _paths[name];
}
function drawIcon(ctx, name, x, y, size, color) {
  const [w, h] = ICONS[name] || ICONS.tag;
  const s = size / Math.max(w, h);
  ctx.save();
  ctx.translate(x + (size - w * s) / 2, y + (size - h * s) / 2);
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.fill(iconPath(name));
  ctx.restore();
}
function fnt(size, bold) {
  return `${bold ? 700 : 400} ${size}px ${FONT_FAMILY}`;
}
let _mctx = null;
function mctx() {
  if (!_mctx) _mctx = document.createElement("canvas").getContext("2d");
  return _mctx;
}
function tw(text, size, bold) {
  const c = mctx();
  c.font = fnt(size, bold);
  c.direction = "rtl";
  return c.measureText(text).width;
}
// text centred vertically on cy; x is the right edge (rtl) unless align says otherwise
function txt(ctx, s, x, cy, size, color, bold = false, align = "right", dir = "rtl") {
  ctx.font = fnt(size, bold);
  ctx.fillStyle = color;
  ctx.direction = dir;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(s, x, cy + size * BASE_ADJ);
}
// Like HTML dir="auto": text whose first letter is Latin (e.g. "250 A · 3P")
// is laid out left-to-right, otherwise right-to-left. Still right-aligned.
function autoDir(s) {
  const m = String(s).match(/[A-Za-z֐-ࣿ]/);
  return m && /[A-Za-z]/.test(m[0]) ? "ltr" : "rtl";
}
function wrap(text, size, bold, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? cur + " " + w : w;
    if (!cur || tw(t, size, bold) <= maxW) { cur = t; continue; }
    lines.push(cur);
    cur = w;
  }
  if (cur) lines.push(cur);
  // break single words that are still too long
  const out = [];
  for (const l of lines) {
    if (tw(l, size, bold) <= maxW) { out.push(l); continue; }
    let part = "";
    for (const ch of l) {
      if (part && tw(part + ch, size, bold) > maxW) { out.push(part); part = ""; }
      part += ch;
    }
    if (part) out.push(part);
  }
  return out.length ? out : [""];
}
function rrect(ctx, x, y, w, h, r) {
  const t = typeof r === "number" ? [r, r, r, r] : r; // tl, tr, br, bl
  ctx.beginPath();
  ctx.moveTo(x + t[0], y);
  ctx.lineTo(x + w - t[1], y);
  ctx.arcTo(x + w, y, x + w, y + t[1], t[1]);
  ctx.lineTo(x + w, y + h - t[2]);
  ctx.arcTo(x + w, y + h, x + w - t[2], y + h, t[2]);
  ctx.lineTo(x + t[3], y + h);
  ctx.arcTo(x, y + h, x, y + h - t[3], t[3]);
  ctx.lineTo(x, y + t[0]);
  ctx.arcTo(x, y, x + t[0], y, t[0]);
  ctx.closePath();
}
function fillRR(ctx, x, y, w, h, r, color) {
  rrect(ctx, x, y, w, h, r);
  ctx.fillStyle = color;
  ctx.fill();
}
function hline(ctx, x1, x2, y, color, width = 1) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.min(x1, x2), y - width / 2, Math.abs(x2 - x1), width);
}
function vline(ctx, x, y1, y2, color, width = 1) {
  ctx.fillStyle = color;
  ctx.fillRect(x - width / 2, y1, width, y2 - y1);
}

// Tag pill: returns width. xr = right edge, cy = vertical centre.
const TAG = { size: 10.7, h: 21, pad: 9 };
function tagWidth(def) {
  return tw(def.label, TAG.size, true) + TAG.pad * 2 + (def.icon ? 13 : 0);
}
function drawTag(ctx, def, xr, cy) {
  const w = tagWidth(def);
  fillRR(ctx, xr - w, cy - TAG.h / 2, w, TAG.h, TAG.h / 2, def.bg);
  let x = xr - TAG.pad;
  txt(ctx, def.label, x, cy, TAG.size, def.fg, true);
  if (def.icon) {
    const lw = tw(def.label, TAG.size, true);
    drawIcon(ctx, def.icon, x - lw - 12, cy - 5, 10, def.fg);
  }
  return w;
}

// ---------------- assets ----------------
const _assets = {};
async function loadImg(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}
async function ensureAssets() {
  const sample = "عربي ١٢٣ Abc 123";
  await Promise.all([
    document.fonts.load(fnt(16, false), sample),
    document.fonts.load(fnt(16, true), sample),
  ]);
  if (!_assets.eden) _assets.eden = await loadImg("assets/logo-eden.png");
  if (!_assets.auth) _assets.auth = await loadImg("assets/logo-authority.png");
}

// ---------------- blocks ----------------
// A block = { h, mt, draw(ctx, y, out), keepWithNext, contHeader? }
// out.photos receives photo placements (drawn later, on top).

function headerBlock(m) {
  const edenH = 46, edenW = edenH * (373 / 119), authH = 64, authW = authH;
  const tL = XL + authW + 18, tR = XR - edenW - 18;
  const tWidth = tR - tL;
  const titleLines = wrap(m.title, 22.5, true, tWidth);
  const subLines = wrap(m.sub, 14, false, tWidth);
  const textH = titleLines.length * 34 + subLines.length * 22;
  const inner = Math.max(authH, textH);
  const h = inner + 12 + 3;
  return {
    h, mt: 0,
    draw(ctx, y) {
      ctx.drawImage(_assets.eden, XR - edenW, y + (inner - edenH) / 2, edenW, edenH);
      ctx.drawImage(_assets.auth, XL, y + (inner - authH) / 2, authW, authH);
      const cx = (tL + tR) / 2;
      let ty = y + (inner - textH) / 2;
      titleLines.forEach((l) => { txt(ctx, l, cx, ty + 17, 22.5, COL.navy, true, "center"); ty += 34; });
      subLines.forEach((l) => { txt(ctx, l, cx, ty + 11, 14, COL.blue, false, "center"); ty += 22; });
      ctx.fillStyle = COL.navy;
      ctx.fillRect(XL, y + inner + 12, CW, 3);
    },
  };
}

// chips flowing right-to-left with wrapping
function flowChips(items, gap, rowGap, chipH) {
  let x = XR, row = 0;
  const placed = items.map((it) => {
    if (x - it.w < XL && x !== XR) { row++; x = XR; }
    const p = { ...it, xr: x, row };
    x -= it.w + gap;
    return p;
  });
  return { placed, h: (row + 1) * chipH + row * rowGap };
}

function metaBlock(m) {
  const size = 12.7, chipH = 30, pad = 12, ic = 13;
  const items = [];
  if (m.preparedBy) items.push({ icon: "user", text: "إعداد: " + m.preparedBy });
  items.push({ icon: "pin", text: "عدد المواقع: " + arNum(m.sites.length) });
  items.push({ icon: "clock", text: "وقت إصدار التقرير: " + m.genTime });
  items.forEach((it) => (it.w = pad * 2 + ic + 7 + tw(it.text, size, false)));
  const f = flowChips(items, 8, 6, chipH);
  return {
    h: f.h, mt: 12,
    draw(ctx, y) {
      f.placed.forEach((p) => {
        const cy = y + p.row * (chipH + 6);
        rrect(ctx, p.xr - p.w + 0.5, cy + 0.5, p.w - 1, chipH - 1, 8);
        ctx.fillStyle = COL.pale; ctx.fill();
        ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.stroke();
        drawIcon(ctx, p.icon, p.xr - pad - ic, cy + (chipH - ic) / 2, ic, COL.blue);
        txt(ctx, p.text, p.xr - pad - ic - 7, cy + chipH / 2, size, COL.navy);
      });
    },
  };
}

function summaryBlock(m) {
  const gap = 9, h = 76, w = (CW - gap * 2) / 3;
  const boxes = [
    { n: m.total, l: "إجمالي الأعطال", bg: COL.navy },
    { n: m.fixed, l: "تم الإصلاح", bg: COL.blue },
    { n: m.total - m.fixed, l: "مطلوب متابعة", bg: "#fff", border: true },
  ];
  return {
    h, mt: 12,
    draw(ctx, y) {
      boxes.forEach((b, i) => {
        const xr = XR - i * (w + gap);
        const fg = b.border ? COL.navy : "#fff";
        if (b.border) {
          rrect(ctx, xr - w + 1, y + 1, w - 2, h - 2, 10);
          ctx.fillStyle = "#fff"; ctx.fill();
          ctx.strokeStyle = COL.navy; ctx.lineWidth = 2; ctx.stroke();
        } else fillRR(ctx, xr - w, y, w, h, 10, b.bg);
        txt(ctx, arNum(b.n), xr - 14, y + 27, 29, fg, true);
        txt(ctx, b.l, xr - 14, y + 56, 12, fg);
      });
    },
  };
}

function catsBlock(m) {
  const size = 11.3, chipH = 24, pad = 11;
  const items = m.catCounts.map((c) => {
    const nameW = tw(c.name, size, false), numW = tw(arNum(c.n), size, true);
    return { ...c, nameW, numW, w: pad * 2 + nameW + 5 + numW };
  });
  const f = flowChips(items, 6, 6, chipH);
  return {
    h: f.h, mt: 10,
    draw(ctx, y) {
      f.placed.forEach((p) => {
        const cy = y + p.row * (chipH + 6);
        rrect(ctx, p.xr - p.w + 0.5, cy + 0.5, p.w - 1, chipH - 1, chipH / 2);
        ctx.fillStyle = "#fff"; ctx.fill();
        ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.stroke();
        txt(ctx, p.name, p.xr - pad, cy + chipH / 2, size, COL.navy);
        txt(ctx, arNum(p.n), p.xr - pad - p.nameW - 5, cy + chipH / 2, size, COL.blue, true);
      });
    },
  };
}

function emptyBlock() {
  return {
    h: 64, mt: 18,
    draw(ctx, y) {
      rrect(ctx, XL + 0.5, y + 0.5, CW - 1, 63, 10);
      ctx.fillStyle = COL.pale; ctx.fill();
      ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.stroke();
      txt(ctx, NO_FAULTS_TXT, (XL + XR) / 2, y + 32, 15, COL.navy, true, "center");
    },
  };
}

function siteBar(ctx, y, h, name, nameLines, count) {
  rrect(ctx, XL, y, CW, h, [9, 9, 0, 0]);
  ctx.fillStyle = COL.navy; ctx.fill();
  const chip = arNum(count) + " " + faultsWord(count);
  const cw = tw(chip, 12, false) + 20;
  fillRR(ctx, XL + 14, y + h / 2 - 10.5, cw, 21, 10.5, "rgba(255,255,255,0.16)");
  txt(ctx, chip, XL + 14 + cw / 2, y + h / 2, 12, "#fff", false, "center");
  drawIcon(ctx, "pin", XR - 14 - 15, y + 10 + (24 - 15) / 2, 15, "#fff");
  nameLines.forEach((l, i) => txt(ctx, l, XR - 14 - 15 - 10, y + 6 + 12 + i * 24, 15.3, "#fff", true));
}
function siteBarLines(name, count) {
  const chip = arNum(count) + " " + faultsWord(count);
  const maxW = CW - 28 - 25 - (tw(chip, 12, false) + 20) - 16;
  const lines = wrap(name, 15.3, true, maxW);
  return { lines, h: 12 + lines.length * 24 };
}

function siteHeadBlock(site) {
  const bar = siteBarLines(site.name, site.faults.length);
  const dLines = site.details ? wrap(site.details, 11.3, false, CW - 28) : [];
  const dH = dLines.length ? dLines.length * 18 + 8 : 0;
  return {
    h: bar.h + dH, mt: 16, keepWithNext: true,
    draw(ctx, y) {
      siteBar(ctx, y, bar.h, site.name, bar.lines, site.faults.length);
      if (dH) {
        const dy = y + bar.h;
        ctx.fillStyle = COL.pale; ctx.fillRect(XL, dy, CW, dH);
        vline(ctx, XL + 0.5, dy, dy + dH, COL.line);
        vline(ctx, XR - 0.5, dy, dy + dH, COL.line);
        hline(ctx, XL, XR, dy + dH - 0.5, COL.line);
        dLines.forEach((l, i) => txt(ctx, l, XR - 14, dy + 4 + 9 + i * 18, 11.3, COL.mut));
      }
    },
  };
}
function siteContBlock(site) {
  const name = site.name + " (تابع)";
  const bar = siteBarLines(name, site.faults.length);
  return { h: bar.h, mt: 0, draw(ctx, y) { siteBar(ctx, y, bar.h, name, bar.lines, site.faults.length); } };
}

// Fault photos: 2 per row in equal square cells. Every photo is cropped to
// a centred square (v1.4.0, replaces the earlier "never crop" rule), so all
// photos look the same shape and size.
function photoGrid(photos) {
  const n = photos.length, gap = 10, cols = 2;
  const w = (CW - 28 - gap) / cols;
  return { cols, w, h: Math.round(w), gap, rows: Math.ceil(n / cols) };
}
// Centred crop ("cover"): the part of an iw×ih image that fills a w×h cell.
function coverRect(iw, ih, w, h) {
  const s = Math.max(w / iw, h / ih);
  const sw = w / s, sh = h / s;
  return { sx: (iw - sw) / 2, sy: (ih - sh) / 2, sw, sh };
}

// A fault card is laid out as several blocks so it can continue on the next
// page instead of leaving a big gap:
//  1. the start: header + info + note + spare-parts table + "صور العطل" title
//     + the first photo row (never split; if the parts table alone is taller
//     than a page it may split between part rows, as a last resort);
//  2. each further photo row is its own block. A row that starts a new page
//     gets the site bar "(تابع)" + "صور العطل (تابع)" above it.
// A photo row is never split.
const PHOTO_TITLE = "صور العطل";
const PH = { titleH: 24, gap: 8, padB: 10, contLabelH: 34 };
function cardFrame(ctx, y, h, bottom, round) {
  if (bottom && round) {
    const l = XL + 0.5, r = XR - 0.5, b = y + h - 0.5, rad = 9;
    rrect(ctx, l, y, r - l, b - y, [0, 0, rad, rad]);
    ctx.fillStyle = "#fff"; ctx.fill();
    ctx.beginPath(); // open path: sides + rounded bottom, no top edge
    ctx.moveTo(l, y); ctx.lineTo(l, b - rad); ctx.arcTo(l, b, l + rad, b, rad);
    ctx.lineTo(r - rad, b); ctx.arcTo(r, b, r, b - rad, rad); ctx.lineTo(r, y);
    ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.stroke();
    return;
  }
  ctx.fillStyle = "#fff"; ctx.fillRect(XL, y, CW, h);
  vline(ctx, XL + 0.5, y, y + h, COL.line);
  vline(ctx, XR - 0.5, y, y + h, COL.line);
  if (bottom) hline(ctx, XL, XR, y + h - 0.5, COL.line);
}
function sectionLabel(ctx, y, icon, text, color = COL.blue) {
  const xr = XR - 14;
  drawIcon(ctx, icon, xr - 12, y + 5, 12, color);
  txt(ctx, text, xr - 17, y + 11, 11.3, color, true);
}
function drawPhotoRow(ctx, y, row, g, out) {
  row.forEach((p, ci) => {
    const x = XR - 14 - (ci + 1) * g.w - ci * g.gap;
    fillRR(ctx, x, y, g.w, g.h, 7, COL.pale);
    out.photos.push({ id: p.id, iw: p.w, ih: p.h, x, y, w: g.w, h: g.h, r: 7 });
  });
}
function cardBlocks(site, f, isLastInSite, contHeader) {
  const pad = 14;
  const st = STATUS[f.status] || STATUS.open;
  const follow = f.status !== "done";
  const tagsW = tagWidth(st) + (follow ? 5 + tagWidth(FOLLOW) : 0);
  const textR = XR - pad - 26 - 10;
  const textL = XL + pad + tagsW + 14;
  const nameLines = wrap(f.title, 14.7, true, textR - textL);
  const topH = Math.max(26, 18 + nameLines.length * 23);
  let headH = 10 + topH + 4 + 20;
  const noteLines = f.note ? wrap(f.note, 12.3, false, CW - 28 - 23) : [];
  const noteY = headH + 6;
  if (noteLines.length) headH = noteY + noteLines.length * 20 + 8;

  const g = photoGrid(f.photos);
  const rows = [];
  for (let r = 0; r < g.rows; r++) rows.push(f.photos.slice(r * g.cols, r * g.cols + g.cols));
  const partRows = f.parts.map(partRowLayout);

  // ---- 1. the start of the card (pieces only if the parts table is huge) ----
  const contTop = 32; // "تابع العطل رقم N" label (parts-table overflow only)
  const partsGap = noteLines.length ? 2 : 8;
  const photoStartH = rows.length ? PH.gap + PH.titleH + g.h : 0;
  const pieceH = (pc) => {
    let h = pc.head ? headH : contTop;
    if (pc.parts.length) h += (pc.head ? partsGap : 0) + partsTableH(pc.parts, pc.head) + 4;
    if (pc.photos) h += photoStartH;
    return h;
  };
  const avail = BOTTOM - TOP - contHeader().h - 4;
  const units = partRows.map((r) => ({ part: r }));
  if (rows.length) units.push({ photos: true });
  const pieces = [];
  let cur = { head: true, parts: [], photos: false };
  units.forEach((u) => {
    const next = { ...cur, parts: u.part ? [...cur.parts, u.part] : cur.parts, photos: cur.photos || !!u.photos };
    // a piece always takes at least one unit, so a huge item can't loop forever
    if (pieceH(next) + PH.padB > avail && (cur.parts.length || cur.photos)) {
      pieces.push(cur);
      cur = { head: false, parts: u.part ? [u.part] : [], photos: !!u.photos };
    } else cur = next;
  });
  pieces.push(cur);

  // every block knows whether it closes the card (bottom border + padding)
  const nBlocks = pieces.length + Math.max(0, rows.length - 1);
  let bi = 0;
  const blocks = [];
  pieces.forEach((pc) => {
    const final = ++bi === nBlocks;
    const h = pieceH(pc) + PH.padB; // every block keeps a bottom margin (also gap between photo rows)
    blocks.push({
      h, mt: 0, contHeader,
      draw(ctx, y, out, at) {
        cardFrame(ctx, y, h, final || at.pageEnd, final && isLastInSite);
        let cy = y;
        if (pc.head) {
          const topY = y + 10;
          const mid = topY + topH / 2;
          // number badge
          fillRR(ctx, XR - pad - 26, mid - 13, 26, 26, 7, COL.blue);
          txt(ctx, arNum(f.num), XR - pad - 13, mid, 12.7, "#fff", true, "center");
          // category + name
          const tTop = topY + (topH - (18 + nameLines.length * 23)) / 2;
          drawIcon(ctx, f.catIcon, textR - 11, tTop + 3.5, 11, COL.blue);
          txt(ctx, f.catName, textR - 15, tTop + 9, 11.3, COL.blue);
          nameLines.forEach((l, i) => txt(ctx, l, textR, tTop + 18 + 11.5 + i * 23, 14.7, COL.navy, true));
          // tags (left side): status, and "مطلوب متابعة" beside it if not fixed
          const sw = tagWidth(st);
          drawTag(ctx, st, XL + pad + sw, mid);
          if (follow) drawTag(ctx, FOLLOW, XL + pad + sw + 5 + tagWidth(FOLLOW), mid);
          // info row: time + date
          const iy = topY + topH + 4 + 10;
          let x = XR - pad;
          drawIcon(ctx, "clock", x - 12, iy - 6, 12, COL.sky);
          x -= 16;
          if (f.time) {
            txt(ctx, f.time, x, iy, 11.7, COL.mut, false, "right", "ltr");
            x -= tw(f.time, 11.7, false) + 18;
          }
          drawIcon(ctx, "calendar", x - 12, iy - 6, 12, COL.sky);
          txt(ctx, f.dateShort, x - 16, iy, 11.7, COL.mut);
          // note
          if (noteLines.length) {
            const ny = y + noteY, nh = noteLines.length * 20 + 8;
            fillRR(ctx, XL + pad, ny, CW - pad * 2, nh, 4, COL.pale);
            ctx.fillStyle = COL.sky; ctx.fillRect(XR - pad - 3, ny, 3, nh);
            noteLines.forEach((l, i) => txt(ctx, l, XR - pad - 13, ny + 4 + 10 + i * 20, 12.3, COL.ink));
          }
          cy = y + headH;
        } else {
          txt(ctx, `تابع العطل رقم ${arNum(f.num)}`, XR - pad, y + 10 + 12, 11.3, COL.mut);
          cy = y + contTop;
        }
        if (pc.parts.length) {
          cy += pc.head ? partsGap : 0;
          cy += drawPartsTable(ctx, cy, pc.parts, pc.head, out) + 4;
        }
        if (pc.photos) {
          cy += PH.gap;
          sectionLabel(ctx, cy, "images", PHOTO_TITLE);
          cy += PH.titleH;
          drawPhotoRow(ctx, cy, rows[0], g, out);
        }
      },
    });
  });

  // ---- 2. further photo rows ----
  const bar = siteBarLines(site.name + " (تابع)", site.faults.length);
  const photoCont = () => ({
    h: bar.h + PH.contLabelH, mt: 0,
    draw(ctx, y) {
      siteBar(ctx, y, bar.h, site.name + " (تابع)", bar.lines, site.faults.length);
      cardFrame(ctx, y + bar.h, PH.contLabelH, false, false);
      sectionLabel(ctx, y + bar.h + 12, "images", PHOTO_TITLE + " (تابع)");
    },
  });
  rows.slice(1).forEach((row) => {
    const final = ++bi === nBlocks;
    const h = g.h + PH.padB;
    blocks.push({
      h, mt: 0, contHeader: photoCont,
      draw(ctx, y, out, at) {
        cardFrame(ctx, y, h, final || at.pageEnd, final && isLastInSite);
        drawPhotoRow(ctx, y, row, g, out);
      },
    });
  });
  return blocks;
}

// ---- spare parts inside a fault card ----
// Columns: نوع القطعة · التوصيف · العدد · صورة (small whole thumbnails, not cropped).
const PARTS_TITLE = "قطع الغيار";
// name 11.7 px; التوصيف and العدد larger (13 px, العدد bold), centred; square thumbnails.
const PT = { size: 11.7, big: 13, lh: 17, lhBig: 19, labH: 24, headH: 25, thumb: 64, tgap: 6, tcols: 2 };
function partsCols() {
  const W = CW - 28;
  const photoW = PT.tcols * PT.thumb + (PT.tcols - 1) * PT.tgap + 16;
  return [
    { label: "نوع القطعة", w: 150 },
    { label: "التوصيف", w: W - 150 - 110 - photoW },
    { label: "العدد", w: 110 },
    { label: "صورة", w: photoW },
  ];
}
function partRowLayout(p) {
  const cols = partsCols();
  const cells = [
    wrap(p.name, PT.size, true, cols[0].w - 16),
    wrap(p.details || "—", PT.big, false, cols[1].w - 16),
    wrap(p.qty || "—", PT.big, true, cols[2].w - 16),
  ];
  const textH = Math.max(cells[0].length * PT.lh, cells[1].length * PT.lhBig, cells[2].length * PT.lhBig) + 12;
  const prow = Math.ceil(p.photos.length / PT.tcols);
  const photoH = prow ? prow * PT.thumb + (prow - 1) * PT.tgap + 12 : 0;
  return { p, cells, h: Math.max(30, textH, photoH) };
}
function partsTableH(rows, withLabel) {
  return (withLabel ? PT.labH : 0) + PT.headH + rows.reduce((a, r) => a + r.h, 0);
}
// Draws the table (with its "قطع الغيار" label on the card's first piece); returns its height.
function drawPartsTable(ctx, y, rows, withLabel, out) {
  const xr = XR - 14, xl = XL + 14, W = xr - xl;
  const cols = partsCols();
  const cx = (i) => xr - cols.slice(0, i).reduce((a, c) => a + c.w, 0);
  const h = partsTableH(rows, withLabel);
  if (withLabel) {
    drawIcon(ctx, "gear", xr - 12, y + 5, 12, COL.blue);
    txt(ctx, PARTS_TITLE, xr - 17, y + 11, 11.3, COL.blue, true);
  }
  const ty = y + (withLabel ? PT.labH : 0), th = h - (ty - y);
  ctx.save();
  rrect(ctx, xl, ty, W, th, 6);
  ctx.clip();
  ctx.fillStyle = "#fff"; ctx.fillRect(xl, ty, W, th);
  ctx.fillStyle = COL.pale; ctx.fillRect(xl, ty, W, PT.headH);
  ctx.restore();
  cols.forEach((c, i) => txt(ctx, c.label, cx(i) - c.w / 2, ty + PT.headH / 2, 11, COL.navy, true, "center"));
  let ry = ty + PT.headH;
  rows.forEach((r) => {
    hline(ctx, xl, xr, ry, COL.line);
    // every cell is centred vertically; التوصيف and العدد also horizontally
    r.cells.forEach((lines, i) => {
      const size = i ? PT.big : PT.size, lh = i ? PT.lhBig : PT.lh;
      const top = ry + (r.h - lines.length * lh) / 2;
      lines.forEach((l, k) => {
        if (i === 0) txt(ctx, l, cx(0) - 8, top + lh / 2 + k * lh, size, COL.navy, true, "right", autoDir(l));
        else txt(ctx, l, cx(i) - cols[i].w / 2, top + lh / 2 + k * lh, size, i === 2 ? COL.navy : COL.ink, i === 2, "center", autoDir(l));
      });
    });
    // photos: square thumbnails, PT.tcols per line, centred in the cell
    const n = r.p.photos.length, prow = Math.ceil(n / PT.tcols);
    const blockH = prow * PT.thumb + (prow - 1) * PT.tgap;
    r.p.photos.forEach((ph, k) => {
      const col = k % PT.tcols, line = Math.floor(k / PT.tcols);
      const inLine = Math.min(PT.tcols, n - line * PT.tcols);
      const lineW = inLine * PT.thumb + (inLine - 1) * PT.tgap;
      const x = cx(3) - cols[3].w / 2 + lineW / 2 - (col + 1) * PT.thumb - col * PT.tgap;
      const py = ry + (r.h - blockH) / 2 + line * (PT.thumb + PT.tgap);
      fillRR(ctx, x, py, PT.thumb, PT.thumb, 4, COL.pale);
      out.photos.push({ id: ph.id, iw: ph.w, ih: ph.h, x, y: py, w: PT.thumb, h: PT.thumb, r: 4 });
    });
    ry += r.h;
  });
  // column separators make the photo cell clear
  for (let i = 1; i < cols.length; i++) vline(ctx, cx(i) + 0.5, ty + PT.headH, ty + th, COL.line);
  rrect(ctx, xl + 0.5, ty + 0.5, W - 1, th - 1, 6);
  ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.stroke();
  return h;
}

function signBlock(m) {
  const w = CW * 0.45;
  return {
    h: 36, mt: 30,
    draw(ctx, y) {
      if (m.preparedBy) {
        hline(ctx, XR - w, XR, y + 0.5, COL.line);
        txt(ctx, "إعداد: " + m.preparedBy, XR, y + 22, 12.7, COL.navy);
      }
      hline(ctx, XL, XL + w, y + 0.5, COL.line);
      txt(ctx, COMPANY_AR, XL + w, y + 22, 12.7, COL.navy);
    },
  };
}

function buildBlocks(m) {
  const blocks = [headerBlock(m), metaBlock(m), summaryBlock(m)];
  if (m.catCounts.length) blocks.push(catsBlock(m));
  if (!m.total) blocks.push(emptyBlock());
  m.sites.forEach((site) => {
    blocks.push(siteHeadBlock(site));
    const cont = () => siteContBlock(site);
    site.faults.forEach((f, i) => {
      f.dateShort = m.dateShort;
      blocks.push(...cardBlocks(site, f, i === site.faults.length - 1, cont));
    });
  });
  blocks.push(signBlock(m));
  return blocks;
}

// Place blocks on pages. Rules:
// - a block is never split (cards are already cut into blocks at the places
//   where a page break is allowed: between photo rows);
// - keepWithNext chains (site title -> start of its first card) move together;
// - a block landing at the top of a new page gets its continuation header
//   (site bar "(تابع)", plus "صور العطل (تابع)" for a photo row).
function paginate(blocks) {
  const pages = [[]];
  let y = TOP;
  const newPage = () => { pages.push([]); y = TOP; };
  const place = (b, atTop, afterCont = false) => {
    if (!atTop) y += b.mt;
    pages[pages.length - 1].push({ b, y, afterCont });
    y += b.h;
  };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    let need = (y === TOP ? 0 : b.mt) + b.h;
    for (let j = i; blocks[j].keepWithNext && j + 1 < blocks.length; j++) need += blocks[j + 1].mt + blocks[j + 1].h;
    if (y + need > BOTTOM && y > TOP) newPage();
    let afterCont = false;
    if (y === TOP && pages.length > 1 && b.contHeader) {
      place(b.contHeader(), true);
      afterCont = true;
    }
    place(b, y === TOP, afterCont);
  }
  return pages;
}

function drawFooter(ctx, pageNo, pageCount) {
  const y = PAGE.H - 32;
  txt(ctx, `${pageNo} / ${pageCount}`, (XL + XR) / 2, y, 9.5, COL.mut, false, "center", "ltr");
}

// Draws one page; photo placements are pushed into out.photos (CSS px).
function drawPage(ctx, page, pageNo, pageCount, out) {
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, PAGE.W, PAGE.H);
  page.forEach(({ b, y, afterCont }, i) => b.draw(ctx, y, out, { pageEnd: i === page.length - 1, top: afterCont }));
  drawFooter(ctx, pageNo, pageCount);
}

async function layoutReport(model) {
  await ensureAssets();
  return paginate(buildBlocks(model));
}

// Draw a photo cropped to fill its cell (centred), with rounded corners
// (preview only; the PDF embeds the original JPEG and clips it the same way).
async function drawPhotoOnCanvas(ctx, p) {
  const rec = await DB.getPhoto(p.id);
  if (!rec) return;
  let bmp;
  try { bmp = await createImageBitmap(rec.blob); } catch (e) { return; }
  const c = coverRect(bmp.width, bmp.height, p.w, p.h);
  ctx.save();
  rrect(ctx, p.x, p.y, p.w, p.h, Math.min(p.r, p.w / 2, p.h / 2));
  ctx.clip();
  ctx.drawImage(bmp, c.sx, c.sy, c.sw, c.sh, p.x, p.y, p.w, p.h);
  ctx.restore();
  bmp.close && bmp.close();
}

const nextFrame = () => new Promise((r) => setTimeout(r, 0));

// Preview: returns object URLs of JPEG page images.
async function renderPreview(model, onProgress) {
  const pages = await layoutReport(model);
  const scale = 1.6;
  const c = document.createElement("canvas");
  c.width = Math.round(PAGE.W * scale);
  c.height = Math.round(PAGE.H * scale);
  const ctx = c.getContext("2d");
  const urls = [];
  for (let i = 0; i < pages.length; i++) {
    onProgress && onProgress(i + 1, pages.length);
    await nextFrame();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const out = { photos: [] };
    drawPage(ctx, pages[i], i + 1, pages.length, out);
    for (const p of out.photos) await drawPhotoOnCanvas(ctx, p);
    const blob = await canvasToBlob(c, "image/jpeg", 0.85);
    urls.push(URL.createObjectURL(blob));
  }
  c.width = c.height = 0;
  return urls;
}

// PDF: page background rendered at ~200 dpi, photos embedded as their own
// JPEGs (no re-compression). One page in memory at a time.
async function renderPdf(model, onProgress) {
  const pages = await layoutReport(model);
  const scale = 200 / 96;
  const c = document.createElement("canvas");
  c.width = Math.round(PAGE.W * scale);
  c.height = Math.round(PAGE.H * scale);
  const ctx = c.getContext("2d");
  const pdf = new PdfWriter(PAGE.W, PAGE.H);
  for (let i = 0; i < pages.length; i++) {
    onProgress && onProgress(i + 1, pages.length);
    await nextFrame();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const out = { photos: [] };
    drawPage(ctx, pages[i], i + 1, pages.length, out);
    const bg = await canvasToBlob(c, "image/jpeg", 0.88);
    const photos = [];
    for (const p of out.photos) {
      const rec = await DB.getPhoto(p.id);
      if (rec) photos.push({ ...p, blob: rec.blob });
    }
    await pdf.addPage(bg, photos);
  }
  c.width = c.height = 0;
  return pdf.finish(model.title + " – " + model.date);
}
