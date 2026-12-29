import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { sql } from 'kysely';
import { Client } from 'pg';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TEST_ENVIRONMENT, testConfig } from '../../test/support/environment.ts';
import { RecordingLogger } from '../../test/support/recording-logger.ts';
import { createEmptyDatabase } from '../../test/support/test-database.ts';
import { openDatabase } from './database.ts';

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>;

beforeEach(async () => {
  empty = await createEmptyDatabase();
});
afterEach(async () => {
  await empty.drop();
});

function migrate(databaseUrl: string) {
  const run = spawnSync(process.execPath, ['scripts/migrate.ts'], {
    cwd: join(import.meta.dirname, '../..'),
    env: { ...process.env, ...TEST_ENVIRONMENT, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  });
  return { code: run.status, output: run.stdout };
}

it('migrates an empty database once', async () => {
  expect(migrate(empty.url)).toEqual({ code: 0, output: 'Applied: 0001-enable-citext\n' });
  expect(migrate(empty.url)).toEqual({ code: 0, output: 'Nothing to migrate.\n' });

  const database = openDatabase(testConfig(empty.url).database, new RecordingLogger());
  const { rows } = await sql`select 'A@B.test'::citext = 'a@b.test' as same`.execute(database);
  await database.destroy();
  expect(rows).toEqual([{ same: true }]);
});

it('exits with an error when the database is not reachable', () => {
  expect(migrate(TEST_ENVIRONMENT.DATABASE_URL)).toEqual({ code: 1, output: '' });
});

it('stops a query after the time limit', async () => {
  const settings = { ...testConfig(empty.url).database, queryTimeoutMs: 100 };
  const database = openDatabase(settings, new RecordingLogger());
  await expect(sql`select pg_sleep(5)`.execute(database)).rejects.toThrow(/timeout/i);
  await database.destroy();
});

it('logs a lost idle connection and connects again', async () => {
  const logger = new RecordingLogger();
  const database = openDatabase(testConfig(empty.url).database, logger);
  await sql`select 1`.execute(database);

  const admin = new Client({ connectionString: empty.url });
  await admin.connect();
  await admin.query(
    'select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()',
  );
  await admin.end();
  await vi.waitFor(() => {
    expect(logger.lines).toEqual([
      { level: 'warn', message: 'An idle database connection was lost' },
    ]);
  });

  const { rows } = await sql`select 1 as one`.execute(database);
  await database.destroy();
  expect(rows).toEqual([{ one: 1 }]);
});
