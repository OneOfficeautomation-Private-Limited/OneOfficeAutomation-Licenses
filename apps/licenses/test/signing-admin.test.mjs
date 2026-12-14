// The signing pages for staff: the queue (search, filter, CSV, cancel), the devices list (CSV), who may do what,
// the per-device limit on device sign-in, and the hourly tidy job.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { now } from '@ooa-portals/portal-core/db.mjs';
import { signingModule } from '../src/modules/signing/index.mjs';
import { startPortal, keyPair, fingerprint, api } from './helpers.mjs';

let P; let lm; let support; let finance;
const ago = (ms) => now(new Date(Date.now() - ms));
const queued = (licence, extra = {}) => P.db.insert('signing_queue', {
  licence_id: licence, request_ref: `REQ-${licence.slice(4)}`, terms: { id: licence }, summary: `Summary of ${licence}`, status: 'waiting', created_at: now(), ...extra,
});

before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('sup@ooa.test', ['licence_support'], 'staff');
  await P.person('fin@ooa.test', ['licence_finance'], 'staff');
  lm = await P.signIn('lm@ooa.test');
  support = await P.signIn('sup@ooa.test');
  finance = await P.signIn('fin@ooa.test');
  await queued('LIC-2026-9001');
  await queued('LIC-2026-9002', { status: 'signed', signed_at: now(), sha256: 'a'.repeat(64), source: 'bridge' });
  await queued('LIC-2026-9003', { status: 'cancelled', refusals: 2 });
});
after(() => P.close());

test('queue: everyone with signing.view sees it; search and the state filter narrow it', async () => {
  const all = await support.text('/signing');
  assert.equal(all.status, 200);
  for (const id of ['LIC-2026-9001', 'LIC-2026-9002', 'LIC-2026-9003']) assert.match(all.body, new RegExp(id));
  assert.match(all.body, /1 waiting/);
  assert.match(all.body, /2 refused/);
  const found = await support.text('/signing?q=9002');
  assert.match(found.body, /LIC-2026-9002/);
  assert.doesNotMatch(found.body, /LIC-2026-9001/);
  const waiting = await support.text('/signing?status=waiting');
  assert.match(waiting.body, /LIC-2026-9001/);
  assert.doesNotMatch(waiting.body, /LIC-2026-9003/);
  assert.equal((await finance.go('/signing')).status, 403, 'finance has no signing.view');
});

test('queue: only a manager sees Cancel and may cancel, only a waiting item, once; it is logged', async () => {
  const id = (await P.db.get("SELECT id FROM signing_queue WHERE licence_id = 'LIC-2026-9001'")).id;
  assert.doesNotMatch((await support.text('/signing')).body, /\/cancel/, 'support sees no Cancel button');
  assert.match((await lm.text('/signing')).body, new RegExp(`/signing/queue/${id}/cancel`));
  assert.equal((await support.post(`/signing/queue/${id}/cancel`, {}, '/signing')).status, 403);

  const done = await lm.postFlash(`/signing/queue/${id}/cancel`, {}, '/signing');
  assert.match(done.flash, /LIC-2026-9001 taken out of the queue/);
  assert.equal((await P.db.get('SELECT status FROM signing_queue WHERE id = ?', [id])).status, 'cancelled');
  const log = await P.db.get("SELECT * FROM audit_log WHERE action = 'signing.cancel' ORDER BY id DESC LIMIT 1");
  assert.equal(log.object_id, 'LIC-2026-9001');

  assert.match((await lm.postFlash(`/signing/queue/${id}/cancel`, {}, '/signing')).flash, /Only a waiting item can be cancelled/);
  const signed = (await P.db.get("SELECT id FROM signing_queue WHERE licence_id = 'LIC-2026-9002'")).id;
  assert.match((await lm.postFlash(`/signing/queue/${signed}/cancel`, {}, '/signing')).flash, /Only a waiting item/);
  assert.equal((await P.db.get('SELECT status FROM signing_queue WHERE id = ?', [signed])).status, 'signed');
  assert.equal((await lm.post('/signing/queue/999999/cancel', {}, '/signing')).status, 404);
});

