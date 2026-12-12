// Reminders (plan 6.2 module 6): e-mails 30 and 7 days before a licence expires and once in its grace days, to the
// customer's contacts and their partner, like the product's own warnings. Each goes once (reminders_sent). Settings
// per customer: off, extra addresses, partner or not. Sends event licence.expiring for integrations.
import { html, field, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, table, heroSlim, checkbox, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage } from '../../lib/listpage.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { iface, reachOf, mayExport } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, actionButton, normEmail } from '../../lib/bits.mjs';
import { today, daysBetween, showDay } from '../../lib/licence.mjs';

export const KINDS = { d30: '30 days before', d7: '7 days before', grace: 'In grace' };
/** Which reminder is due for a licence on a day, or null. */
export function dueKind(l, day) {
  const left = daysBetween(day, l.expires);
  if (left < 0) return -left <= Number(l.grace_days ?? 0) ? 'grace' : null;
  if (left <= 7) return 'd7';
  if (left <= 30) return 'd30';
  return null;
}

/** Sends what is due today; returns how many reminders went out. */
export async function sendReminders(S, day = today()) {
  const reg = iface(S, 'register');
  if (!reg) return 0;
  const cs = iface(S, 'customers');
  const db = S.db;
  let n = 0;
  for (const l of await reg.active()) {
    const kind = dueKind(l, day);
    if (!kind || !l.customer_id) continue;
    if (await db.get('SELECT id FROM reminders_sent WHERE licence_id = ? AND kind = ?', [l.licence_id, kind])) continue;
    const set = await db.get('SELECT * FROM reminders_settings WHERE customer_id = ?', [l.customer_id]);
    if (set && !Number(set.enabled)) continue;
    const to = new Set();
    if (cs) for (const c of await cs.contacts(l.customer_id)) to.add(normEmail(c.email));
    const acct = cs ? await cs.get(l.customer_id) : null;
    if (acct?.partner_email && (!set || Number(set.to_partner))) to.add(normEmail(acct.partner_email));
    for (const e of String(set?.extra_emails ?? '').split(/[,\s]+/).map(normEmail).filter(validEmail)) to.add(e);
    const list = [...to].filter(validEmail);
    // recorded first, so that a second runner never sends it twice
    try { await db.insert('reminders_sent', { licence_id: l.licence_id, customer_id: l.customer_id, kind, sent_to: list.join(', ').slice(0, 2000), expires: l.expires, created_at: now() }); } catch { continue; }
    const left = daysBetween(day, l.expires);
    for (const e of list) {
      await S.mail.queue({ to: e, template: kind === 'grace' ? 'reminder.grace' : 'reminder.expiring', vars: { licence: l.licence_id, customer: l.customer_name, edition: l.edition, expires: showDay(l.expires), days: Math.abs(left), grace: l.grace_days } });
    }
    await S.audit(null, 'reminder.sent', 'licence', l.licence_id, { kind, to: list });
    await S.events.emit('licence.expiring', { licence: l.licence_id, customer_id: l.customer_id, kind, expires: l.expires, days_left: left });
    n += 1;
  }
  return n;
}

