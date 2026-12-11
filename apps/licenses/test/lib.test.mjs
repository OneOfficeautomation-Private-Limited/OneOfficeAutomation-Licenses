// The shared licence library (lib/licence.mjs): the product's file format, its term order and the checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyPair, vendor } from './helpers.mjs';
import {
  payloadTerms, queueTerms, signTerms, verifyFile, compareTerms, readTerms, fingerprint, summaryOf, stateOf, seatTotal, validDay, publicKeyOf,
} from '../src/lib/licence.mjs';
import { dueKind } from '../src/modules/reminders/index.mjs';
import { readUsage } from '../src/modules/usage/index.mjs';
import { buildReports } from '../src/modules/reports/index.mjs';
import { signBody } from '../src/modules/integrations/index.mjs';
import { createHash, createHmac } from 'node:crypto';

const T = { id: 'LIC-2026-0107', customer: 'Globex GmbH', edition: 'Enterprise', issued: '2026-12-11', expires: '2027-12-10', grace_days: 14, seats: { developer: 5, attended_runner: 2, unattended_runner: 3, nonproduction_runner: 1 } };

test('payload terms follow License.terms(): order, all five seats, optional fields only when set', () => {
  assert.equal(JSON.stringify(payloadTerms(T)), '{"id":"LIC-2026-0107","customer":"Globex GmbH","edition":"Enterprise","issued":"2026-12-11","expires":"2027-12-10","grace_days":14,"seats":{"developer":5,"citizen_developer":0,"attended_runner":2,"unattended_runner":3,"nonproduction_runner":1}}');
  const full = payloadTerms({ ...T, notes: 'n', install_id: 'i', features: ['sso', 'bogus'] });
  assert.deepEqual(Object.keys(full), ['id', 'customer', 'edition', 'issued', 'expires', 'grace_days', 'seats', 'notes', 'install_id', 'features']);
  assert.deepEqual(full.features, ['sso']);
  assert.deepEqual(Object.keys(queueTerms(T)), ['id', 'customer', 'edition', 'issued', 'expires', 'grace_days', 'seats', 'install_id', 'notes', 'features']);
  assert.equal(queueTerms({ ...T, grace_days: 200 }).grace_days, 90);
  assert.equal(seatTotal(T.seats), 11);
  assert.equal(summaryOf(queueTerms(T)), 'Globex GmbH, Enterprise, 11 Dec 2026 to 10 Dec 2027, 11 seats');
});

test('verify: good file, tampered payload, other key, not a licence', () => {
  const f = signTerms(T, vendor.privateKey);
  const ok = verifyFile(f, vendor.pub);
  assert.equal(ok.ok, true);
  assert.equal(ok.terms.seats.citizen_developer, 0);
  const j = JSON.parse(f);
  j.payload = Buffer.from(Buffer.from(j.payload, 'base64').toString().replace('"developer":5', '"developer":6')).toString('base64');
  assert.equal(verifyFile(JSON.stringify(j), vendor.pub).error, 'signature');
  assert.equal(verifyFile(signTerms(T, keyPair().privateKey), vendor.pub).error, 'signature');
  assert.equal(verifyFile('hello', vendor.pub).error, 'format');
  assert.equal(verifyFile('{"format":"ooa-license-1","payload":1}', vendor.pub).error, 'format');
  assert.equal(verifyFile(f, 'not a key').error, 'signature');
});

test('compare: absent notes, install_id and features equal empty ones; every other difference counts', () => {
  const q = queueTerms(T); // install_id '', notes '', features []
  const raw = JSON.parse(JSON.stringify(payloadTerms(T))); // no install_id, notes, features keys
  assert.deepEqual(compareTerms(raw, q), []);
  assert.deepEqual(compareTerms({ ...raw, install_id: '', notes: '', features: [] }, q), []);
  assert.deepEqual(compareTerms({ ...raw, install_id: 'x' }, q), ['install_id']);
  assert.deepEqual(compareTerms({ ...raw, seats: { ...raw.seats, developer: 4 } }, q), ['seats.developer']);
  assert.deepEqual(compareTerms({ ...raw, seats: { developer: 5, attended_runner: 2, unattended_runner: 3, nonproduction_runner: 1 } }, q), [], 'a seat type left out counts as 0');
  assert.deepEqual(compareTerms({ ...raw, grace_days: '14' }, q), ['grace_days']);
  assert.deepEqual(compareTerms({ ...raw, extra: 1 }, q), ['extra']);
  assert.deepEqual(compareTerms({ ...raw, features: ['sso'] }, q), ['features']);
});

