// Shared by the portal-core unit tests: a database (SQLite in memory, or the CI MySQL with TEST_DB=mysql) with the core
// tables made by createApp, and a quiet log.
import { createDb } from '../src/db.mjs';
import { createApp } from '../src/app.mjs';

export const quiet = { info() {}, warn() {}, error() {} };

export function testDb() {
  return createDb(process.env.TEST_DB === 'mysql'
    ? { dialect: 'mysql', host: process.env.DB_HOST ?? '127.0.0.1', port: Number(process.env.DB_PORT ?? 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }
    : { dialect: 'sqlite' });
}

/** A database with the core tables and an app with the given modules; baseUrl is not served. */
export async function coreApp({ modules = [], config = {}, log = quiet } = {}) {
  const db = await testDb();
  const made = await createApp({ db, config: { site: { id: 'test', name: 'Test portal', cookie: 'ooa_unit' }, baseUrl: 'http://127.0.0.1:9', dataDir: '.', ...config }, modules, log });
  return { db, ...made };
}

/** A different text each call, so tests that share the MySQL database never collide. */
let n = 0;
export const uniq = (p = 'u') => `${p}${process.pid}${Date.now().toString(36)}${n++}`;
