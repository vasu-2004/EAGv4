// Side panel chat: runs the agent loop, shows tool activity, files and approval prompts.
import { marked } from 'marked';
import { el, $, toast, download, formatBytes } from '../shared/ui.js';
import { getSettings, getApiKey, applyTheme } from '../shared/settings.js';
import { executeTool, systemPrompt, AGENT_TOOLS, NEEDS_APPROVAL } from '../agent/tools.js';
import { RunLog } from '../agent/log.js';
import { ClaudeProvider, BridgeProvider, OllamaProvider, ChromeAIProvider } from '../agent/providers.js';
import { renderAiSettings } from '../agent/settings-ui.js';
import { activeWebTab, requestAllSites } from '../shared/browser.js';
import { byId } from '../tools/index.js';

const MAX_STEPS = 25;
let provider = null, busy = false, abort = null, settings;
const files = new Map(); let fileSeq = 0, pasteSeq = 0;
const log = () => $('#log');

function addFile(blob, name, note, origin = 'tool') {
  const id = 'f' + (++fileSeq);
  const rec = { id, name, blob, note, origin };
  files.set(id, rec); return rec;
}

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
/** Add to the chat, keeping the live "Working" row last. */
function add(node) { const w = $('#working'); if (w) w.before(node); else log().append(node); scroll(); return node; }
function bubble(role, content) {
  const b = el('div', { class: `msg ${role}` }); if (content) b.append(content);
  return add(b);
}
const isImage = f => f.blob.type.startsWith('image/');
const thumb = f => isImage(f) ? el('img', { src: f.url ??= URL.createObjectURL(f.blob), alt: '', onerror: e => e.target.replaceWith(ext(f)) }) : ext(f);
const ext = f => el('span', { class: 'ext' }, (f.name.split('.').pop() || '').toUpperCase().slice(0, 4));

