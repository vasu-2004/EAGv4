// Functions injected into web pages with chrome.scripting.executeScript.
// Each must be fully self-contained: no references to anything outside its own body.

/** `start`: a character position, or `heading`: words of a heading to start from. */
export function pageSnapshot(maxChars = 30000, start = 0, heading = '') {
  const pick = () => document.querySelector('article, main, [role=main]') || document.body;
  const root = pick();
  const text = (root?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
  const meta = n => document.querySelector(`meta[name="${n}"], meta[property="${n}"]`)?.content || '';
  const all = [...document.querySelectorAll('h1, h2, h3')], flat = t => t.replace(/\s+/g, ' ').trim().toLowerCase();
  if (heading) {
    const want = flat(heading), heads = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')].map(h => h.innerText.trim()).filter(Boolean);
    const at = heads.findIndex(h => flat(h) === want), hit = heads[at < 0 ? heads.findIndex(h => flat(h).includes(want)) : at];
    if (!hit) return { error: `No heading with “${heading}”.`, headings: heads.slice(0, 80).map(h => h.slice(0, 140)) };
    const nth = heads.slice(0, heads.indexOf(hit)).filter(h => h.includes(hit)).length; // the same words may stand in an earlier heading
    const line = hit.split('\n')[0], spots = []; for (let i = text.indexOf(line); i >= 0; i = text.indexOf(line, i + line.length)) if ((!i || text[i - 1] === '\n') && /^\s*(\n|$)/.test(text.slice(i + line.length, i + line.length + 3))) spots.push(i);
    start = spots[Math.min(nth, spots.length - 1)] ?? Math.max(0, text.indexOf(line));
  }
  if (start > 0) { const part = text.slice(start, start + maxChars); return { title: document.title, url: location.href, start, text: part, truncated: start + part.length < text.length, totalChars: text.length }; }
  return {
    title: document.title, url: location.href, lang: document.documentElement.lang || '',
    description: meta('description') || meta('og:description'),
    selection: String(getSelection() || '').trim().slice(0, 8000),
    headings: all.slice(0, 40).map(h => `${h.tagName}: ${h.innerText.trim().slice(0, 140)}`), ...(all.length > 40 ? { more_headings: all.length - 40 } : {}),
    text: text.slice(0, maxChars), truncated: text.length > maxChars, totalChars: text.length,
  };
}

/** Buttons and script-driven links that download something, including ones inside closed menus. */
export function downloadControls() {
  const out = [];
  for (const e of document.querySelectorAll('a, button, [role=button], [role=menuitem]')) {
    const label = (e.textContent || e.getAttribute('aria-label') || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const real = e.tagName === 'A' && /^https?:/.test(e.href) && e.href.split('#')[0] !== location.href.split('#')[0]; // has its own address
    if (!real && (/download|save as|export/i.test(label) || e.hasAttribute('download')) && !out.includes(label)) out.push(label || '(no label)');
    if (out.length >= 15) break;
  }
  return out;
}

export function pageLinks() {
  const seen = new Set(), out = [];
  for (const a of document.querySelectorAll('a[href]')) {
    let href; try { href = new URL(a.getAttribute('href'), location.href).href; } catch { continue; }
    if (!/^https?:/.test(href) || seen.has(href)) continue;
    seen.add(href);
    out.push({ text: (a.innerText || a.title || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 120), href, external: new URL(href).host !== location.host });
  }
  return out;
}

/** Every image on the page in order, with the caption the page gives it. */
export function pageImages() {
  const seen = new Map(), clean = t => { t = String(t || '').trim().replace(/\s+/g, ' '); return t.length > 2000 ? t.slice(0, 2000) + '…' : t; };
  const textOf = e => clean(e?.innerText || e?.textContent);
  const nearby = img => { // an element marked as a caption, in a box that holds only this image
    for (let e = img.parentElement, n = 0; e && e !== document.body && n < 4 && e.querySelectorAll('img').length === 1; e = e.parentElement, n++)
      for (const c of e.querySelectorAll('[class*="caption" i], .gallerytext')) if (!c.contains(img) && textOf(c)) return textOf(c);
    return '';
  };
  const figureText = img => { // books often put the caption in a plain heading inside the figure
    const f = img.closest('figure, .figure'), t = f && f.querySelectorAll('img').length === 1 ? textOf(f) : '';
    return t.length <= 500 ? t : '';
  };
  const captionOf = img => {
    const tries = [['figcaption', () => textOf(img.closest('figure')?.querySelector('figcaption'))],
      ['aria-describedby', () => clean((img.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean).map(id => textOf(document.getElementById(id))).join(' '))],
      ['caption element', () => nearby(img)], ['figure text', () => figureText(img)], ['alt', () => clean(img.alt)], ['title', () => clean(img.title)]];
    for (const [caption_source, get] of tries) { const caption = get(); if (caption) return { caption, caption_source }; }
    return { caption: '', caption_source: '' };
  };
  for (const img of document.images) {
    let src = img.currentSrc || img.src, waiting = false;
    if (!src || src.startsWith('data:')) { // a lazy image that has not loaded: its address is kept in a data attribute
      const later = img.dataset.src || (img.dataset.srcset || '').trim().split(/\s+/)[0].replace(/,$/, '');
      if (later) try { src = new URL(later, document.baseURI).href; waiting = true; } catch { /* keep what there is */ }
    }
    if (!src || src.startsWith('data:image/gif')) continue;
    const found = captionOf(img), old = seen.get(src);
    if (old) { if (!old.caption) Object.assign(old, found, { alt: old.alt || img.alt || '' }); continue; }
    seen.set(src, { src, alt: img.alt || '', width: waiting ? 0 : img.naturalWidth, height: waiting ? 0 : img.naturalHeight, ...found });
  }
  return [...seen.values()];
}

/** Scroll through the page so images that load on scroll appear, then go back to where the user was. */
export async function loadLazyImages() {
  const x = scrollX, y = scrollY, end = Date.now() + 10000, sleep = ms => new Promise(r => setTimeout(r, ms));
  const go = (left, top) => scrollTo({ left, top, behavior: 'instant' });
  for (let top = 0; top < document.documentElement.scrollHeight && Date.now() < end; top += Math.max(200, innerHeight * 0.9)) { go(x, top); await sleep(120); }
  const settle = Math.min(end, Date.now() + 2000);
  while (Date.now() < settle && [...document.images].some(i => !i.complete && i.loading !== 'lazy')) await sleep(100);
  go(x, y);
  return true;
}

export function pageMeta() {
  const m = {};
  for (const el of document.querySelectorAll('meta[name], meta[property]')) m[el.getAttribute('name') || el.getAttribute('property')] = el.content;
  const words = (document.body?.innerText.match(/\S+/g) || []).length;
  return {
    title: document.title, titleLength: document.title.length, url: location.href,
    description: m.description || '', descriptionLength: (m.description || '').length,
    canonical: document.querySelector('link[rel=canonical]')?.href || '', robots: m.robots || '', lang: document.documentElement.lang || '',
    h1: [...document.querySelectorAll('h1')].map(h => h.innerText.trim()), h2Count: document.querySelectorAll('h2').length,
    images: document.images.length, imagesMissingAlt: [...document.images].filter(i => !i.alt).length,
    links: document.querySelectorAll('a[href]').length, words, readingMinutes: Math.max(1, Math.round(words / 230)),
    openGraph: Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith('og:') || k.startsWith('twitter:'))),
  };
}

