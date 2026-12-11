// usage (off by default): customers upload the usage export; staff see in use next to licensed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';

let P; let lm; let c1; let c2;
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('c1@one.test', ['member']);
  await P.person('c2@two.test', ['member']);
  P.one = await P.customer('One', { contacts: ['c1@one.test'] });
  P.two = await P.customer('Two', { contacts: ['c2@two.test'] });
  await P.licence(P.one, { id: 'LIC-U1', seats: { developer: 2, unattended_runner: 1 } });
  [lm, c1, c2] = await Promise.all(['lm@ooa.test', 'c1@one.test', 'c2@two.test'].map((e) => P.signIn(e)));
});
after(() => P.close());

test('upload, compare, and keep to one\'s own customer', async () => {
  let r = await c1.upload('/usage', '/usage', { customer_id: String(P.one) }, JSON.stringify({ licence: 'LIC-U1', in_use: { developer: 3, unattended_runner: 1 } }), 'usage.json');
  assert.equal(r.status, 303);
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM usage_reports')).n), 1);
  const page = (await lm.text('/usage')).body;
  assert.match(page, /Over: Developer/);
  r = await c2.upload('/usage', '/usage', { customer_id: String(P.one) }, '{"developer":1}', 'usage.json');
  assert.equal(r.status, 404, 'not their customer');
  r = await c2.upload('/usage', '/usage', { customer_id: String(P.two) }, JSON.stringify({ licence: 'LIC-U1', developer: 1 }), 'usage.json');
  assert.equal(r.status, 303);
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM usage_reports')).n), 1, 'a licence of another customer is refused');
  assert.doesNotMatch((await c2.text('/usage')).body, /<td>LIC-U1/);
  const csv = await (await lm.go('/usage?format=csv')).text();
  assert.match(csv, /LIC-U1/);
});

test('off by default', async () => {
  const P2 = await startPortal({ env: { USAGE: '' } });
  try {
    await P2.person('lm@ooa.test', ['licence_manager'], 'staff');
    assert.equal((await (await P2.signIn('lm@ooa.test')).go('/usage')).status, 404);
  } finally { await P2.close(); }
});
