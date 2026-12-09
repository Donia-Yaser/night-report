// Clearly fake demo data, for showing the tool in a video.
const DEMO_SITES = [
  { id: "demo-a", name: "موقع تجريبي (أ) – طريق داخلي", details: "أعمدة إنارة من ١ إلى ٤٠ · لوحة LP-03 · بيانات تجريبية", allowed: null },
  { id: "demo-b", name: "موقع تجريبي (ب) – ساحة انتظار", details: "لوحة رئيسية MDB-B · لوحتان فرعيتان · بيانات تجريبية", allowed: null },
  { id: "demo-c", name: "موقع تجريبي (ج) – غرفة محولات", details: "محول 1000 kVA · لوحة LV-2 · بيانات تجريبية", allowed: null },
];

const DEMO_PARTS = [
  { id: "demo-p1", name: "كابل", details: ["4×16 مم² نحاس XLPE", "4×25 مم² نحاس XLPE"] },
  { id: "demo-p2", name: "وصلة كابل", details: ["وصلة ضغط منخفض 4×16 مم²"] },
  { id: "demo-p3", name: "قاطع MCCB", details: ["250 A · 3P · 36 kA"] },
  { id: "demo-p4", name: "كشاف LED", details: ["150 وات"] },
];

const DEMO_FAULTS = [
  { site: "demo-a", cat: "c-poles", fault: "c-poles-f1", place: "عمود رقم ١٤", urgency: "low", status: "done", time: "01:20", note: "تم تغيير الكشاف بكشاف ١٥٠ وات واختبار التشغيل.", photos: 2 },
  { site: "demo-a", cat: "c-cable", fault: "c-cable-f3", place: "الكابل المغذي للأعمدة ٢٠ إلى ٢٨", urgency: "high", status: "open", time: "01:45", note: "", photos: 3,
    parts: [
      { partId: "demo-p1", name: "كابل", details: "4×16 مم² نحاس XLPE", qty: "25 متر", photos: 1 },
      { partId: "demo-p2", name: "وصلة كابل", details: "وصلة ضغط منخفض 4×16 مم²", qty: "2" },
    ] },
  { site: "demo-b", cat: "c-panel", fault: "c-panel-f3", breakerType: "MCCB", rating: "250", place: "", urgency: "mid", status: "parts", time: "02:30", note: "القاطع يفصل عند التحميل، مطلوب توفير قاطع بديل بنفس القدرة.", photos: 2,
    parts: [{ partId: "demo-p3", name: "قاطع MCCB", details: "250 A · 3P · 36 kA", qty: "1 قطعة", photos: 2 }] },
  { site: "demo-b", cat: "c-panel", fault: "c-panel-f1", place: "لوحة فرعية ٢", urgency: "high", status: "done", time: "02:50", note: "", photos: 2 },
  { site: "demo-b", cat: "c-socket", fault: "c-socket-f1", place: "غرفة الأمن", urgency: "low", status: "done", time: "03:05", note: "", photos: 1 },
  { site: "demo-c", cat: "c-trans", fault: "c-trans-f1", place: "كابل التغذية الرئيسي للوحة", urgency: "high", status: "rep", time: "03:40", note: "تم إبلاغ مهندس المحطة، والمنطقة تعمل على التغذية البديلة.", photos: 3 },
  { site: "demo-c", cat: "c-poles", fault: "c-poles-f3", place: "عمود رقم ٧", urgency: "mid", status: "open", time: "04:10", note: "", photos: 2 },
];

// Builds demo faults (with generated photos saved to IndexedDB).
async function buildDemoFaults(settings, onProgress) {
  const defaults = defaultSettings();
  const faults = [];
  let photoNo = 0;
  const totalPhotos = DEMO_FAULTS.reduce((a, f) => a + f.photos + (f.parts || []).reduce((b, p) => b + (p.photos || 0), 0), 0);
  const photo = async () => {
    photoNo++;
    onProgress && onProgress(photoNo, totalPhotos);
    const p = await makeDemoPhoto("رقم " + arNum(photoNo), (photoNo * 37) % 360);
    await DB.putPhoto(p);
    return { id: p.id, w: p.w, h: p.h };
  };
  for (const d of DEMO_FAULTS) {
    const site = DEMO_SITES.find((s) => s.id === d.site);
    const cat = settings.categories.find((c) => c.id === d.cat) || defaults.categories.find((c) => c.id === d.cat);
    const ft = cat.faults.find((x) => x.id === d.fault) || defaults.categories.find((c) => c.id === d.cat).faults.find((x) => x.id === d.fault);
    const photos = [];
    for (let i = 0; i < d.photos; i++) photos.push(await photo());
    const parts = [];
    for (const p of d.parts || []) {
      const ph = [];
      for (let i = 0; i < (p.photos || 0); i++) ph.push(await photo());
      parts.push({ ...p, photos: ph });
    }
    faults.push({
      id: uid("f"), siteId: site.id, siteName: site.name, siteDetails: site.details,
      catId: cat.id, catName: cat.name, catIcon: cat.icon,
      faultId: ft.id, faultName: ft.name, otherText: "", isBreaker: ft.isBreaker,
      breakerType: d.breakerType || "", rating: d.rating || "", place: d.place,
      urgency: d.urgency, status: d.status, time: d.time, note: d.note, photos,
      parts,
      createdAt: Date.now(),
    });
  }
  return faults;
}
