// Minimal PDF writer (no library). Each page = one full-page JPEG background
// plus photos placed as their own JPEG images, clipped to rounded cells.
// The file is assembled from Blob parts, so big photos are never copied
// into JavaScript memory.

async function jpegInfo(blob) {
  const buf = new Uint8Array(await blob.slice(0, 131072).arrayBuffer());
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const mk = buf[i + 1];
    if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0xff) { i += mk === 0xff ? 1 : 2; continue; }
    const len = (buf[i + 2] << 8) | buf[i + 3];
    if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) {
      return { h: (buf[i + 5] << 8) | buf[i + 6], w: (buf[i + 7] << 8) | buf[i + 8], comps: buf[i + 9] };
    }
    i += 2 + len;
  }
  return null;
}

function utf16Hex(s) {
  let h = "FEFF";
  for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return "<" + h + ">";
}
const n2 = (v) => (Math.round(v * 100) / 100).toString();

class PdfWriter {
  constructor(cssW, cssH) {
    this.k = 595.28 / cssW; // points per CSS px
    this.pw = 595.28;
    this.ph = 841.89;
    this.parts = [];
    this.offset = 0;
    this.offsets = []; // index = object number
    this.kids = [];
    this.next = 4; // 1 catalog, 2 pages, 3 info
    const head = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10, 37, 226, 227, 207, 211, 10]); // %PDF-1.4 + binary marker
    this._push(head, head.length);
  }
  _push(part, len) {
    this.parts.push(part);
    this.offset += len;
  }
  _str(s) { this._push(s, s.length); } // ASCII only
  _obj(num, body) {
    this.offsets[num] = this.offset;
    this._str(`${num} 0 obj\n${body}\nendobj\n`);
  }
  _image(num, blob, info) {
    const cs = info.comps === 1 ? "/DeviceGray" : info.comps === 4 ? "/DeviceCMYK" : "/DeviceRGB";
    const decode = info.comps === 4 ? " /Decode [1 0 1 0 1 0 1 0]" : "";
    this.offsets[num] = this.offset;
    this._str(`${num} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${info.w} /Height ${info.h} /ColorSpace ${cs} /BitsPerComponent 8${decode} /Filter /DCTDecode /Length ${blob.size} >>\nstream\n`);
    this._push(blob, blob.size);
    this._str("\nendstream\nendobj\n");
  }
  _rrPath(x, y, w, h, r) { // PDF coords (origin bottom-left)
    const c = r * 0.5523;
    return [
      `${n2(x + r)} ${n2(y)} m`,
      `${n2(x + w - r)} ${n2(y)} l`,
      `${n2(x + w - r + c)} ${n2(y)} ${n2(x + w)} ${n2(y + r - c)} ${n2(x + w)} ${n2(y + r)} c`,
      `${n2(x + w)} ${n2(y + h - r)} l`,
      `${n2(x + w)} ${n2(y + h - r + c)} ${n2(x + w - r + c)} ${n2(y + h)} ${n2(x + w - r)} ${n2(y + h)} c`,
      `${n2(x + r)} ${n2(y + h)} l`,
      `${n2(x + r - c)} ${n2(y + h)} ${n2(x)} ${n2(y + h - r + c)} ${n2(x)} ${n2(y + h - r)} c`,
      `${n2(x)} ${n2(y + r)} l`,
      `${n2(x)} ${n2(y + r - c)} ${n2(x + r - c)} ${n2(y)} ${n2(x + r)} ${n2(y)} c`,
      "h",
    ].join("\n");
  }
  async addPage(bgBlob, photos) {
    const pageNum = this.next++;
    const contNum = this.next++;
    const bgNum = this.next++;
    const xobj = [`/Bg ${bgNum} 0 R`];
    const bgInfo = await jpegInfo(bgBlob);
    this._image(bgNum, bgBlob, bgInfo);
    let content = `q ${n2(this.pw)} 0 0 ${n2(this.ph)} 0 0 cm /Bg Do Q\n`;
    let idx = 0;
    for (const p of photos) {
      const info = await jpegInfo(p.blob);
      if (!info) continue;
      const num = this.next++;
      const name = "P" + idx++;
      this._image(num, p.blob, info);
      xobj.push(`/${name} ${num} 0 R`);
      const k = this.k;
      const X = p.x * k, W = p.w * k, H = p.h * k;
      const Y = this.ph - (p.y + p.h) * k;
      // fit the whole photo inside the cell (never cropped); only its corners are rounded
      const s = Math.min(W / info.w, H / info.h);
      const dw = info.w * s, dh = info.h * s;
      const dx = X + (W - dw) / 2, dy = Y + (H - dh) / 2;
      const r = Math.min(p.r * k, dw / 2, dh / 2);
      content += `q\n${this._rrPath(dx, dy, dw, dh, r)}\nW n\n${n2(dw)} 0 0 ${n2(dh)} ${n2(dx)} ${n2(dy)} cm /${name} Do\nQ\n`;
    }
    this._obj(contNum, `<< /Length ${content.length} >>\nstream\n${content}endstream`);
    this._obj(pageNum, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(this.pw)} ${n2(this.ph)}] /Resources << /XObject << ${xobj.join(" ")} >> >> /Contents ${contNum} 0 R >>`);
    this.kids.push(pageNum);
  }
  finish(title) {
    this._obj(2, `<< /Type /Pages /Kids [${this.kids.map((k) => k + " 0 R").join(" ")}] /Count ${this.kids.length} >>`);
    this._obj(1, `<< /Type /Catalog /Pages 2 0 R >>`);
    const d = new Date();
    const p = (v) => String(v).padStart(2, "0");
    const date = `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    this._obj(3, `<< /Title ${utf16Hex(title || "")} /Producer (Night Report Tool) /CreationDate (${date}) >>`);
    const xref = this.offset;
    const count = this.next;
    let x = `xref\n0 ${count}\n0000000000 65535 f \n`;
    for (let i = 1; i < count; i++) x += String(this.offsets[i] || 0).padStart(10, "0") + " 00000 n \n";
    x += `trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    this._str(x);
    return new Blob(this.parts, { type: "application/pdf" });
  }
}
