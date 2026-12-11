// integrations (off by default): webhooks signed with HMAC-SHA256, with a delivery log and retries; read API with
// keys stored hashed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { startPortal, api } from './helpers.mjs';
import { sendDue } from '../src/modules/integrations/index.mjs';

let P; let admin; let lm; let receiver; let got = []; let answer = 500;
before(async () => {
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push({ headers: req.headers, body }); res.writeHead(answer); res.end(); });
  });
  await new Promise((ok) => receiver.listen(0, '127.0.0.1', ok));
  P = await startPortal();
  await P.person('admin@ooa.test', ['admin'], 'staff');
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  [admin, lm] = await Promise.all(['admin@ooa.test', 'lm@ooa.test'].map((e) => P.signIn(e)));
});
after(async () => { await P.close(); receiver.close(); });

let secret;
test('webhooks: https only (unless allowed), signed, retried, logged', async () => {
  const url = `http://127.0.0.1:${receiver.address().port}/hook`;
  assert.equal((await lm.go('/integrations')).status, 403, 'admin only');
  assert.match((await admin.postFlash('/integrations/hooks', { url, 'ev_licence.delivered': 'on' }, '/integrations')).flash, /https/);
  await P.S.settings.set('integrations.allow_http', true);
  const f = await admin.postFlash('/integrations/hooks', { url, 'ev_licence.delivered': 'on', 'ev_request.approved': 'on' }, '/integrations');
  secret = f.flash.match(/: (\S+)$/)[1];
  await P.S.events.emit('licence.delivered', { licence: 'LIC-W', customer_id: 1, how: 'download', by: 'x@y.test' });
  await P.S.events.emit('licence.expiring', { licence: 'LIC-W' }); // not subscribed
  assert.equal(Number((await P.db.get('SELECT COUNT(*) AS n FROM integrations_deliveries')).n), 1);
  await sendDue(P.S);
  let d = await P.db.get('SELECT * FROM integrations_deliveries');
  assert.equal(d.status, 'queued', 'a 500 is retried later');
  assert.equal(Number(d.attempts), 1);
  assert.equal(Number(d.last_status), 500);
  answer = 200;
  await P.db.run('UPDATE integrations_deliveries SET next_try_at = ?', ['2000-01-01 00:00:00']);
  await sendDue(P.S);
  d = await P.db.get('SELECT * FROM integrations_deliveries');
  assert.equal(d.status, 'delivered');
  const last = got.at(-1);
  assert.equal(last.headers['x-ooa-event'], 'licence.delivered');
  assert.equal(last.headers['x-ooa-signature'], `sha256=${createHmac('sha256', secret).update(last.body).digest('hex')}`);
  assert.equal(JSON.parse(last.body).data.licence, 'LIC-W');
  assert.match(await (await admin.go('/integrations?format=csv')).text(), /licence\.delivered,delivered/);
});

test('read API: keys shown once, stored hashed, switched off', async () => {
  const f = await admin.postFlash('/integrations/keys', { name: 'CRM' }, '/integrations');
  const key = f.flash.match(/(ooal_\S+)/)[1];
  assert.ok(!(await P.db.get('SELECT id FROM integrations_keys WHERE key_hash = ?', [key])));
  await P.customer('Acme');
  await P.licence(null, { id: 'LIC-API' });
  assert.equal((await api(P.base, 'GET', '/api/v1/licences')).status, 401);
  const r = await api(P.base, 'GET', '/api/v1/licences', { token: key });
  assert.equal(r.status, 200);
  assert.equal(r.json.licences[0].id, 'LIC-API');
  assert.equal((await api(P.base, 'GET', '/api/v1/customers', { token: key })).json.customers[0].name, 'Acme');
  const k = await P.db.get('SELECT id FROM integrations_keys');
  await admin.post(`/integrations/keys/${k.id}/off`, {}, '/integrations');
  assert.equal((await api(P.base, 'GET', '/api/v1/licences', { token: key })).status, 401);
});
