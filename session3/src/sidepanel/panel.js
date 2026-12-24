// Side panel chat: runs the agent loop, shows tool activity, files and approval prompts.
import { marked } from 'marked';
import { el, $, toast, download, formatBytes } from '../shared/ui.js';
import { getSettings, getApiKey, applyTheme } from '../shared/settings.js';
import { executeTool, systemPrompt, NEEDS_APPROVAL } from '../agent/tools.js';
import { ClaudeProvider, OllamaProvider, ChromeAIProvider } from '../agent/providers.js';
import { renderAiSettings } from '../agent/settings-ui.js';
import { activeWebTab, requestAllSites } from '../shared/browser.js';

const MAX_STEPS = 25;
let provider = null, busy = false, abort = null, settings;
const files = new Map(); let fileSeq = 0;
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

function scroll() { const l = log(); l.scrollTop = l.scrollHeight; }
function bubble(role, content) {
  const b = el('div', { class: `msg ${role}` }); if (content) b.append(content);
  log().append(b); scroll(); return b;
}
function fileChips(list) {
  return el('div', { class: 'files' }, list.map(f => el('button', { class: 'file-chip', title: f.note || 'Download', onclick: () => download(f.blob, f.name) },
    f.blob.type.startsWith('image/') ? el('img', { src: URL.createObjectURL(f.blob), alt: '' }) : el('span', { class: 'ext' }, (f.name.split('.').pop() || '').toUpperCase().slice(0, 4)),
    el('span', {}, el('b', {}, f.name), el('small', {}, `${formatBytes(f.blob.size)}${f.note ? ' · ' + f.note : ''}`)), el('span', { class: 'dl' }, '↓'))));
}
const summarize = (name, input) => {
  const v = input || {};
  const s = { find_tools: v.query, run_text_tool: v.tool_id, run_file_tool: `${v.tool_id} on ${(v.file_ids || []).join(', ')}`, read_page: v.tab_id ? `tab ${v.tab_id}` : 'active tab', find_in_page: v.query, page_action: `${v.action} #${v.element_id}${v.text ? ` “${String(v.text).slice(0, 40)}”` : ''}`, open_tab: v.url, save_text_file: v.filename, make_qr_code: v.text, scroll_page: v.direction, highlight_in_page: v.query, switch_tab: v.tab_id }[name];
  return s ? String(s).slice(0, 80) : '';
};
const LABEL = { find_tools: 'Searching tools', run_text_tool: 'Running tool', run_file_tool: 'Processing files', list_files: 'Checking files', save_text_file: 'Saving file', make_qr_code: 'Making QR code', list_tabs: 'Listing tabs', read_page: 'Reading page', find_in_page: 'Finding on page', page_links: 'Collecting links', page_metadata: 'Checking metadata', screenshot_page: 'Taking screenshot', list_page_elements: 'Mapping page controls', page_action: 'Page action', scroll_page: 'Scrolling', highlight_in_page: 'Highlighting', open_tab: 'Opening tab', switch_tab: 'Switching tab' };

function confirmCard(text) {
  return new Promise(resolve => {
    const card = el('div', { class: 'confirm' }, el('p', {}, '⚠ ', text),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', onclick: () => { card.replaceChildren(el('small', { class: 'muted' }, '✓ Approved')); resolve(true); } }, 'Approve'),
        el('button', { class: 'btn', onclick: () => { card.replaceChildren(el('small', { class: 'muted' }, '✕ Declined')); resolve(false); } }, 'Decline')));
    log().append(card); scroll();
    abort?.signal.addEventListener('abort', () => resolve(false), { once: true });
  });
}

async function makeProvider() {
  settings = await getSettings();
  const system = systemPrompt(), ai = settings.ai;
  if (ai.provider === 'ollama') return new OllamaProvider({ url: ai.ollamaUrl, model: ai.ollamaModel, system });
  if (ai.provider === 'chrome') {
    const a = await ChromeAIProvider.availability();
    if (a === 'unavailable') throw new Error('Chrome built-in AI is not available in this browser. Choose another provider in settings (⚙).');
    return new ChromeAIProvider({ system });
  }
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('Add your Claude API key in settings (⚙) — or switch to Chrome built-in AI or Ollama to run fully on-device.');
  return new ClaudeProvider({ apiKey, model: ai.claudeModel, effort: ai.effort, system });
}

