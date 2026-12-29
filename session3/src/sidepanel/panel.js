// Side panel chat: shows what the agent does and sends it commands. The agent itself runs in the service worker
// (src/agent/host.js), so it keeps working when this panel closes, and this panel can be opened again at any time.
import { marked } from 'marked';
import { el, $, toast, download, formatBytes } from '../shared/ui.js';
import { getSettings, applyTheme } from '../shared/settings.js';
import { RunLog } from '../agent/log.js';
import { getFile, putFile } from '../agent/store.js';
import { renderAiSettings } from '../agent/settings-ui.js';
import { activeWebTab, requestAllSites } from '../shared/browser.js';
import { byId } from '../tools/index.js';

let port = null, status = 'idle', reason = '', settings, pasteSeq = 0, attached = [];
const files = new Map(); // id → what the agent knows about a file; the contents stay in the store
const drawn = new Map(); // timeline item id → { node, update(item) }
const log = () => $('#log'), busy = () => status === 'running' || status === 'waiting';

// --- Markdown → safe DOM (allowlisted tags, http(s) links only) ---
const ALLOWED = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'A', 'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'HR', 'DEL']);
function renderMarkdown(md) {
  const doc = new DOMParser().parseFromString(marked.parse(md || ''), 'text/html');
  const clean = node => {
    for (const c of [...node.childNodes]) {
      if (c.nodeType === 1) {
        if (!ALLOWED.has(c.tagName)) { c.replaceWith(...c.childNodes); clean(node); return; }
        for (const a of [...c.attributes]) if (!(c.tagName === 'A' && a.name === 'href' && /^https?:/i.test(a.value))) c.removeAttribute(a.name);
        if (c.tagName === 'A') { c.target = '_blank'; c.rel = 'noopener noreferrer'; }
        clean(c);
      } else if (c.nodeType !== 3) c.remove();
    }
  };
  clean(doc.body);
  const frag = document.createDocumentFragment(); frag.append(...doc.body.childNodes); return frag;
}

// Follow new content, unless the user scrolled up or opened a step to read it.
let follow = true;
function scroll() { const l = log(); if (follow) l.scrollTop = l.scrollHeight; }
/** Add to the chat, keeping the live "Working" row and the Resume card last. */
function add(node) { const w = document.querySelector('#working, .resume-card'); if (w) w.before(node); else log().append(node); scroll(); return node; }
const isImage = f => (f.type || '').startsWith('image/');
const ext = f => el('span', { class: 'ext' }, (f.name.split('.').pop() || '').toUpperCase().slice(0, 4));
const contents = f => f.blob ? Promise.resolve(f.blob) : getFile(f.key);
function thumb(f) {
  if (!isImage(f)) return ext(f);
  const img = el('img', { alt: '', onerror: () => img.replaceWith(ext(f)) });
  if (f.url) img.src = f.url; else contents(f).then(b => { img.src = f.url = URL.createObjectURL(b); }, () => img.replaceWith(ext(f)));
  return img;
}

