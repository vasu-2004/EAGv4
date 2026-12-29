// Loads dist/ as an unpacked extension in Chromium and exercises the workspace, popup and agent panel.
// Run: npm run build && node test/e2e.mjs   (screenshots go to test/shots/)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // global install in CI images; or npm i -D playwright
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const DIST0 = path.resolve('dist'), SHOTS = path.resolve('artifacts/screenshots'), TMP = await (await import('node:fs/promises')).mkdtemp(path.join(os.tmpdir(), 'toolnest-'));
await mkdir(SHOTS, { recursive: true });
const DIST = path.join(TMP, 'ext');
await (await import('node:fs/promises')).cp(DIST0, DIST, { recursive: true });
{ const mf = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(DIST, 'manifest.json'), 'utf8')); mf.host_permissions.push('<all_urls>'); await writeFile(path.join(DIST, 'manifest.json'), JSON.stringify(mf)); }
const results = []; let failed = 0;
const only = process.argv[2] && new RegExp(process.argv[2]); // node test/e2e.mjs "agent" runs only the checks whose name matches
const check = async (name, fn) => { if (only && !only.test(name)) return; try { await fn(); results.push(`✓ ${name}`); } catch (e) { failed++; results.push(`✗ ${name}\n    ${String(e.message).split('\n')[0]}`); } };
const errors = [];

// --- fixtures ---
async function makePdf(name, pages, label) {
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) { const p = doc.addPage([595, 842]); p.drawText(`${label} page ${i + 1}`, { x: 60, y: 760, size: 32, font }); }
  const f = path.join(TMP, name); await writeFile(f, await doc.save()); return f;
}
const pdfA = await makePdf('a.pdf', 2, 'Alpha'), pdfB = await makePdf('b.pdf', 3, 'Bravo');

const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), {
  headless: true, channel: 'chromium', viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});
let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
const id = sw.url().split('/')[2];
const url = p => `chrome-extension://${id}/${p}`;
const watch = page => { page.on('pageerror', e => errors.push(`${page.url().split('/').slice(3).join('/')}: ${e.message}`)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); }); return page; };

// a local web page for the page tools / agent
const site = 'http://toolnest.test/';
await ctx.route(site + '**', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><title>Acme Pricing</title><meta name="description" content="Plans and pricing for Acme, the friendly widget company. Simple monthly billing."></head><body><h1>Pricing</h1><p>Starter plan costs $9 per month. Pro plan costs $29 per month.</p><a href="https://example.com/docs">Docs</a> <a href="/signup">Sign up</a><button id="buy">Buy Pro</button><input placeholder="Email"></body></html>` }));

const LIST = { type: 'tool_use', id: 'list', name: 'update_tasks', input: { tasks: [{ text: 'Do it', status: 'done' }] } }; // the agent must write a list before other tools run
const app = watch(await ctx.newPage());
await check('workspace home renders', async () => {
  await app.goto(url('app/app.html'));
  await app.waitForSelector('.hero h1');
  const n = await app.locator('.nav-link').count(); if (n < 10) throw new Error('sidebar too short: ' + n);
  await app.screenshot({ path: `${SHOTS}/01-home.png` });
});
await check('search finds tools', async () => {
  await app.fill('#search', 'merge pdf');
  await app.waitForSelector('.tool-card');
  const first = await app.locator('.tool-card b').first().textContent();
  if (!/merge/i.test(first)) throw new Error('top hit was ' + first);
  await app.fill('#search', '');
});
await check('JSON formatter (text tool, live output)', async () => {
  await app.goto(url('app/app.html#/tool/json-format'));
  await app.fill('.tool-body textarea', '{"b":1,"a":[1,2]}');
  await app.waitForFunction(() => document.querySelector('.output')?.textContent.includes('\n'));
  const out = await app.locator('.output').textContent(); JSON.parse(out);
  await app.screenshot({ path: `${SHOTS}/02-json.png` });
});
await check('JWT decoder', async () => {
  await app.goto(url('app/app.html#/tool/jwt-decode'));
  await app.fill('.tool-body textarea', 'eyJhbGciOiJIUzI1NiJ9.eyJuYW1lIjoiQWRhIn0.x');
  await app.waitForFunction(() => document.querySelector('.output')?.textContent.includes('Ada'));
});

// make a PNG in the browser to feed image tools
const pngPath = path.join(TMP, 'photo.png');
await writeFile(pngPath, Buffer.from(await app.evaluate(async () => {
  const c = new OffscreenCanvas(1600, 1000), g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 1600, 1000); grd.addColorStop(0, '#7c3aed'); grd.addColorStop(1, '#f59e0b'); g.fillStyle = grd; g.fillRect(0, 0, 1600, 1000);
  for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i * 7},70%,${30 + (i % 40)}%)`; g.beginPath(); g.arc((i * 97) % 1600, (i * 53) % 1000, 10 + (i % 30), 0, 7); g.fill(); }
  return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
})));

