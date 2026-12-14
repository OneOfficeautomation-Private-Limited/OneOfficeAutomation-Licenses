// Each feature module switched off (plan 11): its pages and API answer 404, its menu entry is gone, the others work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.mjs';
import { allModules } from '../src/modules/index.mjs';
import { switchName } from '../src/lib/switches.mjs';

/** A page and (where there is one) an API address of each module, and its menu label. An API-only module has no page (null). */
const PAGES = {
  customers: ['/customers', '/api/service/partner-customers?partner=x', 'Customers'], register: ['/licences', null, 'Licences'], requests: ['/requests', null, 'Requests'],
  signing: ['/signing', '/api/signing/queue', 'Signing'], delivery: ['/delivery', null, 'Downloads'], reminders: ['/reminders', null, 'Reminders'],
  partnerview: ['/partner', null, 'My customers'], usage: ['/usage', null, 'Usage'], reports: ['/reports', null, 'Reports'], integrations: ['/integrations', '/api/v1/licences', null],
  access: ['/admin/access', null, null], creation: ['/create', null, 'Create a licence'], entitlements: [null, '/api/service/entitlements?email=a@b.test', null],
  demos: ['/demos', '/api/service/demo-licences/LIC-2026-0001', 'Demo licences'], releasemail: ['/release-mail', null, 'Release e-mails'],
};

test('every feature module has a page in this test', () => {
  for (const m of allModules.filter((x) => !x.core)) assert.ok(PAGES[m.id] && (PAGES[m.id][0] || PAGES[m.id][1]), m.id);
});

for (const m of allModules.filter((x) => !x.core)) {
  test(`${m.id} switched off: 404 for its pages, others keep working`, async () => {
    const P = await startPortal({ env: { [switchName(m)]: m.offByDefault ? '' : 'off' } });
    try {
      await P.person(`admin-${m.id}@ooa.test`, ['admin', 'member'], 'staff');
      const j = await P.signIn(`admin-${m.id}@ooa.test`);
      const [page, apiPath, label] = PAGES[m.id];
      if (page) assert.equal((await j.go(page)).status, 404, `${m.id}: ${page}`);
      if (apiPath) {
        const r = await fetch(P.base + apiPath, { headers: { authorization: `Bearer ${'k'.repeat(40)}` } });
        assert.equal(r.status, 404, `${m.id}: ${apiPath}`);
        assert.deepEqual(await r.json(), { error: 'not_found' });
      }
      const home = (await j.text('/')).body;
      if (label) assert.doesNotMatch(home, new RegExp(`<a href="${page}"[^>]*>${label}</a>`), `${m.id}: menu entry gone`);
      for (const [id, [other]] of Object.entries(PAGES)) {
        if (id === m.id || id === 'partnerview' || !other) continue;
        const s = (await j.go(other)).status;
        // a module that needs the one switched off is left out with it
        if ((allModules.find((x) => x.id === id)?.depends ?? []).includes(m.id)) assert.equal(s, 404, `${id} is left out with ${m.id}`);
        else assert.equal(s, 200, `${id} still answers when ${m.id} is off`);
      }
      assert.equal((await j.go('/admin')).status, 200);
    } finally { await P.close(); }
  });
}
