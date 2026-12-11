// requests: raised by customers, partners (for their own customers only) and staff; two-person approval per type;
// decline with a reason; team-only comments; states.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, fakePartners } from './helpers.mjs';

let P; let partners; let lm1; let lm2; let cust; let partner; let other;
const terms = (o = {}) => ({ type: 'new', edition: 'Standard', starts: '2027-01-01', expires: '2027-12-31', grace_days: '7', seat_developer: '2', seat_citizen_developer: '0', seat_attended_runner: '0', seat_unattended_runner: '1', seat_nonproduction_runner: '0', install_id: '', notes: '', licence_ref: '', ...o });
before(async () => {
  partners = await fakePartners({ 'p@acme.test': { code: 'acme', name: 'Acme Automation' }, 'q@zeta.test': { code: 'zeta', name: 'Zeta' } });
  P = await startPortal({ partners });
  await P.person('lm1@ooa.test', ['licence_manager'], 'staff');
  await P.person('lm2@ooa.test', ['licence_manager'], 'staff');
  await P.person('c@globex.test', ['member']);
  await P.person('p@acme.test', ['member']);
  await P.person('q@zeta.test', ['member']);
  P.globex = await P.customer('Globex', { contacts: ['c@globex.test'] });
  P.initech = await P.customer('Initech', { partner: 'acme' });
  P.hooli = await P.customer('Hooli', { partner: 'zeta' });
  [lm1, lm2, cust, partner, other] = await Promise.all(['lm1@ooa.test', 'lm2@ooa.test', 'c@globex.test', 'p@acme.test', 'q@zeta.test'].map((e) => P.signIn(e)));
});
after(async () => { await P.close(); await partners.close(); });

test('a partner asks on behalf of their own customer, never for another partner\'s', async () => {
  const page = await partner.text('/requests/new');
  assert.match(page.body, /Initech/);
  assert.doesNotMatch(page.body, /Hooli|Globex/);
  let f = await partner.postFlash('/requests', { customer_id: String(P.hooli), ...terms() }, '/requests/new');
  assert.equal(f.flash, 'Choose one of your customers.');
  f = await partner.postFlash('/requests', { customer_id: String(P.initech), ...terms() }, '/requests/new');
  assert.match(f.flash, /sent/);
  const q = await P.db.get('SELECT * FROM requests_requests WHERE customer_id = ?', [P.initech]);
  assert.equal(q.raised_as, 'partner');
  assert.equal(q.partner_code, 'acme');
  assert.equal((await other.text(`/requests/${q.ref}`)).status, 404, 'another partner does not see it');
  assert.equal((await cust.text(`/requests/${q.ref}`)).status, 404, 'another customer does not see it');
  assert.doesNotMatch((await other.text('/requests')).body, new RegExp(q.ref));
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'request.new' AND to_addr = 'lm1@ooa.test'"), 'licence managers are told');
});

test('two-person approval for a type: the same person cannot approve twice', async () => {
  await P.S.settings.set('requests.two_person_types', 'new, renewal');
  const q = await P.db.get('SELECT * FROM requests_requests WHERE customer_id = ?', [P.initech]);
  let f = await lm1.postFlash(`/requests/${q.ref}/approve`);
  assert.match(f.flash, /First approval recorded/);
  f = await lm1.postFlash(`/requests/${q.ref}/approve`);
  assert.match(f.flash, /You approved it already/);
  assert.equal((await P.db.get('SELECT status FROM requests_requests WHERE id = ?', [q.id])).status, 'requested');
  f = await lm2.postFlash(`/requests/${q.ref}/approve`);
  assert.match(f.flash, /Approved as LIC-/);
  const after1 = await P.db.get('SELECT * FROM requests_requests WHERE id = ?', [q.id]);
  assert.equal(after1.status, 'approved');
  assert.equal(after1.approved_by, 'lm1@ooa.test, lm2@ooa.test');
  const item = await P.db.get('SELECT * FROM signing_queue WHERE request_id = ?', [q.id]);
  const t = JSON.parse(item.terms);
  assert.equal(t.customer, 'Initech GmbH');
  assert.equal(t.edition, 'Standard');
  assert.equal(t.issued, '2027-01-01');
  assert.equal(t.grace_days, 7);
  assert.deepEqual(t.seats, { developer: 2, citizen_developer: 0, attended_runner: 0, unattended_runner: 1, nonproduction_runner: 0 });
  assert.match(t.id, /^LIC-\d{4}-\d{4}$/);
  assert.equal((await lm1.postFlash(`/requests/${q.ref}/approve`)).flash, 'This request is decided already.');
  await P.S.settings.set('requests.two_person_types', '');
});

