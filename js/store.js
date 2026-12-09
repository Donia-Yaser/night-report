// Storage: settings in localStorage, today's draft + photos in IndexedDB.
// Nothing here ever leaves the device.

const SETTINGS_KEY = "nr.settings.v1";
const DEMO_BACKUP_KEY = "nr.settings.beforeDemo";

let _idc = 0;
function uid(prefix = "") {
  // crypto.randomUUID needs a secure context; this works everywhere.
  _idc = (_idc + 1) % 1e6;
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + _idc.toString(36);
}

function defaultSettings() {
  const cat = (id, name, icon, faults) => ({
    id, name, icon,
    faults: faults.map((f, i) => ({ id: id + "-f" + (i + 1), name: f, isBreaker: f.includes("قاطع") })),
  });
  return {
    version: 1,
    reportTitle: "تقرير المرور الليلي – أعطال الكهرباء",
    preparedBy: "",
    defaultShift: "الوردية الليلية",
    sites: [],
    categories: [
      cat("c-panel", "لوحات كهرباء", "panel", ["Earth Leakage", "عطل خلية", "عطل قاطع", "عطل توصيلة داخلية", "عطل كنترول"]),
      cat("c-cable", "كابلات", "plug", ["عطل كابل", "قطع في كابل", "فاز مقطوع", "انهيار العزل"]),
      cat("c-trans", "محولات", "bolt", ["فصل من المحول", "قطع كابل التغذية الرئيسي (من المحول إلى اللوحة)"]),
      cat("c-poles", "أعمدة وكشافات", "bulb", ["عطل كشاف", "عطل عمود", "عطل صاعد عمود"]),
      cat("c-lines", "خطوط الإنارة", "lines", ["عطل في خط إنارة"]),
      cat("c-breakers", "قواطع", "breaker", ["عطل قاطع"]),
      cat("c-socket", "روزتة كهرباء", "dot", ["عطل روزتة كهرباء"]),
    ],
    breakerTypes: ["MCB (Miniature)", "MCCB", "RCCB / Earth Leakage", "RCBO", "ACB", "Isolator"],
    breakerRatings: ["10", "16", "20", "25", "32", "40", "50", "63", "80", "100", "125", "160", "200", "250", "320", "400"],
    // saved spare-parts list (like the sites list): [{id, name, details: [newest first], unit}]
    parts: [],
    demo: false,
  };
}

const PART_UNITS = ["متر", "قطعة", "عدد", "لفة", "طقم", "علبة", "كجم"];
const PART_DETAILS_MAX = 30; // saved details per part
// Arabic-Indic digits → Latin (quantities are shown like other technical values)
function latinDigits(v) {
  return String(v ?? "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/٫/g, ".");
}
// Clean a fault's spare-parts list: trimmed, rows without a name dropped.
// partId links the row to the saved list (renames apply); name is a copy for
// when the part is later deleted from the list.
function cleanParts(parts) {
  return (Array.isArray(parts) ? parts : []).map((p) => ({
    partId: String((p && p.partId) || ""),
    name: String((p && p.name) || "").trim(),
    details: String((p && p.details) || "").trim(),
    qty: latinDigits((p && p.qty) || "").trim(),
    unit: String((p && p.unit) || "").trim(),
  })).filter((p) => p.name);
}

// Saved spare-parts list. Also converts the "partMemory" suggestions kept by
// the first 1.1.0 build ([{name, details, unit}], newest first).
function normalizeParts(s, str) {
  const list = [];
  const byName = new Map();
  const add = (id, name, details, unit) => {
    name = String(name || "").trim();
    if (!name) return;
    let p = byName.get(name);
    if (!p) { p = { id: str(id, "") || uid("p"), name, details: [], unit: "" }; byName.set(name, p); list.push(p); }
    (Array.isArray(details) ? details : [details]).forEach((d) => {
      d = typeof d === "string" ? d.trim() : "";
      if (d && !p.details.includes(d) && p.details.length < PART_DETAILS_MAX) p.details.push(d);
    });
    if (!p.unit && typeof unit === "string") p.unit = unit.trim();
  };
  if (Array.isArray(s.parts)) s.parts.forEach((p) => p && add(p.id, p.name, p.details, p.unit));
  if (Array.isArray(s.partMemory)) s.partMemory.forEach((p) => p && add("", p.name, p.details, p.unit));
  return list;
}

// Make sure a loaded/restored settings object has every field we need.
function normalizeSettings(s) {
  const d = defaultSettings();
  if (!s || typeof s !== "object") return d;
  const out = { ...d, ...s };
  const str = (v, def) => (typeof v === "string" ? v : def);
  out.reportTitle = str(out.reportTitle, d.reportTitle);
  out.preparedBy = str(out.preparedBy, "");
  out.defaultShift = str(out.defaultShift, d.defaultShift);
  out.sites = Array.isArray(out.sites) ? out.sites.filter((x) => x && x.name).map((x) => ({
    id: str(x.id, uid("s")), name: String(x.name), details: str(x.details, ""),
    allowed: x.allowed && typeof x.allowed === "object" && x.allowed.cats ? x.allowed : null,
  })) : [];
  out.categories = Array.isArray(out.categories) ? out.categories.filter((c) => c && c.name).map((c) => ({
    id: str(c.id, uid("c")), name: String(c.name), icon: ICONS[c.icon] ? c.icon : "tag",
    faults: Array.isArray(c.faults) ? c.faults.filter((f) => f && f.name).map((f) => ({
      id: str(f.id, uid("f")), name: String(f.name), isBreaker: !!f.isBreaker,
    })) : [],
  })) : d.categories;
  out.breakerTypes = Array.isArray(out.breakerTypes) ? out.breakerTypes.map(String) : d.breakerTypes;
  out.breakerRatings = Array.isArray(out.breakerRatings) ? out.breakerRatings.map(String) : d.breakerRatings;
  out.parts = normalizeParts(s, str);
  delete out.partMemory;
  out.demo = !!out.demo;
  return out;
}

const Settings = {
  load() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      return raw ? normalizeSettings(JSON.parse(raw)) : defaultSettings();
    } catch (e) {
      return defaultSettings();
    }
  },
  save(s) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  },
};

