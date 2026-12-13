// What a person's licences entitle them to (licence-based downloads, step L1). One read-only API for downloads.: given
// a signed-in person's e-mail address, their customers and, for each, the licences that are in force today (active,
// expiring soon or in grace), with edition, features and the last day they may be used. The rules for who reaches
// which customer are the customers module's (contacts by e-mail, partner people by partner code); staff come from the
// person's roles here. Downloads decides per file from this answer (contract.md has the rule words).
// Also (L7) the log of product downloads that downloads. sends back, shown on the customer's page and under
// Licences > Product downloads, with the event release.downloaded for webhooks; and (L10) download keys: a
// customer's scripts download with a key instead of a sign-in, issued and revoked on the customer's page.
import { createHash, randomBytes } from 'node:crypto';
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { form, input, button, table, heroSlim, when } from '@ooa-portals/portal-core/ui.mjs';
import { has, loadAccess } from '@ooa-portals/portal-core/rbac.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { R } from '../../lib/roles.mjs';
import { jsonBody, fail } from '../../lib/api.mjs';
import { reachOf, sees, mayExport, customerWhere } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, actionButton } from '../../lib/bits.mjs';
import { validEmail } from '@ooa-portals/portal-core/mail.mjs';
import { needService } from '../../lib/servicekeys.mjs';
import { iface } from '../../lib/iface.mjs';
import { normEmail } from '../../lib/bits.mjs';
import { stateOf, today, addDays, FEATURES } from '../../lib/licence.mjs';

/** The licence states that count: in force today. */
export const IN_FORCE = ['active', 'expiring', 'grace'];

/** The features a licence turns on, as the product reads them (Licensing.feature): none listed = every feature;
 *  `none` = no feature; otherwise the listed ones the product knows. */
export const featuresIn = (list) => (!list?.length ? [...FEATURES] : FEATURES.filter((f) => list.includes(f)));

/** Staff: an active person here whose roles read every licence (licence manager, support, finance, administrator). */
async function isStaffEmail(db, email) {
  const u = await db.get("SELECT * FROM users WHERE email = ? AND status = 'active'", [email]);
  if (!u) return false;
  const access = await loadAccess(db, u);
  return Boolean(access.grants.get('licences.view')?.has('all'));
}

/**
 * The answer for one e-mail address:
 * { email, staff, partner, complete, customers: [{ id, name, own, licences: [{ id, edition, features, expires,
 *   usable_until, state }] }], editions, features, any_licence }.
 * complete is false when the partners portal could not be asked: a partner person's customers may be missing, so a
 * refusal should say "try again" rather than "not in your licence".
 */
export async function entitlementsFor(S, email, day = today()) {
  const staff = await isStaffEmail(S.db, email);
  const cs = iface(S, 'customers');
  const reg = iface(S, 'register');
  const reach = cs ? await cs.reach({ email }) : { customerIds: [], ownCustomerIds: [], partner: null, partnerConnected: false };
  const accounts = cs && reach.customerIds.length ? await cs.list(reach.customerIds) : [];
  const licences = reg && reach.customerIds.length ? await reg.list(reach.customerIds) : [];
  const customers = accounts.map((a) => ({
    id: Number(a.id),
    name: a.name,
    own: reach.ownCustomerIds.includes(Number(a.id)),
    licences: licences
      .filter((l) => l.customer_id === Number(a.id))
      .map((l) => ({ l, state: stateOf(l, day) }))
      .filter((x) => IN_FORCE.includes(x.state))
      .map(({ l, state }) => ({ id: l.licence_id, edition: l.edition, features: featuresIn(l.features), expires: l.expires, usable_until: addDays(l.expires, Math.max(0, l.grace_days)), state })),
  }));
  const all = customers.flatMap((c) => c.licences);
  return {
    email,
    staff,
    partner: reach.partner ? { code: reach.partner.code, name: reach.partner.name } : null,
    complete: !reach.partnerError,
    customers,
    editions: [...new Set(all.map((l) => l.edition))].sort(),
    features: [...new Set(all.flatMap((l) => l.features))].sort(),
    any_licence: all.length > 0,
  };
}


