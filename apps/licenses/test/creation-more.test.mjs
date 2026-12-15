// creation, the parts the walk-through tests leave out: changing the customer clears what depended on it, another
// customer's licence is refused, an end date before the start, discarding a draft, approving later on the progress
// page, a request the requests module refuses at the last step, and the tidy job for old drafts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';
import { creationModule } from '../src/modules/creation/index.mjs';

let P; let lm; let sup;
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('ls@ooa.test', ['licence_support'], 'staff');
  P.globex = await P.customer('Globex');
  P.initech = await P.customer('Initech');
  lm = await P.signIn('lm@ooa.test');
  sup = await P.signIn('ls@ooa.test');
});
after(() => P.close());

async function start(j, fields = {}) {
  const r = await j.post('/create', fields, '/create');
  assert.equal(r.status, 303);
  return r.headers.get('location').replace(/\/[a-z]+$/, '');
}
const step = (j, base, key, fields) => j.postFlash(`${base}/${key}`, { go: 'next', ...fields }, `${base}/${key}`);
const draft = async (base) => JSON.parse((await P.db.get('SELECT * FROM creation_drafts WHERE token = ?', [base.split('/').pop()])).draft_values ?? 'null');

test('choosing another customer clears the answers that belonged to the first one', async () => {
  const base = await start(lm);
  await step(lm, base, 'customer', { customer_id: String(P.globex) });
  await step(lm, base, 'need', { type: 'new' });
  await step(lm, base, 'edition', { edition: 'Enterprise' });
  await step(lm, base, 'seats', { seat_developer: '3' });
  assert.match((await lm.text(`${base}/edition`)).body, /value="Enterprise" checked/);
  await step(lm, base, 'customer', { customer_id: String(P.globex) });
  assert.match((await lm.text(`${base}/edition`)).body, /value="Enterprise" checked/, 'the same customer keeps the answers');
  await step(lm, base, 'customer', { customer_id: String(P.initech) });
  assert.doesNotMatch((await lm.text(`${base}/edition`)).body, /value="Enterprise" checked/, 'another customer: edition chosen again');
  assert.doesNotMatch((await lm.text(`${base}/seats`)).body, /id="seat_developer" value="3"/);
});