// ---------- IndexedDB ----------
const DB_NAME = "night-report";
let _dbp = null;

function openDb() {
  if (_dbp) return _dbp;
  _dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("photos")) db.createObjectStore("photos", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbp;
}

async function tx(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const st = t.objectStore(store);
    let result;
    const r = fn(st);
    if (r && "onsuccess" in r) r.onsuccess = () => (result = r.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("aborted"));
  });
}

// Report date default: the night shift crosses midnight, so before noon
// we use the previous day (the date the shift started).
function defaultReportDate(now = new Date()) {
  const d = new Date(now);
  if (d.getHours() < 12) d.setDate(d.getDate() - 1);
  return isoDate(d);
}
function isoDate(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function nowTime() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function newDraft(settings) {
  return {
    date: defaultReportDate(),
    shift: settings.defaultShift || "الوردية الليلية",
    faults: [],
    changedAt: Date.now(),
    pdfAt: 0,
    editing: null,
  };
}

const DB = {
  async getDraft() {
    return tx("kv", "readonly", (st) => st.get("draft"));
  },
  async putDraft(d) {
    return tx("kv", "readwrite", (st) => st.put(d, "draft"));
  },
  // Photos are stored as raw bytes (ArrayBuffer), not Blobs: some Safari
  // versions fail to store Blobs in IndexedDB.
  async putPhoto(rec) {
    const buf = await rec.blob.arrayBuffer();
    return tx("photos", "readwrite", (st) => st.put({ id: rec.id, w: rec.w, h: rec.h, type: rec.blob.type || "image/jpeg", buf }));
  },
  async getPhoto(id) {
    const r = await tx("photos", "readonly", (st) => st.get(id));
    if (!r) return r;
    const blob = r.buf ? new Blob([r.buf], { type: r.type || "image/jpeg" }) : r.blob;
    return { id: r.id, w: r.w, h: r.h, blob };
  },
  async deletePhotos(ids) {
    if (!ids || !ids.length) return;
    return tx("photos", "readwrite", (st) => { ids.forEach((id) => st.delete(id)); });
  },
  async allPhotoIds() {
    return tx("photos", "readonly", (st) => st.getAllKeys());
  },
  async clearPhotos() {
    return tx("photos", "readwrite", (st) => st.clear());
  },
};

// Ask the browser not to evict our data when storage is low.
function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  } catch (e) { /* ignore */ }
}
