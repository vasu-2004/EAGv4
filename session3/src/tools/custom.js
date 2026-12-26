// Tools with their own interface: QR generator, color picker and the page tools that work on an open tab.
import QRCode from 'qrcode';
import { el, field, select, download, copyText, toast, resultCard } from '../shared/ui.js';
import { activeWebTab, webTabs, runInTab, hasAllSites, requestAllSites, screenshotTab, dataURLToBlob } from '../shared/browser.js';
import { pageLinks, pageMeta, pageSnapshot } from '../shared/pagefns.js';
import { csv } from '../core/csv.js';
import { findImages, captureImages, MAX_IMAGES } from '../agent/images.js';

export async function qrBlob(text, { size = 512, dark = '#111111', light = '#ffffff', ecc = 'M', format = 'png' } = {}) {
  if (format === 'svg') return new Blob([await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: ecc, margin: 2, color: { dark, light } })], { type: 'image/svg+xml' });
  const url = await QRCode.toDataURL(text, { width: size, errorCorrectionLevel: ecc, margin: 2, color: { dark, light } });
  return (await fetch(url)).blob();
}

function qrTool(root) {
  const text = el('textarea', { rows: 3, placeholder: 'Text, link, Wi-Fi config…' });
  const size = el('input', { type: 'number', value: 512, min: 128, max: 2048 });
  const dark = el('input', { type: 'color', value: '#111111' }), light = el('input', { type: 'color', value: '#ffffff' });
  const ecc = select([['L', 'Low'], ['M', 'Medium'], ['Q', 'Quartile'], ['H', 'High']], 'M');
  const ssid = el('input', { placeholder: 'Wi-Fi name (optional)' }), pass = el('input', { placeholder: 'Wi-Fi password' });
  const out = el('div', { class: 'results' });
  const make = async () => {
    let t = text.value.trim();
    if (ssid.value.trim()) t = `WIFI:T:WPA;S:${ssid.value.replace(/([\\;,:"])/g, '\\$1')};P:${pass.value.replace(/([\\;,:"])/g, '\\$1')};;`;
    if (!t) return toast('Enter some text or a link first');
    out.replaceChildren();
    const png = await qrBlob(t, { size: +size.value, dark: dark.value, light: light.value, ecc: ecc.value });
    const svg = await qrBlob(t, { dark: dark.value, light: light.value, ecc: ecc.value, format: 'svg' });
    out.append(resultCard(png, 'qr-code.png'), resultCard(svg, 'qr-code.svg'));
  };
  const handoff = window.__handoff; window.__handoff = null;
  if (handoff?.text) { text.value = handoff.text; setTimeout(make); }
  else activeWebTab().then(t => { if (t && !text.value) text.value = t.url; }).catch(() => {});
  root.append(field('Content', text), el('details', { class: 'more' }, el('summary', {}, 'Wi-Fi network instead'), el('div', { class: 'grid2' }, ssid, pass)),
    el('div', { class: 'grid4' }, field('Size (px)', size), field('Foreground', dark), field('Background', light), field('Error correction', ecc)),
    el('button', { class: 'btn primary', onclick: make }, 'Create QR code'), out);
}

function pickerTool(root) {
  const out = el('div', { class: 'swatches' });
  const history = JSON.parse(localStorage.getItem('pickedColors') || '[]');
  const show = () => out.replaceChildren(...history.map(h => el('button', { class: 'swatch', style: { '--c': h }, title: 'Copy ' + h, onclick: () => copyText(h) }, h)));
  show();
  const pick = async () => {
    if (!('EyeDropper' in window)) return toast('This Chrome version has no EyeDropper support');
    try { const { sRGBHex } = await new EyeDropper().open(); history.unshift(sRGBHex); history.splice(16); localStorage.setItem('pickedColors', JSON.stringify(history)); show(); copyText(sRGBHex); } catch { /* cancelled */ }
  };
  root.append(el('p', { class: 'muted' }, 'Pick any color on your screen — other tabs and apps included. The HEX code is copied automatically.'), el('button', { class: 'btn primary', onclick: pick }, '◉ Pick a color'), out);
}

