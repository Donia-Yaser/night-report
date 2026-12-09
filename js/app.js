// App: screens, forms, settings. All data stays on this device.

let settings = Settings.load();
let draft = null;
let screen = "home";
let form = null; // fault being added/edited
let busy = false;
const thumbUrls = new Map();

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (n, cls) => iconSvg(n, cls);

// ---------------- persistence ----------------
async function saveDraft(changed = true) {
  if (changed) draft.changedAt = Date.now();
  try {
    await DB.putDraft(draft);
  } catch (e) {
    toast("تعذر الحفظ على الجهاز: " + (e && e.message ? e.message : e), 5000);
  }
}
function saveSettings() {
  try {
    Settings.save(settings);
  } catch (e) {
    toast("تعذر حفظ الإعدادات", 4000);
  }
}
let _editTimer = null;
// Keep the unsaved fault form in IndexedDB, so it survives the phone closing
// the page (e.g. Android reclaiming memory while the camera is open).
function flushEditing() {
  clearTimeout(_editTimer);
  if (!form) return Promise.resolve();
  draft.editing = JSON.parse(JSON.stringify(form));
  return saveDraft(false);
}
function persistEditing(now = false) {
  clearTimeout(_editTimer);
  if (now) return flushEditing();
  _editTimer = setTimeout(flushEditing, 250);
}
document.addEventListener("visibilitychange", () => { if (document.hidden && form) flushEditing(); });
window.addEventListener("pagehide", () => { if (form) flushEditing(); });

// ---------------- small UI helpers ----------------
let _toastT = null;
function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(_toastT);
  _toastT = setTimeout(() => (t.hidden = true), ms);
}

