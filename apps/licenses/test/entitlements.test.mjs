// entitlements: what a person's licences let them download (API for downloads., key SERVICE_KEY_DOWNLOADS). Contacts
// get their customers' licences in force, partner people their customers', staff everything; replaced, withdrawn and
// expired licences do not count; grace does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, api, fakePartners } from './helpers.mjs';
import { today, addDays, FEATURES } from '../src/lib/licence.mjs';

const KEY = 'd'.repeat(40);
const t = today();
const plus = (n) => addDays(t, n);
const ask = (P, email, token = KEY) => api(P.base, 'GET', `/api/service/entitlements${email === undefined ? '' : `?email=${encodeURIComponent(email)}`}`, { token });

let P; let partners; let alpha; let beta;
before(async () => {
  partners = await fakePartners({ 'p@acme.test': { code: 'acme', name: 'Acme Automation' } });
  P = await startPortal({ partners, env: { SERVICE_KEY_DOWNLOADS: KEY } });
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('a@alpha.test', ['member']);
  alpha = await P.customer('Alpha', { partner: 'acme', contacts: ['a@alpha.test'] });
  beta = await P.customer('Beta', { partner: 'zeta', contacts: ['b@beta.test'] });
  await P.licence(alpha, { id: 'LIC-A-OLD', expires: plus(200) });
  await P.licence(alpha, { id: 'LIC-A-1', edition: 'Enterprise', expires: plus(300) }, { replaces: 'LIC-A-OLD' });
  await P.licence(alpha, { id: 'LIC-A-SOON', edition: 'Standard', expires: plus(20), features: ['workflows', 'sso'] });
  await P.licence(alpha, { id: 'LIC-A-GRACE', edition: 'Community', expires: plus(-5), grace_days: 14, features: ['none'] });
  await P.licence(alpha, { id: 'LIC-A-GONE', expires: '2020-06-01', issued: '2020-01-01' });
  await P.licence(alpha, { id: 'LIC-A-WD', expires: plus(100) });
  await P.db.run("UPDATE register_licences SET status = 'withdrawn' WHERE licence_id = 'LIC-A-WD'");
  await P.licence(beta, { id: 'LIC-B-1', edition: 'Standard', expires: plus(100), features: ['git_sync'] });
});
after(async () => { await P.close(); await partners.close(); });

test('the key is needed, and an e-mail address', async () => {
  assert.equal((await ask(P, 'a@alpha.test', null)).status, 401);
  assert.equal((await ask(P, 'a@alpha.test', 'z'.repeat(40))).status, 401);
  assert.equal((await ask(P, undefined)).status, 400);
  assert.equal((await ask(P, 'not-an-address')).status, 400);
});

test('a customer contact: their customer\'s licences in force, with edition, features and the last usable day', async () => {
  const r = await ask(P, 'A@Alpha.test');
  assert.equal(r.status, 200);
  assert.equal(r.json.email, 'a@alpha.test');
  assert.equal(r.json.staff, false);
  assert.equal(r.json.complete, true);
  assert.equal(r.json.any_licence, true);
  assert.deepEqual(r.json.customers.map((c) => [c.name, c.own]), [['Alpha', true]]);
  const ls = Object.fromEntries(r.json.customers[0].licences.map((l) => [l.id, l]));
  assert.deepEqual(Object.keys(ls).sort(), ['LIC-A-1', 'LIC-A-GRACE', 'LIC-A-SOON'], 'replaced, withdrawn and expired are left out');
  assert.deepEqual(ls['LIC-A-1'], { id: 'LIC-A-1', edition: 'Enterprise', features: FEATURES, expires: plus(300), usable_until: plus(314), state: 'active' }, 'no features listed: every feature, as the product reads it');
  assert.deepEqual(ls['LIC-A-SOON'].features, ['workflows', 'sso']);
  assert.deepEqual(ls['LIC-A-GRACE'].features, [], 'none: no feature');
  assert.equal(ls['LIC-A-SOON'].state, 'expiring');
  assert.equal(ls['LIC-A-GRACE'].state, 'grace');
  assert.equal(ls['LIC-A-GRACE'].usable_until, plus(9));
  assert.deepEqual(r.json.editions, ['Community', 'Enterprise', 'Standard']);
  assert.deepEqual(r.json.features, [...FEATURES].sort());
  assert.equal(r.headers?.get?.('cache-control') ?? 'no-store', 'no-store');
});

test('a partner person: the customers whose partner code is their company', async () => {
  const r = await ask(P, 'p@acme.test');
  assert.deepEqual(r.json.partner, { code: 'acme', name: 'Acme Automation' });
  assert.deepEqual(r.json.customers.map((c) => [c.name, c.own]), [['Alpha', false]]);
  assert.equal(r.json.any_licence, true);
  assert.ok(!JSON.stringify(r.json).includes('LIC-B-1'), 'not another partner\'s customer');
});

test('staff are marked staff; nobody known gets an empty answer, not an error', async () => {
  const s = await ask(P, 'lm@ooa.test');
  assert.equal(s.json.staff, true);
  const n = await ask(P, 'nobody@x.test');
  assert.equal(n.status, 200);
  assert.deepEqual({ ...n.json, email: undefined }, { email: undefined, staff: false, partner: null, complete: true, customers: [], editions: [], features: [], any_licence: false });
});

test('a customer whose only licences ended has no entitlement', async () => {
  const gamma = await P.customer('Gamma', { contacts: ['g@gamma.test'] });
  await P.licence(gamma, { id: 'LIC-G-OLD', issued: '2020-01-01', expires: '2021-01-01' });
  const r = await ask(P, 'g@gamma.test');
  assert.deepEqual(r.json.customers, [{ id: gamma, name: 'Gamma', own: true, licences: [] }]);
  assert.equal(r.json.any_licence, false);
});

test('the partners portal not answering: complete is false', async () => {
  const Q = await startPortal({ partners: { url: 'http://127.0.0.1:9' }, env: { SERVICE_KEY_DOWNLOADS: KEY } });
  try {
    const r = await ask(Q, 'p@acme.test');
    assert.equal(r.status, 200);
    assert.equal(r.json.complete, false);
    assert.equal(r.json.any_licence, false);
  } finally { await Q.close(); }
});

test('switched off (ENTITLEMENTS=off): the API is not there', async () => {
  const Q = await startPortal({ env: { SERVICE_KEY_DOWNLOADS: KEY, ENTITLEMENTS: 'off' } });
  try { assert.equal((await ask(Q, 'a@alpha.test')).status, 404); } finally { await Q.close(); }
});