// ---- page tools: pick a tab, make sure we may read it, run something ----
function tabPicker(root, label, run) {
  const sel = el('select', {});
  const status = el('div', { class: 'perm' });
  const out = el('div', { class: 'page-out' });
  const refresh = async () => {
    const tabs = await webTabs();
    sel.replaceChildren(...tabs.map(t => el('option', { value: t.id }, (t.title || t.url).slice(0, 90))));
    if (!tabs.length) sel.append(el('option', { value: '' }, 'No web pages open'));
    const ok = await hasAllSites();
    status.replaceChildren(ok ? el('span', { class: 'muted' }, 'Toolnest can read your open tabs.') :
      el('span', {}, 'To read tabs from here, Toolnest needs site access. ', el('button', { class: 'btn small', onclick: async () => { if (await requestAllSites()) refresh(); } }, 'Allow access'), el('span', { class: 'muted' }, ' (Or open Toolnest from the toolbar on that page.)')));
  };
  refresh();
  root.append(el('div', { class: 'row' }, field('Tab', sel), el('button', { class: 'btn', onclick: refresh }, '↻')), status,
    el('button', { class: 'btn primary', onclick: async () => { out.replaceChildren(el('p', { class: 'muted' }, 'Working…')); try { const tab = await chrome.tabs.get(+sel.value); out.replaceChildren(); await run(tab, out); } catch (e) { out.replaceChildren(el('p', { class: 'error' }, e.message)); } } }, label), out);
}

async function imagesTool(tab, out) {
  const { images } = await findImages(tab), results = el('div', { class: 'results' });
  const zip = el('button', { class: 'btn primary', disabled: !images.length, onclick: async () => {
    zip.disabled = true; results.replaceChildren(el('p', { class: 'muted' }, 'Capturing images…'));
    try {
      const { name, blob, rows, captured } = await captureImages(tab, images), missed = rows.filter(r => !r.file);
      results.replaceChildren(blob ? resultCard(blob, name, `${captured} of ${rows.length} images`) : el('p', { class: 'error' }, 'None of the images could be fetched.'));
      if (blob) download(blob, name);
      if (missed.length) results.append(el('details', { class: 'more' }, el('summary', {}, `${missed.length} not captured`), el('ul', { class: 'list' }, missed.map(r => el('li', {}, r.src.slice(0, 200), el('small', {}, ' ' + r.status))))));
    } catch (e) { results.replaceChildren(el('p', { class: 'error' }, e.message)); }
    zip.disabled = false;
  } }, 'Download ZIP with captions');
  out.append(el('p', {}, `${images.length} images, ${images.filter(i => i.caption).length} with a caption${images.length > MAX_IMAGES ? `. The ZIP holds the first ${MAX_IMAGES}.` : ''}`),
    el('div', { class: 'row' }, zip, el('button', { class: 'btn', onclick: () => copyText(images.map(i => i.src).join('\n')) }, 'Copy all URLs')), results,
    el('div', { class: 'thumbs' }, images.slice(0, 300).map(i => el('a', { href: i.src, target: '_blank', rel: 'noopener', title: i.caption }, el('img', { src: i.src, alt: i.alt, loading: 'lazy', referrerpolicy: 'no-referrer' }), el('span', { class: 'cap' }, i.caption || 'No caption'), el('small', {}, i.width ? `${i.width}×${i.height}` : 'Size unknown')))));
}

