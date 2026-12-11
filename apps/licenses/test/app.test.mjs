// The portal starts, answers /healthz, and every switched-on module's tables are made (SQLite in memory; MySQL in CI).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDb } from '@ooa-portals/portal-core/db.mjs';
import { createApp } from '@ooa-portals/portal-core/app.mjs';
import { configFromEnv } from '../src/config.mjs';
import { allModules, modulesFor } from '../src/modules/index.mjs';
import { switchName } from '../src/lib/switches.mjs';

const quiet = { info() {}, warn() {}, error(m) { if (!/job /.test(m)) console.error(m); } };
const dbConfig = () => (process.env.TEST_DB === 'mysql'
  ? { dialect: 'mysql', host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }
  : { dialect: 'sqlite', file: ':memory:' });
let dir;
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

test('starts with every module on, answers /healthz and the sign-in page', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'licenses-'));
  const env = { LICENSES_DATA_DIR: dir, ...Object.fromEntries(allModules.filter((m) => m.offByDefault).map((m) => [switchName(m), 'on'])) };
  const config = configFromEnv(env);
  const db = await createDb(dbConfig());
  const { app } = await createApp({ db, config, modules: modulesFor(env, quiet), log: quiet });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(await (await fetch(`${base}/healthz`)).text(), 'ok');
    const front = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(front.status, 303);
    assert.equal((await fetch(`${base}/signin`)).status, 200);
  } finally {
    server.close();
    await db.close();
  }
});