/** Does a set of licences (from entitlementsFor) meet a file's rule? */
export function meets(rule, licences) {
  if (rule === 'public') return true;
  if (!licences.length) return false;
  const [kind, name] = String(rule).split(':');
  if (kind === 'edition') return licences.some((l) => String(l.edition).toLowerCase() === String(name).toLowerCase());
  if (kind === 'feature') return licences.some((l) => l.features.includes(name));
  return true; // any-licence
}

/** What one customer's licences in force allow, in the same shape as the person's answer (for download keys). */
export async function customerEntitlements(S, customerId, day = today()) {
  const reg = iface(S, 'register');
  const licences = (reg ? await reg.list([Number(customerId)]) : [])
    .map((l) => ({ l, state: stateOf(l, day) }))
    .filter((x) => IN_FORCE.includes(x.state))
    .map(({ l, state }) => ({ id: l.licence_id, edition: l.edition, features: featuresIn(l.features), expires: l.expires, usable_until: addDays(l.expires, Math.max(0, l.grace_days)), state }));
  return {
    licences,
    editions: [...new Set(licences.map((l) => l.edition))].sort(),
    features: [...new Set(licences.flatMap((l) => l.features))].sort(),
    any_licence: licences.length > 0,
  };
}

// download keys: ooa_dl_ and 32 random bytes; only the SHA-256 is kept, and the first 14 characters to tell them apart
export const KEY_RE = /^ooa_dl_[A-Za-z0-9_-]{43}$/;
const keyHash = (k) => createHash('sha256').update(k).digest('hex');
export const newKey = () => `ooa_dl_${randomBytes(32).toString('base64url')}`;

const RULE_RE = /^(public|any-licence|edition:[A-Za-z][A-Za-z0-9_-]{0,39}|feature:[a-z][a-z0-9_.-]{0,39})$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/;
const WHY = ['public', 'staff', 'admin', 'licence', 'key'];
const WHY_LABEL = { public: 'Open to all', staff: 'Staff', admin: 'Portal admin', licence: 'Licence', key: 'Download key' };

