// customers: accounts, contacts, installations; one customer never sees another's; API 3.1 for partners.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, api, PARTNERS_KEY, fakePartners } from './helpers.mjs';

let P; let partners; let staff; let a; let fin; let sup;
before(async () => {
  partners = await fakePartners({});
  P = await startPortal({ partners });
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('fin@ooa.test', ['licence_finance'], 'staff');
  await P.person('sup@ooa.test', ['licence_support'], 'staff');
  await P.person('a@alpha.test', ['member']);
  staff = await P.signIn('lm@ooa.test');
  fin = await P.signIn('fin@ooa.test');
  sup = await P.signIn('sup@ooa.test');
  a = await P.signIn('a@alpha.test');
});
after(async () => { await P.close(); await partners.close(); });

let alpha; let beta;
test('staff add a customer, a contact and an installation; every change is audited with before and after', async () => {
  let f = await staff.postFlash('/customers', { name: 'Alpha', legal_name: 'Alpha AG', country: 'CH', partner_code: 'acme', partner_email: 'ops@acme.test', status: 'active', notes: '' }, '/customers/new');
  assert.equal(f.flash, 'Customer added.');
  alpha = Number(f.location.split('/').pop());
  f = await staff.postFlash('/customers', { name: 'Beta', country: 'ZZ', partner_code: '', status: 'active' }, '/customers/new');
  beta = Number(f.location.split('/').pop());
  assert.equal((await staff.postFlash('/customers', { name: 'Bad', country: 'QQ' }, '/customers/new')).flash, 'Choose a country from the list (or Other).');
  assert.equal((await staff.postFlash(`/customers/${alpha}/contacts`, { email: 'A@Alpha.test', name: 'A', role: 'technical' })).flash, 'Contact added.');
  assert.equal((await staff.postFlash(`/customers/${alpha}/installs`, { install_id: 'inst-alpha-1', environment: 'production', label: 'Prod' })).flash, 'Installation added.');
  assert.equal((await staff.postFlash(`/customers/${beta}/installs`, { install_id: 'inst-alpha-1', environment: 'production' })).flash, 'That install id is recorded already.');
  await staff.post(`/customers/${alpha}`, { name: 'Alpha', legal_name: 'Alpha AG', country: 'DE', partner_code: 'acme', partner_email: 'ops@acme.test', status: 'active' });
  const audit = await P.db.get("SELECT detail FROM audit_log WHERE action = 'customer.update'");
  assert.deepEqual(JSON.parse(audit.detail).changes, { country: { before: 'CH', after: 'DE' } });
  assert.equal((await P.db.get('SELECT email FROM customers_contacts WHERE customer_id = ?', [alpha])).email, 'a@alpha.test');
});

test('a customer contact sees only their own customer', async () => {
  const list = await a.text('/customers');
  assert.match(list.body, /Alpha/);
  assert.doesNotMatch(list.body, /Beta/);
  assert.equal((await a.text(`/customers/${alpha}`)).status, 200);
  assert.equal((await a.text(`/customers/${beta}`)).status, 404);
  assert.equal((await a.go('/customers/new')).status, 403);
  assert.equal((await a.post(`/customers/${beta}/contacts`, { email: 'x@y.test' })).status, 403);
  const csv = await a.text('/customers?format=csv');
  assert.match(csv.body, /Alpha/);
  assert.doesNotMatch(csv.body, /Beta/);
});

test('CSV: finance exports, support reads but does not export', async () => {
  const csv = await fin.go('/customers?format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const body = await csv.text();
  assert.match(body, /^\ufeff?Id,Name/);
  assert.match(body, /Beta/);
  assert.equal((await sup.text('/customers')).status, 200);
  assert.equal((await sup.go('/customers?format=csv')).status, 403);
  assert.equal((await fin.go(`/customers/${alpha}?format=csv&list=installs`)).status, 200);
});

test('API 3.1: a partner\'s customers with their licence summary', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  await P.licence(alpha, { id: 'LIC-A-1', issued: today, expires: plus(300) });
  await P.licence(alpha, { id: 'LIC-A-2', issued: today, expires: plus(20) });
  await P.licence(alpha, { id: 'LIC-A-3', issued: '2020-01-01', expires: '2021-01-01' });
  await P.licence(beta, { id: 'LIC-B-1', issued: today, expires: plus(100) });
  assert.equal((await api(P.base, 'GET', '/api/service/partner-customers?partner=acme')).status, 401);
  assert.equal((await api(P.base, 'GET', '/api/service/partner-customers?partner=acme', { token: 'z'.repeat(40) })).status, 401);
  assert.equal((await api(P.base, 'GET', '/api/service/partner-customers', { token: PARTNERS_KEY })).status, 400);
  const r = await api(P.base, 'GET', '/api/service/partner-customers?partner=acme', { token: PARTNERS_KEY });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { customers: [{ id: alpha, name: 'Alpha', country: 'DE', licences: { active: 2, expiring_30: 1, expired: 1 }, next_expiry: plus(20) }] });
  assert.deepEqual((await api(P.base, 'GET', '/api/service/partner-customers?partner=other', { token: PARTNERS_KEY })).json, { customers: [] });
});

test('removing a contact takes the customer away from that person', async () => {
  const c = await P.db.get('SELECT id FROM customers_contacts WHERE customer_id = ?', [alpha]);
  assert.equal((await staff.postFlash(`/customers/${alpha}/contacts/${c.id}/remove`)).flash, 'Contact removed.');
  const a2 = await P.signIn('a@alpha.test');
  assert.equal((await a2.text(`/customers/${alpha}`)).status, 404);
});
