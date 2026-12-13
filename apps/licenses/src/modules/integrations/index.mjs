// Integrations (plan 6.2 module 10, off by default: INTEGRATIONS=on): outgoing webhooks for request.approved,
// licence.delivered and licence.expiring, signed with HMAC-SHA256 (header X-OOA-Signature: sha256=<hex>), with a
// delivery log and retries; and a read API with keys (stored hashed). The place for billing and SaaS seats later.
import { createHmac, randomBytes } from 'node:crypto';
import { html, field } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound, checked } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { sha256 } from '@ooa-portals/portal-core/auth.mjs';
import { form, input, button, table, heroSlim, checkbox, badge, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { changes } from '../../lib/audit.mjs';
import { fail, bearer } from '../../lib/api.mjs';
import { iface, reachOf, mayExport } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, actionButton } from '../../lib/bits.mjs';
import { stateOf } from '../../lib/licence.mjs';

export const HOOK_EVENTS = ['request.approved', 'licence.delivered', 'licence.expiring', 'release.downloaded'];
const MAX_TRIES = 8;
export const signBody = (secret, body) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

/** Sends the deliveries that are due; failures wait longer each time (1, 4, 9, ... minutes) and stop after 8 tries. */
export async function sendDue(S, { fetchImpl = globalThis.fetch, limit = 50 } = {}) {
  const db = S.db;
  const due = await db.all("SELECT d.*, h.url, h.secret, h.active FROM integrations_deliveries d JOIN integrations_hooks h ON h.id = d.hook_id WHERE d.status = 'queued' AND d.next_try_at <= ? ORDER BY d.id LIMIT ?", [now(), limit]);
  for (const d of due) {
    if (!Number(d.active)) { await db.update('integrations_deliveries', d.id, { status: 'skipped' }); continue; }
    const n = Number(d.attempts) + 1;
    try {
      const r = await fetchImpl(d.url, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json', 'user-agent': 'ooa-licenses-webhook/1', 'x-ooa-event': d.event, 'x-ooa-delivery': String(d.id), 'x-ooa-signature': signBody(d.secret, d.payload) },
        body: d.payload,
      });
      if (r.status >= 200 && r.status < 300) { await db.update('integrations_deliveries', d.id, { status: 'delivered', attempts: n, last_status: r.status, delivered_at: now(), last_error: null }); continue; }
      throw Object.assign(new Error(`answered ${r.status}`), { status: r.status });
    } catch (e) {
      await db.update('integrations_deliveries', d.id, { attempts: n, last_status: e.status ?? null, last_error: String(e.message).slice(0, 500), status: n >= MAX_TRIES ? 'failed' : 'queued', next_try_at: now(new Date(Date.now() + n * n * 60000)) });
    }
  }
  return due.length;
}