test('decline needs a reason; the customer sees it; team-only comments stay with the team', async () => {
  const f = await cust.postFlash('/requests', { customer_id: String(P.globex), ...terms({ type: 'trial_extension' }), message: 'Thanks' }, '/requests/new');
  const ref = f.location.split('/').pop();
  assert.equal((await cust.post(`/requests/${ref}/decline`, { reason: 'x' })).status, 403);
  assert.equal((await lm1.postFlash(`/requests/${ref}/decline`, { reason: '' })).flash, 'Give a reason: the person who asked sees it.');
  await lm1.post(`/requests/${ref}/comments`, { body: 'Internal note XYZ', internal: 'on' });
  await lm1.post(`/requests/${ref}/comments`, { body: 'Public note ABC' });
  assert.equal((await lm1.postFlash(`/requests/${ref}/decline`, { reason: 'No trial left' })).flash, 'Declined.');
  const page = (await cust.text(`/requests/${ref}`)).body;
  assert.match(page, /No trial left/);
  assert.match(page, /Public note ABC/);
  assert.doesNotMatch(page, /Internal note XYZ/);
  assert.match((await lm1.text(`/requests/${ref}`)).body, /Internal note XYZ/);
  assert.ok(await P.db.get("SELECT id FROM mail_outbox WHERE template = 'request.declined' AND to_addr = 'c@globex.test'"));
  const a = await P.db.get("SELECT detail FROM audit_log WHERE action = 'request.decline'");
  assert.deepEqual(JSON.parse(a.detail).changes.status, { before: 'requested', after: 'declined' });
});

test('a renewal takes the seats and start from the licence it renews; terms are checked', async () => {
  await P.licence(P.globex, { id: 'LIC-OLD-1', customer: 'Globex GmbH', expires: '2027-03-31', seats: { developer: 4, attended_runner: 1 } });
  let f = await cust.postFlash('/requests', { customer_id: String(P.globex), ...terms({ type: 'renewal', starts: '', expires: '2028-03-31', seat_developer: '0', seat_unattended_runner: '0', licence_ref: 'LIC-OLD-1' }) }, '/requests/new');
  assert.match(f.flash, /sent/);
  const q = await P.db.get("SELECT * FROM requests_requests WHERE licence_ref = 'LIC-OLD-1'");
  assert.equal(q.starts, '2027-04-01');
  assert.equal(JSON.parse(q.seats).developer, 4);
  f = await cust.postFlash('/requests', { customer_id: String(P.globex), ...terms({ starts: '2027-05-01', expires: '2027-04-01' }) }, '/requests/new');
  assert.equal(f.flash, 'The licence must end after it starts.');
  f = await partner.postFlash('/requests', { customer_id: String(P.initech), ...terms({ licence_ref: 'LIC-OLD-1' }) }, '/requests/new');
  assert.match(f.flash, /not one of this customer(&#39;|')s licences/);
  // when the licence is signed it is replaced in the register
  await lm1.post(`/requests/${q.ref}/approve`);
  const item = await P.db.get('SELECT * FROM signing_queue WHERE request_id = ?', [q.id]);
  assert.equal(item.replaces, 'LIC-OLD-1');
  const csv = await (await lm1.go('/requests?format=csv')).text();
  assert.match(csv, new RegExp(q.ref));
});