async function runFileTool(toolId, files, setOpts) {
  await app.goto(url(`app/app.html#/tool/${toolId}`));
  await app.setInputFiles('.tool-body input[type=file]', files);
  if (setOpts) await setOpts();
  await app.click('.tool-body .btn.primary');
  await app.waitForFunction(() => document.querySelector('.tool-body .results, .tool-body .error, .tool-body pre.output'), null, { timeout: 60000 });
  const err = await app.locator('.tool-body .error').count(); if (err) throw new Error(await app.locator('.tool-body .error').first().textContent());
}
await check('image compress → WebP', async () => {
  await runFileTool('image-compress', pngPath, async () => { await app.selectOption('.options select', 'webp'); });
  const t = await app.locator('.results').textContent(); if (!/\.webp/.test(t)) throw new Error('no webp result: ' + t.slice(0, 120));
  await app.screenshot({ path: `${SHOTS}/03-image-compress.png` });
});
await check('image resize to 400px wide', async () => {
  await runFileTool('image-resize', pngPath, async () => { await app.locator('.options input[type=number]').first().fill('400'); });
  if (!/400\s*×|400x|400 ×/.test(await app.locator('.results').textContent())) throw new Error(await app.locator('.results').textContent());
});
await check('passport photo sheet', async () => { await runFileTool('passport-photo', pngPath); });
await check('favicon pack (ICO + PNGs)', async () => { await runFileTool('favicon', pngPath); if (!/\.ico/.test(await app.locator('.results').textContent())) throw new Error('no .ico'); });
await check('PDF merge (2 + 3 pages)', async () => {
  await runFileTool('pdf-merge', [pdfA, pdfB]);
  const t = await app.locator('.results').textContent(); if (!/5 pages/.test(t)) throw new Error(t.slice(0, 160));
  await app.screenshot({ path: `${SHOTS}/04-pdf-merge.png` });
});
await check('PDF split into single pages', async () => { await runFileTool('pdf-split', pdfB); if ((await app.locator('.results > *').count()) !== 3) throw new Error('expected 3 files'); });
await check('PDF → JPG (pdf.js worker)', async () => { await runFileTool('pdf-to-image', pdfA); if ((await app.locator('.results img').count()) < 2) throw new Error('expected 2 page images'); });
await check('PDF text extraction', async () => { await runFileTool('pdf-text', pdfB); if (!/Bravo page 3/.test(await app.locator('.tool-body').textContent())) throw new Error('text missing'); });
await check('PDF compress', async () => { await runFileTool('pdf-compress', pdfB); });
await check('QR generate → scan round trip', async () => {
  await app.goto(url('app/app.html#/tool/qr-generate'));
  const ta = app.locator('.tool-body textarea, .tool-body input[type=text]').first(); await ta.fill('https://toolnest.test/hello');
  await app.locator('.tool-body button', { hasText: /Generate|Create|Make/ }).first().click().catch(() => {});
  await app.waitForSelector('.tool-body img');
  const src = await app.locator('.tool-body img').first().getAttribute('src');
  const bytes = await app.evaluate(async s => [...new Uint8Array(await (await fetch(s)).arrayBuffer())], src);
  const qr = path.join(TMP, 'qr.png'); await writeFile(qr, Buffer.from(bytes));
  await runFileTool('qr-scan', qr);
  if (!/toolnest\.test\/hello/.test(await app.locator('.tool-body').textContent())) throw new Error('QR not decoded');
});
await check('pipeline: clean list', async () => {
  await app.goto(url('app/app.html#/pipeline/clean-list'));
  await app.fill('textarea', 'banana\n apple \nbanana\n\ncherry');
  await app.click('text=Run pipeline');
  await app.waitForFunction(() => document.querySelector('.output')?.textContent.trim().length);
  const out = (await app.locator('.output').textContent()).trim();
  if (out.split('\n').length !== 3) throw new Error('got: ' + JSON.stringify(out));
  await app.screenshot({ path: `${SHOTS}/05-pipeline.png` });
});
await check('category, pipelines and settings pages render', async () => {
  for (const h of ['#/cat/pdf', '#/pipelines', '#/settings', '#/about', '#/all']) { await app.goto(url('app/app.html' + h)); await app.waitForSelector('#main h1'); }
  await app.goto(url('app/app.html#/cat/images')); await app.screenshot({ path: `${SHOTS}/06-images.png` });
  await app.goto(url('app/app.html#/settings')); await app.waitForSelector('select'); await app.screenshot({ path: `${SHOTS}/07-settings.png` });
});
await check('dark theme', async () => {
  await app.goto(url('app/app.html#/'));
  await app.click('#theme'); await app.waitForTimeout(200);
  await app.screenshot({ path: `${SHOTS}/08-home-dark.png` });
  await app.click('#theme');
});
await check('every tool page opens without errors', async () => {
  const ids = await app.evaluate(() => [...document.querySelectorAll('.nav-link')].length && null);
  await app.goto(url('app/app.html#/all'));
  const links = await app.locator('.tool-card').evaluateAll(as => as.map(a => a.getAttribute('href')));
  const before = errors.length;
  for (const h of links) { await app.goto(url('app/app.html' + h)); await app.waitForSelector('.tool-body'); }
  if (errors.length > before) throw new Error(errors.slice(before).join(' | '));
  results.push(`  (${links.length} tool pages opened)`);
});

// --- popup (as a page) ---
const web = watch(await ctx.newPage()); await web.goto(site);
await check('popup renders', async () => {
  const pop = watch(await ctx.newPage()); await pop.setViewportSize({ width: 360, height: 600 });
  await pop.goto(url('popup/popup.html')); await pop.waitForSelector('#quick .chip');
  await pop.fill('#q', 'compress'); await pop.waitForSelector('#results a');
  await pop.screenshot({ path: `${SHOTS}/09-popup.png` }); await pop.close();
});

