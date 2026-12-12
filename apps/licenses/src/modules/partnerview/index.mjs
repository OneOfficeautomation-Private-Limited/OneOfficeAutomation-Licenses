// The partner's view (plan 6.2 module 7): a partner's people see their own customers, those customers' licences and
// requests, and ask for licences on their behalf (DP3). Who belongs to which partner company comes from partners.
// (API 2.3, through lib/partners.mjs); the customers are those whose partner code is that company's code.
import { html, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need } from '@ooa-portals/portal-core/app.mjs';
import { table, heroSlim, emptyState, badge } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, applyList, filterGroup, listPage } from '../../lib/listpage.mjs';
import { R } from '../../lib/roles.mjs';
import { partnerOf } from '../../lib/partners.mjs';
import { iface, isStaff } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, stateBadge, day, countryLabel } from '../../lib/bits.mjs';
import { stateOf, STATE_LABELS } from '../../lib/licence.mjs';

export const partnerviewModule = {
  id: 'partnerview',
  name: 'Partner view',
  permissions: [{ key: 'partnerview.use', label: 'Open the partner view (partner people)', group: 'Licences' }],
  roles: [{ ...R.member, grants: { 'partnerview.use': 'all' } }],
  menu: () => [{ href: '/partner', label: 'My customers', icon: 'handshake', group: 'Customers', perm: 'partnerview.use', order: 15 }],
  tiles: () => [{ href: '/partner', icon: 'globe', title: 'My customers (partners)', desc: 'The customers your company looks after, their licences and requests', perm: 'partnerview.use' }],

  routes(r, S) {
    r.get('/partner', need('partnerview.use'), async (req, res) => {
      const ctx = req.ctx;
      const p = await partnerOf(S, ctx.user.email);
      const hero = (lead) => heroSlim({ crumbs: [['/', 'Home'], 'My customers'], title: p.partner ? p.partner.name : 'Partner view', lead });
      if (!p.connected) return render(ctx, { title: 'Partner view', hero: hero(''), body: emptyState('The partner view is not connected to the partners portal yet.', { ic: 'plug' }) });
      if (!p.partner) {
        return render(ctx, { title: 'Partner view', hero: hero(''), body: emptyState(isStaff(ctx) ? 'Staff see every customer under Customers and Licences. This page is for partner people.' : p.error ? 'The partners portal did not answer. Try again in a few minutes.' : 'Your account does not belong to a partner company.', { ic: 'users' }) });
      }
      const cs = iface(S, 'customers');
      const customers = cs ? (await cs.byPartner(p.partner.code)).filter((c) => c.status === 'active') : [];
      const ids = customers.map((c) => Number(c.id));
      const reg = iface(S, 'register');
      const licences = reg ? await reg.list(ids) : [];
      const rq = iface(S, 'requests');
      const requests = rq ? await rq.list(ids) : [];
      if (wantsCsv(req)) {
        return sendCsv(res, `partner-${p.partner.code}-licences`, licences, [['Licence', (l) => l.licence_id], ['Customer', (l) => l.customer_name], ['Edition', (l) => l.edition], ['Seats', (l) => l.seat_total],
          ['Issued', (l) => l.issued], ['Expires', (l) => l.expires], ['State', (l) => STATE_LABELS[stateOf(l)]]]);
      }
      const names = Object.fromEntries(customers.map((c) => [c.id, c.name]));
      // My customers (page kit, look A): search, country / licence filters, sort, grouped by country, numbered, paged.
      // A partner's customers are few, so the rows are read once (partner scope) and the rest is done on them.
      const today = new Date().toISOString().slice(0, 10);
      for (const c of customers) {
        const mine = licences.filter((l) => l.customer_id === Number(c.id));
        c.active_count = mine.filter((l) => l.status === 'active').length;
        c.licences_state = mine.some((l) => ['expiring', 'grace'].includes(stateOf(l, today))) ? 'expiring' : c.active_count ? 'licensed' : 'none';
        c.country_label = countryLabel(c.country);
      }
      const LIC = [{ value: 'expiring', label: 'A licence ends soon' }, { value: 'licensed', label: 'Has licences' }, { value: 'none', label: 'No licence' }];
      const countries = [...new Set(customers.map((c) => c.country).filter(Boolean))].sort().map((c) => ({ value: c, label: countryLabel(c) }));
      const filters = [{ name: 'licences', label: 'Licences', key: 'licences_state', options: LIC }, { name: 'country', label: 'Country', options: countries }];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'name', label: 'Name' }, { value: 'licences', label: 'Most licences' }] };
      const sorts = { name: (a, b) => a.name.localeCompare(b.name), licences: (a, b) => b.active_count - a.active_count || a.name.localeCompare(b.name) };
      const state = listState(req.query, { filters, sort });
      const result = applyList(customers, state, { searchIn: ['name', 'legal_name', 'country_label'], filters, sorts });
      const counted = applyList(customers, { ...state, filters: { ...state.filters, licences: undefined }, page: 1, perPage: 1e9 }, { searchIn: ['name', 'legal_name', 'country_label'], filters }).rows;
      const counts = Object.fromEntries(LIC.map((o) => [o.value, counted.filter((c) => c.licences_state === o.value).length]));
      const list = listPage(ctx, {
        base: '/partner', eyebrow: 'Customers', title: `My customers: ${p.partner.name}`,
        intro: 'The customers your company looks after. You can ask for licences on their behalf; the licence team approves each request.',
        badges: [`${customers.length} customers`, `${licences.filter((l) => l.status === 'active').length} licences`], actions: String(csvLink(ctx)),
        search: { placeholder: 'Customer or country' }, filters, sort, state, result,
        groups: [filterGroup('/partner', req.query, state, { label: 'Licences', name: 'licences', options: LIC, counts })], groupsLabel: 'Licences',
        columns: [
          { key: 'name', label: 'Customer', width: 34, html: (c) => (S.enabled.has('customers') ? `<a href="/customers/${esc(c.id)}">${esc(c.name)}</a>` : esc(c.name)) },
          { key: 'country_label', label: 'Country', width: 18 },
          { key: 'active_count', label: 'Licences', width: 10, cls: 'num' },
          { key: 'ask', label: 'Action', width: 18, html: (c) => (S.enabled.has('requests') ? `<a class="btn secondary small" href="/requests/new?customer=${esc(c.id)}">Ask for a licence</a>` : '') },
        ],
        empty: { title: customers.length ? 'No customer matches these filters.' : 'No customers are linked to your company yet. The licence team links them by your partner code.' },
      });
      render(ctx, {
        title: 'My customers', wide: true,
        body: html`${list}
<section class="ok-section"><h2>Licences</h2>${table(licences, [
    { label: 'Licence', cell: (l) => (S.enabled.has('register') ? html`<a class="mono" href="/licences/${l.licence_id}">${l.licence_id}</a>` : l.licence_id) }, { label: 'Customer', cell: (l) => names[l.customer_id] ?? l.customer_name },
    { label: 'Edition', cell: (l) => l.edition }, { label: 'Seats', num: true, cell: (l) => l.seat_total }, { label: 'Expires', cell: (l) => day(l.expires) }, { label: 'State', cell: (l) => stateBadge(l) },
  ], { empty: 'No licences yet.' })}</section>
<section class="ok-section"><h2>Requests</h2>${table(requests, [
    { label: 'Request', cell: (q) => (S.enabled.has('requests') ? html`<a class="mono" href="/requests/${q.ref}">${q.ref}</a>` : q.ref) }, { label: 'Customer', cell: (q) => names[q.customer_id] ?? q.customer_name },
    { label: 'Type', cell: (q) => q.type }, { label: 'State', cell: (q) => badge(q.status) },
  ], { empty: 'No requests yet.' })}</section>`,
      });
    });
  },
};
