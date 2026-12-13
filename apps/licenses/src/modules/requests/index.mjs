// Requests (plan 6.2 module 3): a new licence, a renewal, more seats, a trial extension, an edition change (types are
// a list). Raised by a customer contact, a partner on behalf of their customer (DP3) or staff; approved or declined by
// a licence manager, by two different people when the type needs it (setting). States: requested, approved, signed,
// delivered, declined. Approval gives the licence its id (LIC-YYYY-NNNN) and sends the terms to the signing queue
// (event request.approved).
import { html, field, select, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { nextCounter } from '@ooa-portals/portal-core/kernel.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { form, input, button, table, heroSlim, textarea, badge, checkbox, when } from '@ooa-portals/portal-core/ui.mjs';
import { textBlock } from '@ooa-portals/portal-core/html.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage } from '../../lib/listpage.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { iface, reachOf, sees, customerWhere, mayExport } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, kv, day, seatLine } from '../../lib/bits.mjs';
import { SEAT_TYPES, SEAT_LABELS, seatsOf, validDay, today, addDays, queueTerms, summaryOf, fromJson, editionsList, MAX_GRACE } from '../../lib/licence.mjs';

export const STATES = { requested: 'Requested', approved: 'Approved', signed: 'Signed', delivered: 'Delivered', declined: 'Declined' };
const STATE_KIND = { requested: 'navy', approved: 'warn', signed: 'ok', delivered: 'ok', declined: 'bad' };
const REF_RE = /^REQ-\d{4}-\d{4,}$/;
const pad = (n) => String(n).padStart(4, '0');
const row = (q) => (q ? { ...q, seats: fromJson(q.seats, {}), features: fromJson(q.features, []), approvals: fromJson(q.approvals, []), grace_days: Number(q.grace_days), customer_id: Number(q.customer_id) } : null);
const TERM_FIELDS = ['edition', 'seats', 'starts', 'expires', 'grace_days', 'install_id', 'notes', 'licence_ref'];