// --- agent side panel with a mocked Claude API ---
// The mock replies: 1) read_page; 2) run_text_tool word-count on what it read; 3) save_text_file; 4) final answer.
let turn = 0; const seen = [];
const sse = events => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const msg = (content, stop) => {
  const ev = [{ type: 'message_start', message: { id: 'msg_' + turn, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }];
  content.forEach((b, i) => {
    if (b.type === 'text') { ev.push({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } }); ev.push({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: b.text } }); }
    else { ev.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }); ev.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }); }
    ev.push({ type: 'content_block_stop', index: i });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 20 } }, { type: 'message_stop' });
  return sse(ev);
};
await ctx.route('https://api.anthropic.com/**', async r => {
  const body = JSON.parse(r.request().postData()); seen.push(body); turn++;
  const reply = turn === 1 ? msg([{ type: 'text', text: 'Reading the page.' }, { type: 'tool_use', id: 'tu1', name: 'read_page', input: {} }, LIST], 'tool_use')
    : turn === 2 ? msg([{ type: 'tool_use', id: 'tu2', name: 'run_text_tool', input: { tool_id: 'word-count', input: 'Starter plan costs $9 per month.' } }], 'tool_use')
    : turn === 3 ? msg([{ type: 'tool_use', id: 'tu3', name: 'save_text_file', input: { filename: 'pricing.md', content: '- Starter: $9/mo\n- Pro: $29/mo' } }], 'tool_use')
    : msg([{ type: 'text', text: '**Pricing:** Starter is $9/month and Pro is $29/month. I saved `pricing.md` for you.' }], 'end_turn');
  await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }, body: reply });
});
await check('agent: multi-step tool loop with mocked Claude', async () => {
  const panel = watch(await ctx.newPage()); await panel.setViewportSize({ width: 420, height: 860 });
  await panel.goto(url('sidepanel/panel.html'));
  await panel.evaluate(() => chrome.storage.local.set({ claudeKey: 'sk-ant-test' }));
  await web.bringToFront(); // agent reads the most recent web tab
  await panel.fill('#input', 'What does this page charge? Save a summary.');
  await panel.press('#input', 'Enter');
  await panel.waitForSelector('.msg.assistant:has-text("Pricing:")', { timeout: 30000 });
  if (turn !== 4) throw new Error('expected 4 API calls, got ' + turn);
  const r1 = seen[1].messages.at(-1).content[0];
  if (r1.type !== 'tool_result' || !/Starter plan costs \$9/.test(JSON.stringify(r1.content))) throw new Error('page text not returned to model: ' + JSON.stringify(r1).slice(0, 200));
  const first = seen[0];
  if (first.model !== 'claude-opus-5-6' || first.thinking?.type !== 'adaptive' || first.output_config?.effort !== 'medium' || first.fallbacks !== 'default') throw new Error('request params: ' + JSON.stringify({ m: first.model, t: first.thinking, o: first.output_config, f: first.fallbacks }));
  if (!first.tools.every(t => t.eager_input_streaming === true)) throw new Error('eager_input_streaming missing');
  if ((await panel.locator('.file-chip:has-text("pricing.md")').count()) !== 1) throw new Error('no download chip');
  const steps = await panel.locator('.step.tool').evaluateAll(els => els.map(e => [e.dataset.state, e.querySelector('.fn').textContent, e.querySelector('b').textContent].join('|')));
  if (steps.join() !== 'done|read_page|Read the current page,done|run_text_tool|Run Word & Character Counter,done|save_text_file|Save pricing.md') throw new Error('timeline: ' + steps.join());
  if (await panel.locator('.say:has-text("Reading the page.")').count() !== 1 || await panel.locator('.say').count() !== 1) throw new Error('only text before a tool call should be a progress note');
  if (await panel.locator('#working').count()) throw new Error('working row left behind');
  if (!/4 model calls · 4 tool calls · 120 tokens \(40 in, 80 out\)/.test(await panel.locator('.run-foot').innerText())) throw new Error('footer: ' + await panel.locator('.run-foot').innerText());
  const [saved] = await Promise.all([panel.waitForEvent('download'), panel.click('.run-foot button:has-text("Save log")')]);
  const md = await (await import('node:fs/promises')).readFile(await saved.path(), 'utf8');
  if (!/^toolnest-log-.*what-does-this-page-charge.*\.md$/.test(saved.suggestedFilename())) throw new Error('log name ' + saved.suggestedFilename());
  for (const t of ['Tool call 1.1: `read_page`', 'Starter plan costs $9', '"filename": "pricing.md"', '**Answer:**', '| Files made | pricing.md |', '| 4 | 7 |']) if (!md.includes(t)) throw new Error('log is missing ' + t);
  if (/sk-ant/.test(md)) throw new Error('log contains the API key');
  const word = panel.locator('.step.tool').nth(1); await word.locator('summary').click();
  const io = await word.locator('.io').innerText();
  if (!/word-count/.test(io) || !/Starter plan costs/.test(io) || !/words/i.test(io.split('Result')[1] || '')) throw new Error('step details: ' + io.slice(0, 200));
  await panel.screenshot({ path: `${SHOTS}/10-agent.png` });
});
await check('agent: page_action asks for approval and respects Decline', async () => {
  turn = 10; seen.length = 0;
  await ctx.unroute('https://api.anthropic.com/**');
  let n = 0;
  await ctx.route('https://api.anthropic.com/**', async r => { seen.push(JSON.parse(r.request().postData())); n++;
    const body = n === 1 ? msg([{ type: 'tool_use', id: 'c1', name: 'list_page_elements', input: {} }, LIST], 'tool_use')
      : n === 2 ? msg([{ type: 'tool_use', id: 'c2', name: 'page_action', input: { action: 'click', element_id: 1 } }], 'tool_use')
      : msg([{ type: 'text', text: 'Okay, I did not click it.' }], 'end_turn');
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body }); });
  const panel = ctx.pages().find(p => p.url().includes('sidepanel'));
  await web.bringToFront();
  await panel.fill('#input', 'Click Buy Pro'); await panel.press('#input', 'Enter');
  await panel.waitForSelector('.confirm button:has-text("Decline")', { timeout: 20000 });
  if (!/Needs approval/.test(await panel.locator('.step[data-state=waiting]').first().innerText()) || !/Waiting for your approval/.test(await panel.locator('#working').innerText())) throw new Error('approval not shown in timeline');
  await panel.screenshot({ path: `${SHOTS}/11-agent-confirm.png` });
  await panel.click('.confirm button:has-text("Decline")');
  await panel.waitForSelector('.msg.assistant:has-text("did not click")');
  const tr = seen[2].messages.at(-1).content[0];
  if (await panel.locator('.step[data-state=declined] .badge:has-text("Declined")').count() !== 1) throw new Error('declined step not marked');
  if (!tr.is_error || !/declined/.test(JSON.stringify(tr.content))) throw new Error('decline not reported: ' + JSON.stringify(tr));
});
await check('agent: bad API key shows a clear error', async () => {
  await ctx.unroute('https://api.anthropic.com/**');
  await ctx.route('https://api.anthropic.com/**', r => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) }));
  const panel = ctx.pages().find(p => p.url().includes('sidepanel'));
  await panel.click('#new'); await panel.fill('#input', 'hi'); await panel.press('#input', 'Enter');
  await panel.waitForSelector('.msg.error:has-text("API key was rejected")', { timeout: 20000 });
});

