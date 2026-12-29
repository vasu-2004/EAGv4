// Hidden page that runs the PDF, image and text tools for the agent. Files come and go through the store, by key.
import { TOOLS, byId, search, runTextTool, runFileTool } from '../tools/index.js';
import { qrBlob } from '../tools/custom.js';
import { describe } from '../agent/tools.js';
import { getFile, putFile } from '../agent/store.js';

/** A copy of an image small enough for a model to look at: at most 1568 px, JPEG. */
async function forModel(blob) {
  const bmp = await createImageBitmap(blob), k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k))), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(out); });
  return { media_type: 'image/jpeg', data: url.split(',')[1] };
}
const OPS = {
  find({ query }) {
    const hits = search(query).filter(t => t.kind !== 'custom').slice(0, 8);
    return JSON.stringify(hits.length ? hits.map(describe) : { note: 'No match. Try broader words.', categories: [...new Set(TOOLS.map(t => t.cat))] }, null, 1);
  },
  text({ id, input, options, input2 }) {
    const t = byId[id]; if (!t || t.kind !== 'text') throw new Error(`"${id}" is not a text tool. Use find_tools.`);
    return runTextTool(t, input, options, input2);
  },
  async files({ id, files, options }) {
    const t = byId[id]; if (!t || t.kind !== 'file') throw new Error(`"${id}" is not a file tool. Use find_tools.`);
    const input = []; for (const f of files) input.push(new File([await getFile(f.key)], f.name, { type: f.type }));
    const out = [];
    for (const o of await runFileTool(t, input, options)) out.push(o.blob ? { ...await putFile(o.blob, o.name), note: o.note } : { text: o.text });
    return out;
  },
  async qr({ text }) { return putFile(await qrBlob(text, { size: 600 }), 'qr-code.png'); },
  async image({ key }) { return forModel(await getFile(key)); },
  async url({ key }) { return URL.createObjectURL(await getFile(key)); },
  revoke({ url }) { URL.revokeObjectURL(url); },
};
// A program of the agent: one sandboxed frame per program. This page only passes messages between it and the service worker.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'program' || port.sender?.id !== chrome.runtime.id) return;
  const frame = document.createElement('iframe'), { port1, port2 } = new MessageChannel(); let gone = false;
  port1.onmessage = e => { if (!gone) port.postMessage(e.data); };
  port.onMessage.addListener(m => port1.postMessage(m)); // waits in the channel until the frame is ready
  port.onDisconnect.addListener(() => { gone = true; port1.close(); frame.remove(); });
  frame.onload = () => frame.contentWindow.postMessage('start', '*', [port2]);
  frame.src = '../sandbox/sandbox.html'; document.body.append(frame);
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.to !== 'offscreen' || sender.id !== chrome.runtime.id) return;
  (async () => OPS[m.op](m.args))().then(value => reply({ value: value ?? null }), e => reply({ error: e?.message || String(e) }));
  return true;
});
