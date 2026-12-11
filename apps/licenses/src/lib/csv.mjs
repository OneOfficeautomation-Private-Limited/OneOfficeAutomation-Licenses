// CSV for every list (plan section 4): spreadsheet-safe (cells starting with = + - @ get a quote), UTF-8 with BOM.
const cell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** cols: [[header, row => value], ...] */
export function toCsv(rows, cols) {
  return `\ufeff${[cols.map(([h]) => cell(h)).join(','), ...rows.map((r) => cols.map(([, f]) => cell(f(r))).join(','))].join('\r\n')}\r\n`;
}
export function sendCsv(res, name, rows, cols) {
  res.set({ 'Content-Disposition': `attachment; filename="${name.replace(/[^a-z0-9_.-]/gi, '-')}.csv"` }).type('text/csv; charset=utf-8').send(toCsv(rows, cols));
}