export const remindersModule = {
  id: 'reminders',
  name: 'Expiry reminders',
  migrations: [{
    id: '001',
    tables: [
      tbl('reminders_sent', { id: 'id', licence_id: 'str:40!', customer_id: 'ref', kind: 'str:10!', sent_to: 'text', expires: 'date', created_at: 'time!' }, { unique: [['licence_id', 'kind']], indexes: [['created_at']] }),
      tbl('reminders_settings', { id: 'id', customer_id: 'ref!', enabled: 'bool!=1', to_partner: 'bool!=1', extra_emails: 'str:1000', updated_at: 'time!' }, { unique: [['customer_id']] }),
    ],
  }],
  permissions: [{ key: 'reminders.manage', label: 'See sent reminders, change reminder settings, send now', group: 'Licences' }],
  roles: [{ code: 'admin', grants: { 'reminders.manage': 'all' } }, { ...R.licence_manager, grants: { 'reminders.manage': 'all' } }],
  templates: [
    { key: 'reminder.expiring', label: 'Licence expiring', subject: 'Licence {{licence}} expires on {{expires}}', body: 'Hello,\n\nThe licence {{licence}} for {{customer}} ({{edition}}) expires on {{expires}}, in {{days}} days. After that the product keeps working for {{grace}} grace days.\nAsk for a renewal: {{site}}/requests/new?type=renewal&licence={{licence}}\n' },
    { key: 'reminder.grace', label: 'Licence in grace', subject: 'Licence {{licence}} has expired', body: 'Hello,\n\nThe licence {{licence}} for {{customer}} ({{edition}}) expired on {{expires}}. The product works for {{grace}} grace days after that date; then it stops.\nAsk for a renewal: {{site}}/requests/new?type=renewal&licence={{licence}}\n' },
  ],
  menu: () => [{ href: '/reminders', label: 'Reminders', icon: 'bell', group: 'Licences', perm: 'reminders.manage', order: 50 }],
  jobs: [{ name: 'send', every: 3600000, run: (S) => sendReminders(S) }],

  routes(r, S) {
    const db = S.db;
    const manage = need('reminders.manage');
    // Sent reminders (page kit, look A): search, kind / expiry-window filters, sort, grouped by kind, numbered, paged in
    // SQL; the settings per customer follow below the list.
    r.get('/reminders', manage, async (req, res) => {
      const ctx = req.ctx;
      const KIND_OPTS = Object.entries(KINDS).map(([value, label]) => ({ value, label }));
      const WINDOW = [{ value: 'past', label: 'Already ended' }, { value: '30', label: 'In the next 30 days' }, { value: '90', label: 'In the next 90 days' }];
      const filters = [{ name: 'kind', label: 'Reminder', options: KIND_OPTS }, { name: 'expiry', label: 'Licence expires', options: WINDOW }];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'new', label: 'Newest first' }, { value: 'expires', label: 'Expires soonest' }] };
      const ORDER = { new: 'id DESC', expires: 'expires, id DESC' };
      const state = listState(req.query, { filters, sort });
      const where = ['1 = 1'];
      const params = [];
      const q = str(state.q, 100);
      if (q) { where.push('(licence_id LIKE ? OR sent_to LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
      const t = new Date().toISOString().slice(0, 10);
      const plus = (n) => new Date(Date.parse(`${t}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
      if (state.filters.expiry === 'past') { where.push('expires < ?'); params.push(t); }
      else if (state.filters.expiry) { where.push('expires >= ? AND expires <= ?'); params.push(t, plus(Number(state.filters.expiry))); }
      const counts = await sqlCounts(db, { from: 'reminders_sent', where, params, col: 'kind' });
      if (state.filters.kind) { where.push('kind = ?'); params.push(state.filters.kind); }
      if (wantsCsv(req)) {
        if (!mayExport(ctx, await reachOf(S, ctx))) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        const rows = await db.all(`SELECT * FROM reminders_sent WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, params);
        return sendCsv(res, 'reminders', rows, [['Licence', (x) => x.licence_id], ['Reminder', (x) => KINDS[x.kind]], ['Expires', (x) => x.expires], ['Sent to', (x) => x.sent_to], ['When', (x) => x.created_at]]);
      }
      const result = await sqlPage(db, { from: 'reminders_sent', where, params, order: ORDER[state.sort], state });
      const settings = await db.all('SELECT * FROM reminders_settings ORDER BY customer_id');
      const cs = iface(S, 'customers');
      const names = Object.fromEntries((cs ? await cs.list() : []).map((c) => [c.id, c.name]));
      const list = listPage(ctx, {
        base: '/reminders', eyebrow: 'Licences', title: 'Expiry reminders',
        intro: 'Sent 30 and 7 days before a licence expires and once in its grace days, to the customer\'s contacts and their partner. Each goes once.',
        actions: String(html`${actionButton(ctx, '/reminders/run', 'Send what is due now', { kind: '' })}${csvLink(ctx)}`),
        search: { placeholder: 'Licence or e-mail address' }, filters, sort, state, result,
        groups: [filterGroup('/reminders', req.query, state, { label: 'Reminder', name: 'kind', options: KIND_OPTS, counts })], groupsLabel: 'Reminder',
        columns: [
          { key: 'licence_id', label: 'Licence', width: 18, cls: 'mono', html: (x) => (S.enabled.has('register') ? `<a href="/licences/${esc(x.licence_id)}">${esc(x.licence_id)}</a>` : esc(x.licence_id)) },
          { key: 'kind', label: 'Reminder', width: 16, html: (x) => esc(KINDS[x.kind] ?? x.kind) },
          { key: 'expires', label: 'Expires', width: 14, html: (x) => esc(showDay(x.expires)) },
          { key: 'sent_to', label: 'Sent to', width: 30, cls: 'wrap' },
          { key: 'created_at', label: 'When', width: 14, html: (x) => String(html`${when(ctx, x.created_at)}`) },
        ],
        empty: { title: 'No reminders sent yet.' },
      });
      render(ctx, {
        title: 'Reminders', wide: true,
        body: html`${list}<section class="ok-section"><h2>Settings per customer</h2><p class="small muted">Customers without settings get every reminder, and their partner too.</p>
${table(settings, [{ label: 'Customer', cell: (x) => html`<a href="/reminders/customers/${x.customer_id}">${names[x.customer_id] ?? x.customer_id}</a>` }, { label: 'Reminders', cell: (x) => (Number(x.enabled) ? 'On' : 'Off') },
    { label: 'Partner', cell: (x) => (Number(x.to_partner) ? 'Yes' : 'No') }, { label: 'Also to', cell: (x) => x.extra_emails }], { empty: 'Every customer has the usual reminders.' })}
${cs ? html`<form class="filters" method="get" action="/reminders/customers"><select name="customer" aria-label="Customer">${Object.entries(names).map(([id, name]) => html`<option value="${id}">${name}</option>`)}</select><button class="btn secondary">Change a customer's settings</button></form>` : ''}</section>`,
      });
    });
    r.post('/reminders/run', manage, async (req, res) => {
      const ctx = req.ctx;
      const n = await sendReminders(S);
      await ctx.audit('reminder.run', 'reminders', null, { sent: n });
      await ctx.redirect('/reminders', `${n} reminder${n === 1 ? '' : 's'} sent.`);
    });
    r.get('/reminders/customers', manage, (req, res) => res.redirect(303, `/reminders/customers/${int(req.query.customer) ?? 0}`));
    const customer = async (id) => { const cs = iface(S, 'customers'); return cs ? cs.get(id) : null; };
    r.get('/reminders/customers/:id', manage, async (req, res) => {
      const ctx = req.ctx;
      const c = await customer(int(req.params.id) ?? 0);
      if (!c) return notFound(ctx);
      const s = await db.get('SELECT * FROM reminders_settings WHERE customer_id = ?', [c.id]) ?? { enabled: 1, to_partner: 1, extra_emails: '' };
      render(ctx, {
        title: `Reminders: ${c.name}`,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/reminders', 'Reminders'], c.name], title: `Reminders for ${c.name}` }),
        body: form(ctx, `/reminders/customers/${c.id}`, html`${checkbox('enabled', Number(s.enabled), 'Send expiry reminders')}
${checkbox('to_partner', Number(s.to_partner), `Also to the partner${c.partner_email ? ` (${c.partner_email})` : ''}`)}
${field('Also to (e-mail addresses, comma between)', input('extra_emails', s.extra_emails, { max: 1000 }))}<p>${button('Save')}</p>`),
      });
    });
    r.post('/reminders/customers/:id', manage, async (req, res) => {
      const ctx = req.ctx;
      const c = await customer(int(req.params.id) ?? 0);
      if (!c) return notFound(ctx);
      const extras = str(req.body.extra_emails, 1000).split(/[,\s]+/).map(normEmail).filter(Boolean);
      if (extras.some((e) => !validEmail(e))) return ctx.redirect(`/reminders/customers/${c.id}`, 'One of the e-mail addresses is not valid.', 'error');
      const before = await db.get('SELECT enabled, to_partner, extra_emails FROM reminders_settings WHERE customer_id = ?', [c.id]) ?? { enabled: 1, to_partner: 1, extra_emails: '' };
      const after = { enabled: checked(req.body.enabled) ? 1 : 0, to_partner: checked(req.body.to_partner) ? 1 : 0, extra_emails: extras.join(', ') };
      await db.upsert('reminders_settings', { customer_id: c.id }, { ...after, updated_at: now() });
      await ctx.audit('reminder.settings', 'customer', c.id, { changes: changes(before, after) });
      await ctx.redirect('/reminders', 'Saved.');
    });
  },
};
