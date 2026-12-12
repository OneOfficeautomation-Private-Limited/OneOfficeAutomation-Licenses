// Usage (plan 6.2 module 8, off by default: USAGE=on): customers upload the usage export from Manage > Licenses in the
// product; staff compare the seats in use with the seats licensed. The export is JSON; the seats in use are read from
// the five seat types, at the top or under "in_use", "seats_in_use", "used" or "seats".
import { html, field, select } from '@ooa-portals/portal-core/html.mjs';
import { render, need, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { form, input, button, table, heroSlim, textarea, badge, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { iface, reachOf, sees, customerWhere, mayExport } from '../../lib/iface.mjs';
import { readTextForm } from '../../lib/upload.mjs';
import { wantsCsv, csvLink } from '../../lib/bits.mjs';
import { SEAT_TYPES, SEAT_LABELS, seatsOf, fromJson } from '../../lib/licence.mjs';

/** The seats in use and the licence id from a usage export, or { problem }. */
export function readUsage(text) {
  let j;
  try { j = JSON.parse(String(text).trim()); } catch { return { problem: 'The file is not JSON.' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { problem: 'The file is not a usage export.' };
  const src = [j.in_use, j.seats_in_use, j.used, j.seats, j].find((o) => o && typeof o === 'object' && SEAT_TYPES.some((t) => t in o));
  if (!src) return { problem: 'The file names none of the seat types.' };
  const lid = j.licence ?? j.license ?? j.licence_id ?? j.license_id ?? null;
  return { inUse: seatsOf(src), licence: lid == null ? null : String(lid).slice(0, 40), installId: j.install_id == null ? null : String(j.install_id).slice(0, 100) };
}

export const usageModule = {
  id: 'usage',
  name: 'Seat usage',
  offByDefault: true,
  migrations: [{
    id: '001',
    tables: [tbl('usage_reports', { id: 'id', customer_id: 'ref!', licence_id: 'str:40', install_id: 'str:100', in_use: 'json!', uploaded_by: 'str:254', created_at: 'time!' }, { indexes: [['customer_id'], ['licence_id']] })],
  }],
  permissions: [{ key: 'usage.upload', label: 'Upload usage exports (own customers)', group: 'Licences' }],
  roles: [{ ...R.member, grants: { 'usage.upload': 'all' } }, { code: 'admin', grants: { 'usage.upload': 'all' } }, { ...R.licence_manager, grants: { 'usage.upload': 'all' } }],
  menu: () => [{ href: '/usage', label: 'Usage', group: 'Licences', perm: ['usage.upload', 'licences.view'], order: 55 }],

  routes(r, S) {
    const db = S.db;
    const view = need(['usage.upload', 'licences.view']);
    r.get('/usage', view, async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const w = customerWhere(reach, 'customer_id');
      const rows = (await db.all(`SELECT * FROM usage_reports WHERE ${w.sql} ORDER BY id DESC LIMIT 5000`, w.params)).map((u) => ({ ...u, in_use: fromJson(u.in_use, {}) }));
      const reg = iface(S, 'register');
      const licensed = {};
      for (const u of rows) if (u.licence_id && reg && !(u.licence_id in licensed)) licensed[u.licence_id] = (await reg.get(u.licence_id))?.seats ?? null;
      const over = (u) => { const l = licensed[u.licence_id]; return l ? SEAT_TYPES.filter((t) => u.in_use[t] > (l[t] ?? 0)) : []; };
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        return sendCsv(res, 'usage', rows, [['Customer', (u) => u.customer_id], ['Licence', (u) => u.licence_id], ['Install id', (u) => u.install_id],
          ...SEAT_TYPES.flatMap((t) => [[`${SEAT_LABELS[t]} in use`, (u) => u.in_use[t] ?? 0], [`${SEAT_LABELS[t]} licensed`, (u) => licensed[u.licence_id]?.[t] ?? '']]), ['Over', (u) => over(u).join(' ')], ['Uploaded', (u) => u.created_at]]);
      }
      const cs = iface(S, 'customers');
      const customers = cs ? await cs.list(reach.staff ? null : reach.customerIds) : [];
      render(ctx, {
        title: 'Usage', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Usage'], title: 'Seat usage', lead: 'The seats in use, from the usage export in Manage > Licenses, next to the seats licensed.' }),
        body: html`<div class="section-head"><span></span>${csvLink(ctx)}</div>${table(rows, [
    { label: 'Licence', cell: (u) => u.licence_id ?? '' }, { label: 'In use', cell: (u) => SEAT_TYPES.map((t) => `${u.in_use[t] ?? 0}`).join(' / ') },
    { label: 'Licensed', cell: (u) => (licensed[u.licence_id] ? SEAT_TYPES.map((t) => `${licensed[u.licence_id][t] ?? 0}`).join(' / ') : 'Unknown') },
    { label: 'Check', cell: (u) => (!licensed[u.licence_id] ? '' : over(u).length ? badge(`Over: ${over(u).map((t) => SEAT_LABELS[t]).join(', ')}`, 'bad') : badge('Within the licence', 'ok')) },
    { label: 'Uploaded', cell: (u) => when(ctx, u.created_at) },
  ], { empty: 'No usage exports yet.' })}
<p class="small muted">Order of the numbers: ${SEAT_TYPES.map((t) => SEAT_LABELS[t]).join(', ')}.</p>
${customers.length ? html`<section class="card"><h2>Upload a usage export</h2>${form(ctx, '/usage', html`${field('Customer', select('customer_id', customers.map((c) => ({ value: c.id, label: c.name })), customers.length === 1 ? customers[0].id : '', { empty: 'Choose…' }))}
${field('Export file', html`<input type="file" name="file" accept=".json">`)}${field('Or paste it', textarea('text', '', { rows: 4, max: 200000 }))}${field('Licence id (when the export does not name it)', input('licence_id', '', { max: 40 }))}<p>${button('Upload')}</p>`, { multipart: true })}</section>` : ''}`,
      });
    });
    r.post('/usage', view, async (req, res) => {
      const ctx = req.ctx;
      const { fields, text, problems, csrf } = await readTextForm(req, { allowed: ['json', 'txt'] });
      if (!csrf || problems.length) return ctx.redirect('/usage', problems.join(' '), 'error');
      const reach = await reachOf(S, ctx);
      const customerId = int(fields.customer_id) ?? 0;
      if (!customerId || !sees(reach, customerId) || !(iface(S, 'customers') && await iface(S, 'customers').get(customerId))) return notFound(ctx);
      const u = readUsage(text);
      if (u.problem) return ctx.redirect('/usage', u.problem, 'error');
      const licenceId = u.licence ?? (String(fields.licence_id ?? '').trim().slice(0, 40) || null);
      const reg = iface(S, 'register');
      if (licenceId && reg) { const l = await reg.get(licenceId); if (!l || l.customer_id !== customerId) return ctx.redirect('/usage', `Licence ${licenceId} is not one of this customer's licences.`, 'error'); }
      const v = { customer_id: customerId, licence_id: licenceId, install_id: u.installId, in_use: u.inUse, uploaded_by: ctx.user.email, created_at: now() };
      const id = await db.insert('usage_reports', v);
      await ctx.audit('usage.upload', 'usage', id, { changes: changes({}, { ...v, in_use: JSON.stringify(v.in_use) }) });
      await ctx.redirect('/usage', 'Usage export recorded.');
    });
  },
};