/** Attach files the user picked, dropped or pasted. */
function attach(list) {
  for (const f of list) addFile(f, f.name, null, 'user');
  drawAttached(); $('#input').focus();
}
/** A copy of an image small enough for a model to look at: at most 1568 px, JPEG. */
async function forModel(blob) {
  const bmp = await createImageBitmap(blob), k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k))), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(out); });
  return { media_type: 'image/jpeg', data: url.split(',')[1] };
}
const MAX_IMAGES = 8; // per message
/** The attached images as the model will see them, plus a note about any it will not. */
async function imagesFor(attached) {
  const pics = attached.filter(isImage); if (!pics.length) return { images: [], unseen: '' };
  if (!await provider.canSeeImages()) return { images: [], unseen: `${provider.label} can’t see images. It can still convert, resize or edit them with tools.` };
  const images = [], failed = pics.slice(MAX_IMAGES).map(f => f.name);
  for (const f of pics.slice(0, MAX_IMAGES)) try { images.push({ ...await forModel(f.blob), id: f.id }); } catch { failed.push(f.name); }
  return { images, unseen: failed.length ? `The agent can’t see ${failed.join(', ')}. ${pics.length > MAX_IMAGES ? `It can look at ${MAX_IMAGES} images per message. ` : ''}Tools can still use ${failed.length === 1 ? 'it' : 'them'}.` : '' };
}
function fileChips(list) {
  return el('div', { class: 'files' }, list.map(f => el('button', { class: 'file-chip', title: f.note || 'Download', onclick: () => download(f.blob, f.name) },
    thumb(f),
    el('span', {}, el('b', {}, f.name), el('small', {}, `${formatBytes(f.blob.size)}${f.note ? ' · ' + f.note : ''}`)), el('span', { class: 'dl' }, '↓'))));
}
// --- Timeline: one step per tool call, with a status dot, a title, and the full input and result when opened ---
const quote = (v, n = 60) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return `“${t.length > n ? t.slice(0, n) + '…' : t}”`; };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const toolName = id => byId[id]?.name || id || 'a tool';
const TITLE = {
  find_tools: v => `Search tools for ${quote(v.query)}`,
  run_text_tool: v => `Run ${toolName(v.tool_id)}`,
  run_file_tool: v => `Run ${toolName(v.tool_id)} on ${plural([].concat(v.file_ids || []).length, 'file')}`,
  list_files: () => 'Check the files in this chat',
  save_text_file: v => `Save ${v.filename}`,
  make_qr_code: v => `Make a QR code for ${quote(v.text)}`,
  list_tabs: () => 'List open tabs',
  read_page: v => v.tab_id ? `Read tab ${v.tab_id}` : 'Read the current page',
  find_in_page: v => `Find ${quote(v.query)} on the page`,
  page_links: () => 'Collect the links on the page',
  page_metadata: () => 'Check the page’s SEO details',
  screenshot_page: () => 'Take a screenshot of the page',
  list_page_elements: () => 'Find the buttons and fields on the page',
  page_action: v => v.action === 'type' ? `Type ${quote(v.text, 40)} into field #${v.element_id}` : v.action === 'select' ? `Select ${quote(v.text, 40)} in field #${v.element_id}` : `Click element #${v.element_id}`,
  capture_page_images: () => 'Capture the images on the page',
  scroll_page: v => `Scroll the page (${v.direction})`,
  highlight_in_page: v => `Highlight ${quote(v.query)} on the page`,
  open_tab: v => `Open ${v.url}`,
  switch_tab: v => `Switch to tab ${v.tab_id}`,
  download_files: v => `Download ${plural([].concat(v.urls || []).length, 'file')}`,
  save_to_downloads: v => `Save ${v.filename || files.get(v.file_id)?.name || 'the file'} to Downloads`,
};
const BADGE = { waiting: 'Needs approval', declined: 'Declined', failed: 'Failed', stopped: 'Stopped' };
const MAX_SHOWN = 20000;
function readable(text) {
  let t = String(text ?? '');
  if (/^\s*[[{]/.test(t)) try { t = JSON.stringify(JSON.parse(t), null, 2); } catch { /* not JSON: show as is */ }
  return t.trimEnd();
}
const clipped = t => t.length > MAX_SHOWN ? t.slice(0, MAX_SHOWN) + `\n… ${t.length - MAX_SHOWN} more characters not shown` : t;

function toolStep(call) {
  const title = (call.invalid ? null : TITLE[call.name]?.(call.input || {})) || call.name;
  const badge = el('span', { class: 'badge', hidden: true }), count = el('span', { class: 'count' });
  const body = el('div', { class: 'io' }, el('h4', {}, 'Input'), el('pre', {}, clipped(readable(JSON.stringify(call.input ?? {})))));
  const node = add(el('div', { class: 'step tool' }, el('details', { ontoggle: e => { if (e.target.open) follow = false; } },
    el('summary', {}, el('span', { class: 'what' }, el('span', { class: 'fn' }, call.name), ' ', el('b', {}, title)), badge, count), body)));
  const state = s => { node.dataset.state = s; badge.textContent = BADGE[s] || ''; badge.hidden = !BADGE[s]; };
  state('running');
  return {
    title, state, append: n => { node.append(n); scroll(); },
    finish(out, s) {
      const text = readable(out.text);
      body.append(el('h4', {}, 'Result'), el('pre', {}, clipped(text) || '(empty)'));
      count.textContent = plural(text ? text.split('\n').length : 0, 'line');
      state(s); scroll();
    },
  };
}

/** The live last row while the agent is busy: what it is doing now, and for how long. */
function startWorking() {
  const what = el('span', {}, 'Thinking'), secs = el('span', { class: 'count', 'aria-hidden': 'true' });
  const row = el('div', { id: 'working', class: 'step', 'data-state': 'running' }, what, secs);
  let since = Date.now();
  const tick = () => { const s = Math.floor((Date.now() - since) / 1000); secs.textContent = s ? `${s}s` : ''; };
  const timer = setInterval(tick, 1000);
  log().append(row); scroll();
  return { show(text, state = 'running') { what.textContent = text; row.dataset.state = state; since = Date.now(); tick(); }, stop() { clearInterval(timer); row.remove(); } };
}

function confirmCard(text, place) {
  return new Promise(resolve => {
    const settle = (ok, label) => { card.replaceChildren(el('small', { class: 'muted' }, label)); card.classList.add('settled'); resolve(ok); };
    const card = el('div', { class: 'confirm' }, el('p', {}, text),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', onclick: () => settle(true, '✓ Approved') }, 'Approve'),
        el('button', { class: 'btn', onclick: () => settle(false, '✕ Declined') }, 'Decline')));
    place(card); card.scrollIntoView({ block: 'nearest' }); // even if the user scrolled away
    abort?.signal.addEventListener('abort', () => { if (!card.classList.contains('settled')) settle(false, 'Stopped'); }, { once: true });
  });
}

/** Run one tool call and show it as a step. */
async function runCall(call, working, autoApprove, record) {
  const step = toolStep(call), at = Date.now(); let declined = false, approval = '', out;
  working.show(step.title);
  const confirm = async text => {
    if (!NEEDS_APPROVAL.has(call.name)) return true;
    step.state('waiting'); working.show('Waiting for your approval', 'waiting');
    const ok = await confirmCard(text, step.append);
    declined = !ok; approval = ok ? 'approved by the user' : ''; step.state('running'); working.show(step.title);
    return ok;
  };
  if (call.invalid) out = { text: call.invalid, isError: true };
  else {
    try { out = await executeTool(call.name, call.input, { files, addFile: (b, n, note) => addFile(b, n, note), confirm, autoApprove }); }
    catch (e) { out = { text: `Error: ${e.message}`, isError: true }; }
  }
  const state = declined ? (abort.signal.aborted ? 'stopped' : 'declined') : out.isError ? 'failed' : 'done';
  step.finish(out, state);
  record.push({ name: call.name, title: step.title, input: call.input, result: readable(out.text), state, approval, ms: Date.now() - at, images: out.images?.length || 0, files: out.files?.map(f => `${f.name} (${formatBytes(f.blob.size)})`) });
  if (out.files?.length) step.append(fileChips(out.files));
  if (out.isError && /needs permission/i.test(out.text) && !document.querySelector('.perm-card')) step.append(permCard());
  return { id: call.id, name: call.name, ...out };
}

async function makeProvider() {
  settings = await getSettings();
  const system = systemPrompt(), ai = settings.ai;
  if (ai.provider === 'bridge') return new BridgeProvider({ model: ai.bridgeModel, label: ai.bridgeLabel, system });
  if (ai.provider === 'ollama') return new OllamaProvider({ url: ai.ollamaUrl, model: ai.ollamaModel, system });
  if (ai.provider === 'chrome') {
    const a = await ChromeAIProvider.availability();
    if (a === 'unavailable') throw new Error('Chrome built-in AI is not available in this browser. Choose another provider in settings (⚙).');
    return new ChromeAIProvider({ system });
  }
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('Add your Claude API key in settings (⚙) — or switch to Gemini / Vertex AI, or to Chrome built-in AI or Ollama to run fully on-device.');
  return new ClaudeProvider({ apiKey, model: ai.claudeModel, effort: ai.effort, system });
}

/** Under each finished request: what it cost, and a button to save the full log. */
function runFooter(run) {
  return el('div', { class: 'run-foot' }, el('span', {}, run.summary),
    el('button', { class: 'btn small', title: 'Save every step of this request: inputs, results and tokens', onclick: () => download(new Blob([run.toMarkdown()], { type: 'text/markdown' }), run.filename) }, 'Save log'));
}

async function send(text) {
  text = text.trim(); if (!text || busy) return;
  $('#empty')?.remove(); follow = true;
  const attached = [...files.values()].filter(f => f.origin === 'user' && !f.announced);
  attached.forEach(f => f.announced = true);
  const asked = bubble('user', el('div', {}, text, attached.length ? fileChips(attached) : null));
  try { provider ??= await makeProvider(); } catch (e) { bubble('error', el('span', {}, e.message)); return; }
  $('#model').textContent = provider.label;
  const tab = await activeWebTab().catch(() => null);
  const ctxNote = [tab ? `[Active tab: "${tab.title}" — ${tab.url} (tab_id ${tab.id})]` : '[No web page is open]', attached.length ? `[Files attached: ${attached.map(f => `${f.id} ${f.name} (${f.blob.type || 'unknown'}, ${formatBytes(f.blob.size)})`).join('; ')}]` : ''].filter(Boolean).join('\n');
  setBusy(true); drawAttached();
  const autoApprove = !!settings.ai.autoApproveActions, working = startWorking();
  const run = new RunLog({ version: chrome.runtime.getManifest().version, model: provider.label, request: text, system: provider.system, tools: AGENT_TOOLS.map(t => t.name) });
  const had = new Set(files.keys());
  try {
    const { images, unseen } = await imagesFor(attached);
    if (unseen) bubble('note', el('span', {}, unseen));
    const seenNote = images.length ? `\n[Images shown to you, in order: ${images.map(i => i.id).join(', ')}]` : '';
    run.sent = `${ctxNote}${seenNote}${unseen ? `\n[${unseen}]` : ''}\n\n${text}`;
    provider.addUser(run.sent, images);
    for (let stepN = 0; stepN < MAX_STEPS; stepN++) {
      let textEl = null, buf = '', thinkEl = null, think = '';
      const call = run.startCall(provider.messages?.length);
      const res = await provider.step({
        signal: abort.signal,
        onThinking: d => { think += d; call.thinking = think; if (!thinkEl) { thinkEl = add(el('details', { class: 'step thinking' }, el('summary', {}, 'Reasoning'), el('div', {}))); } thinkEl.lastChild.textContent = think; scroll(); },
        onText: d => { buf += d; call.text = buf; if (!textEl) textEl = bubble('assistant'); textEl.replaceChildren(renderMarkdown(buf)); scroll(); },
      }).finally(() => { call.ms = Date.now() - call.at; });
      Object.assign(call, { usage: res.usage, note: res.note });
      if (res.note) bubble('note', el('span', {}, res.note));
      if (res.stop === 'pause') continue;
      if (!res.toolCalls.length) break;
      textEl?.classList.add('step', 'say'); // text before a tool call is a progress note, not the answer
      const results = [];
      for (const toolCall of res.toolCalls) {
        results.push(await runCall(toolCall, working, autoApprove, call.tools));
        if (abort.signal.aborted) break;
      }
      if (abort.signal.aborted) { provider.addToolResults(results); bubble('note', el('span', {}, 'Stopped.')); run.outcome = 'Stopped by the user'; break; }
      provider.addToolResults(results); working.show('Thinking');
      if (stepN === MAX_STEPS - 1) run.outcome = `Paused after ${MAX_STEPS} steps`;
      if (stepN === MAX_STEPS - 1) bubble('note', el('span', {}, `Paused after ${MAX_STEPS} steps. Say “continue” to keep going.`));
    }
  } catch (e) {
    bubble(e.aborted ? 'note' : 'error', el('span', {}, e.message || String(e)));
    run.outcome = e.aborted ? 'Stopped by the user' : `Error: ${e.message || e}`;
    if (!e.aborted) provider = null; // start fresh next time (history may be inconsistent)
  } finally {
    working.stop(); setBusy(false);
    run.files = [...files.values()].filter(f => !had.has(f.id) && f.origin !== 'user').map(f => f.name); run.end();
    if (asked.isConnected) add(runFooter(run)); // not if the user started a new chat meanwhile
  }
}

// Shown once when the agent hits a page it may not read; the click is the user gesture Chrome requires.
function permCard() {
  const card = el('div', { class: 'confirm perm-card' }, el('p', {}, 'The agent can only read the tab you opened Toolnest on. Allow it to read any tab you ask about?'),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: async () => { const ok = await requestAllSites(); card.replaceChildren(el('small', { class: 'muted' }, ok ? '✓ Access allowed. Ask again and the agent can read the page.' : 'Not allowed. You can change this later in Settings.')); } }, 'Allow on all sites')));
  return card;
}

