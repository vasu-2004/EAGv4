// A minimal ZIP writer. Files are stored as they are: images are already compressed.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Little-endian fields: [size in bytes, value] pairs → bytes. */
function pack(fields) {
  const v = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0))); let at = 0;
  for (const [size, value] of fields) { if (size === 2) v.setUint16(at, value, true); else v.setUint32(at, value, true); at += size; }
  return new Uint8Array(v.buffer);
}

/** files: [{ name, blob }] → a ZIP blob. Names may use any language and "/" for folders. */
export async function makeZip(files, now = new Date()) {
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1, date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const body = [], index = []; let offset = 0, indexSize = 0;
  for (const { name, blob } of files) {
    const path = new TextEncoder().encode(name), crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    // version 2.0, UTF-8 names, stored, time, date, checksum, size packed and unpacked, name length, no extra field
    const shared = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, date], [4, crc], [4, blob.size], [4, blob.size], [2, path.length], [2, 0]];
    const local = pack([[4, 0x04034b50], ...shared]), entry = pack([[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]);
    body.push(local, path, blob); index.push(entry, path);
    offset += local.length + path.length + blob.size; indexSize += entry.length + path.length;
  }
  const end = pack([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, indexSize], [4, offset], [2, 0]]);
  return new Blob([...body, ...index, end], { type: 'application/zip' });
}
