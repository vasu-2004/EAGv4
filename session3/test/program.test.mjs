// Finding repeated work, and running programs within what the user approved. The sandbox itself is tested in test/e2e.mjs. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSeries, describeSeries, repeatedWork } from '../src/agent/series.js';
import { runProgram, cleanSites, onSites } from '../src/agent/program.js';
import { nudges } from '../src/agent/progress.js';

const urls = (f, ...n) => n.map(f);
test('series: numbers, padded numbers and dates, with gaps and neighbours', () => {
  const s = findSeries([...urls(n => `https://b.org/book/ch${n}.html`, 1, 2, 3, 5), 'https://b.org/book/preface.html', 'https://b.org/about']);
  assert.equal(s.pattern, 'https://b.org/book/ch{n}.html'); assert.deepEqual([s.from, s.to, s.count, s.missing, s.near], ['1', '5', 4, ['4'], ['https://b.org/book/preface.html']]); assert.match(describeSeries(s), /from 1 to 5 \(4 found, not listed: 4\).*preface/);
  const p = findSeries(urls(n => `https://b.org/p-${n}`, '08', '09', '10', '12')); assert.deepEqual([p.from, p.to, p.missing], ['08', '12', ['11']]);
  const d = findSeries(urls(n => `https://b.org/n/2026-12-${n}?v=1`, '30', '31').concat('https://b.org/n/2027-01-01?v=1', 'https://b.org/n/2027-01-03?v=1')); assert.deepEqual([d.pattern, d.from, d.to, d.missing], ['https://b.org/n/{n}?v=1', '2026-12-30', '2027-01-03', ['2027-01-02']]);
  assert.equal(findSeries(urls(n => `https://b.org/?page=${n}`, 10, 20, 30)).step, 10);
});
test('series: nothing is reported when there is no clear pattern', () => {
  for (const list of [[], ['x'], urls(n => `https://b.org/item/${n}`, 48213, 917, 553201, 70013), ['https://a.org/1', 'https://b.org/2', 'https://c.org/3'], ['https://a.org/about', 'https://a.org/team', 'https://a.org/jobs'], urls(n => `https://b.org/ch${n}`, 1, 2)]) assert.equal(findSeries(list), null, list.join());
});
const step = (name, input = {}, state = 'done') => ({ name, input, state, result: 'r' + JSON.stringify(input) });
test('repeated work: seen after two rounds, and told once', () => {
  const round = n => [step('open_tab', { url: `https://b.org/${n}` }), step('save_page_as_markdown', { n })];
  assert.deepEqual(repeatedWork([step('list_tabs'), ...round(1), step('update_tasks'), ...round(2)]), ['open_tab', 'save_page_as_markdown']); assert.equal(repeatedWork(round(1)), null);
  assert.equal(repeatedWork([...round(1), ...round(1)]), null); assert.equal(repeatedWork([step('page_action', { a: 1 }), step('read_page'), step('page_action', { a: 2 }), step('read_page')]), null); // clicking around is not a job for a program
  assert.equal(repeatedWork([...round(1), step('open_tab', { url: 'https://b.org/2' }, 'failed'), step('save_page_as_markdown', { n: 2 })]), null);
  const chat = { items: [{ type: 'user' }, ...[...round(1), ...round(2)].map((s, id) => ({ ...s, id, type: 'step' }))], tasks: null, loopFrom: 0 }; assert.match(nudges(chat), /same steps for two items[^]*b\.org\/\{n\} with[^]*run_program/); assert.equal(nudges(chat), '');
});