async function send(text) {
  text = text.trim(); if (!text || busy) return;
  $('#empty')?.remove();
  const attached = [...files.values()].filter(f => f.origin === 'user' && !f.announced);
  attached.forEach(f => f.announced = true);
  bubble('user', el('div', {}, text, attached.length ? fileChips(attached) : null));
  try { provider ??= await makeProvider(); } catch (e) { bubble('error', el('span', {}, e.message)); return; }
  $('#model').textContent = provider.label;
  const tab = await activeWebTab().catch(() => null);
  const ctxNote = [tab ? `[Active tab: "${tab.title}" — ${tab.url} (tab_id ${tab.id})]` : '[No web page is open]', attached.length ? `[Files attached: ${attached.map(f => `${f.id} ${f.name} (${f.blob.type || 'unknown'}, ${formatBytes(f.blob.size)})`).join('; ')}]` : ''].filter(Boolean).join('\n');
  provider.addUser(`${ctxNote}\n\n${text}`);
  setBusy(true);
  const autoApprove = !!settings.ai.autoApproveActions;
  try {
    for (let stepN = 0; stepN < MAX_STEPS; stepN++) {
      let textEl = null, buf = '', thinkEl = null, think = '';
      const res = await provider.step({
        signal: abort.signal,
        onThinking: d => { think += d; if (!thinkEl) { thinkEl = el('details', { class: 'thinking' }, el('summary', {}, 'Thinking'), el('div', {})); log().append(thinkEl); } thinkEl.lastChild.textContent = think; scroll(); },
        onText: d => { buf += d; if (!textEl) textEl = bubble('assistant'); textEl.replaceChildren(renderMarkdown(buf)); scroll(); },
      });
      if (res.note) bubble('note', el('span', {}, res.note));
      if (res.stop === 'pause') continue;
      if (!res.toolCalls.length) break;
      const results = [];
      for (const call of res.toolCalls) {
        const row = el('details', { class: 'tool running' }, el('summary', {}, el('span', { class: 'spin' }), el('b', {}, LABEL[call.name] || call.name), el('span', { class: 'muted' }, ' ' + summarize(call.name, call.input))));
        log().append(row); scroll();
        let out;
        if (call.invalid) out = { text: call.invalid, isError: true };
        else {
          try { out = await executeTool(call.name, call.input, { files, addFile: (b, n, note) => addFile(b, n, note), confirm: t => NEEDS_APPROVAL.has(call.name) ? confirmCard(t) : Promise.resolve(true), autoApprove }); }
          catch (e) { out = { text: `Error: ${e.message}`, isError: true }; }
        }
        row.classList.remove('running'); row.classList.toggle('failed', !!out.isError);
        row.append(el('pre', {}, out.text.slice(0, 4000)));
        if (out.files?.length) log().append(fileChips(out.files));
        if (out.isError && /needs permission/i.test(out.text) && !document.querySelector('.perm-card')) log().append(permCard());
        results.push({ id: call.id, name: call.name, ...out });
        if (abort.signal.aborted) break;
      }
      if (abort.signal.aborted) { provider.addToolResults(results); bubble('note', el('span', {}, 'Stopped.')); break; }
      provider.addToolResults(results);
      if (stepN === MAX_STEPS - 1) bubble('note', el('span', {}, `Paused after ${MAX_STEPS} steps. Say “continue” to keep going.`));
    }
  } catch (e) {
    bubble(e.aborted ? 'note' : 'error', el('span', {}, e.message || String(e)));
    if (!e.aborted) provider = null; // start fresh next time (history may be inconsistent)
  } finally { setBusy(false); }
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
  $('#attached').replaceChildren(...user.map(f => el('span', { class: 'att' }, f.name, el('button', { class: 'x', title: 'Remove', onclick: () => { files.delete(f.id); drawAttached(); } }, '✕'))));
}

async function openSettings() {
  const dlg = $('#settings'), body = $('#settings-body');
  body.replaceChildren();
  await renderAiSettings(body, () => { provider = null; dlg.close(); getSettings().then(s => { $('#model').textContent = modelName(s.ai); }); });
  dlg.showModal();
}
const modelName = ai => ai.provider === 'claude' ? ai.claudeModel : ai.provider === 'ollama' ? `Ollama · ${ai.ollamaModel}` : 'Chrome built-in AI';

async function updateTab() {
  const t = await activeWebTab().catch(() => null);
  $('#tab').textContent = t ? (t.title || t.url) : 'No page open';
  $('#tab').title = t?.url || '';
}

async function init() {
  settings = await getSettings(); applyTheme(settings.theme);
  $('#model').textContent = modelName(settings.ai);
  log().append(emptyState());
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
  fileIn.addEventListener('change', () => { for (const f of fileIn.files) addFile(f, f.name, null, 'user'); fileIn.value = ''; drawAttached(); });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); for (const f of e.dataTransfer.files) addFile(f, f.name, null, 'user'); drawAttached(); });
  chrome.tabs.onActivated.addListener(updateTab); chrome.tabs.onUpdated.addListener((id, info) => { if (info.title || info.status === 'complete') updateTab(); });
  updateTab();
  // Prompt handed over from the right-click menu
  const takePrompt = async () => { const { agentPrompt } = await chrome.storage.session.get('agentPrompt'); if (agentPrompt) { await chrome.storage.session.remove('agentPrompt'); send(agentPrompt); } };
  chrome.storage.session.onChanged.addListener(ch => { if (ch.agentPrompt?.newValue) takePrompt(); });
  takePrompt();
  input.focus();
}
init();
