// A form that takes a small text file (a licence file, a usage export): either pasted into a text box or chosen as a
// file (multipart). Multipart forms are checked for the CSRF token here, after reading (the core checks the others).
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseMultipart, dropTemp } from '@ooa-portals/portal-core/files.mjs';

/** { fields, text, problems }. text: the file's content, or the text box `field`. csrf: false when the token is wrong. */
export async function readTextForm(req, { field = 'text', allowed = ['lic', 'json', 'txt'], maxBytes = 512 * 1024 } = {}) {
  const ctx = req.ctx;
  if (!req.is('multipart/form-data')) return { fields: req.body ?? {}, text: String(req.body?.[field] ?? ''), problems: [], csrf: true };
  const { fields, files, problems } = await parseMultipart(req, { tmpDir: path.join(ctx.S.config.dataDir, 'tmp'), maxBytes, maxFiles: 1, allowed: new Set(allowed) });
  try {
    if (!ctx.checkCsrf(fields._csrf)) return { fields, text: '', problems: ['The form expired. Open the page again.'], csrf: false };
    const text = files.length ? (await readFile(files[0].tmp)).toString('utf8') : String(fields[field] ?? '');
    return { fields, text, problems, csrf: true };
  } finally { await dropTemp(files); }
}
