// The sandbox for programs the agent writes. Chrome gives this page no extension access, and its content policy (static/manifest.json)
// allows no network. The program runs in a worker, so that one that hangs can be ended. It can only send tool calls to the page around it.
const SOURCE = `(() => {
  const post = self.postMessage.bind(self), waiting = new Map(), Fn = Object.getPrototypeOf(async function () {}).constructor; let seq = 0;
  const plain = v => v === undefined ? null : JSON.parse(JSON.stringify(v) ?? 'null');
  const call = (name, input) => new Promise((ok, no) => { const id = ++seq; const m = { type: 'call', id, name, input: plain(input) }; waiting.set(id, { ok, no }); post(m); });
  const tools = new Proxy({}, { get: (_, name) => typeof name === 'string' && name !== 'then' ? (input = {}) => call(name, input) : undefined });
  const log = (...a) => post({ type: 'log', text: a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') });
  const sleep = ms => new Promise(r => setTimeout(r, Math.min(60000, +ms || 0)));
  self.onmessage = async ({ data: m }) => {
    if (m.type === 'ping') return post({ type: 'pong' });
    if (m.type === 'result') { const w = waiting.get(m.id); waiting.delete(m.id); return m.error == null ? w?.ok(m.value) : w?.no(new Error(m.error)); }
    if (m.type !== 'run') return;
    try { post({ type: 'end', value: plain(await new Fn('tools', 'log', 'sleep', '"use strict";' + m.code)(tools, log, sleep)) }); }
    catch (e) { post({ type: 'end', error: e instanceof Error ? e.name + ': ' + e.message : String(e) }); }
  };
})();`;
const HANG = 10000;

addEventListener('message', e => {
  const port = e.ports[0]; if (!port) return;
  const worker = new Worker(URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }))); let asked = 0;
  const finish = m => { clearInterval(beat); worker.terminate(); port.postMessage(m); };
  const beat = setInterval(() => {
    if (!asked) { asked = Date.now(); worker.postMessage({ type: 'ping' }); }
    else if (Date.now() - asked > HANG) finish({ type: 'end', error: 'The program hung (an endless loop?) and was stopped.' });
  }, 1000);
  worker.onmessage = ({ data }) => { if (data.type === 'pong') asked = 0; else if (data.type === 'end') finish(data); else port.postMessage(data); };
  worker.onerror = x => finish({ type: 'end', error: x.message || 'The program could not start.' });
  port.onmessage = ({ data }) => worker.postMessage(data);
}, { once: true });
