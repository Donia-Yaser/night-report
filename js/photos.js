// Photo handling: compress on the phone before saving.
const PHOTO_MAX = 1280;
const PHOTO_QUALITY = 0.7;

async function decodeImage(file) {
  // createImageBitmap respects EXIF orientation with imageOrientation "from-image".
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) { /* fall back below */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), type, quality);
  });
}

// Returns {id, blob, w, h}. The canvas is released right after encoding.
async function compressPhoto(file) {
  const img = await decodeImage(file);
  const iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
  const scale = Math.min(1, PHOTO_MAX / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  if (img.close) img.close();
  const blob = await canvasToBlob(c, "image/jpeg", PHOTO_QUALITY);
  c.width = c.height = 0;
  return { id: uid("p"), blob, w, h };
}

// Fake placeholder image for demo data (clearly marked, no real content).
async function makeDemoPhoto(label, hue, portrait = false) {
  const w = portrait ? 960 : 1280, h = portrait ? 1280 : 960;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${hue},45%,82%)`);
  g.addColorStop(1, `hsl(${hue + 25},50%,62%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // diagonal stripes
  ctx.strokeStyle = "rgba(255,255,255,.18)";
  ctx.lineWidth = 40;
  for (let x = -h; x < w; x += 140) {
    ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x + h, 0); ctx.stroke();
  }
  // camera icon
  const [iw, ih, d] = ICONS.camera;
  ctx.save();
  ctx.translate(w / 2 - 110, h / 2 - 220);
  ctx.scale(220 / iw, 220 / iw);
  ctx.fillStyle = "rgba(255,255,255,.85)";
  ctx.fill(new Path2D(d));
  ctx.restore();
  ctx.fillStyle = "#0b2c4a";
  ctx.textAlign = "center";
  ctx.direction = "rtl";
  ctx.font = "700 76px Cairo, sans-serif";
  ctx.fillText("صورة تجريبية", w / 2, h / 2 + 110);
  ctx.font = "700 60px Cairo, sans-serif";
  ctx.fillText(label, w / 2, h / 2 + 200);
  ctx.font = "700 44px Cairo, sans-serif";
  ctx.direction = "ltr";
  ctx.fillText("DEMO – NOT REAL", w / 2, h / 2 + 280);
  const blob = await canvasToBlob(c, "image/jpeg", PHOTO_QUALITY);
  c.width = c.height = 0;
  return { id: uid("p"), blob, w, h };
}