/** Attach files the user picked, dropped or pasted. They are handed to the agent with the next message. */
function attach(list) {
  for (const f of list) attached.push({ name: f.name, type: f.type, size: f.size, blob: f });
  drawAttached(); $('#input').focus();
}
function fileChips(list) {
  return el('div', { class: 'files' }, list.map(f => el('button', { class: 'file-chip', title: f.note || 'Download', onclick: () => contents(f).then(b => download(b, f.name), e => toast(e.message)) },
    thumb(f),
    el('span', {}, el('b', {}, f.name), el('small', {}, `${formatBytes(f.size)}${f.note ? ' · ' + f.note : ''}`)), el('span', { class: 'dl' }, '↓'))));
}
const filesOf = ids => (ids || []).map(id => files.get(id)).filter(Boolean);
// --- Timeline: one step per tool call, with a status dot, a title, and the full input and result when opened ---
const quote = (v, n = 60) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return `“${t.length > n ? t.slice(0, n) + '…' : t}”`; };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const toolName = id => byId[id]?.name || id || 'a tool';
const TITLE = {
  find_tools: v => `Search tools for ${quote(v.query)}`,
  run_text_tool: v => `Run ${toolName(v.tool_id)}`,
  run_file_tool: v => `Run ${toolName(v.tool_id)} on ${plural([].concat(v.file_ids || []).length, 'file')}`,
  read_earlier_result: v => v.message != null ? 'Look at an earlier message again' : `Look at ${v.part === 'input' ? 'the input of ' : ''}step ${v.step} again`,
  save_page_as_markdown: v => `Save ${v.tab_id ? `tab ${v.tab_id}` : 'the current page'} as Markdown`,
  run_program: v => `Run a program: ${v.purpose || ''}`,
  list_files: () => 'Check the files in this chat',
  save_text_file: v => `Save ${v.filename}`,
  make_qr_code: v => `Make a QR code for ${quote(v.text)}`,
  list_tabs: () => 'List open tabs',
  read_page: v => v.tab_id ? `Read tab ${v.tab_id}` : 'Read the current page',
  find_in_page: v => `Find ${quote(v.query)} on the page`,
  page_links: v => v.filter ? `Look for links with ${quote(v.filter)}` : 'Collect the links on the page',
  page_metadata: () => 'Check the page’s SEO details',
  screenshot_page: () => 'Take a screenshot of the page',
  list_page_elements: v => v.filter ? `Look for buttons and fields with ${quote(v.filter)}` : 'Find the buttons and fields on the page',
  page_action: v => v.action === 'type' ? `Type ${quote(v.text, 40)} into field #${v.element_id}` : v.action === 'select' ? `Select ${quote(v.text, 40)} in field #${v.element_id}` : `Click element #${v.element_id}`,
  capture_page_images: () => 'Capture the images on the page',
  scroll_page: v => `Scroll the page (${v.direction})`,
  highlight_in_page: v => `Highlight ${quote(v.query)} on the page`,
  open_tab: v => `Open ${v.url}`,
  switch_tab: v => `Switch to tab ${v.tab_id}`,
  download_files: v => `Download ${plural([].concat(v.urls || []).length, 'file')}`,
  save_to_downloads: v => `Save ${v.filename || files.get(v.file_id)?.name || 'the file'} to Downloads`,
};
const titleOf = i => TITLE[i.name]?.(i.input || {}) || i.name;
const BADGE = { waiting: 'Needs approval', declined: 'Declined', failed: 'Failed', stopped: 'Stopped', unknown: 'Unclear', 'waiting for list': 'List first' };
const MAX_SHOWN = 20000;
function readable(text) {
  let t = String(text ?? '');
  if (/^\s*[[{]/.test(t)) try { t = JSON.stringify(JSON.parse(t), null, 2); } catch { /* not JSON: show as is */ }
  return t.trimEnd();
}
const clipped = t => t.length > MAX_SHOWN ? t.slice(0, MAX_SHOWN) + `\n… ${t.length - MAX_SHOWN} more characters not shown` : t;

/** How each kind of timeline item looks. A view returns its node and, if it can change, how to update it. */
const VIEWS = {
  user: i => ({ node: el('div', { class: 'msg user' }, el('div', {}, i.text, i.files?.length ? fileChips(filesOf(i.files)) : null)) }),
  note: i => ({ node: el('div', { class: 'msg note' }, i.text) }),
  compress: i => ({ node: el('div', { class: 'msg note' }, i.text) }),
  retry: i => ({ node: el('div', { class: 'msg note retry' }, i.text) }),
  error: i => ({ node: el('div', { class: 'msg error' }, i.text) }),
  text: () => { const node = el('div', { class: 'msg assistant' }); return { node, update: i => { node.replaceChildren(renderMarkdown(i.text)); node.classList.toggle('step', !!i.say); node.classList.toggle('say', !!i.say); } }; },
  thinking: () => { const body = el('div', {}), node = el('details', { class: 'step thinking' }, el('summary', {}, 'Reasoning'), body); return { node, update: i => { body.textContent = i.text; } }; },
  foot: i => ({ node: el('div', { class: 'run-foot' }, el('span', {}, i.text), // what the request cost, and its full log
    el('button', { class: 'btn small', title: 'Save every step of this request: inputs, results and tokens', onclick: () => post({ cmd: 'log', id: i.run }) }, 'Save log')) }),
  step: i => i.name === 'update_tasks' ? null : stepView(i), // the checklist shows it
  tasks: () => {
    const head = el('summary', {}), list = el('ol', {}), node = el('details', { class: 'tasks', open: true }, head, list);
    return { node, update({ tasks }) {
      const over = tasks.filter(t => t.status === 'done' || t.status === 'skipped').length;
      head.textContent = `Tasks: ${over} of ${tasks.length} finished`;
      list.replaceChildren(...tasks.map(t => el('li', { 'data-state': t.status }, el('span', { class: 'mark', 'aria-hidden': 'true' }, { done: '✓', skipped: '–', doing: '●', todo: '○' }[t.status]), el('span', {}, el('span', { class: 'what' }, t.text), el('small', { class: 'muted' }, { doing: ' in progress', skipped: ` skipped: ${t.note}`, done: '', todo: '' }[t.status])))));
    } };
  },
};
function stepView(first) {
  const title = titleOf(first), badge = el('span', { class: 'badge', hidden: true }), count = el('span', { class: 'count' });
  const body = el('div', { class: 'io' }, el('h4', {}, 'Input'), ...(first.name === 'run_program' && first.input?.code ? [el('pre', {}, clipped(readable(JSON.stringify({ ...first.input, code: undefined })))), el('h4', {}, 'Program'), el('pre', {}, clipped(String(first.input.code)))] : [el('pre', {}, clipped(readable(JSON.stringify(first.input ?? {}))))]));
  const node = el('div', { class: 'step tool' }, el('details', { ontoggle: e => { if (e.target.open) follow = false; } },
    el('summary', {}, el('span', { class: 'what' }, el('span', { class: 'fn' }, first.name), ' ', el('b', {}, title)), badge, count), body));
  let card = null, asked = '', finished = false;
  return { node, update(i) {
    node.dataset.state = i.state; badge.textContent = BADGE[i.state] || ''; badge.hidden = !BADGE[i.state];
    if (i.result == null && i.progress) count.textContent = i.progress;
    if (i.ask) {
      if (!card || asked !== i.ask.text) { card = el('div', { class: 'confirm' }); node.append(card); asked = i.ask.text; }
      const open = i.ask.answer == null && i.state === 'waiting';
      if (!open) { card.classList.add('settled'); card.replaceChildren(el('small', { class: 'muted' }, i.ask.answer ? '✓ Approved' : i.state === 'stopped' || i.ask.answer == null ? 'Stopped' : '✕ Declined')); }
      else {
        const reply = ok => () => { card.querySelectorAll('button').forEach(b => { b.disabled = true; }); post({ cmd: 'answer', id: i.id, ok }); };
        card.classList.remove('settled');
        card.replaceChildren(el('p', {}, i.ask.text), ...(i.ask.limits ? [el('ul', {}, i.ask.limits.map(t => el('li', {}, t)))] : []), ...(i.ask.code ? [el('pre', { class: 'code', tabindex: '0' }, i.ask.code)] : []), el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: reply(true) }, 'Approve'), el('button', { class: 'btn', onclick: reply(false) }, 'Decline')));
        setTimeout(() => card.scrollIntoView({ block: 'nearest' })); // even if the user scrolled away
      }
    }
    if (i.result != null && !finished) {
      finished = true; const text = readable(i.result);
      body.append(el('h4', {}, 'Result'), el('pre', {}, clipped(text) || '(empty)'));
      count.textContent = plural(text ? text.split('\n').length : 0, 'line');
      if (i.files?.length) node.append(fileChips(filesOf(i.files)));
      if (i.perm && !document.querySelector('.perm-card')) node.append(permCard());
    }
  } };
}

