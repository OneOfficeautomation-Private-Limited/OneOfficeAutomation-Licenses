// Demo licences for partners (partners design, addition 1): partners. approves a partner's request for a not-for-resale
// licence and asks here (POST /api/service/demo-licences, key partners). This module gives it a licence id and sends
// the terms to the signing queue like an approved request (event request.approved); the owner's PC signs it as usual.
// partners. collects the file once it is signed (GET /api/service/demo-licences/:id). The vendor key never comes here.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { nextCounter } from '@ooa-portals/portal-core/kernel.mjs';
import { table, heroSlim, badge } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { jsonBody, fail } from '../../lib/api.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { wantsCsv, csvLink } from '../../lib/bits.mjs';
import { queueTerms, summaryOf, seatsOf, today, addDays } from '../../lib/licence.mjs';

const STATES = { waiting: 'Waiting for the PC', signed: 'Signed', cancelled: 'Cancelled' };
const STATE_KIND = { waiting: 'warn', signed: 'ok', cancelled: 'bad' };
const CODE_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const pad = (n) => String(n).padStart(4, '0');

/** What partners. reads about a demo licence: the file only once it is signed. */
const shown = (d) => ({ id: d.licence_id, status: d.status, starts_on: d.issued, ends_on: d.expires, ...(d.status === 'signed' ? { key: d.file_text } : {}) });

