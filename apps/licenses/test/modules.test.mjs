// The extra-modular rule (plan section 4): a module never imports another module's files, every module folder has a
// contract.md, and its tables carry its own name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allModules, modulesFor } from '../src/modules/index.mjs';
import { switchName } from '../src/lib/switches.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/modules');
const folders = readdirSync(dir).filter((f) => statSync(path.join(dir, f)).isDirectory());
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));

test('no module imports another module', () => {
  for (const f of folders) {
    for (const file of walk(path.join(dir, f)).filter((x) => x.endsWith('.mjs'))) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        if (!spec.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), spec);
        const rel = path.relative(dir, target);
        if (rel.startsWith('..')) continue; // lib/ and the like
        assert.equal(rel.split(path.sep)[0], f, `${path.relative(dir, file)} imports ${spec}`);
      }
    }
  }
});

test('every module folder has a contract.md and is in the list', () => {
  for (const f of folders) assert.ok(existsSync(path.join(dir, f, 'contract.md')), `${f}/contract.md missing`);
  const ids = new Set(allModules.map((m) => m.id));
  for (const f of folders) assert.ok(ids.has(f), `module folder ${f} is not in modules/index.mjs`);
});

test('feature modules name their tables after themselves', () => {
  for (const m of allModules.filter((x) => !x.core)) {
    for (const mig of m.migrations ?? []) for (const t of mig.tables ?? []) assert.ok(t.name.startsWith(`${m.id}_`), `${m.id}: table ${t.name}`);
  }
});

test('switches: <NAME>=off takes a feature module out, core parts stay', () => {
  for (const m of allModules.filter((x) => !x.core)) {
    const on = modulesFor(m.offByDefault ? { [switchName(m)]: 'on' } : {}, { warn() {} }).map((x) => x.id);
    assert.ok(on.includes(m.id), `${m.id} should be on`);
    const off = modulesFor(m.offByDefault ? {} : { [switchName(m)]: 'off' }, { warn() {} }).map((x) => x.id);
    assert.ok(!off.includes(m.id), `${m.id} should be off`);
  }
  const coreIds = allModules.filter((x) => x.core).map((x) => x.id);
  const everythingOff = Object.fromEntries(allModules.map((m) => [switchName(m), 'off']));
  assert.deepEqual(modulesFor(everythingOff, { warn() {} }).map((x) => x.id), coreIds);
});

test('every menu entry has an icon from the shared frame (the folded rail shows only icons)', async () => {
  const { ICON } = await import('@ooa-portals/portal-frame/frame.mjs');
  const can = () => true;
  const ctx = { user: { access: { grants: { get: () => new Set(['all']) } } }, S: { enabled: { has: () => true } }, has: can };
  for (const m of allModules.filter((x) => !x.core && typeof x.menu === 'function')) {
    for (const it of m.menu(ctx) ?? []) assert.ok(ICON[it.icon], `${m.id}: ${it.label} has no icon`);
  }
});

test('every built-in role says which shared role it is', async () => {
  const { sharedRoleOf } = await import('@ooa-portals/portal-frame/roles.mjs');
  const { R } = await import('../src/lib/roles.mjs');
  assert.deepEqual(Object.values(R).map((r) => sharedRoleOf(r).code), ['staff', 'staff', 'staff', 'member']);
  assert.equal(sharedRoleOf({ code: 'admin' }).code, 'portal_admin');
});