let latest = null; // the step the agent is on, for the "Working" row
function draw(item) {
  $('#empty')?.remove();
  let v = drawn.get(item.id);
  if (!v) { v = VIEWS[item.type]?.(item); if (!v) return; drawn.set(item.id, v); add(v.node); }
  v.update?.(item);
  if (item.type === 'step' || item.type === 'retry') { if (['running', 'waiting'].includes(item.state) || item.type === 'retry') latest = item; else if (latest?.id === item.id) latest = null; }
  working.show(); scroll();
}

/** The live last row while the agent is busy: what it is doing now, and for how long. */
const working = (() => {
  const what = el('span', {}), secs = el('span', { class: 'count', 'aria-hidden': 'true' }), row = el('div', { id: 'working', class: 'step' }, what, secs);
  let since = 0, timer = null;
  const tick = () => { const s = Math.floor((Date.now() - since) / 1000); secs.textContent = s ? `${s}s` : ''; };
  return { show() {
    if (!busy()) { clearInterval(timer); timer = null; row.remove(); return; }
    const text = status === 'waiting' ? 'Waiting for your approval' : latest?.type === 'retry' ? 'Waiting to try again' : latest ? titleOf(latest) : 'Thinking';
    if (!row.isConnected) { log().append(row); since = Date.now(); }
    if (what.textContent !== text) { what.textContent = text; since = Date.now(); }
    row.dataset.state = status; timer ??= setInterval(tick, 1000); tick();
  } };
})();

