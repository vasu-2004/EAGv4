// Runs the agent in the service worker: connects the runner to Chrome, the panels, notifications and the icon badge.
import { Runner } from './runner.js';
import * as store from './store.js';
import { executeTool, systemPrompt, AGENT_TOOLS } from './tools.js';
import { ClaudeProvider, BridgeProvider, OllamaProvider, ChromeAIProvider, restHelper } from './providers.js';
import { offscreen, closeOffscreen } from './offscreen-client.js';
import { getSettings, getApiKey } from '../shared/settings.js';
import { activeWebTab, webTabs } from '../shared/browser.js';

const PANEL = 'sidepanel/panel.html', ALARM = 'agent', HELPER_REST = 5 * 60000;
const ports = new Set(); let awake = null, rest = null, model = '';

async function makeProvider(saved) {
  const ai = (await getSettings()).ai, system = systemPrompt();
  if (ai.provider === 'bridge') return new BridgeProvider({ model: ai.bridgeModel, label: ai.bridgeLabel, system, saved });
  if (ai.provider === 'ollama') return new OllamaProvider({ url: ai.ollamaUrl, model: ai.ollamaModel, system, saved });
  if (ai.provider === 'chrome') {
    if (await ChromeAIProvider.availability() === 'unavailable') throw new Error('Chrome built-in AI is not available in this browser. Choose another provider in settings (⚙).');
    return new ChromeAIProvider({ system });
  }
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('Add your Claude API key in settings (⚙) — or switch to Gemini / Vertex AI, or to Chrome built-in AI or Ollama to run fully on-device.');
  return new ClaudeProvider({ apiKey, model: ai.claudeModel, effort: ai.effort, system, saved });
}
/** The saved tab if it still shows the same page, else one with that address, else the one the user is on. */
async function findTab(old) {
  const pick = t => t ? { id: t.id, url: t.url, title: t.title } : null;
  if (!old) return pick(await activeWebTab());
  const tabs = await webTabs();
  return pick(tabs.find(t => t.id === old.id && t.url === old.url) || tabs.find(t => t.url === old.url) || await activeWebTab());
}

const runner = new Runner({
  store, makeProvider, executeTool, findTab, version: chrome.runtime.getManifest().version, toolNames: AGENT_TOOLS.map(t => t.name),
  autoApprove: async () => !!(await getSettings()).ai.autoApproveActions,
  listFirst: true, tokenBudget: async () => (await getSettings()).ai.tokenBudget,
  modelImage: f => offscreen('image', { key: f.key }),
  emit(event) {
    if (event.type === 'model') model = event.label;
    for (const p of ports) p.postMessage(event);
    if (event.type === 'status' || event.type === 'reset') statusChanged();
  },
});

