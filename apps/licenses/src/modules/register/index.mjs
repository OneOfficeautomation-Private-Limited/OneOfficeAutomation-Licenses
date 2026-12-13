// The register (plan 6.2 module 2): every licence issued, with all its terms, the signed file and its SHA-256, who
// asked for it and who approved it, its versions (renewals, more seats) and "replaced by" links. Signed files come
// from the signing module (event licence.signed) or are uploaded here by hand; both pass the same checks. A delivered
// licence cannot be switched off (the product checks it offline): it can only be marked replaced or withdrawn.
import { html, field, select, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, button, table, heroSlim, textarea, input } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, sqlPage, filterGroup, listPage, inList } from '../../lib/listpage.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { iface, reachOf, sees, customerWhere, mayExport } from '../../lib/iface.mjs';
import { readTextForm } from '../../lib/upload.mjs';
import { wantsCsv, csvLink, kv, stateBadge, day, seatLine } from '../../lib/bits.mjs';
import {
  SEAT_TYPES, SEAT_LABELS, verifyFile, sha256hex, seatTotal, stateOf, today, addDays, fromJson, editionsList, STATE_LABELS,
} from '../../lib/licence.mjs';

const LID_RE = /^[A-Za-z0-9._-]{1,40}$/;
/** A stored licence row with its JSON columns read. */
const row = (l) => (l ? { ...l, seats: fromJson(l.seats, {}), features: fromJson(l.features, []), grace_days: Number(l.grace_days), version: Number(l.version), customer_id: l.customer_id == null ? null : Number(l.customer_id) } : null);

