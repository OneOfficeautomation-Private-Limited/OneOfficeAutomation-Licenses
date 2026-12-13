// creation: the licence wizard, step by step, for a customer contact, a partner and a licence manager; the draft is
// the person's own; the same checks as a request; "Create and approve"; the progress page through signing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, fakePartners, signFile } from './helpers.mjs';
import { iface } from '../src/lib/iface.mjs';
import { endAfter } from '../src/modules/creation/index.mjs';

let P; let partners; let lm; let cust; let partner;
before(async () => {
  partners = await fakePartners({ 'p@acme.test': { code: 'acme', name: 'Acme Automation' } });
  P = await startPortal({ partners });
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('c@globex.test', ['member']);
  await P.person('p@acme.test', ['member']);
  P.globex = await P.customer('Globex', { contacts: ['c@globex.test'] });
  P.initech = await P.customer('Initech', { partner: 'acme' });
  P.hooli = await P.customer('Hooli', { partner: 'zeta' });
  [lm, cust, partner] = await Promise.all(['lm@ooa.test', 'c@globex.test', 'p@acme.test'].map((e) => P.signIn(e)));
});
after(async () => { await P.close(); await partners.close(); });

/** Starts a wizard; returns the draft's base address (/create/<token>). */
async function start(j, fields = {}) {
  const r = await j.post('/create', fields, '/create');
  assert.equal(r.status, 303);
  return r.headers.get('location').replace(/\/[a-z]+$/, '');
}
const step = (j, base, key, fields) => j.postFlash(`${base}/${key}`, { go: 'next', ...fields }, `${base}/${key}`);

test('a customer contact walks through the six steps and sends the request', async () => {
  const intro = await cust.text('/create');
  assert.match(intro.body, /Six short steps/);
  const base = await start(cust);
  // one customer: chosen already, so the wizard opens at "What you need"
  assert.match((await cust.text(`${base}/need`)).body, /What do you need\?/);
  const early = await cust.go(`${base}/seats`);
  assert.equal(early.status, 303, 'a step not reached yet sends you back');
  assert.match(early.headers.get('location'), /\/need$/);
  let f = await step(cust, base, 'need', { type: 'new' });
  assert.match(f.location, /\/edition$/);
  const ed = await cust.text(`${base}/edition`);
  for (const e of ['Community', 'Standard', 'Enterprise']) assert.match(ed.body, new RegExp(e));
  assert.match(ed.body, /Single sign-on/);
  f = await step(cust, base, 'edition', { edition: 'Nonsense' });
  assert.equal(f.flash, 'Choose an edition.');
  await step(cust, base, 'edition', { edition: 'Standard' });
  f = await step(cust, base, 'seats', { seat_developer: '0' });
  assert.equal(f.flash, 'Give at least one seat.');
  f = await step(cust, base, 'seats', { seat_developer: '2', seat_unattended_runner: '1' });
  assert.match(f.location, /\/dates$/);
  f = await step(cust, base, 'dates', { starts: '2027-01-01', months: '0', expires: '', grace_days: '7' });
  assert.equal(f.flash, 'Choose how long, or give the end date.');
  f = await step(cust, base, 'dates', { starts: '2027-01-01', months: '12', grace_days: '99' });
  assert.match(f.flash, /Grace days are 0 to/);
  f = await step(cust, base, 'dates', { starts: '2027-01-01', months: '12', grace_days: '7' });
  assert.match(f.location, /\/review$/);
  const review = await cust.text(`${base}/review`);
  assert.match(review.body, /Globex/);
  assert.match(review.body, /2 developer, 1 unattended runner/);
  assert.match(review.body, /31 Dec 2027/);
  assert.match(review.body, /Send the request/);
  assert.doesNotMatch(review.body, /Create and approve/, 'a customer cannot approve');
  f = await step(cust, base, 'review', { go: 'send', notes: '', message: 'For the new plant.' });
  assert.match(f.location, /^\/create\/track\/REQ-\d{4}-\d{4}$/);
  assert.match(f.flash, /Request REQ-.* sent/);
  const q = await P.db.get('SELECT * FROM requests_requests WHERE customer_id = ?', [P.globex]);
  assert.equal(q.raised_as, 'customer');
  assert.equal(q.edition, 'Standard');
  assert.equal(String(q.expires).slice(0, 10), '2027-12-31');
  assert.equal(Number(q.grace_days), 7);
  assert.equal(JSON.parse(q.seats).developer, 2);
  assert.ok(await P.db.get('SELECT id FROM requests_comments WHERE request_id = ? AND body = ?', [q.id, 'For the new plant.']));
  assert.equal((await cust.text(`${base}/review`)).status, 404, 'the draft is gone once sent');
  const track = await cust.text(f.location);
  assert.match(track.body, /Waiting for approval/);
  assert.match(track.body, /creation\.js/);
});

test('every step explains itself and shows the whole journey, with where you are', async () => {
  const base = await start(cust);
  const need = await cust.text(`${base}/need`);
  assert.match(need.body, /About this step/);
  assert.match(need.body, /The whole journey/);
  assert.match(need.body, /You are on step 2 of 6/);
  assert.match(need.body, /<strong>Next:<\/strong> edition/);
  assert.match(need.body, /Manage &gt; Licenses/);
  assert.match(need.body, /You get an e-mail when it is approved/, 'worded for someone who waits for approval');
  const lmBase = await start(lm, { customer_id: String(P.globex) });
  assert.match((await lm.text(`${lmBase}/need`)).body, /You can approve it yourself/, 'worded for an approver');
  const q = await P.db.get("SELECT ref FROM requests_requests WHERE customer_id = ? ORDER BY id LIMIT 1", [P.globex]);
  const track = await cust.text(`/create/track/${q.ref}`);
  assert.match(track.body, /The whole journey/);
  assert.match(track.body, /<li class="now"><strong>Approval<\/strong> <span class="badge navy">You are here/);
});

