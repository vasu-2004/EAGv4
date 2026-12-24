// Image engine: decode → transform on a canvas → encode. Pure browser APIs, nothing uploaded.
export const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export function isHeic(file) { return /\.(heic|heif)$/i.test(file.name || '') || /image\/hei[cf]/.test(file.type); }

export async function decode(blob) {
  if (isHeic(blob)) {
    const { default: heic2any } = await import('heic2any');
    blob = await heic2any({ blob, toType: 'image/png' });
    if (Array.isArray(blob)) blob = blob[0];
  }
  if (blob.type === 'image/svg+xml' || /\.svg$/i.test(blob.name || '')) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024;
      const c = canvas(w, h); c.getContext('2d').drawImage(img, 0, 0, w, h);
      return createImageBitmap(c);
    } finally { URL.revokeObjectURL(url); }
  }
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

export function canvas(w, h) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
export async function toBlob(c, type = 'image/png', quality = 0.9) {
  if (c.convertToBlob) return c.convertToBlob({ type, quality });
  return new Promise(r => c.toBlob(r, type, quality));
}

// Encode, optionally searching for the highest quality that fits maxKB.
export async function encode(c, type, quality = 0.9, maxKB) {
  if (!maxKB) return toBlob(c, type, quality);
  const limit = maxKB * 1024;
  if (type === 'image/png') { // PNG is lossless: shrink dimensions until it fits
    let cur = c, blob = await toBlob(cur, type);
    for (let i = 0; i < 12 && blob.size > limit; i++) {
      const s = Math.max(0.3, Math.sqrt(limit / blob.size) * 0.95);
      const n = canvas(cur.width * s, cur.height * s); n.getContext('2d').drawImage(cur, 0, 0, n.width, n.height);
      cur = n; blob = await toBlob(cur, type);
    }
    return blob;
  }
  let lo = 0.05, hi = Math.min(0.95, quality), best = await toBlob(c, type, lo);
  if (best.size > limit) { // even lowest quality is too big: scale down and retry
    const s = Math.max(0.2, Math.sqrt(limit / best.size) * 0.9);
    const n = canvas(c.width * s, c.height * s); n.getContext('2d').drawImage(c, 0, 0, n.width, n.height);
    return encode(n, type, quality, maxKB);
  }
  for (let i = 0; i < 8; i++) {
    const q = (lo + hi) / 2, b = await toBlob(c, type, q);
    if (b.size <= limit) { best = b; lo = q; } else hi = q;
  }
  const top = await toBlob(c, type, hi);
  return top.size <= limit ? top : best;
}

/**
 * ops: { width, height, percent, rotate, flipH, flipV, crop:{x,y,w,h} | aspect:'1:1',
 *        grayscale, brightness, contrast, saturate, blur, sepia, invert,
 *        watermark:{text,size,opacity,position}, format, quality, maxKB, background }
 */