function showStatus() {
  $('#send').hidden = busy(); $('#stop').hidden = !busy();
  document.querySelector('.resume-card')?.remove();
  if (status === 'paused' || status === 'interrupted') {
    const go = cmd => () => { card.querySelectorAll('button').forEach(b => { b.disabled = true; }); post({ cmd }); };
    const card = el('div', { class: 'confirm resume-card' }, el('p', {}, reason, el('br', {}), el('span', { class: 'muted' }, 'Resume continues from the last finished step.')),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: go('resume') }, 'Resume'), el('button', { class: 'btn', onclick: go('discard') }, 'Discard')));
    log().append(card);
  }
  working.show(); scroll();
}
function reset(items = [], list = []) {
  drawn.clear(); files.clear(); latest = null; log().replaceChildren();
  for (const f of list) files.set(f.id, f);
  if (items.length) items.forEach(draw); else log().append(emptyState());
}

// ---- Talking to the agent ----
const EVENTS = {
  snapshot(m) { status = m.status; reason = m.reason; if (m.model) $('#model').textContent = m.model; reset(m.items, m.files); showStatus(); },
  item: m => draw(m.item),
  remove(m) { drawn.get(m.id)?.node.remove(); drawn.delete(m.id); if (latest?.id === m.id) { latest = null; working.show(); } },
  file: m => files.set(m.file.id, m.file),
  status(m) { const was = busy(); status = m.status; reason = m.reason; if (status === 'idle') latest = null; showStatus(); if (was && !busy()) $('#input').focus(); },
  model(m) { $('#model').textContent = m.label; },
  reset() { status = 'idle'; reset(); showStatus(); },
  sent(m) { if (!m.ok) toast('Wait for the current task to finish, or stop it first'); },
  log(m) { if (m.log) { const run = RunLog.from(m.log); download(new Blob([run.toMarkdown(titleOf)], { type: 'text/markdown' }), run.filename); } },
};
function connect() {
  const p = port = chrome.runtime.connect({ name: 'agent' });
  p.onMessage.addListener(m => { if (port === p) EVENTS[m.type]?.(m); });
  p.onDisconnect.addListener(() => { void chrome.runtime.lastError; if (port !== p) return; port = null; setTimeout(() => { if (!port) connect(); }, 300); }); // the worker restarted: ask it for the current state
}
function post(message) { if (!port) connect(); try { port.postMessage(message); } catch { connect(); port.postMessage(message); } }

async function send(text) {
  text = text.trim(); if (!text) return false;
  if (busy()) { toast('Wait for the current task to finish, or stop it first'); return false; }
  follow = true; const list = attached; attached = []; drawAttached();
  try { const stored = []; for (const f of list) stored.push(await putFile(f.blob, f.name)); post({ cmd: 'send', text, files: stored }); return true; }
  catch (e) { attached = list; drawAttached(); toast(`The files could not be stored: ${e.message}`); return false; }
}

// Shown once when the agent hits a page it may not read; the click is the user gesture Chrome requires.
function permCard() {
  const card = el('div', { class: 'confirm perm-card' }, el('p', {}, 'The agent can only read the tab you opened Toolnest on. Allow it to read any tab you ask about?'),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: async () => { const ok = await requestAllSites(); card.replaceChildren(el('small', { class: 'muted' }, ok ? '✓ Access allowed. Ask again and the agent can read the page.' : 'Not allowed. You can change this later in Settings.')); } }, 'Allow on all sites')));
  return card;
}

