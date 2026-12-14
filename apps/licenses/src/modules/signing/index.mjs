// The signing bridge (plan 6.2 module 4, 6.3; API section 3.2). The vendor key never leaves the owner's PC: approved
// requests wait in a queue; `ooa license sync` on the PC signs in with a device key (challenge, then a short token),
// fetches the queue, signs each item with the existing issue code and uploads the file. Every upload is checked: the
// format, the Ed25519 signature over the payload bytes with the product's public key, and every term against the
// queue item. A good file goes to the register (event licence.signed); a bad one is refused (422) and logged.
import { randomBytes, verify as edVerify } from 'node:crypto';
import { html, field, esc } from '@ooa-portals/portal-core/html.mjs';
import { render, need, str, int, notFound } from '@ooa-portals/portal-core/app.mjs';
import { now, toDate, table as tbl } from '@ooa-portals/portal-core/db.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { sha256, rateLimiter } from '@ooa-portals/portal-core/auth.mjs';
import { form, input, button, table, heroSlim, textarea, badge, when } from '@ooa-portals/portal-core/ui.mjs';
import { sendCsv } from '../../lib/csv.mjs';
import { listState, sqlPage, sqlCounts, filterGroup, listPage } from '../../lib/listpage.mjs';
import { R } from '../../lib/roles.mjs';
import { changes } from '../../lib/audit.mjs';
import { jsonBody, fail, bearer } from '../../lib/api.mjs';
import { mayExport, reachOf } from '../../lib/iface.mjs';
import { wantsCsv, csvLink, actionButton } from '../../lib/bits.mjs';
import { verifyFile, compareTerms, queueTerms, publicKeyOf, fingerprint, sha256hex, fromJson } from '../../lib/licence.mjs';

const CHALLENGE_SECONDS = 300;
const TOKEN_SECONDS = 1800;
const MAX_FILE = 200 * 1024;
const FP_RE = /^[0-9a-f]{16}$/;
const later = (s) => now(new Date(Date.now() + s * 1000));
const QUEUE_STATES = { waiting: 'Waiting for the PC', signed: 'Signed', cancelled: 'Cancelled' };

