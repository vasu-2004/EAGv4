// PDF engine: pdf-lib for structure edits, pdf.js for rendering and text. Runs entirely in the page.
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { canvas, toBlob, decode } from './imageops.js';

const PDF = 'application/pdf';
const asBytes = async b => new Uint8Array(await b.arrayBuffer());
const out = bytes => new Blob([bytes], { type: PDF });
const load = async b => PDFDocument.load(await asBytes(b), { ignoreEncryption: true });

let pdfjsPromise;
async function pdfjs() {
  pdfjsPromise ??= import('pdfjs-dist').then(m => {
    m.GlobalWorkerOptions.workerSrc = (globalThis.chrome?.runtime?.getURL?.('pdf.worker.min.mjs')) || '/pdf.worker.min.mjs';
    return m;
  });
  return pdfjsPromise;
}
// pdf.js 6 frees a document through its loading task; close() works across versions.
async function openJs(blob) {
  const m = await pdfjs(); const task = m.getDocument({ data: await asBytes(blob), isEvalSupported: false });
  const pdf = await task.promise; pdf.close = () => (pdf.destroy ? pdf.destroy() : task.destroy()); return pdf;
}

/** "1-3, 5, 8-", "odd", "even", "last", "all" → 0-based indices (order kept, duplicates allowed). */
export function parseRanges(spec, total) {
  const s = String(spec ?? 'all').trim().toLowerCase();
  if (!s || s === 'all') return [...Array(total).keys()];
  const res = [];
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    if (part === 'odd') { for (let i = 0; i < total; i += 2) res.push(i); continue; }
    if (part === 'even') { for (let i = 1; i < total; i += 2) res.push(i); continue; }
    const p = part.replace(/last/g, String(total));
    const m = /^(\d*)-(\d*)$/.exec(p);
    if (m) {
      const a = m[1] ? +m[1] : 1, b = m[2] ? +m[2] : total;
      const step = a <= b ? 1 : -1;
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) if (i >= 1 && i <= total) res.push(i - 1);
    } else if (/^\d+$/.test(p)) { const n = +p; if (n >= 1 && n <= total) res.push(n - 1); }
    else throw new Error(`Could not read page range "${part}". Use e.g. 1-3, 5, 8-, odd, even, last.`);
  }
  if (!res.length) throw new Error(`No pages match "${spec}" (document has ${total} pages).`);
  return res;
}

export async function pageCount(blob) { return (await load(blob)).getPageCount(); }

export async function merge(blobs, { imagePage = 'fit' } = {}) {
  const doc = await PDFDocument.create();
  for (const b of blobs) {
    if (b.type === PDF || /\.pdf$/i.test(b.name || '')) {
      const src = await load(b);
      for (const p of await doc.copyPages(src, src.getPageIndices())) doc.addPage(p);
    } else await addImagePage(doc, b, { pageSize: imagePage, margin: imagePage === 'fit' ? 0 : 24 });
  }
  return out(await doc.save());
}

/** Keep the given pages in the given order (extract / reorder / duplicate). */
export async function selectPages(blob, spec) {
  const src = await load(blob), idx = parseRanges(spec, src.getPageCount());
  const doc = await PDFDocument.create();
  for (const p of await doc.copyPages(src, idx)) doc.addPage(p);
  return out(await doc.save());
}
export async function deletePages(blob, spec) {
  const src = await load(blob), total = src.getPageCount(), drop = new Set(parseRanges(spec, total));
  if (drop.size >= total) throw new Error('That would delete every page.');
  for (const i of [...drop].sort((a, b) => b - a)) src.removePage(i);
  return out(await src.save());
}
/** mode 'each' → one file per page; 'every:N' → chunks of N; otherwise comma groups "1-3;4-6" */
export async function split(blob, mode = 'each') {
  const src = await load(blob), total = src.getPageCount();
  let groups;
  if (mode === 'each') groups = [...Array(total).keys()].map(i => [i]);
  else if (/^every:\d+$/.test(mode)) { const n = +mode.split(':')[1]; groups = []; for (let i = 0; i < total; i += n) groups.push([...Array(Math.min(n, total - i)).keys()].map(k => i + k)); }
  else groups = String(mode).split(';').map(g => parseRanges(g, total));
  const files = [];
  for (const g of groups) {
    const doc = await PDFDocument.create();
    for (const p of await doc.copyPages(src, g)) doc.addPage(p);
    files.push({ pages: g.map(i => i + 1), blob: out(await doc.save()) });
  }
  return files;
}
export async function rotate(blob, deg = 90, spec = 'all') {
  const doc = await load(blob), pages = doc.getPages();
  for (const i of new Set(parseRanges(spec, pages.length))) pages[i].setRotation(degrees((pages[i].getRotation().angle + +deg) % 360));
  return out(await doc.save());
}

const SIZES = { A4: [595.28, 841.89], Letter: [612, 792], Legal: [612, 1008], A5: [419.53, 595.28] };
async function addImagePage(doc, blob, { pageSize = 'A4', margin = 24, orientation = 'auto' }) {
  let bytes = await asBytes(blob), img;
  if (blob.type === 'image/png') img = await doc.embedPng(bytes);
  else if (blob.type === 'image/jpeg') img = await doc.embedJpg(bytes);
  else { // webp, gif, heic, svg… → convert to JPEG first
    const bmp = await decode(blob), c = canvas(bmp.width, bmp.height), ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0);
    img = await doc.embedJpg(await asBytes(await toBlob(c, 'image/jpeg', 0.92)));
  }
  let W, H;
  if (pageSize === 'fit') { W = img.width + margin * 2; H = img.height + margin * 2; }
  else {
    [W, H] = SIZES[pageSize] || SIZES.A4;
    const landscape = orientation === 'landscape' || (orientation === 'auto' && img.width > img.height);
    if (landscape) [W, H] = [H, W];
  }
  const s = Math.min((W - margin * 2) / img.width, (H - margin * 2) / img.height, pageSize === 'fit' ? 1 : Infinity);
  const w = img.width * s, h = img.height * s;
  doc.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
}
export async function imagesToPdf(blobs, opts = {}) {
  const doc = await PDFDocument.create();
  for (const b of blobs) await addImagePage(doc, b, opts);
  return out(await doc.save());
}

