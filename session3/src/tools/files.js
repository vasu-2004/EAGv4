// File tools (images + PDFs). Each declares options and a process(files, opts) → results.
// A result is { blob, name, note } or { text }.
import * as IMG from '../core/imageops.js';
import * as PDF from '../core/pdfops.js';
import { baseName } from '../shared/ui.js';

const opt = (key, label, type, def, extra = {}) => ({ key, label, type, default: def, ...extra });
const IMAGE_ACCEPT = 'image/*,.heic,.heif,.svg';
const FORMAT = opt('format', 'Output format', 'select', 'keep', { choices: [['keep', 'Same as input'], ['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']] });
const fmt = (o, file) => o.format && o.format !== 'keep' ? IMG.MIME[o.format] : (IMG.EXT[file.type] ? file.type : 'image/png');
const named = (file, type, suffix = '') => `${baseName(file.name)}${suffix}.${IMG.EXT[type] || 'png'}`;
const eachImage = (fn) => async (files, o, ctx) => {
  const res = [];
  for (const [i, f] of files.entries()) { ctx?.progress?.(i, files.length, f.name); res.push(...[].concat(await fn(f, o, ctx))); }
  return res;
};
const pdfName = (f, suffix) => `${baseName(f.name || 'document')}${suffix}.pdf`;

