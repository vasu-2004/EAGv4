// Service worker: the agent, right-click menus, keyboard shortcuts and side panel wiring.
import './agent/host.js';

const APP = path => chrome.runtime.getURL('app/app.html' + path);
const TEXT_ACTIONS = [
  ['json-format', 'Format as JSON'], ['jwt-decode', 'Decode JWT'], ['base64-decode', 'Decode Base64'], ['word-count', 'Count words'],
  ['case-convert', 'Change case'], ['hash', 'Hash (MD5/SHA)'], ['timestamp', 'Convert timestamp'], ['token-count', 'Estimate AI tokens'],
];

chrome.runtime.onInstalled.addListener(details => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'agent-selection', title: 'Ask Toolnest agent about “%s”', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'agent-page', title: 'Summarize this page with Toolnest agent', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'tools', title: 'Open selection in Toolnest', contexts: ['selection'] });
    for (const [id, title] of TEXT_ACTIONS) chrome.contextMenus.create({ id: 'tool:' + id, parentId: 'tools', title, contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'qr-link', title: 'QR code for this link', contexts: ['link'] });
  });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  if (details.reason === 'install') chrome.tabs.create({ url: APP('#/') });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'agent-selection' || info.menuItemId === 'agent-page') {
    // Open the panel synchronously inside the user gesture, then hand over the prompt.
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    const prompt = info.menuItemId === 'agent-page' ? 'Summarize this page in a few bullet points, then list anything I should act on.' : `About this text from the page:\n"""${info.selectionText}"""\nExplain it briefly and tell me anything useful about it.`;
    await chrome.storage.session.set({ agentPrompt: prompt });
    return;
  }
  if (String(info.menuItemId).startsWith('tool:')) {
    await chrome.storage.session.set({ handoff: { text: info.selectionText } });
    chrome.tabs.create({ url: APP('#/tool/' + String(info.menuItemId).slice(5)), index: tab.index + 1 });
    return;
  }
  if (info.menuItemId === 'qr-link') {
    await chrome.storage.session.set({ handoff: { text: info.linkUrl } });
    chrome.tabs.create({ url: APP('#/tool/qr-generate'), index: tab.index + 1 });
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-agent' && tab) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  if (command === 'open-workspace') chrome.tabs.create({ url: APP('#/') });
});
