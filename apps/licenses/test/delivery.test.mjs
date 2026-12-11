// delivery: signed-in downloads only for the customer's people and staff, each logged; e-mail as fallback; delivered
// the first time the file leaves (not when staff look at it); "how to install" per edition.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';

let P; let lm; let c1; let c2; let fileText;
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('c1@one.test', ['member']);
  await P.person('c2@two.test', ['member']);
  P.one = await P.customer('One', { contacts: ['c1@one.test', 'boss@one.test'] });
  P.two = await P.customer('Two', { contacts: ['c2@two.test'] });
  fileText = (await P.licence(P.one, { id: 'LIC-D', customer: 'One GmbH', edition: 'Standard' })).file;
  [lm, c1, c2] = await Promise.all(['lm@ooa.test', 'c1@one.test', 'c2@two.test'].map((e) => P.signIn(e)));
});
after(() => P.close());

const delivered = () => P.db.get("SELECT id FROM audit_log WHERE action = 'licence.download' OR action = 'licence.email'");
let events = [];
test('staff downloads are logged but do not count as delivery', async () => {
  P.S.events.on('licence.delivered', (p) => { events.push(p); });
  const r = await lm.post('/delivery/LIC-D/download', {}, '/delivery/LIC-D');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), fileText);
  assert.equal((await P.db.get("SELECT how FROM delivery_downloads WHERE licence_id = 'LIC-D'")).how, 'staff_download');
  assert.equal(events.length, 0);
  assert.equal(await delivered(), undefined);
});

test('another customer cannot open or download it; the GET address never downloads', async () => {
  assert.equal((await c2.text('/delivery/LIC-D')).status, 404);
  assert.equal((await c2.post('/delivery/LIC-D/download', {}, '/licences')).status, 404);
  assert.equal((await c1.go('/delivery/LIC-D/download')).status, 404);
});

test('the customer downloads; the how-to text follows the edition setting', async () => {
  await P.S.settings.set('delivery.howto.Standard', 'Standard edition: open Manage > Licenses and install.');
  const page = (await c1.text('/delivery/LIC-D')).body;
  assert.match(page, /Standard edition: open Manage &gt; Licenses/);
  const r = await c1.post('/delivery/LIC-D/download', {}, '/delivery/LIC-D');
  assert.equal(r.status, 200);
  assert.ok(r.headers.get('x-checksum-sha256'));
  assert.equal(events.length, 1);
  assert.equal(events[0].licence, 'LIC-D');
  await c1.post('/delivery/LIC-D/download', {}, '/delivery/LIC-D');
  assert.equal(events.length, 1, 'delivered once');
});

test('e-mail fallback: to oneself, or by staff to one of the customer\'s contacts only', async () => {
  assert.match((await c1.postFlash('/delivery/LIC-D/email', { to: 'evil@x.test' }, '/delivery/LIC-D')).flash, /c1@one\.test/, 'a customer gets it only themselves');
  assert.match((await lm.postFlash('/delivery/LIC-D/email', { to: 'boss@one.test' }, '/delivery/LIC-D')).flash, /boss@one\.test/);
  assert.match((await lm.postFlash('/delivery/LIC-D/email', { to: 'evil@x.test' }, '/delivery/LIC-D')).flash, /Choose one of the customer/);
  const mails = await P.db.all("SELECT to_addr, body FROM mail_outbox WHERE template = 'licence.file' ORDER BY id");
  assert.deepEqual(mails.map((m) => m.to_addr), ['c1@one.test', 'boss@one.test']);
  assert.ok(mails[0].body.includes(fileText));
  const log = await (await lm.go('/delivery?format=csv')).text();
  assert.match(log, /boss@one\.test/);
  assert.equal((await c1.go('/delivery')).status, 403, 'the full log is for staff');
});
