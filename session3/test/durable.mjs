// Durability in a real Chromium: closed panels, stopped workers, reloads and crashes. The model is a scripted server that
// speaks Ollama's protocol, so nothing inside the extension is faked. Run: npm run build && node test/durable.mjs [name filter]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const TMP = await mkdtemp(path.join(os.tmpdir(), 'toolnest-d-')), DIST = path.join(TMP, 'ext'), only = process.argv[2] && new RegExp(process.argv[2]);
await cp('dist', DIST, { recursive: true });
{ const f = path.join(DIST, 'manifest.json'), m = JSON.parse(await readFile(f, 'utf8')); m.host_permissions.push('<all_urls>'); await writeFile(f, JSON.stringify(m)); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v; } catch { /* the worker or page may be gone for a moment */ } if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(100); } };
const ok = (v, what) => { if (!v) throw new Error(what); };
const tool = (name, args = {}) => ({ name, args }), say = text => ({ text });

/** One browser profile with its own web site and model server. */
async function lab(script) {
  const t = { script, requests: [], clicks: 0, onClick: null, unblock: null };
  t.server = http.createServer(async (q, r) => {
    let body = ''; for await (const c of q) body += c;
    r.setHeader('access-control-allow-origin', '*');
    if (q.url === '/api/ps') return r.end(JSON.stringify({ models: t.window ? [{ name: 'fake', context_length: t.window }] : [] }));
    if (q.url === '/click') { t.clicks++; r.end('ok'); t.onClick?.(); return; }
    if (q.url !== '/api/chat') { r.setHeader('content-type', 'text/html'); return r.end(`<!doctype html><title>Page ${q.url}</title><h1>This is ${q.url}</h1>${t.long ? `<p>${'Long page text. '.repeat(1100)}</p>` : ''}<button onclick="fetch('/click', {method:'POST', keepalive:true})">Buy</button>`); }
    const m = JSON.parse(body).messages; t.requests.push(m);
    let s = t.script.shift(); if (typeof s === 'function') s = await s(m);
    if (!s) { r.statusCode = 500; return r.end('script ran out'); }
    if (s.status) { r.statusCode = s.status; return r.end('fake error'); }
    if (s.cut) { r.write(JSON.stringify({ message: { content: s.cut } }) + '\n'); return setTimeout(() => r.destroy(), 300); }
    const calls = s.name ? [{ function: { name: s.name, arguments: s.args } }] : undefined; // the first tool call of a request comes with a task list, as the agent demands
    if (calls && s.name !== 'update_tasks' && !m.slice(m.findLastIndex(x => x.role === 'user') + 1).some(x => x.tool_calls?.some(c => c.function.name === 'update_tasks'))) calls.push({ function: { name: 'update_tasks', arguments: { tasks: [{ text: 'Do it', status: 'done' }] } } });
    r.end(JSON.stringify({ message: { role: 'assistant', content: s.text || '', tool_calls: calls }, done: true, eval_count: 1, prompt_eval_count: s.tokens || 1 }) + '\n');
  });
  await new Promise(r => t.server.listen(0, '127.0.0.1', r)); t.site = `http://127.0.0.1:${t.server.address().port}`;
  const dir = await mkdtemp(path.join(TMP, 'p-'));
  t.launch = async () => {
    t.ctx = await chromium.launchPersistentContext(dir, { headless: true, channel: 'chromium', args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`] });
    const w = t.ctx.serviceWorkers()[0] || await t.ctx.waitForEvent('serviceworker'); t.id = w.url().split('/')[2];
  };
  t.sw = f => until(() => t.ctx.serviceWorkers().at(-1), 'worker').then(w => w.evaluate(f));
  t.open = async () => { t.panel = await t.ctx.newPage(); await t.panel.goto(`chrome-extension://${t.id}/sidepanel/panel.html`); return t.panel; };
  t.ask = async text => { await t.web.bringToFront(); await t.panel.fill('#input', text); await t.panel.press('#input', 'Enter'); };
  t.said = text => t.panel.waitForSelector(`.msg.assistant:has-text("${text}")`, { timeout: 20000 });
  t.badge = () => t.sw(() => chrome.action.getBadgeText({}));
  t.notes = () => t.sw(async () => Object.keys(await chrome.notifications.getAll()));
  /** What Chrome does to an idle worker. */
  t.kill = async () => { const p = await t.ctx.newPage(); await p.goto(`chrome-extension://${t.id}/popup/popup.html`); const c = await t.ctx.newCDPSession(p); await c.send('ServiceWorker.enable'); await c.send('ServiceWorker.stopAllWorkers'); await sleep(200); await p.close(); };
  t.crash = async () => { const gone = new Promise(r => t.ctx.once('close', r)); const c = await t.ctx.browser().newBrowserCDPSession(); c.send('Browser.crash').catch(() => {}); await gone; };
  t.steps = () => t.panel.locator('.step.tool').evaluateAll(e => e.map(x => `${x.querySelector('.fn').textContent}:${x.dataset.state}`).join());
  await t.launch();
  await t.sw(`chrome.storage.local.set({ ai: { provider: 'ollama', ollamaUrl: '${t.site}', ollamaModel: 'fake', autoApproveActions: false } })`);
  t.web = await t.ctx.newPage(); await t.web.goto(t.site + '/shop'); await t.open();
  t.end = async () => { await t.ctx.close().catch(() => {}); t.server.closeAllConnections(); t.server.close(); };
  return t;
}
const gate = () => { let open; const g = new Promise(r => { open = r; }); return { open, then: s => async () => { await g; return s; } }; };
const click = [tool('list_page_elements'), tool('page_action', { action: 'click', element_id: 1 })];

const CHECKS = {
  async 'panel closed: the task goes on, and reopening shows everything'() {
    const g = gate(), t = await lab([tool('read_page'), g.then(tool('make_qr_code', { text: 'x' })), say('All **done**')]);
    try {
      await t.ask('Work'); await until(() => t.requests.length === 2, 'second call'); await t.panel.close();
      ok(await until(async () => await t.badge() === '…', 'badge')); g.open();
      await until(() => t.requests.length === 3, 'task went on'); await until(async () => (await t.notes()).includes('done'), 'finished notification');
      await t.open(); await t.said('All done'); ok(await t.steps() === 'read_page:done,make_qr_code:done', await t.steps());
      ok(await t.panel.locator('.msg.user').count() === 1 && await t.panel.locator('.run-foot').count() === 1 && await t.badge() === '', 'chat not whole');
      const [d] = await Promise.all([t.panel.waitForEvent('download'), t.panel.click('.file-chip')]); ok(d.suggestedFilename() === 'qr-code.png', 'file');
      await t.panel.click('#new'); await t.panel.waitForSelector('#empty');
      const left = await until(() => t.panel.evaluate(() => new Promise(r => { const q = indexedDB.open('toolnest-agent'); q.onsuccess = () => { const tx = q.result.transaction(['chat', 'files']), a = tx.objectStore('chat').count(), b = tx.objectStore('files').count(); tx.oncomplete = () => { q.result.close(); r(`${a.result},${b.result}`); }; }; })), 'count');
      ok(left === '0,0', 'left on disk: ' + left);
    } finally { await t.end(); }
  },
  async 'panel closed: approval by notification'() {
    const t = await lab([...click, say('Bought')]);
    try {
      await t.ask('Buy'); await t.panel.waitForSelector('.confirm:not(.settled)'); await t.panel.close();
      const id = await until(async () => (await t.notes()).find(n => n.startsWith('ask:')), 'question'); ok(await t.badge() === '!', 'badge');
      await t.kill(); ok(t.clicks === 0, 'clicked early'); // the worker sleeps, the question stays
      await t.open(); await t.panel.waitForSelector('.confirm:not(.settled)'); await until(async () => !(await t.notes()).includes(id), 'the panel takes over the question');
      await t.panel.close(); await until(async () => (await t.notes()).includes(id), 'question shown again');
      const how = await t.sw(`(chrome.notifications.onButtonClicked.dispatch ? (chrome.notifications.onButtonClicked.dispatch('${id}', 0), 'button') : '')`);
      await t.open(); if (!how) { console.log('  (notification button not simulated: approved in the panel)'); await t.panel.click('.confirm:not(.settled) button:has-text("Approve")'); }
      await t.said('Bought'); ok(t.clicks === 1, `clicks ${t.clicks}`); ok(!(await t.notes()).includes(id), 'old question still showing');
    } finally { await t.end(); }
  },
  async 'worker stopped mid-task: it carries on by itself'() {
    const g = gate(), t = await lab([tool('read_page'), g.then(say('lost')), say('Recovered')]);
    try {
      await t.ask('Work'); await until(() => t.requests.length === 2, 'second call'); await t.kill();
      await t.said('Recovered'); g.open(); ok(await t.steps() === 'read_page:done', await t.steps()); ok(!await t.panel.locator('.resume-card').count(), 'asked for no reason');
    } finally { await t.end(); }
  },
  async 'worker stopped with the panel closed: the alarm restarts it'() {
    const g = gate(), t = await lab([tool('read_page'), g.then(say('lost')), say('Woken')]);
    try {
      await t.ask('Work'); await until(() => t.requests.length === 2, 'second call'); await t.panel.close(); await t.kill();
      await until(() => t.requests.length === 3, 'alarm', 45000); g.open(); await t.open(); await t.said('Woken');
    } finally { await t.end(); }
  },
  async 'Chrome crashes during a click: asks first, never clicks twice'() {
    const t = await lab([...click, tool('page_action', { action: 'click', element_id: 1 }), say('Checked instead')]);
    try {
      const crashed = new Promise((yes, no) => { t.onClick = () => t.crash().then(yes, no); });
      await t.ask('Buy'); await t.panel.click('.confirm button:has-text("Approve")'); await crashed; t.onClick = null;
      const before = t.requests.length; await t.launch(); t.web = await t.ctx.newPage(); await t.web.goto(t.site + '/shop'); await t.open(); await t.panel.setViewportSize({ width: 420, height: 560 });
      await t.panel.waitForSelector('.resume-card:has-text("interrupted at step 2")'); await sleep(500); ok(t.requests.length === before, 'used the model before Resume');
      await t.panel.screenshot({ path: 'artifacts/screenshots/15-agent-interrupted.png' });
      await t.sw(async () => { const { ai } = await chrome.storage.local.get('ai'); await chrome.storage.local.set({ ai: { ...ai, autoApproveActions: true } }); });
      await t.panel.click('.resume-card button:has-text("Resume")');
      await t.panel.waitForSelector('.step[data-state=unknown] .badge:has-text("Unclear")');
      await t.panel.waitForSelector('.confirm:not(.settled)'); ok(t.clicks === 1, `clicks ${t.clicks}`); // auto-approve is on, and it still asks
      await t.panel.click('.confirm:not(.settled) button:has-text("Decline")'); await t.said('Checked instead'); ok(t.clicks === 1, `clicks ${t.clicks}`);
      ok(/Outcome unknown/.test(JSON.stringify(t.requests.at(-1))) && /interrupted and has now resumed/.test(JSON.stringify(t.requests.at(-1))), 'model not told');
    } finally { await t.end(); }
  },
  async 'extension reloaded: Discard, then the chat still works'() {
    const g = gate(), t = await lab([tool('read_page'), g.then(say('lost')), say('Fresh')]);
    try {
      await t.ask('Work'); await until(() => t.requests.length === 2, 'second call');
      const x = await t.ctx.newPage(); await x.goto('chrome://extensions'); // an unpacked extension only comes back with developer mode on
      await x.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })); await x.close();
      await t.sw(() => { setTimeout(() => chrome.runtime.reload(), 50); }); await sleep(1500);
      await until(() => t.open().then(() => true), 'panel after reload'); await t.panel.waitForSelector('.resume-card'); g.open();
      await t.panel.click('.resume-card button:has-text("Discard")'); await t.panel.waitForSelector('.resume-card', { state: 'detached' }); ok(t.requests.length === 2, 'used the model');
      await t.ask('Again'); await t.said('Fresh'); ok(/Work/.test(JSON.stringify(t.requests.at(-1))), 'earlier chat forgotten');
    } finally { await t.end(); }
  },
  async 'server errors: retried in view, then paused, then resumed'() {
    const t = await lab([{ status: 503 }, { cut: 'Half a rep' }, say('Third time'), { status: 403 }, say('Signed in')]);
    try {
      await t.ask('One'); await t.panel.waitForSelector('.retry:has-text("Trying again")'); await t.said('Third time'); ok(!await t.panel.locator('.retry, .msg:has-text("Half a rep")').count(), 'leftovers');
      await t.ask('Two'); await t.panel.waitForSelector('.msg.error'); await t.panel.waitForSelector('.resume-card:has-text("Nothing is lost")'); ok(t.requests.length === 4, 'should not retry');
      await t.panel.click('.resume-card button:has-text("Resume")'); await t.said('Signed in'); ok(t.requests.at(-1).filter(m => m.role === 'user').length === 2, 'history');
    } finally { await t.end(); }
  },
  async 'a long chat is compressed, survives a stopped worker, and stays whole on disk'() {
    const g = gate(), size = m => JSON.stringify(m).length, isSummary = m => /will be replaced by your summary/.test(m.at(-1).content);
    // Answers by what it is asked, because the number of summaries is up to the agent.
    let reads = 0; const next = async m => { if (/^\[Check before finishing/.test(m.at(-1).content)) return say('CHECKED'); if (isSummary(m)) return say('Goal: read. Facts: /shop is long.'); if (reads === 6 && !g.used) { g.used = true; await g.then('x')(); return say('lost'); } return ++reads <= 8 ? tool('read_page') : reads === 9 ? tool('read_earlier_result', { step: 1 }) : say('All read'); };
    const t = await lab([]); t.script = { shift: () => next }; t.window = 24000; t.long = true;
    try {
      await t.web.reload(); await t.ask('Read it eight times'); await until(() => g.used, 'seventh call'); await t.kill(); g.open(); await t.said('All read');
      const chats = t.requests.filter(m => !isSummary(m) && !/^\[Check before/.test(m.at(-1).content)), all = 8 * 17000;
      ok(t.requests.some(isSummary), 'no summary'); ok(Math.max(...chats.map(size)) < all * 0.7, 'requests kept growing'); ok(!await t.panel.locator('.msg:has-text("CHECKED")').count(), 'the check is visible'); ok(chats.some(m => /Context compressed/.test(m.at(-1).content)), 'agent not told');
      ok(/characters 0–17\d\d\d of 17\d\d\d/.test(chats.at(-1).at(-1).content), 'full result not returned: ' + chats.at(-1).at(-1).content.slice(0, 200));
      ok(await t.panel.locator('.msg.note:has-text("Compressed the earlier conversation")').count() > 0, 'not shown');
      const saved = await t.panel.evaluate(() => new Promise(r => { const q = indexedDB.open('toolnest-agent'); q.onsuccess = () => { const a = q.result.transaction('chat').objectStore('chat').get('current'); a.onsuccess = () => { q.result.close(); r(a.result.items.filter(i => i.name === 'read_page').map(i => i.result.length)); }; }; }));
      ok(saved.length === 8 && saved.every(n => n > 17000), 'shortened on disk: ' + saved);
    } finally { await t.end(); }
  },
  async 'task list: live, and whole after the panel reopens'() {
    const list = (...s) => tool('update_tasks', { tasks: s.map((status, i) => ({ text: `Part ${i + 1}`, status, ...(status === 'skipped' ? { note: 'no page' } : {}) })) });
    const g = gate(), t = await lab([list('doing', 'todo', 'todo'), g.then(tool('read_page')), list('done', 'done', 'skipped'), say('All parts'), say('CHECKED')]);
    const marks = () => t.panel.locator('.tasks li').evaluateAll(e => e.map(x => x.dataset.state).join());
    try {
      await t.ask('Three parts'); await until(async () => await marks() === 'doing,todo,todo', 'first list');
      await t.panel.close(); g.open(); await until(() => t.requests.length === 5, 'final check'); await t.open(); await t.said('All parts'); await t.panel.waitForSelector('.run-foot');
      ok(await marks() === 'done,done,skipped', await marks()); ok(await t.panel.locator('.tasks').count() === 1, 'one list'); ok(/3 of 3 finished/.test(await t.panel.locator('.tasks summary').innerText()), 'count');
      ok(await t.steps() === 'read_page:done', await t.steps()); ok(!await t.panel.locator('.msg:has-text("CHECKED")').count(), 'the check is visible'); ok(/Part 3 \(no page\)/.test(t.requests[4].at(-1).content), 'list not checked');
    } finally { await t.end(); }
  },
  async 'token budget: pauses with a reason, and Resume goes on'() {
    const t = await lab([tool('read_page'), { ...tool('list_tabs'), tokens: 600000 }, say('Under the new budget')]);
    try {
      await t.sw(async () => { const { ai } = await chrome.storage.local.get('ai'); await chrome.storage.local.set({ ai: { ...ai, tokenBudget: 500000 } }); });
      await t.ask('Work'); await t.panel.waitForSelector('.resume-card:has-text("600,0")'); ok(t.requests.length === 2, 'went on'); ok(!await t.panel.locator('.msg.error').count(), 'shown as an error');
      await t.panel.click('.resume-card button:has-text("Resume")'); await t.said('Under the new budget');
    } finally { await t.end(); }
  },
  async 'worker stopped during a program: not run again, and the agent knows what was done'() {
    const code = 'let tab_id; for (const n of [1, 2, 3, 4]) { ({ tab_id } = await tools.open_tab({ url: SITE + "/p" + n, tab_id })); if (n === 2) await sleep(60000); }';
    const t = await lab([]); t.script.push(tool('run_program', { purpose: 'Open pages', code: code.replace('SITE', `"${t.site}"`), sites: ['127.0.0.1'], max_pages: 4, max_downloads: 0 }), say('Went on by hand'));
    try {
      await t.ask('Open them'); await t.panel.click('.confirm button:has-text("Approve")'); await t.panel.waitForSelector('.step .count:has-text("2 calls so far")'); await t.kill(); await t.said('Went on by hand');
      const told = JSON.stringify(t.requests.at(-1)); ok(/Outcome unknown/.test(told) && /already finished these calls[^]*\/p1[^]*\/p2/.test(told) && !/\/p3 /.test(told), told.slice(-900)); ok(t.requests.length === 2, 'calls ' + t.requests.length);
      ok(await t.panel.locator('.step[data-state=unknown]').count() === 1, 'not marked'); ok(!t.ctx.pages().some(p => /\/p3/.test(p.url())), 'it kept running');
    } finally { await t.end(); }
  },
  async 'the task stays on its own tab'() {
    const g = gate(), t = await lab([g.then(tool('read_page')), say('Read')]);
    try {
      await t.ask('Read this'); await until(() => t.requests.length === 1, 'first call');
      const other = await t.ctx.newPage(); await other.goto(t.site + '/other'); await other.bringToFront(); g.open(); await t.said('Read');
      const r = JSON.stringify(t.requests[1].slice(-2)); ok(/This is \/shop/.test(r) && !/This is \/other/.test(r), r.slice(0, 200));
    } finally { await t.end(); }
  },
};

let failed = 0; const jobs = Object.entries(CHECKS).filter(([n]) => !only || only.test(n));
const worker = async () => { while (jobs.length) { const [name, f] = jobs.shift(), at = Date.now(); let e; try { await f(); } catch (x) { e = x; failed++; } console.log(`${e ? '✗' : '✓'} ${name} (${Math.round((Date.now() - at) / 1000)}s)${e ? '\n    ' + String(e.message).split('\n').slice(0, 4).join('\n    ') : ''}`); } };
await Promise.all([worker(), worker(), worker()]); // three browsers at a time
await rm(TMP, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
console.log(failed ? `\n${failed} failed` : '\nall passed'); process.exit(failed ? 1 : 0);
