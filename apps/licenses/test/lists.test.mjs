// The main lists in the page kit (look A, enterprise batch 12 Dec 2026): filters live in the address, numbering goes on
// across pages, chips take a filter away, the grouped list counts, the reach still applies, no inline style or script.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';
import { today, addDays } from '../src/lib/licence.mjs';

let P; let lm; let c1;
const t = today();
before(async () => {
  P = await startPortal();
  await P.person('lm@ooa.test', ['licence_manager'], 'staff');
  await P.person('c1@one.test', ['member']);
  for (let i = 1; i <= 30; i++) {
    const n = String(i).padStart(2, '0');
    const id = await P.customer(`Cust ${n}`, { partner: i % 2 ? 'acme' : null, country: i <= 20 ? 'DE' : 'FR', contacts: i === 1 ? ['c1@one.test'] : [] });
    if (i > 27) await P.db.run("UPDATE customers_accounts SET status = 'ended' WHERE id = ?", [id]);
    if (i === 1) P.one = id;
    if (i === 2) P.two = id;
  }
  // one licence in each state worked out from the dates
  await P.licence(P.one, { id: 'LIC-ACT', customer: 'Cust 01', issued: addDays(t, -10), expires: addDays(t, 200) });
  await P.licence(P.one, { id: 'LIC-SOON', customer: 'Cust 01', issued: addDays(t, -10), expires: addDays(t, 10) });
  await P.licence(P.two, { id: 'LIC-GRACE', customer: 'Cust 02', issued: addDays(t, -100), expires: addDays(t, -3), grace_days: 14 });
  await P.licence(P.two, { id: 'LIC-GONE', customer: 'Cust 02', issued: addDays(t, -100), expires: addDays(t, -40), grace_days: 14 });
  [lm, c1] = await Promise.all(['lm@ooa.test', 'c1@one.test'].map((e) => P.signIn(e)));
});
after(() => P.close());

const numbers = (body) => [...body.matchAll(/<tr><td class="ok-num">(\d+)<\/td>/g)].map((m) => Number(m[1]));

test('customers: numbered, 25 a page, numbering goes on on page 2', async () => {
  const one = (await lm.text('/customers')).body;
  assert.match(one, /class="ok-page-kit"/);
  assert.deepEqual(numbers(one), Array.from({ length: 25 }, (_, i) => i + 1));
  assert.match(one, /Showing 1–25 of 30/);
  const two = (await lm.text('/customers?page=2')).body;
  assert.deepEqual(numbers(two), [26, 27, 28, 29, 30]);
  assert.match(two, /Cust 30/);
});

test('customers: filters are in the address, show as chips, and a chip takes its filter away', async () => {
  const page = (await lm.text('/customers?status=ended&country=FR')).body;
  assert.deepEqual(numbers(page), [1, 2, 3]);
  assert.match(page, /Cust 28/);
  assert.doesNotMatch(page, /Cust 01/);
  assert.match(page, /<option value="ended" selected>/);
  assert.match(page, /class="ok-chip">Status: Ended<a href="\/customers\?country=FR"/);
  assert.match(page, /class="ok-chip">Country: [^<]+<a href="\/customers\?status=ended"/);
  const direct = (await lm.text('/customers?partner=direct&q=Cust+0')).body;
  assert.match(direct, /Cust 02/);
  assert.doesNotMatch(direct, /Cust 01/);
  assert.match(direct, /“Cust 0”/);
  // the grouped list counts by status within the other filters
  assert.match((await lm.text('/customers?country=FR')).body, /href="\/customers\?country=FR&amp;status=ended"><span>Ended<\/span><span class="ok-n">3<\/span>/);
});

test('customers: a contact still sees only their own, in the list, the filters and the CSV', async () => {
  const page = (await c1.text('/customers')).body;
  assert.deepEqual(numbers(page), [1]);
  assert.doesNotMatch(page, /Cust 02/);
  const csv = await (await c1.go('/customers?format=csv&status=active')).text();
  assert.match(csv, /Cust 01/);
  assert.doesNotMatch(csv, /Cust 02/);
});

test('licences: each state filter in SQL gives what the dates say', async () => {
  for (const [state, id] of [['active', 'LIC-ACT'], ['expiring', 'LIC-SOON'], ['grace', 'LIC-GRACE'], ['expired', 'LIC-GONE']]) {
    const body = (await lm.text(`/licences?state=${state}`)).body;
    assert.deepEqual(numbers(body), [1], `${state}: ${[...body.matchAll(/>(LIC-[A-Z]+)</g)].map((m) => m[1])}`);
    assert.match(body, new RegExp(`>${id}<`), state);
  }
  const all = (await lm.text('/licences')).body;
  assert.match(all, /<span>In grace<\/span><span class="ok-n">1<\/span>/);
  assert.match((await lm.text('/licences?expiry=30')).body, /LIC-SOON/);
  assert.doesNotMatch((await lm.text('/licences?expiry=30')).body, /LIC-ACT/);
  assert.match((await lm.text(`/licences?customer=${P.two}&sort=expires`)).body, /LIC-GONE[\s\S]*LIC-GRACE/);
  const mine = (await c1.text('/licences')).body;
  assert.doesNotMatch(mine, /LIC-GRACE|LIC-GONE|Cust 02/);
});

test('every converted list answers in the kit, with no inline style or script', async () => {
  await P.person('acme@acme.test', ['member']);
  for (const path of ['/customers', '/licences', '/requests', '/signing', '/reminders', '/usage']) {
    const r = await lm.text(path);
    assert.equal(r.status, 200, path);
    assert.match(r.body, /class="ok-page-kit"/, path);
    assert.doesNotMatch(r.body, /\sstyle=/i, `${path}: inline style`);
    assert.doesNotMatch(r.body, /<script(?![^>]*\ssrc=)[^>]*>/i, `${path}: inline script`);
    assert.doesNotMatch(r.body, /<td[^>]*>\[object Object\]/, path);
  }
  assert.match((await lm.text('/requests?status=declined')).body, /No requests yet\./);
  assert.match((await lm.text('/customers?per=50')).body, /aria-current="true">50</);
});
