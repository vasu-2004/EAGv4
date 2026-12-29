// What the model is given: long texts truncated after a few rounds, a to-do list per message, and a check against everything asked. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from '../src/agent/runner.js';
import { ClaudeProvider, BridgeProvider, OllamaProvider } from '../src/agent/providers.js';
import { executeTool } from '../src/agent/tools.js';
import { fade, firstWords, isPlaceholder, placeholder } from '../src/agent/compress.js';
import { mergeTasks, goesOn, NO_LIST } from '../src/agent/progress.js';

const MAKE = { claude: saved => new ClaudeProvider({ apiKey: 'x', system: 's', saved }), bridge: saved => new BridgeProvider({ system: 's', saved }), ollama: saved => new OllamaProvider({ system: 's', saved }) };
const ADD = {
  claude: (p, text, calls) => p.messages.push({ role: 'assistant', content: [{ type: 'thinking', thinking: 'thought', signature: 'sig' }, ...(text ? [{ type: 'text', text }] : []), ...calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input }))] }),
  bridge: (p, text, calls) => p.messages.push({ role: 'assistant', text, tool_calls: calls.map(c => ({ id: c.id, name: c.name, args: c.input, signature: 'sig' })) }),
  ollama: (p, text, calls) => p.messages.push({ role: 'assistant', content: text, tool_calls: calls.length ? calls.map(c => ({ id: c.id, function: { name: c.name, arguments: c.input } })) : undefined }),
};
const page = n => `Page ${n} says “hello, world”\nand more: ` + `word${n} `.repeat(700) + `end-${n}.`;
/** script(n, w) → { text, calls: [[name, input]] }; n counts the model calls. */
function world(script, { kind = 'bridge', ...deps } = {}) {
  const w = { sent: [], ran: [], disk: null, n: 0 };
  const store = { loadChat: async () => w.disk && structuredClone(w.disk), clearAll: async () => {}, saveChat: async c => { w.disk = structuredClone(c); }, putFile: async (b, name) => ({ key: name, name, type: 'text/plain', size: 9 }) };
  w.runner = new Runner({ store, version: '0', toolNames: [], emit() {}, autoApprove: async () => true, sleep: async () => {}, findTab: async t => t || { id: 1, url: 'http://a/', title: 'A' }, listFirst: true, ...deps,
    makeProvider: async saved => {
      const p = MAKE[kind](saved); p.window = async () => null; p.complete = async () => ({ text: 'SUMMARY' });
      p.step = async ({ onText }) => {
        w.sent.push(structuredClone(p.messages)); const r = script(w.n++, w); if (r.text) onText(r.text);
        const calls = (r.calls || []).map(([name, input = {}], i) => ({ id: `c${w.n}-${i}`, name, input })); ADD[kind](p, r.text || '', calls); return { stop: 'x', toolCalls: calls, usage: r.usage || null };
      }; return p;
    },
    executeTool: async (name, input, ctx) => { w.ctx = ctx; if (['update_tasks', 'read_earlier_result'].includes(name)) return executeTool(name, input, ctx); w.ran.push(name); if (name === 'ask') return await ctx.confirm('Really?') ? { text: 'yes' } : { text: 'The user declined.', isError: true }; return { text: name === 'read' ? page(input.n) : `${name} ok`, ...(name === 'part' ? { partial: 'links 1–150 of 312 shown' } : {}) }; } });
  return w;
}
const settled = async r => { for (let i = 0; i < 1500; i++) { if (!r.busy && !r.driving) return; await new Promise(ok => setTimeout(ok, 2)); } throw new Error('did not settle'); };
const send = async (w, text) => { await w.runner.send(text); await settled(w.runner); };
const tasks = (list, plan) => ['update_tasks', { ...(plan ? { plan } : {}), tasks: list.map(([text, status = 'todo', id, note]) => ({ text, status, ...(id ? { id } : {}), ...(note ? { note } : {}) })) }];
const lists = w => w.runner.chat.items.filter(i => i.type === 'tasks').map(i => i.tasks.map(t => `${t.id}:${t.text}:${t.status}`).join());
const last = m => { const x = m.at(-1); return x.text ?? JSON.stringify(x.results); };

