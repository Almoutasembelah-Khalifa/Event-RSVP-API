import pg from 'pg';
import { createDb } from '../src/db/index.js';
import { migrateToLatest } from '../src/db/migrator.js';

// Never DATABASE_URL or .env, so a test run can't truncate the dev database.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/rsvp_test';

export default async function setup() {
  const target = new URL(TEST_DATABASE_URL);
  const dbName = decodeURIComponent(target.pathname.slice(1));
  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = '/postgres';

  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const found = await client.query('select 1 from pg_database where datname = $1', [dbName]);
    if (found.rowCount === 0) await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
  } finally {
    await client.end();
  }

  const db = createDb(TEST_DATABASE_URL);
  try {
    await migrateToLatest(db);
  } finally {
    await db.destroy();
  }
}
