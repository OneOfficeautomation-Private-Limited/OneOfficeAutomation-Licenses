// What the module tests share: a portal on a free port (SQLite in memory; MySQL in CI with TEST_DB=mysql, emptied
// first), people with roles, a browser-like cookie jar, a stand-in for partners. (API 2.3), and TEST signing keys
// (never the vendor key: the test public key goes in as VENDOR_PUBLIC_KEY).
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createDb, now } from '@ooa-portals/portal-core/db.mjs';
import { createApp } from '@ooa-portals/portal-core/app.mjs';
import { hashPassword } from '@ooa-portals/portal-core/auth.mjs';
import { grantRoles } from '@ooa-portals/portal-core/modules/accounts.mjs';
import { configFromEnv } from '../src/config.mjs';
import { allModules, modulesFor } from '../src/modules/index.mjs';
import { switchName } from '../src/lib/switches.mjs';
import { forgetPartners } from '../src/lib/partners.mjs';
import { signTerms, sha256hex, fingerprint } from '../src/lib/licence.mjs';

export const PW = 'correct-horse-battery-9';
export const PARTNERS_KEY = 'p'.repeat(40);
export const quiet = { info() {}, warn() {}, error(m) { if (!/job /.test(m)) console.error(m); } };

export function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey };
}
/** A TEST "vendor" key pair for this run. */
export const vendor = keyPair();
/** Signs terms as License.sign() does, with the test vendor key (or another key). */
export const signFile = (terms, key = vendor.privateKey) => signTerms(terms, key);
export const signChallenge = (challenge, key) => sign(null, Buffer.from(challenge, 'utf8'), key).toString('base64');
export { sha256hex, fingerprint };

const dbConfig = () => (process.env.TEST_DB === 'mysql'
  ? { dialect: 'mysql', host: process.env.DB_HOST ?? '127.0.0.1', port: Number(process.env.DB_PORT ?? 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }
  : { dialect: 'sqlite', file: ':memory:' });

/** On MySQL every test file starts from an empty database (the files run one after the other). */
async function emptyDb(db) {
  if (db.dialect !== 'mysql') return;
  const rows = await db.all('SHOW TABLES');
  await db.exec('SET FOREIGN_KEY_CHECKS = 0');
  for (const r of rows) await db.exec(`DROP TABLE \`${Object.values(r)[0]}\``);
  await db.exec('SET FOREIGN_KEY_CHECKS = 1');
}

/** A stand-in for partners.: people (e-mail -> { code, name }) answered at /api/service/people with the key. */
export async function fakePartners(people = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push(u.pathname + u.search);
    if (req.headers.authorization !== `Bearer ${PARTNERS_KEY}`) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"unauthorized"}'); }
    if (u.pathname !== '/api/service/people') { res.writeHead(404); return res.end(); }
    const p = people[String(u.searchParams.get('email')).toLowerCase()] ?? null;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ partner: p, roles: p ? ['partner_admin'] : [] }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, people, close: () => new Promise((ok) => server.close(ok)) };
}

/**
 * Starts the portal. env: extra settings (switches). partners: a fakePartners() to connect (sets the key and address).
 * Every off-by-default module is on unless env says otherwise.
 */
