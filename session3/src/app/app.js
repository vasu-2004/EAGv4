// Toolnest workspace: sidebar navigation, home, tool runner, pipelines and settings.
import { el, $, dropZone, field, select, download, copyText, toast, resultCard, formatBytes } from '../shared/ui.js';
import { TOOLS, CATEGORIES, PRESETS, PIPELINES, byId, catOf, search, defaults, runTextTool, runFileTool, runPipeline } from '../tools/index.js';
import { getSettings, setSettings, applyTheme, pushRecent } from '../shared/settings.js';
import { renderAiSettings } from '../agent/settings-ui.js';
import { hasAllSites, requestAllSites } from '../shared/browser.js';

let settings;
const put = (root, ...kids) => root.append(...kids.flat().filter(k => k != null && k !== false));
const main = () => $('#main');

async function init() {
  settings = await getSettings();
  applyTheme(settings.theme);
  buildSidebar();
  window.addEventListener('hashchange', route);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
  });
  // Text handed over from the context menu or popup
  const handoff = (await chrome.storage.session?.get('handoff'))?.handoff;
  if (handoff) { await chrome.storage.session.remove('handoff'); window.__handoff = handoff; }
  route();
}

function buildSidebar() {
  const s = $('#search');
  s.placeholder = `Search ${TOOLS.length} tools…`;
  s.addEventListener('input', () => { if (s.value.trim()) location.hash = '#/search/' + encodeURIComponent(s.value.trim()); else location.hash = '#/'; });
  s.addEventListener('keydown', e => { if (e.key === 'Enter') { const first = search(s.value)[0]; if (first) location.hash = '#/tool/' + first.id; } });
  const nav = $('#nav');
  const link = (href, label, count, color) => el('a', { href, class: 'nav-link', 'data-href': href }, color ? el('span', { class: 'dot', style: { '--c': color } }) : null, el('span', {}, label), count != null ? el('small', {}, count) : null);
  nav.replaceChildren(
    link('#/', 'Home'), link('#/pipelines', 'Pipelines', PIPELINES.length), link('#/all', 'All tools', TOOLS.length), link('#/favorites', 'Favorites'), link('#/recent', 'Recent'),
    el('div', { class: 'nav-head' }, 'CATEGORIES'),
    ...CATEGORIES.map(c => link('#/cat/' + c.id, c.name, TOOLS.filter(t => t.cat === c.id).length, c.color)),
    el('div', { class: 'nav-head' }, 'MORE'),
    el('a', { href: '#', class: 'nav-link', onclick: e => { e.preventDefault(); openAgent(); } }, el('span', {}, '✦ AI agent')),
    link('#/settings', 'Settings'), link('#/about', 'Privacy & about'),
  );
  const label = () => { $('#theme').textContent = document.documentElement.dataset.theme === 'dark' ? '☀ Light' : '☾ Dark'; };
  $('#theme').addEventListener('click', async () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; applyTheme(next); label(); await setSettings({ theme: next }); });
  label();
}

async function openAgent() {
  try { const w = await chrome.windows.getCurrent(); await chrome.sidePanel.open({ windowId: w.id }); }
  catch { toast('Open the side panel from the Toolnest toolbar menu'); }
}

