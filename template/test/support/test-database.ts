import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { openDatabase } from '../../src/persistence/database.ts';
import { migrateToLatest } from '../../src/persistence/migrate.ts';
import { testConfig } from './environment.ts';
import { RecordingLogger } from './recording-logger.ts';

type TestDatabase = { readonly url: string; drop(): Promise<void> };

function serverUrl(): string {
  const url = process.env['TEST_DATABASE_URL'];
  if (url === undefined || url === '') {
    throw new Error('Set TEST_DATABASE_URL to a PostgreSQL server for the tests. See README.md.');
  }
  return url;
}

async function runOnServer(statement: string): Promise<void> {
  const client = new Client({ connectionString: serverUrl(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Creates an empty database of its own, so test files run in parallel (NTEST-010). */
export async function createEmptyDatabase(): Promise<TestDatabase> {
  const name = `test_${randomUUID().replaceAll('-', '_')}`;
  await runOnServer(`create database ${name}`);
  const url = new URL(serverUrl());
  url.pathname = `/${name}`;
  return { url: url.href, drop: () => runOnServer(`drop database ${name} with (force)`) };
}

/** Creates a database with the schema that the migrations of the project build (NTEST-009). */
export async function createMigratedDatabase(): Promise<TestDatabase> {
  const created = await createEmptyDatabase();
  const database = openDatabase(testConfig(created.url).database, new RecordingLogger());
  try {
    await migrateToLatest(database);
  } finally {
    await database.destroy();
  }
  return created;
}
