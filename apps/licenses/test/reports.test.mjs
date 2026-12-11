// reports: staff dashboards and CSV, read through the other modules' interfaces.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';

let P; let fin; let sup; let cust;
before(async () => {
  P = await startPortal();
  await P.person('fin@ooa.test', ['licence_finance'], 'staff');
  await P.person('sup@ooa.test', ['licence_support'], 'staff');
  await P.person('c@one.test', ['member']);
  const one = await P.customer('One', { partner: 'acme', country: 'IN', contacts: ['c@one.test'] });
  const two = await P.customer('Two', { country: 'US' });
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  await P.licence(one, { id: 'LIC-E1', edition: 'Enterprise', expires: plus(400), seats: { developer: 3, unattended_runner: 2 } });
  await P.licence(two, { id: 'LIC-S1', edition: 'Standard', expires: plus(10), seats: { developer: 1 } });
  [fin, sup, cust] = await Promise.all(['fin@ooa.test', 'sup@ooa.test', 'c@one.test'].map((e) => P.signIn(e)));
});
after(() => P.close());

test('the dashboard and every CSV', async () => {
  const page = await fin.text('/reports');
  assert.equal(page.status, 200);
  assert.match(page.body, /Live licences by edition/);
  assert.match(page.body, /LIC-S1/, 'expiring soon');
  for (const name of ['editions', 'seats', 'expiring', 'renewals', 'partners', 'countries']) {
    const r = await fin.go(`/reports/${name}.csv`);
    assert.equal(r.status, 200, name);
    assert.match(r.headers.get('content-type'), /text\/csv/);
  }
  const partners = await (await fin.go('/reports/partners.csv')).text();
  assert.match(partners, /acme,1,5,3,0,0,2,0/);
  assert.match(partners, /Direct,1,1/);
  assert.match(await (await fin.go('/reports/countries.csv')).text(), /India/);
  assert.equal((await fin.go('/reports/nothing.csv')).status, 404);
});

test('support reads but does not export; customers do not see reports', async () => {
  assert.equal((await sup.text('/reports')).status, 200);
  assert.equal((await sup.go('/reports/editions.csv')).status, 403);
  assert.equal((await cust.go('/reports')).status, 403);
});