export const entitlementsModule = {
  id: 'entitlements',
  name: 'Download entitlements',
  depends: ['customers', 'register'],
  migrations: [{
    id: '001',
    tables: [
      // product downloads downloads. reports; release_tag, as RELEASE is a reserved word in MySQL (who, which file, under which rule, for which customer)
      tbl('entitlements_downloads', {
        id: 'id', customer_id: 'ref', email: 'str:254', key_prefix: 'str:16', release_tag: 'str:200!', file: 'str:200!', rule: 'str:60!', why: 'str:20!',
        at: 'time!', created_at: 'time!',
      }, { indexes: [['customer_id', 'at'], ['release_tag', 'file'], ['email']] }),
      // download keys for a customer's scripts
      tbl('entitlements_keys', {
        id: 'id', customer_id: 'ref!', name: 'str:200!', key_hash: 'str:64!', prefix: 'str:16!', active: 'bool!=1', created_by: 'ref', created_at: 'time!',
        last_used_at: 'time', revoked_at: 'time',
      }, { unique: [['key_hash']], indexes: [['customer_id']] }),
    ],
  }],
  permissions: [{ key: 'entitlements.log', label: 'See every product download and its counts', group: 'Licences' }],
  roles: [
    { code: 'admin', grants: { 'entitlements.log': 'all' } },
    { ...R.licence_manager, grants: { 'entitlements.log': 'all' } },
    { ...R.licence_support, grants: { 'entitlements.log': 'all' } },
    { ...R.licence_finance, grants: { 'entitlements.log': 'all' } },
  ],
  menu: () => [{ href: '/product-downloads', label: 'Product downloads', icon: 'download', group: 'Licences', perm: 'entitlements.log', order: 46 }],

  /** For the customers module: the downloads and keys sections of a customer's page (contract.md). */
  api(S) {
    const db = S.db;
    return {
      async customerSection(ctx, account) {
        const reach = await reachOf(S, ctx);
        if (!sees(reach, account.id)) return '';
        const rows = await db.all('SELECT * FROM entitlements_downloads WHERE customer_id = ? ORDER BY id DESC LIMIT 20', [account.id]);
        const keys = await db.all('SELECT * FROM entitlements_keys WHERE customer_id = ? ORDER BY id DESC', [account.id]);
        const manage = mayManageKeys(ctx, reach, account.id);
        return html`<section class="section-head"><h2>Product downloads</h2>${rows.length ? html`<a class="btn secondary small" href="/product-downloads?customer=${account.id}">All</a>` : ''}</section>
<p class="small muted">Installation files taken from downloads.oneofficeautomation.com for this customer: the last 20.</p>
${table(rows, [{ label: 'File', cell: (x) => html`<span class="mono">${x.file}</span>` }, { label: 'Release', cell: (x) => x.release_tag }, { label: 'Person or key', cell: (x) => x.email || (x.key_prefix ? html`<span class="mono">${x.key_prefix}…</span>` : '') }, { label: 'When', cell: (x) => when(ctx, x.at) }], { empty: 'Nothing downloaded yet.' })}
<section class="section-head"><h2>Download keys</h2></section>
<p class="small muted">For scripts and unattended installs: a key downloads what this customer's licences allow, without a sign-in. Send it as <code>Authorization: Bearer &lt;key&gt;</code>. Revoke a key that is no longer needed.</p>
${table(keys, [{ label: 'Key', cell: (x) => html`<span class="mono">${x.prefix}…</span>` }, { label: 'Name', cell: (x) => x.name }, { label: 'Made', cell: (x) => when(ctx, x.created_at) },
    { label: 'Last used', cell: (x) => when(ctx, x.last_used_at) }, { label: 'State', cell: (x) => (Number(x.active) ? 'Active' : 'Revoked') },
    ...(manage ? [{ label: '', cell: (x) => (Number(x.active) ? actionButton(ctx, `/customers/${account.id}/download-keys/${x.id}/revoke`, 'Revoke') : '') }] : [])], { empty: 'No download keys.' })}
${manage ? form(ctx, `/customers/${account.id}/download-keys`, html`<div class="filters">${input('name', '', { required: true, placeholder: 'What it is for (e.g. build server)', max: 200 })}${button('Make a download key', { kind: 'secondary' })}</div>`) : ''}`;
      },
    };
  },

  routes(r, S) {
    const db = S.db;
    const downloadsKey = needService(S.config.serviceKeys, 'downloads');
    // API (key: downloads): GET /api/service/entitlements?email=<address>
    r.get('/api/service/entitlements', needService(S.config.serviceKeys, 'downloads'), async (req, res) => {
      const email = normEmail(str(req.query.email, 254));
      res.set('cache-control', 'no-store');
      if (!email || !validEmail(email)) return res.status(400).json({ error: 'bad_request', detail: 'email=<address> is needed' });
      res.json(await entitlementsFor(S, email));
    });

    // API (key: downloads): POST /api/service/downloads — one product download, logged here (L7)
    r.post('/api/service/downloads', downloadsKey, jsonBody('16kb'), async (req, res) => {
      const b = req.body ?? {};
      const email = b.email ? normEmail(str(b.email, 254)) : null;
      const keyPrefix = b.key_prefix ? str(b.key_prefix, 16) : null;
      const release = str(b.release, 200); const file = str(b.file, 200); const rule = str(b.rule, 60); const why = str(b.why, 20);
      if ((!email && !keyPrefix) || (email && !validEmail(email)) || !NAME_RE.test(release) || !NAME_RE.test(file) || !RULE_RE.test(rule) || !WHY.includes(why)) {
        return fail(res, 400, 'bad_request', 'email or key_prefix, release, file, rule and why are needed');
      }
      const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(String(b.at ?? '')) ? now(new Date(b.at)) : now();
      let customerId = null;
      if (keyPrefix) {
        const k = await db.get('SELECT customer_id FROM entitlements_keys WHERE prefix = ?', [keyPrefix]);
        if (!k) return fail(res, 400, 'bad_request', 'unknown key');
        customerId = Number(k.customer_id);
      } else if (why !== 'staff' && why !== 'admin') {
        // the customer the download was for: an own customer whose licences meet the rule first, then a partner's
        const e = await entitlementsFor(S, email);
        const fits = e.customers.filter((c) => meets(rule, c.licences));
        customerId = (fits.find((c) => c.own) ?? fits[0] ?? e.customers.find((c) => c.own) ?? null)?.id ?? null;
      }
      const id = await db.insert('entitlements_downloads', { customer_id: customerId, email, key_prefix: keyPrefix, release_tag: release, file, rule, why, at, created_at: now() });
      await S.events.emit('release.downloaded', { release, file, rule, why, customer_id: customerId, email, key_prefix: keyPrefix, at });
      res.status(201).json({ id, customer_id: customerId });
    });

    // API (key: downloads): POST /api/service/download-keys/check {key} — the customer a download key belongs to and
    // what its licences allow (L10). The key goes in the body, never in an address that might be logged.
    r.post('/api/service/download-keys/check', downloadsKey, jsonBody('4kb'), async (req, res) => {
      res.set('cache-control', 'no-store');
      const key = String(req.body?.key ?? '');
      if (!KEY_RE.test(key)) return fail(res, 404, 'unknown_key');
      const k = await db.get('SELECT * FROM entitlements_keys WHERE key_hash = ? AND active = 1', [keyHash(key)]);
      if (!k) return fail(res, 404, 'unknown_key');
      const cs = iface(S, 'customers');
      const a = cs ? await cs.get(k.customer_id) : null;
      if (!a || a.status !== 'active') return fail(res, 404, 'unknown_key');
      if (!k.last_used_at || Date.now() - Date.parse(`${String(k.last_used_at).replace(' ', 'T')}Z`) > 60000) await db.update('entitlements_keys', k.id, { last_used_at: now() });
      const e = await customerEntitlements(S, k.customer_id);
      res.json({ customer: { id: Number(a.id), name: a.name }, key: { prefix: k.prefix, name: k.name }, staff: false, complete: true, ...e });
    });

    // the customer's page: make and revoke download keys (its own contacts, and staff who manage customers)
    const keyCustomer = async (ctx, id) => {
      const cs = iface(S, 'customers');
      const a = cs ? await cs.get(int(id)) : null;
      if (!a) return null;
      return mayManageKeys(ctx, await reachOf(S, ctx), a.id) ? a : null;
    };
    r.post('/customers/:id/download-keys', need(['customers.manage', 'customers.mine']), async (req, res) => {
      const ctx = req.ctx;
      const a = await keyCustomer(ctx, req.params.id);
      if (!a) return notFound(ctx);
      const name = str(req.body.name, 200).trim();
      if (!name) return ctx.redirect(`/customers/${a.id}`, 'Say what the key is for.', 'error');
      const key = newKey();
      const prefix = key.slice(0, 14);
      await db.insert('entitlements_keys', { customer_id: a.id, name, key_hash: keyHash(key), prefix, active: 1, created_by: ctx.user.id, created_at: now() });
      await ctx.audit('download_key.create', 'customer', a.id, { prefix, name });
      render(ctx, {
        title: 'Download key made',
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/customers', 'Customers'], [`/customers/${a.id}`, a.name], 'Download key'], title: 'Download key made', lead: `${a.name}: ${name}` }),
        body: html`<div class="notice warn">Copy the key now: it is shown only this once. Keep it like a password.</div>
<p><code class="mono" style="user-select:all">${key}</code></p>
<p>A script downloads a file the customer's licences allow like this:</p>
<pre><code>curl -fLO -H "Authorization: Bearer ${key}" https://downloads.oneofficeautomation.com/get/&lt;release&gt;/&lt;file&gt;</code></pre>
<p><a class="btn" href="/customers/${a.id}">Back to ${a.name}</a></p>`,
      });
    });
    r.post('/customers/:id/download-keys/:kid/revoke', need(['customers.manage', 'customers.mine']), async (req, res) => {
      const ctx = req.ctx;
      const a = await keyCustomer(ctx, req.params.id);
      if (!a) return notFound(ctx);
      const k = await db.get('SELECT * FROM entitlements_keys WHERE id = ? AND customer_id = ?', [int(req.params.kid), a.id]);
      if (!k) return notFound(ctx);
      if (Number(k.active)) {
        await db.update('entitlements_keys', k.id, { active: 0, revoked_at: now() });
        await ctx.audit('download_key.revoke', 'customer', a.id, { prefix: k.prefix });
      }
      await ctx.redirect(`/customers/${a.id}`, `Key ${k.prefix}… revoked. downloads. stops taking it within 10 minutes.`);
    });

    // staff: every product download, counts by file, CSV
    r.get('/product-downloads', need('entitlements.log'), async (req, res) => {
      const ctx = req.ctx;
      const reach = await reachOf(S, ctx);
      const w = customerWhere(reach, 'd.customer_id');
      const cid = int(req.query.customer);
      const where = `${reach.staff ? '1 = 1' : w.sql}${cid ? ' AND d.customer_id = ?' : ''}`;
      const params = [...(reach.staff ? [] : w.params), ...(cid ? [cid] : [])];
      const rows = await db.all(`SELECT d.*, a.name AS customer_name FROM entitlements_downloads d LEFT JOIN customers_accounts a ON a.id = d.customer_id WHERE ${where} ORDER BY d.id DESC LIMIT 5000`, params);
      const counts = await db.all(`SELECT d.release_tag, d.file, COUNT(*) AS n FROM entitlements_downloads d WHERE ${where} GROUP BY d.release_tag, d.file ORDER BY d.release_tag DESC, n DESC`, params);
      if (wantsCsv(req)) {
        if (!mayExport(ctx, reach)) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        return sendCsv(res, 'product-downloads', rows, [['Release', (x) => x.release_tag], ['File', (x) => x.file], ['Customer', (x) => x.customer_name], ['Person', (x) => x.email], ['Key', (x) => x.key_prefix], ['Rule', (x) => x.rule], ['Why', (x) => x.why], ['When', (x) => x.at]]);
      }
      render(ctx, {
        title: 'Product downloads', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], 'Product downloads'], title: 'Product downloads', lead: 'Installation files taken from downloads.oneofficeautomation.com: who, which file, and why it was allowed.' }),
        body: html`<section class="section-head"><h2>Counts</h2><span class="spacer"></span>${csvLink(ctx)}</section>
${table(counts, [{ label: 'Release', cell: (x) => x.release_tag }, { label: 'File', cell: (x) => html`<span class="mono">${x.file}</span>` }, { label: 'Downloads', cell: (x) => String(x.n) }], { empty: 'Nothing downloaded yet.' })}
<section class="section-head"><h2>Every download</h2></section>
${table(rows, [{ label: 'When', cell: (x) => when(ctx, x.at) }, { label: 'File', cell: (x) => html`<span class="mono">${x.file}</span>` }, { label: 'Release', cell: (x) => x.release_tag },
    { label: 'Customer', cell: (x) => (x.customer_id ? html`<a href="/customers/${x.customer_id}">${x.customer_name ?? x.customer_id}</a>` : '') },
    { label: 'Person or key', cell: (x) => x.email || (x.key_prefix ? html`<span class="mono">${x.key_prefix}…</span>` : '') }, { label: 'Allowed by', cell: (x) => WHY_LABEL[x.why] ?? x.why }], { empty: 'Nothing downloaded yet.' })}`,
      });
    });
  },
};

/** Who may make and revoke a customer's download keys: staff who manage customers, and the customer's own contacts. */
function mayManageKeys(ctx, reach, customerId) {
  if (reach.staff) return has(ctx.user, 'customers.manage');
  return (reach.ownCustomerIds ?? []).includes(Number(customerId));
}