// Generic modal. buttons: [{label, value, cls}]. onOk(value, root) may return false to keep it open.
let modalOpen = 0;
function modal({ title = "", html = "", msg = "", buttons, onOpen, onClose }) {
  return new Promise((resolve) => {
    const bg = document.createElement("div");
    bg.className = "modal-bg";
    const btns = buttons || [{ label: "حسناً", value: true, cls: "primary" }];
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">
      ${title ? `<h3>${esc(title)}</h3>` : ""}
      ${msg ? `<p class="msg">${esc(msg)}</p>` : ""}
      <div class="m-body">${html}</div>
      <div class="btns">${btns.map((b, i) => `<button class="btn block ${b.cls || ""}" data-i="${i}">${b.label}</button>`).join("")}</div>
    </div>`;
    const done = (v) => {
      bg.remove();
      modalOpen--;
      resolve(v);
    };
    bg._cancel = () => done(null);
    bg.addEventListener("click", async (e) => {
      if (e.target === bg) return done(null);
      const b = e.target.closest("[data-i]");
      if (!b) return;
      const def = btns[+b.dataset.i];
      if (onClose) {
        const ok = await onClose(def.value, bg);
        if (ok === false) return;
      }
      done(def.value);
    });
    $("#toast").hidden = true;
    $("#modalRoot").appendChild(bg);
    modalOpen++;
    onOpen && onOpen(bg);
  });
}
function confirmBox(title, msg, okLabel = "نعم", danger = false) {
  return modal({
    title, msg,
    buttons: [
      { label: okLabel, value: true, cls: danger ? "danger solid" : "primary" },
      { label: "إلغاء", value: false },
    ],
  }).then((v) => v === true);
}
function alertBox(title, msg) {
  return modal({ title, msg });
}
function closeAllModals() {
  $$("#modalRoot .modal-bg").forEach((m) => m._cancel());
}

function showBusy(text, frac) {
  $("#busy").hidden = false;
  $("#busyText").textContent = text;
  $("#busyBar").style.width = Math.round((frac || 0) * 100) + "%";
}
function hideBusy() {
  $("#busy").hidden = true;
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------- navigation ----------------
// Each screen gets a history entry so the phone's Back button works.
function show(name) {
  screen = name;
  $$(".screen").forEach((s) => (s.hidden = s.id !== "scr-" + name));
  const back = $("#tbBack"), gear = $("#tbSettings");
  back.hidden = name === "home";
  gear.hidden = name !== "home";
  $("#tbTitle").textContent = name === "home" ? "تقرير المرور الليلي" : name === "settings" ? "الإعدادات" : form && form.id ? "تعديل عطل" : "إضافة عطل";
  if (name === "home") renderHome();
  if (name === "settings") renderSettings();
  if (name === "form") renderForm();
  window.scrollTo(0, 0);
}
function openScreen(name) {
  history.pushState({ s: name }, "");
  show(name);
}
let _skipFormGuard = false;
window.addEventListener("popstate", async (e) => {
  const target = (e.state && e.state.s) || "home";
  if (modalOpen) {
    closeAllModals();
    history.pushState({ s: screen }, "");
    return;
  }
  if (screen === "form" && target !== "form" && form && !_skipFormGuard) {
    if (form.dirty) {
      history.pushState({ s: "form" }, "");
      const ok = await confirmBox("تجاهل التغييرات؟", "لم يتم حفظ هذا العطل. هل تريد الخروج بدون حفظ؟", "خروج بدون حفظ", true);
      if (!ok) return;
      await cancelForm();
      _skipFormGuard = true;
      history.back();
      return;
    }
    await cancelForm();
  }
  _skipFormGuard = false;
  show(target);
});
$("#tbBack").addEventListener("click", () => history.back());
$("#tbSettings").addEventListener("click", () => openScreen("settings"));

// ---------------- home ----------------
function tagHtml(def) {
  return `<span class="tag" style="background:${def.bg};color:${def.fg}">${esc(def.label)}</span>`;
}
function pdfIsCurrent() {
  return draft.pdfAt && draft.pdfAt >= draft.changedAt;
}

function renderHome() {
  const el = $("#scr-home");
  const groups = groupFaults(settings, draft.faults);
  const total = draft.faults.length;
  const urgent = draft.faults.filter((f) => f.urgency === "high").length;
  const fixed = draft.faults.filter((f) => f.status === "done").length;
  let list = "";
  if (!total) {
    list = `<div class="card empty">${ic("clipboard")}<div><b>لا توجد أعطال مسجلة في هذه الوردية</b></div><div class="small">اضغط «إضافة عطل» لتسجيل أول عطل.</div></div>`;
  } else {
    list = groups.map((g) => {
      const r0 = resolveFault(settings, g.items[0]);
      return `<div class="site-group">
        <div class="site-h">${ic("pin")}<span>${esc(r0.siteName)}</span><span class="cnt">${arNum(g.items.length)} ${faultsWord(g.items.length)}</span></div>
        ${r0.siteDetails ? `<div class="site-d">${esc(r0.siteDetails)}</div>` : ""}
        ${g.items.map((f) => {
          const r = resolveFault(settings, f);
          return `<div class="fault" data-id="${esc(f.id)}">
            <button class="f-main" data-act="edit">
              <span class="num">${arNum(f._num)}</span>
              <span class="f-txt">
                <span class="f-cat">${ic(r.catIcon)} ${esc(r.catName)}</span>
                <span class="f-name">${esc(r.title)}</span>
                <span class="f-meta">${tagHtml(URGENCY[f.urgency] || URGENCY.mid)}${tagHtml(STATUS[f.status] || STATUS.open)}
                  <span class="m">${ic("clock")}<span class="lat">${esc(f.time)}</span></span>
                  <span class="m">${ic("camera")}${arNum((f.photos || []).length)}</span>
                  ${(f.parts || []).length ? `<span class="m">${ic("gear")}قطع غيار ${arNum(f.parts.length)}</span>` : ""}</span>
              </span>
            </button>
            <button class="icon-btn danger" data-act="del" aria-label="حذف">${ic("trash")}</button>
          </div>`;
        }).join("")}
      </div>`;
    }).join("");
  }
  el.innerHTML = `
    ${settings.demo ? `<div class="demo-banner">${ic("flask")}<span>بيانات تجريبية معروضة (غير حقيقية)</span><button class="btn sm" id="hClearDemo">مسح</button></div>` : ""}
    <div class="card">
      <div class="rh-title">${esc(settings.reportTitle)}</div>
      <div class="row2">
        <label class="field"><span>التاريخ</span><input type="date" id="hDate" value="${esc(draft.date)}"></label>
        <label class="field"><span>الوردية</span><input type="text" id="hShift" value="${esc(draft.shift)}"></label>
      </div>
      ${settings.preparedBy ? `<div class="prep">${ic("user")} إعداد: ${esc(settings.preparedBy)}</div>` : ""}
    </div>
    ${total ? `<div class="stats">
      <div class="stat"><b>${arNum(total)}</b><span>إجمالي الأعطال</span></div>
      <div class="stat"><b>${arNum(urgent)}</b><span>عاجلة</span></div>
      <div class="stat"><b>${arNum(fixed)}</b><span>تم الإصلاح</span></div>
      <div class="stat"><b>${arNum(total - fixed)}</b><span>مطلوب متابعة</span></div>
    </div>` : ""}
    ${list}
    <div class="actionbar"><div class="in">
      <button class="btn primary big block" id="hAdd">${ic("plus")} إضافة عطل</button>
      <div class="row3">
        <button class="btn" id="hPreview">${ic("eye")} معاينة</button>
        <button class="btn navy" id="hPdf">${ic("pdf")} تحميل PDF</button>
        <button class="btn" id="hNew">${ic("newfile")} تقرير جديد</button>
      </div>
    </div></div>`;

  $("#hDate").addEventListener("change", (e) => {
    if (!e.target.value) { e.target.value = draft.date; return; }
    draft.date = e.target.value;
    saveDraft();
  });
  $("#hShift").addEventListener("change", (e) => {
    draft.shift = e.target.value.trim();
    saveDraft();
  });
  $("#hAdd").addEventListener("click", () => startForm(null));
  $("#hPreview").addEventListener("click", openPreview);
  $("#hPdf").addEventListener("click", makePdf);
  $("#hNew").addEventListener("click", newReport);
  const cd = $("#hClearDemo");
  if (cd) cd.addEventListener("click", clearDemo);
  el.querySelectorAll(".fault").forEach((row) => {
    row.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]");
      if (!act) return;
      const f = draft.faults.find((x) => x.id === row.dataset.id);
      if (!f) return;
      if (act.dataset.act === "edit") startForm(f);
      else if (act.dataset.act === "del") {
        const r = resolveFault(settings, f);
        const ok = await confirmBox("حذف العطل", `سيتم حذف «${r.title}» وصوره (${arNum(faultPhotoIds(f).length)}). هل أنت متأكد؟`, "حذف", true);
        if (!ok) return;
        draft.faults = draft.faults.filter((x) => x.id !== f.id);
        await saveDraft();
        await DB.deletePhotos(faultPhotoIds(f));
        renderHome();
        toast("تم حذف العطل");
      }
    });
  });
  setBusyButtons();
}
function setBusyButtons() {
  ["#hPdf", "#hPreview", "#hNew", "#pvPdf"].forEach((s) => {
    const b = $(s);
    if (b) b.disabled = busy;
  });
}

async function newReport() {
  if (busy) return;
  const n = draft.faults.length;
  let msg = "سيتم حذف جميع الأعطال والصور من هذا التقرير. الإعدادات (المواقع والقوائم) تبقى كما هي.";
  if (n && !pdfIsCurrent()) msg = "لم يتم تحميل ملف PDF لهذا التقرير بعد آخر تعديل.\n\n" + msg;
  const v = await modal({
    title: "هل حفظت ملف التقرير؟",
    msg,
    buttons: [
      ...(n && !pdfIsCurrent() ? [{ label: ic("pdf") + " تحميل PDF أولاً", value: "pdf", cls: "navy" }] : []),
      { label: ic("newfile") + " بدء تقرير جديد", value: "new", cls: "danger solid" },
      { label: "إلغاء", value: null },
    ],
  });
  if (v === "pdf") return makePdf();
  if (v !== "new") return;
  await DB.clearPhotos();
  draft = newDraft(settings);
  await saveDraft(false);
  renderHome();
  toast("تم بدء تقرير جديد");
}

// ---------------- PDF + preview ----------------
function pdfName() {
  return `تقرير-المرور-الليلي-${draft.date}.pdf`;
}
async function makePdf() {
  if (busy) return;
  busy = true;
  setBusyButtons();
  showBusy("جارٍ تجهيز التقرير…", 0);
  try {
    const model = buildModel(settings, draft);
    const blob = await renderPdf(model, (i, n) => showBusy(`جارٍ إنشاء الصفحة ${arNum(i)} من ${arNum(n)}`, (i - 0.5) / n));
    showBusy("اكتمل ✓", 1);
    const name = pdfName();
    draft.pdfAt = Date.now();
    await saveDraft(false);
    hideBusy();
    downloadBlob(blob, name);
    toast("تم حفظ التقرير في التنزيلات ✓", 4000);
  } catch (e) {
    console.error(e);
    hideBusy();
    alertBox("تعذر إنشاء الملف", "حدث خطأ أثناء إنشاء ملف PDF. حاول مرة أخرى.\n" + (e && e.message ? e.message : ""));
  } finally {
    busy = false;
    setBusyButtons();
  }
}
let previewUrls = [];
async function openPreview() {
  if (busy) return;
  busy = true;
  setBusyButtons();
  showBusy("جارٍ تجهيز المعاينة…", 0);
  try {
    const model = buildModel(settings, draft);
    previewUrls = await renderPreview(model, (i, n) => showBusy(`جارٍ تجهيز الصفحة ${arNum(i)} من ${arNum(n)}`, (i - 0.5) / n));
    $("#pvPages").innerHTML = previewUrls.map((u, i) => `<img src="${u}" alt="صفحة ${i + 1}">`).join("");
    $("#pvInfo").textContent = `${arNum(previewUrls.length)} ${previewUrls.length === 1 ? "صفحة" : previewUrls.length <= 10 ? "صفحات" : "صفحة"}`;
    $("#preview").hidden = false;
    history.pushState({ s: screen, pv: 1 }, "");
  } catch (e) {
    console.error(e);
    alertBox("تعذرت المعاينة", String(e && e.message ? e.message : e));
  } finally {
    hideBusy();
    busy = false;
    setBusyButtons();
  }
}
function closePreview() {
  $("#preview").hidden = true;
  $("#pvPages").innerHTML = "";
  previewUrls.forEach((u) => URL.revokeObjectURL(u));
  previewUrls = [];
}
window.addEventListener("popstate", () => {
  if (!$("#preview").hidden) closePreview();
});
$("#pvClose").innerHTML = ic("close") + " إغلاق";
$("#pvPdf").innerHTML = ic("pdf") + " تحميل PDF";
$("#pvClose").addEventListener("click", () => history.back());
$("#pvPdf").addEventListener("click", async () => {
  history.back();
  setTimeout(makePdf, 50);
});

// ---------------- fault form ----------------
function siteById(id) { return settings.sites.find((s) => s.id === id); }
function catById(id) { return settings.categories.find((c) => c.id === id); }
function allowedCats(site) {
  if (!site || !site.allowed) return settings.categories;
  return settings.categories.filter((c) => c.id in site.allowed.cats);
}
function allowedFaults(site, cat) {
  if (!cat) return [];
  const lim = site && site.allowed && site.allowed.cats[cat.id];
  return Array.isArray(lim) ? cat.faults.filter((f) => lim.includes(f.id)) : cat.faults;
}

function startForm(f) {
  if (f) {
    form = {
      id: f.id, siteId: f.siteId, catId: f.catId, faultId: f.faultId, otherText: f.otherText || "",
      breakerType: f.breakerType || "", rating: f.rating || "", place: f.place || "",
      urgency: f.urgency, status: f.status, time: f.time || nowTime(), note: f.note || "",
      photos: (f.photos || []).slice(), added: [], removed: [], dirty: false,
      parts: (f.parts || []).map(formPart),
      showParts: false,
      snap: { siteName: f.siteName, catName: f.catName, faultName: f.faultName },
    };
  } else {
    const site = settings.sites.length === 1 ? settings.sites[0].id : (draft.faults.length ? draft.faults[draft.faults.length - 1].siteId : "");
    form = {
      id: null, siteId: siteById(site) ? site : "", catId: "", faultId: "", otherText: "", breakerType: "", rating: "",
      place: "", urgency: "", status: "", time: nowTime(), note: "", photos: [], added: [], removed: [], dirty: false, snap: {},
      parts: [], showParts: false,
    };
  }
  openScreen("form");
  persistEditing(true);
}

async function cancelForm() {
  if (!form) return;
  await DB.deletePhotos(form.added);
  form = null;
  draft.editing = null;
  await saveDraft(false);
  freeThumbs();
}
function freeThumbs() {
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls.clear();
}

function options(list, selected, placeholder, extra = "") {
  return `<option value="">${esc(placeholder)}</option>` +
    list.map((o) => `<option value="${esc(o.id)}" ${o.id === selected ? "selected" : ""}>${esc(o.name)}</option>`).join("") + extra;
}

// ---- spare parts in the form ----
// Each part is a small card: نوع القطعة (picked from the saved list, like
// sites), التوصيف (free text, the part's saved descriptions are offered as
// typing suggestions), العدد / الكمية (free text, e.g. "25 متر"), and photos.
// A row: {partId, name, details, qty, photos}; name is a copy, used if the
// part is later deleted from the list.
const MAX_PARTS = 20;
const KEEP = "__keep"; // select value for a part no longer in the list
const emptyPart = () => ({ partId: "", name: "", details: "", qty: "", photos: [] });
const partHasData = (p) => !!(String(p.name || "").trim() || String(p.details || "").trim() || String(p.qty || "").trim() || (p.photos || []).length);
function partsVisible() {
  return form.status === "parts" || form.showParts || form.parts.some(partHasData);
}
function partById(id) { return id ? settings.parts.find((x) => x.id === id) : null; }
function partByName(name) { const n = String(name || "").trim(); return settings.parts.find((x) => x.name === n); }
const dlOptions = (arr) => arr.map((v) => `<option value="${esc(v)}"></option>`).join("");
// Row from a saved fault (or an older form): link it to the list by id, or by
// name. Old rows (1.1.0) get their unit joined onto the quantity.
function formPart(p) {
  const m = migratePart(p);
  const sp = partById(m.partId) || partByName(m.name);
  return { ...m, partId: sp ? sp.id : "", name: sp ? sp.name : m.name };
}
const thumbHtml = (p) => `<div class="thumb" data-id="${esc(p.id)}"><img alt=""><button type="button" aria-label="إزالة الصورة">${ic("close")}</button></div>`;
function partRowHtml(p, i) {
  const sp = partById(p.partId);
  const stale = !sp && p.name ? `<option value="${KEEP}" selected>${esc(p.name)}</option>` : "";
  const pick = settings.parts.length || stale
    ? `<select data-k="partId">${options(settings.parts, sp ? sp.id : "", "اختر القطعة", stale)}</select>`
    : `<div class="parts-empty">لا توجد قطع غيار بعد. اضغط + إضافة قطعة جديدة</div>`;
  const dets = sp ? sp.details : [];
  const full = p.photos.length >= PART_PHOTOS_MAX;
  return `<div class="part-row" data-i="${i}">
    <div class="part-head"><span>القطعة ${arNum(i + 1)}</span>
      <button type="button" class="icon-btn danger" data-act="pdel" aria-label="حذف القطعة">${ic("trash")}</button></div>
    <div class="field pf-name"><span>نوع القطعة</span>${pick}
      <button type="button" class="inline-link" data-act="pnew">${ic("plus")} إضافة قطعة جديدة</button></div>
    <label class="field"><span>التوصيف <span class="opt">(اختياري)</span></span>
      <input type="text" dir="auto" data-k="details" list="dlPD${i}" maxlength="100" autocomplete="off" value="${esc(p.details)}" placeholder="مثال: 4×16 مم² نحاس XLPE"></label>
    <datalist id="dlPD${i}">${dlOptions(dets)}</datalist>
    <label class="field"><span>العدد / الكمية <span class="opt">(اختياري)</span></span>
      <input type="text" dir="auto" data-k="qty" maxlength="30" autocomplete="off" value="${esc(p.qty)}" placeholder="مثال: 25 متر"></label>
    <div class="field pf-photo"><span>صورة <span class="opt">(اختياري)</span></span>
      ${full ? "" : `<div class="photo-btns">
        <button type="button" class="btn" data-act="pcam">${ic("camera")} الكاميرا</button>
        <button type="button" class="btn" data-act="pgal">${ic("images")} المعرض</button>
      </div>`}
      <div class="photo-status" hidden></div>
      <div class="thumbs">${p.photos.map(thumbHtml).join("")}</div>
    </div>
  </div>`;
}
// Put a part into a row.
function setRowPart(row, sp) {
  row.partId = sp ? sp.id : "";
  row.name = sp ? sp.name : "";
}
// After saving a fault: remember each part's description (newest first).
function rememberParts(parts) {
  let changed = false;
  parts.forEach((p) => {
    const sp = partById(p.partId);
    if (!sp) return;
    if (p.details) { sp.details = [p.details, ...sp.details.filter((d) => d !== p.details)].slice(0, PART_DETAILS_MAX); changed = true; }
  });
  if (changed) saveSettings();
}
// "+ إضافة قطعة جديدة": type a name, it is added to the saved list. Returns the part.
async function newPartDialog() {
  let made = null;
  await modal({
    title: "إضافة قطعة جديدة",
    html: `<label class="field"><span>اسم القطعة</span><input type="text" id="mPart" dir="auto" maxlength="60" placeholder="مثال: كابل"></label>
      <div class="note-line">تُحفظ في قائمة قطع الغيار، وتجدها في الإعدادات.</div>`,
    buttons: [{ label: "حفظ", value: true, cls: "primary" }, { label: "إلغاء", value: false }],
    onOpen: (root) => setTimeout(() => $("#mPart", root).focus(), 50),
    onClose: (val, root) => {
      if (!val) return true;
      const name = $("#mPart", root).value.trim();
      if (!name) { $("#mPart", root).closest(".field").classList.add("err"); return false; }
      made = partByName(name); // already in the list: just pick it
      if (!made) {
        made = { id: uid("p"), name, details: [] };
        settings.parts.push(made);
        saveSettings();
      }
      return true;
    },
  });
  return made;
}
function focusPart(i) {
  const inp = $(`.part-row[data-i="${i}"] [data-k="partId"]`) || $(`.part-row[data-i="${i}"] [data-act="pnew"]`);
  if (!inp) return;
  inp.focus();
  inp.scrollIntoView({ block: "center" });
}

function renderForm() {
  const el = $("#scr-form");
  if (!form) { el.innerHTML = ""; return; }
  if (!Array.isArray(form.parts)) form.parts = []; // form restored from an older version
  // rows from an older version (no partId, or a separate unit, or no photos)
  form.parts.forEach((p) => { if (p.partId === undefined || p.unit !== undefined || !Array.isArray(p.photos)) { const m = formPart(p); delete p.unit; Object.assign(p, m); } });
  const showParts = partsVisible();
  if (showParts && !form.parts.length) form.parts.push(emptyPart());
  const site = siteById(form.siteId);
  const cats = allowedCats(site);
  const cat = catById(form.catId);
  const faults = allowedFaults(site, cat);
  const ft = cat && cat.faults.find((x) => x.id === form.faultId);
  const isBreaker = ft ? ft.isBreaker : false;

  // keep stale selections visible (item deleted from settings since)
  let siteExtra = "", catExtra = "", faultExtra = "";
  if (form.siteId && !site) siteExtra = `<option value="${esc(form.siteId)}" selected>${esc(form.snap.siteName || "موقع محذوف")}</option>`;
  if (form.catId && !cats.find((c) => c.id === form.catId)) catExtra = `<option value="${esc(form.catId)}" selected>${esc(cat ? cat.name : form.snap.catName || "فئة محذوفة")}</option>`;
  if (form.faultId && form.faultId !== "other" && !faults.find((x) => x.id === form.faultId))
    faultExtra = `<option value="${esc(form.faultId)}" selected>${esc(ft ? ft.name : form.snap.faultName || "عطل محذوف")}</option>`;

  const choice = (group, key, def) => `<button type="button" class="choice" data-g="${group}" data-v="${key}" aria-pressed="${form[group] === key}" style="--fg:${def.fg};--bg-on:${def.bg}">${esc(def.label)}</button>`;
  const chip = (group, v, label) => `<button type="button" class="choice" data-g="${group}" data-v="${esc(v)}" aria-pressed="${form[group] === v}"><span class="lat">${esc(label)}</span></button>`;

  el.innerHTML = `
    <div class="card">
      <label class="field" id="fSiteF"><span>الموقع</span>
        <select id="fSite">${options(settings.sites, form.siteId, settings.sites.length ? "اختر الموقع" : "لا توجد مواقع بعد", siteExtra)}</select>
      </label>
      ${settings.sites.length ? "" : `<div class="note-line">أضف موقعك الأول:</div>`}
      <button type="button" class="inline-link" id="fAddSite">${ic("plus")} موقع جديد</button>

      <label class="field" id="fCatF" style="margin-top:8px"><span>الفئة</span>
        <select id="fCat">${options(cats, form.catId, "اختر الفئة", catExtra)}</select>
      </label>
      <label class="field" id="fFaultF"><span>العطل</span>
        <select id="fFault" ${cat || form.catId ? "" : "disabled"}>${options(faults, form.faultId, cat ? "اختر العطل" : "اختر الفئة أولاً", faultExtra + (form.catId ? `<option value="other" ${form.faultId === "other" ? "selected" : ""}>أخرى…</option>` : ""))}</select>
      </label>
      ${form.faultId === "other" ? `<label class="field" id="fOtherF"><span>اكتب العطل</span><input type="text" id="fOther" maxlength="80" value="${esc(form.otherText)}" placeholder="وصف قصير للعطل"></label>` : ""}
      ${isBreaker ? `<div class="breaker-box">
        <div class="lbl">نوع القاطع</div>
        <div class="choices chips">${settings.breakerTypes.map((t) => chip("breakerType", t, t)).join("")}</div>
        <div class="lbl" style="margin-top:12px">القدرة (A)</div>
        <div class="choices chips">${settings.breakerRatings.map((r) => chip("rating", r, r + " A")).join("")}</div>
      </div>` : ""}
      <label class="field"><span>تفصيل المكان <span class="opt">(اختياري، مثال: عمود رقم ١٤)</span></span>
        <input type="text" id="fPlace" maxlength="60" value="${esc(form.place)}"></label>
    </div>

    <div class="card">
      <div class="lbl">الأولوية</div>
      <div class="choices c3" id="fUrg">${["high", "mid", "low"].map((k) => choice("urgency", k, URGENCY[k])).join("")}</div>
      <div class="lbl" style="margin-top:14px">الحالة</div>
      <div class="choices c2" id="fStat">${["done", "open", "parts", "rep"].map((k) => choice("status", k, STATUS[k])).join("")}</div>
      ${showParts ? "" : `<button type="button" class="inline-link" id="fShowParts" style="margin-top:8px">${ic("plus")} قطع غيار</button>`}
    </div>

    ${showParts ? `<div class="card" id="fPartsCard">
      <div class="lbl">${ic("gear")} قطع الغيار</div>
      <div id="fParts">${form.parts.map(partRowHtml).join("")}</div>
      ${form.parts.length < MAX_PARTS ? `<button type="button" class="btn block" id="fPartAdd">${ic("plus")} إضافة قطعة</button>` : ""}
    </div>` : ""}

    <div class="card">
      <label class="field"><span>الوقت</span><input type="time" id="fTime" value="${esc(form.time)}"></label>
      <label class="field" style="margin-bottom:0"><span>ملاحظة <span class="opt">(اختياري)</span></span>
        <textarea id="fNote" maxlength="400" rows="2">${esc(form.note)}</textarea></label>
    </div>

    <div class="card">
      <div class="lbl">الصور <span class="opt">(${arNum(form.photos.length)})</span></div>
      <div class="photo-btns">
        <button type="button" class="btn" id="fCam">${ic("camera")} الكاميرا</button>
        <button type="button" class="btn" id="fGal">${ic("images")} المعرض</button>
      </div>
      <div class="photo-status" id="fPhStatus" hidden></div>
      <div class="thumbs" id="fThumbs">${form.photos.map(thumbHtml).join("")}</div>
    </div>

    <div class="actionbar"><div class="in">
      <button class="btn primary big block" id="fSave">${ic("save")} حفظ العطل</button>
    </div></div>`;

  loadThumbs();
  const set = (k, v) => { form[k] = v; form.dirty = true; persistEditing(); };

  $("#fSite").addEventListener("change", (e) => {
    set("siteId", e.target.value);
    const s = siteById(form.siteId);
    const c = catById(form.catId);
    if (c && !allowedCats(s).includes(c)) { form.catId = ""; form.faultId = ""; }
    else if (c && form.faultId !== "other" && !allowedFaults(s, c).find((x) => x.id === form.faultId)) form.faultId = "";
    renderForm();
  });
  $("#fCat").addEventListener("change", (e) => { set("catId", e.target.value); form.faultId = ""; renderForm(); });
  $("#fFault").addEventListener("change", (e) => {
    set("faultId", e.target.value);
    renderForm();
    if (form.faultId === "other") $("#fOther").focus();
  });
  const other = $("#fOther");
  if (other) other.addEventListener("input", (e) => set("otherText", e.target.value));
  $("#fPlace").addEventListener("input", (e) => set("place", e.target.value));
  $("#fTime").addEventListener("change", (e) => set("time", e.target.value));
  $("#fNote").addEventListener("input", (e) => set("note", e.target.value));
  el.querySelectorAll(".choice[data-g]").forEach((b) => b.addEventListener("click", () => {
    const g = b.dataset.g;
    const v = form[g] === b.dataset.v && (g === "breakerType" || g === "rating") ? "" : b.dataset.v;
    const partsBefore = partsVisible();
    set(g, v);
    el.querySelectorAll(`.choice[data-g="${g}"]`).forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.v === form[g])));
    b.closest(".choices").classList.remove("err");
    if (partsVisible() !== partsBefore) renderForm(); // "يحتاج قطع غيار" opens the spare-parts section
  }));
  const showP = $("#fShowParts");
  if (showP) showP.addEventListener("click", () => {
    form.showParts = true;
    renderForm();
    focusPart(0);
  });
  const pw = $("#fParts");
  if (pw) {
    pw.addEventListener("input", (e) => {
      const inp = e.target.closest("input[data-k]");
      if (!inp) return;
      const rowEl = inp.closest(".part-row");
      const row = form.parts[+rowEl.dataset.i];
      row[inp.dataset.k] = inp.value;
      form.dirty = true;
      persistEditing();
    });
    // picking a part from the list: its saved descriptions become typing suggestions
    pw.addEventListener("change", (e) => {
      const sel = e.target.closest('select[data-k="partId"]');
      if (!sel || sel.value === KEEP) return;
      setRowPart(form.parts[+sel.closest(".part-row").dataset.i], partById(sel.value));
      form.dirty = true;
      persistEditing(true);
      renderForm();
    });
    pw.addEventListener("click", async (e) => {
      const th = e.target.closest(".thumb button");
      const b = th || e.target.closest("[data-act]");
      if (!b) return;
      const rowEl = b.closest(".part-row");
      const i = +rowEl.dataset.i;
      const row = form.parts[i];
      if (th) { // remove a part photo
        dropPhotos([th.closest(".thumb").dataset.id]);
        row.photos = row.photos.filter((p) => p.id !== th.closest(".thumb").dataset.id);
      } else if (b.dataset.act === "pcam" || b.dataset.act === "pgal") {
        photoTarget = row;
        $(b.dataset.act === "pcam" ? "#inCamera" : "#inGallery").click();
        return;
      } else if (b.dataset.act === "pdel") {
        dropPhotos(row.photos.map((p) => p.id));
        form.parts.splice(i, 1);
      } else if (b.dataset.act === "pnew") {
        const sp = await newPartDialog();
        if (!sp || !form) return;
        setRowPart(form.parts[i], sp);
      } else return;
      form.dirty = true;
      persistEditing(true);
      renderForm();
    });
  }
  const pAdd = $("#fPartAdd");
  if (pAdd) pAdd.addEventListener("click", () => {
    form.parts.push(emptyPart());
    form.dirty = true;
    persistEditing(true);
    renderForm();
    focusPart(form.parts.length - 1);
  });
  $("#fAddSite").addEventListener("click", async () => {
    const s = await editSite(null);
    if (s) { set("siteId", s.id); renderForm(); }
  });
  $("#fCam").addEventListener("click", () => { photoTarget = null; $("#inCamera").click(); });
  $("#fGal").addEventListener("click", () => { photoTarget = null; $("#inGallery").click(); });
  $("#fThumbs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const id = b.closest(".thumb").dataset.id;
    form.photos = form.photos.filter((p) => p.id !== id);
    dropPhotos([id]);
    form.dirty = true;
    persistEditing(true);
    renderForm();
  });
  $("#fSave").addEventListener("click", saveForm);
}

async function loadThumbs() {
  for (const t of $$("#scr-form .thumb")) {
    const id = t.dataset.id;
    let url = thumbUrls.get(id);
    if (!url) {
      const rec = await DB.getPhoto(id);
      if (!rec) continue;
      url = URL.createObjectURL(rec.blob);
      thumbUrls.set(id, url);
    }
    const img = t.querySelector("img");
    if (img) img.src = url;
  }
}

// Photos removed in the form: new ones are deleted now, saved ones when the
// fault is saved (so "cancel" can still bring them back).
function dropPhotos(ids) {
  ids.forEach((id) => {
    if (form.added.includes(id)) { form.added = form.added.filter((x) => x !== id); DB.deletePhotos([id]); }
    else form.removed.push(id);
  });
}
// Which photo list the camera/gallery pick goes to: null = the fault's photos,
// or a spare-part row.
let photoTarget = null;
async function addPhotos(files, row = null) {
  if (!form || !files.length) return;
  if (row) {
    const room = PART_PHOTOS_MAX - row.photos.length;
    if (files.length > room) toast(`الحد الأقصى ${arNum(PART_PHOTOS_MAX)} صور لكل قطعة`, 3000);
    files = files.slice(0, Math.max(0, room));
    if (!files.length) return;
  }
  requestPersistence();
  const status = () => (row ? $(`.part-row[data-i="${form.parts.indexOf(row)}"] .photo-status`) : $("#fPhStatus"));
  for (let i = 0; i < files.length; i++) {
    const st = status();
    if (st) { st.hidden = false; st.textContent = `جارٍ تجهيز الصور ${arNum(i + 1)} من ${arNum(files.length)}…`; }
    try {
      const p = await compressPhoto(files[i]);
      await DB.putPhoto(p);
      // the form was closed, or the part card deleted, while compressing
      if (!form || (row && !form.parts.includes(row))) { await DB.deletePhotos([p.id]); return; }
      (row ? row.photos : form.photos).push({ id: p.id, w: p.w, h: p.h });
      form.added.push(p.id);
      form.dirty = true;
      await persistEditing(true);
    } catch (e) {
      console.error(e);
      toast("تعذر قراءة إحدى الصور", 3000);
    }
  }
  if (screen === "form") renderForm();
}
["#inCamera", "#inGallery"].forEach((s) => $(s).addEventListener("change", (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  const row = photoTarget;
  photoTarget = null;
  addPhotos(files, row);
}));

async function saveForm() {
  const errs = [];
  const mark = (sel) => { const n = $(sel); if (n) n.classList.add("err"); };
  if (!form.siteId) { errs.push("الموقع"); mark("#fSiteF"); }
  if (!form.catId) { errs.push("الفئة"); mark("#fCatF"); }
  if (!form.faultId) { errs.push("العطل"); mark("#fFaultF"); }
  if (form.faultId === "other" && !form.otherText.trim()) { errs.push("وصف العطل"); mark("#fOtherF"); }
  if (!form.urgency) { errs.push("الأولوية"); mark("#fUrg"); }
  if (!form.status) { errs.push("الحالة"); mark("#fStat"); }
  if (errs.length) { toast("اختر: " + errs.join("، "), 3500); return; }
  const noName = (form.parts || []).map((p, i) => (!String(p.name).trim() && partHasData(p) ? i : -1)).filter((i) => i >= 0);
  if (noName.length) {
    noName.forEach((i) => mark(`.part-row[data-i="${i}"] .pf-name`));
    focusPart(noName[0]);
    toast("اختر نوع القطعة، أو احذف القطعة", 3500);
    return;
  }

  const site = siteById(form.siteId);
  const cat = catById(form.catId);
  const ft = cat && form.faultId !== "other" ? cat.faults.find((x) => x.id === form.faultId) : null;
  const old = form.id ? draft.faults.find((x) => x.id === form.id) : null;
  const isBreaker = ft ? ft.isBreaker : old ? !!old.isBreaker : false;
  const f = {
    id: form.id || uid("f"),
    siteId: form.siteId, siteName: site ? site.name : form.snap.siteName || "", siteDetails: site ? site.details : old ? old.siteDetails : "",
    catId: form.catId, catName: cat ? cat.name : form.snap.catName || "", catIcon: cat ? cat.icon : old ? old.catIcon : "tag",
    faultId: form.faultId, faultName: ft ? ft.name : form.faultId === "other" ? form.otherText.trim() : form.snap.faultName || "",
    otherText: form.faultId === "other" ? form.otherText.trim() : "",
    isBreaker, breakerType: isBreaker ? form.breakerType : "", rating: isBreaker ? form.rating : "",
    place: form.place.trim(), urgency: form.urgency, status: form.status, time: form.time, note: form.note.trim(),
    photos: form.photos.slice(), parts: cleanParts(form.parts.map((p) => {
      const sp = partById(p.partId);
      return sp ? { ...p, name: sp.name } : { ...p, partId: "" };
    })), createdAt: old ? old.createdAt : Date.now(),
  };
  rememberParts(f.parts);
  if (old) draft.faults[draft.faults.indexOf(old)] = f;
  else draft.faults.push(f);
  const removed = form.removed.slice();
  form = null;
  draft.editing = null;
  await saveDraft();
  await DB.deletePhotos(removed);
  freeThumbs();
  _skipFormGuard = true;
  history.back();
  toast("تم حفظ العطل ✓");
}

// ---------------- settings ----------------
function renderSettings() {
  const el = $("#scr-settings");
  el.innerHTML = `
    <div class="card">
      <h2 class="sec-title">${ic("pdf")} بيانات التقرير</h2>
      <label class="field"><span>عنوان التقرير</span><input type="text" id="sTitle" value="${esc(settings.reportTitle)}"></label>
      <label class="field"><span>إعداد (الاسم في التقرير) <span class="opt">(اتركه فارغاً لإخفائه)</span></span><input type="text" id="sPrep" value="${esc(settings.preparedBy)}"></label>
      <label class="field" style="margin-bottom:0"><span>الوردية الافتراضية</span><input type="text" id="sShift" value="${esc(settings.defaultShift)}"></label>
    </div>

    <div class="card">
      <h2 class="sec-title">${ic("pin")} المواقع</h2>
      <div id="sSites">${settings.sites.length ? settings.sites.map((s) => `
        <div class="list-row" data-id="${esc(s.id)}">
          <div class="t"><b>${esc(s.name)}</b>${s.details ? `<small>${esc(s.details)}</small>` : ""}
            <small>${s.allowed ? "أعطال مخصصة لهذا الموقع" : "كل الفئات والأعطال"}</small></div>
          <button class="icon-btn" data-act="edit" aria-label="تعديل">${ic("pen")}</button>
          <button class="icon-btn danger" data-act="del" aria-label="حذف">${ic("trash")}</button>
        </div>`).join("") : `<div class="note-line">لا توجد مواقع بعد.</div>`}</div>
      <button class="btn block" id="sAddSite" style="margin-top:8px">${ic("plus")} إضافة موقع</button>
    </div>

    <div class="card">
      <h2 class="sec-title">${ic("bolt")} الفئات والأعطال</h2>
      <div id="sCats">${settings.categories.map((c) => `
        <details class="cat" data-id="${esc(c.id)}">
          <summary>${ic(c.icon)} <span>${esc(c.name)}</span> <span class="badge">${arNum(c.faults.length)}</span> ${ic("chev", "chev")}</summary>
          <div class="body">
            ${c.faults.map((f) => `<div class="list-row" data-fid="${esc(f.id)}">
              <div class="t"><b>${esc(f.name)}${f.isBreaker ? `<span class="badge">قاطع</span>` : ""}</b></div>
              <button class="icon-btn" data-act="fedit" aria-label="تعديل">${ic("pen")}</button>
              <button class="icon-btn danger" data-act="fdel" aria-label="حذف">${ic("trash")}</button>
            </div>`).join("")}
            <div class="btn-col" style="margin-top:8px">
              <button class="btn" data-act="fadd">${ic("plus")} إضافة عطل لهذه الفئة</button>
              <div class="row2">
                <button class="btn sm" data-act="cedit">${ic("pen")} تعديل الفئة</button>
                <button class="btn sm danger" data-act="cdel">${ic("trash")} حذف الفئة</button>
              </div>
            </div>
          </div>
        </details>`).join("")}</div>
      <button class="btn block" id="sAddCat">${ic("plus")} إضافة فئة</button>
    </div>

    <div class="card">
      <h2 class="sec-title">${ic("breaker")} أنواع القواطع</h2>
      <div class="chiplist" id="sTypes">${settings.breakerTypes.map((t, i) => `<span class="chip"><span class="lat">${esc(t)}</span><button data-i="${i}" aria-label="حذف">${ic("close")}</button></span>`).join("")}</div>
      <div class="add-row"><input type="text" id="sTypeIn" placeholder="نوع جديد"><button class="btn" id="sTypeAdd">${ic("plus")} إضافة</button></div>
      <h2 class="sec-title" style="margin-top:16px">${ic("bolt")} قدرات القواطع (A)</h2>
      <div class="chiplist" id="sRates">${settings.breakerRatings.map((t, i) => `<span class="chip"><span class="lat">${esc(t)} A</span><button data-i="${i}" aria-label="حذف">${ic("close")}</button></span>`).join("")}</div>
      <div class="add-row"><input type="number" inputmode="numeric" id="sRateIn" placeholder="مثال: 630"><button class="btn" id="sRateAdd">${ic("plus")} إضافة</button></div>
    </div>

    <div class="card">
      <h2 class="sec-title">${ic("gear")} قطع الغيار</h2>
      <div id="sParts">${settings.parts.length ? settings.parts.map((p) => `
        <div class="list-row" data-pid="${esc(p.id)}">
          <div class="t"><b dir="auto">${esc(p.name)}</b>
            <small>${p.details.length ? `توصيفات محفوظة: ${arNum(p.details.length)}` : "لا توجد توصيفات محفوظة"}</small></div>
          <button class="icon-btn" data-act="edit" aria-label="تعديل">${ic("pen")}</button>
          <button class="icon-btn danger" data-act="del" aria-label="حذف">${ic("trash")}</button>
        </div>`).join("") : `<div class="note-line">لا توجد قطع غيار بعد.</div>`}</div>
      <button class="btn block" id="sAddPart" style="margin-top:8px">${ic("plus")} إضافة قطعة</button>
    </div>

    <div class="card">
      <h2 class="sec-title">${ic("save")} النسخة الاحتياطية</h2>
      <div class="note-line">احفظ ملف النسخة في مكان آمن (مثلاً أرسله لنفسك على واتساب)، لاسترجاع المواقع والقوائم إذا تغير الهاتف أو مُسحت بيانات المتصفح.</div>
      <div class="btn-col">
        <button class="btn primary" id="sBackup">${ic("download")} حفظ نسخة احتياطية</button>
        <button class="btn" id="sRestore">${ic("upload")} استرجاع نسخة</button>
      </div>
    </div>

    <div class="card">
      <h2 class="sec-title">${ic("flask")} بيانات تجريبية</h2>
      <div class="note-line">لعرض الأداة في فيديو: ٣ مواقع و٧ أعطال وصور غير حقيقية. يستبدل تقرير اليوم، ويمكن مسحها لاحقاً لاستعادة مواقعك.</div>
      <div class="btn-col">
        <button class="btn" id="sDemo" ${settings.demo ? "disabled" : ""}>${ic("flask")} تحميل البيانات التجريبية</button>
        <button class="btn danger" id="sDemoClear" ${settings.demo ? "" : "disabled"}>${ic("trash")} مسح البيانات التجريبية</button>
      </div>
    </div>
    <div class="note-line" style="text-align:center">كل البيانات محفوظة على هذا الجهاز فقط ولا تُرسل لأي مكان.</div>
    <div class="note-line" style="text-align:center">الإصدار <b class="lat" id="sVersion">${esc(APP_VERSION)}</b></div>`;

  const bindText = (id, key) => $(id).addEventListener("change", (e) => {
    settings[key] = e.target.value.trim();
    if (key === "reportTitle" && !settings[key]) { settings[key] = defaultSettings().reportTitle; e.target.value = settings[key]; }
    saveSettings();
    toast("تم الحفظ");
  });
  bindText("#sTitle", "reportTitle");
  bindText("#sPrep", "preparedBy");
  bindText("#sShift", "defaultShift");

  $("#sAddSite").addEventListener("click", async () => { if (await editSite(null)) renderSettings(); });
  $("#sSites").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const s = siteById(b.closest(".list-row").dataset.id);
    if (b.dataset.act === "edit") { if (await editSite(s)) renderSettings(); }
    else if (await confirmBox("حذف الموقع", `حذف «${s.name}» من القائمة؟ الأعطال المسجلة اليوم لهذا الموقع تبقى في التقرير.`, "حذف", true)) {
      settings.sites = settings.sites.filter((x) => x !== s);
      saveSettings();
      renderSettings();
    }
  });

  $("#sCats").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const det = b.closest("details.cat");
    const c = catById(det.dataset.id);
    const act = b.dataset.act;
    const reopen = () => { renderSettings(); const d = $(`details.cat[data-id="${CSS.escape(c.id)}"]`); if (d) d.open = true; };
    if (act === "fadd") { if (await editFault(c, null)) reopen(); }
    else if (act === "fedit") { if (await editFault(c, c.faults.find((f) => f.id === b.closest(".list-row").dataset.fid))) reopen(); }
    else if (act === "fdel") {
      const f = c.faults.find((x) => x.id === b.closest(".list-row").dataset.fid);
      if (await confirmBox("حذف العطل من القائمة", `حذف «${f.name}»؟`, "حذف", true)) {
        c.faults = c.faults.filter((x) => x !== f);
        settings.sites.forEach((s) => { const l = s.allowed && s.allowed.cats[c.id]; if (Array.isArray(l)) s.allowed.cats[c.id] = l.filter((id) => id !== f.id); });
        saveSettings(); reopen();
      }
    } else if (act === "cedit") { if (await editCategory(c)) reopen(); }
    else if (act === "cdel") {
      if (await confirmBox("حذف الفئة", `حذف فئة «${c.name}» وكل أعطالها (${arNum(c.faults.length)}) من القوائم؟`, "حذف", true)) {
        settings.categories = settings.categories.filter((x) => x !== c);
        settings.sites.forEach((s) => { if (s.allowed) delete s.allowed.cats[c.id]; });
        saveSettings(); renderSettings();
      }
    }
  });
  $("#sAddCat").addEventListener("click", async () => { if (await editCategory(null)) renderSettings(); });

  const listEditor = (listKey, wrapSel, inSel, addSel, clean) => {
    $(wrapSel).addEventListener("click", (e) => {
      const b = e.target.closest("button[data-i]");
      if (!b) return;
      settings[listKey].splice(+b.dataset.i, 1);
      saveSettings(); renderSettings();
    });
    const add = () => {
      const v = clean($(inSel).value);
      if (!v) return;
      if (settings[listKey].includes(v)) { toast("موجود بالفعل"); return; }
      settings[listKey].push(v);
      if (listKey === "breakerRatings") settings[listKey].sort((a, b) => parseFloat(a) - parseFloat(b));
      saveSettings(); renderSettings();
    };
    $(addSel).addEventListener("click", add);
    $(inSel).addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
  };
  listEditor("breakerTypes", "#sTypes", "#sTypeIn", "#sTypeAdd", (v) => v.trim());
  listEditor("breakerRatings", "#sRates", "#sRateIn", "#sRateAdd", (v) => {
    const n = String(v).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).trim();
    return /^\d+(\.\d+)?$/.test(n) ? n : "";
  });

  $("#sAddPart").addEventListener("click", async () => { if (await newPartDialog()) renderSettings(); });
  $("#sParts").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const sp = partById(b.closest(".list-row").dataset.pid);
    if (!sp) return;
    if (b.dataset.act === "edit") { if (await editPart(sp)) renderSettings(); }
    else if (await confirmBox("حذف القطعة", `حذف «${sp.name}» وتفاصيلها المحفوظة من القائمة؟ القطع المسجلة في تقرير اليوم تبقى في التقرير.`, "حذف", true)) {
      settings.parts = settings.parts.filter((x) => x !== sp);
      saveSettings();
      renderSettings();
    }
  });

  $("#sBackup").addEventListener("click", backup);
  $("#sRestore").addEventListener("click", () => $("#inRestore").click());
  $("#sDemo").addEventListener("click", loadDemo);
  $("#sDemoClear").addEventListener("click", clearDemo);
}

// Site add/edit modal (with optional fault restrictions). Returns the site or null.
async function editSite(site) {
  const isNew = !site;
  const s = site ? JSON.parse(JSON.stringify(site)) : { id: uid("s"), name: "", details: "", allowed: null };
  const cats = settings.categories;
  const isOn = (c) => !s.allowed || c.id in s.allowed.cats;
  const fOn = (c, f) => !s.allowed || (c.id in s.allowed.cats && (!Array.isArray(s.allowed.cats[c.id]) || s.allowed.cats[c.id].includes(f.id)));
  const html = `
    <label class="field"><span>اسم الموقع</span><input type="text" id="mName" maxlength="80" value="${esc(s.name)}" placeholder="مثال: منطقة (أ) – الطريق الدائري"></label>
    <label class="field"><span>تفاصيل <span class="opt">(اختياري)</span></span><input type="text" id="mDet" maxlength="120" value="${esc(s.details)}" placeholder="مثال: أعمدة من ١ إلى ٤٠ · لوحة LP-03"></label>
    <label class="chk"><input type="checkbox" id="mAll" ${s.allowed ? "" : "checked"}> كل الفئات والأعطال تظهر لهذا الموقع</label>
    <div class="restrict" id="mRestrict" ${s.allowed ? "" : "hidden"}>
      <div class="note-line">اختر ما يظهر عند اختيار هذا الموقع:</div>
      ${cats.map((c) => `<label class="chk"><input type="checkbox" data-c="${esc(c.id)}" ${isOn(c) ? "checked" : ""}> <b>${esc(c.name)}</b></label>
        <div class="faults" data-for="${esc(c.id)}" ${isOn(c) ? "" : "hidden"}>${c.faults.map((f) => `<label class="chk"><input type="checkbox" data-f="${esc(f.id)}" ${fOn(c, f) ? "checked" : ""}> ${esc(f.name)}</label>`).join("")}</div>`).join("")}
    </div>`;
  const v = await modal({
    title: isNew ? "إضافة موقع" : "تعديل الموقع",
    html,
    buttons: [{ label: "حفظ", value: true, cls: "primary" }, { label: "إلغاء", value: false }],
    onOpen: (root) => {
      $("#mAll", root).addEventListener("change", (e) => ($("#mRestrict", root).hidden = e.target.checked));
      $$("[data-c]", root).forEach((cb) => cb.addEventListener("change", () => ($(`[data-for="${CSS.escape(cb.dataset.c)}"]`, root).hidden = !cb.checked)));
      if (isNew) setTimeout(() => $("#mName", root).focus(), 50);
    },
    onClose: (val, root) => {
      if (!val) return true;
      const name = $("#mName", root).value.trim();
      if (!name) { $("#mName", root).closest(".field").classList.add("err"); return false; }
      s.name = name;
      s.details = $("#mDet", root).value.trim();
      if ($("#mAll", root).checked) s.allowed = null;
      else {
        const allowed = { cats: {} };
        let everything = true;
        cats.forEach((c) => {
          if (!$(`[data-c="${CSS.escape(c.id)}"]`, root).checked) { everything = false; return; }
          const on = c.faults.filter((f) => $(`[data-for="${CSS.escape(c.id)}"] [data-f="${CSS.escape(f.id)}"]`, root).checked).map((f) => f.id);
          if (on.length === c.faults.length) allowed.cats[c.id] = null;
          else { allowed.cats[c.id] = on; everything = false; }
        });
        if (!Object.keys(allowed.cats).length) { toast("اختر فئة واحدة على الأقل"); return false; }
        s.allowed = everything ? null : allowed;
      }
      return true;
    },
  });
  if (!v) return null;
  if (isNew) settings.sites.push(s);
  else settings.sites[settings.sites.findIndex((x) => x.id === s.id)] = s;
  saveSettings();
  return s;
}

async function editFault(cat, f) {
  const v = await modal({
    title: f ? "تعديل العطل" : "إضافة عطل إلى «" + cat.name + "»",
    html: `<label class="field"><span>اسم العطل</span><input type="text" id="mF" maxlength="80" value="${esc(f ? f.name : "")}"></label>
      <label class="chk"><input type="checkbox" id="mB" ${f ? (f.isBreaker ? "checked" : "") : ""}> يتعلق بقاطع (يظهر اختيار النوع والقدرة)</label>`,
    buttons: [{ label: "حفظ", value: true, cls: "primary" }, { label: "إلغاء", value: false }],
    onOpen: (root) => {
      const inp = $("#mF", root);
      if (!f) inp.addEventListener("input", () => { if (inp.value.includes("قاطع")) $("#mB", root).checked = true; });
      setTimeout(() => inp.focus(), 50);
    },
    onClose: (val, root) => {
      if (!val) return true;
      const name = $("#mF", root).value.trim();
      if (!name) { $("#mF", root).closest(".field").classList.add("err"); return false; }
      if (f) { f.name = name; f.isBreaker = $("#mB", root).checked; }
      else {
        const nf = { id: uid("f"), name, isBreaker: $("#mB", root).checked };
        cat.faults.push(nf);
        settings.sites.forEach((s) => { const l = s.allowed && s.allowed.cats[cat.id]; if (Array.isArray(l)) l.push(nf.id); });
      }
      return true;
    },
  });
  if (v) saveSettings();
  return v;
}

// Rename a saved part and manage its saved descriptions (التوصيف).
async function editPart(sp) {
  let dets = sp.details.slice();
  const detHtml = () => dets.length
    ? dets.map((d, i) => `<span class="chip"><span dir="auto">${esc(d)}</span><button type="button" data-di="${i}" aria-label="حذف">${ic("close")}</button></span>`).join("")
    : `<span class="note-line">لا توجد توصيفات محفوظة.</span>`;
  const v = await modal({
    title: "تعديل القطعة",
    html: `<label class="field"><span>اسم القطعة</span><input type="text" id="mPart" dir="auto" maxlength="60" value="${esc(sp.name)}"></label>
      <div class="lbl">التوصيفات المحفوظة <span class="opt">(تظهر كاقتراحات عند الكتابة)</span></div>
      <div class="chiplist" id="mDets">${detHtml()}</div>
      <div class="add-row"><input type="text" id="mDetIn" dir="auto" maxlength="100" placeholder="توصيف جديد"><button type="button" class="btn" id="mDetAdd">${ic("plus")} إضافة</button></div>`,
    buttons: [{ label: "حفظ", value: true, cls: "primary" }, { label: "إلغاء", value: false }],
    onOpen: (root) => {
      const redraw = () => ($("#mDets", root).innerHTML = detHtml());
      $("#mDets", root).addEventListener("click", (e) => {
        const b = e.target.closest("[data-di]");
        if (!b) return;
        dets.splice(+b.dataset.di, 1);
        redraw();
      });
      const add = () => {
        const d = $("#mDetIn", root).value.trim();
        if (!d) return;
        dets = [d, ...dets.filter((x) => x !== d)].slice(0, PART_DETAILS_MAX);
        $("#mDetIn", root).value = "";
        redraw();
      };
      $("#mDetAdd", root).addEventListener("click", add);
      $("#mDetIn", root).addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    },
    onClose: (val, root) => {
      if (!val) return true;
      const name = $("#mPart", root).value.trim();
      if (!name) { $("#mPart", root).closest(".field").classList.add("err"); return false; }
      const dup = partByName(name);
      if (dup && dup !== sp) { toast("هذه القطعة موجودة بالفعل في القائمة"); return false; }
      sp.name = name;
      sp.details = dets;
      return true;
    },
  });
  if (v) saveSettings();
  return v;
}

const CAT_ICONS = ["panel", "plug", "bolt", "bulb", "lines", "breaker", "dot", "tag", "gear", "warn"];
async function editCategory(c) {
  let icon = c ? c.icon : "tag";
  const v = await modal({
    title: c ? "تعديل الفئة" : "إضافة فئة",
    html: `<label class="field"><span>اسم الفئة <span class="opt">(يظهر في التقرير)</span></span><input type="text" id="mC" maxlength="50" value="${esc(c ? c.name : "")}"></label>
      <div class="lbl">الأيقونة</div>
      <div class="icon-pick">${CAT_ICONS.map((n) => `<button type="button" class="choice" data-icon="${n}" aria-pressed="${n === icon}">${ic(n)}</button>`).join("")}</div>`,
    buttons: [{ label: "حفظ", value: true, cls: "primary" }, { label: "إلغاء", value: false }],
    onOpen: (root) => {
      root.querySelectorAll("[data-icon]").forEach((b) => b.addEventListener("click", () => {
        icon = b.dataset.icon;
        root.querySelectorAll("[data-icon]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      }));
    },
    onClose: (val, root) => {
      if (!val) return true;
      const name = $("#mC", root).value.trim();
      if (!name) { $("#mC", root).closest(".field").classList.add("err"); return false; }
      if (c) { c.name = name; c.icon = icon; }
      else {
        const nc = { id: uid("c"), name, icon, faults: [] };
        settings.categories.push(nc);
      }
      return true;
    },
  });
  if (v) saveSettings();
  return v;
}

// ---------------- backup / restore ----------------
function backup() {
  if (settings.demo) { alertBox("البيانات التجريبية مفعّلة", "امسح البيانات التجريبية أولاً، ثم احفظ النسخة الاحتياطية لمواقعك الحقيقية."); return; }
  const data = { app: "night-report", kind: "settings-backup", version: 1, exportedAt: new Date().toISOString(), settings };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const name = `نسخة-احتياطية-تقرير-المرور-${isoDate(new Date())}.json`;
  downloadBlob(blob, name);
  toast("تم حفظ النسخة الاحتياطية في التنزيلات. ابعتها لنفسك على واتساب عشان تفضل محفوظة.", 7000);
}
$("#inRestore").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (err) { data = null; }
  const s = data && data.app === "night-report" && data.settings;
  if (!s || !Array.isArray(s.categories)) { alertBox("ملف غير صالح", "هذا الملف ليس نسخة احتياطية من هذه الأداة."); return; }
  const n = Array.isArray(s.sites) ? s.sites.length : 0;
  const ok = await confirmBox("استرجاع نسخة", `سيتم استبدال الإعدادات الحالية (المواقع والقوائم والاسم والعنوان) بمحتوى النسخة: ${arNum(n)} موقع. تقرير اليوم لن يتأثر.`, "استرجاع");
  if (!ok) return;
  settings = normalizeSettings(s);
  settings.demo = false;
  localStorage.removeItem(DEMO_BACKUP_KEY);
  saveSettings();
  renderSettings();
  toast("تم استرجاع النسخة ✓");
});

// ---------------- demo data ----------------
async function loadDemo() {
  if (busy || settings.demo) return;
  const ok = await confirmBox("تحميل البيانات التجريبية", "سيتم استبدال تقرير اليوم (الأعطال والصور) ببيانات تجريبية غير حقيقية. مواقعك تُحفظ وتعود عند مسح البيانات التجريبية.", "تحميل");
  if (!ok) return;
  busy = true;
  showBusy("جارٍ تجهيز البيانات التجريبية…", 0);
  try {
    localStorage.setItem(DEMO_BACKUP_KEY, JSON.stringify(settings));
    await DB.clearPhotos();
    settings.sites = DEMO_SITES.map((s) => ({ ...s }));
    settings.parts = DEMO_PARTS.map((p) => ({ ...p, details: p.details.slice() }));
    settings.demo = true;
    saveSettings();
    const faults = await buildDemoFaults(settings, (i, n) => showBusy(`جارٍ إنشاء الصور التجريبية ${arNum(i)} من ${arNum(n)}`, i / n));
    draft = newDraft(settings);
    draft.faults = faults;
    await saveDraft();
    toast("تم تحميل البيانات التجريبية");
  } catch (e) {
    console.error(e);
    alertBox("خطأ", String(e && e.message ? e.message : e));
  } finally {
    hideBusy();
    busy = false;
    history.back();
  }
}
async function clearDemo() {
  if (!settings.demo) return;
  const ok = await confirmBox("مسح البيانات التجريبية", "سيتم حذف التقرير التجريبي وصوره واستعادة مواقعك وإعداداتك السابقة.", "مسح", true);
  if (!ok) return;
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem(DEMO_BACKUP_KEY)); } catch (e) { /* ignore */ }
  settings = prev ? normalizeSettings(prev) : { ...settings, sites: settings.sites.filter((s) => !s.id.startsWith("demo-")), parts: settings.parts.filter((p) => !p.id.startsWith("demo-")) };
  settings.demo = false;
  localStorage.removeItem(DEMO_BACKUP_KEY);
  saveSettings();
  await DB.clearPhotos();
  draft = newDraft(settings);
  await saveDraft(false);
  toast("تم مسح البيانات التجريبية");
  show(screen);
}

// ---------------- startup ----------------
async function cleanupOrphans() {
  const used = new Set();
  draft.faults.forEach((f) => faultPhotoIds(f).forEach((id) => used.add(id)));
  if (draft.editing) faultPhotoIds(draft.editing).forEach((id) => used.add(id));
  const ids = await DB.allPhotoIds();
  const orphans = ids.filter((id) => !used.has(id));
  if (orphans.length) await DB.deletePhotos(orphans);
}

async function init() {
  $("#tbBack").innerHTML = ic("back");
  $("#tbSettings").innerHTML = ic("gear");
  try {
    draft = await DB.getDraft();
  } catch (e) {
    draft = null;
    alertBox("التخزين غير متاح", "لا يمكن حفظ البيانات في هذا المتصفح (ربما وضع التصفح الخفي). استخدم Chrome العادي.");
  }
  if (!draft) {
    draft = newDraft(settings);
    try { await DB.putDraft(draft); } catch (e) { /* shown above */ }
  }
  draft.faults = draft.faults || [];
  // drafts from 1.1.0: quantity + unit → one "العدد" text; parts get a photo list
  draft.faults.forEach((f) => { if (Array.isArray(f.parts)) f.parts = cleanParts(f.parts); });
  try { await cleanupOrphans(); } catch (e) { /* ignore */ }
  history.replaceState({ s: "home" }, "");
  show("home");
  // Re-open an unsaved fault form (e.g. the phone closed the page while the camera was open).
  if (draft.editing) {
    form = { ...draft.editing, dirty: true };
    openScreen("form");
    toast("تمت استعادة العطل الذي لم يُحفظ");
  }
  setupUpdates();
}

// ---------------- updates ----------------
// The service worker (sw.js) keeps each version in its own cache. When a new
// version is published, it installs in the background and we show
// "تحديث متاح"; tapping "تحديث" switches to it and reloads.
let swReg = null;
let _lastUpdateCheck = 0;
let _updateRequested = false;

function showUpdateBanner() {
  if ($("#updBar")) return;
  const bar = document.createElement("div");
  bar.id = "updBar";
  bar.className = "update-bar";
  bar.innerHTML = `${ic("download")}<span>تحديث متاح للأداة</span><button class="btn sm primary">تحديث</button>`;
  bar.querySelector("button").addEventListener("click", applyUpdate);
  document.body.appendChild(bar);
}
async function applyUpdate() {
  if (busy) { toast("انتظر حتى ينتهي إنشاء الملف"); return; }
  const w = swReg && swReg.waiting;
  await flushEditing(); // an unsaved fault form is restored after the reload
  if (!w) { location.reload(); return; }
  _updateRequested = true;
  w.postMessage({ type: "SKIP_WAITING" });
}
function watchInstalling(reg) {
  const sw = reg.installing;
  if (!sw) return;
  sw.addEventListener("statechange", () => {
    if (sw.state === "installed" && navigator.serviceWorker.controller) showUpdateBanner();
  });
}
function checkForUpdate(force) {
  if (!swReg || (!force && Date.now() - _lastUpdateCheck < 60000)) return;
  _lastUpdateCheck = Date.now();
  swReg.update().catch(() => {}); // offline: just try again next time
}
async function setupUpdates() {
  // Service workers need https (GitHub Pages) or localhost.
  if (!("serviceWorker" in navigator) || !(location.protocol === "https:" || location.hostname === "localhost")) return;
  try {
    swReg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
  } catch (e) {
    return;
  }
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (_updateRequested) { _updateRequested = false; location.reload(); }
  });
  if (swReg.waiting && navigator.serviceWorker.controller) showUpdateBanner();
  watchInstalling(swReg);
  swReg.addEventListener("updatefound", () => watchInstalling(swReg));
  checkForUpdate(true); // check every time the app opens…
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); }); // …and when he comes back to it
}
init();
