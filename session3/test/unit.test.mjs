// Unit tests for text tools, the registry and PDF page ranges. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEXT_TOOLS, parseCSV, diffLines } from '../src/tools/text.js';
import { runTextTool } from '../src/tools/index.js';
import { parseRanges } from '../src/core/pdfops.js';
import { md5 } from '../src/core/md5.js';
import { validateInput, AGENT_TOOLS } from '../src/agent/tools.js';
import { RunLog } from '../src/agent/log.js';
import { makeZip, crc32 } from '../src/core/zip.js';
import { csv } from '../src/core/csv.js';
import { imageExt, imageName, pageFileName } from '../src/agent/images.js';

const tool = id => TEXT_TOOLS.find(t => t.id === id);
const defaults = t => Object.fromEntries((t.options || []).map(o => [o.key, o.default]));
const run = (id, input, opts = {}, input2) => tool(id).run(input, { ...defaults(tool(id)), ...opts }, input2);

test('every text tool runs on its sample with default options', async () => {
  for (const t of TEXT_TOOLS) {
    if (t.id === 'html-to-text') continue; // needs DOMParser (browser only)
    const out = await runTextTool({ ...t }, t.sample ?? '', {}, t.twoInputs ? 'other text\nline' : undefined);
    assert.equal(typeof out, 'string', `${t.id} should return a string`);
  }
});

