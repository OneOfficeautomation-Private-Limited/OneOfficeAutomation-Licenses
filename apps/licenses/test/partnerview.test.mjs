// partnerview: a partner's people see their own customers only (partner company from partners. API 2.3, cached);
// without the service key the view says it is not connected.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, fakePartners } from './helpers.mjs';

let partners; let P;
before(async () => {
  partners = await fakePartners({ 'p@acme.test': { code: 'acme', name: 'Acme Automation' }, 'q@zeta.test': { code: 'zeta', name: 'Zeta Partners' } });
  P = await startPortal({ partners });
  for (const e of ['p@acme.test', 'q@zeta.test', 'nobody@x.test']) await P.person(e, ['member']);
  P.initech = await P.customer('Initech', { partner: 'acme' });
  P.hooli = await P.customer('Hooli', { partner: 'zeta' });
  await P.licence(P.initech, { id: 'LIC-INI-1', customer: 'Initech GmbH' });
  await P.licence(P.hooli, { id: 'LIC-HOO-1', customer: 'Hooli GmbH' });
});
after(async () => { await P.close(); await partners.close(); });

test('a partner sees only their own customers, licences and requests', async () => {
  const acme = await P.signIn('p@acme.test');
  const page = await acme.text('/partner');
  assert.equal(page.status, 200);
  assert.match(page.body, /Acme Automation/);
  assert.match(page.body, /Initech/);
  assert.match(page.body, /LIC-INI-1/);
  assert.doesNotMatch(page.body, /Hooli|LIC-HOO-1/);
  assert.equal((await acme.text('/licences/LIC-INI-1')).status, 200);
  assert.equal((await acme.text('/licences/LIC-HOO-1')).status, 404);
  assert.equal((await acme.text(`/customers/${P.hooli}`)).status, 404);
  assert.equal((await acme.go('/delivery/LIC-HOO-1/download', { method: 'POST' })).status, 403, 'no form token, and not theirs');
  const csv = await (await acme.go('/partner?format=csv')).text();
  assert.match(csv, /LIC-INI-1/);
  assert.doesNotMatch(csv, /LIC-HOO-1/);
  const zeta = await P.signIn('q@zeta.test');
  const z = (await zeta.text('/partner')).body;
  assert.match(z, /Hooli/);
  assert.doesNotMatch(z, /Initech/);
  // answers are kept: the stand-in was asked once per person
  await acme.text('/partner');
  assert.equal(partners.calls.filter((c) => c.includes('p%40acme.test')).length, 1);
  assert.ok(partners.calls.every((c) => c.startsWith('/api/service/people?email=')));
});

test('someone who is not a partner sees a plain message', async () => {
  const n = await P.signIn('nobody@x.test');
  assert.match((await n.text('/partner')).body, /does not belong to a partner company/);
  assert.doesNotMatch((await n.text('/licences')).body, /LIC-/);
});

test('without the service key: not connected, and partner people see nothing', async () => {
  const P2 = await startPortal({ env: { PARTNERS_URL: partners.url } });
  try {
    await P2.person('p@acme.test', ['member']);
    const c = await P2.customer('Initech', { partner: 'acme' });
    await P2.licence(c, { id: 'LIC-INI-9' });
    const acme = await P2.signIn('p@acme.test');
    assert.match((await acme.text('/partner')).body, /not connected/);
    assert.doesNotMatch((await acme.text('/licences')).body, /LIC-INI-9/);
    assert.equal(P2.S.config.serviceKeys.partners, undefined);
  } finally { await P2.close(); }
});
