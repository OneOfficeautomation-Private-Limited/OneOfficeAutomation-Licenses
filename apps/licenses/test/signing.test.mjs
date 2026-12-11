// The signing bridge end to end with a TEST key pair (plan 11): a customer asks, a licence manager approves, the PC's
// device signs in (challenge, token), reads the queue, signs the terms as License.java does, uploads; the customer
// downloads. A tampered file, a file with other terms and a file that is no licence are refused with 422.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { startPortal, keyPair, signFile, signChallenge, fingerprint, sha256hex, api, vendor } from './helpers.mjs';

let P; let staff; let cust; let device; let fp;
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('c@globex.test', ['member']);
  P.globex = await P.customer('Globex', { contacts: ['c@globex.test'] });
  staff = await P.signIn('lm@ooa.test');
  cust = await P.signIn('c@globex.test');
  device = keyPair();
  fp = fingerprint(device.pub);
});
after(() => P.close());

/** What `ooa license sync` does: challenge, signed challenge, token. */
async function signInDevice(key = device.privateKey, f = fp) {
  const c = await api(P.base, 'POST', '/api/signing/challenge', { body: { device: f } });
  if (c.status !== 200) return { status: c.status, json: c.json };
  assert.equal(c.json.expires_in, 300);
  assert.equal(Buffer.from(c.json.challenge, 'base64').length, 32);
  const t = await api(P.base, 'POST', '/api/signing/token', { body: { device: f, challenge: c.json.challenge, signature: signChallenge(c.json.challenge, key) } });
  return { status: t.status, json: t.json, challenge: c.json.challenge };
}