export const integrationsModule = {
  id: 'integrations',
  name: 'Integrations',
  offByDefault: true,
  migrations: [{
    id: '001',
    tables: [
      tbl('integrations_hooks', { id: 'id', url: 'str:500!', events: 'json!', secret: 'str:100!', active: 'bool!=1', created_by: 'ref', created_at: 'time!' }),
      tbl('integrations_keys', { id: 'id', name: 'str:200!', key_hash: 'str:64!', prefix: 'str:12!', active: 'bool!=1', created_by: 'ref', created_at: 'time!', last_used_at: 'time' }, { unique: [['key_hash']] }),
      tbl('integrations_deliveries', {
        id: 'id', hook_id: 'ref!', event: 'str:60!', payload: 'text!', status: "str:20!='queued'", attempts: 'int!=0', last_status: 'int', last_error: 'str:500',
        next_try_at: 'time!', delivered_at: 'time', created_at: 'time!',
      }, { indexes: [['status', 'next_try_at'], ['hook_id']] }),
    ],
  }],
  permissions: [{ key: 'integrations.manage', label: 'Manage webhooks and read-API keys', group: 'Setup' }],
  roles: [{ code: 'admin', grants: { 'integrations.manage': 'all' } }],
  settings: [{ key: 'integrations.allow_http', value: false, label: 'Allow webhooks to plain http:// addresses (testing only)', group: 'Integrations', type: 'bool' }],
  setupLinks: () => [{ group: 'Connections and records', href: '/integrations', label: 'Webhooks and API keys', perm: 'integrations.manage', icon: 'plug' }],
  jobs: [{ name: 'webhooks', every: 30000, run: (S) => sendDue(S) }],

  listen(S, on) {
    for (const ev of HOOK_EVENTS) {
      on(ev, async (p) => {
        const hooks = await S.db.all('SELECT * FROM integrations_hooks WHERE active = 1');
        const body = JSON.stringify({ event: ev, at: new Date().toISOString(), data: p });
        for (const h of hooks) {
          const evs = JSON.parse(h.events || '[]');
          if (!evs.includes(ev)) continue;
          await S.db.insert('integrations_deliveries', { hook_id: h.id, event: ev, payload: body, status: 'queued', attempts: 0, next_try_at: now(), created_at: now() });
        }
      });
    }
  },

  routes(r, S) {
    const db = S.db;
    const manage = need('integrations.manage');

    // ---- the read API (Bearer key) ----
    const keyed = async (req, res, next) => {
      const k = bearer(req);
      const row = k.length >= 32 ? await db.get('SELECT * FROM integrations_keys WHERE key_hash = ? AND active = 1', [sha256(k)]) : null;
      if (!row) return fail(res, 401, 'unauthorized', 'A valid API key is needed.');
      await db.update('integrations_keys', row.id, { last_used_at: now() });
      next();
    };
    r.get('/api/v1/licences', keyed, async (req, res) => {
      const reg = iface(S, 'register');
      if (!reg) return fail(res, 404, 'not_found', 'The register is switched off.');
      res.json({ licences: (await reg.list()).map((l) => ({ id: l.licence_id, customer_id: l.customer_id, customer: l.customer_name, edition: l.edition, seats: l.seats, issued: l.issued, expires: l.expires, grace_days: l.grace_days, install_id: l.install_id ?? '', state: stateOf(l), sha256: l.sha256, replaces: l.replaces, replaced_by: l.replaced_by })) });
    });
    r.get('/api/v1/customers', keyed, async (req, res) => {
      const cs = iface(S, 'customers');
      if (!cs) return fail(res, 404, 'not_found', 'Customer accounts are switched off.');
      res.json({ customers: (await cs.list()).map((c) => ({ id: Number(c.id), name: c.name, legal_name: c.legal_name ?? '', country: c.country ?? '', partner: c.partner_code ?? '', status: c.status })) });
    });

    // ---- the page ----
    r.get('/integrations', manage, async (req, res) => {
      const ctx = req.ctx;
      const deliveries = await db.all('SELECT * FROM integrations_deliveries ORDER BY id DESC LIMIT 2000');
      if (wantsCsv(req)) {
        if (!mayExport(ctx, await reachOf(S, ctx))) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        if (req.query.list === 'keys') return sendCsv(res, 'api-keys', await db.all('SELECT * FROM integrations_keys ORDER BY id'), [['Name', (k) => k.name], ['Starts with', (k) => k.prefix], ['On', (k) => (Number(k.active) ? 'yes' : 'no')], ['Added', (k) => k.created_at], ['Last used', (k) => k.last_used_at]]);
        if (req.query.list === 'hooks') return sendCsv(res, 'webhooks', await db.all('SELECT * FROM integrations_hooks ORDER BY id'), [['Address', (h) => h.url], ['Events', (h) => JSON.parse(h.events).join(' ')], ['On', (h) => (Number(h.active) ? 'yes' : 'no')], ['Added', (h) => h.created_at]]);
        return sendCsv(res, 'webhook-deliveries', deliveries, [['Id', (d) => d.id], ['Hook', (d) => d.hook_id], ['Event', (d) => d.event], ['State', (d) => d.status], ['Tries', (d) => d.attempts], ['Last answer', (d) => d.last_status], ['Error', (d) => d.last_error], ['Created', (d) => d.created_at], ['Delivered', (d) => d.delivered_at]]);
      }
      const hooks = await db.all('SELECT * FROM integrations_hooks ORDER BY id');
      const keys = await db.all('SELECT * FROM integrations_keys ORDER BY id');
      render(ctx, {
        title: 'Integrations', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/admin', 'Setup'], 'Integrations'], title: 'Webhooks and API keys', lead: 'Tell other systems when a request is approved, a licence is delivered or one is about to expire; let them read licences and customers.' }),
        body: html`<div class="section-head"><h2>Webhooks</h2><a class="btn secondary small" href="/integrations?format=csv&list=hooks">Export CSV</a></div>
<p class="small muted">Each call is a JSON POST with the header <span class="mono">X-OOA-Signature: sha256=&lt;HMAC-SHA256 of the body with the secret&gt;</span>.</p>
${table(hooks, [{ label: 'Address', cell: (h) => h.url }, { label: 'Events', cell: (h) => JSON.parse(h.events).join(', ') }, { label: 'State', cell: (h) => (Number(h.active) ? badge('On', 'ok') : badge('Off')) },
    { label: '', cell: (h) => (Number(h.active) ? actionButton(ctx, `/integrations/hooks/${h.id}/off`, 'Switch off') : '') }], { empty: 'No webhooks.' })}
<section class="card"><h2>Add a webhook</h2>${form(ctx, '/integrations/hooks', html`${field('Address (https://)', input('url', '', { required: true, max: 500 }))}${HOOK_EVENTS.map((e) => checkbox(`ev_${e}`, true, e))}<p>${button('Add')}</p>`)}</section>
<div class="section-head"><h2>Read-API keys</h2><a class="btn secondary small" href="/integrations?format=csv&list=keys">Export CSV</a></div>
<p class="small muted">GET /api/v1/licences and /api/v1/customers with <span class="mono">Authorization: Bearer &lt;key&gt;</span>. A key is shown once; only its hash is kept.</p>
${table(keys, [{ label: 'Name', cell: (k) => k.name }, { label: 'Starts with', cell: (k) => html`<span class="mono">${k.prefix}…</span>` }, { label: 'State', cell: (k) => (Number(k.active) ? badge('On', 'ok') : badge('Off')) },
    { label: 'Last used', cell: (k) => when(ctx, k.last_used_at) }, { label: '', cell: (k) => (Number(k.active) ? actionButton(ctx, `/integrations/keys/${k.id}/off`, 'Switch off') : '') }], { empty: 'No keys.' })}
<section class="card"><h2>New key</h2>${form(ctx, '/integrations/keys', html`${field('Name', input('name', '', { required: true }))}<p>${button('Make a key')}</p>`)}</section>
<div class="section-head"><h2>Deliveries</h2>${csvLink(ctx)}</div>
${table(deliveries.slice(0, 100), [{ label: 'Event', cell: (d) => d.event }, { label: 'State', cell: (d) => badge(d.status, d.status === 'delivered' ? 'ok' : d.status === 'failed' ? 'bad' : 'warn') }, { label: 'Tries', num: true, cell: (d) => d.attempts },
    { label: 'Last answer', cell: (d) => d.last_status ?? d.last_error ?? '' }, { label: 'Created', cell: (d) => when(ctx, d.created_at) }], { empty: 'Nothing sent yet.' })}`,
      });
    });
    r.post('/integrations/hooks', manage, async (req, res) => {
      const ctx = req.ctx;
      const url = str(req.body.url, 500);
      const http = await S.settings.get('integrations.allow_http');
      let ok = false;
      try { const u = new URL(url); ok = u.protocol === 'https:' || (http && u.protocol === 'http:'); } catch { ok = false; }
      if (!ok) return ctx.redirect('/integrations', 'The address must start with https://.', 'error');
      const events = HOOK_EVENTS.filter((e) => checked(req.body[`ev_${e}`]));
      if (!events.length) return ctx.redirect('/integrations', 'Choose at least one event.', 'error');
      const secret = randomBytes(24).toString('base64url');
      const id = await db.insert('integrations_hooks', { url, events, secret, active: 1, created_by: ctx.user.id, created_at: now() });
      await ctx.audit('integrations.hook_add', 'webhook', id, { changes: changes({}, { url, events: events.join(' ') }) });
      await ctx.redirect('/integrations', `Webhook added. Its secret (shown once, keep it in the receiving system): ${secret}`);
    });
    r.post('/integrations/hooks/:id/off', manage, async (req, res) => {
      const ctx = req.ctx;
      const h = await db.get('SELECT * FROM integrations_hooks WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!h) return notFound(ctx);
      await db.update('integrations_hooks', h.id, { active: 0 });
      await ctx.audit('integrations.hook_off', 'webhook', h.id, { changes: changes({ active: Number(h.active) }, { active: 0 }) });
      await ctx.redirect('/integrations', 'Webhook switched off.');
    });
    r.post('/integrations/keys', manage, async (req, res) => {
      const ctx = req.ctx;
      const name = str(req.body.name, 200);
      if (!name) return ctx.redirect('/integrations', 'Give the key a name.', 'error');
      const key = `ooal_${randomBytes(32).toString('base64url')}`;
      const id = await db.insert('integrations_keys', { name, key_hash: sha256(key), prefix: key.slice(0, 12), active: 1, created_by: ctx.user.id, created_at: now() });
      await ctx.audit('integrations.key_add', 'api_key', id, { changes: changes({}, { name, prefix: key.slice(0, 12) }) });
      await ctx.redirect('/integrations', `Key made (shown once): ${key}`);
    });
    r.post('/integrations/keys/:id/off', manage, async (req, res) => {
      const ctx = req.ctx;
      const k = await db.get('SELECT * FROM integrations_keys WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!k) return notFound(ctx);
      await db.update('integrations_keys', k.id, { active: 0 });
      await ctx.audit('integrations.key_off', 'api_key', k.id, { changes: changes({ active: Number(k.active) }, { active: 0 }) });
      await ctx.redirect('/integrations', 'Key switched off.');
    });
  },
};
