// Toolbar popup: search tools, run quick actions on the current tab (via activeTab) and open the agent.
import { el, $, download, copyText, toast } from '../shared/ui.js';
import { TOOLS, byId, catOf, search } from '../tools/index.js';
import { getSettings, applyTheme } from '../shared/settings.js';
import { runInTab, dataURLToBlob } from '../shared/browser.js';
import { pageLinks, pageSnapshot, pageMeta } from '../shared/pagefns.js';
import { qrBlob } from '../tools/custom.js';

const openTool = (id, extra = '') => { chrome.tabs.create({ url: chrome.runtime.getURL(`app/app.html#/tool/${id}${extra}`) }); window.close(); };
let tab;

async function init() {
  applyTheme((await getSettings()).theme);
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const q = $('#q'), results = $('#results');
  let sel = 0, hits = [];
  const draw = () => { results.replaceChildren(...hits.map((t, i) => el('a', { href: '#', class: i === sel ? 'sel' : '', onclick: e => { e.preventDefault(); openTool(t.id); } }, el('span', { class: 'dot', style: { '--c': catOf(t.cat).color } }), t.name, el('small', {}, catOf(t.cat).name)))); };
  q.placeholder = `Search ${TOOLS.length} tools…`;
  q.addEventListener('input', () => { hits = q.value.trim() ? search(q.value).slice(0, 7) : []; sel = 0; draw(); });
  q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, hits.length - 1); draw(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    if (e.key === 'Enter' && hits[sel]) openTool(hits[sel].id);
  });
  $('#quick').append(...['image-compress', 'pdf-merge', 'pdf-compress', 'image-to-pdf', 'heic-to-jpg', 'json-format', 'jwt-decode', 'qr-generate', 'word-count', 'color-picker'].map(id => el('a', { class: 'chip', href: '#', onclick: e => { e.preventDefault(); openTool(id); } }, el('span', { class: 'dot', style: { '--c': catOf(byId[id].cat).color } }), byId[id].name)));
  $('#open').addEventListener('click', () => { chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') }); window.close(); });
  const isWeb = /^https?:|^file:/.test(tab?.url || '');
  if (!isWeb) document.querySelectorAll('.act:not(.primary)').forEach(b => { b.disabled = true; b.title = 'Not available on this kind of page'; });
  document.querySelectorAll('.act').forEach(b => b.addEventListener('click', () => act(b.dataset.act).catch(e => { $('#out').replaceChildren(el('span', { class: 'error' }, e.message)); })));
}

async function act(what) {
  const out = $('#out');
  switch (what) {
    case 'agent': await chrome.sidePanel.open({ windowId: tab.windowId }); window.close(); return;
    case 'shot': { const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }); download(await dataURLToBlob(url), `screenshot-${Date.now()}.png`); out.replaceChildren(el('span', {}, '✓ Screenshot downloaded')); return; }
    case 'qr': { const b = await qrBlob(tab.url, { size: 400 }); out.replaceChildren(el('img', { src: URL.createObjectURL(b), alt: 'QR code for this page' }), el('button', { class: 'btn small', onclick: () => download(b, 'page-qr.png') }, 'Download PNG')); return; }
    case 'links': { const l = await runInTab(tab.id, pageLinks); const csv = 'text,url\n' + l.map(x => `"${x.text.replace(/"/g, '""')}","${x.href}"`).join('\n'); download(new Blob([csv], { type: 'text/csv' }), 'links.csv'); out.replaceChildren(el('span', {}, `✓ ${l.length} links saved to links.csv`)); return; }
    case 'text': { const s = await runInTab(tab.id, pageSnapshot, [200000]); await copyText(s.text); out.replaceChildren(el('span', {}, `✓ Copied ${(s.text.match(/\S+/g) || []).length} words`)); return; }
    case 'seo': { const m = await runInTab(tab.id, pageMeta); const li = (ok, t) => el('li', { style: { color: ok ? 'var(--ok)' : 'var(--warn)' } }, t); out.replaceChildren(el('ul', {}, li(m.titleLength >= 15 && m.titleLength <= 65, `Title: ${m.titleLength} chars`), li(m.descriptionLength >= 50 && m.descriptionLength <= 165, `Description: ${m.descriptionLength} chars`), li(m.h1.length === 1, `H1 headings: ${m.h1.length}`), li(m.imagesMissingAlt === 0, `Images without alt: ${m.imagesMissingAlt}/${m.images}`), li(true, `${m.words} words · ${m.readingMinutes} min read`))); return; }
  }
}
init();
