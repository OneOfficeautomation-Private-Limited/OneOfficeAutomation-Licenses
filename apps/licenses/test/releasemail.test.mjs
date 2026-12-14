// Release e-mails: sign up from the downloads site, confirm, one e-mail per new release, unsubscribe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startPortal } from './helpers.mjs';

let P; let staff; let feed; let latest = { tag: 'v0.2.0', version: '0.2.0', published: '2026-11-20T09:00:00Z' };
before(async () => {
  feed = http.createServer((req, res) => {
    if (req.url !== '/latest.json') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ generated: 'x', latest, preview: null }));
  });
  await new Promise((ok) => feed.listen(0, '127.0.0.1', ok));
  P = await startPortal({ env: { DOWNLOADS_URL: `http://127.0.0.1:${feed.address().port}` } });
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  staff = await P.signIn('lm@ooa.test');
});
after(() => { feed.close(); return P.close(); });

const signUp = (email, { origin = P.S.config.links.downloads, extra = {} } = {}) => fetch(`${P.base}/api/releases/subscribe`, {
  method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) }, body: new URLSearchParams({ email, ...extra }),
});
const outbox = (to) => P.db.all('SELECT * FROM mail_outbox WHERE to_addr = ? ORDER BY id', [to]);
const linkIn = (m, re) => (m.body.match(re) ?? [])[0];

test('sign up from the downloads site only, then confirm from the e-mail', async () => {
  assert.equal((await signUp('a@x.test', { origin: 'https://evil.test' })).status, 403);
  assert.equal((await signUp('not an address')).status, 400);
  assert.equal((await signUp('bot@x.test', { extra: { website: 'http://spam' } })).status, 200);
  assert.equal((await outbox('bot@x.test')).length, 0);
  const r = await signUp('Ann@X.test');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Check your e-mail/);
  const [m] = await outbox('ann@x.test');
  assert.match(m.subject, /Confirm/);
  const confirm = linkIn(m, /\S+\/releases\/confirm\?t=[\w-]+/);
  assert.ok(confirm);
  const page = await fetch(P.base + new URL(confirm).pathname + new URL(confirm).search);
  assert.match(await page.text(), /You are signed up/);
  assert.equal((await P.db.get("SELECT status FROM releasemail_subscribers WHERE email = 'ann@x.test'")).status, 'active');
  // an unconfirmed address gets nothing later
  await signUp('bob@x.test');
});

test('the first release is only noted; a new one is mailed once to confirmed addresses', async () => {
  const { checkRelease } = await import('../src/modules/releasemail/index.mjs');
  const first = await checkRelease(P.S);
  assert.deepEqual(first, { tag: 'v0.2.0', sent: 0, baseline: true });
  latest = { tag: 'v0.3.0', version: '0.3.0', published: '2026-12-20T09:00:00Z' };
  assert.deepEqual(await checkRelease(P.S), { tag: 'v0.3.0', sent: 1, baseline: false });
  assert.equal((await checkRelease(P.S)).already, true);
  const mails = await outbox('ann@x.test');
  const rel = mails.find((x) => /0\.3\.0 is out/.test(x.subject));
  assert.ok(rel);
  assert.equal((await outbox('bob@x.test')).filter((x) => /is out/.test(x.subject)).length, 0);
  // unsubscribe: the link shows a button; the button stops the e-mails
  const un = new URL(linkIn(rel, /\S+\/releases\/unsubscribe\?t=[\w-]+/));
  const form = await (await fetch(P.base + un.pathname + un.search)).text();
  assert.match(form, /Unsubscribe/);
  assert.equal((await P.db.get("SELECT status FROM releasemail_subscribers WHERE email = 'ann@x.test'")).status, 'active');
  const done = await fetch(`${P.base}/api/releases/unsubscribe`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ t: un.searchParams.get('t') }) });
  assert.match(await done.text(), /You are unsubscribed/);
  latest = { tag: 'v0.4.0', version: '0.4.0', published: '2027-01-20T09:00:00Z' };
  assert.equal((await checkRelease(P.S)).sent, 0);
});

test('staff see sign-ups and what was sent, and can check now', async () => {
  const page = await staff.text('/release-mail');
  assert.equal(page.status, 200);
  assert.match(page.body, /v0\.3\.0/);
  assert.match(page.body, /Out before e-mails began/);
  const r = await staff.postFlash('/release-mail/check', {}, '/release-mail');
  assert.match(r.flash, /handled already/);
  assert.match((await staff.text('/release-mail?format=csv')).body, /ann@x\.test/);
});
