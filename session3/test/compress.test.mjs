// Context compression with each provider's real history format and a scripted model. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from '../src/agent/runner.js';
import { ClaudeProvider, BridgeProvider, OllamaProvider, ChromeAIProvider } from '../src/agent/providers.js';
import { executeTool } from '../src/agent/tools.js';
import { estimate, ranges, shapeOf, shorten } from '../src/agent/compress.js';
import { RunLog } from '../src/agent/log.js';

const page = n => `PAGE${n} secret-${n * 7919} ` + `lorem ipsum ${n} `.repeat(900) + `end-${n}`; // about 13,000 characters
const MAKE = { claude: saved => new ClaudeProvider({ apiKey: 'x', system: 's', saved }), bridge: saved => new BridgeProvider({ system: 's', saved }), ollama: saved => new OllamaProvider({ system: 's', saved }) };
const ADD = { // what each provider stores for a reply
  claude: (p, text, calls) => p.messages.push({ role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 'sig' }, ...(text ? [{ type: 'text', text }] : []), ...calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input }))] }),
  bridge: (p, text, calls) => p.messages.push({ role: 'assistant', text, tool_calls: calls.map(c => ({ id: c.id, name: c.name, args: c.input, signature: 'sig' })) }),
  ollama: (p, text, calls) => p.messages.push({ role: 'assistant', content: text, tool_calls: calls.length ? calls.map(c => ({ id: c.id, function: { name: c.name, arguments: c.input } })) : undefined }),
};
/** Every call must be followed at once by exactly its results, and no result may stand alone. */
function paired(kind, messages) {
  const s = shapeOf(kind); let open = [];
  for (const m of messages) {
    const rs = s.results(m).map(r => r.id);
    if (rs.length) { for (const id of rs) { assert.equal(open.shift(), id, 'result without its call'); } continue; }
    assert.deepEqual(open, [], 'call without a result');
    if (m.role === 'assistant') open = kind === 'claude' ? m.content.filter(b => b.type === 'tool_use').map(b => b.id) : (m.tool_calls || []).map(c => c.id);
  }
}
/** Reads `pages` pages one by one, then answers. */
function world(kind, pages, extra = {}) {
  const w = { disk: null, saves: 0, dieAt: 0, sent: [], prompts: [], slept: 0, ...extra };
  const store = { loadChat: async () => w.disk && structuredClone(w.disk), clearAll: async () => { w.disk = null; }, putFile: async (b, name) => ({ key: name, name, type: 'text/plain', size: 1 }),
    saveChat: async c => { if (w.dead) return new Promise(() => {}); w.disk = structuredClone(c); if (++w.saves === w.dieAt) { w.dead = true; w.crashed(); return new Promise(() => {}); } } };
  w.runner = () => { w.dead = false; return new Runner({ store, compressAt: w.limit ?? 12000, fadeAfter: 0, version: '0', toolNames: [], emit() {}, autoApprove: async () => true, sleep: async () => { w.slept++; }, findTab: async t => t || { id: 1, url: 'http://a/', title: 'A' }, modelImage: async () => ({ media_type: 'image/png', data: 'AAAA' }),
    makeProvider: async saved => {
      const p = MAKE[kind](saved); p.canSeeImages = async () => true; p.window = async () => w.window ?? null;
      p.complete = async prompt => { w.prompts.push(prompt); if (w.badSummary) throw Object.assign(new Error('down'), { retryable: w.badSummary === 'retry' }); return { text: 'SUMMARY of facts', usage: { input: 50, output: 5 } }; };
      p.step = async () => {
        paired(kind, p.messages); w.sent.push(structuredClone(p.messages)); await w.onStep?.(p);
        const n = w.runnerNow.chat.items.filter(i => i.type === 'step').length + 1;
        const calls = n <= pages ? [{ id: `c${n}`, name: n === w.shot ? 'shot' : 'read', input: { n } }] : [];
        ADD[kind](p, calls.length ? '' : 'Answer', calls); return { stop: 'x', toolCalls: calls, usage: null };
      };
      return p;
    },
    executeTool: async (name, input, ctx) => { w.ctx = ctx; return name === 'shot' ? { text: 'Screenshot taken', images: [{ media_type: 'image/png', data: 'AAAA' }] } : { text: page(input.n) }; } }); };
  w.start = () => (w.runnerNow = w.runner());
  return w;
}
const settled = async r => { for (let i = 0; i < 1000; i++) { if (!r.busy && !r.driving) return; await new Promise(ok => setTimeout(ok, 2)); } throw new Error('did not settle'); };
const results = r => r.chat.items.filter(i => i.type === 'step').map(i => i.result);