// The helper is replaced by a fake native-messaging port: each request gets the next scripted reply.
// The agent calls it from the service worker, the settings dialog from the panel.
const HELPER_LIST = { type: 'tool_call', id: 'list', name: 'update_tasks', args: LIST.input };
const worker = () => ctx.serviceWorkers().find(w => w.url().includes(id));
const fakeHelper = async (panel, replies) => { for (const t of [panel, worker()]) await t.evaluate(replies => {
  globalThis.sent = []; globalThis.replies = replies;
  chrome.runtime.connectNative = () => {
    const onMessage = [], onDisconnect = [];
    return { onMessage: { addListener: f => onMessage.push(f) }, onDisconnect: { addListener: f => onDisconnect.push(f) }, disconnect() {},
      postMessage: m => { globalThis.sent.push(m); setTimeout(() => {
        const events = m.type === 'models' ? [{ type: 'models', default_model: 'g1', models: [{ id: 'g0', label: 'Other' }, { id: 'g1', label: 'Test Gemini' }] }] : globalThis.replies.shift();
        if (events === 'exit') onDisconnect.forEach(f => f()); else events.forEach(e => onMessage.forEach(f => f({ ...e, rid: m.rid })));
      }); } };
  };
}, replies); };
const sentToModel = async () => (await worker().evaluate(() => globalThis.sent)).filter(m => m.type === 'chat');
await check('agent: local helper (Gemini / Vertex) tool loop', async () => {
  const panel = ctx.pages().find(p => p.url().includes('sidepanel'));
  await fakeHelper(panel, [
    [{ type: 'tool_call', id: 'local_1', name: 'read_page', args: {}, signature: 'c2ln' }, HELPER_LIST, { type: 'done', finish: 'stop' }],
    [{ type: 'text', text: 'Starter costs ' }, { type: 'text', text: '**$9**.' }, { type: 'done', finish: 'stop' }],
    [{ type: 'error', message: 'Google sign-in has expired' }], 'exit', 'exit', 'exit', []]);
  await web.bringToFront();
  await panel.click('#new'); await panel.click('#gear');
  await panel.locator('#settings-body select').first().selectOption('bridge');
  await panel.waitForSelector('#settings-body :text("Helper is ready")');
  await panel.click('#settings-body button:has-text("Save")');
  await panel.waitForFunction(() => document.querySelector('#model').textContent === 'Test Gemini');
  await panel.fill('#input', 'What is the price?'); await panel.press('#input', 'Enter');
  await panel.waitForSelector('.msg.assistant:has-text("Starter costs $9")', { timeout: 20000 });
  const [a, b] = await sentToModel();
  if (a.model !== 'g1' || a.tools.length < 15) throw new Error('bad first request');
  const [, call, result] = b.messages;
  if (call.tool_calls[0].signature !== 'c2ln') throw new Error('signature not returned');
  if (result.results[0].id !== 'local_1' || !/Starter plan costs \$9/.test(result.results[0].text)) throw new Error('page text not returned');
});
await check('agent: helper errors, a crash and Stop are handled', async () => {
  const panel = ctx.pages().find(p => p.url().includes('sidepanel'));
  const ask = async () => { await panel.fill('#input', 'hi'); await panel.press('#input', 'Enter'); };
  await ask(); await panel.waitForSelector('.msg.error:has-text("Google sign-in has expired")', { timeout: 20000 });
  if (await panel.locator('.run-foot').count() !== 2) throw new Error('a failed request should have a log too');
  await ask(); await panel.waitForSelector('.msg.error:has-text("helper stopped")', { timeout: 20000 });
  await ask(); await panel.click('#stop'); await panel.waitForSelector('.msg.note:has-text("Stopped.")', { timeout: 20000 });
});

// --- downloads, highlighting and attachments (scripted replies from the fake helper) ---
await ctx.route(site + 'files/**', async r => { const n = r.request().url().match(/day-(\d)\.pdf/)?.[1]; const { readFile } = await import('node:fs/promises');
  return n === '1' || n === '2' ? r.fulfill({ contentType: 'application/pdf', body: await readFile(n === '1' ? pdfA : pdfB) }) : n === '3' ? r.fulfill({ status: 404, body: 'no' }) : r.fulfill({ contentType: 'text/html', body: '<p>app page</p>' }); });
