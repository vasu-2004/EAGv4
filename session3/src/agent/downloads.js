// Files the agent gets from the web: catching what a button downloads, fetching addresses, and saving to Downloads.
import { runInTab, dataURLToBlob } from '../shared/browser.js';
import { armDownloadCapture, pollDownloadCapture, takeDownloadCapture, fetchInPage } from '../shared/pagefns.js';

const MAX_MB = 50, SAFE_FILE = /\.(pdf|png|jpe?g|webp|gif|svg|ico|txt|md|csv|json|ya?ml|html?|mp3|m4a|wav|mp4|zip|docx?|xlsx?|pptx?)$/i;
export const safeName = n => String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(-120) || 'download';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Run `click` in a tab and catch any file it makes the page download. → { result, files: [{name, blob, source}], requests, saved } */
export async function clickAndCatch(tabId, click, expectDownload) {
  const armed = await runInTab(tabId, armDownloadCapture, [], 'MAIN').catch(() => false);
  const chromeItems = [], onCreated = i => { if (!i.byExtensionId) chromeItems.push(i); };
  chrome.downloads?.onCreated.addListener(onCreated);
  try {
    const result = await click();
    if (!result?.ok) return { result, files: [], requests: [], saved: [] };
    // The page usually fetches the file first, so wait longer when a download is expected.
    const end = Date.now() + (expectDownload ? 20000 : result.download ? 8000 : 700);
    while (Date.now() < end) {
      await sleep(200);
      if (chromeItems.length || (armed && await runInTab(tabId, pollDownloadCapture, [], 'MAIN').catch(() => 0))) break;
    }
    const got = armed ? await runInTab(tabId, takeDownloadCapture, [MAX_MB * 1048576], 'MAIN').catch(() => null) : null; // null: the click left the page
    const files = [];
    for (const f of got?.files || []) files.push({ name: safeName(f.name), blob: await dataURLToBlob(f.data), source: f.source });
    return { result, files, requests: got?.requests || [], saved: chromeItems.map(i => i.finalUrl || i.url) };
  } finally {
    chrome.downloads?.onCreated.removeListener(onCreated);
    if (armed) runInTab(tabId, takeDownloadCapture, [0], 'MAIN').catch(() => {}); // always put the page's own functions back
  }
}

/** Fetch one address: through the open page when it is the same site (keeps its sign-in), else from the extension. */
export async function fetchOne(url, tab) {
  let r;
  if (tab && new URL(tab.url).origin === new URL(url).origin) r = await runInTab(tab.id, fetchInPage, [url, MAX_MB * 1048576]);
  else {
    if (!await chrome.permissions.contains({ origins: [new URL(url).origin + '/*'] })) throw new Error('needs permission for this site: open a page on it first, or allow all sites in Settings');
    r = await fetchInPage(url, MAX_MB * 1048576);
  }
  if (!r) throw new Error('the page closed or moved on');
  if (r.error) throw new Error(r.error);
  const blob = await dataURLToBlob(r.data), ext = (new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1] || '').toLowerCase();
  if (/text\/html/i.test(r.type) && ext && !/^(html?|php|aspx?|jsp)$/.test(ext)) throw new Error('not available: the site sent a web page instead of the file');
  if (ext === 'pdf' && !(await blob.slice(0, 1024).text()).includes('%PDF')) throw new Error('not available: this is not a valid PDF');
  return { name: safeName(r.name), blob };
}
/** Fetch several addresses, a few at a time, keeping their order. */
export async function fetchFiles(urls, tab) {
  const out = new Array(urls.length); let next = 0;
  const worker = async () => { while (next < urls.length) { const i = next++; try { out[i] = { url: urls[i], ...await fetchOne(urls[i], tab) }; } catch (e) { out[i] = { url: urls[i], error: e.message }; } } };
  await Promise.all(Array.from({ length: 4 }, worker));
  return out;
}

export const isSafeFile = name => SAFE_FILE.test(name);
/** Save a blob to the Downloads folder and wait until Chrome has written it. Returns the final file name. */
export async function saveToDownloads(blob, name) {
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({ url, filename: safeName(name), conflictAction: 'uniquify' });
    for (;;) { // may wait on the user if Chrome is set to ask where to save
      const [item] = await chrome.downloads.search({ id });
      if (!item || item.state === 'interrupted') throw new Error(item?.error === 'USER_CANCELED' ? 'The user cancelled the save.' : `Chrome could not save the file (${item?.error || 'unknown reason'}).`);
      if (item.state === 'complete') return item.filename.split(/[\\/]/).pop();
      await sleep(200);
    }
  } finally { URL.revokeObjectURL(url); }
}