test('Back keeps the answers and skips the checks; a draft is its owner\'s alone', async () => {
  const base = await start(cust);
  await step(cust, base, 'need', { type: 'new' });
  await step(cust, base, 'edition', { edition: 'Enterprise' });
  const f = await step(cust, base, 'seats', { go: 'back', seat_developer: '0' });
  assert.match(f.location, /\/edition$/);
  assert.equal(f.flash, '');
  assert.match((await cust.text(`${base}/edition`)).body, /value="Enterprise" checked/);
  assert.equal((await partner.text(`${base}/edition`)).status, 404);
  assert.equal((await lm.text(`${base}/edition`)).status, 404, 'not even staff open another person\'s draft');
  assert.match((await cust.text('/create')).body, /Not finished yet/);
});

test('a partner chooses among their own customers only', async () => {
  const base = await start(partner);
  const page = await partner.text(`${base}/customer`);
  assert.match(page.body, /Initech/);
  assert.doesNotMatch(page.body, /Hooli|Globex/);
  const f = await step(partner, base, 'customer', { customer_id: String(P.hooli) });
  assert.equal(f.flash, 'Choose the customer.');
});

test('a licence manager creates and approves; the page follows signing to the download', async () => {
  const base = await start(lm, { customer_id: String(P.initech) });
  await step(lm, base, 'need', { type: 'new' });
  await step(lm, base, 'edition', { edition: 'Enterprise' });
  await step(lm, base, 'seats', { seat_attended_runner: '3' });
  await step(lm, base, 'dates', { starts: '2027-02-01', months: '24', grace_days: '14' });
  assert.match((await lm.text(`${base}/review`)).body, /Create and approve/);
  const f = await step(lm, base, 'review', { go: 'approve', notes: 'Plant two' });
  assert.match(f.flash, /Approved as LIC-/);
  const q = await P.db.get('SELECT * FROM requests_requests WHERE customer_id = ?', [P.initech]);
  assert.equal(q.status, 'approved');
  assert.equal(String(q.expires).slice(0, 10), '2029-01-31');
  const track = await lm.text(`/create/track/${q.ref}`);
  assert.match(track.body, /Being signed/);
  assert.match(track.body, /ooa license sync/, 'staff with the signing view see what to run');
  assert.equal((await partner.text(`/create/track/${q.ref}`)).body.includes('ooa license sync'), false, 'a partner sees no commands');
  let s = await (await lm.go(`/create/track/${q.ref}/status`)).json();
  assert.equal(s.status, 'approved');
  // the signing PC signs it
  const item = await P.db.get('SELECT * FROM signing_queue WHERE request_id = ?', [q.id]);
  const out = await iface(P.S, 'signing').accept(item.id, signFile(JSON.parse(item.terms)), { source: 'bridge' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  s = await (await lm.go(`/create/track/${q.ref}/status`)).json();
  assert.equal(s.status, 'signed');
  const done = await partner.text(`/create/track/${q.ref}`);
  assert.match(done.body, /Ready to download/);
  assert.match(done.body, new RegExp(`/delivery/${q.licence_id}`));
  assert.doesNotMatch(done.body, /creation\.js/, 'nothing to wait for any more');
});

test('renewing a licence fills in its terms and starts the day after it ends', async () => {
  const { terms } = await P.licence(P.globex, { id: 'LIC-2026-0900', customer: 'Globex GmbH', edition: 'Enterprise', issued: '2026-01-01', expires: '2026-12-31', seats: { developer: 4 } });
  assert.equal(terms.id, 'LIC-2026-0900');
  const page = await cust.text('/licences/LIC-2026-0900');
  assert.match(page.body, /Renew or change/);
  const base = await start(cust, { customer_id: String(P.globex), type: 'renewal', licence_ref: 'LIC-2026-0900' });
  const need = await cust.text(`${base}/need`);
  assert.match(need.body, /value="renewal" checked/);
  assert.match(need.body, /value="LIC-2026-0900" checked/);
  await step(cust, base, 'need', { type: 'renewal', licence_ref: 'LIC-2026-0900' });
  assert.match((await cust.text(`${base}/edition`)).body, /value="Enterprise" checked/);
  assert.match((await cust.text(`${base}/seats`)).body, /name="seat_developer" id="seat_developer" value="4"/);
  assert.match((await cust.text(`${base}/dates`)).body, /value="2027-01-01"/);
  const f = await step(cust, base, 'need', { type: 'more_seats', licence_ref: '' });
  assert.equal(f.flash, 'Choose the licence it changes.');
});

test('a type that needs two approvers offers no "Create and approve"', async () => {
  await P.S.settings.set('requests.two_person_types', 'trial_extension');
  const base = await start(lm, { customer_id: String(P.hooli) });
  await step(lm, base, 'need', { type: 'trial_extension' });
  await step(lm, base, 'edition', { edition: 'Community' });
  await step(lm, base, 'seats', { seat_developer: '1' });
  await step(lm, base, 'dates', { starts: '2027-01-01', months: '1', grace_days: '0' });
  const review = await lm.text(`${base}/review`);
  assert.doesNotMatch(review.body, /Create and approve/);
  assert.match(review.body, /Send the request/);
  await P.S.settings.set('requests.two_person_types', '');
});

test('the length presets end the day before the same date', () => {
  assert.equal(endAfter('2027-01-01', 12), '2027-12-31');
  assert.equal(endAfter('2027-06-01', 1), '2027-06-30');
  assert.equal(endAfter('2027-03-15', 3), '2027-06-14');
});