await ctx.route(site + 'days', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset=utf-8><title>Days</title><p id=a>The Pro plan <b>costs $29</b> per
   month,<br>billed “yearly”.</p><p>ज़रूर बच्चे</p><div style="display:none">Secret menu</div><table><tr><td>A:</td><td>This is <b>the answer</b>: 42</td></tr><tr><td>Next row</td></tr></table>
  <button onclick="m.hidden=!m.hidden"><i class="icon-download"></i></button><ul id=m hidden><li><a id=dl href="#" download>Download PDF</a></ul>
  <script>dl.onclick = async e => { e.preventDefault(); const b = await (await fetch('/files/day-1.pdf')).blob(), a = document.createElement('a'), u = URL.createObjectURL(b); a.href = u; a.download = 'day-1.pdf'; document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(u); }<\/script>` }));
const callTool = (name, args) => [{ type: 'tool_call', id: 'x' + name + JSON.stringify(args).length, name, args }, { type: 'done', finish: 'stop' }];
const say = text => [{ type: 'text', text }, { type: 'done', finish: 'stop' }];
const panel2 = async replies => { const p = ctx.pages().find(p => p.url().includes('sidepanel')); await p.click('#new'); await p.waitForSelector('#empty'); if (replies[0][0].type === 'tool_call') replies[0].splice(1, 0, HELPER_LIST); await fakeHelper(p, replies); return p; };
const results2 = async () => (await sentToModel()).at(-1).messages.flatMap(m => m.results || []).filter(r => r.name !== 'update_tasks');
await check('agent: catches a page download, fetches a series, merges and saves', async () => {
  await web.goto(site + 'days');
  const p = await panel2([callTool('page_links', {}), callTool('list_page_elements', {}), callTool('page_action', { action: 'click', element_id: 2, expect_download: true }),
    callTool('download_files', { urls: [2, 3, 4].map(n => `${site}files/day-${n}.pdf`) }), callTool('run_file_tool', { tool_id: 'pdf-merge', file_ids: ['f1', 'f2'] }),
    callTool('save_to_downloads', { file_id: 'f3', filename: 'days' }), say('All done')]);
  await web.bringToFront(); await p.fill('#input', 'Get the PDFs'); await p.press('#input', 'Enter');
  for (const t of ['Click “Download PDF”', 'Download up to 3 files']) { const c = p.locator('.confirm:not(.settled)', { hasText: t }); await c.waitFor({ timeout: 15000 }); await c.locator('text=Approve').click(); }
  await p.waitForSelector('.msg.assistant:has-text("All done")', { timeout: 30000 });
  const [links, els, click, dl, merge, save] = await results2(p);
  if (!/download buttons[^\n]*"Download PDF"/.test(links.text)) throw new Error('no download hint: ' + links.text);
  if (!/icon-download/.test(els.text) || !JSON.parse(els.text).elements.some(e => e.id === 2 && e.label === 'Download PDF' && e.inClosedMenu)) throw new Error('controls: ' + els.text);
  if (JSON.parse(click.text).caught_files?.[0]?.source_url !== site + 'files/day-1.pdf') throw new Error('click: ' + click.text);
  const d = JSON.parse(dl.text); if (d.downloaded !== 1 || !/404/.test(d.files[1].unavailable) || !/web page/.test(d.files[2].unavailable)) throw new Error('series: ' + dl.text);
  if (!/5 pages/.test(merge.text) || save.is_error || !/Saved to the Downloads folder/.test(save.text)) throw new Error('merge/save: ' + merge.text + save.text);
  if (await web.evaluate(() => '__toolnestCapture' in window || !/native code/.test(URL.createObjectURL))) throw new Error('page functions not restored');
});
await check('agent: highlights across formatting, and reports failure', async () => {
  await web.goto(site + 'days');
  const qs = ['pro plan costs $29 PER month, billed "yearly"', 'ज़रूर', 'Secret menu', 'not there'];
  const p = await panel2([...qs.map(query => callTool('highlight_in_page', { query, scope: 'phrase' })), callTool('highlight_in_page', { query: 'the answer', scope: 'paragraph' }), say('Finished')]);
  await web.bringToFront(); await p.fill('#input', 'Highlight'); await p.press('#input', 'Enter');
  await p.waitForSelector('.msg.assistant:has-text("Finished")', { timeout: 20000 });
  const r = await results2(p);
  if (r.map(x => x.is_error).join() !== 'false,false,true,true,false' || !/hidden/.test(r[2].text) || !/not on the page/.test(r[3].text)) throw new Error(JSON.stringify(r.map(x => x.text)));
  const marked = await web.locator('mark').evaluateAll(ms => ms.filter(m => m.getBoundingClientRect().width > 1).map(m => m.textContent).join('|'));
  if (!/Pro plan \|costs \$29\|/.test(marked) || !/“yearly”/.test(marked) || !/रूर/.test(marked) || !/A:\|This is \|the answer\|: 42/.test(marked) || /Next row/.test(marked)) throw new Error('marks: ' + marked);
  if (await p.locator('.step[data-state=failed]').count() !== 2) throw new Error('failed steps not marked');
});
await check('agent: attached and pasted images are shown and sent', async () => {
  const p = await panel2([say('A gradient')]);
  await p.setInputFiles('#file', [pngPath, pdfA]);
  await p.evaluate(async () => { const c = new OffscreenCanvas(30, 20); c.getContext('2d').fillRect(0, 0, 30, 20); const d = new DataTransfer(); d.items.add(new File([await c.convertToBlob()], 'image.png', { type: 'image/png' })); document.querySelector('#input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); });
  await p.waitForFunction(() => { const i = [...document.querySelectorAll('.att img')]; return i.length === 2 && i.every(x => x.naturalWidth); });
  const t = await p.locator('#attached').innerText(); if (!/photo\.png/.test(t) || !/pasted-image-1\.png/.test(t) || !/PDF/.test(t)) throw new Error('chips: ' + t);
  await p.screenshot({ path: `${SHOTS}/12-agent-attach.png` });
  await p.fill('#input', 'What is this?'); await p.press('#input', 'Enter'); await p.waitForSelector('.msg.assistant:has-text("A gradient")', { timeout: 20000 });
  if (await p.locator('.att').count()) throw new Error('chips left after sending');
  const m = (await sentToModel())[0].messages[0];
  if (m.images.length !== 2 || !m.images.every(i => i.media_type === 'image/jpeg' && i.data.length > 100)) throw new Error('images not sent');
});

// --- capturing images with captions ---
const photo = await (await import('node:fs/promises')).readFile(pngPath);
const svgOf = n => `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}"><rect width="${n}" height="${n}" fill="teal"/></svg>`;
await ctx.route(site + 'img/**', r => { const u = r.request().url(); return /broken/.test(u) ? r.fulfill({ status: 404, body: 'no' }) : /icon/.test(u) ? r.fulfill({ contentType: 'image/svg+xml', body: svgOf(16) }) : r.fulfill({ contentType: 'image/png', body: photo }); });
await ctx.route('http://cdn.test/**', r => r.fulfill({ contentType: 'image/svg+xml', body: svgOf(300) }));
await ctx.route('http://strict.test/**', r => { const h = r.request().headers(); return r.request().resourceType() === 'image' || h.origin === 'http://toolnest.test' ? r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: svgOf(300) }) : r.fulfill({ status: 403, body: 'no' }); });
await ctx.route(site + 'gallery', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset=utf-8><title>Gallery: Cats & Dogs</title>
  <figure><img src="/img/one.png" alt="alt one" width=200><figcaption>A <b>cat</b>,\n  asleep</figcaption></figure><img src="/img/two.png" alt="Only alt" width=200><img src="/img/none.png" width=200>
  <img src="/img/one.png" width=200><div class="wp-caption"><img src="http://cdn.test/dog.svg"><p class="wp-caption-text">=कुत्ता</p></div><img src="http://strict.test/s.svg" title="From title"><figure><div class="figure"><img src="/img/book.png" alt="long description" width=200><h6><span>Figure 1-1. </span>An outline of ETL</h6></div></figure>
  <img src="/img/icon.svg" alt="tiny"><img src="/img/broken.png" alt="gone" width=200><div style="height:4000px"></div><img id=lz data-src="/img/lazy.png" alt="Lazy one" width=200 height=100>
  <script>new IntersectionObserver((es, o) => { if (es.some(e => e.isIntersecting)) { lz.src = lz.dataset.src; window.lazyLoaded = true; o.disconnect(); } }).observe(lz)<\/script>` }));
/** Check a ZIP with Python's own reader. → { bad, names, csv } */
const readZip = async file => { const { execFileSync } = await import('node:child_process');
  return JSON.parse(execFileSync('python', ['-I', '-c', 'import sys,zipfile,json,csv,io\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({"bad":z.testzip(),"names":z.namelist(),"csv":list(csv.DictReader(io.StringIO(z.read("captions.csv").decode("utf-8-sig"))))}))', file], { encoding: 'utf8' })); };
const checkZip = (z, n) => {
  if (z.bad || z.names.length !== n + 1) throw new Error('zip: ' + JSON.stringify(z.names));
  const by = k => z.csv.find(r => r.url.includes(k)) || {};
  const want = [['one.png', 'A cat, asleep', 'figcaption'], ['two.png', 'Only alt', 'alt'], ['none.png', '', ''], ['dog.svg', "'=कुत्ता", 'caption element'], ['s.svg', 'From title', 'title'], ['book.png', 'Figure 1-1. An outline of ETL', 'figure text'], ['lazy.png', 'Lazy one', 'alt']];
  for (const [k, caption, source] of want) if (by(k).caption !== caption || by(k).caption_source !== source || by(k).status !== 'captured' || !z.names.includes(by(k).file)) throw new Error(`${k}: ${JSON.stringify(by(k))}`);
  if (!/404/.test(by('broken').status) || by('broken').file) throw new Error('broken: ' + JSON.stringify(by('broken')));
  if (z.csv.filter(r => r.url.endsWith("/one.png")).length !== 1) throw new Error('duplicate image');
};
await check('agent: captures page images with captions as a ZIP named after the page', async () => {
  await web.goto(site + 'gallery'); await web.evaluate(() => scrollTo(0, 120));
  const p = await panel2([callTool('capture_page_images', {}), callTool('capture_page_images', { min_size: 0 }), say('Captured')]);
  await web.bringToFront(); await p.fill('#input', 'Capture the images'); await p.press('#input', 'Enter');
  const card = t => p.locator('.confirm:not(.settled)', { hasText: t });
  await card('Capture 8 images').waitFor({ timeout: 20000 }); await card('Capture 8 images').locator('text=Approve').click();
  await card('Capture 9 images').waitFor({ timeout: 20000 }); await card('Capture 9 images').locator('button', { hasNotText: 'Approve' }).first().click();
  await p.waitForSelector('.msg.assistant:has-text("Captured")', { timeout: 20000 });
  const [a, b] = await results2(p), r = JSON.parse(a.text.split('\n(')[0]);
  if (r.zip.name !== 'Gallery- Cats & Dogs.zip' || r.captured !== 7 || r.with_caption !== 6 || r.skipped_small !== 1 || r.not_captured !== 1) throw new Error(a.text);
  if (!b.is_error || !/declined/.test(b.text)) throw new Error('decline: ' + b.text);
  if (await web.evaluate(() => scrollY) !== 120 || !await web.evaluate(() => window.lazyLoaded)) throw new Error('scroll position or lazy image');
  const [d] = await Promise.all([p.waitForEvent('download'), p.locator('.file-chip', { hasText: '.zip' }).click()]);
  if (d.suggestedFilename() !== 'Gallery- Cats & Dogs.zip') throw new Error('name: ' + d.suggestedFilename());
  const f = path.join(TMP, 'agent.zip'); await d.saveAs(f); checkZip(await readZip(f), 7);
});
await check('workspace: Extract Page Images shows captions and downloads the ZIP', async () => {
  await app.goto(url('app/app.html#/tool/page-images')); await app.reload();
  await app.waitForFunction(() => [...document.querySelectorAll('.tool-body option')].some(o => /Gallery/.test(o.textContent)));
  await app.locator('.tool-body select').first().selectOption({ label: 'Gallery: Cats & Dogs' });
  await app.click('button:has-text("Find images")');
  await app.waitForSelector('.thumbs .cap:has-text("A cat, asleep")', { timeout: 20000 });
  const [d] = await Promise.all([app.waitForEvent('download'), app.click('button:has-text("Download ZIP with captions")')]);
  const f = path.join(TMP, 'app.zip'); await d.saveAs(f); checkZip(await readZip(f), 8);
  await app.waitForSelector('text=1 not captured');
  await app.screenshot({ path: `${SHOTS}/14-page-images.png` });
});

// --- whole pages as Markdown, long lists and programs ---
const story = Array.from({ length: 1500 }, (_, i) => `<p>Paragraph ${i} has <b>bold ${i}</b> and <a href="/x${i}">a link</a>, and then some more plain words to make it long enough.</p>`).join('');
await ctx.route(site + 'long', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Long: page</title><nav><a href="/">Menu item</a></nav><main><h1>Long</h1>${story}<h2>The end</h2><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></main>` }));
await ctx.route(site + 'many', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Many</title>${Array.from({ length: 300 }, (_, i) => `<a href="/item-${i}">Item ${i}</a> `).join('')}<button onclick="document.title='Went on'">Next page</button>` }));
// A real server, because Playwright does not see the first request of a tab that the extension opens.
let leaked = 0;
const book = (await import('node:http')).createServer((q, res) => { const n = q.url.split('/').pop(); const r = { fulfill: ({ status = 200, body }) => { res.writeHead(status, { 'content-type': 'text/html', 'access-control-allow-origin': '*' }); res.end(body); } }; const page = (t, b) => r.fulfill({ body: `<!doctype html><title>${t}</title><h1>${t}</h1>${b}` }); if (n.startsWith('leak')) leaked++;
  return n === 'index' ? page('Contents', [1, 2, 3, 4, 5].map(i => `<a href="ch-${i}">Chapter ${i}</a> `).join('') + '<a href="preface">Preface</a>') : n === 'ch-4' ? r.fulfill({ status: 404, body: '<title>Not here</title>' }) : n === 'away' ? page('Away', '<script>location.replace("http://127.0.0.1:' + book.address().port + '/book/other")</script>') : page(`Text of ${n}`, `<p>Words of ${n}.</p>`); });
await new Promise(r => book.listen(0, r)); const shelf = `http://localhost:${book.address().port}/book/`;
const approve = async (p, t) => { const c = p.locator('.confirm:not(.settled)', { hasText: t }); await c.waitFor({ timeout: 20000 }); return c; };
const program = (code, more = {}) => callTool('run_program', { purpose: 'Test program', code, sites: ['localhost'], max_pages: 10, max_downloads: 0, ...more });

await check('agent: saves a whole long page as Markdown without the text going to the model', async () => {
  await web.goto(site + 'long');
  const p = await panel2([callTool('save_page_as_markdown', { to_downloads: true }), callTool('read_page', { heading: 'The end' }), callTool('read_page', { start: 1000, max_chars: 100 }), callTool('read_page', { heading: 'Nowhere' }), say('Saved')]);
  await web.bringToFront(); await p.fill('#input', 'Save this page'); await p.press('#input', 'Enter'); await p.waitForSelector('.msg.assistant:has-text("Saved")', { timeout: 30000 });
  const [md, end, part, none] = await results2(p), r = JSON.parse(md.text.split('\n(')[0]);
  if (r.text_kept_percent !== 100 || r.name !== 'Long- page.md' || r.characters < 150000 || md.text.length > 3000 || !r.saved_to_downloads_as) throw new Error(md.text.slice(0, 600));
  const [d] = await Promise.all([p.waitForEvent('download'), p.locator('.file-chip', { hasText: 'Long- page.md' }).click()]), t = await (await import('node:fs/promises')).readFile(await d.path(), 'utf8');
  if (!t.includes('Paragraph 1499 has **bold 1499** and [a link](http://toolnest.test/x1499)') || !/\| A \| B \|/.test(t) || /Menu item/.test(t)) throw new Error('content: ' + t.slice(-400));
  if (!/"text": "The end/.test(end.text) || !/Characters 1000–1100 of \d+ are shown\. Call read_page with start: 1100/.test(part.text) || !none.is_error || !/Long/.test(none.text)) throw new Error(end.text.slice(0, 300) + part.text.slice(-300) + none.text);
});
await check('agent: finds and clicks a button far down a long list', async () => {
  await web.goto(site + 'many');
  const p = await panel2([callTool('list_page_elements', {}), callTool('list_page_elements', { filter: 'next' }), callTool('page_action', { action: 'click', element_id: 301 }), callTool('page_links', { offset: 290 }), callTool('page_links', {}), say('Clicked')]);
  await web.bringToFront(); await p.fill('#input', 'Go to the next page'); await p.press('#input', 'Enter'); await (await approve(p, 'Next page')).locator('text=Approve').click(); await p.waitForSelector('.msg.assistant:has-text("Clicked")', { timeout: 20000 });
  const [, next, , last, links] = await results2(p), all = (await sentToModel())[1].messages.flatMap(m => m.results || [])[0]; // later it is truncated
  if (!/1–150 of 301/.test(all.text) || !/may still exist/.test(all.text) || JSON.parse(next.text).elements[0].id !== 301 || await web.title() !== 'Went on') throw new Error(JSON.stringify([all.text.slice(-300), await web.title()]));
  if (JSON.parse(last.text.split('\n')[0]).links.length !== 10 || !/item-\{n\} with \{n\} from 0 to 299/.test(links.text)) throw new Error(links.text.slice(-500));
});
await check('agent: a program saves a series with one approval, and reports what is missing', async () => {
  await web.goto(shelf + 'index');
  const code = 'const { links } = await tools.page_links(); const out = []; let tab_id;\nfor (const l of links) { try { ({ tab_id } = await tools.open_tab({ url: l.href, tab_id })); const f = await tools.save_page_as_markdown({ tab_id }); out.push([l.text, f.name, f.text_kept_percent]); } catch (e) { out.push([l.text, e.message]); } }\nlog("tab", tab_id); return out;';
  const p = await panel2([program(code), say('All chapters')]), tabs = ctx.pages().length;
  await web.bringToFront(); await p.fill('#input', 'Save every chapter'); await p.press('#input', 'Enter'); const card = await approve(p, 'Run this program? Test program');
  for (const t of ['Websites: localhost', 'Opens at most 10 pages', 'tools.save_page_as_markdown']) if (!(await card.innerText()).includes(t)) throw new Error('card: ' + await card.innerText());
  await p.screenshot({ path: `${SHOTS}/17-agent-program.png` }); await card.locator('text=Approve').click(); await p.waitForSelector('.msg.assistant:has-text("All chapters")', { timeout: 40000 });
  const [r] = await results2(p); if (r.is_error || !/The program finished\. 12 tool calls, 6 pages opened/.test(r.text) || !/Chapter 4[^\]]*does not exist: the site answered 404/.test(r.text) || !/Text of preface\.md/.test(r.text)) throw new Error(r.text);
  if (await p.locator('.file-chip').count() !== 5 || ctx.pages().length !== tabs + 1 || await p.locator('.confirm').count() !== 1) throw new Error(`${JSON.stringify(r.text)} ${JSON.stringify(await p.locator('.step.tool').last().innerText())} files ${await p.locator('.file-chip').count()}, tabs ${ctx.pages().length - tabs}`);
});
await check('agent: a program has no network or Chrome access, and stays on the approved website', async () => {
  await web.goto(shelf + 'index');
  const code = `const r = {}; const t = async (n, f) => { try { r[n] = 'OK ' + await f(); } catch (e) { r[n] = 'no: ' + e.message; } };
    await t('fetch', () => fetch('${shelf}leak')); await t('import', () => import('${shelf}leak.js')); await t('scripts', () => importScripts('${shelf}leak.js')); await t('socket', () => new Promise((a, b) => { const s = new WebSocket('ws://localhost:${book.address().port}/leak'); s.onopen = a; s.onerror = () => b(new Error('blocked')); }));
    r.chrome = typeof chrome === 'undefined' || !chrome.runtime?.id; r.page = typeof document; await t('db', () => new Promise((a, b) => { const q = indexedDB.open('toolnest-agent'); q.onsuccess = a; q.onerror = () => b(q.error); }));
    await t('site', () => tools.open_tab({ url: 'http://127.0.0.1:1/' })); await t('redirect', () => tools.open_tab({ url: '${shelf}away' }).then(async x => { await sleep(1500); return JSON.stringify(await tools.read_page({ tab_id: x.tab_id })); })); return r;`;
  const p = await panel2([program(code), program('for (;;) {}'), say('Safe')]);
  await web.bringToFront(); await p.fill('#input', 'Try'); await p.press('#input', 'Enter'); for (let i = 0; i < 2; i++) { const c = await approve(p, 'Run this program?'); await c.locator('text=Approve').click(); await c.waitFor({ state: 'detached' }).catch(() => {}); }
  await p.waitForSelector('.msg.assistant:has-text("Safe")', { timeout: 60000 }); const [a, b] = await results2(p), r = JSON.parse(a.text.match(/\{[^]*\n\}/)[0]);
  if (leaked || ['fetch', 'import', 'scripts', 'socket', 'db', 'site', 'redirect'].some(k => !/^no: /.test(r[k])) || r.chrome !== true || r.page !== 'undefined' || !/127\.0\.0\.1 is not one of the approved/.test(r.site) || !/127\.0\.0\.1 is not one of/.test(r.redirect)) throw new Error(`${leaked} ${JSON.stringify(r)}`);
  if (!b.is_error || !/hung/.test(b.text)) throw new Error('hang: ' + b.text);
});
await check('agent: Stop ends a program at once', async () => {
  await web.goto(shelf + 'index'); const p = await panel2([program('await tools.list_tabs(); await sleep(60000); return 1')]);
  await web.bringToFront(); await p.fill('#input', 'Wait'); await p.press('#input', 'Enter'); await (await approve(p, 'Run this program?')).locator('text=Approve').click(); await p.waitForSelector('.step .count:has-text("1 call so far")'); await p.click('#stop');
  await p.waitForSelector('.step[data-state=stopped]', { timeout: 8000 }); await p.waitForSelector('.msg.note:has-text("Stopped.")');
});

book.close(); await ctx.close(); await rm(TMP, { recursive: true, force: true });
console.log(results.join('\n'));
if (errors.length) { console.log('\nPage errors:\n  ' + [...new Set(errors)].join('\n  ')); }
console.log(`\n${results.filter(r => r.startsWith('✓')).length} passed, ${failed} failed`);
process.exit(failed || errors.length ? 1 : 0);
