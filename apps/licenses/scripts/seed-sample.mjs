// Fills a local database with sample people, customers, requests and licences for trying the licenses portal.
// Never run it against the server database (it refuses MySQL). The sign-ins are written to data/sample-logins.txt
// (not committed). The sample licence files are signed with a key made here and thrown away: they are NOT valid
// licences for the product, and the portal records them straight in the register (as if the bridge had checked them).
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { createDb, now } from '@ooa-portals/portal-core/db.mjs';
import { createApp } from '@ooa-portals/portal-core/app.mjs';
import { hashPassword } from '@ooa-portals/portal-core/auth.mjs';
import { grantRoles } from '@ooa-portals/portal-core/modules/accounts.mjs';
import { configFromEnv } from '../src/config.mjs';
import { modulesFor } from '../src/modules/index.mjs';
import { signTerms, verifyFile, sha256hex, queueTerms, summaryOf, addDays, today, fingerprint } from '../src/lib/licence.mjs';

const config = configFromEnv();
if (config.db.dialect !== 'sqlite') { console.error('Sample data goes only into a local SQLite database.'); process.exit(1); }
await mkdir(config.dataDir, { recursive: true });
const db = await createDb(config.db);
const { S } = await createApp({ db, config, modules: modulesFor(config.env, { warn() {} }), log: { info() {}, warn() {}, error: console.error } });
if (await db.get("SELECT id FROM users WHERE email LIKE '%@example.test' LIMIT 1")) { console.log('Sample data is already there.'); process.exit(0); }

const password = `Sample-${randomBytes(6).toString('hex')}`;
const hash = await hashPassword(password);
const person = async (email, name, audience, roles) => {
  const id = await db.insert('users', { email, name, password_hash: hash, status: 'active', audience, email_verified: 1, created_at: now(), time_zone: 'UTC', locale: 'en' });
  await grantRoles(db, id, roles);
  return id;
};
await person('admin@example.test', 'Asha Admin', 'staff', ['admin']);
const manager = await person('manager@example.test', 'Lena Licence-Manager', 'staff', ['licence_manager']);
await person('support@example.test', 'Sam Support', 'staff', ['licence_support']);
await person('finance@example.test', 'Fay Finance', 'staff', ['licence_finance']);
const contact = await person('it@globex.example.test', 'Gus Globex', 'member', ['member']);
await person('sales@acme-partner.example.test', 'Pia Partner', 'member', ['member']);

const at = now();
const customer = async (name, legal, country, partner, contacts, installs = []) => {
  const id = await db.insert('customers_accounts', { name, legal_name: legal, country, partner_code: partner, partner_email: partner ? 'renewals@acme-partner.example.test' : null, status: 'active', created_at: at, updated_at: at });
  for (const e of contacts) await db.insert('customers_contacts', { customer_id: id, email: e, name: e.split('@')[0], role: 'main', created_at: at });
  for (const [i, env] of installs) await db.insert('customers_installs', { customer_id: id, install_id: i, environment: env, created_at: at });
  return id;
};
const globex = await customer('Globex', 'Globex GmbH', 'DE', null, ['it@globex.example.test'], [['ooa-7f3a9c21', 'production'], ['ooa-1b22e0aa', 'nonproduction']]);
const initech = await customer('Initech', 'Initech Ltd', 'IN', 'acme', ['ops@initech.example.test'], [['ooa-55c0d1e9', 'production']]);
const umbrella = await customer('Umbrella', 'Umbrella Corp.', 'US', 'acme', ['admin@umbrella.example.test']);
await customer('Hooli', 'Hooli Inc.', 'ZZ', null, []);

