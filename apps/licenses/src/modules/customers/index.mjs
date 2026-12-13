// End-customer accounts (plan 6.2 module 1, named `customers` because `accounts` is the core people module): legal
// name, country, the partner that looks after them, contacts (linked to people by e-mail) and installations. Offers
// partners. the list of a partner's customers with their licence summary (API 3.1).
import { html, field, select, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, express } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { form, input, button, table, heroSlim, textarea } from '@ooa-portals/portal-core/ui.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { partnerOf } from '../../lib/partners.mjs';
import { iface, reachOf, sees, mayExport } from '../../lib/iface.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage } from '../../lib/listpage.mjs';
import { wantsCsv, csvLink, kv, countryOptions, countryLabel, validCountry, normEmail, actionButton } from '../../lib/bits.mjs';

const CODE_RE = /^[a-z0-9][a-z0-9._-]{0,59}$/i;
const FIELDS = ['name', 'legal_name', 'country', 'partner_code', 'partner_email', 'status', 'notes'];

export const customersModule = {
  id: 'customers',
  name: 'Customer accounts',
  migrations: [{
    id: '001',
    tables: [
      tbl('customers_accounts', {
        id: 'id', name: 'str:200!', legal_name: 'str:200', country: 'str:2', partner_code: 'str:60', partner_email: 'str:254',
        status: "str:20!='active'", notes: 'text', created_by: 'ref', created_at: 'time!', updated_at: 'time!',
      }, { indexes: [['partner_code'], ['country'], ['name']] }),
      tbl('customers_contacts', { id: 'id', customer_id: 'ref!', email: 'str:254!', name: 'str:200', role: "str:40!='main'", created_at: 'time!' },
        { unique: [['customer_id', 'email']], indexes: [['email']] }),
      tbl('customers_installs', { id: 'id', customer_id: 'ref!', install_id: 'str:100!', environment: "str:40!='production'", label: 'str:200', created_at: 'time!' },
        { unique: [['install_id']], indexes: [['customer_id']] }),
    ],
  }],
  permissions: [
    { key: 'customers.view', label: 'See every customer account', group: 'Licences' },
    { key: 'customers.manage', label: 'Add and change customer accounts, contacts and installations', group: 'Licences' },
    { key: 'customers.mine', label: 'See own customer accounts (customers and partners)', group: 'Licences' },
  ],
  roles: [
    { code: 'admin', grants: { 'customers.view': 'all', 'customers.manage': 'all' } },
    { ...R.licence_manager, grants: { 'customers.view': 'all', 'customers.manage': 'all' } },
    { ...R.licence_support, grants: { 'customers.view': 'all' } },
    { ...R.licence_finance, grants: { 'customers.view': 'all' } },
    { ...R.member, grants: { 'customers.mine': 'all' } },
  ],
  lists: [
    { name: 'contact_roles', label: 'Contact roles', items: [{ code: 'main', label: 'Main contact' }, { code: 'technical', label: 'Technical' }, { code: 'billing', label: 'Billing' }, { code: 'other', label: 'Other' }] },
    { name: 'environments', label: 'Installation environments', items: [{ code: 'production', label: 'Production' }, { code: 'nonproduction', label: 'Non-production' }, { code: 'other', label: 'Other' }] },
  ],
  menu: () => [{ href: '/customers', label: 'Customers', group: 'Customers', icon: 'building', perm: ['customers.view', 'customers.mine'], order: 10 }],
  tiles: (ctx) => [{ href: '/customers', icon: 'users', title: 'Customers', desc: has(ctx.user, 'customers.view') ? 'Customer accounts, contacts and installations' : 'Your company, its contacts and installations', perm: ['customers.view', 'customers.mine'] }],

  /** The interface for other modules (contract.md). */
  api(S) {
    const db = S.db;
    return {
      /** What a person who is not staff reaches: their own customers by e-mail, and their partner company's customers. */
      async reach(user) {
        const email = normEmail(user.email);
        const own = (await db.all("SELECT c.customer_id FROM customers_contacts c JOIN customers_accounts a ON a.id = c.customer_id WHERE c.email = ? AND a.status = 'active'", [email])).map((r) => Number(r.customer_id));
        const p = await partnerOf(S, email);
        const viaPartner = p.partner ? (await db.all("SELECT id FROM customers_accounts WHERE partner_code = ? AND status = 'active'", [p.partner.code])).map((r) => Number(r.id)) : [];
        return { customerIds: [...new Set([...own, ...viaPartner])], ownCustomerIds: own, partner: p.partner, partnerConnected: p.connected, partnerError: Boolean(p.error) };
      },
      get: (id) => db.get('SELECT * FROM customers_accounts WHERE id = ?', [Number(id)]),
      /** Accounts by id (null = all), by name. */
      async list(ids = null) {
        if (ids && !ids.length) return [];
        return ids ? db.all(`SELECT * FROM customers_accounts WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY name`, ids) : db.all('SELECT * FROM customers_accounts ORDER BY name');
      },
      byPartner: (code) => db.all('SELECT * FROM customers_accounts WHERE partner_code = ? ORDER BY name', [code]),
      /** The e-mail addresses of a customer's contacts. */
      async contacts(id) { return (await db.all('SELECT email, name, role FROM customers_contacts WHERE customer_id = ? ORDER BY id', [Number(id)])); },
      /** The name a licence carries: the legal name, else the name. */
      async licenceName(id) { const a = await db.get('SELECT name, legal_name FROM customers_accounts WHERE id = ?', [Number(id)]); return a ? (a.legal_name || a.name) : null; },
    };
  },

  routes(r, S) {
    const db = S.db;
    const lists = S.lists;

    // ---- API 3.1: a partner's customers with their licence summary (key: partners) ----
    r.get('/api/service/partner-customers', express.json(), needService(S.config.serviceKeys, 'partners'), async (req, res) => {
      const code = str(req.query.partner, 60);
      if (!code || !CODE_RE.test(code)) return res.status(400).json({ error: 'bad_request', detail: 'partner=<code> is needed' });
      const rows = await db.all("SELECT * FROM customers_accounts WHERE partner_code = ? AND status = 'active' ORDER BY name", [code]);
      const reg = iface(S, 'register');
      const sums = reg ? await reg.summaryFor(rows.map((x) => Number(x.id))) : {};
      res.json({
        customers: rows.map((x) => {
          const s = sums[x.id] ?? { active: 0, expiring_30: 0, expired: 0, next_expiry: null };
          return { id: Number(x.id), name: x.name, country: x.country ?? '', licences: { active: s.active, expiring_30: s.expiring_30, expired: s.expired }, next_expiry: s.next_expiry };
        }),
      });
    });

    const view = need(['customers.view', 'customers.mine']);
    const manage = need('customers.manage');
    const editForm = async (ctx, a, action) => form(ctx, action, html`<div class="form-grid">
${field('Name', input('name', a.name, { required: true }))}
${field('Legal name (on the licence)', input('legal_name', a.legal_name), 'Leave empty to use the name.')}
${field('Country', select('country', countryOptions(), a.country, { empty: 'Choose…' }))}
${field('Partner code', input('partner_code', a.partner_code, { max: 60 }), 'The partner company that looks after this customer (its code on partners.). Empty: a direct customer.')}
${field('Partner contact e-mail', input('partner_email', a.partner_email, { type: 'email', max: 254 }), 'Gets the expiry reminders for this customer.')}
${field('Status', select('status', [{ value: 'active', label: 'Active' }, { value: 'ended', label: 'Ended' }], a.status ?? 'active'))}
</div>${field('Notes', textarea('notes', a.notes, { rows: 3, max: 4000 }))}<p>${button('Save')}</p>`);
    const readForm = (b) => ({
      name: str(b.name, 200), legal_name: str(b.legal_name, 200) || null, country: str(b.country, 2).toUpperCase() || null,
      partner_code: str(b.partner_code, 60) || null, partner_email: normEmail(b.partner_email) || null, status: b.status === 'ended' ? 'ended' : 'active', notes: str(b.notes, 4000) || null,
    });
    const problem = (v) => (!v.name ? 'Give a name.' : !validCountry(v.country ?? '') ? 'Choose a country from the list (or Other).'
      : v.partner_code && !CODE_RE.test(v.partner_code) ? 'The partner code has letters, digits, dot, dash and underscore only.'
        : v.partner_email && !validEmail(v.partner_email) ? 'The partner e-mail address is not valid.' : null);

    // The list (page kit, look A): search, country / partner / status filters, sort, grouped by status, numbered,
    // paged in SQL. The scope (reach) is the first condition, so filters, counts and the CSV never go past it.
    r.get('/customers', view, async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const scope = ['1 = 1'];
      const scopeParams = [];
      if (!reach.staff) { if (!reach.customerIds.length) scope.push('1 = 0'); else { scope.push(`id IN (${reach.customerIds.map(() => '?').join(', ')})`); scopeParams.push(...reach.customerIds); } }
      const distinct = async (col) => (await db.all(`SELECT DISTINCT ${col} AS v FROM customers_accounts WHERE ${scope.join(' AND ')} AND ${col} IS NOT NULL AND ${col} <> '' ORDER BY ${col}`, scopeParams)).map((x) => x.v);
      const STATUS = [{ value: 'active', label: 'Active' }, { value: 'ended', label: 'Ended' }];
      const filters = [
        { name: 'status', label: 'Status', options: STATUS },
        { name: 'country', label: 'Country', options: (await distinct('country')).map((c) => ({ value: c, label: countryLabel(c) })) },
        ...(reach.staff || reach.partner ? [{ name: 'partner', label: 'Partner', options: [{ value: 'direct', label: 'Direct' }, ...(await distinct('partner_code')).map((c) => ({ value: c, label: c }))] }] : []),
      ];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'name', label: 'Name' }, { value: 'new', label: 'Newest first' }, { value: 'country', label: 'Country' }] };
      const ORDER = { name: 'name, id', new: 'created_at DESC, id DESC', country: 'country, name, id' };
      const state = listState(req.query, { filters, sort });
      const where = [...scope];
      const params = [...scopeParams];
      const q = str(state.q, 100);
      if (q) { where.push('(name LIKE ? OR legal_name LIKE ? OR partner_code LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (state.filters.country) { where.push('country = ?'); params.push(state.filters.country); }
      if (state.filters.partner === 'direct') where.push("(partner_code IS NULL OR partner_code = '')");
      else if (state.filters.partner) { where.push('partner_code = ?'); params.push(state.filters.partner); }
      const countsWhere = [...where];
      const countsParams = [...params];
      if (state.filters.status) { where.push('status = ?'); params.push(state.filters.status); }
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        const rows = await db.all(`SELECT * FROM customers_accounts WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, params);
        return sendCsv(res, 'customers', rows, [['Id', (x) => x.id], ['Name', (x) => x.name], ['Legal name', (x) => x.legal_name], ['Country', (x) => x.country], ['Partner', (x) => x.partner_code], ['Partner e-mail', (x) => x.partner_email], ['Status', (x) => x.status], ['Created', (x) => x.created_at]]);
      }
      const result = await sqlPage(db, { from: 'customers_accounts', where, params, order: ORDER[state.sort], state });
      const counts = await sqlCounts(db, { from: 'customers_accounts', where: countsWhere, params: countsParams, col: 'status' });
      const total = await sqlCounts(db, { from: 'customers_accounts', where: scope, params: scopeParams, col: 'status' });
      render(ctx, {
        title: 'Customers', wide: true,
        body: listPage(ctx, {
          base: '/customers', eyebrow: 'Customers', title: 'Customers',
          intro: reach.staff ? 'Every end customer, direct or through a partner.' : reach.partner ? `Your company and the customers of ${reach.partner.name}.` : 'Your company.',
          badges: [`${Object.values(total).reduce((a, b) => a + b, 0)} customers`],
          actions: String(html`${has(ctx.user, 'customers.manage') ? html`<a class="btn" href="/customers/new">New customer</a>` : ''}${csvLink(ctx)}`),
          search: { placeholder: 'Name or partner code' }, filters, sort, state, result,
          groups: [filterGroup('/customers', req.query, state, { label: 'Status', name: 'status', options: STATUS, counts })], groupsLabel: 'Status',
          columns: [
            { key: 'name', label: 'Name', width: 34, href: (x) => `/customers/${x.id}` },
            { key: 'country', label: 'Country', width: 18, html: (x) => esc(countryLabel(x.country)) },
            { key: 'partner_code', label: 'Partner', width: 18, html: (x) => esc(x.partner_code || 'Direct') },
            { key: 'status', label: 'Status', width: 12, html: (x) => `<span class="ok-tag">${esc(STATUS.find((s) => s.value === x.status)?.label ?? x.status)}</span>` },
          ],
          empty: { title: reach.staff ? 'No customers yet.' : 'No customer account is linked to your e-mail address yet. Ask the licence team.' },
        }),
      });
    });

    r.get('/customers/new', manage, async (req, res) => {
      const ctx = req.ctx;
      render(ctx, { title: 'New customer', hero: heroSlim({ crumbs: [['/', 'Home'], ['/customers', 'Customers'], 'New'], title: 'New customer' }), body: await editForm(ctx, {}, '/customers') });
    });
    r.post('/customers', manage, async (req, res) => {
      const ctx = req.ctx;
      const v = readForm(req.body);
      const p = problem(v);
      if (p) return ctx.redirect('/customers/new', p, 'error');
      const id = await db.insert('customers_accounts', { ...v, created_by: ctx.user.id, created_at: now(), updated_at: now() });
      await ctx.audit('customer.create', 'customer', id, { changes: changes({}, v) });
      await S.events.emit('customer.created', { id, name: v.name, partner_code: v.partner_code });
      await ctx.redirect(`/customers/${id}`, 'Customer added.');
    });

    const load = async (ctx, id) => {
      const a = await db.get('SELECT * FROM customers_accounts WHERE id = ?', [int(id) ?? 0]);
      if (!a) return null;
      return sees(await reachOf(S, ctx), a.id) ? a : null;
    };
    r.get('/customers/:id', view, async (req, res) => {
      const ctx = req.ctx;
      const a = await load(ctx, req.params.id);
      if (!a) return notFound(ctx);
      const reach = await reachOf(S, ctx);
      const contacts = await db.all('SELECT * FROM customers_contacts WHERE customer_id = ? ORDER BY id', [a.id]);
      const installs = await db.all('SELECT * FROM customers_installs WHERE customer_id = ? ORDER BY id', [a.id]);
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        if (req.query.list === 'installs') return sendCsv(res, `installs-${a.id}`, installs, [['Install id', (x) => x.install_id], ['Environment', (x) => x.environment], ['Label', (x) => x.label], ['Added', (x) => x.created_at]]);
        return sendCsv(res, `contacts-${a.id}`, contacts, [['E-mail', (x) => x.email], ['Name', (x) => x.name], ['Role', (x) => x.role], ['Added', (x) => x.created_at]]);
      }
      const mng = has(ctx.user, 'customers.manage');
      const roles = await lists.items('contact_roles');
      const envs = await lists.items('environments');
      const roleLabel = Object.fromEntries((await lists.items('contact_roles', { all: true })).map((x) => [x.code, x.label]));
      const envLabel = Object.fromEntries((await lists.items('environments', { all: true })).map((x) => [x.code, x.label]));
      // product downloads and download keys, when the entitlements module is on
      const more = (await iface(S, 'entitlements')?.customerSection(ctx, a)) ?? '';
      render(ctx, {
        title: a.name, wide: true,
        hero: heroSlim({
          crumbs: [['/', 'Home'], ['/customers', 'Customers'], a.name], title: a.name, lead: a.legal_name && a.legal_name !== a.name ? a.legal_name : '',
          actions: html`${S.enabled.has('register') ? html`<a class="btn on-navy" href="/licences?customer=${a.id}">Licences</a>` : ''} ${S.enabled.has('requests') ? html`<a class="btn on-navy" href="/requests/new?customer=${a.id}">Ask for a licence</a>` : ''}`,
        }),
        body: html`<div class="split"><div class="main">
<section class="section-head"><h2>Contacts</h2><a class="btn secondary small" href="/customers/${a.id}?format=csv&list=contacts">Export CSV</a></section>
<p class="small muted">People sign in with their oneofficeautomation.com account; the e-mail address links them to this customer.</p>
${table(contacts, [
    { label: 'E-mail', cell: (x) => x.email }, { label: 'Name', cell: (x) => x.name }, { label: 'Role', cell: (x) => roleLabel[x.role] ?? x.role },
    ...(mng ? [{ label: '', cell: (x) => actionButton(ctx, `/customers/${a.id}/contacts/${x.id}/remove`, 'Remove') }] : []),
  ], { empty: 'No contacts yet.' })}
${mng ? form(ctx, `/customers/${a.id}/contacts`, html`<div class="filters">${input('email', '', { type: 'email', required: true, placeholder: 'E-mail address', max: 254 })}${input('name', '', { placeholder: 'Name' })}${select('role', roles.map((x) => ({ value: x.code, label: x.label })), 'main')}${button('Add contact', { kind: 'secondary' })}</div>`) : ''}
<section class="section-head"><h2>Installations</h2><a class="btn secondary small" href="/customers/${a.id}?format=csv&list=installs">Export CSV</a></section>
<p class="small muted">The install id is shown in One CommandCenter under Manage &gt; Licenses. A licence with an install id works only there.</p>
${table(installs, [
    { label: 'Install id', cell: (x) => html`<span class="mono">${x.install_id}</span>` }, { label: 'Environment', cell: (x) => envLabel[x.environment] ?? x.environment }, { label: 'Label', cell: (x) => x.label },
    ...(mng ? [{ label: '', cell: (x) => actionButton(ctx, `/customers/${a.id}/installs/${x.id}/remove`, 'Remove') }] : []),
  ], { empty: 'No installations recorded.' })}
${mng ? form(ctx, `/customers/${a.id}/installs`, html`<div class="filters">${input('install_id', '', { required: true, placeholder: 'Install id', max: 100 })}${select('environment', envs.map((x) => ({ value: x.code, label: x.label })), 'production')}${input('label', '', { placeholder: 'Label (optional)' })}${button('Add installation', { kind: 'secondary' })}</div>`) : ''}
${more}
</div><aside class="side"><section class="card"><h2>Account</h2>${kv([['Country', countryLabel(a.country)], ['Partner', a.partner_code ?? 'Direct customer'], ['Partner contact', reach.staff ? a.partner_email : ''], ['Status', a.status], ['Notes', reach.staff ? a.notes : '']])}</section>
${mng ? html`<section class="card"><h2>Change</h2>${await editForm(ctx, a, `/customers/${a.id}`)}</section>` : ''}</aside></div>`,
      });
    });

    r.post('/customers/:id', manage, async (req, res) => {
      const ctx = req.ctx;
      const a = await load(ctx, req.params.id);
      if (!a) return notFound(ctx);
      const v = readForm(req.body);
      const p = problem(v);
      if (p) return ctx.redirect(`/customers/${a.id}`, p, 'error');
      await db.update('customers_accounts', a.id, { ...v, updated_at: now() });
      await ctx.audit('customer.update', 'customer', a.id, { changes: changes(Object.fromEntries(FIELDS.map((k) => [k, a[k]])), v) });
      await ctx.redirect(`/customers/${a.id}`, 'Saved.');
    });

    r.post('/customers/:id/contacts', manage, async (req, res) => {
      const ctx = req.ctx;
      const a = await load(ctx, req.params.id);
      if (!a) return notFound(ctx);
      const email = normEmail(req.body.email);
      if (!validEmail(email)) return ctx.redirect(`/customers/${a.id}`, 'The e-mail address is not valid.', 'error');
      if (await db.get('SELECT id FROM customers_contacts WHERE customer_id = ? AND email = ?', [a.id, email])) return ctx.redirect(`/customers/${a.id}`, 'That contact is there already.', 'warn');
      const role = (await lists.items('contact_roles')).some((x) => x.code === req.body.role) ? req.body.role : 'other';
      const v = { email, name: str(req.body.name, 200) || null, role };
      const id = await db.insert('customers_contacts', { customer_id: a.id, ...v, created_at: now() });
      await ctx.audit('customer.contact_add', 'customer', a.id, { contact: id, changes: changes({}, v) });
      await ctx.redirect(`/customers/${a.id}`, 'Contact added.');
    });
    r.post('/customers/:id/contacts/:cid/remove', manage, async (req, res) => {
      const ctx = req.ctx;
      const a = await load(ctx, req.params.id);
      const c = a && await db.get('SELECT * FROM customers_contacts WHERE id = ? AND customer_id = ?', [int(req.params.cid) ?? 0, a.id]);
      if (!c) return notFound(ctx);
      await db.run('DELETE FROM customers_contacts WHERE id = ?', [c.id]);
      await ctx.audit('customer.contact_remove', 'customer', a.id, { contact: c.id, changes: changes({ email: c.email, name: c.name, role: c.role }, { email: null, name: null, role: null }) });
      await ctx.redirect(`/customers/${a.id}`, 'Contact removed.');
    });
    r.post('/customers/:id/installs', manage, async (req, res) => {
      const ctx = req.ctx;
      const a = await load(ctx, req.params.id);
      if (!a) return notFound(ctx);
      const installId = str(req.body.install_id, 100);
      if (!installId || !/^[\w.:-]+$/.test(installId)) return ctx.redirect(`/customers/${a.id}`, 'Give the install id as shown in Manage > Licenses.', 'error');
      if (await db.get('SELECT id FROM customers_installs WHERE install_id = ?', [installId])) return ctx.redirect(`/customers/${a.id}`, 'That install id is recorded already.', 'warn');
      const environment = (await lists.items('environments')).some((x) => x.code === req.body.environment) ? req.body.environment : 'other';
      const v = { install_id: installId, environment, label: str(req.body.label, 200) || null };
      const id = await db.insert('customers_installs', { customer_id: a.id, ...v, created_at: now() });
      await ctx.audit('customer.install_add', 'customer', a.id, { install: id, changes: changes({}, v) });
      await ctx.redirect(`/customers/${a.id}`, 'Installation added.');
    });
    r.post('/customers/:id/installs/:iid/remove', manage, async (req, res) => {
      const ctx = req.ctx;
      const a = await load(ctx, req.params.id);
      const i = a && await db.get('SELECT * FROM customers_installs WHERE id = ? AND customer_id = ?', [int(req.params.iid) ?? 0, a.id]);
      if (!i) return notFound(ctx);
      await db.run('DELETE FROM customers_installs WHERE id = ?', [i.id]);
      await ctx.audit('customer.install_remove', 'customer', a.id, { install: i.id, changes: changes({ install_id: i.install_id, environment: i.environment }, { install_id: null, environment: null }) });
      await ctx.redirect(`/customers/${a.id}`, 'Installation removed.');
    });
  },
};