export const FILE_TOOLS = [
  // ---------------- IMAGES ----------------
  { id: 'image-compress', name: 'Image Compressor', cat: 'images', desc: 'Shrink JPG, PNG, WebP or HEIC photos, optionally to a target size in KB.', tags: 'reduce size kb optimize photo', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('format', 'Output format', 'select', 'jpg', { choices: [['keep', 'Same as input'], ['jpg', 'JPG'], ['webp', 'WebP'], ['png', 'PNG']] }), opt('quality', 'Quality', 'range', 0.75, { min: 0.1, max: 1, step: 0.05 }), opt('maxKB', 'Target max size (KB, optional)', 'number', ''), opt('maxWidth', 'Max width (px, optional)', 'number', '')],
    process: eachImage(async (f, o) => { const type = fmt(o, f); let width; if (+o.maxWidth) { const d = await IMG.dimensions(f); if (d.width > +o.maxWidth) width = +o.maxWidth; } const blob = await IMG.processImage(f, { format: type, quality: +o.quality, maxKB: +o.maxKB || undefined, width }); return { blob, name: named(f, type, '-compressed'), note: `${Math.round((1 - blob.size / f.size) * 100)}% smaller` }; }) },
  { id: 'image-convert', name: 'Image Converter', cat: 'images', desc: 'Convert between JPG, PNG and WebP. Also opens HEIC and SVG.', tags: 'jpg png webp heic format change', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('format', 'Convert to', 'select', 'png', { choices: [['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']] }), opt('quality', 'Quality (JPG/WebP)', 'range', 0.92, { min: 0.1, max: 1, step: 0.01 })],
    process: eachImage(async (f, o) => { const type = IMG.MIME[o.format]; return { blob: await IMG.processImage(f, { format: type, quality: +o.quality }), name: named(f, type) }; }) },
  { id: 'heic-to-jpg', name: 'HEIC to JPG', cat: 'images', desc: 'Convert iPhone HEIC/HEIF photos to JPG or PNG.', tags: 'iphone apple heif', accept: '.heic,.heif,image/heic,image/heif', multiple: true,
    options: [opt('format', 'Convert to', 'select', 'jpg', { choices: [['jpg', 'JPG'], ['png', 'PNG']] }), opt('quality', 'Quality', 'range', 0.9, { min: 0.3, max: 1, step: 0.05 })],
    process: eachImage(async (f, o) => { const type = IMG.MIME[o.format]; return { blob: await IMG.processImage(f, { format: type, quality: +o.quality }), name: named(f, type) }; }) },
  { id: 'image-resize', name: 'Image Resizer', cat: 'images', desc: 'Resize by pixels or percentage, keeping the aspect ratio.', tags: 'scale dimensions pixels smaller', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('width', 'Width (px)', 'number', 1280), opt('height', 'Height (px, optional)', 'number', ''), opt('percent', 'Or scale (%)', 'number', ''), opt('fit', 'When both sides set', 'select', 'contain', { choices: [['contain', 'Fit inside'], ['stretch', 'Stretch exactly']] }), FORMAT],
    process: eachImage(async (f, o) => { const type = fmt(o, f); const blob = await IMG.processImage(f, { width: +o.percent ? undefined : +o.width || undefined, height: +o.percent ? undefined : +o.height || undefined, percent: +o.percent || undefined, fit: o.fit, format: type, quality: 0.92 }); const d = await IMG.dimensions(blob); return { blob, name: named(f, type, `-${d.width}x${d.height}`), note: `${d.width} × ${d.height}` }; }) },
  { id: 'image-crop', name: 'Image Cropper', cat: 'images', desc: 'Center-crop to an aspect ratio (1:1, 16:9, 9:16, 4:5…) or exact pixel box.', tags: 'square instagram aspect ratio trim', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('aspect', 'Aspect ratio', 'select', '1:1', { choices: [['1:1', '1:1 square'], ['4:5', '4:5 portrait'], ['16:9', '16:9 wide'], ['9:16', '9:16 vertical'], ['3:2', '3:2 photo'], ['4:3', '4:3'], ['custom', 'Custom box below']] }), opt('x', 'Box x', 'number', 0), opt('y', 'Box y', 'number', 0), opt('w', 'Box width', 'number', ''), opt('h', 'Box height', 'number', ''), FORMAT],
    process: eachImage(async (f, o) => { const type = fmt(o, f); const ops = o.aspect === 'custom' ? { crop: { x: +o.x || 0, y: +o.y || 0, w: +o.w, h: +o.h } } : { aspect: o.aspect }; if (o.aspect === 'custom' && !(+o.w && +o.h)) throw new Error('Set the box width and height for a custom crop.'); return { blob: await IMG.processImage(f, { ...ops, format: type, quality: 0.92 }), name: named(f, type, '-cropped') }; }) },
  { id: 'image-rotate', name: 'Rotate & Flip Image', cat: 'images', desc: 'Rotate by 90° steps and mirror horizontally or vertically.', tags: 'turn mirror orientation', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('rotate', 'Rotate', 'select', '90', { choices: [['0', 'None'], ['90', '90° clockwise'], ['180', '180°'], ['270', '90° counter-clockwise']] }), opt('flipH', 'Flip horizontal', 'checkbox', false), opt('flipV', 'Flip vertical', 'checkbox', false), FORMAT],
    process: eachImage(async (f, o) => { const type = fmt(o, f); return { blob: await IMG.processImage(f, { rotate: +o.rotate, flipH: o.flipH, flipV: o.flipV, format: type, quality: 0.92 }), name: named(f, type, '-rotated') }; }) },
  { id: 'image-filters', name: 'Photo Filters & Adjust', cat: 'images', desc: 'Grayscale, sepia, invert, brightness, contrast, saturation and blur.', tags: 'black white edit adjust editor', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('grayscale', 'Grayscale', 'checkbox', false), opt('sepia', 'Sepia', 'checkbox', false), opt('invert', 'Invert', 'checkbox', false), opt('brightness', 'Brightness %', 'range', 100, { min: 20, max: 200, step: 5 }), opt('contrast', 'Contrast %', 'range', 100, { min: 20, max: 200, step: 5 }), opt('saturate', 'Saturation %', 'range', 100, { min: 0, max: 300, step: 10 }), opt('blur', 'Blur (px)', 'range', 0, { min: 0, max: 20, step: 1 }), FORMAT],
    process: eachImage(async (f, o) => { const type = fmt(o, f); return { blob: await IMG.processImage(f, { grayscale: o.grayscale, sepia: o.sepia, invert: o.invert, brightness: +o.brightness, contrast: +o.contrast, saturate: +o.saturate, blur: +o.blur, format: type, quality: 0.92 }), name: named(f, type, '-edited') }; }) },
  { id: 'image-watermark', name: 'Watermark Image', cat: 'images', desc: 'Stamp text on photos in a corner, the center, or tiled across.', tags: 'copyright logo text stamp', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    options: [opt('text', 'Text', 'text', '© My Name'), opt('position', 'Position', 'select', 'bottom-right', { choices: ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center', 'tile'] }), opt('size', 'Size (% of image)', 'range', 4, { min: 1, max: 15, step: 0.5 }), opt('opacity', 'Opacity', 'range', 0.4, { min: 0.05, max: 1, step: 0.05 }), opt('color', 'Color', 'color', '#ffffff'), FORMAT],
    process: eachImage(async (f, o) => { const type = fmt(o, f); return { blob: await IMG.processImage(f, { watermark: { text: o.text, position: o.position, size: +o.size, opacity: +o.opacity, color: o.color }, format: type, quality: 0.92 }), name: named(f, type, '-watermarked') }; }) },
  { id: 'strip-metadata', name: 'Remove Photo Metadata', cat: 'images', desc: 'Re-encode images to drop EXIF data such as GPS location and camera details.', tags: 'exif gps privacy location', accept: IMAGE_ACCEPT, multiple: true, pipeable: true,
    process: eachImage(async (f) => { const type = IMG.EXT[f.type] ? f.type : 'image/jpeg'; return { blob: await IMG.processImage(f, { format: type, quality: 0.95 }), name: named(f, type, '-clean'), note: 'Metadata removed' }; }) },
  { id: 'passport-photo', name: 'Passport Photo Sheet', cat: 'images', desc: 'Tile an ID photo onto a printable 4×6 in, 5×7 in or A4 sheet at 300 dpi.', tags: 'id visa 2x2 35x45 print grid', accept: IMAGE_ACCEPT,
    options: [opt('size', 'Photo size', 'select', '2x2', { choices: [['2x2', '2 × 2 in (US)'], ['35x45', '35 × 45 mm (UK/EU/India)'], ['33x48', '33 × 48 mm (China)'], ['51x51', '51 × 51 mm']] }), opt('sheet', 'Sheet', 'select', '6x4', { choices: [['6x4', '4 × 6 in'], ['7x5', '5 × 7 in'], ['8.27x11.69', 'A4']] }), opt('cutLines', 'Draw cut lines', 'checkbox', true)],
    process: async ([f], o) => { const mm = 1 / 25.4; const [pw, ph] = o.size === '2x2' ? [2, 2] : o.size.split('x').map(v => v * mm); const [sw, sh] = o.sheet.split('x').map(Number); const { blob, count } = await IMG.photoSheet(f, { photoW: pw, photoH: ph, sheetW: sw, sheetH: sh, cutLines: o.cutLines }); return [{ blob, name: `${baseName(f.name)}-photo-sheet.jpg`, note: `${count} photos at 300 dpi` }]; } },
  { id: 'favicon', name: 'Favicon Generator', cat: 'images', desc: 'Make favicon.ico plus PNG icons (16 to 512 px) from one image.', tags: 'icon website pwa apple touch', accept: IMAGE_ACCEPT,
    process: async ([f]) => { const sizes = [16, 32, 48, 180, 192, 512]; const pngs = {}; for (const s of sizes) pngs[s] = await IMG.resizeSquare(f, s); const ico = await makeIco([pngs[16], pngs[32], pngs[48]], [16, 32, 48]); return [{ blob: ico, name: 'favicon.ico', note: '16, 32, 48 px' }, ...sizes.map(s => ({ blob: pngs[s], name: s === 180 ? 'apple-touch-icon.png' : `icon-${s}.png` }))]; } },
  { id: 'color-palette', name: 'Image Color Palette', cat: 'images', desc: 'Extract the dominant colors from an image as HEX codes.', tags: 'colors extract dominant scheme', accept: IMAGE_ACCEPT,
    options: [opt('count', 'Colors', 'number', 6, { min: 2, max: 12 })],
    process: async ([f], o) => { const p = await IMG.palette(f, Math.min(12, Math.max(2, +o.count || 6))); const c = IMG.canvas(p.length * 120, 160), ctx = c.getContext('2d'); p.forEach((x, i) => { ctx.fillStyle = x.hex; ctx.fillRect(i * 120, 0, 120, 120); ctx.fillStyle = '#fff'; ctx.fillRect(i * 120, 120, 120, 40); ctx.fillStyle = '#111'; ctx.font = '16px monospace'; ctx.fillText(x.hex, i * 120 + 18, 146); }); return [{ text: p.map(x => `${x.hex}  ${(x.share * 100).toFixed(1)}%`).join('\n') }, { blob: await IMG.toBlob(c, 'image/png'), name: `${baseName(f.name)}-palette.png` }]; } },
  { id: 'safe-zone', name: 'Shorts/Reels Safe Zone', cat: 'images', desc: 'Preview a 9:16 frame with the areas covered by vertical-video app buttons and captions.', tags: 'youtube shorts tiktok reels vertical thumbnail', accept: IMAGE_ACCEPT,
    options: [opt('preset', 'App layout', 'select', 'shorts', { choices: [['shorts', 'Shorts-style'], ['reels', 'Reels-style'], ['tiktok', 'TikTok-style']] })],
    process: async ([f], o) => [{ blob: await IMG.safeZoneOverlay(f, o.preset), name: `${baseName(f.name)}-safe-zone.png`, note: 'Approximate guide — keep key content inside the green box' }] },
  { id: 'image-base64', name: 'Image to Base64', cat: 'images', desc: 'Turn an image into a data URL you can paste into HTML or CSS.', tags: 'data uri embed inline', accept: IMAGE_ACCEPT,
    options: [opt('wrap', 'Output', 'select', 'data', { choices: [['data', 'Data URL'], ['img', '<img> tag'], ['css', 'CSS background'], ['raw', 'Raw Base64']] })],
    process: async ([f], o) => { const url = await IMG.blobToDataURL(f); const t = { data: url, img: `<img src="${url}" alt="">`, css: `background-image: url("${url}");`, raw: url.split(',')[1] }[o.wrap]; return [{ text: t }]; } },
  { id: 'svg-to-png', name: 'SVG to PNG', cat: 'images', desc: 'Rasterize an SVG at any width.', tags: 'vector rasterize', accept: '.svg,image/svg+xml', multiple: true,
    options: [opt('width', 'Width (px)', 'number', 1024)],
    process: eachImage(async (f, o) => ({ blob: await IMG.processImage(f, { width: +o.width || 1024, format: 'image/png' }), name: named(f, 'image/png') })) },
  { id: 'qr-scan', name: 'QR Code Reader', cat: 'images', desc: 'Read a QR code from a screenshot or photo.', tags: 'scan decode barcode', accept: IMAGE_ACCEPT,
    process: async ([f]) => [{ text: await scanQR(f) }] },

  // ---------------- PDF ----------------
  { id: 'pdf-merge', name: 'Merge PDF', cat: 'pdf', desc: 'Combine PDFs (and images) into one document. Reorder with the arrows.', tags: 'combine join append', accept: '.pdf,application/pdf,image/*', multiple: true, reorder: true,
    options: [opt('imagePage', 'Page size for images', 'select', 'A4', { choices: [['A4', 'A4'], ['Letter', 'US Letter'], ['fit', 'Fit to image']] })],
    process: async (files, o) => { if (files.length < 2) throw new Error('Add at least two files to merge.'); const blob = await PDF.merge(files, { imagePage: o.imagePage }); return [{ blob, name: 'merged.pdf', note: `${await PDF.pageCount(blob)} pages` }]; } },
  { id: 'pdf-split', name: 'Split PDF', cat: 'pdf', desc: 'Split into single pages, chunks of N pages, or custom groups.', tags: 'separate pages divide', accept: '.pdf,application/pdf',
    options: [opt('mode', 'Split', 'select', 'each', { choices: [['each', 'Every page'], ['every', 'Every N pages'], ['groups', 'Custom groups']] }), opt('n', 'N pages', 'number', 2), opt('groups', 'Groups (separate with ;)', 'text', '1-3; 4-')],
    process: async ([f], o) => { const mode = o.mode === 'every' ? `every:${Math.max(1, +o.n || 1)}` : o.mode === 'groups' ? o.groups : 'each'; return (await PDF.split(f, mode)).map(x => ({ blob: x.blob, name: pdfName(f, `-p${x.pages[0]}${x.pages.length > 1 ? '-' + x.pages.at(-1) : ''}`), note: `${x.pages.length} page${x.pages.length > 1 ? 's' : ''}` })); } },
  { id: 'pdf-extract', name: 'Extract or Reorder Pages', cat: 'pdf', desc: 'Keep only the pages you list, in that order (e.g. "3, 1-2, last").', tags: 'select reorder rearrange', accept: '.pdf,application/pdf', pipeable: true,
    options: [opt('pages', 'Pages, in order', 'text', '1-3')],
    process: async ([f], o) => [{ blob: await PDF.selectPages(f, o.pages), name: pdfName(f, '-pages') }] },
  { id: 'pdf-delete', name: 'Delete PDF Pages', cat: 'pdf', desc: 'Remove the pages you list.', tags: 'remove pages', accept: '.pdf,application/pdf', pipeable: true,
    options: [opt('pages', 'Pages to delete', 'text', '1')],
    process: async ([f], o) => [{ blob: await PDF.deletePages(f, o.pages), name: pdfName(f, '-trimmed') }] },
  { id: 'pdf-rotate', name: 'Rotate PDF', cat: 'pdf', desc: 'Rotate all or some pages by 90°, 180° or 270°.', tags: 'turn orientation landscape', accept: '.pdf,application/pdf', pipeable: true,
    options: [opt('deg', 'Rotate', 'select', '90', { choices: [['90', '90° clockwise'], ['180', '180°'], ['270', '90° counter-clockwise']] }), opt('pages', 'Pages', 'text', 'all')],
    process: async ([f], o) => [{ blob: await PDF.rotate(f, +o.deg, o.pages), name: pdfName(f, '-rotated') }] },
  { id: 'pdf-compress', name: 'Compress PDF', cat: 'pdf', desc: 'Shrink a PDF by re-rendering pages as optimized images. Best for scans; text becomes non-selectable.', tags: 'reduce size mb email upload 2mb', accept: '.pdf,application/pdf', pipeable: true,
    options: [opt('level', 'Compression', 'select', 'medium', { choices: [['low', 'Light (150 dpi)'], ['medium', 'Balanced (110 dpi)'], ['high', 'Strong (80 dpi)']] }), opt('targetMB', 'Target max size (MB, optional)', 'number', ''), opt('grayscale', 'Grayscale', 'checkbox', false)],
    process: async ([f], o, ctx) => { const [dpi, quality] = { low: [150, 0.8], medium: [110, 0.7], high: [80, 0.55] }[o.level] || [110, 0.7]; const blob = await PDF.compress(f, { dpi, quality, grayscale: o.grayscale, targetMB: +o.targetMB || undefined, onProgress: (a, b) => ctx?.progress?.(a, b, 'page') }); const pct = Math.round((1 - blob.size / f.size) * 100); return [{ blob: blob.size < f.size ? blob : f, name: pdfName(f, '-compressed'), note: blob.size < f.size ? `${pct}% smaller` : 'Already optimal — original kept' }]; } },
  { id: 'pdf-to-image', name: 'PDF to JPG / PNG', cat: 'pdf', desc: 'Render PDF pages as images.', tags: 'convert pictures export', accept: '.pdf,application/pdf',
    options: [opt('format', 'Format', 'select', 'jpg', { choices: [['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']] }), opt('dpi', 'Resolution', 'select', '150', { choices: [['72', '72 dpi (screen)'], ['150', '150 dpi'], ['300', '300 dpi (print)']] }), opt('pages', 'Pages', 'text', 'all')],
    process: async ([f], o, ctx) => (await PDF.renderPages(f, { scale: +o.dpi / 72, format: IMG.MIME[o.format], quality: 0.92, pages: o.pages, onProgress: (a, b) => ctx?.progress?.(a, b, 'page') })).map(p => ({ blob: p.blob, name: `${baseName(f.name)}-page-${p.page}.${o.format}` })) },
  { id: 'image-to-pdf', name: 'Images to PDF', cat: 'pdf', desc: 'Turn photos or scans into a single PDF. Reorder with the arrows.', tags: 'jpg to pdf scan convert', accept: IMAGE_ACCEPT, multiple: true, reorder: true,
    options: [opt('pageSize', 'Page size', 'select', 'A4', { choices: [['A4', 'A4'], ['Letter', 'US Letter'], ['fit', 'Fit to image']] }), opt('margin', 'Margin (pt)', 'number', 24)],
    process: async (files, o) => [{ blob: await PDF.imagesToPdf(files, { pageSize: o.pageSize, margin: +o.margin || 0 }), name: 'images.pdf', note: `${files.length} pages` }] },
  { id: 'pdf-page-numbers', name: 'Add Page Numbers', cat: 'pdf', desc: 'Stamp page numbers in any corner or the center.', tags: 'paginate footer', accept: '.pdf,application/pdf', pipeable: true,
    options: [opt('position', 'Position', 'select', 'bottom-center', { choices: ['bottom-center', 'bottom-right', 'bottom-left', 'top-center', 'top-right', 'top-left'] }), opt('template', 'Format', 'text', '{n} / {total}'), opt('start', 'Start at', 'number', 1)],
    process: async ([f], o) => [{ blob: await PDF.addPageNumbers(f, { position: o.position, template: o.template, start: +o.start || 1 }), name: pdfName(f, '-numbered') }] },
  { id: 'pdf-watermark', name: 'Watermark PDF', cat: 'pdf', desc: 'Add a diagonal text watermark to every page.', tags: 'stamp confidential draft', accept: '.pdf,application/pdf', pipeable: true,
    options: [opt('text', 'Text', 'text', 'CONFIDENTIAL'), opt('opacity', 'Opacity', 'range', 0.15, { min: 0.05, max: 0.8, step: 0.05 }), opt('size', 'Font size', 'number', 54), opt('color', 'Color', 'color', '#dd1111')],
    process: async ([f], o) => [{ blob: await PDF.watermark(f, { text: o.text, opacity: +o.opacity, size: +o.size || 54, color: o.color }), name: pdfName(f, '-watermarked') }] },
  { id: 'pdf-text', name: 'PDF to Text', cat: 'pdf', desc: 'Extract the text layer from a PDF (scanned pages without text return nothing).', tags: 'extract copy txt', accept: '.pdf,application/pdf',
    options: [opt('pages', 'Pages', 'text', 'all')],
    process: async ([f], o) => [{ text: await PDF.extractText(f, { pages: o.pages }) }] },
  { id: 'pdf-metadata', name: 'PDF Metadata Editor', cat: 'pdf', desc: 'View and change title, author, subject and keywords, or strip creator info.', tags: 'properties info title author', accept: '.pdf,application/pdf',
    options: [opt('title', 'Title (blank = keep)', 'text', ''), opt('author', 'Author (blank = keep)', 'text', ''), opt('subject', 'Subject (blank = keep)', 'text', ''), opt('keywords', 'Keywords, comma separated', 'text', ''), opt('strip', 'Clear creator & producer', 'checkbox', false)],
    process: async ([f], o) => { const before = await PDF.getInfo(f); const changes = Object.fromEntries(['title', 'author', 'subject', 'keywords'].filter(k => o[k]).map(k => [k, o[k]])); const res = [{ text: Object.entries(before).map(([k, v]) => `${k.padEnd(10)} ${Array.isArray(v) ? v.join(', ') : v || '—'}`).join('\n') }]; if (Object.keys(changes).length || o.strip) res.push({ blob: await PDF.setInfo(f, { ...changes, strip: o.strip }), name: pdfName(f, '-edited') }); return res; } },
];

async function scanQR(blob) {
  const { default: jsQR } = await import('jsqr');
  const bmp = await IMG.decode(blob);
  for (const scale of [1, 0.5, 2]) {
    const w = Math.min(2400, bmp.width * scale), h = bmp.height * w / bmp.width;
    const c = IMG.canvas(w, h), ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height), r = jsQR(d.data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
    if (r) return r.data;
  }
  throw new Error('No QR code found. Try a sharper or tighter crop.');
}
export { scanQR };

// ICO container holding PNG images (supported by all modern browsers).
async function makeIco(blobs, sizes) {
  const datas = await Promise.all(blobs.map(b => b.arrayBuffer()));
  const header = 6 + 16 * datas.length, total = header + datas.reduce((s, d) => s + d.byteLength, 0);
  const buf = new ArrayBuffer(total), v = new DataView(buf); v.setUint16(2, 1, true); v.setUint16(4, datas.length, true);
  let off = header;
  datas.forEach((d, i) => { const e = 6 + 16 * i, s = sizes[i] >= 256 ? 0 : sizes[i]; v.setUint8(e, s); v.setUint8(e + 1, s); v.setUint16(e + 4, 1, true); v.setUint16(e + 6, 32, true); v.setUint32(e + 8, d.byteLength, true); v.setUint32(e + 12, off, true); new Uint8Array(buf, off).set(new Uint8Array(d)); off += d.byteLength; });
  return new Blob([buf], { type: 'image/x-icon' });
}