function route() {
  const h = decodeURIComponent(location.hash.slice(1) || '/');
  document.querySelectorAll('.nav-link').forEach(a => a.classList.toggle('active', a.dataset.href === '#' + h.split('?')[0]));
  const [path, qs] = h.split('?'); const params = new URLSearchParams(qs || '');
  const parts = path.split('/').filter(Boolean);
  main().replaceChildren(); main().scrollTop = 0; window.scrollTo(0, 0);
  if (!parts.length) return home();
  if (parts[0] !== 'search') $('#search').value = '';
  switch (parts[0]) {
    case 'tool': return byId[parts[1]] ? toolPage(byId[parts[1]], params) : notFound();
    case 'cat': return listPage(catOf(parts[1])?.name || 'Tools', TOOLS.filter(t => t.cat === parts[1]), catOf(parts[1]));
    case 'all': return listPage('All tools', TOOLS);
    case 'search': return listPage(`Results for “${parts.slice(1).join('/')}”`, search(parts.slice(1).join('/')));
    case 'favorites': return listPage('Favorites', settings.favorites.map(id => byId[id]).filter(Boolean), null, 'Star a tool to keep it here.');
    case 'recent': return listPage('Recently used', settings.recent.map(id => byId[id]).filter(Boolean), null, 'Tools you open show up here.');
    case 'pipelines': return pipelinesPage();
    case 'pipeline': return pipelinePage(PIPELINES.find(p => p.id === parts[1]));
    case 'settings': return settingsPage();
    case 'about': return aboutPage();
    default: return notFound();
  }
}
const notFound = () => put(main(), el('h1', {}, 'Not found'), el('a', { href: '#/' }, 'Back home'));

