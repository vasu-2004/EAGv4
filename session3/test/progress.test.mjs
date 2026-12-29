// Task list, final check, loop and budget guard, with a scripted model. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from '../src/agent/runner.js';
import { BridgeProvider } from '../src/agent/providers.js';
import { executeTool } from '../src/agent/tools.js';
import { cleanTasks, repeats, saysChecked } from '../src/agent/progress.js';
import { opening } from '../src/agent/compress.js';
import { RunLog } from '../src/agent/log.js';

/** script: replies in order, or (n, messages, w) → reply. A reply is { text, calls: [[name, input]], usage } or an Error to throw. */
function world(script, extra = {}) {
  const w = { disk: null, saves: 0, dieAt: 0, sent: [], ...extra };
  const store = { loadChat: async () => w.disk && structuredClone(w.disk), clearAll: async () => { w.disk = null; }, saveChat: async c => { if (w.dead) return new Promise(() => {}); w.disk = structuredClone(c); if (++w.saves === w.dieAt) { w.dead = true; w.crashed(); return new Promise(() => {}); } } };
  w.runner = () => { w.dead = false; return new Runner({ store, version: '0', toolNames: [], emit() {}, autoApprove: async () => true, sleep: async () => {}, findTab: async t => t || { id: 1, url: 'http://a/', title: 'A' }, tokenBudget: async () => w.budget || 0,
    makeProvider: async saved => {
      const p = new BridgeProvider({ system: 's', saved }); p.window = async () => null; p.complete = async () => ({ text: 'SUMMARY' });
      p.step = async ({ onText, signal }) => {
        w.sent.push(structuredClone(p.messages)); const n = p.messages.filter(m => m.role === 'assistant').length;
        const r = typeof script === 'function' ? await script(n, p.messages, w, signal) : script[n]; if (r instanceof Error) throw r;
        for (const part of (r.text || '').match(/[\s\S]{1,4}/g) || []) onText(part); // arrives in pieces
        const calls = (r.calls || []).map(([name, input = {}], i) => ({ id: `c${n}-${i}`, name, input }));
        p.messages.push({ role: 'assistant', text: r.text || '', tool_calls: calls.map(c => ({ id: c.id, name: c.name, args: c.input })) });
        return { stop: 'x', toolCalls: calls, usage: r.usage ? { input: r.usage, output: 0, cached: 0, thinking: 0 } : null };
      };
      return p;
    },
    executeTool: async (name, input, ctx) => name === 'update_tasks' ? executeTool(name, input, ctx) : { text: name === 'same' ? 'same result' : `${name} ${JSON.stringify(input)}` }, ...w.deps }); };
  return w;
}
const settled = async r => { for (let i = 0; i < 1500; i++) { if (!r.busy && !r.driving) return; await new Promise(ok => setTimeout(ok, 2)); } throw new Error('did not settle'); };
const go = async w => { const r = w.runner(); await r.send('Do the parts'); await settled(r); return r; };
const list = (...s) => ['update_tasks', { tasks: s.map((status, i) => ({ text: `Part ${i + 1}`, status, ...(status === 'skipped' ? { note: 'why' } : {}) })) }];
const said = r => r.chat.items.filter(i => i.type === 'text').map(i => i.text);
const lastUser = m => m.at(-1).text || m.at(-1).results?.at(-1).text || '';
const reads = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ calls: [['read', { n: from + i }]] }));