// licences, signed with a throw-away key
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const samplePub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const t0 = today();
const issue = async (customerId, terms, extra = {}) => {
  const file = signTerms(terms, privateKey);
  const chk = verifyFile(file, samplePub);
  await S.events.emit('licence.signed', { file, sha256: sha256hex(file), terms: chk.terms, customer_id: customerId, source: 'manual', by: manager, approved_by: 'manager@example.test', ...extra });
};
await issue(globex, { id: 'LIC-2025-0001', customer: 'Globex GmbH', edition: 'Enterprise', issued: addDays(t0, -380), expires: addDays(t0, -15), grace_days: 14, seats: { developer: 3, unattended_runner: 2 }, install_id: 'ooa-7f3a9c21' });
await issue(globex, { id: 'LIC-2026-0001', customer: 'Globex GmbH', edition: 'Enterprise', issued: addDays(t0, -14), expires: addDays(t0, 350), grace_days: 14, seats: { developer: 5, attended_runner: 2, unattended_runner: 3, nonproduction_runner: 1 }, install_id: 'ooa-7f3a9c21' }, { replaces: 'LIC-2025-0001' });
await issue(initech, { id: 'LIC-2026-0002', customer: 'Initech Ltd', edition: 'Standard', issued: addDays(t0, -340), expires: addDays(t0, 25), grace_days: 14, seats: { developer: 2, citizen_developer: 4, attended_runner: 4 } });
await issue(umbrella, { id: 'LIC-2026-0003', customer: 'Umbrella Corp.', edition: 'Community', issued: addDays(t0, -30), expires: addDays(t0, 60), grace_days: 0, seats: { developer: 1 }, notes: 'Trial' });

// a request waiting for approval, and one approved and waiting for the PC
const request = async (ref, customerId, name, type, status, seats, by, extra = {}) => db.insert('requests_requests', {
  ref, type, customer_id: customerId, customer_name: name, raised_by: by, raised_by_email: by === contact ? 'it@globex.example.test' : 'sales@acme-partner.example.test',
  raised_as: by === contact ? 'customer' : 'partner', partner_code: by === contact ? null : 'acme', edition: 'Standard', seats, starts: null, expires: null, grace_days: 14,
  status, approvals: [], features: [], created_at: at, updated_at: at, ...extra,
});
const partnerUser = (await db.get("SELECT id FROM users WHERE email = 'sales@acme-partner.example.test'")).id;
await request('REQ-2026-0001', initech, 'Initech Ltd', 'renewal', 'requested', { developer: 2, citizen_developer: 4, attended_runner: 4 }, partnerUser, { licence_ref: 'LIC-2026-0002' });
const year = t0.slice(0, 4);
const terms = queueTerms({ id: `LIC-${year}-0004`, customer: 'Globex GmbH', edition: 'Standard', issued: t0, expires: addDays(t0, 364), grace_days: 14, seats: { citizen_developer: 10 } });
const rid = await request('REQ-2026-0002', globex, 'Globex GmbH', 'more_seats', 'approved', terms.seats, contact, { licence_id: terms.id, approved_by: 'manager@example.test', approved_at: at });
await db.insert('signing_queue', { request_id: rid, request_ref: 'REQ-2026-0002', customer_id: globex, licence_id: terms.id, terms, summary: summaryOf(terms), status: 'waiting', requested_by: 'it@globex.example.test', approved_by: 'manager@example.test', created_at: at });
for (const [name, value] of [[`request-${year}`, 2], [`licence-${year}`, 4]]) await db.upsert('counters', { name }, { value });

// a sample signing device (its private half is thrown away: add your own with `ooa license sync --register`)
const dev = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
await db.insert('signing_devices', { name: 'Sample PC (no private key)', public_key: dev, fingerprint: fingerprint(dev), active: 0, created_by: manager, created_at: at, switched_off_at: at });

const file = path.join(config.dataDir, 'sample-logins.txt');
await writeFile(file, `Sample sign-ins (local only), password for all: ${password}\nadmin@example.test, manager@example.test, support@example.test, finance@example.test,\nit@globex.example.test (customer contact), sales@acme-partner.example.test (partner: needs SERVICE_KEY_PARTNERS and partners. to know the address)\n`);
console.log(`Sample data added. Sign-ins: ${file}`);
await db.close();
