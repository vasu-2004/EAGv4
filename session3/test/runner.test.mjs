// The durable agent loop with a fake model, fake tools and a store that can be "crashed" at any save. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner, retryDelay, transcript, MAX_RETRIES } from '../src/agent/runner.js';
import { RunLog } from '../src/agent/log.js';

/** What survives a crash: the last saved chat, the model script position and the outside world. */
function world(script, extra = {}) {
  const w = { disk: null, saves: 0, dieAt: 0, asked: [], clicks: 0, reads: 0, slept: [], auto: true, begunHook: null, ...extra };
  w.store = {
    loadChat: async () => w.disk && structuredClone(w.disk),
    saveChat: async c => { if (w.dead) return new Promise(() => {}); w.disk = structuredClone(c); if (++w.saves === w.dieAt) { w.dead = true; w.crashed?.(); return new Promise(() => {}); } }, // the process is gone after this save
    clearAll: async () => { w.disk = null; }, putFile: async (b, name) => ({ key: 'k' + name, name, type: 'text/plain', size: 3 }),
  };
  w.provider = saved => {
    const p = { kind: 'fake', label: 'Fake', system: 's', messages: saved?.messages || [], continued: !!saved, save: () => ({ kind: 'fake', messages: p.messages }), canSeeImages: async () => true,
      addUser: t => p.messages.push({ user: t }), addToolResults: r => p.messages.push({ results: r.map(x => ({ id: x.id, text: x.text, isError: x.isError })) }),
      step: async ({ onText, signal }) => {
        const n = p.messages.filter(m => 'reply' in m).length, s = script[n]; w.asked.push(n);
        const r = typeof s === 'function' ? await s({ onText, signal, w, p }) : s;
        if (r.text) onText(r.text);
        p.messages.push({ reply: n }); return { stop: r.stop, toolCalls: r.calls || [], usage: { input: 1, output: 1, cached: 0, thinking: 0 } };
      } };
    return p;
  };
  w.runner = more => {
    w.dead = false; w.events = [];
    return new Runner({ store: w.store, makeProvider: async s => w.provider(s), autoApprove: async () => w.auto, modelImage: async () => ({}), findTab: async t => t || { id: 1, url: 'http://a/', title: 'A' },
      emit: e => { if (!w.dead) w.events.push(e); }, version: '0', toolNames: [], sleep: async ms => { w.slept.push(ms); }, executeTool: async (name, input, ctx) => {
        const alive = () => w.dead ? new Promise(() => {}) : null; await alive();
        if (name === 'read') { w.reads++; return { text: 'page text' }; }
        if (name === 'file') { const f = await ctx.addFile({}, 'a.txt'); return { text: f.id, files: [f] }; }
        if (name === 'hang') return new Promise(() => {});
        if (name === 'click') { if (!ctx.autoApprove && !await ctx.confirm('Click?')) return { text: 'The user declined', isError: true }; await ctx.begin(); await alive(); w.clicks++; await w.begunHook?.(); return { text: 'clicked' }; }
      }, ...more });
  };
  return w;
}
const call = (name, n = 1) => ({ id: name + n, name, input: {} });
const until = async (f, what = '') => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise(r => setTimeout(r, 2)); } throw new Error('timed out ' + what); };
const settled = r => until(() => !r.busy && !r.driving, 'to settle');
const steps = r => r.chat.items.filter(i => i.type === 'step').map(i => `${i.name}:${i.state}`).join();
const TASK = [{ text: 'Looking', calls: [call('read'), call('click')] }, { calls: [call('file')] }, { text: 'Done' }];

test('runner: a whole task, files, and the log round trip', async () => {
  const w = world(TASK), r = w.runner(); await r.boot(true); await r.send('go'); await settled(r);
  assert.equal(steps(r), 'read:done,click:done,file:done'); assert.equal(w.clicks, 1);
  assert.deepEqual(r.chat.files.map(f => f.id), ['f1']); assert.equal(r.chat.items.at(-1).type, 'foot');
  const log = RunLog.from(structuredClone(r.log(r.chat.items.at(-1).run)));
  assert.match(log.toMarkdown(k => 'T-' + k.name), /T-click/); assert.equal(log.summary, r.chat.items.at(-1).text);
});

