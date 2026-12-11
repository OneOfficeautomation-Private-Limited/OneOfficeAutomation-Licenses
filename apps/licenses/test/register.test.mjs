// register: every licence with its terms, file and checksum; versions and "replaced by"; marks for the record only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, sha256hex } from './helpers.mjs';

let P; let lm; let sup; let c1; let c2;
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('sup@ooa.test', ['licence_support'], 'staff');
  await P.person('c1@one.test', ['member']);
  await P.person('c2@two.test', ['member']);
  P.one = await P.customer('One', { contacts: ['c1@one.test'] });
  P.two = await P.customer('Two', { contacts: ['c2@two.test'] });
  [lm, sup, c1, c2] = await Promise.all(['lm@ooa.test', 'sup@ooa.test', 'c1@one.test', 'c2@two.test'].map((e) => P.signIn(e)));
});
after(() => P.close());

test('a licence is recorded with all its terms and file; a renewal replaces the earlier version', async () => {
  const { file } = await P.licence(P.one, { id: 'LIC-1', customer: 'One GmbH', seats: { developer: 3, unattended_runner: 2 }, install_id: 'inst-1', notes: 'first' });
  const l = await P.db.get("SELECT * FROM register_licences WHERE licence_id = 'LIC-1'");
  assert.equal(l.sha256, sha256hex(file));
  assert.equal(Number(l.seat_total), 5);
  assert.equal(l.install_id, 'inst-1');
  assert.equal(Number(l.version), 1);
  assert.equal((await P.db.get("SELECT file_text FROM register_files WHERE licence_id = 'LIC-1'")).file_text, file);
  await P.licence(P.one, { id: 'LIC-2', customer: 'One GmbH', expires: '2028-01-01' }, { replaces: 'LIC-1' });
  const old = await P.db.get("SELECT * FROM register_licences WHERE licence_id = 'LIC-1'");
  assert.equal(old.status, 'replaced');
  assert.equal(old.replaced_by, 'LIC-2');
  const nu = await P.db.get("SELECT * FROM register_licences WHERE licence_id = 'LIC-2'");
  assert.equal(Number(nu.version), 2);
  assert.equal(nu.family, 'LIC-1');
  const page = (await c1.text('/licences/LIC-2')).body;
  assert.match(page, /LIC-1/);
  assert.match(page, /Unattended runner|Developer/);
  // the same id twice is not recorded twice
  await P.licence(P.one, { id: 'LIC-2', customer: 'One GmbH' });
  assert.equal(Number((await P.db.get("SELECT COUNT(*) AS n FROM register_licences WHERE licence_id = 'LIC-2'")).n), 1);
});

test('customers see only their own licences; CSV follows the same rule', async () => {
  await P.licence(P.two, { id: 'LIC-T', customer: 'Two GmbH' });
  assert.equal((await c2.text('/licences/LIC-1')).status, 404);
  assert.equal((await c2.text('/delivery/LIC-1')).status, 404);
  const list = (await c2.text('/licences')).body;
  assert.match(list, /LIC-T/);
  assert.doesNotMatch(list, /LIC-1|LIC-2/);
  const csv = await (await c1.go('/licences?format=csv')).text();
  assert.match(csv, /LIC-1/);
  assert.doesNotMatch(csv, /LIC-T/);
  assert.match(csv, /SHA-256/);
  assert.equal((await sup.go('/licences?format=csv')).status, 403, 'support reads but does not export');
  const all = await (await lm.go('/licences?format=csv')).text();
  assert.match(all, /LIC-T/);
  assert.match((await lm.text('/licences?state=replaced')).body, /LIC-1/);
});

test('withdraw is a mark for the record; the page says the file keeps working', async () => {
  const page = (await lm.text('/licences/LIC-2')).body;
  assert.match(page, /cannot be switched off/);
  assert.equal((await c1.post('/licences/LIC-2/mark', { status: 'withdrawn', reason: 'x' })).status, 403);
  assert.equal((await lm.postFlash('/licences/LIC-2/mark', { status: 'withdrawn', reason: '' })).flash, 'Give a reason.');
  const f = await lm.postFlash('/licences/LIC-2/mark', { status: 'withdrawn', reason: 'Contract ended' });
  assert.match(f.flash, /still works where it is installed/);
  const a = await P.db.get("SELECT detail FROM audit_log WHERE action = 'licence.mark' AND object_id = 'LIC-2'");
  assert.deepEqual(JSON.parse(a.detail).changes.status, { before: 'active', after: 'withdrawn' });
  assert.match((await lm.postFlash('/licences/LIC-2/mark', { status: 'withdrawn', reason: 'again' })).flash, /marked already/);
});

test('manual upload: pasted text, a file already there, a missing customer', async () => {
  const { signFile } = await import('./helpers.mjs');
  const t = { id: 'LIC-M', customer: 'One GmbH', edition: 'Community', issued: '2026-01-01', expires: '2026-06-30', grace_days: 0, seats: {} };
  assert.match((await lm.postFlash('/licences/upload', { text: signFile(t), customer_id: '' }, '/licences/upload')).flash, /Choose the customer/);
  const ok = await lm.post('/licences/upload', { text: signFile(t), customer_id: String(P.one) }, '/licences/upload');
  assert.equal(ok.headers.get('location'), '/licences/LIC-M');
  assert.match((await lm.postFlash('/licences/upload', { text: signFile(t), customer_id: String(P.one) }, '/licences/upload')).flash, /in the register already/);
  assert.match((await lm.postFlash('/licences/upload', { text: 'not a licence', customer_id: String(P.one) }, '/licences/upload')).flash, /Refused \(format\)/);
  assert.equal((await c1.go('/licences/upload')).status, 403);
});