export async function startPortal({ env = {}, partners = null } = {}) {
  forgetPartners();
  const dir = await mkdtemp(path.join(tmpdir(), 'licenses-test-'));
  const fullEnv = {
    LICENSES_DATA_DIR: dir, VENDOR_PUBLIC_KEY: vendor.pub,
    ...Object.fromEntries(allModules.filter((m) => m.offByDefault).map((m) => [switchName(m), 'on'])),
    ...(partners ? { SERVICE_KEY_PARTNERS: PARTNERS_KEY, PARTNERS_URL: partners.url } : {}),
    ...env,
  };
  const config = configFromEnv(fullEnv);
  const db = await createDb(dbConfig());
  await emptyDb(db);
  const { app, S } = await createApp({ db, config, modules: modulesFor(fullEnv, quiet), log: quiet });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  S.config.baseUrl = base;
  const hash = await hashPassword(PW);
  const P = {
    S, db, base, dir,
    async person(email, roles, audience = 'member') {
      const id = await db.insert('users', { email, name: email.split('@')[0], password_hash: hash, status: 'active', audience, email_verified: 1, created_at: now() });
      await grantRoles(db, id, roles);
      return id;
    },
    /** Signs in with the password form; returns a cookie jar. */
    async signIn(email) {
      const j = jar(base);
      const r = await j.post('/signin', { email, password: PW }, '/signin');
      assert.equal(r.status, 303, `sign-in of ${email}`);
      assert.notEqual(r.headers.get('location'), '/signin', `sign-in of ${email} refused`);
      return j;
    },
    /** A customer account with contacts, straight in the table. */
    async customer(name, { partner = null, country = 'DE', contacts = [], partnerEmail = null } = {}) {
      const id = await db.insert('customers_accounts', { name, legal_name: `${name} GmbH`, country, partner_code: partner, partner_email: partnerEmail, status: 'active', created_at: now(), updated_at: now() });
      for (const e of contacts) await db.insert('customers_contacts', { customer_id: id, email: e, name: e.split('@')[0], role: 'main', created_at: now() });
      return id;
    },
    /** A licence in the register, signed with the test key (as if the bridge had brought it). */
    async licence(customerId, terms, extra = {}) {
      const t = { customer: 'X GmbH', edition: 'Enterprise', issued: '2026-01-01', expires: '2027-01-01', grace_days: 14, seats: { developer: 2 }, install_id: '', notes: '', features: [], ...terms };
      const file = signFile(t);
      const { verifyFile } = await import('../src/lib/licence.mjs');
      const chk = verifyFile(file, vendor.pub);
      await S.events.emit('licence.signed', { file, sha256: sha256hex(file), terms: chk.terms, customer_id: customerId, source: 'manual', ...extra });
      return { file, terms: chk.terms };
    },
    async close() { server.close(); await db.close(); await rm(dir, { recursive: true, force: true }); },
  };
  return P;
}

/** A browser-like client: keeps the session cookie, reads the CSRF token from the page it posts from. */
export function jar(base) {
  let cookie = '';
  return {
    async go(p, opts = {}) {
      const r = await fetch(base + p, { redirect: 'manual', ...opts, headers: { ...(opts.headers ?? {}), ...(cookie ? { cookie } : {}) } });
      for (const c of r.headers.getSetCookie?.() ?? []) if (c.startsWith('ooa_licenses=')) cookie = c.split(';')[0];
      return r;
    },
    async text(p) { const r = await this.go(p); return { status: r.status, body: await r.text() }; },
    async csrf(p = '/me') { const h = await (await this.go(p)).text(); const t = h.match(/name="_csrf" value="([^"]+)"/)?.[1]; assert.ok(t, `no form on ${p}`); return t; },
    async post(p, fields = {}, from = '/me') {
      const _csrf = await this.csrf(from);
      return this.go(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf, ...fields }) });
    },
    /** Posts a form and returns the flash shown on the page it leads to. */
    async postFlash(p, fields = {}, from = '/me') {
      const r = await this.post(p, fields, from);
      const loc = r.headers.get('location');
      if (r.status !== 303 || !loc) return { status: r.status, flash: '', location: loc };
      const body = await (await this.go(loc)).text();
      return { status: r.status, location: loc, flash: body.match(/class="flash[^"]*"[^>]*>([^<]*)/)?.[1] ?? '' };
    },
    async upload(p, from, fields, file, name) {
      const fd = new FormData();
      fd.append('_csrf', await this.csrf(from));
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      if (file != null) fd.append('file', new Blob([file]), name);
      return this.go(p, { method: 'POST', body: fd });
    },
  };
}

/** Calls a JSON API. */
export async function api(base, method, p, { body, token } = {}) {
  const r = await fetch(base + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, json, text };
}