export async function processImage(blob, ops = {}) {
  const bmp = await decode(blob);
  let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
  if (ops.crop && ops.crop.w && ops.crop.h) ({ x: sx = 0, y: sy = 0, w: sw, h: sh } = ops.crop);
  else if (ops.aspect) {
    const [aw, ah] = String(ops.aspect).split(':').map(Number);
    if (aw && ah) { const target = aw / ah; if (sw / sh > target) { const nw = sh * target; sx = (sw - nw) / 2; sw = nw; } else { const nh = sw / target; sy = (sh - nh) / 2; sh = nh; } }
  }
  let w = sw, h = sh;
  if (ops.percent) { w = sw * ops.percent / 100; h = sh * ops.percent / 100; }
  if (ops.width && ops.height) {
    if (ops.fit === 'stretch') { w = ops.width; h = ops.height; }
    else { const s = Math.min(ops.width / sw, ops.height / sh); w = sw * s; h = sh * s; }
  } else if (ops.width) { w = ops.width; h = sh * ops.width / sw; }
  else if (ops.height) { h = ops.height; w = sw * ops.height / sh; }
  const rot = ((+ops.rotate || 0) % 360 + 360) % 360, swap = rot === 90 || rot === 270;
  const c = canvas(swap ? h : w, swap ? w : h), ctx = c.getContext('2d');
  const type = MIME[ops.format] || ops.format || (blob.type in EXT ? blob.type : 'image/png');
  if (type === 'image/jpeg') { ctx.fillStyle = ops.background || '#ffffff'; ctx.fillRect(0, 0, c.width, c.height); }
  const f = [];
  if (ops.grayscale) f.push('grayscale(1)'); if (ops.sepia) f.push('sepia(1)'); if (ops.invert) f.push('invert(1)');
  if (ops.brightness != null && ops.brightness !== 100) f.push(`brightness(${ops.brightness}%)`);
  if (ops.contrast != null && ops.contrast !== 100) f.push(`contrast(${ops.contrast}%)`);
  if (ops.saturate != null && ops.saturate !== 100) f.push(`saturate(${ops.saturate}%)`);
  if (ops.blur) f.push(`blur(${ops.blur}px)`);
  if (f.length) ctx.filter = f.join(' ');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(c.width / 2, c.height / 2); ctx.rotate(rot * Math.PI / 180); ctx.scale(ops.flipH ? -1 : 1, ops.flipV ? -1 : 1);
  ctx.drawImage(bmp, sx, sy, sw, sh, -w / 2, -h / 2, w, h);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.filter = 'none';
  if (ops.watermark?.text) drawWatermark(ctx, c.width, c.height, ops.watermark);
  bmp.close?.();
  return encode(c, type, ops.quality ?? 0.9, ops.maxKB);
}

function drawWatermark(ctx, W, H, { text, size = 4, opacity = 0.35, position = 'bottom-right', color = '#ffffff' }) {
  const px = Math.max(12, Math.round(Math.min(W, H) * size / 100));
  ctx.font = `600 ${px}px system-ui, sans-serif`; ctx.globalAlpha = opacity; ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = Math.max(1, px / 14);
  const m = px * 0.8, tw = ctx.measureText(text).width;
  if (position === 'tile') {
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(-Math.PI / 6);
    for (let y = -H; y < H; y += px * 4) for (let x = -W; x < W; x += tw + px * 3) { ctx.strokeText(text, x, y); ctx.fillText(text, x, y); }
    ctx.restore();
  } else {
    const x = position.includes('left') ? m : position.includes('center') ? (W - tw) / 2 : W - tw - m;
    const y = position.startsWith('top') ? m + px : position === 'center' ? H / 2 : H - m;
    ctx.strokeText(text, x, y); ctx.fillText(text, x, y);
  }
  ctx.globalAlpha = 1;
}

export async function dimensions(blob) { const b = await decode(blob); const r = { width: b.width, height: b.height }; b.close?.(); return r; }

// Dominant colors via simple k-means on a downsampled copy.
export async function palette(blob, k = 6) {
  const bmp = await decode(blob), s = Math.min(1, 120 / Math.max(bmp.width, bmp.height));
  const c = canvas(bmp.width * s, bmp.height * s), ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data, px = [];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) px.push([d[i], d[i + 1], d[i + 2]]);
  let cent = Array.from({ length: k }, (_, i) => px[Math.floor((i + 0.5) * px.length / k)] || [0, 0, 0]);
  let counts = [];
  for (let it = 0; it < 10; it++) {
    const sum = cent.map(() => [0, 0, 0, 0]);
    for (const p of px) { let bi = 0, bd = Infinity; cent.forEach((q, i) => { const dd = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (dd < bd) { bd = dd; bi = i; } }); const t = sum[bi]; t[0] += p[0]; t[1] += p[1]; t[2] += p[2]; t[3]++; }
    cent = sum.map((t, i) => t[3] ? [t[0] / t[3], t[1] / t[3], t[2] / t[3]] : cent[i]); counts = sum.map(t => t[3]);
  }
  return cent.map((q, i) => ({ hex: '#' + q.map(v => Math.round(v).toString(16).padStart(2, '0')).join(''), share: counts[i] / px.length }))
    .filter(x => x.share > 0).sort((a, b) => b.share - a.share);
}