export function findInPage(query, max = 20) {
  const q = String(query).toLowerCase(), text = document.body.innerText, low = text.toLowerCase(), out = [];
  let i = low.indexOf(q);
  while (i >= 0 && out.length < max) { out.push(text.slice(Math.max(0, i - 120), i + q.length + 120).replace(/\s+/g, ' ')); i = low.indexOf(q, i + q.length); }
  return { query, count: out.length, snippets: out };
}

// Number every visible interactive element so the agent can refer to it by id.
/** Every element gets a number; `filter` (words in its label or address) and `offset` choose which ones are returned. */
export function listInteractive(limit = 150, filter = '', offset = 0) {
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [contenteditable=true], summary';
  const out = []; let n = 0;
  document.querySelectorAll('[data-toolnest-id]').forEach(e => e.removeAttribute('data-toolnest-id'));
  for (const e of document.querySelectorAll(sel)) {
    const r = e.getBoundingClientRect(), st = getComputedStyle(e);
    const hidden = r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none';
    if (hidden && !(e.matches('a, button, [role=menuitem]') && /download|export|save as/i.test(e.textContent))) continue; // download links in closed menus are still useful
    const id = ++n; e.setAttribute('data-toolnest-id', id);
    const label = (e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || e.title || e.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const want = filter.toLowerCase(), more = want && !label.toLowerCase().includes(want) ? [e.getAttribute('aria-label'), e.title, e.id, e.getAttribute('href'), e.getAttribute('rel')].filter(Boolean).join(' ').toLowerCase() : '';
    if (want && !label.toLowerCase().includes(want) && !more.includes(want)) continue;
    out.push({ id, tag: e.tagName.toLowerCase(), type: e.type || e.getAttribute('role') || '', label, ...(label ? {} : { icon: (e.querySelector('[class*=icon], svg, img, i')?.getAttribute('class') || e.id || '').slice(0, 60) }), ...(hidden ? { inClosedMenu: true } : { inView: r.top < innerHeight && r.bottom > 0 }) });
  }
  return { total: n, matching: out.length, elements: out.slice(offset, offset + limit) };
}

export function elementLabel(id) {
  const e = document.querySelector(`[data-toolnest-id="${id}"]`);
  return (e?.textContent || e?.getAttribute('aria-label') || e?.placeholder || e?.title || '').trim().replace(/\s+/g, ' ').slice(0, 60);
}

export function actOnElement(action, id, text) {
  const e = document.querySelector(`[data-toolnest-id="${id}"]`);
  if (!e) return { ok: false, error: `No element #${id}. Call list_page_elements again; the page may have changed.` };
  e.scrollIntoView({ block: 'center', behavior: 'instant' });
  const prev = e.style.outline; e.style.outline = '3px solid #7c3aed'; setTimeout(() => { e.style.outline = prev; }, 1200);
  if (action === 'click') { const download = e.hasAttribute('download') || /download|export|save as/i.test(e.textContent); e.click(); return { ok: true, download, did: `clicked ${e.tagName.toLowerCase()} "${(e.textContent || e.value || '').trim().slice(0, 60)}"` }; }
  if (action === 'type') {
    e.focus();
    if (e.isContentEditable) e.textContent = text;
    else { const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, text); }
    e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, did: `typed ${text.length} characters` };
  }
  if (action === 'select') {
    const o = [...(e.options || [])].find(o => o.value === text || o.text.trim() === text);
    if (!o) return { ok: false, error: 'Option not found' };
    e.value = o.value; e.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, did: `selected "${o.text.trim()}"` };
  }
  return { ok: false, error: 'Unknown action' };
}