// ---------------- home ----------------
function home() {
  const detect = files => {
    const f = files[0], n = f.name.toLowerCase();
    let ids;
    if (n.endsWith('.pdf')) ids = ['pdf-compress', 'pdf-merge', 'pdf-split', 'pdf-to-image', 'pdf-text', 'pdf-rotate'];
    else if (/\.(heic|heif)$/.test(n)) ids = ['heic-to-jpg', 'image-compress', 'image-to-pdf'];
    else if (f.type.startsWith('image/') || n.endsWith('.svg')) ids = ['image-compress', 'image-convert', 'image-resize', 'image-crop', 'image-to-pdf', 'strip-metadata', 'qr-scan', 'passport-photo'];
    else if (/\.(json)$/.test(n)) ids = ['json-format', 'json-to-csv', 'json-to-yaml', 'json-validate'];
    else if (/\.(csv|tsv)$/.test(n)) ids = ['csv-to-json'];
    else if (/\.(ya?ml)$/.test(n)) ids = ['yaml-to-json'];
    else ids = ['word-count', 'case-convert', 'hash', 'base64-encode'];
    window.__pendingFiles = files;
    suggest.replaceChildren(el('p', {}, `Detected ${f.name} (${formatBytes(f.size)}). Open it in:`), el('div', { class: 'chips' }, ids.map(id => toolChip(byId[id]))));
  };
  const suggest = el('div', { class: 'suggest' });
  const paste = async () => { try { const t = await navigator.clipboard.readText(); if (!t.trim()) return toast('Clipboard is empty'); window.__handoff = { text: t }; const id = guessTextTool(t); location.hash = '#/tool/' + id; } catch { toast('Clipboard access was blocked'); } };
  put(main(), 
    el('section', { class: 'hero' },
      el('div', {},
        el('div', { class: 'badges' }, el('span', { class: 'badge' }, el('span', { class: 'live' }), `${TOOLS.length} tools · free`), el('span', { class: 'badge' }, '100% on-device · nothing uploaded')),
        el('h1', {}, 'Every everyday tool, ', el('mark', {}, 'one click away'), ' in your browser.'),
        el('p', { class: 'lead' }, 'Compress and convert images, merge and split PDFs, format JSON, decode JWTs, clean up text and inspect pages — offline, with no accounts and no uploads. Ask the built-in AI agent to chain tools for you.'),
        el('div', { class: 'row' }, el('a', { class: 'btn primary', href: '#/all' }, `Browse all ${TOOLS.length} tools`), el('a', { class: 'btn', href: '#/pipelines' }, 'Pipelines →'), el('button', { class: 'btn', onclick: openAgent }, '✦ Ask the agent'))),
      el('div', { class: 'hero-drop' },
        dropZone({ multiple: true, label: 'Drop any file — we’ll suggest the right tool', onFiles: detect }),
        el('div', { class: 'row center' }, el('button', { class: 'btn', onclick: paste }, 'Paste text'), el('button', { class: 'btn', onclick: () => $('#search').focus() }, 'Search ', el('span', { class: 'kbd' }, 'Ctrl K'))),
        suggest)),
    el('h2', {}, 'Quick actions'),
    el('div', { class: 'chips' }, ['image-compress', 'pdf-merge', 'pdf-compress', 'heic-to-jpg', 'image-to-pdf', 'passport-photo', 'json-format', 'jwt-decode', 'qr-generate', 'mcp-validate', 'token-count', 'safe-zone', 'page-screenshot', 'proportion'].map(id => toolChip(byId[id]))),
    el('h2', {}, 'Common tasks'),
    el('div', { class: 'chips' }, PRESETS.map((p, i) => el('a', { class: 'chip', href: `#/tool/${p.tool}?preset=${i}` }, p.label))),
    el('h2', {}, 'Categories'),
    el('div', { class: 'cats' }, CATEGORIES.map(c => el('a', { class: 'cat-card', href: '#/cat/' + c.id, style: { '--c': c.color } }, el('b', {}, c.name), el('span', {}, `${TOOLS.filter(t => t.cat === c.id).length} tools`), el('small', {}, TOOLS.filter(t => t.cat === c.id).slice(0, 4).map(t => t.name).join(' · ')))))
  );
}
function guessTextTool(t) {
  const s = t.trim();
  if (/^ey[\w-]+\.[\w-]+\.[\w-]*$/.test(s)) return 'jwt-decode';
  if (/^[[{]/.test(s)) { try { JSON.parse(s); return /"mcpServers"/.test(s) ? 'mcp-validate' : 'json-format'; } catch { return 'json-validate'; } }
  if (/^[\w ]+,[\w ,]+\n/.test(s)) return 'csv-to-json';
  if (/^[A-Za-z0-9+/=\s]{24,}$/.test(s) && s.length % 4 === 0) return 'base64-decode';
  if (/^\d{9,13}$/.test(s)) return 'timestamp';
  return 'word-count';
}
const toolChip = t => el('a', { class: 'chip', href: '#/tool/' + t.id }, el('span', { class: 'dot', style: { '--c': catOf(t.cat).color } }), t.name);

function listPage(title, list, cat, empty) {
  put(main(), el('div', { class: 'page-head' }, el('h1', {}, title), el('span', { class: 'muted' }, `${list.length} tool${list.length === 1 ? '' : 's'}`)));
  if (!list.length) return put(main(), el('p', { class: 'muted' }, empty || 'No tools match. Try another word.'));
  put(main(), el('div', { class: 'tool-grid' }, list.map(t => el('a', { class: 'tool-card', href: '#/tool/' + t.id },
    el('div', { class: 'tool-card-head' }, el('span', { class: 'dot', style: { '--c': catOf(t.cat).color } }), el('b', {}, t.name), settings.favorites.includes(t.id) ? el('span', { class: 'star on' }, '★') : null),
    el('p', {}, t.desc)))));
}

// ---------------- tool page ----------------
async function toolPage(tool, params) {
  pushRecent(tool.id).then(async () => { settings = await getSettings(); });
  const preset = params.get('preset') != null ? PRESETS[+params.get('preset')] : null;
  const fav = settings.favorites.includes(tool.id);
  const star = el('button', { class: 'btn ghost star' + (fav ? ' on' : ''), title: 'Favorite', onclick: async () => { const f = new Set(settings.favorites); f.has(tool.id) ? f.delete(tool.id) : f.add(tool.id); settings.favorites = [...f]; await setSettings({ favorites: settings.favorites }); star.classList.toggle('on'); star.textContent = star.classList.contains('on') ? '★' : '☆'; } }, fav ? '★' : '☆');
  const c = catOf(tool.cat);
  put(main(), 
    el('div', { class: 'crumbs' }, el('a', { href: '#/' }, 'Home'), ' / ', el('a', { href: '#/cat/' + c.id }, c.name)),
    el('div', { class: 'page-head' }, el('h1', {}, tool.name), star),
    el('p', { class: 'lead' }, tool.desc));
  const body = el('div', { class: 'tool-body' }); put(main(), body);
  const opts = { ...defaults(tool), ...(preset?.options || {}) };
  if (tool.kind === 'text') textToolUI(body, tool, opts);
  else if (tool.kind === 'file') fileToolUI(body, tool, opts);
  else tool.render(body);
  const related = TOOLS.filter(t => t.cat === tool.cat && t.id !== tool.id).slice(0, 8);
  put(main(), el('h3', {}, 'Related tools'), el('div', { class: 'chips' }, related.map(toolChip)));
}

function optionsForm(tool, values, onChange) {
  if (!tool.options?.length) return null;
  const box = el('div', { class: 'options' });
  for (const o of tool.options) {
    let ctl;
    const set = v => { values[o.key] = v; onChange?.(); };
    if (o.type === 'select') { ctl = select(o.choices, values[o.key]); ctl.addEventListener('change', () => set(ctl.value)); }
    else if (o.type === 'checkbox') { ctl = el('input', { type: 'checkbox', checked: !!values[o.key] }); ctl.addEventListener('change', () => set(ctl.checked)); box.append(el('label', { class: 'field check' }, ctl, el('span', {}, o.label))); continue; }
    else if (o.type === 'range') { const val = el('output', {}, values[o.key]); ctl = el('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: values[o.key] }); ctl.addEventListener('input', () => { val.textContent = ctl.value; set(+ctl.value); }); box.append(el('label', { class: 'field' }, el('span', {}, o.label, ' ', val), ctl)); continue; }
    else { ctl = el('input', { type: o.type === 'number' ? 'number' : o.type === 'color' ? 'color' : 'text', value: values[o.key] ?? '', min: o.min, max: o.max }); ctl.addEventListener('input', () => set(o.type === 'number' ? (ctl.value === '' ? '' : +ctl.value) : ctl.value)); }
    box.append(field(o.label, ctl));
  }
  return box;
}

function textToolUI(root, tool, opts) {
  const handoff = window.__handoff; window.__handoff = null;
  const input = el('textarea', { rows: 10, placeholder: tool.sample ? 'e.g. ' + tool.sample.slice(0, 120) : 'Paste or type here…', spellcheck: false });
  input.value = handoff?.text ?? '';
  const input2 = tool.twoInputs ? el('textarea', { rows: 10, placeholder: 'Paste the second text…', spellcheck: false }) : null;
  const output = el('pre', { class: 'output', tabindex: 0, 'aria-live': 'polite' });
  const status = el('span', { class: 'muted' });
  let timer, seq = 0;
  const run = async () => {
    const my = ++seq;
    try { const r = await runTextTool(tool, input.value, opts, input2?.value); if (my !== seq) return; output.textContent = r; output.classList.remove('error'); status.textContent = r ? `${r.length.toLocaleString()} characters` : ''; }
    catch (e) { if (my !== seq) return; output.textContent = e.message; output.classList.add('error'); status.textContent = ''; }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, 150); };
  input.addEventListener('input', schedule); input2?.addEventListener('input', schedule);
  const sendTo = select([['', 'Send output to…'], ...TOOLS.filter(t => t.kind === 'text' && t.id !== tool.id).map(t => [t.id, t.name])], '');
  sendTo.addEventListener('change', () => { if (!sendTo.value) return; window.__handoff = { text: output.textContent }; location.hash = '#/tool/' + sendTo.value; });
  const inputs = tool.input === false ? null : el('div', { class: tool.twoInputs ? 'grid2' : '' },
    field(tool.twoInputs ? tool.twoInputs[0] : 'Input', input), input2 ? field(tool.twoInputs[1], input2) : null);
  put(root, 
    inputs,
    inputs ? el('div', { class: 'row' }, tool.sample ? el('button', { class: 'btn small', onclick: () => { input.value = tool.sample; run(); } }, 'Try a sample') : null, el('button', { class: 'btn small', onclick: () => { input.value = ''; if (input2) input2.value = ''; run(); } }, 'Clear'), el('label', { class: 'btn small file-btn' }, 'Open file…', el('input', { type: 'file', hidden: true, onchange: async e => { const f = e.target.files[0]; if (f) { input.value = await f.text(); run(); } } }))) : null,
    optionsForm(tool, opts, schedule),
    tool.input === false ? el('button', { class: 'btn primary', onclick: run }, 'Generate') : null,
    el('div', { class: 'out-head' }, el('b', {}, 'Output'), status, el('span', { class: 'grow' }),
      el('button', { class: 'btn small', onclick: () => copyText(output.textContent) }, 'Copy'),
      el('button', { class: 'btn small', onclick: () => download(new Blob([output.textContent], { type: 'text/plain' }), `${tool.id}.txt`) }, 'Download'), sendTo),
    output);
  run();
}

function fileToolUI(root, tool, opts) {
  let files = window.__pendingFiles?.filter(f => matchesAccept(f, tool.accept)) || [];
  window.__pendingFiles = null;
  if (!tool.multiple) files = files.slice(0, 1);
  const list = el('div', { class: 'file-list' });
  const results = el('div', {});
  const runBtn = el('button', { class: 'btn primary big' }, `Run ${tool.name}`);
  const progress = el('span', { class: 'muted' });
  const drawList = () => {
    list.replaceChildren(...files.map((f, i) => el('div', { class: 'file-row' },
      el('span', { class: 'file-name' }, f.name), el('small', { class: 'muted' }, formatBytes(f.size)),
      tool.reorder ? el('span', {}, el('button', { class: 'btn small', disabled: i === 0, onclick: () => { [files[i - 1], files[i]] = [files[i], files[i - 1]]; drawList(); }, title: 'Move up' }, '↑'), el('button', { class: 'btn small', disabled: i === files.length - 1, onclick: () => { [files[i + 1], files[i]] = [files[i], files[i + 1]]; drawList(); }, title: 'Move down' }, '↓')) : null,
      el('button', { class: 'btn small ghost', onclick: () => { files.splice(i, 1); drawList(); }, title: 'Remove' }, '✕'))));
    runBtn.disabled = !files.length;
  };
  const add = fs => { const ok = fs.filter(f => matchesAccept(f, tool.accept)); if (ok.length < fs.length) toast(`${fs.length - ok.length} file(s) skipped — wrong type`); files = tool.multiple ? [...files, ...ok] : ok.slice(0, 1); drawList(); };
  runBtn.addEventListener('click', async () => {
    runBtn.disabled = true; results.replaceChildren(); const t0 = performance.now();
    try {
      const out = await runFileTool(tool, files, opts, { progress: (a, b, what) => { progress.textContent = `Processing ${what ? what + ' ' : ''}${a + 1} of ${b}…`; } });
      progress.textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
      showResults(results, out, tool);
    } catch (e) { progress.textContent = ''; results.append(el('p', { class: 'error' }, e.message || String(e))); console.error(e); }
    finally { runBtn.disabled = !files.length; }
  });
  put(root, dropZone({ accept: tool.accept, multiple: tool.multiple, label: tool.multiple ? 'Drop files here or click to choose' : 'Drop a file here or click to choose', onFiles: add }), list, optionsForm(tool, opts), el('div', { class: 'row' }, runBtn, progress), results);
  drawList();
}
function matchesAccept(f, accept = '*') {
  if (!accept || accept === '*') return true;
  return accept.split(',').some(a => { a = a.trim().toLowerCase(); return a.startsWith('.') ? f.name.toLowerCase().endsWith(a) : a.endsWith('/*') ? f.type.startsWith(a.slice(0, -1)) : f.type === a; });
}
function showResults(root, out, tool) {
  const blobs = out.filter(r => r.blob);
  for (const r of out.filter(r => r.text != null)) put(root, el('div', { class: 'out-head' }, el('b', {}, 'Result'), el('span', { class: 'grow' }), el('button', { class: 'btn small', onclick: () => copyText(r.text) }, 'Copy')), el('pre', { class: 'output' }, r.text));
  if (blobs.length > 1) put(root, el('div', { class: 'row' }, el('button', { class: 'btn', onclick: () => blobs.forEach((r, i) => setTimeout(() => download(r.blob, r.name), i * 250)) }, `Download all ${blobs.length}`)));
  if (blobs.length) put(root, el('div', { class: 'results' }, blobs.map(r => resultCard(r.blob, r.name, r.note))));
  // allow chaining file outputs into another file tool
  if (blobs.length && tool) {
    const next = select([['', 'Continue with…'], ...TOOLS.filter(t => t.kind === 'file' && t.id !== tool.id && blobs.every(b => matchesAccept(new File([], b.name, { type: b.blob.type }), t.accept))).map(t => [t.id, t.name])], '');
    next.addEventListener('change', () => { if (!next.value) return; window.__pendingFiles = blobs.map(r => new File([r.blob], r.name, { type: r.blob.type })); location.hash = '#/tool/' + next.value; });
    put(root, el('div', { class: 'row chain' }, next));
  }
}

// ---------------- pipelines ----------------
function pipelinesPage() {
  put(main(), el('div', { class: 'page-head' }, el('h1', {}, '1-click pipelines')), el('p', { class: 'lead' }, 'Chains of tools that run in one go. Every step happens on this device. For anything custom, describe it to the AI agent and it will chain tools for you.'),
    el('div', { class: 'tool-grid' }, PIPELINES.map(p => el('a', { class: 'tool-card', href: '#/pipeline/' + p.id }, el('div', { class: 'tool-card-head' }, el('b', {}, p.name)), el('p', {}, p.desc), el('div', { class: 'steps' }, p.steps.map(s => el('span', { class: 'step' }, byId[s.tool].name)))))));
}
function pipelinePage(p) {
  if (!p) return notFound();
  put(main(), el('div', { class: 'crumbs' }, el('a', { href: '#/pipelines' }, 'Pipelines')), el('h1', {}, p.name), el('p', { class: 'lead' }, p.desc));
  const stepsEl = el('ol', { class: 'pipe-steps' }, p.steps.map(s => el('li', {}, byId[s.tool].name, s.options ? el('small', { class: 'muted' }, ' ' + Object.entries(s.options).map(([k, v]) => `${k}: ${v}`).join(', ')) : null)));
  const results = el('div', {}), status = el('span', { class: 'muted' });
  put(main(), stepsEl);
  const mark = i => [...stepsEl.children].forEach((li, j) => { li.classList.toggle('done', j < i); li.classList.toggle('active', j === i); });
  if (p.kind === 'text') {
    const input = el('textarea', { rows: 10, placeholder: 'Paste text…' }), output = el('pre', { class: 'output' });
    put(main(), field('Input', input), el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: async () => { try { output.textContent = await runPipeline(p, input.value, i => mark(i)); mark(p.steps.length); output.classList.remove('error'); } catch (e) { output.textContent = e.message; output.classList.add('error'); } } }, 'Run pipeline'), el('button', { class: 'btn', onclick: () => copyText(output.textContent) }, 'Copy result')), output);
  } else {
    let files = [];
    const list = el('div', { class: 'file-list' });
    const btn = el('button', { class: 'btn primary', disabled: true, onclick: async () => {
      btn.disabled = true; results.replaceChildren();
      try { const out = await runPipeline(p, files, (i, t) => { mark(i); status.textContent = `Step ${i + 1}: ${t.name}…`; }); mark(p.steps.length); status.textContent = 'Done'; showResults(results, out.map(f => ({ blob: f, name: f.name }))); }
      catch (e) { status.textContent = ''; results.append(el('p', { class: 'error' }, e.message)); }
      finally { btn.disabled = false; }
    } }, 'Run pipeline');
    put(main(), dropZone({ accept: p.accept, multiple: p.multiple, onFiles: fs => { files = [...files, ...fs]; list.replaceChildren(...files.map(f => el('div', { class: 'file-row' }, el('span', { class: 'file-name' }, f.name), el('small', { class: 'muted' }, formatBytes(f.size))))); btn.disabled = !files.length; } }), list, el('div', { class: 'row' }, btn, status), results);
  }
}