// Print sheet of identical ID photos (default: 2×2 in photos on a 4×6 in sheet at 300 dpi).
export async function photoSheet(blob, { photoW = 2, photoH = 2, sheetW = 6, sheetH = 4, dpi = 300, gap = 0.1, cutLines = true } = {}) {
  const bmp = await decode(blob);
  const W = sheetW * dpi, H = sheetH * dpi, pw = photoW * dpi, ph = photoH * dpi, g = gap * dpi;
  const cols = Math.max(1, Math.floor((W + g) / (pw + g))), rows = Math.max(1, Math.floor((H + g) / (ph + g)));
  const c = canvas(W, H), ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  // center-crop the source to the photo aspect ratio
  const target = pw / ph; let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
  if (sw / sh > target) { const nw = sh * target; sx = (sw - nw) / 2; sw = nw; } else { const nh = sw / target; sy = (sh - nh) / 2; sh = nh; }
  const ox = (W - (cols * pw + (cols - 1) * g)) / 2, oy = (H - (rows * ph + (rows - 1) * g)) / 2;
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const x = ox + q * (pw + g), y = oy + r * (ph + g);
    ctx.drawImage(bmp, sx, sy, sw, sh, x, y, pw, ph);
    if (cutLines) { ctx.strokeStyle = '#bbb'; ctx.lineWidth = 2; ctx.strokeRect(x, y, pw, ph); }
  }
  return { blob: await toBlob(c, 'image/jpeg', 0.95), count: rows * cols };
}

export async function resizeSquare(blob, size, type = 'image/png') {
  const bmp = await decode(blob), c = canvas(size, size), ctx = c.getContext('2d');
  const s = Math.min(size / bmp.width, size / bmp.height), w = bmp.width * s, h = bmp.height * s;
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, (size - w) / 2, (size - h) / 2, w, h);
  return toBlob(c, type);
}

// Overlay the areas that short-form video UIs cover (approximate, platform-neutral guide).
export async function safeZoneOverlay(blob, preset = 'shorts') {
  const bmp = await decode(blob), W = 1080, H = 1920, c = canvas(W, H), ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const s = Math.max(W / bmp.width, H / bmp.height); ctx.drawImage(bmp, (W - bmp.width * s) / 2, (H - bmp.height * s) / 2, bmp.width * s, bmp.height * s);
  const Z = { shorts: { top: 0.1, bottom: 0.2, right: 0.13, left: 0.04 }, reels: { top: 0.12, bottom: 0.25, right: 0.14, left: 0.05 }, tiktok: { top: 0.1, bottom: 0.22, right: 0.15, left: 0.04 } }[preset] || {};
  ctx.fillStyle = 'rgba(239,68,68,.35)';
  ctx.fillRect(0, 0, W, H * Z.top); ctx.fillRect(0, H * (1 - Z.bottom), W, H * Z.bottom);
  ctx.fillRect(W * (1 - Z.right), H * Z.top, W * Z.right, H * (1 - Z.top - Z.bottom)); ctx.fillRect(0, H * Z.top, W * Z.left, H * (1 - Z.top - Z.bottom));
  ctx.strokeStyle = '#22c55e'; ctx.lineWidth = 6; ctx.setLineDash([24, 14]);
  ctx.strokeRect(W * Z.left, H * Z.top, W * (1 - Z.left - Z.right), H * (1 - Z.top - Z.bottom));
  ctx.setLineDash([]); ctx.fillStyle = '#fff'; ctx.font = '600 40px system-ui'; ctx.fillText('SAFE AREA', W * Z.left + 24, H * Z.top + 60);
  return toBlob(c, 'image/png');
}

export async function blobToDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
