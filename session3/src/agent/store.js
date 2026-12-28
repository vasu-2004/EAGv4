// What makes the agent durable: the open chat and its files, in IndexedDB. Shared by the worker, the panel and the offscreen page.
let db = null;
function open() {
  return db ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('toolnest-agent', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('chat'); r.result.createObjectStore('files'); };
    r.onsuccess = () => { r.result.onclose = () => { db = null; }; r.result.onversionchange = () => { r.result.close(); db = null; }; resolve(r.result); };
    r.onerror = () => { db = null; reject(r.error); };
  });
}
/** Run one transaction. It resolves only once the data is safely stored. */
async function run(stores, mode, work) {
  const tx = (await open()).transaction(stores, mode, { durability: 'strict' }), req = work(tx);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req?.result);
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('the browser could not store the data'));
  });
}
export const loadChat = () => run(['chat'], 'readonly', tx => tx.objectStore('chat').get('current'));
export const saveChat = chat => run(['chat'], 'readwrite', tx => tx.objectStore('chat').put(chat, 'current'));
export const clearAll = () => run(['chat', 'files'], 'readwrite', tx => { tx.objectStore('chat').clear(); tx.objectStore('files').clear(); });

/** Store a file's contents. The key never repeats, so a new chat can never pick up an old file. → { key, name, type, size } */
export async function putFile(blob, name) {
  const key = crypto.randomUUID();
  await run(['files'], 'readwrite', tx => tx.objectStore('files').put(blob, key));
  return { key, name, type: blob.type, size: blob.size };
}
export async function getFile(key) {
  const blob = await run(['files'], 'readonly', tx => tx.objectStore('files').get(key));
  if (!blob) throw new Error('This file is no longer stored. Attach it or make it again.');
  return blob;
}