// ---- Truncating long texts ----
for (const kind of Object.keys(MAKE)) test(`truncate ${kind}: results, inputs and replies, after 4 rounds, with an exact way back`, async () => {
  const long = 'My note: "quoted" and\nnewlines. ' + 'abc '.repeat(900), reply = 'I explain at length. ' + 'xyz '.repeat(900), first = 'Please keep this in mind. ' + 'rule '.repeat(800);
  const w = world(n => n === 0 ? { calls: [tasks([['A', 'doing']])] } : n === 1 ? { text: reply, calls: [['read', { n: 1 }]] } : n === 2 ? { calls: [['save_text_file', { filename: 'a.md', content: long }]] } : n < 12 ? { calls: [['read', { n }]] } : { text: n === 14 ? 'Second' : 'Answer' }, { kind });
  await send(w, first); const seen = w.sent.map(m => JSON.stringify(m)), gone = seen.findIndex((s, i) => i > 1 && !s.includes('end-1.'));
  assert.ok(gone >= 6 && gone <= 8, `gone at ${gone}`); // read in call 2 (index 1); index 2 to 5 are the next four rounds
  for (const s of seen.slice(2, 6)) assert.match(s, /end-1\./);
  const end = seen.at(-1); assert.match(end, /Page 1 says “hello, world” and more:[^]{0,160}…/); assert.match(end, /with step 2, part \\?\\?"result/); assert.match(end, /with step 3, part \\?\\?"input/); assert.ok(!end.includes(long.slice(0, 900))); assert.ok(!end.includes(reply.slice(0, 900)));
  assert.ok(end.includes('rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule rule')); // the current request stays whole
  assert.ok(end.includes('a.md') && /end-11\./.test(end)); if (kind !== 'ollama') assert.equal(end.match(/"sig"/g).length, w.sent.at(-1).filter(m => m.role === 'assistant' && (kind === 'claude' || m.tool_calls.length)).length); if (kind === 'claude') assert.match(end, /"thought"/);
  const text = async i => (await executeTool('read_earlier_result', { max_chars: 60000, ...i }, w.ctx)).text.split('data.\n\n').slice(1).join('data.\n\n');
  assert.equal(await text({ step: 2 }), page(1)); assert.equal(await text({ step: 3, part: 'input' }), `filename: a.md\ncontent: ${long}`);
  const id = +end.match(/with message (\d+)/)[1]; assert.equal(await text({ message: id }), reply);
  assert.equal(w.disk.items.find(i => i.name === 'save_text_file').input.content, long); assert.ok(w.runner.chat.runs[0].shortened.length >= 1);
  for (let i = 0; i < 1; i++) await send(w, 'Go on'); assert.match(JSON.stringify(w.sent.at(-1)), /Go on/);
});
test('truncate: an earlier long request is truncated later, and nothing below 2,000 characters is touched', async () => {
  const brief = 'Brief: ' + 'must '.repeat(2500), w = world((n, w) => n % 6 === 5 ? { text: 'ok' } : { calls: [...(n % 6 ? [] : [tasks([[`T${n}`, 'done']], 'new')]), ['small', { n }]] });
  await send(w, brief); assert.ok(JSON.stringify(w.sent[5]).includes(brief.trim())); await send(w, 'Next'); const m = w.sent.at(-1); assert.match(m[0].text, /^\[From the app[^\n]*\n\[Active tab[^]*"Brief: must[^]*truncated: 12,506 characters[^]*with message 1\./); assert.ok(m.filter(x => x.role === 'tool').every(x => x.results.every(r => !isPlaceholder(r.text))));
});
test('truncate: waits until enough can go at once, and never touches what cannot be read again', () => {
  const round = (id, t) => [{ role: 'assistant', text: '', tool_calls: [{ id, name: 'x', args: {} }] }, { role: 'tool', results: [{ id, text: t }] }], rounds = n => Array.from({ length: n }, (_, i) => round(`s${i}`, 'small')).flat();
  const look = { call: id => ({ step: 1, result: 'b'.repeat(3000) }), message: () => null }, m = n => [{ role: 'user', text: 'q' }, ...round('big', 'b'.repeat(3000)), ...rounds(n)];
  for (const n of [0, 4, 7]) { const x = m(n); assert.equal(fade('bridge', x, look).messages, x); } assert.equal(fade('bridge', m(8), look).count, 1);
  const x = m(9); assert.equal(fade('bridge', x, { call: () => null, message: () => null }).messages, x);
  assert.equal(firstWords('{"title":"T","text":"One two\\nthree \\"four\\" five six seven eight nine ten eleven twelve"}').slice(0, 24), 'One two three "four" fiv'); assert.ok(firstWords('x'.repeat(5000)).length <= 160);
});
test('truncate: a call that copies a truncated text is refused', async () => {
  const w = world(n => n === 0 ? { calls: [tasks([['Save']]), ['save_text_file', { filename: 'a.md', content: placeholder('z '.repeat(3000), 'step 1, part "result"') }]] } : { text: 'ok' }); await send(w, 'Save it');
  assert.deepEqual(w.ran, []); assert.match(w.runner.chat.items.find(i => i.name === 'save_text_file').result, /^Not run: the input contains a text that was truncated/);
});

// ---- The to-do list ----
test('list: tools wait for it, and it may come in the same reply', async () => {
  const w = world(n => [{ calls: [['read', { n: 1 }]] }, { calls: [tasks([['Read', 'doing']]), ['read', { n: 1 }]] }, { text: 'Done' }][n]); await send(w, 'Read');
  assert.deepEqual(w.ran, ['read']); const s = w.runner.chat.items.filter(i => i.name === 'read'); assert.deepEqual(s.map(i => i.state), ['waiting for list', 'done']); assert.equal(s[0].result, NO_LIST);
});
test('list: a model that never writes one gets one line from the app, ticked at the end', async () => {
  const w = world(n => n < 4 ? { calls: [['read', { n }]] } : { text: 'Done' }); await send(w, 'Read it'); assert.equal(w.ran.length, 2); assert.deepEqual(lists(w), ['1:Read it:done']);
});
test('list: none for thanks, and no extra model call', async () => {
  const w = world(n => n === 0 ? { calls: [tasks([['A', 'done'], ['B', 'skipped', '', 'no']]), ['x']] } : { text: ['', 'All done?', 'CHECKED', 'You are welcome'][n] }); await send(w, 'Do A'); const before = w.n; await send(w, 'Thanks a lot!');
  assert.equal(w.n, before + 1); assert.equal(lists(w).length, 1); assert.equal(w.runner.chat.prior.length, 2);
});
test('list: continue and extend keep what is done, reopen what was wrong, and lose nothing', () => {
  const base = mergeTasks([{ text: 'A', status: 'done' }, { text: 'B', status: 'done' }, { text: 'C', status: 'todo' }, { text: 'D', status: 'todo' }]).tasks;
  const { tasks: t, text } = mergeTasks([{ id: '2', text: 'B again', status: 'doing' }, { text: 'c', status: 'skipped', note: 'not wanted' }, { text: 'E', status: 'todo' }], base);
  assert.deepEqual(t.map(x => `${x.id}${x.status}`), ['1done', '2doing', '3skipped', '4todo', '5todo']); assert.match(text, /^Task list saved: 3 of 5 still open \(1 done, 1 skipped, 1 reopened, 1 added, 3 open\)/); assert.match(text, /You left out open tasks \(4\)/);
  assert.ok(goesOn([{ text: 'a' }], base) && goesOn([{ id: 3, text: 'x' }], base) && !goesOn([{ text: 'Other' }], base));
  assert.throws(() => mergeTasks(Array.from({ length: 41 }, (_, i) => ({ text: `${i}`, status: 'todo' }))), /at most 40/);
});
test('list: the next message comes with the true state, and each request shows its own list', async () => {
  const script = [{ calls: [tasks([['Get A', 'doing'], ['Get B'], ['Get C']]), ['part'], ['ask']] }, { calls: [tasks([['Get A', 'done'], ['Get B', 'skipped', '', 'declined'], ['Get C']])] }, { text: 'I have A. Which of C1 or C2 do you want?' }, { text: 'CHECKED' },
    { calls: [tasks([['Get C2', 'doing', '3'], ['Also D']], 'extend'), ['x']] }, { calls: [tasks([['Get C2', 'done', '3'], ['Also D', 'done']])] }, { text: 'Both' }, { text: 'CHECKED' }, { calls: [tasks([['Other', 'done']], 'new'), ['x']] }, { text: 'Other done' }, { text: 'CHECKED' }];
  const w = world(n => script[n], { autoApprove: async () => false }), r = w.runner; const p = r.send('Get A, B and C'); await p; for (let i = 0; i < 500 && r.chat.status !== 'waiting'; i++) await new Promise(ok => setTimeout(ok, 2)); await r.answer(r.chat.items.find(i => i.name === 'ask').id, false); await settled(r);
  await send(w, 'C2. And also D.'); const told = last(w.sent[4]);
  for (const part of [/^\[Where things stand/, /Which of C1 or C2 do you want\?/, /1\. \[done\] Get A\n2\. \[skipped\] Get B \(declined\)\n3\. \[to do\] Get C/, /ask, declined \(you asked: Really\?\)/, /part: links 1–150 of 312 shown/, /How the last request ended: Finished/, /C2\. And also D\.$/]) assert.match(told, part);
  assert.deepEqual(lists(w), ['1:Get A:done,2:Get B:skipped,3:Get C:todo', '1:Get A:done,2:Get B:skipped,3:Get C2:done,4:Also D:done']);
  const check = last(w.sent[7]); assert.match(check, /1\. Get A, B and C\n2\. C2\. And also D\./); assert.match(check, /may still exist:\n- step 2, part: links 1–150 of 312/);
  await send(w, 'Now something else'); assert.equal(lists(w)[2], '1:Other:done'); assert.equal(r.chat.workFrom, r.chat.items.findLast(i => i.type === 'user').id);
});
test('list: an answer that needs no tool still updates it', async () => {
  const script = [{ calls: [tasks([['A', 'done'], ['B']]), ['x']] }, { text: 'Shall I do B?' }, { text: 'CHECKED' }, { text: 'Fine, I leave it.' }, { calls: [tasks([['B', 'skipped', '2', 'not wanted']], 'continue')] }, { text: 'CHECKED' }, { text: 'Bye' }];
  const w = world(n => script[n]); await send(w, 'A and B'); await send(w, 'No, leave B out'); assert.equal(lists(w)[1], '1:A:done,2:B:skipped'); assert.equal(w.n, 6); assert.deepEqual(w.runner.chat.items.filter(i => i.type === 'text').map(i => i.text), ['Shall I do B?', 'Fine, I leave it.']);
  await send(w, 'What is the capital of France?'); assert.equal(w.n, 7); // nothing is open any more, so no reminder
});
test('budget: cached tokens count as a tenth', async () => {
  const w = world(n => n < 6 ? { calls: [...(n ? [] : [tasks([['A', 'doing']])]), ['x', { n }]], usage: { input: 1000, output: 10, cached: 900, thinking: 0 } } : { text: 'Done' }, { tokenBudget: async () => 1300 }); await send(w, 'go');
  assert.equal(w.runner.chat.status, 'idle'); assert.equal(w.n, 6 + 1 + 1); // 6 × (100 + 90 + 10) = 1,200 stays under it; all tokens together would be 6,060
});
