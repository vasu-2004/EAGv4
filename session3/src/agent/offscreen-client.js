// The service worker has no page of its own, so PDF, image and text tools run in a hidden offscreen page. This starts it and calls it.
let starting = null;
const exists = async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
async function ensure() {
  if (!starting && await exists()) return; // while it is still loading it exists but does not listen yet
  starting ??= chrome.offscreen.createDocument({ url: 'offscreen/offscreen.html', reasons: ['WORKERS', 'BLOBS', 'DOM_PARSER'], justification: 'Runs the PDF, image and text tools the agent uses.' }).finally(() => { starting = null; });
  await starting;
}
export async function offscreen(op, args = {}) {
  await ensure();
  const r = await chrome.runtime.sendMessage({ to: 'offscreen', op, args });
  if (!r) throw new Error('The tool page closed before it finished. Try again.');
  if (r.error) throw new Error(r.error);
  return r.value;
}
/** A fresh sandbox for one program, inside the offscreen page. Closing it ends the program. */
export async function startSandbox() {
  await ensure(); const port = chrome.runtime.connect({ name: 'program' });
  return { send: m => port.postMessage(m), close: () => port.disconnect(), onMessage: (fn, closed) => { port.onMessage.addListener(fn); port.onDisconnect.addListener(() => { void chrome.runtime.lastError; closed(); }); } };
}
export async function closeOffscreen() { if (await exists()) await chrome.offscreen.closeDocument().catch(() => {}); }