test('a licence of another customer cannot be renewed through this one', async () => {
  await P.licence(P.globex, { id: 'LIC-2026-0700', customer: 'Globex GmbH' });
  const base = await start(lm, { customer_id: String(P.initech) });
  const f = await step(lm, base, 'need', { type: 'renewal', licence_ref: 'LIC-2026-0700' });
  assert.match(f.flash, /Choose one of this customer(&#39;|')s licences\./);
});

test('dates: an end date given by hand must be a day after the start', async () => {
  const base = await start(lm, { customer_id: String(P.globex) });
  await step(lm, base, 'need', { type: 'new' });
  await step(lm, base, 'edition', { edition: 'Standard' });
  await step(lm, base, 'seats', { seat_developer: '1' });
  assert.equal((await step(lm, base, 'dates', { starts: '2027-03-01', months: '0', expires: '2027-02-01', grace_days: '7' })).flash, 'The licence must end after it starts.');
  assert.equal((await step(lm, base, 'dates', { starts: '2027-03-01', months: '0', expires: '2027-03-01', grace_days: '7' })).flash, 'The licence must end after it starts.');
  assert.equal((await step(lm, base, 'dates', { starts: '2027-03-01', months: '0', expires: 'soon', grace_days: '7' })).flash, 'Choose how long, or give the end date.');
  const ok = await step(lm, base, 'dates', { starts: '2027-03-01', months: '0', expires: '2027-09-30', grace_days: '7' });
  assert.match(ok.location, /\/review$/);
  assert.match((await lm.text(`${base}/review`)).body, /30 Sept? 2027/);
});

test('discarding a draft removes it; only the owner can', async () => {
  const base = await start(lm, { customer_id: String(P.globex) });
  const token = base.split('/').pop();
  await sup.postFlash(`${base}/discard`, {}, '/create');
  assert.ok(await P.db.get('SELECT id FROM creation_drafts WHERE token = ?', [token]), 'someone else cannot discard it');
  const f = await lm.postFlash(`${base}/discard`, {}, `${base}/need`);
  assert.equal(f.flash, 'The draft is gone.');
  assert.equal(await P.db.get('SELECT id FROM creation_drafts WHERE token = ?', [token]), undefined);
  assert.equal((await lm.text(`${base}/need`)).status, 404);
});

test('sent without approval, approved later on the progress page; approving twice is a warning', async () => {
  const base = await start(lm, { customer_id: String(P.initech) });
  await step(lm, base, 'need', { type: 'new' });
  await step(lm, base, 'edition', { edition: 'Community' });
  await step(lm, base, 'seats', { seat_developer: '1' });
  await step(lm, base, 'dates', { starts: '2027-04-01', months: '12', grace_days: '0' });
  const sent = await step(lm, base, 'review', { go: 'send', notes: '', message: '' });
  const ref = sent.location.split('/').pop();
  assert.match(sent.flash, new RegExp(`Request ${ref} sent`));
  assert.equal((await sup.post(`/create/track/${ref}/approve`, {}, `/create/track/${ref}`)).status, 403, 'support cannot approve');
  const a = await lm.postFlash(`/create/track/${ref}/approve`, {}, `/create/track/${ref}`);
  assert.match(a.flash, /Approved as LIC-/);
  assert.equal((await P.db.get('SELECT status FROM requests_requests WHERE ref = ?', [ref])).status, 'approved');
  const again = await lm.postFlash(`/create/track/${ref}/approve`, {}, `/create/track/${ref}`);
  assert.notEqual(again.flash, '', 'a second approval is answered');
  assert.doesNotMatch(again.flash, /Approved as LIC-/);
  assert.equal((await lm.post('/create/track/REQ-0000-0000/approve', {}, `/create/track/${ref}`)).status, 404);
});

test('when the request is refused at the last step, the draft stays and you are sent to the step to fix', async () => {
  const base = await start(lm, { customer_id: String(P.globex) });
  await step(lm, base, 'need', { type: 'new' });
  await step(lm, base, 'edition', { edition: 'Standard' });
  await step(lm, base, 'seats', { seat_developer: '1' });
  await step(lm, base, 'dates', { starts: '2027-05-01', months: '12', grace_days: '7' });
  // the customer is closed between the steps and the send
  await P.db.run("UPDATE customers_accounts SET status = 'closed' WHERE id = ?", [P.globex]);
  try {
    const f = await step(lm, base, 'review', { go: 'send', notes: '', message: '' });
    assert.notEqual(f.flash, '');
    assert.match(f.location, new RegExp(`^${base}/(customer|need|review)$`), `sent back to a step: ${f.location}`);
    assert.ok(await P.db.get('SELECT id FROM creation_drafts WHERE token = ?', [base.split('/').pop()]), 'the draft is kept');
  } finally { await P.db.run("UPDATE customers_accounts SET status = 'active' WHERE id = ?", [P.globex]); }
});

test('the tidy job removes drafts untouched for 30 days', async () => {
  const fresh = (await start(lm, { customer_id: String(P.globex) })).split('/').pop();
  const old = (await start(lm, { customer_id: String(P.initech) })).split('/').pop();
  await P.db.run("UPDATE creation_drafts SET updated_at = '2020-01-01 00:00:00' WHERE token = ?", [old]);
  await creationModule.jobs.find((j) => j.name === 'tidy').run(P.S);
  assert.ok(await P.db.get('SELECT id FROM creation_drafts WHERE token = ?', [fresh]));
  assert.equal(await P.db.get('SELECT id FROM creation_drafts WHERE token = ?', [old]), undefined);
});