test('CSV of the queue and of the devices: for the licence manager, not for support', async () => {
  const q = await lm.go('/signing?format=csv');
  assert.equal(q.status, 200);
  assert.match(q.headers.get('content-type'), /text\/csv/);
  const csv = await q.text();
  assert.match(csv, /Queue id.*Licence.*SHA-256/);
  assert.match(csv, /LIC-2026-9002/);
  assert.match(csv, /a{64}/);
  assert.match(await (await lm.go('/signing?format=csv&status=signed')).text(), /LIC-2026-9002/);
  assert.doesNotMatch(await (await lm.go('/signing?format=csv&status=signed')).text(), /LIC-2026-9003/, 'the filter applies to the CSV');

  const r = await support.go('/signing?format=csv');
  assert.equal(r.status, 403);
  assert.match(await r.text(), /Exports need the finance or licence manager role/);

  const dev = keyPair();
  await lm.postFlash('/signing/devices', { name: 'Owner PC', public_key: dev.pub }, '/signing/devices');
  const d = await lm.go('/signing/devices?format=csv');
  assert.equal(d.status, 200);
  const dcsv = await d.text();
  assert.match(dcsv, /Name.*Fingerprint.*On/);
  assert.match(dcsv, new RegExp(`Owner PC.*${fingerprint(dev.pub)}.*yes`));
  assert.doesNotMatch(dcsv, /BEGIN|MCowBQYDK2Vw/, 'the public key itself is not exported');
  assert.equal((await support.go('/signing/devices?format=csv')).status, 403);
  assert.equal((await support.go('/signing/devices')).status, 200, 'support may look at the devices');
});

test('device sign-in: a bad request is refused before any lookup; at most 20 tries per device in 15 minutes', async () => {
  for (const body of [{}, { device: 'not-hex', challenge: 'c', signature: 's' }, { device: 'a'.repeat(16), challenge: 'c'.repeat(201), signature: 's' }, { device: 'a'.repeat(16), challenge: 'c', signature: 7 }]) {
    const r = await api(P.base, 'POST', '/api/signing/token', { body });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
  }
  const fp = 'b'.repeat(16);
  const codes = [];
  for (let i = 0; i < 21; i++) codes.push((await api(P.base, 'POST', '/api/signing/token', { body: { device: fp, challenge: 'x', signature: 'y' } })).status);
  assert.ok(codes.slice(0, 20).every((c) => c === 401), `the first 20 are answered: ${codes.join(',')}`);
  assert.equal(codes[20], 429, 'the 21st waits');
  assert.equal((await api(P.base, 'POST', '/api/signing/token', { body: { device: 'c'.repeat(16), challenge: 'x', signature: 'y' } })).status, 401, 'another device is not held up');
});

test('the tidy job removes challenges and tokens that ended more than a day ago, and keeps the rest', async () => {
  const dev = await P.db.insert('signing_devices', { name: 'Tidy PC', public_key: 'k', fingerprint: 'd'.repeat(16), active: 1, created_at: now() });
  const day = 86400000;
  await P.db.insert('signing_challenges', { device_id: dev, challenge_hash: '1'.repeat(64), expires_at: ago(2 * day), created_at: ago(2 * day) });
  await P.db.insert('signing_challenges', { device_id: dev, challenge_hash: '2'.repeat(64), expires_at: ago(day / 2), created_at: ago(day) });
  await P.db.insert('signing_tokens', { device_id: dev, token_hash: '3'.repeat(64), expires_at: ago(2 * day), created_at: ago(2 * day) });
  await P.db.insert('signing_tokens', { device_id: dev, token_hash: '4'.repeat(64), expires_at: now(new Date(Date.now() + 60000)), created_at: now() });
  const tidy = signingModule.jobs.find((j) => j.name === 'tidy');
  await tidy.run(P.S);
  const ch = (await P.db.all('SELECT challenge_hash FROM signing_challenges WHERE device_id = ?', [dev])).map((x) => x.challenge_hash[0]);
  const tk = (await P.db.all('SELECT token_hash FROM signing_tokens WHERE device_id = ?', [dev])).map((x) => x.token_hash[0]);
  assert.deepEqual(ch, ['2']);
  assert.deepEqual(tk, ['4']);
});