function newChat() { attached = []; drawAttached(); post({ cmd: 'new' }); }

function emptyState() {
  const ideas = ['Summarize this page in 5 bullet points', 'Extract every link on this page and save them as a CSV', 'Find the pricing details on this page and highlight them', 'Make a QR code for this page', 'Check this page’s SEO and tell me what to fix', 'Compress my attached photos to under 200 KB as WebP', 'Merge my attached PDFs and add page numbers'];
  return el('div', { id: 'empty' }, el('div', { class: 'hello' }, el('img', { src: '../icons/icon-48.png', width: 40, alt: '' }), el('h2', {}, 'What should we get done?'), el('p', { class: 'muted' }, 'I can read your tabs, click and type on pages (with your OK), and run Toolnest’s local tools on files you attach.')),
    el('div', { class: 'ideas' }, ideas.map(t => el('button', { class: 'chip', onclick: () => { $('#input').value = t; $('#input').focus(); } }, t))));
}

function drawAttached() {
  $('#attached').replaceChildren(...attached.map(f => el('div', { class: 'att', title: f.name }, thumb(f),
    el('span', {}, el('b', {}, f.name), el('small', {}, formatBytes(f.size))),
    el('button', { class: 'x', title: 'Remove', 'aria-label': `Remove ${f.name}`, onclick: () => { attached = attached.filter(x => x !== f); drawAttached(); } }, '✕'))));
}

async function openSettings() {
  const dlg = $('#settings'), body = $('#settings-body');
  body.replaceChildren();
  await renderAiSettings(body, () => { post({ cmd: 'settings' }); dlg.close(); getSettings().then(s => { $('#model').textContent = modelName(s.ai); }); });
  dlg.showModal();
}
const modelName = ai => ai.provider === 'claude' ? ai.claudeModel : ai.provider === 'bridge' ? ai.bridgeLabel || 'Local helper' : ai.provider === 'ollama' ? `Ollama · ${ai.ollamaModel}` : 'Chrome built-in AI';

async function updateTab() {
  const t = await activeWebTab().catch(() => null);
  $('#tab').textContent = t ? (t.title || t.url) : 'No page open';
  $('#tab').title = t?.url || '';
}

async function init() {
  settings = await getSettings(); applyTheme(settings.theme);
  $('#model').textContent = modelName(settings.ai);
  log().addEventListener('scroll', () => { const l = log(); follow = l.scrollHeight - l.scrollTop - l.clientHeight < 40; });
  const input = $('#input');
  const submit = async () => { const v = input.value; input.value = ''; autosize(); if (!await send(v) && !input.value) { input.value = v; autosize(); } };
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(200, input.scrollHeight) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  $('#send').addEventListener('click', submit);
  $('#stop').addEventListener('click', () => post({ cmd: 'stop' }));
  $('#new').addEventListener('click', newChat);
  $('#gear').addEventListener('click', openSettings);
  $('#close-settings').addEventListener('click', () => $('#settings').close());
  $('#workspace').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') }));
  const fileIn = $('#file');
  $('#clip').addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', () => { attach([...fileIn.files]); fileIn.value = ''; });
  document.addEventListener('paste', e => { // screenshots and copied files; pasted text goes into the box as usual
    const pasted = [...e.clipboardData.files]; if (!pasted.length || $('#settings').open) return;
    e.preventDefault();
    attach(pasted.map(f => f.name === 'image.png' ? new File([f], `pasted-image-${++pasteSeq}.png`, { type: f.type }) : f));
  });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); attach([...e.dataTransfer.files]); });
  chrome.tabs.onActivated.addListener(updateTab); chrome.tabs.onUpdated.addListener((id, info) => { if (info.title || info.status === 'complete') updateTab(); });
  updateTab();
  connect();
  // Prompt handed over from the right-click menu
  const takePrompt = async () => { const { agentPrompt } = await chrome.storage.session.get('agentPrompt'); if (agentPrompt) { await chrome.storage.session.remove('agentPrompt'); send(agentPrompt); } };
  chrome.storage.session.onChanged.addListener(ch => { if (ch.agentPrompt?.newValue) takePrompt(); });
  takePrompt();
  input.focus();
}
init();
