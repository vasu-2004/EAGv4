// Text-in, text-out tools. Each one is usable from the workspace UI, pipelines and the AI agent.
import * as yaml from 'js-yaml';
import { marked } from 'marked';
import { md5 } from '../core/md5.js';

const opt = (key, label, type, def, extra = {}) => ({ key, label, type, default: def, ...extra });
const lines = s => s.split(/\r?\n/);

// ---------- CSV helpers (RFC 4180-ish) ----------
export function parseCSV(text, delim = ',') {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}
const csvCell = (v, d) => {
  const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /["\n\r]/.test(s) || s.includes(d) ? `"${s.replace(/"/g, '""')}"` : s;
};
function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out); else out[key] = v;
  }
  return out;
}
function jsonError(text, e) {
  const m = /position (\d+)/.exec(e.message);
  if (!m) return e.message;
  const pos = +m[1], before = text.slice(0, pos), line = before.split('\n').length, col = pos - before.lastIndexOf('\n');
  return `${e.message} (line ${line}, column ${col})`;
}
const parseJSON = text => { try { return JSON.parse(text); } catch (e) { throw new Error('Invalid JSON: ' + jsonError(text, e)); } };
const sortKeys = v => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;

// ---------- case helpers ----------
const words = s => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-./]+/g, ' ').trim().split(/\s+/).filter(Boolean);
const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
const CASES = {
  upper: s => s.toUpperCase(), lower: s => s.toLowerCase(),
  title: s => s.replace(/\w\S*/g, cap),
  sentence: s => s.toLowerCase().replace(/(^\s*\w|[.!?]\s+\w)/g, m => m.toUpperCase()),
  camel: s => words(s).map((w, i) => i ? cap(w) : w.toLowerCase()).join(''),
  pascal: s => words(s).map(cap).join(''),
  snake: s => words(s).map(w => w.toLowerCase()).join('_'),
  kebab: s => words(s).map(w => w.toLowerCase()).join('-'),
  constant: s => words(s).map(w => w.toUpperCase()).join('_'),
};
const b64enc = s => { const b = new TextEncoder().encode(s); let bin = ''; for (const x of b) bin += String.fromCharCode(x); return btoa(bin); };
const b64dec = s => { const clean = s.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''); const pad = clean + '='.repeat((4 - clean.length % 4) % 4); const bin = atob(pad); return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))); };
const UNITS = {
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254 },
  mass: { kg: 1, g: 0.001, mg: 1e-6, lb: 0.45359237, oz: 0.028349523125, t: 1000 },
  data: { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4, bit: 1 / 8 },
  time: { s: 1, ms: 0.001, min: 60, h: 3600, day: 86400, week: 604800 },
};
const toC = { C: v => v, F: v => (v - 32) * 5 / 9, K: v => v - 273.15 }, fromC = { C: v => v, F: v => v * 9 / 5 + 32, K: v => v + 273.15 };
const num = n => +(+n).toPrecision(12);

function hexToRgb(h) { h = h.replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); const n = parseInt(h, 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function rgbToHsl(r, g, b) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2; if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; } return [Math.round(h), Math.round(s * 100), Math.round(l * 100)]; }
function hslToRgb(h, s, l) { s /= 100; l /= 100; const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return [f(0), f(8), f(4)].map(x => Math.round(x * 255)); }

function cronField(f, unit, names) {
  if (f === '*') return `every ${unit}`;
  if (/^\*\/\d+$/.test(f)) return `every ${f.slice(2)} ${unit}s`;
  const show = v => names ? (names[+v] ?? v) : v;
  return `${unit} ${f.split(',').map(p => p.includes('-') ? p.split('-').map(show).join(' through ') : show(p)).join(', ')}`;
}
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MON = [, 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LOREM = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum'.split(' ');

function randInt(max) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % max; }

export const TEXT_TOOLS = [
  // ---------------- DATA ----------------
  { id: 'json-format', name: 'JSON Formatter', cat: 'data', desc: 'Pretty-print and validate JSON with your choice of indentation.', tags: 'beautify pretty json validate',
    options: [opt('indent', 'Indent', 'select', '2', { choices: [['2', '2 spaces'], ['4', '4 spaces'], ['tab', 'Tab']] }), opt('sort', 'Sort keys', 'checkbox', false)],
    sample: '{"name":"Toolnest","tools":["json","pdf"],"local":true}',
    run: (s, o) => { let v = parseJSON(s); if (o.sort) v = sortKeys(v); return JSON.stringify(v, null, o.indent === 'tab' ? '\t' : +o.indent); } },
  { id: 'json-minify', name: 'JSON Minify', cat: 'data', desc: 'Strip whitespace from JSON to make it compact.', tags: 'compress json',
    run: s => JSON.stringify(parseJSON(s)) },
  { id: 'json-validate', name: 'JSON Validator', cat: 'data', desc: 'Check whether text is valid JSON and pinpoint the error line and column.', tags: 'lint check json error',
    run: s => { try { const v = JSON.parse(s); const type = Array.isArray(v) ? `array of ${v.length} items` : v === null ? 'null' : typeof v === 'object' ? `object with ${Object.keys(v).length} keys` : typeof v; return `✓ Valid JSON — ${type}`; } catch (e) { return `✗ ${jsonError(s, e)}`; } } },
  { id: 'json-to-csv', name: 'JSON to CSV', cat: 'data', desc: 'Convert an array of JSON objects into CSV, flattening nested fields.', tags: 'excel spreadsheet export',
    options: [opt('delim', 'Delimiter', 'select', ',', { choices: [[',', 'Comma'], [';', 'Semicolon'], ['\t', 'Tab']] })],
    sample: '[{"name":"Ada","langs":{"main":"Python"}},{"name":"Linus","langs":{"main":"C"}}]',
    run: (s, o) => { let v = parseJSON(s); if (!Array.isArray(v)) v = [v]; const rows = v.map(r => r && typeof r === 'object' ? flatten(r) : { value: r }); const cols = [...new Set(rows.flatMap(Object.keys))]; const d = o.delim || ','; return [cols.map(c => csvCell(c, d)).join(d), ...rows.map(r => cols.map(c => csvCell(r[c], d)).join(d))].join('\n'); } },
  { id: 'csv-to-json', name: 'CSV to JSON', cat: 'data', desc: 'Turn CSV with a header row into a JSON array of objects.', tags: 'spreadsheet import excel',
    options: [opt('delim', 'Delimiter', 'select', 'auto', { choices: [['auto', 'Detect'], [',', 'Comma'], [';', 'Semicolon'], ['\t', 'Tab']] }), opt('numbers', 'Convert numbers', 'checkbox', true)],
    sample: 'name,age,city\nAda,36,London\n"Hopper, Grace",85,New York',
    run: (s, o) => { const first = s.split('\n')[0]; const d = o.delim === 'auto' || !o.delim ? (['\t', ';', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0]) : o.delim; const [head, ...rows] = parseCSV(s.trim(), d); if (!head) return '[]'; return JSON.stringify(rows.map(r => Object.fromEntries(head.map((h, i) => { const c = r[i] ?? ''; return [h, o.numbers && c.trim() !== '' && !isNaN(c) ? +c : c]; }))), null, 2); } },
  { id: 'yaml-to-json', name: 'YAML to JSON', cat: 'data', desc: 'Convert YAML documents to JSON.', tags: 'yml config kubernetes',
    sample: 'name: toolnest\nfeatures:\n  - offline\n  - agent', run: s => JSON.stringify(yaml.load(s), null, 2) },
  { id: 'json-to-yaml', name: 'JSON to YAML', cat: 'data', desc: 'Convert JSON to readable YAML.', tags: 'yml config',
    run: s => yaml.dump(parseJSON(s), { lineWidth: 120 }) },
  { id: 'json-path', name: 'JSON Path Lookup', cat: 'data', desc: 'Pull a value out of JSON with a dot path such as users.0.name.', tags: 'query extract jq',
    options: [opt('path', 'Path', 'text', 'tools.0')], sample: '{"tools":["json","pdf"]}',
    run: (s, o) => { let v = parseJSON(s); for (const k of String(o.path || '').split('.').filter(Boolean)) { if (v == null) break; v = v[k]; } return v === undefined ? '(not found)' : typeof v === 'string' ? v : JSON.stringify(v, null, 2); } },
  { id: 'query-to-json', name: 'Query String ↔ JSON', cat: 'data', desc: 'Convert a URL query string to JSON, or a flat JSON object back to a query string.', tags: 'url params',
    sample: 'https://example.com/?q=chrome+tools&page=2&tag=a&tag=b',
    run: s => { const t = s.trim(); if (t.startsWith('{')) return new URLSearchParams(Object.entries(parseJSON(t)).flatMap(([k, v]) => Array.isArray(v) ? v.map(x => [k, x]) : [[k, v]])).toString(); const qs = t.includes('?') ? t.slice(t.indexOf('?') + 1) : t; const out = {}; for (const [k, v] of new URLSearchParams(qs.split('#')[0])) out[k] = k in out ? [].concat(out[k], v) : v; return JSON.stringify(out, null, 2); } },
  { id: 'mcp-validate', name: 'MCP Config Validator', cat: 'dev', desc: 'Check an MCP client config (mcpServers) for missing commands, bad URLs and wrong field types.', tags: 'model context protocol claude agent config',
    sample: '{"mcpServers":{"files":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/tmp"]},"remote":{"url":"https://example.com/mcp"}}}',
    run: s => { const v = parseJSON(s); const servers = v.mcpServers ?? v.servers ?? v.mcp?.servers; if (!servers || typeof servers !== 'object') return '✗ No "mcpServers" object found at the top level.'; const out = []; let bad = 0;
      for (const [name, c] of Object.entries(servers)) { const p = []; if (!c || typeof c !== 'object') { p.push('entry must be an object'); }
        else { if (!c.command && !c.url) p.push('needs either "command" (stdio) or "url" (HTTP)'); if (c.command && typeof c.command !== 'string') p.push('"command" must be a string'); if (c.args && !Array.isArray(c.args)) p.push('"args" must be an array of strings'); if (Array.isArray(c.args) && c.args.some(a => typeof a !== 'string')) p.push('every arg must be a string');
          if (c.env && (typeof c.env !== 'object' || Array.isArray(c.env))) p.push('"env" must be an object of strings'); if (c.env && Object.values(c.env).some(x => typeof x !== 'string')) p.push('env values must be strings');
          if (c.url) { try { const u = new URL(c.url); if (!/^https?:$/.test(u.protocol)) p.push('url must be http(s)'); if (u.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) p.push('warning: remote server over plain http'); } catch { p.push('"url" is not a valid URL'); } }
          if (c.env && Object.entries(c.env).some(([k, x]) => /key|token|secret/i.test(k) && x && !/^\$\{/.test(x))) p.push('warning: secret value stored inline — prefer an env reference'); }
        if (p.some(x => !x.startsWith('warning'))) bad++; out.push(`${p.length ? (p.some(x => !x.startsWith('warning')) ? '✗' : '⚠') : '✓'} ${name}${p.length ? ': ' + p.join('; ') : ' looks good'}`); }
      return `${bad ? `✗ ${bad} of ${out.length} servers have errors` : `✓ All ${out.length} servers valid`}\n\n${out.join('\n')}`; } },

  // ---------------- DEVELOPER ----------------
  { id: 'jwt-decode', name: 'JWT Decoder', cat: 'dev', desc: 'Decode a JSON Web Token header and payload and show when it expires. Nothing is verified or sent anywhere.', tags: 'token auth bearer oauth',
    sample: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFkYSIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjoxOTAwMDAwMDAwfQ.signature',
    run: s => { const parts = s.trim().replace(/^Bearer\s+/i, '').split('.'); if (parts.length < 2) throw new Error('A JWT has three dot-separated parts.'); const header = JSON.parse(b64dec(parts[0])), payload = JSON.parse(b64dec(parts[1])); const notes = []; const fmt = t => new Date(t * 1000).toISOString();
      if (payload.iat) notes.push(`Issued:  ${fmt(payload.iat)}`); if (payload.nbf) notes.push(`Valid from: ${fmt(payload.nbf)}`); if (payload.exp) notes.push(`Expires: ${fmt(payload.exp)} (${payload.exp * 1000 < Date.now() ? 'EXPIRED' : 'still valid'})`);
      return `HEADER\n${JSON.stringify(header, null, 2)}\n\nPAYLOAD\n${JSON.stringify(payload, null, 2)}${notes.length ? '\n\n' + notes.join('\n') : ''}\n\nSignature not verified.`; } },
  { id: 'base64-encode', name: 'Base64 Encode', cat: 'dev', desc: 'Encode text (UTF-8) as Base64.', tags: 'b64 encode', options: [opt('url', 'URL-safe', 'checkbox', false)],
    run: (s, o) => { const r = b64enc(s); return o.url ? r.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : r; } },
  { id: 'base64-decode', name: 'Base64 Decode', cat: 'dev', desc: 'Decode Base64 or Base64URL back to text.', tags: 'b64 decode', run: s => b64dec(s) },
  { id: 'url-encode', name: 'URL Encode / Decode', cat: 'dev', desc: 'Percent-encode text for URLs, or decode it.', tags: 'percent encoding uri',
    options: [opt('mode', 'Mode', 'select', 'encode', { choices: ['encode', 'decode'] })], run: (s, o) => o.mode === 'decode' ? decodeURIComponent(s.replace(/\+/g, ' ')) : encodeURIComponent(s) },
  { id: 'html-entities', name: 'HTML Escape / Unescape', cat: 'dev', desc: 'Escape <, >, & and quotes for HTML, or turn entities back into characters.', tags: 'entities xss',
    options: [opt('mode', 'Mode', 'select', 'escape', { choices: ['escape', 'unescape'] })],
    run: (s, o) => o.mode === 'unescape' ? s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' })[e.toLowerCase()] ?? (e[1].toLowerCase() === 'x' ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(+e.slice(1)))) : s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]) },
  { id: 'hash', name: 'Hash Generator', cat: 'dev', desc: 'Compute MD5, SHA-1, SHA-256 or SHA-512 of text.', tags: 'checksum digest md5 sha256',
    options: [opt('algo', 'Algorithm', 'select', 'all', { choices: [['all', 'All'], 'MD5', 'SHA-1', 'SHA-256', 'SHA-512'] })],
    run: async (s, o) => { const data = new TextEncoder().encode(s); const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); const algos = o.algo && o.algo !== 'all' ? [o.algo] : ['MD5', 'SHA-1', 'SHA-256', 'SHA-512']; const out = []; for (const a of algos) out.push(`${a.padEnd(8)} ${a === 'MD5' ? md5(data) : hex(await crypto.subtle.digest(a, data))}`); return algos.length === 1 ? out[0].split(/\s+/)[1] : out.join('\n'); } },
  { id: 'uuid', name: 'UUID Generator', cat: 'dev', desc: 'Generate random version-4 UUIDs.', tags: 'guid id random', input: false,
    options: [opt('count', 'How many', 'number', 5, { min: 1, max: 500 }), opt('upper', 'Uppercase', 'checkbox', false)],
    run: (_, o) => Array.from({ length: Math.min(500, Math.max(1, +o.count || 1)) }, () => o.upper ? crypto.randomUUID().toUpperCase() : crypto.randomUUID()).join('\n') },
  { id: 'timestamp', name: 'Timestamp Converter', cat: 'dev', desc: 'Convert Unix seconds or milliseconds to dates, or a date to a Unix timestamp. Leave empty for now.', tags: 'epoch unix date time iso',
    run: s => { const t = s.trim(); let d; if (!t) d = new Date(); else if (/^-?\d+(\.\d+)?$/.test(t)) d = new Date(+t * (t.replace('-', '').split('.')[0].length > 11 ? 1 : 1000)); else d = new Date(t); if (isNaN(d)) throw new Error('Could not read that as a date or timestamp.');
      return [`Unix (s):   ${Math.floor(d / 1000)}`, `Unix (ms):  ${+d}`, `ISO 8601:   ${d.toISOString()}`, `UTC:        ${d.toUTCString()}`, `Local:      ${d.toString()}`, `Relative:   ${rel(d)}`].join('\n'); } },
  { id: 'regex-test', name: 'Regex Tester', cat: 'dev', desc: 'Test a regular expression against text and list every match with its groups.', tags: 'regexp pattern match',
    options: [opt('pattern', 'Pattern', 'text', '\\b\\w+@\\w+\\.\\w+\\b'), opt('flags', 'Flags', 'text', 'gi')], sample: 'Contact ada@example.com or grace@navy.mil',
    run: (s, o) => { const re = new RegExp(o.pattern, (o.flags || '').includes('g') ? o.flags : (o.flags || '') + 'g'); const out = []; for (const m of s.matchAll(re)) { out.push(`#${out.length + 1} at ${m.index}: ${JSON.stringify(m[0])}${m.length > 1 ? '  groups: ' + JSON.stringify(m.slice(1)) : ''}`); if (out.length >= 500) break; } return out.length ? `${out.length} match${out.length > 1 ? 'es' : ''}\n\n${out.join('\n')}` : 'No matches.'; } },
  { id: 'number-base', name: 'Number Base Converter', cat: 'dev', desc: 'Convert numbers between binary, octal, decimal and hex (0x, 0b, 0o prefixes understood).', tags: 'binary hex octal radix',
    sample: '255', run: s => { const t = s.trim().toLowerCase().replace(/_/g, ''); let n; if (/^0x[0-9a-f]+$/.test(t)) n = BigInt(t); else if (/^0b[01]+$/.test(t)) n = BigInt(t); else if (/^0o[0-7]+$/.test(t)) n = BigInt(t); else if (/^-?\d+$/.test(t)) n = BigInt(t); else throw new Error('Enter an integer, e.g. 255, 0xff, 0b1010.'); return `Decimal: ${n}\nHex:     0x${n.toString(16)}\nOctal:   0o${n.toString(8)}\nBinary:  0b${n.toString(2)}`; } },
  { id: 'color-convert', name: 'Color Converter', cat: 'dev', desc: 'Convert between HEX, RGB and HSL color formats.', tags: 'css hex rgb hsl palette',
    sample: '#3b82f6', run: s => { const t = s.trim().toLowerCase(); let rgb; let m;
      if ((m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(t))) rgb = hexToRgb(m[1]); else if ((m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(t))) rgb = m.slice(1, 4).map(Number); else if ((m = /hsla?\(\s*(\d+)[ ,]+(\d+)%?[ ,]+(\d+)%?/.exec(t))) rgb = hslToRgb(+m[1], +m[2], +m[3]); else throw new Error('Try #3b82f6, rgb(59,130,246) or hsl(217,91%,60%).');
      const [h, s2, l] = rgbToHsl(...rgb); return `HEX: #${rgb.map(x => x.toString(16).padStart(2, '0')).join('')}\nRGB: rgb(${rgb.join(', ')})\nHSL: hsl(${h}, ${s2}%, ${l}%)`; } },
  { id: 'cron-explain', name: 'Cron Explainer', cat: 'dev', desc: 'Describe a 5-field cron expression in plain English.', tags: 'schedule crontab',
    sample: '*/15 9-17 * * 1-5', run: s => { const f = s.trim().split(/\s+/); if (f.length !== 5) throw new Error('Use 5 fields: minute hour day-of-month month day-of-week.'); const [mi, h, dom, mo, dw] = f; return ['Runs at:', `• ${cronField(mi, 'minute')}`, `• ${cronField(h, 'hour')}`, `• ${dom === '*' ? 'any day of the month' : cronField(dom, 'day-of-month')}`, `• ${mo === '*' ? 'every month' : cronField(mo, 'month', MON)}`, `• ${dw === '*' ? 'any weekday' : cronField(dw, 'weekday', DOW)}`].join('\n'); } },
  { id: 'password', name: 'Password Generator', cat: 'dev', desc: 'Generate strong random passwords using the browser’s secure random source.', tags: 'secure random passphrase', input: false,
    options: [opt('length', 'Length', 'number', 20, { min: 6, max: 128 }), opt('count', 'How many', 'number', 5, { min: 1, max: 50 }), opt('symbols', 'Symbols', 'checkbox', true), opt('ambiguous', 'Avoid look-alikes (l, 1, O, 0)', 'checkbox', true)],
    run: (_, o) => { let set = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' + (o.symbols ? '!@#$%^&*()-_=+[]{};:,.?' : ''); if (o.ambiguous) set = set.replace(/[lI1O0]/g, ''); const len = Math.min(128, Math.max(6, +o.length || 20)); return Array.from({ length: Math.min(50, Math.max(1, +o.count || 1)) }, () => Array.from({ length: len }, () => set[randInt(set.length)]).join('')).join('\n'); } },
  { id: 'token-count', name: 'AI Token Estimator', cat: 'dev', desc: 'Estimate how many LLM tokens a prompt uses (heuristic, about ±15% for English).', tags: 'llm gpt claude prompt tokens context',
    run: s => { const chars = s.length, wordsN = (s.match(/\S+/g) || []).length; const est = Math.round(Math.max(chars / 4, wordsN * 1.33)); return `≈ ${est.toLocaleString()} tokens\n\nCharacters: ${chars.toLocaleString()}\nWords: ${wordsN.toLocaleString()}\n\nHeuristic estimate. Exact counts depend on the model's tokenizer.`; } },

  // ---------------- TEXT ----------------
  { id: 'word-count', name: 'Word & Character Counter', cat: 'text', desc: 'Count words, characters, sentences and paragraphs, with reading time.', tags: 'length count essay',
    run: s => { const w = (s.match(/\S+/g) || []).length; return [`Words: ${w}`, `Characters: ${s.length}`, `Characters (no spaces): ${s.replace(/\s/g, '').length}`, `Sentences: ${(s.match(/[^.!?]+[.!?]+/g) || []).length}`, `Paragraphs: ${s.split(/\n\s*\n/).filter(p => p.trim()).length}`, `Lines: ${s ? lines(s).length : 0}`, `Reading time: ${Math.max(1, Math.round(w / 230))} min`, `Speaking time: ${Math.max(1, Math.round(w / 140))} min`].join('\n'); } },
  { id: 'case-convert', name: 'Case Converter', cat: 'text', desc: 'Convert text to UPPER, lower, Title, Sentence, camelCase, snake_case, kebab-case and more.', tags: 'uppercase lowercase camel snake',
    options: [opt('to', 'Convert to', 'select', 'title', { choices: Object.keys(CASES) })], run: (s, o) => CASES[o.to || 'title'](s) },
  { id: 'slugify', name: 'Slug Generator', cat: 'text', desc: 'Make a clean URL slug from a title.', tags: 'url seo permalink',
    sample: 'Ten Tips: Café Productivity & Focus!', run: s => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') },
  { id: 'dedupe-lines', name: 'Remove Duplicate Lines', cat: 'text', desc: 'Delete repeated lines, keeping the first occurrence.', tags: 'unique distinct',
    options: [opt('ci', 'Ignore case', 'checkbox', false), opt('trim', 'Ignore surrounding spaces', 'checkbox', true)],
    run: (s, o) => { const seen = new Set(); return lines(s).filter(l => { let k = o.trim ? l.trim() : l; if (o.ci) k = k.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).join('\n'); } },
  { id: 'sort-lines', name: 'Sort Lines', cat: 'text', desc: 'Sort lines alphabetically, numerically, by length, reverse or shuffle.', tags: 'order alphabetize shuffle',
    options: [opt('by', 'Sort by', 'select', 'alpha', { choices: [['alpha', 'A → Z'], ['alpha-desc', 'Z → A'], ['num', 'Number'], ['length', 'Length'], ['reverse', 'Reverse order'], ['shuffle', 'Shuffle']] })],
    run: (s, o) => { const L = lines(s); const c = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); switch (o.by) { case 'alpha-desc': return L.sort((a, b) => c.compare(b, a)).join('\n'); case 'num': return L.sort((a, b) => parseFloat(a) - parseFloat(b)).join('\n'); case 'length': return L.sort((a, b) => a.length - b.length).join('\n'); case 'reverse': return L.reverse().join('\n'); case 'shuffle': for (let i = L.length - 1; i > 0; i--) { const j = randInt(i + 1); [L[i], L[j]] = [L[j], L[i]]; } return L.join('\n'); default: return L.sort(c.compare).join('\n'); } } },
  { id: 'clean-text', name: 'Clean Up Whitespace', cat: 'text', desc: 'Trim lines, collapse repeated spaces, remove blank lines and fix smart quotes.', tags: 'tidy spaces trim',
    options: [opt('blank', 'Remove blank lines', 'checkbox', true), opt('quotes', 'Straighten smart quotes', 'checkbox', false), opt('join', 'Join into one paragraph', 'checkbox', false)],
    run: (s, o) => { let L = lines(s).map(l => l.replace(/[ \t\u00a0]+/g, ' ').trim()); if (o.blank) L = L.filter(Boolean); let r = o.join ? L.join(' ').replace(/\s+/g, ' ') : L.join('\n'); if (o.quotes) r = r.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"'); return r; } },
  { id: 'find-replace', name: 'Find & Replace', cat: 'text', desc: 'Replace every occurrence of text or a regular expression.', tags: 'substitute regex',
    options: [opt('find', 'Find', 'text', ''), opt('replace', 'Replace with', 'text', ''), opt('regex', 'Regular expression', 'checkbox', false), opt('ci', 'Ignore case', 'checkbox', false)],
    run: (s, o) => { if (!o.find) return s; const re = o.regex ? new RegExp(o.find, 'g' + (o.ci ? 'i' : '')) : new RegExp(o.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g' + (o.ci ? 'i' : '')); return s.replace(re, o.regex ? o.replace : o.replace.replace(/\$/g, '$$$$')); } },
  { id: 'extract', name: 'Extract Emails, URLs & Numbers', cat: 'text', desc: 'Pull every email address, link, phone number or number out of a block of text.', tags: 'scrape harvest links phone',
    options: [opt('what', 'Extract', 'select', 'emails', { choices: ['emails', 'urls', 'phones', 'numbers', 'hashtags'] }), opt('unique', 'Unique only', 'checkbox', true)],
    sample: 'Mail ada@example.com, see https://example.org/docs or call +1 (555) 010-2030. #local #tools',
    run: (s, o) => { const RX = { emails: /[\w.+-]+@[\w-]+(\.[\w-]+)+/g, urls: /https?:\/\/[^\s<>"')\]]+/g, phones: /\+?\d[\d\s().-]{7,}\d/g, numbers: /-?\d+(?:[.,]\d+)*/g, hashtags: /#[\p{L}\d_]+/gu }; let m = s.match(RX[o.what] || RX.emails) || []; if (o.unique) m = [...new Set(m)]; return m.length ? m.join('\n') : '(nothing found)'; } },
  { id: 'markdown-html', name: 'Markdown to HTML', cat: 'text', desc: 'Convert Markdown to HTML markup.', tags: 'md render',
    sample: '# Hello\n\nThis is **Toolnest**.\n\n- local\n- private', run: s => marked.parse(s) },
  { id: 'html-to-text', name: 'HTML to Plain Text', cat: 'text', desc: 'Strip tags from HTML and keep readable text.', tags: 'strip tags',
    run: s => { const d = new DOMParser().parseFromString(s, 'text/html'); d.querySelectorAll('script,style,noscript').forEach(n => n.remove()); d.querySelectorAll('br,p,div,li,h1,h2,h3,h4,tr').forEach(n => n.append('\n')); return (d.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim(); } },
  { id: 'lorem', name: 'Lorem Ipsum Generator', cat: 'text', desc: 'Generate placeholder paragraphs.', tags: 'placeholder dummy filler', input: false,
    options: [opt('paras', 'Paragraphs', 'number', 3, { min: 1, max: 50 })],
    run: (_, o) => Array.from({ length: Math.min(50, Math.max(1, +o.paras || 1)) }, (x, p) => { const n = 40 + randInt(30); const w = Array.from({ length: n }, (y, i) => (p === 0 && i < 2) ? LOREM[i] : LOREM[randInt(LOREM.length)]); let t = w.join(' '); t = t[0].toUpperCase() + t.slice(1); return t.replace(/(\w+ \w+ \w+ \w+ \w+ \w+ \w+ \w+ \w+ \w+ \w+) /g, (m, a) => randInt(3) ? m : a + '. ') + '.'; }).join('\n\n') },
  { id: 'line-tools', name: 'Line Tools', cat: 'text', desc: 'Add line numbers, prefixes or suffixes, or join lines with a separator.', tags: 'number prefix join wrap',
    options: [opt('op', 'Action', 'select', 'number', { choices: [['number', 'Add line numbers'], ['prefix', 'Add prefix'], ['suffix', 'Add suffix'], ['join', 'Join with separator']] }), opt('text', 'Prefix / suffix / separator', 'text', ', ')],
    run: (s, o) => { const L = lines(s); switch (o.op) { case 'prefix': return L.map(l => o.text + l).join('\n'); case 'suffix': return L.map(l => l + o.text).join('\n'); case 'join': return L.join(o.text); default: { const w = String(L.length).length; return L.map((l, i) => `${String(i + 1).padStart(w)}  ${l}`).join('\n'); } } } },
  { id: 'text-diff', name: 'Text Diff Checker', cat: 'text', desc: 'Compare two texts line by line and show what was added and removed.', tags: 'compare difference changes', twoInputs: ['Original', 'Changed'],
    run: (a, o, b = '') => diffLines(a, b) },

  // ---------------- CALCULATORS ----------------
  { id: 'proportion', name: 'Proportion Solver', cat: 'calc', desc: 'Solve A : B = C : X (rule of three). Enter three numbers, e.g. "4 : 10 = 6 : x".', tags: 'ratio rule of three scale recipe',
    sample: '4 : 10 = 6 : x', run: s => { const parts = s.split(/[:=,\s/]+/).filter(Boolean); if (parts.length !== 4) throw new Error('Write it as A : B = C : X with one x.'); const i = parts.findIndex(p => /^x$/i.test(p)); if (i < 0) throw new Error('Mark the unknown with x.'); const [a, b, c, d] = parts.map(Number); const x = [b * c / d, a * d / c, a * d / b, b * c / a][i]; if (!Number.isFinite(x)) throw new Error('Cannot solve — check for zeros.'); const r = parts.slice(); r[i] = num(x); return `x = ${num(x)}\n\n${r[0]} : ${r[1]} = ${r[2]} : ${r[3]}`; } },
  { id: 'percentage', name: 'Percentage Calculator', cat: 'calc', desc: 'Work out X% of Y, what percent X is of Y, and percentage change.', tags: 'percent discount increase',
    options: [opt('a', 'Value A', 'number', 25), opt('b', 'Value B', 'number', 200)], input: false,
    run: (_, o) => { const a = +o.a, b = +o.b; return [`${a}% of ${b} = ${num(a * b / 100)}`, `${a} is ${num(a / b * 100)}% of ${b}`, `Change from ${a} to ${b} = ${num((b - a) / a * 100)}%`, `${b} + ${a}% = ${num(b * (1 + a / 100))}`, `${b} − ${a}% = ${num(b * (1 - a / 100))}`].join('\n'); } },
  { id: 'unit-convert', name: 'Unit Converter', cat: 'calc', desc: 'Convert length, mass, temperature, data size and time. Example: "5.5 ft to cm".', tags: 'metric imperial convert',
    sample: '5.5 ft to cm', run: s => { const m = /^\s*(-?[\d.]+)\s*([a-zA-Z°]+)\s+(?:to|in)\s+([a-zA-Z°]+)\s*$/.exec(s); if (!m) throw new Error('Write it like "10 km to mi" or "72 F to C".'); const v = +m[1]; let [, , from, to] = m; from = from.replace('°', ''); to = to.replace('°', '');
      if (/^[CFK]$/i.test(from) && /^[CFK]$/i.test(to)) return `${v} °${from.toUpperCase()} = ${num(fromC[to.toUpperCase()](toC[from.toUpperCase()](v)))} °${to.toUpperCase()}`;
      for (const [kind, t] of Object.entries(UNITS)) { const f = Object.keys(t).find(k => k.toLowerCase() === from.toLowerCase()), g = Object.keys(t).find(k => k.toLowerCase() === to.toLowerCase()); if (f && g) return `${v} ${f} = ${num(v * t[f] / t[g])} ${g}   (${kind})`; }
      throw new Error('Unknown or mismatched units. Supported: ' + Object.values(UNITS).map(t => Object.keys(t).join(' ')).join(' | ') + ' | C F K'); } },
  { id: 'date-diff', name: 'Date Difference', cat: 'calc', desc: 'Days, weeks and months between two dates (one per line).', tags: 'days between age countdown',
    sample: '2026-01-01\n2026-12-25', run: s => { const [a, b] = lines(s.trim()).map(x => new Date(x.trim())); if (!a || !b || isNaN(a) || isNaN(b)) throw new Error('Put one date on each line, e.g. 2026-01-01.'); const days = Math.round((b - a) / 864e5); let months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth(); if (b.getDate() < a.getDate()) months--; return `${days} days\n${num(days / 7)} weeks\n≈ ${months} months\n≈ ${num(days / 365.2425)} years\nWorkdays (Mon–Fri): ${workdays(a, b)}`; } },
];

function workdays(a, b) { let n = 0; const s = new Date(Math.min(a, b)), e = new Date(Math.max(a, b)); for (const d = new Date(s); d < e; d.setDate(d.getDate() + 1)) if (d.getDay() % 6) n++; return n; }
function rel(d) { const s = Math.round((d - Date.now()) / 1000), a = Math.abs(s); const [v, u] = a < 60 ? [a, 'second'] : a < 3600 ? [a / 60, 'minute'] : a < 86400 ? [a / 3600, 'hour'] : a < 2592000 ? [a / 86400, 'day'] : a < 31536000 ? [a / 2592000, 'month'] : [a / 31536000, 'year']; return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(Math.round(s < 0 ? -v : v), u); }

// Myers-free LCS diff; fine for a few thousand lines.
export function diffLines(a, b) {
  const A = lines(a), B = lines(b);
  if (A.length * B.length > 4e6) throw new Error('Texts are too long to compare line by line here.');
  const dp = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0, add = 0, del = 0;
  while (i < A.length && j < B.length) { if (A[i] === B[j]) { out.push('  ' + A[i]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push('- ' + A[i++]); del++; } else { out.push('+ ' + B[j++]); add++; } }
  while (i < A.length) { out.push('- ' + A[i++]); del++; } while (j < B.length) { out.push('+ ' + B[j++]); add++; }
  return `${add} added, ${del} removed\n\n${out.join('\n')}`;
}