export function scrollPage(direction) {
  const d = direction === 'top' ? -1e9 : direction === 'bottom' ? 1e9 : direction === 'up' ? -innerHeight * 0.85 : innerHeight * 0.85;
  scrollBy({ top: d, behavior: 'instant' });
  return { scrollY: Math.round(scrollY), max: Math.round(document.documentElement.scrollHeight - innerHeight) };
}

/**
 * Mark every visible occurrence of a phrase. Matching ignores case, spacing, line breaks, quote style and
 * formatting, so a phrase may run across bold text, links or lines.
 */
export function highlightText(query, scope = 'phrase') {
  // One character → its comparable form ('' drops it). Splitting accents makes both Unicode spellings match.
  const norm = c => /[\u200b-\u200d\u2060\ufeff\u00ad]/.test(c) ? '' : c.replace(/[“”„«»]/, '"').replace(/[‘’]/, "'").replace(/[–—‑]/, '-').normalize('NFD').toLowerCase();
  const blockOf = n => { let e = n.parentElement; while (e && /^inline/.test(getComputedStyle(e).display)) e = e.parentElement; return e; };
  const visible = e => { const r = e.getBoundingClientRect(); return e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && r.width > 1 && r.height > 1; };
  let q = ''; for (const c of String(query)) q += /\s/.test(c) ? (q.endsWith(' ') ? '' : ' ') : norm(c);
  q = q.trim(); if (!q) return { highlighted: 0, reason: 'empty phrase' };

  // The page's text as one string, remembering which node and offset each character came from.
  const collect = keep => {
    let text = ''; const at = []; let block = null, node;
    const put = (c, n, i, len) => { for (const x of c) { text += x; for (let k = 0; k < x.length; k++) at.push([n, i, len]); } };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) { if (node.tagName === 'BR' && !text.endsWith(' ')) put(' ', null, 0, 0); continue; }
      const p = node.parentElement; if (!p || p.closest('script,style,noscript,textarea,select') || !keep(p)) continue;
      const b = blockOf(node); if (b !== block && text && !text.endsWith(' ')) put(' ', null, 0, 0);
      block = b; let i = 0;
      for (const c of node.nodeValue) { if (/\s/.test(c)) { if (!text.endsWith(' ')) put(' ', node, i, c.length); } else put(norm(c), node, i, c.length); i += c.length; }
    }
    return { text, at };
  };
  const { text, at } = collect(visible), pieces = new Map(); let count = 0, next = 0;
  for (let i = text.indexOf(q); i >= 0 && count < 200; i = text.indexOf(q, next)) {
    count++;
    let from = i, to = i + q.length;
    if (scope === 'paragraph') { // grow to the whole paragraph, or the whole table row
      const box = n => { const b = blockOf(n); return b.closest('tr') || b; }, home = box(at.slice(i, to).find(([n]) => n)[0]);
      while (from > 0 && (!at[from - 1][0] || home.contains(at[from - 1][0]))) from--;
      while (to < at.length && (!at[to][0] || home.contains(at[to][0]))) to++;
    }
    const spans = new Map(); // node → [start, end] of this occurrence
    for (let k = from; k < to; k++) { const [n, o, len] = at[k]; if (!n) continue; const s = spans.get(n); if (s) s[1] = o + len; else spans.set(n, [o, o + len]); }
    next = to;
    for (const [n, s] of spans) { if (!pieces.has(n)) pieces.set(n, []); pieces.get(n).push(s); }
  }
  if (!count) return { highlighted: 0, reason: collect(() => true).text.includes(q) ? 'the phrase is only in a hidden part of the page, such as a closed menu' : 'the phrase is not on the page' };
  const marks = [];
  for (const [n, spans] of pieces) {
    const old = n.parentElement.closest('mark[data-toolnest]'); if (old) { marks.push(old); continue; }
    for (const [a, b] of spans.reverse()) { // from the end, so earlier offsets stay valid
      if (!n.nodeValue.slice(a, b).trim()) continue;
      const r = document.createRange(); r.setStart(n, a); r.setEnd(n, b);
      const m = document.createElement('mark'); m.dataset.toolnest = '1';
      m.style.setProperty('background', '#fde047', 'important'); m.style.setProperty('color', '#1c1917', 'important');
      r.surroundContents(m); marks.push(m);
    }
  }
  const shown = marks.filter(visible).sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
  if (!shown.length) return { highlighted: 0, reason: 'the page removed or hid the highlight' };
  shown[0].scrollIntoView({ block: 'center', behavior: 'instant' });
  return { highlighted: count };
}