export const signingModule = {
  id: 'signing',
  name: 'Signing bridge',
  migrations: [{
    id: '001',
    tables: [
      tbl('signing_devices', {
        id: 'id', name: 'str:200!', public_key: 'str:200!', fingerprint: 'str:16!', active: 'bool!=1', created_by: 'ref', created_at: 'time!', last_used_at: 'time', switched_off_at: 'time',
      }, { unique: [['fingerprint']] }),
      tbl('signing_challenges', { id: 'id', device_id: 'ref!', challenge_hash: 'str:64!', expires_at: 'time!', used_at: 'time', created_at: 'time!' }, { unique: [['challenge_hash']], indexes: [['expires_at']] }),
      tbl('signing_tokens', { id: 'id', device_id: 'ref!', token_hash: 'str:64!', expires_at: 'time!', created_at: 'time!' }, { unique: [['token_hash']], indexes: [['expires_at']] }),
      tbl('signing_queue', {
        id: 'id', request_id: 'ref', request_ref: 'str:40', customer_id: 'ref', licence_id: 'str:40!', terms: 'json!', summary: 'str:500', status: "str:20!='waiting'",
        replaces: 'str:40', requested_by: 'str:254', approved_by: 'str:600', file_text: 'text', sha256: 'str:64', signed_at: 'time', device_id: 'ref', source: 'str:20',
        refusals: 'int!=0', created_at: 'time!',
      }, { unique: [['licence_id']], indexes: [['status']] }),
    ],
  }],
  permissions: [
    { key: 'signing.view', label: 'See the signing queue and devices', group: 'Licences' },
    { key: 'signing.manage', label: 'Add and switch off signing devices, cancel queue items', group: 'Licences' },
  ],
  roles: [
    { code: 'admin', grants: { 'signing.view': 'all', 'signing.manage': 'all' } },
    { ...R.licence_manager, grants: { 'signing.view': 'all', 'signing.manage': 'all' } },
    { ...R.licence_support, grants: { 'signing.view': 'all' } },
  ],
  menu: () => [{ href: '/signing', label: 'Signing', icon: 'pen', group: 'Licences', perm: 'signing.view', order: 40 }],
  tiles: () => [{ href: '/signing', icon: 'shield', title: 'Signing', desc: 'Approved licences waiting for the owner\'s PC, and its devices', perm: 'signing.view' }],
  jobs: [{ name: 'tidy', every: 3600000, run: async (S) => {
    await S.db.run('DELETE FROM signing_challenges WHERE expires_at < ?', [now(new Date(Date.now() - 86400000))]);
    await S.db.run('DELETE FROM signing_tokens WHERE expires_at < ?', [now(new Date(Date.now() - 86400000))]);
  } }],

  api(S) {
    const db = S.db;
    /** Checks a file against a waiting item and passes it on. Returns { status, body } as the upload API answers. */
    async function accept(queueId, text, { user = null, ip = null, deviceId = null, source = 'bridge' } = {}) {
      const item = await db.get('SELECT * FROM signing_queue WHERE id = ?', [Number(queueId)]);
      if (!item) return { status: 404, body: { error: 'not_found', detail: 'There is no such queue item.' } };
      if (item.status === 'signed') return { status: 409, body: { error: 'already_signed', detail: `${item.licence_id} is signed already.` } };
      if (item.status !== 'waiting') return { status: 409, body: { error: 'cancelled', detail: 'This queue item was cancelled.' } };
      const refuse = async (error, detail) => {
        await db.run('UPDATE signing_queue SET refusals = refusals + 1 WHERE id = ?', [item.id]);
        await S.audit({ user, ip }, 'signing.refused', 'licence', item.licence_id, { queue_id: item.id, error, detail, device: deviceId, source, sha256: sha256hex(text) });
        S.log.warn?.(`signing: upload for ${item.licence_id} refused (${error}): ${detail}`);
        return { status: 422, body: { error, detail } };
      };
      const chk = verifyFile(text, S.config.vendorPublicKey);
      if (!chk.ok) return refuse(chk.error, chk.detail);
      const differ = compareTerms(chk.raw, fromJson(item.terms, {}));
      if (differ.length) return refuse('terms_differ', `These terms differ from the approved request: ${differ.join(', ')}`);
      const hash = sha256hex(text);
      const at = now();
      const done = await db.run("UPDATE signing_queue SET status = 'signed', file_text = ?, sha256 = ?, signed_at = ?, device_id = ?, source = ? WHERE id = ? AND status = 'waiting'", [text, hash, at, deviceId, source, item.id]);
      if (!done.changes) return { status: 409, body: { error: 'already_signed', detail: `${item.licence_id} is signed already.` } };
      await S.audit({ user, ip }, 'signing.upload', 'licence', item.licence_id, { queue_id: item.id, device: deviceId, source, sha256: hash, changes: changes({ status: 'waiting' }, { status: 'signed' }) });
      await S.events.emit('licence.signed', {
        file: text, sha256: hash, terms: chk.terms, customer_id: item.customer_id == null ? null : Number(item.customer_id), request_id: item.request_id == null ? null : Number(item.request_id),
        request_ref: item.request_ref, replaces: item.replaces, requested_by: item.requested_by, approved_by: item.approved_by, source, by: user?.id ?? null, ip, queue_id: item.id,
      });
      return { status: 200, body: { licence: item.licence_id, sha256: hash } };
    }
    return {
      accept,
      /** The items waiting for a file: [{ queue_id, request, licence, summary }]. */
      waiting: async () => (await db.all("SELECT * FROM signing_queue WHERE status = 'waiting' ORDER BY id")).map((q) => ({ queue_id: Number(q.id), request: q.request_ref, licence: q.licence_id, summary: q.summary })),
    };
  },

  listen(S, on) {
    on('request.approved', async (p) => {
      if (await S.db.get('SELECT id FROM signing_queue WHERE licence_id = ?', [p.terms.id])) return;
      const id = await S.db.insert('signing_queue', {
        request_id: p.request_id ?? null, request_ref: p.ref ?? null, customer_id: p.customer_id ?? null, licence_id: p.terms.id, terms: queueTerms(p.terms), summary: String(p.summary ?? '').slice(0, 500),
        status: 'waiting', replaces: p.replaces ?? null, requested_by: p.requested_by ?? null, approved_by: p.approved_by ?? null, created_at: now(),
      });
      await S.audit(null, 'signing.queued', 'licence', p.terms.id, { queue_id: id, request: p.ref });
    });
  },

  routes(r, S) {
    const db = S.db;
    const api = () => S.module('signing').api(S);
    const byIp = rateLimiter({ max: 60, windowMs: 15 * 60000 });
    const byDevice = rateLimiter({ max: 20, windowMs: 15 * 60000 });
    const device = (fp) => db.get('SELECT * FROM signing_devices WHERE fingerprint = ?', [fp]);
    /** The device behind a Bearer token, or null. */
    const tokenDevice = async (req) => {
      const t = bearer(req);
      if (!t || t.length < 32) return null;
      const row = await db.get('SELECT t.device_id, t.expires_at FROM signing_tokens t WHERE t.token_hash = ?', [sha256(t)]);
      if (!row || toDate(row.expires_at).getTime() < Date.now()) return null;
      const d = await db.get('SELECT * FROM signing_devices WHERE id = ?', [row.device_id]);
      return d && Number(d.active) === 1 ? d : null;
    };

    // ---- the API for `ooa license sync` ----
    r.post('/api/signing/challenge', jsonBody('16kb'), async (req, res) => {
      if (!byIp(`c:${req.ip}`)) return fail(res, 429, 'rate_limited', 'Too many tries. Wait 15 minutes.');
      const fp = typeof req.body?.device === 'string' ? req.body.device.trim().toLowerCase() : '';
      if (!FP_RE.test(fp)) return fail(res, 400, 'bad_request', 'device: the fingerprint (16 hex characters) is needed.');
      if (!byDevice(`c:${fp}`)) return fail(res, 429, 'rate_limited', 'Too many tries for this device. Wait 15 minutes.');
      const d = await device(fp);
      if (!d || Number(d.active) !== 1) {
        await S.audit({ user: null, ip: req.ip }, 'signing.challenge_refused', 'device', fp, { why: d ? 'switched_off' : 'unknown' });
        return fail(res, 401, 'unauthorized', 'Unknown or switched-off device.');
      }
      const challenge = randomBytes(32).toString('base64');
      await db.insert('signing_challenges', { device_id: d.id, challenge_hash: sha256(challenge), expires_at: later(CHALLENGE_SECONDS), created_at: now() });
      res.json({ challenge, expires_in: CHALLENGE_SECONDS });
    });

    r.post('/api/signing/token', jsonBody('16kb'), async (req, res) => {
      if (!byIp(`t:${req.ip}`)) return fail(res, 429, 'rate_limited', 'Too many tries. Wait 15 minutes.');
      const b = req.body ?? {};
      const fp = typeof b.device === 'string' ? b.device.trim().toLowerCase() : '';
      if (!FP_RE.test(fp) || typeof b.challenge !== 'string' || typeof b.signature !== 'string' || b.challenge.length > 200 || b.signature.length > 200) {
        return fail(res, 400, 'bad_request', 'device, challenge and signature are needed.');
      }
      if (!byDevice(`t:${fp}`)) return fail(res, 429, 'rate_limited', 'Too many tries for this device. Wait 15 minutes.');
      const d = await device(fp);
      const ch = await db.get('SELECT * FROM signing_challenges WHERE challenge_hash = ?', [sha256(b.challenge)]);
      // a challenge works once, whatever the answer
      if (ch && !ch.used_at) await db.run('UPDATE signing_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL', [now(), ch.id]);
      const refuse = async (why) => { await S.audit({ user: null, ip: req.ip }, 'signing.token_refused', 'device', fp, { why }); return fail(res, 401, 'unauthorized', 'The device could not be signed in.'); };
      if (!d || Number(d.active) !== 1) return refuse(d ? 'switched_off' : 'unknown');
      if (!ch || ch.used_at || Number(ch.device_id) !== Number(d.id) || toDate(ch.expires_at).getTime() < Date.now()) return refuse('challenge');
      const key = publicKeyOf(d.public_key);
      let good = false;
      try { good = Boolean(key) && edVerify(null, Buffer.from(b.challenge, 'utf8'), key, Buffer.from(b.signature, 'base64')); } catch { good = false; }
      if (!good) return refuse('signature');
      const token = randomBytes(32).toString('base64url');
      await db.insert('signing_tokens', { device_id: d.id, token_hash: sha256(token), expires_at: later(TOKEN_SECONDS), created_at: now() });
      await db.update('signing_devices', d.id, { last_used_at: now() });
      await S.audit({ user: null, ip: req.ip }, 'signing.token', 'device', fp, { device: d.name });
      res.json({ token, expires_in: TOKEN_SECONDS });
    });

    r.get('/api/signing/queue', async (req, res) => {
      const d = await tokenDevice(req);
      if (!d) return fail(res, 401, 'unauthorized', 'A valid token is needed.');
      const items = await db.all("SELECT * FROM signing_queue WHERE status = 'waiting' ORDER BY id");
      res.json({ items: items.map((q) => ({ queue_id: Number(q.id), request: q.request_ref, terms: queueTerms(fromJson(q.terms, {})), summary: q.summary })) });
    });

    r.post('/api/signing/upload', jsonBody(`${MAX_FILE * 2}b`), async (req, res) => {
      const d = await tokenDevice(req);
      if (!d) return fail(res, 401, 'unauthorized', 'A valid token is needed.');
      const b = req.body ?? {};
      if (!Number.isInteger(b.queue_id) || typeof b.file !== 'string' || !b.file.trim()) return fail(res, 400, 'bad_request', 'queue_id (a number) and file (the licence file text) are needed.');
      if (Buffer.byteLength(b.file, 'utf8') > MAX_FILE) return fail(res, 422, 'format', 'The file is too large to be a licence file.');
      const out = await api().accept(b.queue_id, b.file, { ip: req.ip, deviceId: d.id, source: 'bridge' });
      res.status(out.status).json(out.body);
    });

    // ---- staff pages ----
    const viewPerm = need('signing.view');
    const manage = need('signing.manage');
    // The queue (page kit, look A): search, state filter, sort, grouped by state, numbered, paged in SQL.
    r.get('/signing', viewPerm, async (req, res) => {
      const ctx = req.ctx;
      const STATE_OPTS = Object.entries(QUEUE_STATES).map(([value, label]) => ({ value, label }));
      const filters = [{ name: 'status', label: 'State', options: STATE_OPTS }];
      const sort = { name: 'sort', label: 'Sort', options: [{ value: 'new', label: 'Newest first' }, { value: 'old', label: 'Oldest first' }] };
      const ORDER = { new: 'id DESC', old: 'id' };
      const state = listState(req.query, { filters, sort });
      const where = ['1 = 1'];
      const params = [];
      const q = str(state.q, 100);
      if (q) { where.push('(licence_id LIKE ? OR request_ref LIKE ? OR summary LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      const counts = await sqlCounts(db, { from: 'signing_queue', where, params, col: 'status' });
      if (state.filters.status) { where.push('status = ?'); params.push(state.filters.status); }
      if (wantsCsv(req)) {
        if (!mayExport(ctx, await reachOf(S, ctx))) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        const rows = await db.all(`SELECT * FROM signing_queue WHERE ${where.join(' AND ')} ORDER BY ${ORDER[state.sort]} LIMIT 20000`, params);
        return sendCsv(res, 'signing-queue', rows, [['Queue id', (x) => x.id], ['Request', (x) => x.request_ref], ['Licence', (x) => x.licence_id], ['Summary', (x) => x.summary], ['State', (x) => QUEUE_STATES[x.status]],
          ['Refused uploads', (x) => x.refusals], ['SHA-256', (x) => x.sha256], ['Signed', (x) => x.signed_at], ['Source', (x) => x.source], ['Queued', (x) => x.created_at]]);
      }
      const result = await sqlPage(db, { from: 'signing_queue', where, params, order: ORDER[state.sort], state });
      const mng = has(ctx.user, 'signing.manage');
      render(ctx, {
        title: 'Signing', wide: true,
        body: listPage(ctx, {
          base: '/signing', eyebrow: 'Licences', title: 'Signing queue',
          intro: 'Approved licences wait here until "ooa license sync" on the owner\'s PC signs them. The vendor key never comes to this site.',
          badges: [`${counts.waiting ?? 0} waiting`],
          actions: String(html`<a class="btn" href="/signing/devices">Devices</a>${csvLink(ctx)}`),
          search: { placeholder: 'Licence, request or summary' }, filters, sort, state, result,
          groups: [filterGroup('/signing', req.query, state, { label: 'State', name: 'status', options: STATE_OPTS, counts })], groupsLabel: 'State',
          columns: [
            // two columns besides the number, so the summary has room on a phone: the queue id, request, state,
            // refusals and Cancel sit under the licence
            { key: 'licence_id', label: 'Licence', width: 40, html: (x) => `<span class="ok-mono">${x.status === 'signed' && S.enabled.has('register') ? `<a href="/licences/${esc(x.licence_id)}">${esc(x.licence_id)}</a>` : esc(x.licence_id)}</span>`
              + `<br><span class="muted small">Queue ${esc(String(x.id))}${x.request_ref ? ` · ${S.enabled.has('requests') && !String(x.request_ref).startsWith('DEMO-') ? `<a href="/requests/${esc(x.request_ref)}">${esc(x.request_ref)}</a>` : esc(x.request_ref)}` : ''}</span>`
              + `<br>${String(badge(QUEUE_STATES[x.status] ?? x.status, x.status === 'signed' ? 'ok' : x.status === 'waiting' ? 'warn' : ''))}`
              + (Number(x.refusals) ? ` <span class="muted small">${esc(String(x.refusals))} refused</span>` : '')
              + (mng && x.status === 'waiting' ? ` ${String(actionButton(ctx, `/signing/queue/${x.id}/cancel`, 'Cancel'))}` : '') },
            { key: 'summary', label: 'Summary', width: 54 },
          ],
          empty: { title: 'Nothing in the queue.' },
        }),
      });
    });
    r.post('/signing/queue/:id/cancel', manage, async (req, res) => {
      const ctx = req.ctx;
      const q = await db.get('SELECT * FROM signing_queue WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!q) return notFound(ctx);
      if (q.status !== 'waiting') return ctx.redirect('/signing', 'Only a waiting item can be cancelled.', 'warn');
      await db.update('signing_queue', q.id, { status: 'cancelled' });
      await ctx.audit('signing.cancel', 'licence', q.licence_id, { queue_id: q.id, changes: changes({ status: q.status }, { status: 'cancelled' }) });
      await ctx.redirect('/signing', `${q.licence_id} taken out of the queue.`);
    });

    r.get('/signing/devices', viewPerm, async (req, res) => {
      const ctx = req.ctx;
      const rows = await db.all('SELECT * FROM signing_devices ORDER BY id');
      if (wantsCsv(req)) {
        if (!mayExport(ctx, await reachOf(S, ctx))) return res.status(403).type('text').send('Exports need the finance or licence manager role.');
        return sendCsv(res, 'signing-devices', rows, [['Name', (d) => d.name], ['Fingerprint', (d) => d.fingerprint], ['On', (d) => (Number(d.active) ? 'yes' : 'no')], ['Added', (d) => d.created_at], ['Last used', (d) => d.last_used_at]]);
      }
      const mng = has(ctx.user, 'signing.manage');
      render(ctx, {
        title: 'Signing devices', wide: true,
        hero: heroSlim({ crumbs: [['/', 'Home'], ['/signing', 'Signing'], 'Devices'], title: 'Signing devices', lead: 'The PCs that may fetch the queue and upload signed files. Each signs in with its own key; only the public half is kept here.' }),
        body: html`<div class="section-head"><span></span>${csvLink(ctx)}</div>${table(rows, [
    { label: 'Name', cell: (d) => d.name }, { label: 'Fingerprint', cell: (d) => html`<span class="mono">${d.fingerprint}</span>` }, { label: 'State', cell: (d) => (Number(d.active) ? badge('On', 'ok') : badge('Off', 'bad')) },
    { label: 'Last used', cell: (d) => when(ctx, d.last_used_at) },
    ...(mng ? [{ label: '', cell: (d) => (Number(d.active) ? actionButton(ctx, `/signing/devices/${d.id}/off`, 'Switch off') : '') }] : []),
  ], { empty: 'No devices yet.' })}
${mng ? html`<section class="card"><h2>Add a device</h2><p class="small">On the owner's PC run <span class="mono">ooa license sync --register</span>; it prints the public half of the device key. Paste it here.</p>
${form(ctx, '/signing/devices', html`${field('Name', input('name', '', { required: true, placeholder: 'Owner PC, office' }))}${field('Public key (X.509, Base64)', textarea('public_key', '', { rows: 2, max: 200, required: true }))}<p>${button('Add the device')}</p>`)}</section>` : ''}`,
      });
    });
    r.post('/signing/devices', manage, async (req, res) => {
      const ctx = req.ctx;
      const name = str(req.body.name, 200);
      const pub = String(req.body.public_key ?? '').replace(/\s+/g, '');
      if (!name) return ctx.redirect('/signing/devices', 'Give the device a name.', 'error');
      if (!publicKeyOf(pub)) return ctx.redirect('/signing/devices', 'That is not an Ed25519 public key (X.509, Base64).', 'error');
      const fp = fingerprint(pub);
      if (await db.get('SELECT id FROM signing_devices WHERE fingerprint = ?', [fp])) return ctx.redirect('/signing/devices', 'That key is added already.', 'warn');
      const id = await db.insert('signing_devices', { name, public_key: pub, fingerprint: fp, active: 1, created_by: ctx.user.id, created_at: now() });
      await ctx.audit('signing.device_add', 'device', fp, { id, changes: changes({}, { name, fingerprint: fp, active: 1 }) });
      await ctx.redirect('/signing/devices', `Device added. Its fingerprint is ${fp}.`);
    });
    r.post('/signing/devices/:id/off', manage, async (req, res) => {
      const ctx = req.ctx;
      const d = await db.get('SELECT * FROM signing_devices WHERE id = ?', [int(req.params.id) ?? 0]);
      if (!d) return notFound(ctx);
      await db.update('signing_devices', d.id, { active: 0, switched_off_at: now() });
      await db.run('DELETE FROM signing_tokens WHERE device_id = ?', [d.id]);
      await ctx.audit('signing.device_off', 'device', d.fingerprint, { changes: changes({ active: Number(d.active) }, { active: 0 }) });
      await ctx.redirect('/signing/devices', 'Device switched off. Its tokens stop working now.');
    });
  },
};
