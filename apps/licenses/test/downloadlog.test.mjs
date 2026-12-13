// entitlements L7 and L10: product downloads that downloads. reports are logged against the right customer and shown
// on its page; download keys are made and revoked on the customer's page and checked through the service API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, api, fakePartners } from './helpers.mjs';
import { today, addDays } from '../src/lib/licence.mjs';

const KEY = 'd'.repeat(40);
const post = (P, p, body, token = KEY) => api(P.base, 'POST', p, { body, token });
const plus = (n) => addDays(today(), n);

let P; let partners; let alpha; let beta; let staff; let a; let b;
before(async () => {
  partners = await fakePartners({ 'p@acme.test': { code: 'acme', name: 'Acme Automation' } });
  P = await startPortal({ partners, env: { SERVICE_KEY_DOWNLOADS: KEY } });
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('sup@ooa.test', ['licence_support'], 'staff');
  await P.person('a@alpha.test', ['member']);
  await P.person('b@beta.test', ['member']);
  alpha = await P.customer('Alpha', { partner: 'acme', contacts: ['a@alpha.test'] });
  beta = await P.customer('Beta', { contacts: ['b@beta.test'] });
  await P.licence(alpha, { id: 'LIC-A-1', edition: 'Standard', expires: plus(300), features: ['workflows'] });
  await P.licence(beta, { id: 'LIC-B-1', edition: 'Enterprise', expires: plus(300) });
  staff = await P.signIn('lm@ooa.test');
  a = await P.signIn('a@alpha.test');
  b = await P.signIn('b@beta.test');
});
after(async () => { await P.close(); await partners.close(); });

test('a download is logged against the customer whose licence allowed it; bad bodies and keys are refused', async () => {
  assert.equal((await post(P, '/api/service/downloads', { email: 'a@alpha.test', release: 'v0.2.0', file: 'x.zip', rule: 'any-licence', why: 'licence' }, null)).status, 401);
  assert.equal((await post(P, '/api/service/downloads', { email: 'a@alpha.test', release: '../x', file: 'x.zip', rule: 'any-licence', why: 'licence' })).status, 400);
  assert.equal((await post(P, '/api/service/downloads', { email: 'a@alpha.test', release: 'v0.2.0', file: 'x.zip', rule: 'nonsense', why: 'licence' })).status, 400);
  assert.equal((await post(P, '/api/service/downloads', { release: 'v0.2.0', file: 'x.zip', rule: 'public', why: 'public' })).status, 400, 'no person or key');
  const r = await post(P, '/api/service/downloads', { email: 'A@Alpha.test', release: 'v0.2.0', file: 'ooa-setup-0.2.0.zip', rule: 'any-licence', why: 'licence', at: '2026-12-13T10:00:00Z' });
  assert.equal(r.status, 201);
  assert.equal(r.json.customer_id, alpha);
  const row = await P.db.get('SELECT * FROM entitlements_downloads WHERE id = ?', [r.json.id]);
  assert.equal(row.email, 'a@alpha.test');
  assert.equal(row.release_tag, 'v0.2.0');
  assert.match(String(row.at), /^2026-12-13.10:00:00/);
  // a staff download belongs to no customer
  assert.equal((await post(P, '/api/service/downloads', { email: 'lm@ooa.test', release: 'v0.2.0', file: 'ooa-customer-0.2.0.zip', rule: 'edition:Enterprise', why: 'staff' })).json.customer_id, null);
});

test('the customer page shows its downloads; another customer does not see them; staff see counts and CSV', async () => {
  const page = await a.text(`/customers/${alpha}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h2>Product downloads<\/h2>[^]*ooa-setup-0\.2\.0\.zip/);
  assert.equal((await b.text(`/customers/${alpha}`)).status, 404);
  assert.doesNotMatch((await b.text(`/customers/${beta}`)).body, /ooa-setup-0\.2\.0\.zip/);
  const list = await staff.text('/product-downloads');
  assert.equal(list.status, 200);
  assert.match(list.body, /ooa-customer-0\.2\.0\.zip[^]*Staff/);
  assert.match(list.body, /<td>v0\.2\.0<\/td><td><span class="mono">ooa-setup-0\.2\.0\.zip<\/span><\/td><td>1<\/td>/);
  const csv = await staff.text('/product-downloads?format=csv');
  assert.match(csv.body, /Release,File,Customer/);
  assert.match(csv.body, /a@alpha\.test/);
  assert.equal((await a.text('/product-downloads')).status, 403);
});

test('download keys: a contact makes one (shown once), the API checks it, revoking stops it; others cannot', async () => {
  const made = await a.post(`/customers/${alpha}/download-keys`, { name: 'Build server' }, `/customers/${alpha}`);
  assert.equal(made.status, 200);
  const html = await made.text();
  const key = html.match(/ooa_dl_[A-Za-z0-9_-]{43}/)?.[0];
  assert.ok(key, 'the key is shown');
  assert.match(html, /shown only this once/);
  const row = await P.db.get('SELECT * FROM entitlements_keys WHERE customer_id = ?', [alpha]);
  assert.notEqual(row.key_hash, key);
  assert.equal(row.prefix, key.slice(0, 14));
  assert.doesNotMatch((await a.text(`/customers/${alpha}`)).body, new RegExp(key), 'never shown again');

  assert.equal((await post(P, '/api/service/download-keys/check', { key }, null)).status, 401);
  assert.equal((await post(P, '/api/service/download-keys/check', { key: 'ooa_dl_nope' })).status, 404);
  const ok = await post(P, '/api/service/download-keys/check', { key });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.customer, { id: alpha, name: 'Alpha' });
  assert.equal(ok.json.any_licence, true);
  assert.deepEqual(ok.json.editions, ['Standard']);
  assert.deepEqual(ok.json.features, ['workflows']);
  assert.ok((await P.db.get('SELECT last_used_at FROM entitlements_keys WHERE id = ?', [row.id])).last_used_at);

  // a download with the key is logged for the key's customer
  const d = await post(P, '/api/service/downloads', { key_prefix: row.prefix, release: 'v0.2.0', file: 'ooa-setup-0.2.0.zip', rule: 'any-licence', why: 'key' });
  assert.equal(d.json.customer_id, alpha);

  // another customer's contact cannot make or revoke Alpha's keys
  assert.equal((await b.post(`/customers/${alpha}/download-keys`, { name: 'x' }, `/customers/${beta}`)).status, 404);
  assert.equal((await b.post(`/customers/${alpha}/download-keys/${row.id}/revoke`, {}, `/customers/${beta}`)).status, 404);
  const f = await a.postFlash(`/customers/${alpha}/download-keys/${row.id}/revoke`, {}, `/customers/${alpha}`);
  assert.match(f.flash, /revoked/);
  assert.equal((await post(P, '/api/service/download-keys/check', { key })).status, 404);
  assert.match((await a.text(`/customers/${alpha}`)).body, /Revoked/);
  const audit = await P.db.all("SELECT action FROM audit_log WHERE action LIKE 'download_key.%' ORDER BY id");
  assert.deepEqual(audit.map((x) => x.action), ['download_key.create', 'download_key.revoke']);
});

test('support (no customers.manage) sees keys but cannot make one; webhooks can subscribe to release.downloaded', async () => {
  const sup = await P.signIn('sup@ooa.test');
  const page = await sup.text(`/customers/${alpha}`);
  assert.match(page.body, /Download keys/);
  assert.doesNotMatch(page.body, /Make a download key/);
  const { HOOK_EVENTS } = await import('../src/modules/integrations/index.mjs');
  assert.ok(HOOK_EVENTS.includes('release.downloaded'));
});