export const registerModule = {
  id: 'register',
  name: 'Licence register',
  migrations: [{
    id: '001',
    tables: [
      tbl('register_licences', {
        id: 'id', licence_id: 'str:40!', customer_id: 'ref', customer_name: 'str:200!', edition: 'str:60!', features: 'json', seats: 'json', seat_total: 'int!=0',
        issued: 'date!', expires: 'date!', grace_days: 'int!=14', install_id: 'str:100', notes: 'text', status: "str:20!='active'", sha256: 'str:64!',
        request_id: 'ref', request_ref: 'str:40', requested_by: 'str:254', approved_by: 'str:254', replaces: 'str:40', replaced_by: 'str:40',
        family: 'str:40!', version: 'int!=1', source: "str:20!='bridge'", mark_reason: 'text', marked_by: 'ref', marked_at: 'time', created_by: 'ref', created_at: 'time!',
      }, { unique: [['licence_id']], indexes: [['customer_id'], ['expires'], ['status'], ['family']] }),
      tbl('register_files', { id: 'id', licence_row: 'ref!', licence_id: 'str:40!', file_text: 'text!', sha256: 'str:64!', size: 'int!', created_at: 'time!' }, { indexes: [['licence_id']] }),
    ],
  }],
  permissions: [
    { key: 'licences.view', label: 'See every licence (staff)', group: 'Licences' },
    { key: 'licences.mine', label: 'See own licences (customers and partners)', group: 'Licences' },
    { key: 'licences.manage', label: 'Upload signed files by hand, mark licences replaced or withdrawn', group: 'Licences' },
    { key: 'licences.export', label: 'Export every list and report to CSV (staff)', group: 'Licences' },
  ],
  roles: [
    { code: 'admin', grants: { 'licences.view': 'all', 'licences.manage': 'all', 'licences.export': 'all' } },
    { ...R.licence_manager, grants: { 'licences.view': 'all', 'licences.manage': 'all', 'licences.export': 'all' } },
    { ...R.licence_support, grants: { 'licences.view': 'all' } },
    { ...R.licence_finance, grants: { 'licences.view': 'all', 'licences.export': 'all' } },
    { ...R.member, grants: { 'licences.mine': 'all' } },
  ],
  lists: [editionsList],
  menu: () => [{ href: '/licences', label: 'Licences', group: 'Licences', icon: 'key', perm: ['licences.view', 'licences.mine'], order: 20 }],
  tiles: () => [{ href: '/licences', icon: 'key', title: 'Licences', desc: 'Every licence with its seats, dates and signed file', perm: ['licences.view', 'licences.mine'] }],

  api(S) {
    const db = S.db;
    return {
      get: async (lid) => row(await db.get('SELECT * FROM register_licences WHERE licence_id = ?', [String(lid)])),
      /** Licences of these customers (null = all), newest first. */
      async list(customerIds = null) {
        if (customerIds && !customerIds.length) return [];
        const w = customerIds ? `WHERE customer_id IN (${customerIds.map(() => '?').join(', ')})` : '';
        return (await db.all(`SELECT * FROM register_licences ${w} ORDER BY created_at DESC, id DESC`, customerIds ?? [])).map(row);
      },
      /** Licences that are not replaced or withdrawn. */
      active: async () => (await db.all("SELECT * FROM register_licences WHERE status = 'active' ORDER BY expires")).map(row),
      /** The signed file: { text, sha256 } or null. */
      async file(lid) { const f = await db.get('SELECT file_text, sha256 FROM register_files WHERE licence_id = ? ORDER BY id DESC LIMIT 1', [String(lid)]); return f ? { text: f.file_text, sha256: f.sha256 } : null; },
      /** Per customer: { active, expiring_30, expired, next_expiry } (API 3.1). */
      async summaryFor(ids) {
        const out = Object.fromEntries(ids.map((i) => [i, { active: 0, expiring_30: 0, expired: 0, next_expiry: null }]));
        if (!ids.length) return out;
        const t = today();
        const soon = addDays(t, 30);
        for (const l of await db.all(`SELECT customer_id, expires FROM register_licences WHERE status = 'active' AND customer_id IN (${ids.map(() => '?').join(', ')})`, ids)) {
          const s = out[Number(l.customer_id)];
          if (l.expires < t) { s.expired += 1; continue; }
          s.active += 1;
          if (l.expires <= soon) s.expiring_30 += 1;
          if (!s.next_expiry || l.expires < s.next_expiry) s.next_expiry = l.expires;
        }
        return out;
      },
    };
  },

  listen(S, on) {
    // a checked, signed file (signing module or the manual upload below): record it, then tell the others
    on('licence.signed', async (p) => {
      const db = S.db;
      const t = p.terms;
      if (await db.get('SELECT id FROM register_licences WHERE licence_id = ?', [t.id])) { S.log.warn?.(`register: licence ${t.id} is there already`); return; }
      const prev = p.replaces ? await db.get('SELECT * FROM register_licences WHERE licence_id = ?', [p.replaces]) : null;
      const at = now();
      const values = {
        licence_id: t.id, customer_id: p.customer_id ?? null, customer_name: t.customer, edition: t.edition, features: t.features ?? [], seats: t.seats, seat_total: seatTotal(t.seats),
        issued: t.issued, expires: t.expires, grace_days: t.grace_days, install_id: t.install_id || null, notes: t.notes || null, status: 'active', sha256: p.sha256,
        request_id: p.request_id ?? null, request_ref: p.request_ref ?? null, requested_by: p.requested_by ?? null, approved_by: p.approved_by ?? null,
        replaces: prev ? prev.licence_id : null, family: prev ? prev.family : t.id, version: prev ? Number(prev.version) + 1 : 1, source: p.source ?? 'bridge', created_by: p.by ?? null, created_at: at,
      };
      const id = await db.tx(async (x) => {
        const rid = await x.insert('register_licences', values);
        await x.insert('register_files', { licence_row: rid, licence_id: t.id, file_text: p.file, sha256: p.sha256, size: Buffer.byteLength(p.file, 'utf8'), created_at: at });
        if (prev) await x.update('register_licences', prev.id, { status: 'replaced', replaced_by: t.id, marked_at: at, mark_reason: `Replaced by ${t.id}` });
        return rid;
      });
      await S.audit({ user: p.by ? { id: p.by } : null, ip: p.ip ?? null }, 'licence.register', 'licence', t.id, { changes: changes({}, { ...values, seats: JSON.stringify(values.seats), features: JSON.stringify(values.features) }) });
      if (prev) await S.audit({ user: p.by ? { id: p.by } : null, ip: p.ip ?? null }, 'licence.mark', 'licence', prev.licence_id, { changes: changes({ status: prev.status, replaced_by: prev.replaced_by }, { status: 'replaced', replaced_by: t.id }) });
      await S.events.emit('licence.registered', { id, licence: t.id, customer_id: values.customer_id, customer: t.customer, edition: t.edition, expires: t.expires, request_id: values.request_id, request_ref: values.request_ref, sha256: p.sha256, replaces: values.replaces });
    });
  },

  routes(r, S) {
    const db = S.db;
    const view = need(['licences.view', 'licences.mine']);
    const manage = need('licences.manage');

    // The register list (page kit, look A): search, state / edition / customer / expiry filters, sort, grouped by state,
    // numbered, paged in SQL. A licence's state comes from its dates (stateOf); stateWhere says the same in SQL.
    const stateWhere = async (st, t = today()) => {
      if (st === 'replaced' || st === 'withdrawn') return { sql: 'status = ?', params: [st] };
      const soon = addDays(t, 30);
      if (st === 'active') return { sql: "status = 'active' AND expires > ?", params: [soon] };
      if (st === 'expiring') return { sql: "status = 'active' AND expires >= ? AND expires <= ?", params: [t, soon] };
      // grace or expired: only licences that ended within the longest grace can still be in grace
      const most = Number((await db.get("SELECT MAX(grace_days) AS n FROM register_licences WHERE status = 'active'"))?.n ?? 0);
      const near = await db.all("SELECT id, status, expires, grace_days FROM register_licences WHERE status = 'active' AND expires < ? AND expires >= ?", [t, addDays(t, -Math.max(0, most))]);
      const grace = near.filter((l) => stateOf(l, t) === 'grace').map((l) => Number(l.id));
      const ids = inList('id', grace, { not: st === 'expired' });
      return { sql: `status = 'active' AND expires < ? AND ${ids.sql}`, params: [t, ...ids.params] };
    };
    const STATES = Object.entries(STATE_LABELS).map(([value, label]) => ({ value, label }));
    const EXPIRY = [{ value: 'past', label: 'Already ended' }, { value: '30', label: 'In the next 30 days' }, { value: '90', label: 'In the next 90 days' }, { value: '365', label: 'In the next year' }];
    const ORDER = { new: 'created_at DESC, id DESC', expires: 'expires, id', customer: 'customer_name, expires, id' };

    r.get('/licences', view, async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const w = customerWhere(reach, 'customer_id');
      const editions = await S.lists.items('editions', { all: true });
      const customers = (await db.all(`SELECT DISTINCT customer_id AS id, customer_name AS name FROM register_licences WHERE ${w.sql} AND customer_id IS NOT NULL ORDER BY customer_name`, w.params))
        .filter((c, i, a) => a.findIndex((x) => Number(x.id) === Number(c.id)) === i);
      const filters = [
        { name: 'state', label: 'State', options: STATES },
        { name: 'edition', label: 'Edition', options: editions.map((e) => ({ value: e.code, label: e.label })) },
        { name: 'customer', label: 'Customer', options: customers.map((c) => ({ value: String(c.id), label: c.name })) },
        { name: 'expiry', label: 'Expires', options: EXPIRY },
      ];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'new', label: 'Newest first' }, { value: 'expires', label: 'Expires soonest' }, { value: 'customer', label: 'Customer' }] };
      const state = listState(req.query, { filters, sort });
      const where = [w.sql];
      const params = [...w.params];
      const q = str(state.q, 100);
      if (q) { where.push('(licence_id LIKE ? OR customer_name LIKE ? OR install_id LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (state.filters.customer) { where.push('customer_id = ?'); params.push(Number(state.filters.customer) || 0); }
      if (state.filters.edition) { where.push('edition = ?'); params.push(state.filters.edition); }
      const t = today();
      if (state.filters.expiry === 'past') { where.push('expires < ?'); params.push(t); }
      else if (state.filters.expiry) { where.push('expires >= ? AND expires <= ?'); params.push(t, addDays(t, Number(state.filters.expiry))); }
      const counts = {};
      for (const s of STATES) {
        const sw = await stateWhere(s.value, t);
        counts[s.value] = Number((await db.get(`SELECT COUNT(*) AS n FROM register_licences WHERE ${[...where, sw.sql].join(' AND ')}`, [...params, ...sw.params]))?.n ?? 0);
      }
      if (state.filters.state) { const sw = await stateWhere(state.filters.state, t); where.push(sw.sql); params.push(...sw.params); }
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        const rows = (await db.all(`SELECT * FROM register_licences WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, params)).map(row);
        return sendCsv(res, 'licences', rows, [
          ['Licence', (l) => l.licence_id], ['Customer', (l) => l.customer_name], ['Edition', (l) => l.edition], ...SEAT_TYPES.map((x) => [SEAT_LABELS[x], (l) => l.seats[x] ?? 0]),
          ['Issued', (l) => l.issued], ['Expires', (l) => l.expires], ['Grace days', (l) => l.grace_days], ['Install id', (l) => l.install_id], ['State', (l) => STATE_LABELS[stateOf(l)]],
          ['Version', (l) => l.version], ['Replaces', (l) => l.replaces], ['Replaced by', (l) => l.replaced_by], ['SHA-256', (l) => l.sha256], ['Requested by', (l) => l.requested_by], ['Approved by', (l) => l.approved_by],
        ]);
      }
      const result = await sqlPage(db, { from: 'register_licences', where, params, order: ORDER[state.sort], state });
      result.rows = result.rows.map(row);
      const all = Number((await db.get(`SELECT COUNT(*) AS n FROM register_licences WHERE ${w.sql}`, w.params))?.n ?? 0);
      render(ctx, {
        title: 'Licences', wide: true,
        body: listPage(ctx, {
          base: '/licences', eyebrow: 'Licences', title: 'Licences',
          intro: reach.staff ? 'Every licence issued.' : 'The licences of your company and the customers you look after.',
          badges: [`${all} licences`],
          actions: String(html`${has(ctx.user, 'licences.manage') ? html`<a class="btn" href="/licences/upload">Upload a signed file</a>` : ''}${csvLink(ctx)}`),
          search: { placeholder: 'Licence, customer or install id' }, filters, sort, state, result,
          groups: [filterGroup('/licences', req.query, state, { label: 'State', name: 'state', options: STATES, counts })], groupsLabel: 'State',
          columns: [
            { key: 'licence_id', label: 'Licence', width: 18, cls: 'mono', href: (l) => `/licences/${l.licence_id}` },
            { key: 'customer_name', label: 'Customer', width: 26 },
            { key: 'edition', label: 'Edition', width: 14 },
            { key: 'seat_total', label: 'Seats', width: 8, cls: 'num' },
            { key: 'expires', label: 'Expires', width: 14, html: (l) => esc(day(l.expires)) },
            { key: 'state', label: 'State', width: 14, html: (l) => String(stateBadge(l)) },
          ],
          empty: { title: reach.staff ? 'No licences yet.' : 'No licences for your company yet.' },
        }),
      });
    });

    // ---- manual upload (same checks as the bridge) ----
    r.get('/licences/upload', manage, async (req, res) => {
      const ctx = req.ctx;
      const sg = iface(S, 'signing');
      const waiting = sg ? await sg.waiting() : [];
      const customers = iface(S, 'customers') ? await iface(S, 'customers').list() : [];
      render(ctx, {
        title: 'Upload a signed licence', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/licences', 'Licences'], 'Upload'], title: 'Upload a signed licence', lead: 'For a file issued on the owner\'s PC with "ooa license issue". The same checks as the signing bridge apply.' }),
        body: form(ctx, '/licences/upload', html`<div class="form-grid">
${field('Approved request', select('queue_id', waiting.map((w) => ({ value: w.queue_id, label: `${w.request ?? 'no request'}: ${w.summary}` })), req.query.queue_id ?? '', { empty: 'None: issued without a request' }), 'With a request, every term in the file must equal the approved terms.')}
${field('Customer (without a request)', select('customer_id', customers.map((c) => ({ value: c.id, label: c.name })), '', { empty: 'Choose…' }))}
${field('Replaces licence (without a request)', input('replaces', '', { max: 40, placeholder: 'LIC-2026-0001' }))}
</div>${field('Licence file', html`<input type="file" name="file" accept=".lic,.json,.txt">`, 'Or paste the text below.')}${field('Licence file text', textarea('text', '', { rows: 6, max: 200000 }))}<p>${button('Check and record')}</p>`, { multipart: true }),
      });
    });
    r.post('/licences/upload', manage, async (req, res) => {
      const ctx = req.ctx;
      const { fields, text, problems, csrf } = await readTextForm(req);
      if (!csrf || problems.length) return ctx.redirect('/licences/upload', problems.join(' '), 'error');
      if (!text.trim()) return ctx.redirect('/licences/upload', 'Choose the licence file or paste its text.', 'error');
      const queueId = Number(fields.queue_id) || 0;
      if (queueId) {
        const sg = iface(S, 'signing');
        if (!sg) return ctx.redirect('/licences/upload', 'Signing is switched off: upload without a request.', 'error');
        const out = await sg.accept(queueId, text, { user: ctx.user, ip: ctx.ip, source: 'manual' });
        if (out.status !== 200) return ctx.redirect('/licences/upload', `Refused (${out.body.error}): ${out.body.detail ?? ''}`, 'error');
        return ctx.redirect(`/licences/${out.body.licence}`, 'Checked and recorded.');
      }
      const chk = verifyFile(text, S.config.vendorPublicKey);
      if (!chk.ok) {
        await ctx.audit('licence.upload_refused', 'licence', null, { error: chk.error, detail: chk.detail, sha256: sha256hex(text) });
        return ctx.redirect('/licences/upload', `Refused (${chk.error}): ${chk.detail}`, 'error');
      }
      if (!LID_RE.test(chk.terms.id)) return ctx.redirect('/licences/upload', 'The licence id has characters the register does not keep.', 'error');
      if (await db.get('SELECT id FROM register_licences WHERE licence_id = ?', [chk.terms.id])) return ctx.redirect('/licences/upload', `Licence ${chk.terms.id} is in the register already.`, 'error');
      const customerId = Number(fields.customer_id) || null;
      const cs = iface(S, 'customers');
      if (cs && (!customerId || !(await cs.get(customerId)))) return ctx.redirect('/licences/upload', 'Choose the customer.', 'error');
      const replaces = str(fields.replaces, 40) || null;
      if (replaces && !(await db.get("SELECT id FROM register_licences WHERE licence_id = ? AND status = 'active'", [replaces]))) return ctx.redirect('/licences/upload', `There is no active licence ${replaces} to replace.`, 'error');
      await S.events.emit('licence.signed', { file: text.trim(), sha256: sha256hex(text.trim()), terms: chk.terms, customer_id: customerId, replaces, source: 'manual', by: ctx.user.id, ip: ctx.ip, approved_by: ctx.user.email });
      if (!(await db.get('SELECT id FROM register_licences WHERE licence_id = ?', [chk.terms.id]))) return ctx.redirect('/licences/upload', 'The file was checked but could not be recorded. See the log.', 'error');
      await ctx.redirect(`/licences/${chk.terms.id}`, 'Checked and recorded.');
    });

    const load = async (ctx, lid) => {
      const l = row(await db.get('SELECT * FROM register_licences WHERE licence_id = ?', [str(lid, 40)]));
      if (!l) return null;
      const reach = await reachOf(S, ctx);
      return l.customer_id != null && sees(reach, l.customer_id) ? l : reach.staff ? l : null;
    };
    r.get('/licences/:lid', view, async (req, res) => {
      const ctx = req.ctx;
      const l = await load(ctx, req.params.lid);
      if (!l) return notFound(ctx);
      const versions = (await db.all('SELECT * FROM register_licences WHERE family = ? ORDER BY version', [l.family])).map(row);
      const mng = has(ctx.user, 'licences.manage');
      render(ctx, {
        title: l.licence_id, wide: true,
        hero: heroSlim({
          crumbs: [['/', 'Home'], ['/licences', 'Licences'], l.licence_id], title: l.licence_id, lead: `${l.customer_name}, ${l.edition}`, meta: stateBadge(l),
          actions: html`${S.enabled.has('delivery') && l.status === 'active' ? html`<a class="btn on-navy" href="/delivery/${l.licence_id}">Download</a>` : ''}${S.enabled.has('creation') && l.status === 'active' && has(ctx.user, 'requests.raise') && l.customer_id ? html` <a class="btn on-navy" href="/create?customer=${l.customer_id}&amp;type=renewal&amp;licence=${l.licence_id}">Renew or change</a>` : ''}`,
        }),
        body: html`<div class="split"><div class="main">
<h2>Terms</h2>${kv([['Licence id', html`<span class="mono">${l.licence_id}</span>`], ['Customer', l.customer_name], ['Edition', l.edition], ['Features', l.features.length ? l.features.join(', ') : 'Every feature of the edition'],
    ['Issued', day(l.issued)], ['Expires', day(l.expires)], ['Grace days', l.grace_days], ['Install id', l.install_id ? html`<span class="mono">${l.install_id}</span>` : 'Any installation'], ['Notes', l.notes]])}
<h2>Seats</h2>${table(SEAT_TYPES.map((t) => ({ t, n: l.seats[t] ?? 0 })), [{ label: 'Seat type', cell: (x) => SEAT_LABELS[x.t] }, { label: 'Seats', num: true, cell: (x) => x.n }])}
<h2>Versions</h2>${table(versions, [
    { label: 'Version', num: true, cell: (v) => v.version }, { label: 'Licence', cell: (v) => (v.licence_id === l.licence_id ? html`<strong class="mono">${v.licence_id}</strong>` : html`<a class="mono" href="/licences/${v.licence_id}">${v.licence_id}</a>`) },
    { label: 'Seats', cell: (v) => seatLine(v.seats) }, { label: 'Expires', cell: (v) => day(v.expires) }, { label: 'State', cell: (v) => stateBadge(v) },
  ])}
</div><aside class="side"><section class="card"><h2>Signed file</h2>${kv([['SHA-256', html`<span class="mono small">${l.sha256}</span>`], ['Source', l.source === 'manual' ? 'Uploaded by hand' : 'Signing bridge'], ['Request', l.request_ref ? (S.enabled.has('requests') ? html`<a href="/requests/${l.request_ref}">${l.request_ref}</a>` : l.request_ref) : ''],
    ['Requested by', l.requested_by], ['Approved by', l.approved_by], ['Recorded', l.created_at], ['Replaces', l.replaces], ['Replaced by', l.replaced_by], ['Marked', l.mark_reason]])}</section>
${mng && l.status === 'active' ? html`<section class="card"><h2>Mark for the record</h2><p class="small">A delivered licence cannot be switched off: the product checks it offline. Marking it changes only this register; the next licence for that installation replaces it in the product.</p>
${form(ctx, `/licences/${l.licence_id}/mark`, html`${field('Mark as', select('status', [{ value: 'withdrawn', label: 'Withdrawn' }, { value: 'replaced', label: 'Replaced' }], 'withdrawn'))}${field('Replaced by (licence id)', input('replaced_by', '', { max: 40 }))}${field('Reason', input('reason', '', { required: true, max: 500 }))}<p>${button('Mark', { kind: 'secondary' })}</p>`)}</section>` : ''}
</aside></div>`,
      });
    });
    r.post('/licences/:lid/mark', manage, async (req, res) => {
      const ctx = req.ctx;
      const l = await load(ctx, req.params.lid);
      if (!l) return notFound(ctx);
      if (l.status !== 'active') return ctx.redirect(`/licences/${l.licence_id}`, 'This licence is marked already.', 'warn');
      const status = req.body.status === 'replaced' ? 'replaced' : 'withdrawn';
      const reason = str(req.body.reason, 500);
      const replacedBy = str(req.body.replaced_by, 40) || null;
      if (!reason) return ctx.redirect(`/licences/${l.licence_id}`, 'Give a reason.', 'error');
      if (replacedBy && !(await db.get('SELECT id FROM register_licences WHERE licence_id = ?', [replacedBy]))) return ctx.redirect(`/licences/${l.licence_id}`, `There is no licence ${replacedBy}.`, 'error');
      const after = { status, replaced_by: replacedBy ?? l.replaced_by, mark_reason: reason };
      await db.update('register_licences', l.id, { ...after, marked_by: ctx.user.id, marked_at: now() });
      await ctx.audit('licence.mark', 'licence', l.licence_id, { changes: changes({ status: l.status, replaced_by: l.replaced_by, mark_reason: l.mark_reason }, after) });
      await S.events.emit('licence.marked', { licence: l.licence_id, status, customer_id: l.customer_id });
      await ctx.redirect(`/licences/${l.licence_id}`, `Marked ${status}. The file still works where it is installed until it expires.`);
    });
  },
};