// ---------------- settings & about ----------------
async function settingsPage() {
  put(main(), el('h1', {}, 'Settings'));
  const theme = select([['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], settings.theme);
  theme.addEventListener('change', async () => { applyTheme(theme.value); await setSettings({ theme: theme.value }); });
  const siteStatus = el('span', {});
  const refreshSite = async () => { const ok = await hasAllSites(); siteStatus.replaceChildren(ok ? el('span', {}, '✓ Allowed on all sites. ', el('button', { class: 'btn small', onclick: async () => { await chrome.permissions.remove({ origins: ['<all_urls>'] }); refreshSite(); } }, 'Revoke')) : el('span', {}, 'Only the tab where you open Toolnest. ', el('button', { class: 'btn small', onclick: async () => { if (await requestAllSites()) refreshSite(); } }, 'Allow on all sites'))); };
  refreshSite();
  const ai = el('div', {});
  renderAiSettings(ai);
  put(main(), 
    el('section', { class: 'card' }, el('h2', {}, 'Appearance'), field('Theme', theme)),
    el('section', { class: 'card' }, el('h2', {}, 'Page access'), el('p', { class: 'muted' }, 'Page tools and the agent read pages only when you use them. By default that is the tab you open Toolnest on. Allowing all sites lets the agent work across tabs without asking first.'), siteStatus),
    el('section', { class: 'card' }, el('h2', {}, 'AI agent'), ai),
    el('section', { class: 'card' }, el('h2', {}, 'Your data'), el('p', { class: 'muted' }, 'Favorites, recent tools and settings are stored in this browser profile only.'),
      el('button', { class: 'btn', onclick: async () => { await setSettings({ recent: [] }); settings.recent = []; toast('Recent tools cleared'); } }, 'Clear recent tools')));
}
function aboutPage() {
  put(main(), el('h1', {}, 'Privacy & about'), el('section', { class: 'card prose' },
    el('h2', {}, 'Your files stay on your device'),
    el('p', {}, 'Every image, PDF and text tool runs inside this extension using your computer’s CPU. Nothing is uploaded, and the tools work offline.'),
    el('h2', {}, 'The AI agent is opt-in'),
    el('p', {}, 'The agent only runs when you send it a message. With Chrome’s built-in model or a local Ollama model, everything stays on your machine. If you choose Claude, your messages, the page content the agent reads and tool results are sent to Anthropic’s API using your own key. If you choose the local helper, the same data goes to the model you set up there, such as Gemini or Vertex AI. Images you attach are also sent, so the model can see them. Other files you attach are processed locally, and only text results are sent.'),
    el('p', {}, 'The current chat, with the page text the agent read and its files, is kept in this browser profile so a task can survive a restart. New chat deletes it.'),
    el('h2', {}, 'Permissions'),
    el('ul', {}, el('li', {}, 'activeTab, scripting: read the tab you open Toolnest on, only when asked.'), el('li', {}, 'storage: settings, favorites and your API key, kept locally.'), el('li', {}, 'contextMenus, sidePanel: right-click actions and the agent panel.'), el('li', {}, 'downloads: lets the agent save files to your Downloads folder and notice files a page downloads.'), el('li', {}, 'offscreen, alarms, notifications: let the agent keep working, and tell you when it needs you, while its panel is closed.'), el('li', {}, 'nativeMessaging: lets Chrome start the optional local helper for the agent.'), el('li', {}, 'Optional all-sites access: only if you turn it on in Settings.')),
    el('p', { class: 'muted' }, `Toolnest v${chrome.runtime.getManifest().version}`)));
}

init();
