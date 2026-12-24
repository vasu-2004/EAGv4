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
const check = async (name, fn) => { try { await fn(); results.push(`✓ ${name}`); } catch (e) { failed++; results.push(`✗ ${name}\n    ${String(e.message).split('\n')[0]}`); } };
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
  const reply = turn === 1 ? msg([{ type: 'text', text: 'Reading the page.' }, { type: 'tool_use', id: 'tu1', name: 'read_page', input: {} }], 'tool_use')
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
  await panel.screenshot({ path: `${SHOTS}/10-agent.png` });
});
await check('agent: page_action asks for approval and respects Decline', async () => {
  turn = 10; seen.length = 0;
  await ctx.unroute('https://api.anthropic.com/**');
  let n = 0;
  await ctx.route('https://api.anthropic.com/**', async r => { seen.push(JSON.parse(r.request().postData())); n++;
    const body = n === 1 ? msg([{ type: 'tool_use', id: 'c1', name: 'list_page_elements', input: {} }], 'tool_use')
      : n === 2 ? msg([{ type: 'tool_use', id: 'c2', name: 'page_action', input: { action: 'click', element_id: 1 } }], 'tool_use')
      : msg([{ type: 'text', text: 'Okay, I did not click it.' }], 'end_turn');
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body }); });
  const panel = ctx.pages().find(p => p.url().includes('sidepanel'));
  await web.bringToFront();
  await panel.fill('#input', 'Click Buy Pro'); await panel.press('#input', 'Enter');
  await panel.waitForSelector('.confirm button:has-text("Decline")', { timeout: 20000 });
  await panel.screenshot({ path: `${SHOTS}/11-agent-confirm.png` });
  await panel.click('.confirm button:has-text("Decline")');
  await panel.waitForSelector('.msg.assistant:has-text("did not click")');
  const tr = seen[2].messages.at(-1).content[0];
  if (!tr.is_error || !/declined/.test(JSON.stringify(tr.content))) throw new Error('decline not reported: ' + JSON.stringify(tr));
});
await check('agent: bad API key shows a clear error', async () => {
  await ctx.unroute('https://api.anthropic.com/**');
  await ctx.route('https://api.anthropic.com/**', r => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) }));
  const panel = ctx.pages().find(p => p.url().includes('sidepanel'));
  await panel.click('#new'); await panel.fill('#input', 'hi'); await panel.press('#input', 'Enter');
  await panel.waitForSelector('.msg.error:has-text("API key was rejected")', { timeout: 20000 });
});

await ctx.close(); await rm(TMP, { recursive: true, force: true });
console.log(results.join('\n'));
if (errors.length) { console.log('\nPage errors:\n  ' + [...new Set(errors)].join('\n  ')); }
console.log(`\n${results.filter(r => r.startsWith('✓')).length} passed, ${failed} failed`);
process.exit(failed || errors.length ? 1 : 0);