// ---- Staying awake, the badge and notifications ----
function statusChanged() {
  const { status } = runner.chat, running = status === 'running';
  clearInterval(awake); awake = running ? setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000) : null; // Chrome stops an idle worker after 30 s
  if (running) chrome.alarms.create(ALARM, { periodInMinutes: 0.5 }); else chrome.alarms.clear(ALARM); // restarts the worker if Chrome stops it anyway
  clearTimeout(rest); if (!running) rest = setTimeout(() => { restHelper(); if (!runner.busy) closeOffscreen(); }, HELPER_REST);
  badge(); setTimeout(notify); // after the step or answer that belongs to this change is in place
}
const waitingItem = () => runner.chat.status === 'waiting' ? runner.chat.items.find(i => i.state === 'waiting' && i.ask?.answer == null) : null;
function badge() {
  const { status } = runner.chat, text = ports.size ? '' : status === 'running' ? '…' : ['waiting', 'paused', 'interrupted'].includes(status) ? '!' : '';
  chrome.action.setBadgeText({ text }); chrome.action.setBadgeBackgroundColor({ color: status === 'running' ? '#7c3aed' : '#d97706' });
}
let told = '', was = 'idle';
/** With no panel open, say when the user is needed or the task has ended. */
function notify() {
  const { status, items, reason } = runner.chat, ask = waitingItem(), worked = ['running', 'waiting'].includes(was); was = status;
  const id = ask ? `ask:${ask.id}` : !worked ? '' : status === 'paused' ? 'paused' : status === 'idle' ? 'done' : '';
  if (told.startsWith('ask:') && (told !== id || ports.size)) { chrome.notifications.clear(told); told = ''; }
  if (ports.size || !id || told === id) return;
  told = ask ? id : '';
  const last = items.findLast(i => ['text', 'error', 'note'].includes(i.type))?.text || '', short = t => t.replace(/[*#`>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const [title, message, extra] = ask ? ['The agent needs your approval', ask.ask.text, { requireInteraction: true, buttons: [{ title: 'Approve' }, { title: 'Decline' }] }]
    : status === 'paused' ? ['The agent needs attention', short(runner.chat.pausedFor ? reason : items.findLast(i => i.type === 'error')?.text || reason)] : ['The agent has finished', short(last) || 'Open the agent to see the result.'];
  chrome.notifications.create(id, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon-128.png'), title, message, ...extra });
}
async function openAgent() {
  const url = chrome.runtime.getURL(PANEL), [open] = await chrome.tabs.query({ url });
  if (open) { await chrome.tabs.update(open.id, { active: true }); await chrome.windows.update(open.windowId, { focused: true }); }
  else await chrome.tabs.create({ url }); // Chrome does not let a notification open the side panel
}

// ---- Start-up. Listeners are added at once, because an event may be what woke this worker. ----
const ready = (async () => {
  const { agentAlive } = await chrome.storage.session.get('agentAlive'); // cleared when Chrome restarts or the extension reloads
  await chrome.storage.session.set({ agentAlive: true });
  told = Object.keys(await chrome.notifications.getAll()).find(id => id.startsWith('ask:')) || ''; // a question an earlier worker showed
  was = 'running'; await runner.boot(!!agentAlive); if (!runner.busy) was = runner.chat.status;
  statusChanged();
})().catch(e => console.warn('Toolnest agent could not load the saved chat', e));

const COMMANDS = {
  send: m => runner.send(m.text, m.files), stop: () => runner.stop(), answer: m => runner.answer(m.id, m.ok), resume: () => runner.resume(), discard: () => runner.discard(), new: () => runner.clear(),
  settings: () => { if (!runner.busy) { runner.provider = null; restHelper(); } }, // also picks up changes to bridge/.env
};
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'agent' || port.sender?.id !== chrome.runtime.id) return;
  let open = true;
  port.onDisconnect.addListener(() => { open = false; ports.delete(port); badge(); notify(); });
  port.onMessage.addListener(async m => {
    await ready;
    if (m.cmd === 'log') { if (open) port.postMessage({ type: 'log', log: runner.log(m.id) }); return; }
    const ok = await COMMANDS[m.cmd]?.(m);
    if (m.cmd === 'send' && open) port.postMessage({ type: 'sent', ok, seq: m.seq });
  });
  ready.then(() => { if (!open) return; ports.add(port); port.postMessage({ type: 'snapshot', ...runner.view(), model }); badge(); notify(); });
});
chrome.notifications.onButtonClicked.addListener(async (id, button) => { await ready; if (id.startsWith('ask:')) runner.answer(+id.slice(4), button === 0); chrome.notifications.clear(id); });
chrome.notifications.onClicked.addListener(id => { chrome.notifications.clear(id); openAgent(); });
chrome.alarms.onAlarm.addListener(() => {}); // waking the worker is enough: start-up carries on with the task
chrome.runtime.onStartup.addListener(() => {}); // shows the badge if a task was interrupted
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && (changes.ai || changes.claudeKey) && !runner.busy) runner.provider = null; });