export const demosModule = {
  id: 'demos',
  name: 'Demo licences',
  migrations: [{
    id: '001',
    tables: [tbl('demos_licences', {
      id: 'id', partner_code: 'str:60!', partner_name: 'str:200', product: 'str:100!', ext_request: 'str:60!', licence_id: 'str:40!', edition: 'str:60!',
      issued: 'date!', expires: 'date!', status: "str:20!='waiting'", file_text: 'text', signed_at: 'time', created_at: 'time!', updated_at: 'time!',
    }, { unique: [['partner_code', 'ext_request'], ['licence_id']], indexes: [['status']] })],
  }],
  permissions: [{ key: 'demos.view', label: 'See demo licences issued to partners', group: 'Licences' }],
  roles: [
    { code: 'admin', grants: { 'demos.view': 'all' } },
    { ...R.licence_manager, grants: { 'demos.view': 'all' } },
    { ...R.licence_support, grants: { 'demos.view': 'all' } },
  ],
  settings: [
    { key: 'demos.edition', value: 'Enterprise', label: 'Edition of a demo licence', group: 'Demo licences' },
    { key: 'demos.seats', value: { developer: 2, citizen_developer: 2, attended_runner: 2, unattended_runner: 1, nonproduction_runner: 1 }, label: 'Seats of a demo licence (JSON: seat type -> number)', group: 'Demo licences', type: 'json' },
    { key: 'demos.max_days', value: 180, label: 'Longest demo licence (days)', group: 'Demo licences', type: 'int' },
  ],
  menu: () => [{ href: '/demos', label: 'Demo licences', icon: 'key', group: 'Licences', perm: 'demos.view', order: 42 }],

  listen(S, on) {
    on('licence.signed', async (p) => {
      const d = await S.db.get('SELECT * FROM demos_licences WHERE licence_id = ?', [String(p.terms?.id ?? '')]);
      if (!d || d.status !== 'waiting') return;
      await S.db.update('demos_licences', d.id, { status: 'signed', file_text: p.file, signed_at: now(), updated_at: now() });
      await S.audit(null, 'demo.signed', 'licence', d.licence_id, { partner: d.partner_code, request: d.ext_request });
    });
  },

  routes(r, S) {
    const db = S.db;
    const partnersKey = needService(S.config.serviceKeys, 'partners');

    // partners. asks for a demo licence (its staff approved it). Same partner and request again: the same licence.
    r.post('/api/service/demo-licences', partnersKey, jsonBody('16kb'), async (req, res) => {
      const b = req.body ?? {};
      const partner = str(b.partner, 60).toLowerCase();
      const request = str(String(b.request ?? ''), 60);
      const product = str(b.product, 100);
      if (!CODE_RE.test(partner) || !request || !product) return fail(res, 400, 'bad_request', 'partner (code), product and request are needed.');
      const had = await db.get('SELECT * FROM demos_licences WHERE partner_code = ? AND ext_request = ?', [partner, request]);
      if (had) return res.status(200).json(shown(had));
      const maxDays = Number(await S.settings.get('demos.max_days')) || 180;
      const days = Math.min(maxDays, Math.max(1, int(b.days) ?? 90));
      const edition = String(await S.settings.get('demos.edition') || 'Enterprise');
      const seatSet = await S.settings.get('demos.seats');
      const seats = seatsOf(seatSet && typeof seatSet === 'object' ? seatSet : {});
      const name = str(b.partner_name, 200) || partner;
      const issued = today();
      const expires = addDays(issued, days - 1);
      const year = issued.slice(0, 4);
      const licenceId = `LIC-${year}-${pad(await nextCounter(db, `licence-${year}`))}`;
      const terms = queueTerms({ id: licenceId, customer: `${name} (demo, not for resale)`, edition, issued, expires, grace_days: 0, seats, install_id: '', notes: `Demo licence, not for resale. Product: ${product}. Partner ${partner}, request ${request}.`, features: [] });
      await db.insert('demos_licences', { partner_code: partner, partner_name: name, product, ext_request: request, licence_id: licenceId, edition, issued, expires, status: 'waiting', created_at: now(), updated_at: now() });
      await S.audit({ ip: req.ip }, 'demo.create', 'licence', licenceId, { partner, request, product, days });
      await S.events.emit('request.approved', {
        request_id: null, ref: `DEMO-${partner}-${request}`.slice(0, 40), type: 'demo', customer_id: null, terms, summary: summaryOf(terms), replaces: null,
        requested_by: `partners: ${partner}`, approved_by: 'partners portal',
      });
      const d = await db.get('SELECT * FROM demos_licences WHERE licence_id = ?', [licenceId]);
      res.status(202).json(shown(d));
    });

    // partners. collects the file once the owner's PC has signed it.
    r.get('/api/service/demo-licences/:id', partnersKey, async (req, res) => {
      const d = await db.get('SELECT * FROM demos_licences WHERE licence_id = ?', [str(req.params.id, 40)]);
      if (!d) return fail(res, 404, 'not_found');
      res.json(shown(d));
    });

    r.get('/demos', need('demos.view'), async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM demos_licences ORDER BY id DESC LIMIT 5000');
      if (wantsCsv(req)) {
        return sendCsv(res, 'demo-licences', rows, [['Licence', (x) => x.licence_id], ['Partner', (x) => x.partner_code], ['Partner name', (x) => x.partner_name], ['Product', (x) => x.product],
          ['Partner request', (x) => x.ext_request], ['Edition', (x) => x.edition], ['Starts', (x) => x.issued], ['Ends', (x) => x.expires], ['State', (x) => STATES[x.status]], ['Signed', (x) => x.signed_at ?? '']]);
      }
      render(ctx, {
        title: 'Demo licences', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Demo licences'], title: 'Demo licences', lead: 'Not-for-resale licences that the partners portal asked for after its staff approved them. They wait in the signing queue like any approved licence.' }),
        body: html`<section class="card"><p class="actions">${csvLink(ctx)}</p>${table(rows, [
          { label: 'Licence', cell: (x) => html`<span class="mono">${x.licence_id}</span><br><span class="muted small">${x.partner_name || x.partner_code} · ${x.product}</span>` },
          { label: 'State', cell: (x) => html`${badge(STATES[x.status] ?? x.status, STATE_KIND[x.status])}<br><span class="muted small">ends ${x.expires}</span>` },
        ], { empty: 'No demo licences yet.' })}</section>`,
      });
    });
  },
};