export const CUSTOM_TOOLS = [
  { id: 'qr-generate', name: 'QR Code Generator', cat: 'images', desc: 'Create QR codes for links, text or Wi-Fi logins as PNG or SVG.', tags: 'barcode wifi link share', render: qrTool },
  { id: 'color-picker', name: 'Screen Color Picker', cat: 'images', desc: 'Grab any color from your screen with an eyedropper.', tags: 'eyedropper hex color picker', render: pickerTool },
  { id: 'page-screenshot', name: 'Screenshot Tab', cat: 'page', desc: 'Capture the visible part of an open tab as PNG.', tags: 'capture screen grab', render: root => tabPicker(root, 'Capture', async (tab, out) => { const blob = await dataURLToBlob(await screenshotTab(tab)); out.append(resultCard(blob, `screenshot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`)); }) },
  { id: 'page-links', name: 'Extract Page Links', cat: 'page', desc: 'List every link on a page, with text, and export as CSV.', tags: 'urls scrape href crawl', render: root => tabPicker(root, 'Extract links', async (tab, out) => { const links = await runInTab(tab.id, pageLinks); out.append(el('p', {}, `${links.length} links (${links.filter(l => l.external).length} external)`), el('div', { class: 'row' }, el('button', { class: 'btn', onclick: () => copyText(links.map(l => l.href).join('\n')) }, 'Copy URLs'), el('button', { class: 'btn', onclick: () => download(new Blob([csv([['text', 'url', 'external'], ...links.map(l => [l.text, l.href, l.external])])], { type: 'text/csv' }), 'links.csv') }, 'Download CSV')), el('ol', { class: 'list' }, links.slice(0, 500).map(l => el('li', {}, el('a', { href: l.href, target: '_blank', rel: 'noopener' }, l.text || l.href), el('small', {}, ' ' + l.href))))); }) },
  { id: 'page-images', name: 'Extract Page Images', cat: 'page', desc: 'See every image on a page with its caption, and download them all as one ZIP.', tags: 'download pictures photos scrape caption zip capture', render: root => tabPicker(root, 'Find images', imagesTool) },
  { id: 'page-seo', name: 'Page SEO & Meta Check', cat: 'page', desc: 'Title, description, headings, Open Graph tags, missing alt text and word count.', tags: 'meta tags og audit', render: root => tabPicker(root, 'Check page', async (tab, out) => { const m = await runInTab(tab.id, pageMeta); const flag = (ok, t) => el('li', { class: ok ? 'ok' : 'warn' }, (ok ? '✓ ' : '⚠ ') + t); out.append(el('ul', { class: 'checks' }, flag(m.titleLength >= 15 && m.titleLength <= 65, `Title is ${m.titleLength} characters`), flag(m.descriptionLength >= 50 && m.descriptionLength <= 165, `Meta description is ${m.descriptionLength} characters`), flag(m.h1.length === 1, `${m.h1.length} H1 heading(s)`), flag(!!m.canonical, m.canonical ? 'Canonical URL set' : 'No canonical URL'), flag(m.imagesMissingAlt === 0, `${m.imagesMissingAlt} of ${m.images} images missing alt text`), flag(!!m.openGraph['og:title'], Object.keys(m.openGraph).length ? `${Object.keys(m.openGraph).length} social tags` : 'No Open Graph tags'), flag(!!m.lang, m.lang ? `Language: ${m.lang}` : 'No lang attribute')), el('pre', { class: 'output' }, JSON.stringify(m, null, 2))); }) },
  { id: 'page-text', name: 'Page to Clean Text', cat: 'page', desc: 'Pull readable text from a page (main article first) to copy or count.', tags: 'reader extract article copy', render: root => tabPicker(root, 'Get text', async (tab, out) => { const s = await runInTab(tab.id, pageSnapshot, [200000]); const words = (s.text.match(/\S+/g) || []).length; out.append(el('p', {}, `${words} words · about ${Math.max(1, Math.round(words / 230))} min read`), el('div', { class: 'row' }, el('button', { class: 'btn', onclick: () => copyText(s.text) }, 'Copy text'), el('button', { class: 'btn', onclick: () => download(new Blob([`${s.title}\n${s.url}\n\n${s.text}`], { type: 'text/plain' }), 'page.txt') }, 'Download .txt')), el('pre', { class: 'output' }, s.text.slice(0, 20000))); }) },
];
