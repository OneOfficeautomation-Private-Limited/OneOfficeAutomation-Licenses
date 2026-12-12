// Reports (plan 6.2 module 9): dashboards and CSV for staff: licences by edition, seats by type, expiring soon,
// renewals, by partner and by country. No tables: it reads the other modules only through their interfaces
// (register, customers, requests), and leaves out what a switched-off module would have given.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need, notFound } from '@ooa-portals/portal-core/app.mjs';
import { table, heroSlim } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { iface, reachOf, mayExport } from '../../lib/iface.mjs';
import { countryLabel } from '../../lib/bits.mjs';
import { SEAT_TYPES, SEAT_LABELS, stateOf, today, addDays } from '../../lib/licence.mjs';

/** Every report: name -> { title, cols: [[header, row => value]], rows(data) }. */
export function buildReports({ licences, customers, requests }, day0 = today()) {
  const live = licences.filter((l) => l.status === 'active' && stateOf(l, day0) !== 'expired');
  const byCustomer = Object.fromEntries(customers.map((c) => [Number(c.id), c]));
  const group = (list, key) => {
    const m = new Map();
    for (const l of list) {
      const k = key(l);
      const g = m.get(k) ?? m.set(k, { key: k, licences: 0, seats: 0, ...Object.fromEntries(SEAT_TYPES.map((t) => [t, 0])) }).get(k);
      g.licences += 1;
      for (const t of SEAT_TYPES) { g[t] += Number(l.seats?.[t] ?? 0); g.seats += Number(l.seats?.[t] ?? 0); }
    }
    return [...m.values()].sort((a, b) => b.licences - a.licences || String(a.key).localeCompare(String(b.key)));
  };
  const seatCols = [['Licences', (g) => g.licences], ['Seats', (g) => g.seats], ...SEAT_TYPES.map((t) => [SEAT_LABELS[t], (g) => g[t]])];
  const soon = addDays(day0, 60);
  return {
    editions: { title: 'Live licences by edition', rows: group(live, (l) => l.edition), cols: [['Edition', (g) => g.key], ...seatCols] },
    seats: { title: 'Seats by type (live licences)', rows: SEAT_TYPES.map((t) => ({ t, n: live.reduce((s, l) => s + Number(l.seats?.[t] ?? 0), 0) })), cols: [['Seat type', (x) => SEAT_LABELS[x.t]], ['Seats', (x) => x.n]] },
    expiring: {
      title: 'Expiring in the next 60 days, or in grace', rows: licences.filter((l) => l.status === 'active' && (l.expires <= soon) && stateOf(l, day0) !== 'expired').sort((a, b) => a.expires.localeCompare(b.expires)),
      cols: [['Licence', (l) => l.licence_id], ['Customer', (l) => l.customer_name], ['Edition', (l) => l.edition], ['Expires', (l) => l.expires], ['Grace days', (l) => l.grace_days], ['Partner', (l) => byCustomer[l.customer_id]?.partner_code ?? '']],
    },
    renewals: {
      title: 'Renewals', rows: requests.filter((q) => q.type === 'renewal').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
      cols: [['Request', (q) => q.ref], ['Customer', (q) => q.customer_name], ['Renews', (q) => q.licence_ref ?? ''], ['State', (q) => q.status], ['New licence', (q) => q.licence_id ?? ''], ['Asked', (q) => q.created_at]],
    },
    partners: { title: 'Live licences by partner', rows: group(live, (l) => byCustomer[l.customer_id]?.partner_code || 'Direct'), cols: [['Partner', (g) => g.key], ...seatCols] },
    countries: { title: 'Live licences by country', rows: group(live, (l) => byCustomer[l.customer_id]?.country || ''), cols: [['Country', (g) => (g.key ? countryLabel(g.key) : 'Not given')], ...seatCols] },
  };
}

export const reportsModule = {
  id: 'reports',
  name: 'Reports',
  permissions: [{ key: 'reports.view', label: 'See the licence reports', group: 'Licences' }],
  roles: [
    { code: 'admin', grants: { 'reports.view': 'all' } }, { ...R.licence_manager, grants: { 'reports.view': 'all' } },
    { ...R.licence_finance, grants: { 'reports.view': 'all' } }, { ...R.licence_support, grants: { 'reports.view': 'all' } },
  ],
  menu: () => [{ href: '/reports', label: 'Reports', icon: 'chart', group: 'Insight', perm: 'reports.view', order: 60 }],
  tiles: () => [{ href: '/reports', icon: 'chart', title: 'Reports', desc: 'Licences by edition, seats, expiry, renewals, partners and countries', perm: 'reports.view' }],

  routes(r, S) {
    const data = async () => {
      const reg = iface(S, 'register');
      const cs = iface(S, 'customers');
      const rq = iface(S, 'requests');
      return { licences: reg ? await reg.list() : [], customers: cs ? await cs.list() : [], requests: rq ? await rq.list() : [] };
    };
    r.get('/reports', need('reports.view'), async (req, res) => {
      const ctx = req.ctx;
      const d = await data();
      const reps = buildReports(d);
      const t = today();
      const states = d.licences.map((l) => stateOf(l, t));
      const n = (s) => states.filter((x) => x === s).length;
      const stat = (v, label) => html`<div class="stat"><span class="n">${v}</span>${label}</div>`;
      const show = (name, limit = 50) => html`<section class="section"><div class="section-head"><h2>${reps[name].title}</h2><a class="btn secondary small" href="/reports/${name}.csv">Export CSV</a></div>
${table(reps[name].rows.slice(0, limit), reps[name].cols.map(([label, f]) => ({ label, cell: f })), { empty: 'Nothing to show.' })}</section>`;
      render(ctx, {
        title: 'Reports', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Reports'], title: 'Reports', lead: 'Every figure exports to CSV. Missing parts are switched off.' }),
        body: html`<div class="stats">${stat(n('active') + n('expiring'), 'Live licences')}${stat(n('expiring'), 'Expiring in 30 days')}${stat(n('grace'), 'In grace')}${stat(n('expired'), 'Expired')}
${stat(d.requests.filter((q) => q.status === 'requested').length, 'Requests waiting')}${stat(d.requests.filter((q) => q.status === 'approved').length, 'Waiting for signing')}</div>
${show('editions')}${show('seats')}${show('expiring')}${show('renewals', 20)}${show('partners')}${show('countries')}`,
      });
    });
    r.get('/reports/:name.csv', need('reports.view'), async (req, res) => {
      const ctx = req.ctx;
      if (!mayExport(ctx, await reachOf(S, ctx))) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
      const reps = buildReports(await data());
      const rep = Object.hasOwn(reps, req.params.name) ? reps[req.params.name] : null;
      if (!rep) return notFound(ctx);
      sendCsv(res, `report-${req.params.name}`, rep.rows, rep.cols);
    });
  },
};
