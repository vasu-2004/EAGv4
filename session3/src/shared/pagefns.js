// Functions injected into web pages with chrome.scripting.executeScript.
// Each must be fully self-contained: no references to anything outside its own body.

export function pageSnapshot(maxChars = 30000) {
  const pick = () => document.querySelector('article, main, [role=main]') || document.body;
  const root = pick();
  const text = (root?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
  const meta = n => document.querySelector(`meta[name="${n}"], meta[property="${n}"]`)?.content || '';
  return {
    title: document.title, url: location.href, lang: document.documentElement.lang || '',
    description: meta('description') || meta('og:description'),
    selection: String(getSelection() || '').trim().slice(0, 8000),
    headings: [...document.querySelectorAll('h1, h2, h3')].slice(0, 40).map(h => `${h.tagName}: ${h.innerText.trim().slice(0, 140)}`),
    text: text.slice(0, maxChars), truncated: text.length > maxChars, totalChars: text.length,
  };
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

export function pageImages() {
  const seen = new Set(), out = [];
  for (const img of document.images) {
    const src = img.currentSrc || img.src;
    if (!src || seen.has(src) || src.startsWith('data:image/gif')) continue;
    seen.add(src);
    out.push({ src, alt: img.alt || '', width: img.naturalWidth, height: img.naturalHeight });
  }
  return out;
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
export function listInteractive(limit = 150) {
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [contenteditable=true], summary';
  const out = []; let n = 0;
  document.querySelectorAll('[data-toolnest-id]').forEach(e => e.removeAttribute('data-toolnest-id'));
  for (const e of document.querySelectorAll(sel)) {
    const r = e.getBoundingClientRect(), st = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none') continue;
    const id = ++n; e.setAttribute('data-toolnest-id', id);
    const label = (e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || e.title || e.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    out.push({ id, tag: e.tagName.toLowerCase(), type: e.type || e.getAttribute('role') || '', label, inView: r.top < innerHeight && r.bottom > 0 });
    if (out.length >= limit) break;
  }
  return out;
}

export function actOnElement(action, id, text) {
  const e = document.querySelector(`[data-toolnest-id="${id}"]`);
  if (!e) return { ok: false, error: `No element #${id}. Call list_page_elements again; the page may have changed.` };
  e.scrollIntoView({ block: 'center', behavior: 'instant' });
  const prev = e.style.outline; e.style.outline = '3px solid #7c3aed'; setTimeout(() => { e.style.outline = prev; }, 1200);
  if (action === 'click') { e.click(); return { ok: true, did: `clicked ${e.tagName.toLowerCase()} "${(e.innerText || e.value || '').trim().slice(0, 60)}"` }; }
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

export function highlightText(query) {
  const q = String(query).toLowerCase(); let count = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const hits = []; let node;
  while ((node = walker.nextNode())) { if (node.parentElement?.closest('script,style,mark[data-toolnest]')) continue; if (node.nodeValue.toLowerCase().includes(q)) hits.push(node); }
  for (const t of hits.slice(0, 200)) {
    const i = t.nodeValue.toLowerCase().indexOf(q), r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + q.length);
    const m = document.createElement('mark'); m.dataset.toolnest = '1'; m.style.background = '#fde047'; r.surroundContents(m); count++;
  }
  document.querySelector('mark[data-toolnest]')?.scrollIntoView({ block: 'center' });
  return { highlighted: count };
}