// ---- Catching downloads. The first three run in the page's own world, because pages build files in script. ----
export function armDownloadCapture() {
  window.__toolnestCapture?.restore();
  const cap = { files: [], requests: [] }, blobs = new Map(), A = HTMLAnchorElement.prototype;
  const create = URL.createObjectURL, click = A.click, dispatch = A.dispatchEvent;
  // A link to a file made in the page (blob: or data:). Take the file; return true so the browser does not save it too.
  const take = a => {
    if (!/^(blob|data):/.test(a.href)) return false;
    const blob = blobs.get(a.href) || fetch(a.href).then(r => r.blob()).catch(() => null);
    cap.files.push({ name: a.download, blob }); return true;
  };
  const myCreate = function (b) { const u = create.call(URL, b); if (b instanceof Blob) blobs.set(u, b); return u; };
  const myClick = function () { if (!(!this.isConnected && this.hasAttribute('download') && take(this))) click.call(this); };
  const myDispatch = function (e) { return !this.isConnected && e.type === 'click' && this.hasAttribute('download') && take(this) ? true : dispatch.call(this, e); };
  const onClick = e => { const a = e.composedPath().find(n => n instanceof HTMLAnchorElement); if (a?.hasAttribute('download') && take(a)) e.preventDefault(); };
  URL.createObjectURL = myCreate; A.click = myClick; A.dispatchEvent = myDispatch;
  addEventListener('click', onClick, true);
  const add = list => { for (const r of list) if (/^https?:/.test(r.name)) cap.requests.push({ url: r.name, size: r.decodedBodySize }); };
  const seen = new PerformanceObserver(l => add(l.getEntries())); seen.observe({ type: 'resource' });
  cap.restore = () => {
    if (URL.createObjectURL === myCreate) URL.createObjectURL = create;
    if (A.click === myClick) A.click = click;
    if (A.dispatchEvent === myDispatch) delete A.dispatchEvent;
    removeEventListener('click', onClick, true); add(seen.takeRecords()); seen.disconnect(); delete window.__toolnestCapture;
  };
  Object.defineProperty(window, '__toolnestCapture', { value: cap, configurable: true });
  return true;
}
export function pollDownloadCapture() { return window.__toolnestCapture?.files.length || 0; }
export async function takeDownloadCapture(maxBytes) {
  const cap = window.__toolnestCapture; if (!cap) return null;
  await new Promise(r => setTimeout(r, maxBytes ? 150 : 0));
  cap.restore();
  const files = [];
  for (const f of cap.files) {
    const blob = await f.blob; if (!blob || blob.size > maxBytes) continue;
    const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
    files.push({ name: f.name, data, source: cap.requests.find(r => r.size === blob.size)?.url }); // same size: the address it came from
  }
  return { files, requests: [...new Set(cap.requests.map(r => r.url))].slice(-8) };
}

export async function fetchInPage(url, maxBytes, credentials = 'include') {
  try {
    const res = await fetch(url, { credentials });
    if (!res.ok) return { error: res.status === 404 || res.status === 410 ? `not available (${res.status} not found)` : `the site answered with error ${res.status}` };
    const blob = await res.blob();
    if (blob.size > maxBytes) return { error: `too large (${Math.round(blob.size / 1048576)} MB)` };
    if (!blob.size) return { error: 'the file is empty' };
    const cd = res.headers.get('content-disposition') || '', star = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1], plain = cd.match(/filename="?([^";]+)/i)?.[1];
    let name = star || plain || new URL(url).pathname.split('/').pop() || 'download'; try { name = decodeURIComponent(name); } catch { /* keep as is */ }
    const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
    return { name, type: res.headers.get('content-type') || '', data, from: res.url };
  } catch (e) { return { error: `could not be fetched (${e.message})` }; }
}

/** The HTTP status the page was sent with, e.g. 404. 0 if unknown. */
export function pageStatus() { return performance.getEntriesByType('navigation')[0]?.responseStatus || 0; }
/** How much there is on the page, to see whether it is still filling up. */
export function pageSize() { return (document.body?.innerText || '').length + document.images.length; }
