// Demo licences for partners: the partners portal asks with its key, the terms go to the signing queue, the PC signs
// them as usual, and the partners portal collects the file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, api, signFile, PARTNERS_KEY } from './helpers.mjs';

let P; let staff;
before(async () => {
  P = await startPortal({ env: { SERVICE_KEY_PARTNERS: PARTNERS_KEY } });
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  staff = await P.signIn('lm@ooa.test');
});
after(() => P.close());

const ask = (body, token = PARTNERS_KEY) => api(P.base, 'POST', '/api/service/demo-licences', { body, token });

test('only the partners portal may ask, with what it needs', async () => {
  assert.equal((await ask({ partner: 'acme', product: 'platform', request: 7 }, 'z'.repeat(40))).status, 401);
  assert.equal((await ask({ partner: 'Acme Ltd!', product: 'platform', request: 7 })).status, 400);
  assert.equal((await ask({ partner: 'acme', request: 7 })).status, 400);
});

test('a demo licence goes to the signing queue and comes back signed', async () => {
  const r = await ask({ partner: 'acme', partner_name: 'Acme Automation', product: 'platform', days: 90, request: 7 });
  assert.equal(r.status, 202);
  assert.match(r.json.id, /^LIC-\d{4}-\d{4}$/);
  assert.equal(r.json.status, 'waiting');
  assert.equal(r.json.key, undefined);
  const days = (Date.parse(r.json.ends_on) - Date.parse(r.json.starts_on)) / 86400000 + 1;
  assert.equal(days, 90);
  // asked again: the same licence, nothing new queued
  const again = await ask({ partner: 'acme', product: 'platform', days: 90, request: 7 });
  assert.equal(again.status, 200);
  assert.equal(again.json.id, r.json.id);
  const q = await P.db.all('SELECT * FROM signing_queue');
  assert.equal(q.length, 1);
  const terms = JSON.parse(q[0].terms);
  assert.equal(terms.id, r.json.id);
  assert.equal(terms.customer, 'Acme Automation (demo, not for resale)');
  assert.equal(terms.grace_days, 0);
  assert.match(terms.notes, /not for resale.*platform.*acme.*7/);
  // the PC signs it
  const up = await P.S.module('signing').api(P.S).accept(q[0].id, signFile(terms));
  assert.equal(up.status, 200);
  const got = await api(P.base, 'GET', `/api/service/demo-licences/${r.json.id}`, { token: PARTNERS_KEY });
  assert.equal(got.json.status, 'signed');
  assert.match(got.json.key, /"format":"ooa-license-1"/);
  assert.equal((await api(P.base, 'GET', '/api/service/demo-licences/LIC-0000-0000', { token: PARTNERS_KEY })).status, 404);
  assert.equal((await api(P.base, 'GET', `/api/service/demo-licences/${r.json.id}`)).status, 401);
});

test('days are capped by the setting; staff see the list', async () => {
  const r = await ask({ partner: 'acme', product: 'docauto', days: 900, request: 8 });
  assert.equal((Date.parse(r.json.ends_on) - Date.parse(r.json.starts_on)) / 86400000 + 1, 180);
  const page = await staff.text('/demos');
  assert.equal(page.status, 200);
  assert.match(page.body, /Acme Automation/);
  assert.match(page.body, /docauto/);
  const csv = await staff.text('/demos?format=csv');
  assert.match(csv.body, /Partner request/);
});
