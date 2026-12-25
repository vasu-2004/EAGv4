// Thin wrappers around chrome.tabs / scripting / permissions used by the workspace, popup and agent.
export const ALL_SITES = { origins: ['<all_urls>'] };
const isWeb = t => t && /^https?:|^file:/.test(t.url || '');

export async function activeWebTab() {
  const [cur] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (isWeb(cur)) return cur;
  const tabs = (await chrome.tabs.query({})).filter(isWeb).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return tabs[0] || null;
}
export async function webTabs() {
  return (await chrome.tabs.query({})).filter(isWeb).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
}
export async function hasAllSites() { try { return await chrome.permissions.contains(ALL_SITES); } catch { return false; } }
export async function requestAllSites() { return chrome.permissions.request(ALL_SITES); }

export async function runInTab(tabId, func, args = [], world = 'ISOLATED') {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world });
    return res?.result;
  } catch (e) {
    const msg = String(e?.message || e);
    if (/Cannot access|permission|host/i.test(msg)) throw new Error('Toolnest needs permission to read this page. Open Toolnest from the toolbar on that tab, or allow access to all sites in Settings.');
    if (/chrome:\/\/|chrome-extension|webstore|Cannot script/i.test(msg)) throw new Error('Chrome does not let extensions read this kind of page (browser settings, the Web Store, or other extensions).');
    throw e;
  }
}

export async function screenshotTab(tab, format = 'png') {
  if (!tab.active) { await chrome.tabs.update(tab.id, { active: true }); await new Promise(r => setTimeout(r, 350)); }
  const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format, quality: 92 });
  return url; // data URL
}
export async function dataURLToBlob(url) { return (await fetch(url)).blob(); }
