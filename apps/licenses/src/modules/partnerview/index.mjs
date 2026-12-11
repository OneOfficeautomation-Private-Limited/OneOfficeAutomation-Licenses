// The partner's view (plan 6.2 module 7): a partner's people see their own customers, those customers' licences and
// requests, and ask for licences on their behalf (DP3). Who belongs to which partner company comes from partners.
// (API 2.3, through lib/partners.mjs); the customers are those whose partner code is that company's code.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need } from '@ooa-portals/portal-core/app.mjs';
import { table, heroSlim, emptyState, badge } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { partnerOf } from '../../lib/partners.mjs';
import { iface, isStaff } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, stateBadge, day, countryLabel } from '../../lib/bits.mjs';
import { stateOf, STATE_LABELS } from '../../lib/licence.mjs';

export const partnerviewModule = {
  id: 'partnerview',
  name: 'Partner view',
  permissions: [{ key: 'partnerview.use', label: 'Open the partner view (partner people)', group: 'Licences' }],
  roles: [{ ...R.member, grants: { 'partnerview.use': 'all' } }, { code: 'admin', grants: { 'partnerview.use': 'all' } }],
  menu: () => [{ href: '/partner', label: 'My customers', perm: 'partnerview.use', order: 15 }],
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
      render(ctx, {
        title: 'My customers', wide: true,
        hero: hero('The customers your company looks after. You can ask for licences on their behalf; the licence team approves each request.'),
        body: html`<h2>Customers</h2>${table(customers, [
    { label: 'Customer', cell: (c) => (S.enabled.has('customers') ? html`<a href="/customers/${c.id}">${c.name}</a>` : c.name) }, { label: 'Country', cell: (c) => countryLabel(c.country) },
    { label: 'Licences', num: true, cell: (c) => licences.filter((l) => l.customer_id === Number(c.id) && l.status === 'active').length },
    { label: '', cell: (c) => (S.enabled.has('requests') ? html`<a class="btn secondary small" href="/requests/new?customer=${c.id}">Ask for a licence</a>` : '') },
  ], { empty: 'No customers are linked to your company yet. The licence team links them by your partner code.' })}
<div class="section-head"><h2>Licences</h2>${csvLink(ctx)}</div>${table(licences, [
    { label: 'Licence', cell: (l) => (S.enabled.has('register') ? html`<a class="mono" href="/licences/${l.licence_id}">${l.licence_id}</a>` : l.licence_id) }, { label: 'Customer', cell: (l) => names[l.customer_id] ?? l.customer_name },
    { label: 'Edition', cell: (l) => l.edition }, { label: 'Seats', num: true, cell: (l) => l.seat_total }, { label: 'Expires', cell: (l) => day(l.expires) }, { label: 'State', cell: (l) => stateBadge(l) },
  ], { empty: 'No licences yet.' })}
<h2>Requests</h2>${table(requests, [
    { label: 'Request', cell: (q) => (S.enabled.has('requests') ? html`<a class="mono" href="/requests/${q.ref}">${q.ref}</a>` : q.ref) }, { label: 'Customer', cell: (q) => names[q.customer_id] ?? q.customer_name },
    { label: 'Type', cell: (q) => q.type }, { label: 'State', cell: (q) => badge(q.status) },
  ], { empty: 'No requests yet.' })}`,
      });
    });
  },
};
