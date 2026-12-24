// Small DOM + file helpers shared by every page.
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) p.startsWith('--') ? n.style.setProperty(p, x) : (n.style[p] = x);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'html') n.innerHTML = v; // only used with trusted, static markup
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return n;
}
export const $ = (s, r = document) => r.querySelector(s);
export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
export function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); }
  catch { toast('Copy failed — select and copy manually'); }
}
let toastTimer;
export function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = el('div', { id: 'toast', role: 'status' }); document.body.append(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
export function baseName(name = 'file') { return name.replace(/\.[^.]+$/, ''); }
// A drop zone + file input. onFiles receives an array of File objects.
export function dropZone({ accept = '*', multiple = false, label = 'Drop files here or click to choose', onFiles }) {
  const input = el('input', { type: 'file', accept, multiple, hidden: true });
  const zone = el('div', { class: 'drop', tabindex: 0, role: 'button' }, el('div', { class: 'drop-icon' }, '⬆'), el('div', {}, label), el('small', {}, 'Files never leave this device'));
  const pick = () => input.click();
  zone.addEventListener('click', pick);
  zone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('over'); const f = [...e.dataTransfer.files]; if (f.length) onFiles(multiple ? f : f.slice(0, 1)); });
  input.addEventListener('change', () => { if (input.files.length) onFiles([...input.files]); input.value = ''; });
  zone.append(input);
  return zone;
}
export function field(label, control, hint) {
  return el('label', { class: 'field' }, el('span', {}, label), control, hint ? el('small', {}, hint) : null);
}
export function select(choices, value) {
  return el('select', {}, choices.map(c => { const [v, l] = Array.isArray(c) ? c : [c, c]; return el('option', { value: v, selected: String(v) === String(value) }, l); }));
}
export function resultCard(blob, name, extra) {
  const url = URL.createObjectURL(blob);
  const isImg = blob.type.startsWith('image/');
  return el('div', { class: 'result' },
    isImg ? el('img', { src: url, alt: name }) : el('div', { class: 'file-badge' }, (name.split('.').pop() || '').toUpperCase()),
    el('div', { class: 'result-meta' }, el('b', {}, name), el('span', {}, formatBytes(blob.size)), extra ? el('span', { class: 'muted' }, extra) : null),
    el('button', { class: 'btn primary', onclick: () => download(blob, name) }, 'Download'));
}