export async function renderPages(blob, { scale = 2, format = 'image/jpeg', quality = 0.9, pages = 'all', grayscale = false, onProgress } = {}) {
  const pdf = await openJs(blob), idx = parseRanges(pages, pdf.numPages), res = [];
  for (const [n, i] of idx.entries()) {
    const page = await pdf.getPage(i + 1), vp = page.getViewport({ scale });
    const c = canvas(vp.width, vp.height), ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    if (grayscale) { ctx.globalCompositeOperation = 'saturation'; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); ctx.globalCompositeOperation = 'source-over'; }
    res.push({ page: i + 1, width: vp.width / scale, height: vp.height / scale, blob: await toBlob(c, format, quality) });
    onProgress?.(n + 1, idx.length);
    page.cleanup();
  }
  await pdf.close();
  return res;
}

/** Re-render every page as JPEG at the given dpi/quality. Optionally search for a size limit in MB. */
export async function compress(blob, { dpi = 110, quality = 0.7, grayscale = false, targetMB, onProgress } = {}) {
  const attempt = async (d, q) => {
    const pages = await renderPages(blob, { scale: d / 72, quality: q, grayscale, onProgress });
    const doc = await PDFDocument.create();
    for (const p of pages) { const img = await doc.embedJpg(await asBytes(p.blob)); doc.addPage([p.width, p.height]).drawImage(img, { x: 0, y: 0, width: p.width, height: p.height }); }
    return out(await doc.save());
  };
  let res = await attempt(dpi, quality);
  if (targetMB) {
    const limit = targetMB * 1024 * 1024;
    const steps = [[dpi, 0.55], [96, 0.5], [84, 0.45], [72, 0.4], [60, 0.35], [50, 0.3]];
    for (const [d, q] of steps) { if (res.size <= limit) break; res = await attempt(Math.min(d, dpi), Math.min(q, quality)); }
  }
  return res;
}

export async function addPageNumbers(blob, { position = 'bottom-center', start = 1, template = '{n} / {total}', size = 11, pages = 'all' } = {}) {
  const doc = await load(blob), font = await doc.embedFont(StandardFonts.Helvetica), all = doc.getPages();
  const which = new Set(parseRanges(pages, all.length));
  all.forEach((p, i) => {
    if (!which.has(i)) return;
    const text = template.replace('{n}', i + +start).replace('{total}', all.length + +start - 1);
    const { width, height } = p.getSize(), tw = font.widthOfTextAtSize(text, size), m = 28;
    const x = position.endsWith('left') ? m : position.endsWith('right') ? width - tw - m : (width - tw) / 2;
    const y = position.startsWith('top') ? height - m : m - size / 2;
    p.drawText(text, { x, y, size, font, color: rgb(0.25, 0.25, 0.25) });
  });
  return out(await doc.save());
}

export async function watermark(blob, { text = 'CONFIDENTIAL', opacity = 0.15, size = 54, color = '#d11' } = {}) {
  const doc = await load(blob), font = await doc.embedFont(StandardFonts.HelveticaBold);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.replace('#', '').padEnd(6, '0').slice(i - 1, i + 1), 16) / 255);
  for (const p of doc.getPages()) {
    const { width, height } = p.getSize(), tw = font.widthOfTextAtSize(text, size);
    p.drawText(text, { x: width / 2 - tw / 2 * Math.cos(Math.PI / 4), y: height / 2 - tw / 2 * Math.sin(Math.PI / 4), size, font, color: rgb(r, g, b), opacity, rotate: degrees(45) });
  }
  return out(await doc.save());
}

export async function extractText(blob, { pages = 'all', maxChars = Infinity } = {}) {
  const pdf = await openJs(blob), idx = parseRanges(pages, pdf.numPages), parts = [];
  let len = 0;
  for (const i of idx) {
    const tc = await (await pdf.getPage(i + 1)).getTextContent();
    let t = ''; for (const it of tc.items) t += it.str + (it.hasEOL ? '\n' : ' ');
    parts.push(`--- Page ${i + 1} ---\n${t.trim()}`); len += t.length;
    if (len > maxChars) break;
  }
  await pdf.close();
  return parts.join('\n\n');
}

export async function getInfo(blob) {
  const doc = await load(blob), p = doc.getPage(0).getSize();
  return { pages: doc.getPageCount(), title: doc.getTitle() || '', author: doc.getAuthor() || '', subject: doc.getSubject() || '', keywords: doc.getKeywords() || '', creator: doc.getCreator() || '', producer: doc.getProducer() || '', firstPage: `${Math.round(p.width)} × ${Math.round(p.height)} pt` };
}
export async function setInfo(blob, meta) {
  const doc = await load(blob);
  if (meta.title != null) doc.setTitle(meta.title); if (meta.author != null) doc.setAuthor(meta.author);
  if (meta.subject != null) doc.setSubject(meta.subject); if (meta.keywords != null) doc.setKeywords(String(meta.keywords).split(',').map(s => s.trim()).filter(Boolean));
  if (meta.strip) { doc.setCreator(''); doc.setProducer(''); }
  return out(await doc.save());
}