/** Exactly what License.terms() and sign() write: notes, install_id, features only when not empty. */
function signLikeJava(t, key = vendor.privateKey) {
  const ordered = { id: t.id, customer: t.customer, edition: t.edition, issued: t.issued, expires: t.expires, grace_days: t.grace_days, seats: { ...t.seats } };
  if (t.notes) ordered.notes = t.notes;
  if (t.install_id) ordered.install_id = t.install_id;
  if (t.features?.length) ordered.features = [...t.features];
  const payload = Buffer.from(JSON.stringify(ordered), 'utf8');
  return JSON.stringify({ format: 'ooa-license-1', payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') });
}

test('device: added by the owner, unknown and off devices are refused', async () => {
  let r = await signInDevice();
  assert.equal(r.status, 401, 'an unknown device gets 401');
  const f = await staff.postFlash('/signing/devices', { name: 'Owner PC', public_key: device.pub }, '/signing/devices');
  assert.match(f.flash, new RegExp(`fingerprint is ${fp}`));
  assert.equal((await P.db.get('SELECT fingerprint FROM signing_devices')).fingerprint, fp);
  r = await signInDevice();
  assert.equal(r.status, 200);
  assert.ok(r.json.token.length >= 32);
  assert.equal(r.json.expires_in, 1800);
  // a challenge works once
  const again = await api(P.base, 'POST', '/api/signing/token', { body: { device: fp, challenge: r.challenge, signature: signChallenge(r.challenge, device.privateKey) } });
  assert.equal(again.status, 401);
  // a signature by another key
  const other = keyPair();
  assert.equal((await signInDevice(other.privateKey)).status, 401);
  // stored hashed only
  const ch = await P.db.all('SELECT challenge_hash FROM signing_challenges');
  assert.ok(ch.every((x) => /^[0-9a-f]{64}$/.test(x.challenge_hash)));
  assert.ok(!(await P.db.get('SELECT token_hash FROM signing_tokens WHERE token_hash = ?', [r.json.token])));
  // bad input
  assert.equal((await api(P.base, 'POST', '/api/signing/challenge', { body: { device: 'nothex' } })).status, 400);
  const raw = await fetch(`${P.base}/api/signing/challenge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
  assert.equal(raw.status, 400);
  assert.equal((await api(P.base, 'GET', '/api/signing/queue')).status, 401);
  assert.equal((await api(P.base, 'GET', '/api/signing/queue', { token: 'x'.repeat(43) })).status, 401);
});

let ref; let item; let token;
test('request, approval and the queue as API 3.2 says', async () => {
  const f = await cust.postFlash('/requests', {
    customer_id: String(P.globex), type: 'new', edition: 'Enterprise', starts: '2026-12-11', expires: '2027-12-10', grace_days: '14',
    seat_developer: '5', seat_citizen_developer: '0', seat_attended_runner: '2', seat_unattended_runner: '3', seat_nonproduction_runner: '1', install_id: '', notes: '', licence_ref: '', message: 'Please',
  }, '/requests/new');
  assert.match(f.flash, /Request REQ-\d{4}-\d{4} sent/);
  ref = f.location.split('/').pop();
  assert.equal((await P.db.get('SELECT raised_as FROM requests_requests WHERE ref = ?', [ref])).raised_as, 'customer');
  // a customer cannot approve
  assert.equal((await cust.post(`/requests/${ref}/approve`)).status, 403);
  const a = await staff.postFlash(`/requests/${ref}/approve`);
  assert.match(a.flash, /Approved as LIC-\d{4}-\d{4}/);
  const lic = a.flash.match(/LIC-\d{4}-\d{4}/)[0];
  token = (await signInDevice()).json.token;
  const q = await api(P.base, 'GET', '/api/signing/queue', { token });
  assert.equal(q.status, 200);
  assert.equal(q.json.items.length, 1);
  item = q.json.items[0];
  assert.deepEqual(Object.keys(item), ['queue_id', 'request', 'terms', 'summary']);
  assert.equal(item.request, ref);
  assert.deepEqual(item.terms, {
    id: lic, customer: 'Globex GmbH', edition: 'Enterprise', issued: '2026-12-11', expires: '2027-12-10', grace_days: 14,
    seats: { developer: 5, citizen_developer: 0, attended_runner: 2, unattended_runner: 3, nonproduction_runner: 1 }, install_id: '', notes: '', features: [],
  });
  assert.equal(item.summary, 'Globex GmbH, Enterprise, 11 Dec 2026 to 10 Dec 2027, 11 seats');
});

test('refused uploads: tampered, other terms, other key, not a licence (422, logged)', async () => {
  const good = JSON.parse(signLikeJava(item.terms));
  const payload = JSON.parse(Buffer.from(good.payload, 'base64').toString());
  payload.seats.developer = 50;
  const tampered = JSON.stringify({ ...good, payload: Buffer.from(JSON.stringify(payload)).toString('base64') });
  let r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file: tampered } });
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'signature');
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file: signLikeJava({ ...item.terms, expires: '2028-12-10' }) } });
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'terms_differ');
  assert.match(r.json.detail, /expires/);
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file: signLikeJava({ ...item.terms, seats: { ...item.terms.seats, nonproduction_runner: 2 } }) } });
  assert.equal(r.json.error, 'terms_differ');
  assert.match(r.json.detail, /seats\.nonproduction_runner/);
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file: signLikeJava(item.terms, keyPair().privateKey) } });
  assert.equal(r.json.error, 'signature', 'signed with a key that is not the product key');
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file: '{"format":"something-else"}' } });
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'format');
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: '31', file: 'x' } });
  assert.equal(r.status, 400);
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: 99999, file: 'x' } });
  assert.equal(r.status, 404);
  const logged = await P.db.all("SELECT * FROM audit_log WHERE action = 'signing.refused'");
  assert.equal(logged.length, 5);
  assert.equal(Number((await P.db.get('SELECT refusals FROM signing_queue WHERE id = ?', [item.queue_id])).refusals), 5);
  assert.equal((await P.db.get('SELECT status FROM signing_queue WHERE id = ?', [item.queue_id])).status, 'waiting');
});

let file;
test('the good upload: 200, register, then 409; the customer downloads', async () => {
  file = signLikeJava(item.terms);
  assert.ok(!Buffer.from(JSON.parse(file).payload, 'base64').toString().includes('install_id'), 'empty install_id is left out of the payload, as the product does');
  let r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { licence: item.terms.id, sha256: sha256hex(file) });
  r = await api(P.base, 'POST', '/api/signing/upload', { token, body: { queue_id: item.queue_id, file } });
  assert.equal(r.status, 409);
  assert.equal((await api(P.base, 'GET', '/api/signing/queue', { token })).json.items.length, 0);
  const l = await P.db.get('SELECT * FROM register_licences WHERE licence_id = ?', [item.terms.id]);
  assert.equal(l.sha256, sha256hex(file));
  assert.equal(l.request_ref, ref);
  assert.equal(l.requested_by, 'c@globex.test');
  assert.equal(l.approved_by, 'lm@ooa.test');
  assert.equal(Number(l.customer_id), P.globex);
  assert.equal((await P.db.get('SELECT status FROM requests_requests WHERE ref = ?', [ref])).status, 'signed');
  // the "ready" e-mail went to the customer's contact
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE to_addr = 'c@globex.test' AND template = 'licence.ready'"));
  const page = await cust.text(`/delivery/${item.terms.id}`);
  assert.equal(page.status, 200);
  assert.match(page.body, new RegExp(sha256hex(file)));
  assert.match(page.body, /Manage &gt; Licenses/);
  const d = await cust.post(`/delivery/${item.terms.id}/download`, {}, `/delivery/${item.terms.id}`);
  assert.equal(d.status, 200);
  assert.match(d.headers.get('content-disposition'), new RegExp(`${item.terms.id}\\.lic`));
  assert.equal(await d.text(), file);
  const log = await P.db.get('SELECT * FROM delivery_downloads WHERE licence_id = ?', [item.terms.id]);
  assert.equal(log.email, 'c@globex.test');
  assert.ok(log.ip);
  assert.equal((await P.db.get('SELECT status FROM requests_requests WHERE ref = ?', [ref])).status, 'delivered');
});

test('a device switched off: 401 for its token and for new sign-ins', async () => {
  const d = await P.db.get('SELECT id FROM signing_devices WHERE fingerprint = ?', [fp]);
  await staff.post(`/signing/devices/${d.id}/off`, {}, '/signing/devices');
  assert.equal((await api(P.base, 'GET', '/api/signing/queue', { token })).status, 401);
  assert.equal((await signInDevice()).status, 401);
  assert.equal((await cust.go('/signing')).status, 403, 'customers do not see the signing pages');
});

test('manual upload in register runs the same checks', async () => {
  const lic = { id: 'LIC-2026-9001', customer: 'Globex GmbH', edition: 'Standard', issued: '2026-01-01', expires: '2026-12-31', grace_days: 7, seats: { developer: 1 }, install_id: 'inst-1', notes: 'by hand', features: [] };
  let r = await staff.upload('/licences/upload', '/licences/upload', { customer_id: String(P.globex) }, signFile(lic, keyPair().privateKey), 'x.lic');
  assert.equal(r.status, 303);
  assert.ok(!(await P.db.get('SELECT id FROM register_licences WHERE licence_id = ?', [lic.id])), 'a file signed with another key is refused');
  r = await staff.upload('/licences/upload', '/licences/upload', { customer_id: String(P.globex) }, signFile(lic), 'x.lic');
  assert.equal(r.headers.get('location'), `/licences/${lic.id}`);
  const row = await P.db.get('SELECT * FROM register_licences WHERE licence_id = ?', [lic.id]);
  assert.equal(row.source, 'manual');
  assert.equal(row.install_id, 'inst-1');
  assert.equal((await cust.text(`/licences/${lic.id}`)).status, 200);
});
