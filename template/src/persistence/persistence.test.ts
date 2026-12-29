import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { sql } from 'kysely';
import { Client } from 'pg';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { TEST_ENVIRONMENT, testConfig } from '../../test/support/environment.ts';
import { RecordingLogger } from '../../test/support/recording-logger.ts';
import { startProxy } from '../../test/support/proxy.ts';
import { createEmptyDatabase } from '../../test/support/test-database.ts';
import { openDatabase } from './database.ts';
import { migrateToLatest } from './migrate.ts';

const MIGRATIONS = readdirSync(join(import.meta.dirname, 'migrations'))
  .map((file) => parse(file).name)
  .toSorted();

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
  expect(migrate(empty.url)).toEqual({ code: 0, output: `Applied: ${MIGRATIONS.join(', ')}\n` });
  expect(migrate(empty.url)).toEqual({ code: 0, output: 'Nothing to migrate.\n' });

  const database = openDatabase(testConfig(empty.url).database, new RecordingLogger());
  const { rows } = await sql`select 'A@B.test'::citext = 'a@b.test' as same`.execute(database);
  await database.destroy();
  expect(rows).toEqual([{ same: true }]);
});

it('names each migration by its time, so two branches do not pick the same name', () => {
  for (const name of MIGRATIONS) expect(name).toMatch(/^20\d{12}-[a-z0-9-]+$/);
});

it('applies a migration that is older than the last one applied', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'migrations-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true });
  });
  const add = (name: string) => {
    writeFileSync(join(folder, `${name}.mjs`), 'export async function up() {}\n');
  };
  const database = openDatabase(testConfig(empty.url).database, new RecordingLogger());
  onTestFinished(() => database.destroy());

  add('20270102000000-create-orders');
  expect(await migrateToLatest(database, folder)).toEqual(['20270102000000-create-orders']);
  add('20270101000000-add-coupons');
  expect(await migrateToLatest(database, folder)).toEqual(['20270101000000-add-coupons']);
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

it('drops a connection that stops answering, so the next query gets a new one', async () => {
  const { hostname, port } = new URL(empty.url);
  const proxy = await startProxy({ host: hostname, port: Number(port) });
  const url = new URL(empty.url);
  url.host = `127.0.0.1:${proxy.port}`;
  const settings = { ...testConfig(url.href).database, poolSize: 1, queryTimeoutMs: 300 };
  const database = openDatabase(settings, new RecordingLogger());
  onTestFinished(() => database.destroy());
  const ask = () => sql`select 1 as one`.execute(database);
  await ask();

  proxy.freezeOpenConnections();

  await expect(ask()).rejects.toThrow('Query read timeout');
  expect((await ask()).rows).toEqual([{ one: 1 }]);
});

it('keeps a connection on which the server answered with an error', async () => {
  const settings = { ...testConfig(empty.url).database, poolSize: 1 };
  const database = openDatabase(settings, new RecordingLogger());
  onTestFinished(() => database.destroy());
  const connection = async () => (await sql`select pg_backend_pid() as pid`.execute(database)).rows;
  const before = await connection();

  await expect(sql`select 1 / 0`.execute(database)).rejects.toThrow('division by zero');

  expect(await connection()).toEqual(before);
});

it('can stop a running query on the server when its caller gives up', async () => {
  const settings = { ...testConfig(empty.url).database, poolSize: 1 };
  const database = openDatabase(settings, new RecordingLogger());
  onTestFinished(() => database.destroy());

  const slow = sql`select pg_sleep(4)`.execute(database, {
    signal: AbortSignal.timeout(200),
    inflightQueryAbortStrategy: 'cancel query',
  });

  await expect(slow).rejects.toThrow('aborted');
  const running = await sql`
    select 1 from pg_stat_activity
    where datname = current_database() and query like 'select pg_sleep%' and state = 'active'
  `.execute(database);
  expect(running.rows).toEqual([]);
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
