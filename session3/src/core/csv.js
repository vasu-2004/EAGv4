/** Rows of cells → CSV text. Text that a spreadsheet would run as a formula gets a leading apostrophe. */
export const csv = rows => rows.map(r => r.map(c => {
  const s = typeof c === 'string' && /^[=+\-@\t\r]/.test(c) ? `'${c}` : String(c ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(',')).join('\n');