for (const same of [true, false]) test(`runner: dies after any save, then ${same ? 'carries on' : 'asks and resumes'}; an action never happens twice`, async () => {
  const total = await (async () => { const w = world(TASK), r = w.runner(); await r.send('go'); await settled(r); return w.saves; })();
  assert.ok(total > 8);
  let unclear = 0;
  for (let at = 1; at <= total; at++) {
    const w = world(TASK, { dieAt: at }), crash = new Promise(ok => { w.crashed = ok; });
    w.runner().send('go'); await crash;
    const over = w.disk.status === 'idle'; w.dieAt = 0;
    const r = w.runner(); await r.boot(same);
    if (!same && !over) {
      assert.equal(r.chat.status, 'interrupted', `save ${at}`); const asked = w.asked.length; await new Promise(ok => setTimeout(ok, 5));
      assert.equal(w.asked.length, asked, 'no model call before Resume'); await r.resume();
    }
    await settled(r);
    assert.equal(r.chat.status, 'idle', `save ${at}`); assert.match(steps(r), /^read:done,click:(done|unknown),file:done$/, `save ${at}`);
    if (/unknown/.test(steps(r))) { unclear++; assert.equal(w.clicks, 0); assert.ok(r.chat.cautious); assert.ok(r.chat.provider.messages.some(m => m.results?.some(x => /Outcome unknown/.test(x.text)))); }
    else assert.equal(w.clicks, 1, `save ${at}`);
    const ids = r.chat.provider.messages.flatMap(m => m.results || []).map(x => x.id); assert.equal(ids.join(), 'read1,click1,file1', `one result per call, save ${at}`);
    assert.equal(r.chat.items.filter(i => i.type === 'text' && i.text === 'Done').length, 1); assert.equal(new Set(r.chat.items.map(i => i.id)).size, r.chat.items.length);
  }
  assert.equal(unclear, 1); // only the save made just before the click
});

test('runner: dies after the click happened but before that was saved', async () => {
  const w = world(TASK), hit = new Promise(ok => { w.begunHook = () => { ok(); w.dead = true; return new Promise(() => {}); }; });
  w.runner().send('go'); await hit; w.begunHook = null;
  const r = w.runner(); await r.boot(false); await r.resume(); await settled(r);
  assert.equal(w.clicks, 1); assert.match(steps(r), /click:unknown/);
});

test('runner: after an unclear action, the next one needs approval even with auto-approve', async () => {
  const w = world([{ calls: [call('click')] }, { calls: [call('click', 2)] }, { text: 'ok' }]);
  const hit = new Promise(ok => { w.begunHook = () => { ok(); w.dead = true; return new Promise(() => {}); }; }); w.runner().send('go'); await hit; w.begunHook = null;
  const r = w.runner(); await r.boot(true); await until(() => r.chat.status === 'waiting');
  await r.answer(r.chat.items.find(i => i.state === 'waiting').id, false); await settled(r); assert.equal(w.clicks, 1); assert.match(steps(r), /click:declined/);
});

for (const ok of [true, false]) test(`runner: a question outlives the worker, answer ${ok}`, async () => {
  const w = world([{ calls: [call('click')] }, { text: 'end' }], { auto: false }), old = w.runner(); old.send('go'); await until(() => old.chat.status === 'waiting'); await until(() => w.disk.status === 'waiting'); w.dead = true;
  const r = w.runner(); await r.boot(true); assert.equal(r.chat.status, 'waiting'); assert.equal(w.clicks, 0);
  const item = r.chat.items.find(i => i.state === 'waiting'); await r.answer(item.id, ok); await r.answer(item.id, true); await settled(r);
  assert.equal(w.clicks, ok ? 1 : 0); assert.equal(steps(r), ok ? 'click:done' : 'click:declined');
});

test('runner: an old question is asked again after Chrome restarts', async () => {
  const w = world([{ calls: [call('click')] }, { text: 'end' }], { auto: false }), old = w.runner(); old.send('go'); await until(() => w.disk?.status === 'waiting'); w.dead = true;
  const r = w.runner(); await r.boot(false); assert.equal(r.chat.status, 'interrupted'); await r.resume(); await until(() => r.chat.status === 'waiting');
  await r.answer(r.chat.items.find(i => i.state === 'waiting').id, true); await settled(r); assert.equal(w.clicks, 1);
});