for (const kind of Object.keys(MAKE)) {
  test(`compress ${kind}: a long task stays under the limit, nothing saved is lost, and the agent is told`, async () => {
    const w = world(kind, 14, { shot: 2 }), r = w.start();
    await r.send('Compare the pages. Budget 400 euros.', [{ key: 'k', name: 'list.png', type: 'image/png', size: 5 }]); await settled(r);
    assert.equal(r.chat.status, 'idle'); const last = JSON.stringify(w.sent.at(-1));
    for (const m of w.sent) assert.ok(estimate(m) < 12000, `sent ${estimate(m)}`);
    results(r).forEach((t, i) => assert.equal(t, i === 1 ? 'Screenshot taken' : page(i + 1))); // full on disk
    assert.deepEqual(w.disk.items.filter(i => i.type === 'step').map(i => i.result), results(r));
    assert.ok(w.prompts.length >= 1); assert.match(w.prompts[0], /secret-7919/); // the summary was written from the full text
    for (const part of [/Budget 400 euros/, /f1 list\.png/, /tab_id 1/, /SUMMARY of facts/, /Context compressed/, /read_earlier_result/]) assert.match(last, part);
    assert.match(last, /end-14/); assert.match(last, /AAAA/); // newest result whole, the user's image carried over
    const compressed = w.sent.filter((m, i) => i && JSON.stringify(m.at(-1)).includes('Context compressed')).length, noted = r.chat.items.filter(i => i.type === 'compress').length;
    assert.ok(noted > 0 && compressed === noted, `${compressed} told, ${noted} shown`); assert.ok(!r.chat.items.some(i => i.draft));
    const log = RunLog.from(structuredClone(r.chat.runs[0])).toMarkdown(k => k.name); assert.match(log, /Context compressed/); assert.match(log, /SUMMARY of facts/); assert.match(log, /end-1\n/);
    const got = await executeTool('read_earlier_result', { step: 1, max_chars: 60000 }, w.ctx); assert.ok(got.text.endsWith(page(1)));
    const a = await executeTool('read_earlier_result', { step: 3, max_chars: 100 }, w.ctx), b = await executeTool('read_earlier_result', { step: 3, offset: 100, max_chars: 60000 }, w.ctx);
    assert.equal(a.text.split('data.\n\n')[1] + b.text.split('data.\n\n')[1], page(3)); await assert.rejects(executeTool('read_earlier_result', { step: 99 }, w.ctx), /no finished step/);
    await r.send('And now?'); await settled(r); assert.match(JSON.stringify(w.sent.at(-1)), /And now\?/); // the chat goes on
  });
  test(`compress ${kind}: old results are shortened without a model call when that is enough`, async () => {
    const w = world(kind, 9, { limit: 30000 }), r = w.start(); await r.send('go'); await settled(r); const m = JSON.stringify(w.sent.at(-1));
    assert.equal(w.prompts.length, 0); assert.match(m, /truncated: [\d,]+ characters\. For the full, exact text call read_earlier_result with step 1, part /); assert.match(m, /end-9/); assert.doesNotMatch(m, /end-1[^\d]/);
    const kept = w.sent.at(-1).filter(x => x.role === 'assistant'); assert.equal(kept.length, 9); if (kind !== 'ollama') assert.ok(kept.every(x => /sig/.test(JSON.stringify(x)))); // signatures untouched
  });
  test(`compress ${kind}: dies after any save, then finishes`, async () => {
    const total = await (async () => { const w = world(kind, 6), r = w.start(); await r.send('go'); await settled(r); assert.ok(r.chat.items.some(i => i.type === 'compress')); return w.saves; })();
    for (let at = 1; at <= total; at++) {
      const w = world(kind, 6, { dieAt: at }), crash = new Promise(ok => { w.crashed = ok; }); w.start().send('go'); await crash; w.dieAt = 0;
      const r = w.start(); await r.boot(true); await settled(r);
      assert.equal(r.chat.status, 'idle', `save ${at}`); results(r).forEach((t, i) => assert.equal(t, page(i + 1))); assert.equal(results(r).length, 6); assert.ok(!r.chat.items.some(i => i.draft));
    }
  });
}