test('tasks: one live list, saved, logged and checked once without showing the check', async () => {
  const w = world([{ calls: [list('doing', 'todo')] }, { calls: [['read', { n: 1 }], list('done', 'skipped')] }, { text: 'Here is all of it' }, { text: 'CHECKED' }]), r = await go(w);
  assert.equal(r.chat.status, 'idle'); assert.deepEqual(said(r), ['Here is all of it']); assert.equal(w.sent.length, 4);
  const shown = r.chat.items.filter(i => i.type === 'tasks'); assert.equal(shown.length, 1); assert.deepEqual(shown[0].tasks.map(t => t.status), ['done', 'skipped']); assert.deepEqual(w.disk.tasks, shown[0].tasks);
  assert.match(lastUser(w.sent[3]), /^\[Check before finishing[\s\S]*2\. \[skipped\] Part 2 \(why\)/);
  const log = RunLog.from(structuredClone(r.chat.runs[0])).toMarkdown(k => k.name); assert.match(log, /Task list \| 1 done, 1 skipped/); assert.match(log, /Final check \| Everything was done/); assert.match(log, /- \[x\] Part 1/);
  await r.send('Something else'); assert.equal(r.chat.tasks, null);
});
test('check: small requests are not checked, and 5 tool calls are', async () => {
  const w = world([...reads(4), { text: 'Small' }]); await go(w); assert.equal(w.sent.length, 5);
  const w2 = world([...reads(5), { text: 'Bigger' }, { text: '**CHECKED**' }]), r2 = await go(w2); assert.equal(w2.sent.length, 7); assert.deepEqual(said(r2), ['Bigger']);
});
test('check: a missing part is done, and the list may be ticked off first', async () => {
  const w = world([...reads(5), { text: 'Half' }, { calls: [['read', { n: 9 }]] }, { text: 'Now whole' }]), r = await go(w);
  assert.deepEqual(said(r), ['Half', 'Now whole']); assert.match(r.chat.runs[0].check, /missing/); assert.equal(w.sent.length, 8); // checked once only
  const w2 = world([{ calls: [list('doing', 'done')] }, { text: 'Fine' }, { calls: [list('done', 'done')] }, { text: 'CHECKED' }]), r2 = await go(w2);
  assert.deepEqual(said(r2), ['Fine']); assert.equal(r2.chat.runs[0].check, 'Everything was done'); assert.equal(r2.chat.tasks[0].status, 'done');
  const w3 = world([...reads(5), { text: 'Wrong' }, { text: 'Corrected answer' }]); assert.deepEqual(said(await go(w3)), ['Wrong', 'Corrected answer']);
});
test('check: an error or Stop keeps the answer, and the chat goes on', async () => {
  const w = world([...reads(5), { text: 'Answer' }, new Error('Signed out')]), r = await go(w);
  assert.equal(r.chat.status, 'idle'); assert.deepEqual(said(r), ['Answer']); assert.ok(!r.chat.items.some(i => i.type === 'error')); assert.equal(r.chat.provider.messages.at(-1).role, 'assistant');
  let hit; const inside = new Promise(ok => { hit = ok; });
  const w2 = world((n, m, _, signal) => n < 5 ? reads(1, n)[0] : n === 5 ? { text: 'Answer' } : new Promise((_, no) => { hit(); signal.addEventListener('abort', () => no(Object.assign(new Error('Stopped.'), { aborted: true }))); })), r2 = w2.runner();
  await r2.send('go'); await inside; r2.stop(); await settled(r2); assert.equal(r2.chat.status, 'idle'); assert.equal(r2.chat.runs[0].outcome, 'Finished'); assert.deepEqual(said(r2), ['Answer']);
});
test('tasks: a reminder comes after 8 steps without an update, then only every 8', async () => {
  const w = world([{ calls: [list('doing', 'todo')] }, ...reads(17), { calls: [list('done', 'done')] }, { text: 'ok' }, { text: 'CHECKED' }]); await go(w);
  assert.deepEqual(w.sent.map((m, i) => /has not changed for/.test(lastUser(m)) ? i : 0).filter(Boolean), [9, 17]);
});
test('loop: told at 6, paused at 12, and Resume starts the count again', async () => {
  const w = world(() => ({ calls: [['same']] })), r = await go(w);
  assert.equal(r.chat.status, 'paused'); assert.match(r.chat.reason, /nothing new/); assert.equal(w.sent.length, 13); assert.ok(!r.chat.items.some(i => i.type === 'error'));
  assert.deepEqual(w.sent.map((m, i) => /Your last 6 steps repeated/.test(lastUser(m)) ? i : 0).filter(Boolean), [7]);
  await r.resume(); await settled(r); assert.equal(w.sent.length, 25); assert.match(w.sent[13].at(-1).text, /You were paused because/); assert.equal(r.chat.status, 'paused'); assert.match(RunLog.from(structuredClone(r.chat.runs[0])).toMarkdown(), /paused for repeating steps/);
});
test('loop: clicking Next and reading a new page each time is progress', async () => {
  const w = world(n => n < 60 ? { calls: [n % 2 ? ['read', { n }] : ['same']] } : { text: /Check before/.test('') ? '' : n === 60 ? 'Read 30 pages' : 'CHECKED' }), r = await go(w);
  assert.equal(r.chat.status, 'idle'); assert.ok(!w.sent.some(m => /brought nothing new/.test(lastUser(m)))); assert.deepEqual(said(r), ['Read 30 pages']);
});
test('loop: rewriting the list does not hide a loop', () => {
  const step = (id, name, input, result) => ({ id, type: 'step', name, input, result });
  assert.equal(repeats([{ type: 'user' }, step(1, 'same', {}, 'x'), step(2, 'update_tasks', { a: 1 }, 'y'), step(3, 'same', {}, 'x'), step(4, 'update_tasks', { a: 2 }, 'y'), step(5, 'same', {}, 'x')]), 2);
});
test('budget: pauses with the number, and Resume allows the same again', async () => {
  const w = world(n => n < 9 ? { calls: [['read', { n }]], usage: 300 } : { text: 'Done', usage: 300 }, { budget: 1000 }), r = await go(w);
  assert.equal(r.chat.status, 'paused'); assert.equal(w.sent.length, 4); assert.match(r.chat.reason, /1,200 tokens/);
  await r.resume(); await settled(r); assert.equal(r.chat.status, 'paused'); assert.equal(w.sent.length, 8); await r.resume(); await settled(r);
  assert.equal(r.chat.status, 'idle'); assert.deepEqual(said(r).slice(0, 1), ['Done']); assert.equal(r.chat.items.filter(i => i.type === 'foot').length, 1);
  const free = world(n => n < 9 ? { calls: [['read', { n }]], usage: 9e6 } : { text: n === 9 ? 'Done' : 'CHECKED' }); assert.equal((await go(free)).chat.status, 'idle'); // 0 = no limit
});
test('all of it: dies after any save, then finishes the same way', async () => {
  const script = [{ calls: [list('doing', 'todo')] }, { calls: [['read', { n: 1 }]] }, { calls: [list('done', 'done')] }, { text: 'Whole' }, { text: 'CHECKED' }];
  const base = world(script); await go(base);
  for (const same of [true, false]) for (let at = 1; at <= base.saves; at++) {
    const w = world(script, { dieAt: at }), crash = new Promise(ok => { w.crashed = ok; }); w.runner().send('go'); await crash; w.dieAt = 0;
    const r = w.runner(); await r.boot(same); if (r.chat.status === 'interrupted') { await r.resume(); if (w.disk.tasks && r.chat.items.some(i => i.type === 'tasks')) await settled(r); } await settled(r);
    assert.equal(r.chat.status, 'idle', `save ${at}`); assert.deepEqual(said(r), ['Whole'], `save ${at}`); assert.equal(r.chat.items.filter(i => i.type === 'tasks').length, 1); assert.deepEqual(r.chat.tasks.map(t => t.status), ['done', 'done']);
  }
});
test('tasks: kept by code through compression, and bad lists are explained', async () => {
  const tasks = cleanTasks([{ text: ' A ', status: 'doing' }, { text: 'B', status: 'skipped', note: 'gone' }]);
  assert.match(opening({ requests: ['x'], files: [], tasks, summary: 's' }), /1\. \[doing\] A\n2\. \[skipped\] B \(gone\)/);
  for (const bad of [[], 'x', [{ text: '', status: 'todo' }], [{ text: 'a', status: 'maybe' }], [{ text: 'a', status: 'skipped' }]]) assert.throws(() => cleanTasks(bad));
  assert.deepEqual(['', ' **CHE', 'CHECKED.', 'Check', 'The answer'].map(saysChecked), ['maybe', 'maybe', 'yes', 'no', 'no']);
});