/** The request operations, used by this module's pages and offered to others (the creation wizard) through `api(S)`. */
function makeOps(S) {
  const db = S.db;
  const typeLabels = async () => Object.fromEntries((await S.lists.items('request_types', { all: true })).map((t) => [t.code, t.label]));
  const twoPerson = async (type) => String(await S.settings.get('requests.two_person_types') ?? '').split(',').map((x) => x.trim()).filter(Boolean).includes(type);
  const approvers = () => db.all(`SELECT DISTINCT u.* FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id
    WHERE rp.permission = 'requests.approve' AND u.status = 'active'`);

  /** The customers a person may ask for: everyone (staff) or the ones they reach. */
  const customersFor = async (reach) => {
    const cs = iface(S, 'customers');
    if (!cs) return [];
    return (await cs.list(reach.staff ? null : reach.customerIds)).filter((c) => c.status === 'active');
  };
  /** Reads the terms of the form; returns { v } or { problem }. */
  const readTerms = async (b, { reach, customerId }) => {
    const editions = (await S.lists.items('editions')).map((e) => e.code);
    const v = {
      edition: editions.includes(b.edition) ? b.edition : null, seats: seatsOf(Object.fromEntries(SEAT_TYPES.map((t) => [t, b[`seat_${t}`]]))),
      starts: str(b.starts, 10) || null, expires: str(b.expires, 10) || null, grace_days: b.grace_days === '' || b.grace_days == null ? Number(await S.settings.get('requests.default_grace')) : Number(b.grace_days),
      install_id: str(b.install_id, 100) || null, notes: str(b.notes, 500) || null, licence_ref: str(b.licence_ref, 40) || null,
    };
    if (!v.edition) return { problem: 'Choose an edition.' };
    if (v.starts && !validDay(v.starts)) return { problem: 'The start date is not a date.' };
    if (v.expires && !validDay(v.expires)) return { problem: 'The end date is not a date.' };
    if (!Number.isInteger(v.grace_days) || v.grace_days < 0 || v.grace_days > MAX_GRACE) return { problem: `Grace days are 0 to ${MAX_GRACE}.` };
    if (v.install_id && !/^[\w.:-]+$/.test(v.install_id)) return { problem: 'The install id has letters, digits, dot, colon, dash and underscore only.' };
    if (v.licence_ref) {
      const reg = iface(S, 'register');
      const l = reg ? await reg.get(v.licence_ref) : null;
      if (reg && (!l || l.customer_id !== customerId || !sees(reach, l.customer_id))) return { problem: `Licence ${v.licence_ref} is not one of this customer's licences.` };
      if (l) {
        if (!v.starts && b.type === 'renewal') v.starts = addDays(l.expires, 1);
        if (SEAT_TYPES.every((t) => v.seats[t] === 0)) v.seats = seatsOf(l.seats);
        if (!v.install_id && l.install_id) v.install_id = l.install_id;
      }
    }
    if (v.starts && v.expires && v.expires <= v.starts) return { problem: 'The licence must end after it starts.' };
    return { v };
  };

  /** Raises a request for the signed-in person. Returns { ref, id } or { problem, at: 'customer' | 'type' | 'terms' }. */
  async function raise(ctx, { customerId, type: typeCode, values, message = '' }) {
    const reach = await reachOf(S, ctx);
    const customer = (await customersFor(reach)).find((c) => Number(c.id) === customerId);
    if (!customer) return { problem: 'Choose one of your customers.', at: 'customer' };
    const type = (await S.lists.items('request_types')).find((t) => t.code === typeCode)?.code;
    if (!type) return { problem: 'Choose the type of request.', at: 'type' };
    const t = await readTerms({ ...values, type }, { reach, customerId });
    if (t.problem) return { problem: t.problem, at: 'terms' };
    const year = today().slice(0, 4);
    const ref = `REQ-${year}-${pad(await nextCounter(db, `request-${year}`))}`;
    const raisedAs = reach.staff ? 'staff' : (reach.ownCustomerIds ?? []).includes(customerId) ? 'customer' : 'partner';
    const row0 = {
      ref, type, customer_id: customerId, customer_name: customer.legal_name || customer.name, raised_by: ctx.user.id, raised_by_email: ctx.user.email, raised_as: raisedAs,
      partner_code: raisedAs === 'partner' ? reach.partner?.code ?? customer.partner_code : customer.partner_code ?? null, ...t.v, features: [], status: 'requested', approvals: [],
      created_at: now(), updated_at: now(),
    };
    const id = await db.insert('requests_requests', row0);
    const note = str(message, 4000);
    if (note) await db.insert('requests_comments', { request_id: id, user_id: ctx.user.id, author: ctx.user.name, body: note, internal: 0, created_at: now() });
    await ctx.audit('request.create', 'request', ref, { changes: changes({}, flat({ type, customer_id: customerId, raised_as: raisedAs, ...t.v })) });
    const types = await typeLabels();
    const summary = `${row0.customer_name}, ${t.v.edition}, ${seatLine(t.v.seats)}`;
    for (const a of await approvers()) await S.mail.queue({ to: a.email, template: 'request.new', locale: a.locale, vars: { ref, who: `${ctx.user.name} <${ctx.user.email}>`, type: types[type] ?? type, customer: row0.customer_name, summary } });
    await S.events.emit('request.created', { id, ref, type, customer_id: customerId, raised_as: raisedAs });
    return { ref, id };
  }

  /** Approves a request (q from get) for the signed-in approver. Returns { kind, message, licenceId? }:
   *  kind 'decided' | 'again' | 'first' | 'error' | 'approved'. */
  async function approve(ctx, q) {
    if (q.status !== 'requested') return { kind: 'decided', message: 'This request is decided already.' };
    if (q.approvals.some((a) => a.id === ctx.user.id)) return { kind: 'again', message: 'You approved it already: a second, different person must approve it.' };
    const approvals = [...q.approvals, { id: ctx.user.id, email: ctx.user.email, at: now() }];
    if (await twoPerson(q.type) && approvals.length < 2) {
      await db.update('requests_requests', q.id, { approvals, updated_at: now() });
      await ctx.audit('request.approve_first', 'request', q.ref, { changes: changes({ approvals: q.approvals.length }, { approvals: approvals.length }) });
      return { kind: 'first', message: 'First approval recorded. A second licence manager must approve it too.' };
    }
    const day0 = today();
    const issued = q.starts && q.starts > day0 ? q.starts : (q.starts ?? day0);
    const months = Number(await S.settings.get('requests.default_months')) || 12;
    const d = new Date(`${issued}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + months);
    const expires = q.expires ?? addDays(d.toISOString().slice(0, 10), -1);
    if (expires <= issued) return { kind: 'error', message: 'The licence would end before it starts: change the terms.' };
    const cs = iface(S, 'customers');
    const customer = (cs ? await cs.licenceName(q.customer_id) : null) ?? q.customer_name;
    const year = day0.slice(0, 4);
    const licenceId = `LIC-${year}-${pad(await nextCounter(db, `licence-${year}`))}`;
    const terms = queueTerms({ id: licenceId, customer, edition: q.edition, issued, expires, grace_days: q.grace_days, seats: q.seats, install_id: q.install_id ?? '', notes: q.notes ?? '', features: q.features });
    const approvedBy = approvals.map((a) => a.email).join(', ');
    const after = { status: 'approved', approvals, approved_by: approvedBy, approved_at: now(), licence_id: licenceId, updated_at: now() };
    await db.update('requests_requests', q.id, after);
    await ctx.audit('request.approve', 'request', q.ref, { terms, changes: changes({ status: q.status, licence_id: q.licence_id, approved_by: q.approved_by }, { status: 'approved', licence_id: licenceId, approved_by: approvedBy }) });
    if (q.raised_by_email) await S.mail.queue({ to: q.raised_by_email, template: 'request.approved', vars: { ref: q.ref, customer: q.customer_name, licence: licenceId } });
    await S.events.emit('request.approved', {
      request_id: q.id, ref: q.ref, type: q.type, customer_id: q.customer_id, terms, summary: summaryOf(terms), replaces: q.licence_ref ?? null,
      requested_by: q.raised_by_email, approved_by: approvedBy,
    });
    return { kind: 'approved', licenceId, message: `Approved as ${licenceId}. It waits in the signing queue for the owner's PC.` };
  }

  return { typeLabels, twoPerson, approvers, customersFor, readTerms, raise, approve };
}
const flat = (t) => ({ ...t, seats: JSON.stringify(seatsOf(t.seats)) });

export const requestsModule = {
  id: 'requests',
  name: 'Licence requests',
  migrations: [{
    id: '001',
    tables: [
      tbl('requests_requests', {
        id: 'id', ref: 'str:40!', type: 'str:40!', customer_id: 'ref!', customer_name: 'str:200!', raised_by: 'ref', raised_by_email: 'str:254', raised_as: "str:20!='customer'",
        partner_code: 'str:60', edition: 'str:60!', seats: 'json', starts: 'date', expires: 'date', grace_days: 'int!=14', install_id: 'str:100', notes: 'text', features: 'json',
        licence_ref: 'str:40', status: "str:20!='requested'", approvals: 'json', approved_by: 'str:600', approved_at: 'time', declined_by: 'str:254', decline_reason: 'text',
        licence_id: 'str:40', signed_at: 'time', delivered_at: 'time', created_at: 'time!', updated_at: 'time!',
      }, { unique: [['ref']], indexes: [['customer_id'], ['status'], ['licence_id']] }),
      tbl('requests_comments', { id: 'id', request_id: 'ref!', user_id: 'ref', author: 'str:200', body: 'text!', internal: 'bool!', created_at: 'time!' }, { indexes: [['request_id']] }),
    ],
  }],
  permissions: [
    { key: 'requests.view', label: 'See every request (staff)', group: 'Licences' },
    { key: 'requests.raise', label: 'Ask for licences (for own customers)', group: 'Licences' },
    { key: 'requests.approve', label: 'Approve or decline requests', group: 'Licences' },
  ],
  roles: [
    { code: 'admin', grants: { 'requests.view': 'all', 'requests.raise': 'all', 'requests.approve': 'all' } },
    { ...R.licence_manager, grants: { 'requests.view': 'all', 'requests.raise': 'all', 'requests.approve': 'all' } },
    { ...R.licence_support, grants: { 'requests.view': 'all', 'requests.raise': 'all' } },
    { ...R.licence_finance, grants: { 'requests.view': 'all' } },
    { ...R.member, grants: { 'requests.raise': 'all' } },
  ],
  settings: [
    { key: 'requests.two_person_types', value: '', label: 'Request types that need two different approvers (codes, comma between)', group: 'Requests' },
    { key: 'requests.default_months', value: 12, label: 'Licence length when none is asked for (months)', group: 'Requests', type: 'int' },
    { key: 'requests.default_grace', value: 14, label: 'Grace days when none are asked for (0-90)', group: 'Requests', type: 'int' },
  ],
  lists: [
    editionsList,
    { name: 'request_types', label: 'Request types', items: [
      { code: 'new', label: 'New licence' }, { code: 'renewal', label: 'Renewal' }, { code: 'more_seats', label: 'More seats' },
      { code: 'trial_extension', label: 'Trial extension' }, { code: 'edition_change', label: 'Edition change' }, { code: 'other', label: 'Other' },
    ] },
  ],
  templates: [
    { key: 'request.new', label: 'New licence request (to licence managers)', subject: 'Licence request {{ref}}: {{customer}}', body: '{{who}} asked for a licence ({{type}}) for {{customer}}.\n\n{{summary}}\n\nApprove or decline: {{site}}/requests/{{ref}}\n' },
    { key: 'request.approved', label: 'Request approved', subject: 'Licence request {{ref}} approved', body: 'Hello,\n\nYour licence request {{ref}} for {{customer}} is approved as {{licence}}. You can download the file as soon as it is signed: {{site}}/requests/{{ref}}\n' },
    { key: 'request.declined', label: 'Request declined', subject: 'Licence request {{ref}} declined', body: 'Hello,\n\nYour licence request {{ref}} for {{customer}} was declined.\n\nReason: {{reason}}\n\n{{site}}/requests/{{ref}}\n' },
  ],
  menu: () => [{ href: '/requests', label: 'Requests', icon: 'inbox', group: 'Licences', perm: ['requests.view', 'requests.raise'], order: 30 }],
  tiles: () => [{ href: '/requests', icon: 'inbox', title: 'Requests', desc: 'New licences, renewals and more seats', perm: ['requests.view', 'requests.raise'] }],

  api(S) {
    const db = S.db;
    return {
      get: async (ref) => row(await db.get('SELECT * FROM requests_requests WHERE ref = ?', [String(ref)])),
      async list(customerIds = null) {
        if (customerIds && !customerIds.length) return [];
        const w = customerIds ? `WHERE customer_id IN (${customerIds.map(() => '?').join(', ')})` : '';
        return (await db.all(`SELECT * FROM requests_requests ${w} ORDER BY created_at DESC, id DESC`, customerIds ?? [])).map(row);
      },
      types: () => S.lists.items('request_types', { all: true }),
      // for the creation wizard: the same checks and steps as this module's own pages
      customersFor: (ctx) => reachOf(S, ctx).then((reach) => makeOps(S).customersFor(reach)),
      checkTerms: async (ctx, values, { customerId, type }) => makeOps(S).readTerms({ ...values, type }, { reach: await reachOf(S, ctx), customerId }),
      raise: (ctx, input) => makeOps(S).raise(ctx, input),
      approve: async (ctx, ref) => {
        const q = row(await db.get('SELECT * FROM requests_requests WHERE ref = ?', [String(ref)]));
        if (!q || !sees(await reachOf(S, ctx), q.customer_id)) return { kind: 'missing', message: 'There is no such request.' };
        return makeOps(S).approve(ctx, q);
      },
      twoPerson: (type) => makeOps(S).twoPerson(type),
    };
  },

  listen(S, on) {
    on('licence.registered', async (p) => {
      if (!p.request_id) return;
      const q = await S.db.get('SELECT * FROM requests_requests WHERE id = ?', [p.request_id]);
      if (!q || q.status !== 'approved') return;
      await S.db.update('requests_requests', q.id, { status: 'signed', signed_at: now(), licence_id: p.licence, updated_at: now() });
      await S.audit(null, 'request.signed', 'request', q.ref, { changes: changes({ status: q.status }, { status: 'signed' }) });
    });
    on('licence.delivered', async (p) => {
      const q = await S.db.get("SELECT * FROM requests_requests WHERE licence_id = ? AND status = 'signed'", [p.licence]);
      if (!q) return;
      await S.db.update('requests_requests', q.id, { status: 'delivered', delivered_at: now(), updated_at: now() });
      await S.audit(null, 'request.delivered', 'request', q.ref, { changes: changes({ status: q.status }, { status: 'delivered' }) });
    });
  },

  routes(r, S) {
    const db = S.db;
    const view = need(['requests.view', 'requests.raise']);
    const approver = need('requests.approve');
    const ops = makeOps(S);
    const { typeLabels, twoPerson, customersFor } = ops;
    const termsFields = async (v) => {
      const editions = await S.lists.items('editions');
      return html`<div class="form-grid">
${field('Edition', select('edition', editions.map((e) => ({ value: e.code, label: e.label })), v.edition ?? 'Enterprise'))}
${field('Starts', input('starts', v.starts, { type: 'date' }), 'Empty: the day of approval.')}
${field('Expires', input('expires', v.expires, { type: 'date' }), 'Empty: the usual length.')}
${field('Grace days', input('grace_days', v.grace_days ?? '', { type: 'number', max: 2 }), `0 to ${MAX_GRACE}.`)}
${SEAT_TYPES.map((t) => field(SEAT_LABELS[t], input(`seat_${t}`, v.seats?.[t] ?? 0, { type: 'number', max: 6 })))}
${field('Install id', input('install_id', v.install_id, { max: 100 }), 'Empty: the licence works on any installation.')}
${field('Licence it renews or changes', input('licence_ref', v.licence_ref, { max: 40, placeholder: 'LIC-2026-0001' }))}
</div>${field('Notes (printed in the licence)', textarea('notes', v.notes, { rows: 2, max: 500 }))}`;
    };
    const readTerms = ops.readTerms;
    const termsOf = (q) => ({ edition: q.edition, seats: q.seats, starts: q.starts, expires: q.expires, grace_days: q.grace_days, install_id: q.install_id, notes: q.notes, licence_ref: q.licence_ref });

    // The list (page kit, look A): search, state / type / customer / partner filters, sort, grouped by state, numbered,
    // paged in SQL. The reach (customerWhere) is the first condition, so nothing outside it is counted or shown.
    r.get('/requests', view, async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const w = customerWhere(reach, 'customer_id');
      const types = await typeLabels();
      const typeItems = await S.lists.items('request_types', { all: true });
      const STATE_OPTS = Object.entries(STATES).map(([value, label]) => ({ value, label }));
      const customers = (await db.all(`SELECT DISTINCT customer_id AS id, customer_name AS name FROM requests_requests WHERE ${w.sql} ORDER BY customer_name`, w.params))
        .filter((c, i, a) => a.findIndex((x) => Number(x.id) === Number(c.id)) === i);
      const partners = reach.staff ? (await db.all("SELECT DISTINCT partner_code AS v FROM requests_requests WHERE partner_code IS NOT NULL AND partner_code <> '' ORDER BY partner_code")).map((x) => x.v) : [];
      const filters = [
        { name: 'status', label: 'State', options: STATE_OPTS },
        { name: 'type', label: 'Type', options: typeItems.map((t) => ({ value: t.code, label: t.label })) },
        { name: 'customer', label: 'Customer', options: customers.map((c) => ({ value: String(c.id), label: c.name })) },
        ...(partners.length ? [{ name: 'partner', label: 'Partner', options: partners.map((p) => ({ value: p, label: p })) }] : []),
      ];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'new', label: 'Newest first' }, { value: 'old', label: 'Oldest first' }, { value: 'customer', label: 'Customer' }] };
      const ORDER = { new: 'created_at DESC, id DESC', old: 'created_at, id', customer: 'customer_name, created_at DESC, id DESC' };
      const state = listState(req.query, { filters, sort });
      const where = [w.sql];
      const params = [...w.params];
      const q = str(state.q, 100);
      if (q) { where.push('(ref LIKE ? OR customer_name LIKE ? OR raised_by_email LIKE ? OR licence_id LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
      if (state.filters.type) { where.push('type = ?'); params.push(state.filters.type); }
      if (state.filters.customer) { where.push('customer_id = ?'); params.push(Number(state.filters.customer) || 0); }
      if (state.filters.partner) { where.push('partner_code = ?'); params.push(state.filters.partner); }
      const counts = await sqlCounts(db, { from: 'requests_requests', where, params, col: 'status' });
      if (state.filters.status) { where.push('status = ?'); params.push(state.filters.status); }
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        const rows = (await db.all(`SELECT * FROM requests_requests WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, params)).map(row);
        return sendCsv(res, 'requests', rows, [['Request', (x) => x.ref], ['Type', (x) => types[x.type] ?? x.type], ['Customer', (x) => x.customer_name], ['Raised by', (x) => x.raised_by_email], ['Raised as', (x) => x.raised_as],
          ['Partner', (x) => x.partner_code], ['Edition', (x) => x.edition], ...SEAT_TYPES.map((t) => [SEAT_LABELS[t], (x) => x.seats[t] ?? 0]), ['Starts', (x) => x.starts], ['Expires', (x) => x.expires],
          ['Status', (x) => STATES[x.status]], ['Approved by', (x) => x.approved_by], ['Licence', (x) => x.licence_id], ['Created', (x) => x.created_at]]);
      }
      const result = await sqlPage(db, { from: 'requests_requests', where, params, order: ORDER[state.sort], state });
      result.rows = result.rows.map(row);
      const all = Number((await db.get(`SELECT COUNT(*) AS n FROM requests_requests WHERE ${w.sql}`, w.params))?.n ?? 0);
      render(ctx, {
        title: 'Requests', wide: true,
        body: listPage(ctx, {
          base: '/requests', eyebrow: 'Licences', title: 'Licence requests',
          intro: reach.staff ? 'Every request, newest first.' : 'Requests for your company and the customers you look after.',
          badges: [`${all} requests`, `${counts.requested ?? 0} waiting`],
          actions: String(html`${has(ctx.user, 'requests.raise') ? html`<a class="btn" href="${S.enabled.has('creation') ? '/create' : '/requests/new'}">${S.enabled.has('creation') ? 'Create a licence' : 'Ask for a licence'}</a>` : ''}${csvLink(ctx)}`),
          search: { placeholder: 'Request, customer, person or licence' }, filters, sort, state, result,
          groups: [filterGroup('/requests', req.query, state, { label: 'State', name: 'status', options: STATE_OPTS, counts })], groupsLabel: 'State',
          columns: [
            { key: 'ref', label: 'Request', width: 14, cls: 'mono', href: (x) => `/requests/${x.ref}` },
            { key: 'type', label: 'Type', width: 12, html: (x) => esc(types[x.type] ?? x.type) },
            { key: 'customer_name', label: 'Customer', width: 20 },
            { key: 'edition', label: 'Edition', width: 10 },
            { key: 'seats', label: 'Seats', width: 18, cls: 'wrap', html: (x) => esc(seatLine(x.seats)) },
            { key: 'status', label: 'State', width: 10, html: (x) => String(badge(STATES[x.status], STATE_KIND[x.status])) },
            { key: 'created_at', label: 'Asked', width: 10, html: (x) => String(html`${when(ctx, x.created_at)}`) },
          ],
          empty: { title: 'No requests yet.' },
        }),
      });
    });

    r.get('/requests/new', need('requests.raise'), async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const customers = await customersFor(reach);
      if (!customers.length) return ctx.redirect('/requests', 'There is no customer account you may ask for. The licence team links your e-mail address to your company.', 'warn');
      const types = await S.lists.items('request_types');
      render(ctx, {
        title: 'Ask for a licence', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/requests', 'Requests'], 'New'], title: 'Ask for a licence', lead: 'The licence team checks the request. You get an e-mail when it is approved, and can download the file once it is signed.' }),
        body: form(ctx, '/requests', html`<div class="form-grid">
${field('Customer', select('customer_id', customers.map((c) => ({ value: c.id, label: c.name })), req.query.customer ?? (customers.length === 1 ? customers[0].id : ''), { empty: 'Choose…', required: true }))}
${field('Type', select('type', types.map((t) => ({ value: t.code, label: t.label })), req.query.type ?? 'new'))}
</div>${await termsFields({ licence_ref: str(req.query.licence, 40) })}${field('Message to the licence team', textarea('message', '', { rows: 3, max: 4000 }))}<p>${button('Send the request')}</p>`),
      });
    });
    r.post('/requests', need('requests.raise'), async (req, res) => {
      const ctx = req.ctx;
      const customerId = Number(req.body.customer_id) || 0;
      const out = await ops.raise(ctx, { customerId, type: req.body.type, values: req.body, message: req.body.message });
      if (out.problem) return ctx.redirect(out.at === 'terms' ? `/requests/new?customer=${customerId}` : '/requests/new', out.problem, 'error');
      await ctx.redirect(`/requests/${out.ref}`, `Request ${out.ref} sent.`);
    });

    const load = async (ctx, ref) => {
      const q = row(await db.get('SELECT * FROM requests_requests WHERE ref = ?', [str(ref, 40)]));
      if (!q || !REF_RE.test(q.ref)) return null;
      return sees(await reachOf(S, ctx), q.customer_id) ? q : null;
    };
    r.get('/requests/:ref', view, async (req, res) => {
      const ctx = req.ctx;
      const q = await load(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      const reach = await reachOf(S, ctx);
      const comments = await db.all(`SELECT * FROM requests_comments WHERE request_id = ?${reach.staff ? '' : ' AND internal = 0'} ORDER BY id`, [q.id]);
      const types = await typeLabels();
      const canApprove = has(ctx.user, 'requests.approve') && q.status === 'requested';
      const two = await twoPerson(q.type);
      render(ctx, {
        title: q.ref, wide: true,
        hero: heroSlim({
          crumbs: [['/', 'Home'], ['/requests', 'Requests'], q.ref], title: `${q.ref}: ${types[q.type] ?? q.type}`, lead: q.customer_name, meta: badge(STATES[q.status], STATE_KIND[q.status]),
          actions: q.licence_id && ['signed', 'delivered'].includes(q.status) && S.enabled.has('register') ? html`<a class="btn on-navy" href="/licences/${q.licence_id}">Licence ${q.licence_id}</a>` : '',
        }),
        body: html`<div class="split"><div class="main">
<h2>Terms asked for</h2>${kv([['Edition', q.edition], ['Seats', seatLine(q.seats)], ['Starts', q.starts ? day(q.starts) : 'On approval'], ['Expires', q.expires ? day(q.expires) : 'The usual length'], ['Grace days', q.grace_days],
    ['Install id', q.install_id ?? 'Any installation'], ['Renews or changes', q.licence_ref], ['Notes', q.notes]])}
<h2>Comments</h2>${comments.length ? comments.map((c) => html`<div class="card"><p class="small muted">${c.author ?? 'Someone'}, ${when(ctx, c.created_at)}${Number(c.internal) ? ' (team only)' : ''}</p><div>${textBlock(c.body)}</div></div>`) : html`<p class="muted">No comments.</p>`}
${form(ctx, `/requests/${q.ref}/comments`, html`${field('Add a comment', textarea('body', '', { rows: 3, max: 4000, required: true }))}${reach.staff ? checkbox('internal', false, 'Team only (customers and partners do not see it)') : ''}<p>${button('Add', { kind: 'secondary' })}</p>`)}
</div><aside class="side"><section class="card"><h2>Request</h2>${kv([['Raised by', q.raised_by_email], ['Raised as', q.raised_as], ['Partner', q.partner_code], ['Asked', when(ctx, q.created_at)],
    ['Approvals', q.approvals.length ? q.approvals.map((a) => a.email).join(', ') : ''], ['Licence id', q.licence_id], ['Declined by', q.declined_by], ['Reason', q.decline_reason]])}</section>
${canApprove ? html`<section class="card"><h2>Decide</h2>${two ? html`<p class="small">This type needs two different approvers (${q.approvals.length} of 2 so far).</p>` : ''}
${form(ctx, `/requests/${q.ref}/approve`, html`<p>${button(two && q.approvals.length === 0 ? 'Approve (first of two)' : 'Approve and send to signing')}</p>`)}
${form(ctx, `/requests/${q.ref}/decline`, html`${field('Reason for declining', input('reason', '', { max: 1000 }))}<p>${button('Decline', { kind: 'secondary' })}</p>`)}</section>
<section class="card"><h2>Change the terms</h2><p class="small">Changing the terms starts the approvals again.</p>${form(ctx, `/requests/${q.ref}/terms`, html`${await termsFields(q)}<p>${button('Save the terms', { kind: 'secondary' })}</p>`)}</section>` : ''}
</aside></div>`,
      });
    });

    r.post('/requests/:ref/comments', view, async (req, res) => {
      const ctx = req.ctx;
      const q = await load(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      const body = str(req.body.body, 4000);
      if (!body) return ctx.redirect(`/requests/${q.ref}`, 'Write the comment first.', 'error');
      const internal = (await reachOf(S, ctx)).staff && checked(req.body.internal) ? 1 : 0;
      const id = await db.insert('requests_comments', { request_id: q.id, user_id: ctx.user.id, author: ctx.user.name, body, internal, created_at: now() });
      await ctx.audit('request.comment', 'request', q.ref, { comment: id, internal: Boolean(internal), changes: changes({}, { body }) });
      await ctx.redirect(`/requests/${q.ref}`, 'Comment added.');
    });

    r.post('/requests/:ref/terms', approver, async (req, res) => {
      const ctx = req.ctx;
      const q = await load(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      if (q.status !== 'requested') return ctx.redirect(`/requests/${q.ref}`, 'Only a request waiting for approval can change.', 'error');
      const t = await readTerms({ ...req.body, type: q.type }, { reach: await reachOf(S, ctx), customerId: q.customer_id });
      if (t.problem) return ctx.redirect(`/requests/${q.ref}`, t.problem, 'error');
      await db.update('requests_requests', q.id, { ...t.v, approvals: [], updated_at: now() });
      await ctx.audit('request.terms', 'request', q.ref, { changes: changes(flat(termsOf(q)), flat(t.v)) });
      await ctx.redirect(`/requests/${q.ref}`, 'Terms saved.');
    });

    r.post('/requests/:ref/approve', approver, async (req, res) => {
      const ctx = req.ctx;
      const q = await load(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      const out = await ops.approve(ctx, q);
      await ctx.redirect(`/requests/${q.ref}`, out.message, { decided: 'warn', again: 'warn', error: 'error' }[out.kind]);
    });

    r.post('/requests/:ref/decline', approver, async (req, res) => {
      const ctx = req.ctx;
      const q = await load(ctx, req.params.ref);
      if (!q) return notFound(ctx);
      if (q.status !== 'requested') return ctx.redirect(`/requests/${q.ref}`, 'This request is decided already.', 'warn');
      const reason = str(req.body.reason, 1000);
      if (!reason) return ctx.redirect(`/requests/${q.ref}`, 'Give a reason: the person who asked sees it.', 'error');
      await db.update('requests_requests', q.id, { status: 'declined', declined_by: ctx.user.email, decline_reason: reason, updated_at: now() });
      await ctx.audit('request.decline', 'request', q.ref, { changes: changes({ status: q.status, decline_reason: null }, { status: 'declined', decline_reason: reason }) });
      if (q.raised_by_email) await S.mail.queue({ to: q.raised_by_email, template: 'request.declined', vars: { ref: q.ref, customer: q.customer_name, reason } });
      await S.events.emit('request.declined', { request_id: q.id, ref: q.ref, customer_id: q.customer_id });
      await ctx.redirect(`/requests/${q.ref}`, 'Declined.');
    });
  },
};
