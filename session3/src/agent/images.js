// Capture the images on a page, with the captions the page gives them, as one ZIP. Used by the agent and the workspace.
import { runInTab, dataURLToBlob } from '../shared/browser.js';
import { pageImages, loadLazyImages, fetchInPage } from '../shared/pagefns.js';
import { makeZip } from '../core/zip.js';
import { csv } from '../core/csv.js';
import { fetchOne, safeName } from './downloads.js';

export const MAX_IMAGES = 200;
const MAX_TOTAL = 200 * 1048576, MAX_ONE = 50 * 1048576;
const EXT = { jpeg: 'jpg', pjpeg: 'jpg', 'svg+xml': 'svg', 'x-icon': 'ico', 'vnd.microsoft.icon': 'ico' };

/** The page's images in order. Ones known to be smaller than minSize both ways are only counted. */
export async function findImages(tab, minSize = 0) {
  await runInTab(tab.id, loadLazyImages);
  const all = await runInTab(tab.id, pageImages) || [];
  const images = all.filter(i => !i.width || !i.height || Math.max(i.width, i.height) >= minSize); // size unknown: keep it
  return { images, small: all.length - images.length };
}

/** The file extension for an image, or null if this is not one. Some servers send images without a proper type. */
export async function imageExt(blob) {
  const type = blob.type.match(/^image\/([\w.+-]+)/i)?.[1].toLowerCase();
  if (type) return EXT[type] || type.replace(/[^a-z0-9]/g, '');
  if (blob.type && !/octet-stream/i.test(blob.type)) return null;
  const head = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  return head.startsWith('\x89PNG') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpg' : head.startsWith('GIF8') ? 'gif' : /^RIFF[^]{4}WEBP/.test(head) ? 'webp' : null;
}

async function getImage(src, tab) {
  const checked = async blob => { const ext = await imageExt(blob); if (!ext) throw new Error('the site did not send an image'); return { blob, ext }; };
  if (src.startsWith('data:')) return checked(await dataURLToBlob(src));
  let first;
  if (/^https?:/.test(src)) try { return await checked((await fetchOne(src, tab)).blob); } catch (e) { first = e; if (new URL(src).origin === new URL(tab.url).origin) throw e; }
  // Images often live on another domain. The page itself may be allowed to read them when the extension is not.
  const r = await runInTab(tab.id, fetchInPage, [src, MAX_ONE, 'same-origin']);
  if (!r || r.error) throw first || new Error(r?.error || 'the page closed or moved on');
  return checked(await dataURLToBlob(r.data));
}

/** The page title as a file name. */
export function pageFileName(tab) {
  const clean = String(tab.title || '').replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, '-').replace(/\s+/g, ' ');
  const name = [...clean].slice(0, 100).join('').replace(/^[\s.-]+|[\s.-]+$/g, '');
  let host = ''; try { host = new URL(tab.url).hostname; } catch { /* no address */ }
  return name || host || 'page';
}

export function imageName(src, index, ext) {
  let base = ''; if (/^https?:/.test(src)) { base = new URL(src).pathname.split('/').pop(); try { base = decodeURIComponent(base); } catch { /* keep as is */ } }
  base = safeName([...base.replace(/\.[a-z0-9]{2,5}$/i, '')].slice(0, 60).join('')).trim().replace(/^download$/, 'image');
  return `images/${String(index + 1).padStart(3, '0')}-${base}.${ext}`;
}

/** Fetch the images and pack them with captions.csv. → { name, blob, rows, captured }; blob is null if no image could be fetched. */
export async function captureImages(tab, images) {
  const rows = images.map(i => ({ ...i, file: '', status: `left out: only the first ${MAX_IMAGES} images are captured` }));
  const got = []; let next = 0, total = 0;
  const worker = async () => {
    while (next < Math.min(rows.length, MAX_IMAGES)) {
      const i = next++, row = rows[i];
      if (total >= MAX_TOTAL) { row.status = 'left out: the ZIP reached 200 MB'; continue; }
      try {
        const { blob, ext } = await getImage(row.src, tab);
        if (total + blob.size > MAX_TOTAL) { row.status = 'left out: the ZIP reached 200 MB'; continue; }
        total += blob.size; row.file = imageName(row.src, i, ext); row.status = 'captured'; got[i] = { name: row.file, blob };
      } catch (e) { row.status = `failed: ${e.message}`; }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const files = got.filter(Boolean);
  if (!files.length) return { name: '', blob: null, rows, captured: 0 };
  const table = csv([['file', 'caption', 'caption_source', 'alt', 'width', 'height', 'url', 'status'],
    ...rows.map(r => [r.file, r.caption, r.caption_source, r.alt, r.width || '', r.height || '', r.src.startsWith('data:') ? '(embedded in the page)' : r.src, r.status])]);
  files.push({ name: 'captions.csv', blob: new Blob(['\ufeff' + table], { type: 'text/csv' }) }); // the mark makes Excel read it as UTF-8
  return { name: pageFileName(tab) + '.zip', blob: await makeZip(files), rows, captured: files.length - 1 };
}