test('read terms like License.fromTerms(): old testing_runner seats count as non-production', () => {
  const t = readTerms({ id: 'a', customer: 'b', issued: '2026-01-01', expires: '2027-01-01', seats: { testing_runner: 2, nonproduction_runner: 1 } });
  assert.equal(t.seats.nonproduction_runner, 3);
  assert.equal(t.grace_days, 14);
  assert.equal(t.edition, 'Enterprise');
});

test('keys, dates, states', () => {
  const k = keyPair();
  assert.match(fingerprint(k.pub), /^[0-9a-f]{16}$/);
  assert.equal(fingerprint(k.pub), createHash('sha256').update(Buffer.from(k.pub, 'base64')).digest('hex').slice(0, 16));
  assert.ok(publicKeyOf(k.pub));
  assert.equal(publicKeyOf('AAAA'), null);
  assert.equal(validDay('2026-02-30'), false);
  assert.equal(validDay('2026-02-28'), true);
  const l = { status: 'active', expires: '2026-12-31', grace_days: 10 };
  assert.equal(stateOf(l, '2026-11-01'), 'active');
  assert.equal(stateOf(l, '2026-12-15'), 'expiring');
  assert.equal(stateOf(l, '2027-01-05'), 'grace');
  assert.equal(stateOf(l, '2027-02-01'), 'expired');
  assert.equal(stateOf({ ...l, status: 'withdrawn' }, '2026-11-01'), 'withdrawn');
  assert.equal(dueKind(l, '2026-11-01'), null);
  assert.equal(dueKind(l, '2026-12-01'), 'd30');
  assert.equal(dueKind(l, '2026-12-26'), 'd7');
  assert.equal(dueKind(l, '2027-01-02'), 'grace');
  assert.equal(dueKind(l, '2027-02-01'), null);
});

test('usage exports, reports and webhook signatures', () => {
  assert.deepEqual(readUsage('{"licence":"LIC-1","in_use":{"developer":3}}').inUse, { developer: 3, citizen_developer: 0, attended_runner: 0, unattended_runner: 0, nonproduction_runner: 0 });
  assert.equal(readUsage('{"developer":1}').inUse.developer, 1);
  assert.ok(readUsage('[]').problem);
  assert.ok(readUsage('{"x":1}').problem);
  const reps = buildReports({
    licences: [{ licence_id: 'A', status: 'active', edition: 'Enterprise', expires: '2027-01-10', grace_days: 14, customer_id: 1, seats: { developer: 2 } },
      { licence_id: 'B', status: 'active', edition: 'Standard', expires: '2026-01-01', grace_days: 0, customer_id: 2, seats: { developer: 9 } }],
    customers: [{ id: 1, partner_code: 'acme', country: 'DE' }, { id: 2, partner_code: null, country: 'IN' }],
    requests: [{ ref: 'R', type: 'renewal', status: 'requested', created_at: '2026-12-01' }],
  }, '2026-12-20');
  assert.deepEqual(reps.editions.rows.map((g) => [g.key, g.seats]), [['Enterprise', 2]]);
  assert.deepEqual(reps.partners.rows.map((g) => g.key), ['acme']);
  assert.deepEqual(reps.expiring.rows.map((l) => l.licence_id), ['A']);
  assert.equal(reps.renewals.rows.length, 1);
  assert.equal(signBody('s', '{}'), `sha256=${createHmac('sha256', 's').update('{}').digest('hex')}`);
});