test('runner: temporary errors are retried, a cut-off reply is dropped, then it pauses and resumes', async () => {
  const flaky = Object.assign(new Error('Rate limited.'), { retryable: true, retryAfter: 7 });
  let n = 0; const w = world([({ onText }) => { if (n++ < 2) { onText('half'); throw flaky; } return { text: 'fine' }; }]), r = w.runner(); await r.send('go'); await settled(r);
  assert.deepEqual(w.slept, [7000, 7000]); assert.equal(r.chat.items.filter(i => i.type === 'text').map(i => i.text).join(), 'fine'); assert.ok(!r.chat.items.some(i => i.type === 'retry'));

  let up = false; const w2 = world([() => { if (!up) throw flaky; return { text: 'back' }; }]), r2 = w2.runner(); await r2.send('go'); await settled(r2);
  assert.equal(w2.slept.length, MAX_RETRIES); assert.equal(r2.chat.status, 'paused'); up = true; await r2.resume(); await settled(r2);
  assert.equal(r2.chat.status, 'idle'); assert.equal(r2.chat.items.filter(i => i.type === 'foot').length, 1); assert.equal(r2.chat.provider.messages.filter(m => m.user).length, 1);
});

test('runner: other errors pause at once, and Discard lets the chat go on', async () => {
  let bad = true; const w = world([() => { if (bad) throw new Error('Signed out'); return { text: 'hello' }; }]), r = w.runner(); await r.send('one'); await settled(r);
  assert.equal(w.slept.length, 0); assert.equal(r.chat.status, 'paused'); await r.discard(); assert.equal(r.chat.status, 'idle'); bad = false;
  await r.send('two'); await settled(r); assert.equal(r.chat.items.findLast(i => i.type === 'text').text, 'hello');
});

test('runner: waits grow, stay under a minute, and follow retry-after', () => {
  const d = [0, 1, 2, 3, 4].map(n => retryDelay(n)); assert.ok(d.every((x, i) => i === 0 || x > d[i - 1])); assert.ok(d[4] <= 34500);
  assert.equal(retryDelay(0, { retryAfter: 600 }), 60000);
});

test('runner: a frozen tool is given up, and Stop answers every open call', async () => {
  const w = world([{ calls: [call('hang')] }, { text: 'moved on' }]), r = w.runner({ limits: { hang: 20 } }); await r.send('go'); await settled(r);
  assert.equal(steps(r), 'hang:failed'); assert.match(r.chat.items.find(i => i.type === 'step').result, /longer than/);
  const w2 = world([{ calls: [call('click'), call('read')] }, { text: 'x' }], { auto: false }), r2 = w2.runner(); await r2.send('go'); await until(() => r2.chat.status === 'waiting'); r2.stop(); await settled(r2);
  assert.equal(steps(r2), 'click:stopped,read:stopped'); assert.equal(w2.clicks, 0); assert.equal(r2.chat.status, 'idle'); assert.equal(r2.chat.provider.messages.at(-1).results.length, 2);
});

test('runner: stops looping when a step keeps killing the worker', async () => {
  const w = world([() => new Promise(() => {})]); w.runner().send('go'); await until(() => w.disk);
  let r; for (let i = 0; i < 4; i++) { r = w.runner(); await r.boot(true); if (r.chat.status === 'running') await r.save(); }
  assert.equal(r.chat.status, 'interrupted');
});

test('runner: New chat while a tool runs leaves nothing behind', async () => {
  const w = world([{ calls: [call('hang')] }]), r = w.runner(); await r.send('go'); await until(() => steps(r) === 'hang:running'); await r.clear();
  await new Promise(ok => setTimeout(ok, 10)); assert.equal(w.disk, null); assert.equal(r.chat.items.length, 0); assert.equal(r.busy, false);
});

test('transcript keeps the newest part', () => { assert.match(transcript([{ type: 'user', text: 'a'.repeat(100) }, { type: 'text', text: 'end' }], 20), /^\[Earlier part left out\][\s\S]*end$/); });

test('runner: no step limit, and a cut-off reply carries on by itself', async () => {
  const w = world([...Array.from({ length: 60 }, (_, n) => ({ calls: [{ ...call('read', n), input: { n } }] })), { text: 'Part 1', stop: 'length' }, { text: 'Part 2' }]), r = w.runner();
  await r.send('go'); await settled(r);
  assert.equal(w.reads, 60); assert.equal(w.asked.length, 62); assert.equal(r.chat.status, 'idle');
  assert.deepEqual(r.chat.items.filter(i => i.type === 'text').map(i => i.text), ['Part 1', 'Part 2']); assert.ok(!r.chat.items.some(i => i.type === 'note'));
  const loop = world(Array.from({ length: 50 }, () => ({ text: 'again', stop: 'length' }))), r2 = loop.runner();
  await r2.send('go'); await settled(r2); assert.equal(loop.asked.length, 10); // a model that never ends its reply is stopped
});