test('compress: below the limit nothing changes', async () => {
  const w = world('bridge', 5, { limit: 50000 }), r = w.start(); await r.send('go'); await settled(r);
  assert.ok(!r.chat.items.some(i => i.type === 'compress')); assert.equal(w.sent.at(-1).filter(m => m.role === 'tool').length, 5); assert.doesNotMatch(JSON.stringify(w.sent.at(-1)), /truncated|Context compressed/);
});
test('compress: a small model compresses earlier, and one huge result is cut to fit', async () => {
  const w = world('ollama', 1, { limit: 50000, window: 3000 }), r = w.start(); await r.send('go'); await settled(r); const m = JSON.stringify(w.sent.at(-1));
  assert.match(m, /more characters\. Call read_earlier_result with step 1 and offset/); assert.equal(results(r)[0], page(1));
});
for (const how of ['retry', 'stop']) test(`compress: a failing summary (${how}) does not end the task`, async () => {
  const w = world('bridge', 9, { badSummary: how }), r = w.start(); await r.send('go'); await settled(r);
  assert.equal(r.chat.status, 'idle'); assert.ok(w.sent.every(m => estimate(m) < 12000)); assert.equal(results(r).length, 9); assert.ok(!r.chat.items.some(i => i.type === 'error' || i.type === 'retry'));
  assert.ok(w.prompts.length <= (how === 'retry' ? 12 : 2), `${w.prompts.length} tries`);
});
test('compress: "too long" from the model compresses harder once, then explains', async () => {
  let refuse = 1; const long = Object.assign(new Error('too big'), { overflow: true });
  const w = world('bridge', 5, { limit: 50000, onStep: async p => { if (p.messages.length > 8 && refuse) { refuse--; throw long; } } }), r = w.start(); await r.send('go'); await settled(r);
  assert.equal(r.chat.status, 'idle'); assert.equal(r.chat.items.filter(i => i.type === 'compress').length, 1);
  const w2 = world('bridge', 5, { limit: 50000, onStep: async p => { if (results(w2.runnerNow).length > 3) throw long; } }), r2 = w2.start(); await r2.send('go'); await settled(r2);
  assert.equal(r2.chat.status, 'paused'); assert.match(r2.chat.items.findLast(i => i.type === 'error').text, /too long for the model, even after/);
});
test('compress: Stop and New chat work while a summary is written', async () => {
  for (const act of ['stop', 'clear']) {
    const w = world('bridge', 12), r = w.start(), make = r.deps.makeProvider; let hit; const inside = new Promise(ok => { hit = ok; });
    r.deps.makeProvider = async s => { const p = await make(s); p.complete = (_, { signal }) => { hit(); return new Promise((_, no) => signal.addEventListener('abort', () => no(Object.assign(new Error('Stopped.'), { aborted: true })))); }; return p; };
    r.send('go'); await inside; await r[act](); await settled(r); await new Promise(ok => setTimeout(ok, 10));
    assert.equal(r.chat.status, 'idle'); assert.ok(!r.chat.items.some(i => i.draft || /Compressing/.test(i.text || ''))); if (act === 'clear') assert.equal(w.disk, null);
  }
});
test('compress: Chrome built-in AI starts a fresh session when nearly full', async () => {
  const w = world('bridge', 3), r = w.start(), p = new ChromeAIProvider({ system: 's' }), asked = []; let n = 0, made = 0;
  p.ensure = async () => { p.session ??= (made++, { contextWindow: 6000, get contextUsage() { return this.used || 100; } }); };
  p.step = async () => { await p.ensure(); asked.push(p.pending); p.session.used = 5000; return n++ < 1 ? { toolCalls: [{ id: 'a', name: 'read', input: { n: 1 } }] } : { toolCalls: [] }; };
  r.deps.makeProvider = async () => p; await r.send('Find the secret'); await settled(r);
  assert.equal(made, 2); assert.match(asked[1], /Context compressed[\s\S]*Find the secret/); assert.ok(r.chat.items.some(i => i.type === 'compress'));
});
test('compress: helpers', () => {
  assert.equal(ranges([3, 1, 2, 5, 5]), '1–3, 5'); assert.ok(estimate('नमस्ते दुनिया') > 2 * estimate('hello world!!')); assert.equal(estimate({ data: 'A'.repeat(99999) }), 1002);
  const m = [{ role: 'user', text: 'x' }, { role: 'assistant', tool_calls: [{ id: 'old' }] }, { role: 'tool', results: [{ id: 'old', text: 'y'.repeat(5000) }] }];
  assert.equal(shorten('bridge', m, () => null, 0).messages, m); // a result that could not be read again is never dropped
});
