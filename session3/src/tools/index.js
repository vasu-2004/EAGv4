// Central registry: categories, tools, quick presets and built-in pipelines.
import { TEXT_TOOLS } from './text.js';
import { FILE_TOOLS } from './files.js';
import { CUSTOM_TOOLS } from './custom.js';

export const CATEGORIES = [
  { id: 'images', name: 'Images', color: '#3b82f6' },
  { id: 'pdf', name: 'PDF', color: '#ef4444' },
  { id: 'data', name: 'Data', color: '#22c55e' },
  { id: 'dev', name: 'Developer', color: '#a855f7' },
  { id: 'text', name: 'Text', color: '#eab308' },
  { id: 'calc', name: 'Calculators', color: '#f97316' },
  { id: 'page', name: 'Page tools', color: '#14b8a6' },
];
const kind = t => t.render ? 'custom' : t.process ? 'file' : 'text';
export const TOOLS = [...FILE_TOOLS, ...TEXT_TOOLS, ...CUSTOM_TOOLS].map(t => ({ ...t, kind: kind(t) }));
export const byId = Object.fromEntries(TOOLS.map(t => [t.id, t]));
export const catOf = id => CATEGORIES.find(c => c.id === id);

export function defaults(tool) { return Object.fromEntries((tool.options || []).map(o => [o.key, o.default])); }

export function search(q, list = TOOLS) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return list;
  return list.map(t => {
    const hay = { name: t.name.toLowerCase(), tags: `${t.tags || ''} ${t.id}`.toLowerCase(), desc: t.desc.toLowerCase(), cat: catOf(t.cat)?.name.toLowerCase() || '' };
    let s = 0;
    for (const w of terms) {
      if (hay.name.startsWith(w)) s += 6; else if (hay.name.includes(w)) s += 4;
      else if (hay.tags.includes(w)) s += 3; else if (hay.cat.includes(w)) s += 2; else if (hay.desc.includes(w)) s += 1; else return null;
    }
    return [s, t];
  }).filter(Boolean).sort((a, b) => b[0] - a[0]).map(x => x[1]);
}

// One-click tasks: a tool with preset options.
export const PRESETS = [
  { label: 'Compress PDF to 2 MB', tool: 'pdf-compress', options: { targetMB: 2, level: 'medium' } },
  { label: 'JPG to PNG', tool: 'image-convert', options: { format: 'png' } },
  { label: 'PNG to JPG', tool: 'image-convert', options: { format: 'jpg' } },
  { label: 'WebP to JPG', tool: 'image-convert', options: { format: 'jpg' } },
  { label: 'Image under 100 KB', tool: 'image-compress', options: { format: 'jpg', maxKB: 100 } },
  { label: 'Instagram square', tool: 'image-crop', options: { aspect: '1:1' } },
  { label: 'US passport 2×2 sheet', tool: 'passport-photo', options: { size: '2x2', sheet: '6x4' } },
  { label: 'PDF to JPG', tool: 'pdf-to-image', options: { format: 'jpg' } },
  { label: 'JSON to CSV', tool: 'json-to-csv' },
  { label: 'Decode JWT', tool: 'jwt-decode' },
];

// Pipelines chain tools of the same kind. File steps feed their file outputs into the next step.
export const PIPELINES = [
  { id: 'web-ready-photos', name: 'Web-ready photos', desc: 'Remove metadata → resize to 1600 px → compress to WebP under 300 KB.', kind: 'file', accept: 'image/*,.heic,.heif', multiple: true,
    steps: [{ tool: 'strip-metadata' }, { tool: 'image-resize', options: { width: 1600, format: 'keep' } }, { tool: 'image-compress', options: { format: 'webp', quality: 0.8, maxKB: 300 } }] },
  { id: 'scan-to-email', name: 'Scans → email-ready PDF', desc: 'Images to one A4 PDF → compress under 2 MB → add page numbers.', kind: 'file', accept: 'image/*,.heic,.heif', multiple: true, firstAll: true,
    steps: [{ tool: 'image-to-pdf', options: { pageSize: 'A4', margin: 18 } }, { tool: 'pdf-compress', options: { level: 'medium', targetMB: 2 } }, { tool: 'pdf-page-numbers', options: { position: 'bottom-center' } }] },
  { id: 'clean-list', name: 'Clean a messy list', desc: 'Tidy whitespace → remove duplicates → sort A–Z.', kind: 'text',
    steps: [{ tool: 'clean-text', options: { blank: true } }, { tool: 'dedupe-lines', options: { ci: true, trim: true } }, { tool: 'sort-lines', options: { by: 'alpha' } }] },
  { id: 'csv-to-yaml', name: 'CSV → YAML config', desc: 'Parse CSV to JSON → convert to YAML.', kind: 'text',
    steps: [{ tool: 'csv-to-json' }, { tool: 'json-to-yaml' }] },
];

export async function runTextTool(tool, input, opts = {}, input2) {
  const o = { ...defaults(tool), ...opts };
  // Nothing typed yet: show nothing rather than a parse error.
  if (tool.input !== false && !String(input ?? '').trim() && !(tool.twoInputs && String(input2 ?? '').trim())) return '';
  return String(await tool.run(input ?? '', o, input2));
}
export async function runFileTool(tool, files, opts = {}, ctx) {
  return tool.process(files, { ...defaults(tool), ...opts }, ctx);
}
export async function runPipeline(p, input, onStep) {
  let cur = input;
  for (const [i, step] of p.steps.entries()) {
    const tool = byId[step.tool]; onStep?.(i, tool);
    if (p.kind === 'text') cur = await runTextTool(tool, cur, step.options);
    else {
      const results = await runFileTool(tool, cur, step.options);
      const files = results.filter(r => r.blob).map(r => new File([r.blob], r.name, { type: r.blob.type }));
      if (!files.length) throw new Error(`${tool.name} produced no files.`);
      cur = files;
    }
  }
  return cur;
}
