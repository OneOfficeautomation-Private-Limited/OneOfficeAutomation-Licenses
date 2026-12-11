// reminders: 30 days, 7 days and grace, each once, to the contacts and the partner; settings per customer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';
import { sendReminders } from '../src/modules/reminders/index.mjs';

let P; let lm;
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  P.one = await P.customer('One', { contacts: ['a@one.test'], partnerEmail: 'ops@acme.test', partner: 'acme' });
  P.two = await P.customer('Two', { contacts: ['b@two.test'] });
  await P.licence(P.one, { id: 'LIC-R1', expires: '2027-03-31', grace_days: 14 });
  await P.licence(P.two, { id: 'LIC-R2', expires: '2027-03-31', grace_days: 14 });
  lm = await P.signIn('lm@ooa.test');
});
after(() => P.close());

const mails = (template) => P.db.all('SELECT to_addr, subject FROM mail_outbox WHERE template = ? ORDER BY id', [template]);

test('nothing early; 30 days, 7 days and grace once each, to contacts and the partner', async () => {
  assert.equal(await sendReminders(P.S, '2027-01-01'), 0);
  assert.equal(await sendReminders(P.S, '2027-03-05'), 2);
  assert.equal(await sendReminders(P.S, '2027-03-06'), 0, 'not twice');
  let m = await mails('reminder.expiring');
  assert.deepEqual(m.map((x) => x.to_addr).sort(), ['a@one.test', 'b@two.test', 'ops@acme.test']);
  assert.match(m[0].subject, /expires on 31 Mar 2027/);
  assert.equal(await sendReminders(P.S, '2027-03-28'), 2);
  assert.equal(await sendReminders(P.S, '2027-04-05'), 2);
  assert.equal(await sendReminders(P.S, '2027-04-30'), 0, 'past the grace days');
  m = await mails('reminder.grace');
  assert.equal(m.length, 3);
  const sent = await P.db.all("SELECT kind FROM reminders_sent WHERE licence_id = 'LIC-R1' ORDER BY id");
  assert.deepEqual(sent.map((s) => s.kind), ['d30', 'd7', 'grace']);
});

test('settings per customer: off, no partner, extra addresses; replaced licences are skipped', async () => {
  await P.licence(P.one, { id: 'LIC-R3', expires: '2028-03-31' });
  await P.licence(P.two, { id: 'LIC-R4', expires: '2028-03-31' });
  await P.licence(P.two, { id: 'LIC-R5', expires: '2028-03-31' });
  await P.licence(P.two, { id: 'LIC-R6', expires: '2029-03-31' }, { replaces: 'LIC-R5' });
  assert.equal((await lm.postFlash(`/reminders/customers/${P.one}`, { enabled: 'on', extra_emails: 'cfo@one.test' }, `/reminders/customers/${P.one}`)).flash, 'Saved.');
  assert.equal((await lm.postFlash(`/reminders/customers/${P.two}`, { extra_emails: '' }, `/reminders/customers/${P.two}`)).flash, 'Saved.');
  const before0 = (await mails('reminder.expiring')).length;
  assert.equal(await sendReminders(P.S, '2028-03-05'), 1, 'only One: Two is off, LIC-R5 is replaced');
  const m = (await mails('reminder.expiring')).slice(before0).map((x) => x.to_addr).sort();
  assert.deepEqual(m, ['a@one.test', 'cfo@one.test']);
  const a = await P.db.get("SELECT detail FROM audit_log WHERE action = 'reminder.settings' ORDER BY id LIMIT 1");
  assert.deepEqual(JSON.parse(a.detail).changes.to_partner, { before: 1, after: 0 });
  const csv = await (await lm.go('/reminders?format=csv')).text();
  assert.match(csv, /LIC-R3/);
  assert.match((await lm.postFlash('/reminders/run', {}, '/reminders')).flash, /reminders? sent/);
});