/** A stand-in for the sandbox: runs the code here, with the same messages. */
const sandbox = log => async () => {
  let on, seq = 0, open = true; const wait = new Map(), Fn = (async () => {}).constructor, say = m => setTimeout(() => open && on(m));
  const tools = new Proxy({}, { get: (_, name) => input => new Promise((ok, no) => { const id = ++seq; wait.set(id, { ok, no }); say({ type: 'call', id, name, input }); }) });
  return { onMessage: f => { on = f; }, close: () => { open = false; log?.push('closed'); }, send: m => {
    if (m.type === 'result') { const w = wait.get(m.id); return m.error == null ? w.ok(m.value) : w.no(new Error(m.error)); }
    new Fn('tools', 'log', m.code)(tools, text => say({ type: 'log', text })).then(value => say({ type: 'end', value }), e => say({ type: 'end', error: e.message }));
  } };
};
const BASE = { purpose: 'Test', sites: ['b.org'], max_pages: 3, max_downloads: 2 };
async function go(code, { ctx = {}, input = {}, run, minutes } = {}) {
  const w = { ran: [], asked: [], again: [], saved: [], box: [], ends: new AbortController() };
  const c = { step: 7, signal: w.ends.signal, autoApprove: false, confirm: async (t, more) => { w.asked.push({ t, more }); return true; }, askAgain: async t => { w.again.push(t); return true; }, begin: async () => { w.begun = true; }, record: async l => { if (l) w.saved.push(l); }, setTab() {}, ...ctx };
  const tool = run || (async (name, a, inner) => { w.ran.push(name); if (name === 'page_action' && !inner.autoApprove && !await inner.confirm(`Click ${a.element_id}?`)) return { text: 'declined', isError: true }; if (a.url?.endsWith('404')) return { text: 'This page does not exist', isError: true }; return { text: 'ok', data: { ok: a.url || true } }; });
  w.out = await runProgram({ ...BASE, code, ...input }, c, { start: sandbox(w.box), run: (n, a, inner) => tool(n, a, inner, w), check: (n, a) => n === 'bad' ? 'Unknown tool "bad".' : null, minutes }); return w;
}
test('program: one approval shows everything, results are values, and one failure does not end it', async () => {
  const w = await go('const r = []; for (const n of [1, 404, 2]) try { r.push((await tools.open_tab({ url: "https://www.b.org/" + n })).ok); } catch (e) { r.push(e.message); } log("hi"); return r;');
  assert.equal(w.asked.length, 1); assert.match(w.asked[0].t, /Run this program\? Test/); assert.match(w.asked[0].more.code, /for \(const n/); assert.deepEqual(w.asked[0].more.limits, ['Websites: b.org', 'Opens at most 3 pages', 'Downloads or saves at most 2 files']);
  assert.ok(!w.out.isError && w.begun); assert.match(w.out.text, /^The program finished\. 3 tool calls, 3 pages opened/); assert.match(w.out.text, /b\.org\/1[^]*does not exist[^]*b\.org\/2[^]*Log:\nhi/); assert.equal(w.saved.length, 3); assert.deepEqual(w.box, ['closed']);
});
test('program: limits and websites are enforced by code', async () => {
  const tryAll = c => `const r = []; for (const [n, a] of ${JSON.stringify(c)}) try { await tools[n](a); r.push("ran"); } catch (e) { r.push(e.message); } return r;`, open = u => ['open_tab', { url: u }];
  const w = await go(tryAll([open('https://b.org/1'), open('https://evilb.org/'), open('https://b.org.evil.com/'), open('javascript:1'), open('https://x.b.org/2'), open('https://b.org/3'), open('https://b.org/4'), ['download_files', { urls: ['https://b.org/a', 'https://c.org/b'] }], ['download_files', { urls: ['https://b.org/a', 'https://b.org/b'] }], ['save_to_downloads', { file_id: 'f1' }], ['run_program', {}], ['update_tasks', {}], ['bad', {}]]));
  const r = JSON.parse(w.out.text.match(/Returned[^\n]*\n(\[[^]*?\n\])/)[1]); assert.deepEqual(r.map(x => x === 'ran'), [true, false, false, false, true, true, false, false, true, false, false, false, false]); assert.match(r[1], /evilb\.org is not one of the approved/); assert.match(r[6], /limit of 3 pages/); assert.match(r[9], /limit of 2/);
  assert.ok(onSites('http://localhost:80/x', ['localhost']) && !onSites('file:///x', ['b.org'])); assert.deepEqual(cleanSites(['https://www.B.org/x', 'b.org', 'localhost:8080']), ['b.org', 'localhost']); for (const bad of ['com', '*.com', '*', '']) assert.throws(() => cleanSites([bad]), /website name/);
});
test('program: clicking still asks each time, and declining the program runs nothing', async () => {
  const w = await go('await tools.page_action({ element_id: 1 }); await tools.page_action({ element_id: 2 }); return "x"'); assert.deepEqual(w.again, ['Click 1?', 'Click 2?']);
  const no = await go('await tools.x()', { ctx: { confirm: async () => false } }); assert.ok(no.out.isError && !no.begun); assert.deepEqual(no.ran, []);
  const auto = await go('await tools.page_action({ element_id: 1 })', { ctx: { autoApprove: true } }); assert.deepEqual([auto.asked, auto.again], [[], []]);
});
test('program: calls started together run one by one', async () => {
  let at = 0, most = 0; await go('await Promise.all([1, 2, 3].map(() => tools.list_tabs()))', { run: async () => { most = Math.max(most, ++at); await new Promise(r => setTimeout(r, 5)); at--; return { text: '1' }; } }); assert.equal(most, 1);
});
test('program: errors, the time limit and Stop report what was already done', async () => {
  const w = await go('await tools.open_tab({ url: "https://b.org/1" }); throw new Error("oops")'); assert.ok(w.out.isError); assert.match(w.out.text, /did not finish: oops[^]*Do not do these again[^]*open_tab .*b\.org\/1/);
  const slow = await go('await tools.open_tab({ url: "https://b.org/1" }); await new Promise(() => {})', { minutes: 0.001 }); assert.match(slow.out.text, /stopped after 0\.001 minutes[^]*open_tab/);
  const s = await go('await tools.open_tab({ url: "https://b.org/1" }); await tools.open_tab({ url: "https://b.org/2" })', { run: async (n, a, i, w) => { w.ran.push(a.url); w.ends.abort(); await new Promise(r => setTimeout(r, 20)); return { text: 'opened' }; } });
  assert.ok(s.out.stopped && s.ran.length === 1); assert.match(s.out.text, /Stopped by the user[^]*b\.org\/1/);
});
test('program: a long report is cut for the model and whole on disk', async () => {
  const w = await go('return "x".repeat(9000)'); assert.ok(w.out.text.length < 4300 && w.out.full.length > 9000); assert.match(w.out.text, /step 7 and offset 4000/); assert.ok(w.out.partial);
  await assert.rejects(go('return 1', { input: { max_pages: 999 } }), /at most 200/); await assert.rejects(go('  '), /empty/);
});
