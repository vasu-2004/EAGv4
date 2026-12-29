// Finds work that repeats, by rules only: addresses that differ only by a number or date, and steps done the same way for item after item.
const DATE = /\d{4}([-_/.]?)\d{2}\1\d{2}/;
const gcd = (a, b) => b ? gcd(b, a % b) : a;

/** Addresses → the clearest series: { pattern, from, to, step, count, missing, urls, near } or null when nothing is clear. */
export function findSeries(list, min = 3) {
  const urls = [...new Set(list.map(u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href.split('#')[0] : ''; } catch { return ''; } }).filter(Boolean))], groups = new Map();
  for (const u of urls) {
    const head = u.match(/^https?:\/\/[^/]+/)[0].length, rest = u.slice(head), put = (at, text, value, kind) => {
      const pattern = u.slice(0, head) + rest.slice(0, at) + '{n}' + rest.slice(at + text.length), key = `${kind} ${pattern}`;
      if (!groups.has(key)) groups.set(key, { pattern, kind, all: new Map() }); groups.get(key).all.set(value, { text, u });
    };
    const d = rest.match(DATE);
    if (d) { const [y, m, day] = d[0].replace(/\D/g, '').match(/(\d{4})(\d{2})(\d{2})/).slice(1).map(Number), t = Date.UTC(y, m - 1, day) / 864e5; if (y > 1900 && y < 2200 && m >= 1 && m <= 12 && day >= 1 && day <= 31) { put(d.index, d[0], t, 'date'); continue; } }
    for (const m of rest.matchAll(/\d+/g)) if (m[0].length <= 9) put(m.index, m[0], +m[0], 'number');
  }
  let best = null;
  for (const g of groups.values()) {
    const v = [...g.all.keys()].sort((a, b) => a - b); if (v.length < min) continue;
    const step = v.slice(1).map((x, i) => x - v[i]).reduce(gcd), places = (v.at(-1) - v[0]) / step + 1;
    if (v.length / places < 0.6) continue; // scattered numbers are ids, not a series
    if (g.kind === 'number' && new Set(v.map(x => g.all.get(x).text.length)).size > 1 && v.some(x => /^0/.test(g.all.get(x).text)) && new Set(v.filter(x => /^0/.test(g.all.get(x).text)).map(x => g.all.get(x).text.length)).size > 1) continue; // mixed ways of writing the number
    if (!best || v.length > best.v.length) best = { g, v, step, places };
  }
  if (!best) return null;
  const { g, v, step } = best, name = x => g.all.get(x)?.text, wide = name(v[0]).length, zero = v.some(x => /^0\d/.test(name(x)));
  const write = x => g.kind === 'number' ? (zero ? String(x).padStart(wide, '0') : String(x)) : new Date(x * 864e5).toISOString().slice(0, 10).replace(/-/g, name(v[0]).match(DATE)[1]);
  const missing = []; for (let x = v[0]; x < v.at(-1) && missing.length < 20; x += step) if (!g.all.has(x)) missing.push(write(x));
  const inside = new Set([...g.all.values()].map(x => x.u)), folder = g.pattern.slice(0, g.pattern.indexOf('{n}')).replace(/[^/]*$/, ''), end = g.pattern.match(/\.[a-z]+$/i)?.[0] || '';
  const near = urls.filter(u => !inside.has(u) && u.startsWith(folder) && !u.slice(folder.length).includes('/') && u.length > folder.length && (!end || u.split('?')[0].endsWith(end)));
  return { pattern: g.pattern, from: name(v[0]), to: name(v.at(-1)), step, count: v.length, missing, urls: v.map(x => g.all.get(x).u), near: near.length <= 10 ? near : [] };
}

/** The series as one line for the agent. */
export const describeSeries = s => `Addresses here follow a pattern: ${s.pattern} with {n} from ${s.from} to ${s.to}${s.step > 1 ? ` in steps of ${s.step}` : ''} (${s.count} found${s.missing.length ? `, not listed: ${s.missing.join(', ')}` : ''}).${s.near.length ? ` In the same place but outside the pattern: ${s.near.join(' , ')}` : ''}`;
export const PROGRAM_HINT = 'If the user’s request needs the same steps on several of these, do one with normal tools, then write one run_program for all the others.';

const HEAVY = new Set(['open_tab', 'read_page', 'save_page_as_markdown', 'capture_page_images', 'save_to_downloads', 'save_text_file', 'run_text_tool', 'run_file_tool', 'page_metadata', 'page_links']);
/** The newest steps repeat what was done just before for another item → the tool names of one round, or null. */
export function repeatedWork(steps) {
  const all = steps.filter(s => s.name !== 'update_tasks');
  for (let k = 2; k <= 8 && 2 * k <= all.length; k++) {
    const a = all.slice(-2 * k, -k), b = all.slice(-k), names = b.map(s => s.name);
    if (names.join() !== a.map(s => s.name).join() || !names.every(n => HEAVY.has(n)) || new Set(names).size < 2) continue;
    if (names.includes('open_tab') && names[0] !== 'open_tab') continue; // wait for the end of a round
    if (b.some(s => s.state === 'failed') || JSON.stringify(a.map(s => s.input)) === JSON.stringify(b.map(s => s.input))) continue;
    return names;
  }
  return null;
}