test('ids are unique', () => {
  const ids = TEXT_TOOLS.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('JSON tools', async () => {
  assert.equal(await run('json-minify', '{ "a": [1, 2] }'), '{"a":[1,2]}');
  assert.match(await run('json-format', '{"b":1,"a":2}', { sort: true }), /"a": 2,\n\s+"b": 1/);
  await assert.rejects(async () => run('json-format', '{bad'));
  const csv = await run('json-to-csv', '[{"name":"Ann","age":3},{"name":"Bo, Jr","age":4}]');
  assert.equal(csv.split('\n')[0], 'name,age');
  assert.match(csv, /"Bo, Jr"/);
  const back = JSON.parse(await run('csv-to-json', 'name,age\nAnn,3\n"Bo, Jr",4'));
  assert.equal(back[1].name, 'Bo, Jr');
  assert.match(await run('json-to-yaml', '{"a":{"b":[1,2]}}'), /a:\n\s+b:\n\s+- 1/);
  assert.deepEqual(JSON.parse(await run('yaml-to-json', 'a: 1\nb: [x, y]')), { a: 1, b: ['x', 'y'] });
});

test('parseCSV handles quotes and newlines', () => {
  assert.deepEqual(parseCSV('a,b\n"x\ny","q""z"'), [['a', 'b'], ['x\ny', 'q"z']]);
});

test('encoding tools round-trip, including Unicode', async () => {
  const s = 'héllo wörld ✓';
  assert.equal(await run('base64-decode', await run('base64-encode', s)), s);
  assert.equal(await run('base64-encode', 'hi'), 'aGk=');
});

test('hashes', async () => {
  assert.equal(md5(new TextEncoder().encode('')), 'd41d8cd98f00b204e9800998ecf8427e');
  const out = await run('hash', 'abc');
  assert.match(out, /ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad/); // SHA-256
  assert.match(out, /900150983cd24fb0d6963f7d28e17f72/); // MD5
});

test('JWT decode', async () => {
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4iLCJpYXQiOjE1MTYyMzkwMjJ9.x';
  const out = await run('jwt-decode', jwt);
  assert.match(out, /"name": "John"/);
  assert.match(out, /HS256/);
});

test('text tools', async () => {
  assert.equal(await run('slugify', 'Hello, World! Ça va?'), 'hello-world-ca-va');
  assert.equal(await run('dedupe-lines', 'a\nb\na\nc'), 'a\nb\nc');
  assert.match(await run('word-count', 'one two three'), /Words\D*3/);
  const d = diffLines('a\nb\nc', 'a\nc\nd');
  assert.match(d, /^- b$/m);
  assert.match(d, /^\+ d$/m);
});

test('calculators', async () => {
  assert.match(await run('proportion', '2 : 4 = 3 : x'), /\b6\b/);
  assert.match(await run('date-diff', '2026-01-01\n2026-01-31'), /30 days/);
  assert.match(await run('unit-convert', '1 km to m'), /1,?000/);
});

test('MCP validator flags problems', async () => {
  const good = await run('mcp-validate', JSON.stringify({ mcpServers: { fs: { command: 'npx', args: ['-y', 'server-fs'] } } }));
  const bad = await run('mcp-validate', JSON.stringify({ mcpServers: { x: { args: 'nope' } } }));
  assert.notEqual(good, bad);
  assert.match(bad, /✗|error|missing/i);
});

test('parseRanges', () => {
  assert.deepEqual(parseRanges('1-3, 5', 10), [0, 1, 2, 4]);
  assert.deepEqual(parseRanges('8-', 10), [7, 8, 9]);
  assert.deepEqual(parseRanges('odd', 5), [0, 2, 4]);
  assert.deepEqual(parseRanges('even', 5), [1, 3]);
  assert.deepEqual(parseRanges('last', 4), [3]);
  assert.deepEqual(parseRanges('all', 3), [0, 1, 2]);
  assert.throws(() => parseRanges('12', 5));
});

test('agent tool input validation', () => {
  assert.equal(new Set(AGENT_TOOLS.map(t => t.name)).size, AGENT_TOOLS.length);
  assert.equal(validateInput('find_tools', { query: 'pdf' }), null);
  assert.match(validateInput('find_tools', {}), /missing required field "query"/);
  assert.match(validateInput('scroll_page', { direction: 'left' }), /must be one of/);
  assert.match(validateInput('run_file_tool', { tool_id: 'x', file_ids: 'f1' }), /should be array/);
  assert.match(validateInput('nope', {}), /Unknown tool/);
});

test('blank input gives blank output instead of an error', async () => {
  assert.equal(await runTextTool(tool('json-format'), '   '), '');
});

test('run log shows every step, tokens and safe code fences', () => {
  const run = new RunLog({ version: '1', model: 'M', request: 'Do | it', system: 'sys', tools: ['read_page'] }); run.sent = 'Do | it';
  const a = run.startCall(1); a.text = 'Reading'; a.usage = { input: 1000, output: 20, cached: 400, thinking: 5 };
  a.tools.push({ name: 'read_page', title: 'Read', input: { tab_id: 1 }, result: 'has ``` inside', state: 'failed', approval: 'approved by the user', ms: 1200, files: ['a.pdf (1 KB)'] });
  const b = run.startCall(3); b.text = 'Done'; b.usage = { input: 1500, output: 10 };
  run.end();
  const md = run.toMarkdown();
  assert.match(run.summary, /2 model calls · 1 tool call · 2,530 tokens \(2,500 in, 30 out\)/);
  for (const part of ['| 1 | 1 | 1,000 | 400 | 20 | 5 |', '**2,530**', '"tab_id": 1', '````\nhas ``` inside\n````', '**Failed**', 'approved by the user', '**Answer:**\n\n> Done']) assert.ok(md.includes(part), part);
  assert.match(run.filename, /^toolnest-log-[\d-]+-do-it\.md$/);
  const silent = new RunLog({ version: '1', model: 'M', request: 'मुरली', tools: [] }); silent.startCall(); silent.end('Error: x');
  assert.match(silent.summary, /tokens not reported/); assert.match(silent.filename, /-request\.md$/); silent.toMarkdown();
});

test('ZIP writer: checksum, UTF-8 names and stored contents', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const blob = await makeZip([{ name: 'images/मुरली.txt', blob: new Blob(['hello']) }, { name: 'b.txt', blob: new Blob([]) }]), b = Buffer.from(await blob.arrayBuffer());
  assert.equal(b.readUInt32LE(0), 0x04034b50); assert.equal(b.readUInt32LE(14), crc32(Buffer.from('hello')));
  assert.equal(b.readUInt32LE(b.length - 22), 0x06054b50); assert.equal(b.readUInt16LE(b.length - 12), 2);
  assert.ok(b.includes(Buffer.from('images/मुरली.txt')) && b.includes(Buffer.from('hello')));
});

test('CSV writer quotes text and disarms formulas', () => {
  assert.equal(csv([['a,b', 'say "hi"', 'x\ny', '=1+1', '@x', 5, -3, null, true]]), '"a,b","say ""hi""","x\ny",\'=1+1,\'@x,5,-3,,true');
});

test('image capture: file types, ZIP name from the page title, input checks', async () => {
  assert.equal(await imageExt(new Blob(['x'], { type: 'image/jpeg' })), 'jpg');
  assert.equal(await imageExt(new Blob(['x'], { type: 'image/svg+xml' })), 'svg');
  assert.equal(await imageExt(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'binary/octet-stream' })), 'png');
  assert.equal(await imageExt(new Blob(['<p>'], { type: 'text/html' })), null);
  assert.equal(pageFileName({ title: 'Cats: big / small?  | Wiki.', url: 'https://x.org/' }), 'Cats- big - small- - Wiki');
  assert.equal(pageFileName({ title: 'आज की मुरली', url: 'https://x.org/' }), 'आज की मुरली');
  assert.equal(pageFileName({ title: ' ', url: 'https://x.org/a' }), 'x.org');
  assert.equal([...pageFileName({ title: 'a'.repeat(300) })].length, 100);
  assert.equal(imageName(`https://x.org/Animals_${'b'.repeat(200)}.jpg`, 0, 'jpg'), `images/001-Animals_${'b'.repeat(52)}.jpg`);
  assert.equal(imageName('data:image/png;base64,AA', 11, 'png'), 'images/012-image.png');
  assert.equal(validateInput('capture_page_images', {}), null);
  assert.match(validateInput('capture_page_images', { min_size: 'big' }), /should be integer/);
});