function setBusy(on) {
  busy = on; abort = on ? new AbortController() : null;
  $('#send').hidden = on; $('#stop').hidden = !on; $('#input').disabled = false;
  if (!on) $('#input').focus();
}

function newChat() {
  if (busy) abort.abort();
  provider = null; files.clear(); fileSeq = 0;
  log().replaceChildren(emptyState()); $('#attached').replaceChildren();
}

function emptyState() {
  const ideas = ['Summarize this page in 5 bullet points', 'Extract every link on this page and save them as a CSV', 'Find the pricing details on this page and highlight them', 'Make a QR code for this page', 'Check this page’s SEO and tell me what to fix', 'Compress my attached photos to under 200 KB as WebP', 'Merge my attached PDFs and add page numbers'];
  return el('div', { id: 'empty' }, el('div', { class: 'hello' }, el('img', { src: '../icons/icon-48.png', width: 40, alt: '' }), el('h2', {}, 'What should we get done?'), el('p', { class: 'muted' }, 'I can read your tabs, click and type on pages (with your OK), and run Toolnest’s local tools on files you attach.')),
    el('div', { class: 'ideas' }, ideas.map(t => el('button', { class: 'chip', onclick: () => { $('#input').value = t; $('#input').focus(); } }, t))));
}

function drawAttached() {
  const user = [...files.values()].filter(f => f.origin === 'user' && !f.announced);
  $('#attached').replaceChildren(...user.map(f => el('div', { class: 'att', title: f.name }, thumb(f),
    el('span', {}, el('b', {}, f.name), el('small', {}, formatBytes(f.blob.size))),
    el('button', { class: 'x', title: 'Remove', 'aria-label': `Remove ${f.name}`, onclick: () => { files.delete(f.id); drawAttached(); } }, '✕'))));
}

async function openSettings() {
  const dlg = $('#settings'), body = $('#settings-body');
  body.replaceChildren();
  await renderAiSettings(body, () => { provider = null; dlg.close(); getSettings().then(s => { $('#model').textContent = modelName(s.ai); }); });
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
  log().append(emptyState());
  log().addEventListener('scroll', () => { const l = log(); follow = l.scrollHeight - l.scrollTop - l.clientHeight < 40; });
  const input = $('#input');
  const submit = () => { const v = input.value; input.value = ''; autosize(); send(v); };
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(200, input.scrollHeight) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  $('#send').addEventListener('click', submit);
  $('#stop').addEventListener('click', () => abort?.abort());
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
  // Prompt handed over from the right-click menu
  const takePrompt = async () => { const { agentPrompt } = await chrome.storage.session.get('agentPrompt'); if (agentPrompt) { await chrome.storage.session.remove('agentPrompt'); send(agentPrompt); } };
  chrome.storage.session.onChanged.addListener(ch => { if (ch.agentPrompt?.newValue) takePrompt(); });
  takePrompt();
  input.focus();
}
init();
