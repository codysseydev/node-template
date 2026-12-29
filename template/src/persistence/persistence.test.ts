import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { sql, type Kysely } from 'kysely';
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

const LOST_IDLE = { level: 'warn', message: 'An idle database connection was lost' };
const LOST_IN_USE = { level: 'warn', message: 'A database connection in use was lost' };

/** A pool with one connection, so the next query gets the same one unless the pool dropped it. */
function open(url: string, settings: { queryTimeoutMs?: number } = {}) {
  const logger = new RecordingLogger();
  const database = openDatabase({ ...testConfig(url).database, poolSize: 1, ...settings }, logger);
  onTestFinished(() => database.destroy());
  return { database, logger };
}

async function connectionId(database: Kysely<unknown>): Promise<number | undefined> {
  const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(database);
  return rows[0]?.pid;
}

/** Ends connections on the server, as a restart does, and returns how many. */
async function terminateConnections(condition = 'true'): Promise<number | null> {
  const admin = new Client({ connectionString: empty.url });
  await admin.connect();
  const { rowCount } = await admin.query(
    `select pg_terminate_backend(pid) from pg_stat_activity
     where datname = current_database() and pid <> pg_backend_pid() and ${condition}`,
  );
  await admin.end();
  return rowCount;
}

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

it('lets the server stop a slow query, and keeps the connection', async () => {
  const { database, logger } = open(empty.url, { queryTimeoutMs: 100 });
  const before = await connectionId(database);

  await expect(sql`select pg_sleep(5)`.execute(database)).rejects.toThrow('statement timeout');

  expect(await connectionId(database)).toBe(before);
  expect(logger.lines).toEqual([]);
});

it('drops a connection that stops answering, so the next query gets a new one', async () => {
  const proxy = await startProxy(empty.url);
  const { database, logger } = open(proxy.url, { queryTimeoutMs: 300 });
  const before = await connectionId(database);

  proxy.freezeOpenConnections();

  await expect(connectionId(database)).rejects.toThrow('Query read timeout');
  expect(await connectionId(database)).not.toBe(before);
  expect(logger.lines).toEqual([LOST_IN_USE]);
});

it('gives up a transaction on a frozen connection after one time limit', async () => {
  const proxy = await startProxy(empty.url);
  const { database, logger } = open(proxy.url, { queryTimeoutMs: 300 });
  let started = 0;

  const transaction = database.transaction().execute(async (trx) => {
    await connectionId(trx);
    proxy.freezeOpenConnections();
    started = performance.now();
    await connectionId(trx);
  });

  await expect(transaction).rejects.toThrow('Query read timeout');
  // The limit and the margin for the answer are 1300 ms. A rollback that waits as well makes it 2600.
  expect(performance.now() - started).toBeLessThan(2200);
  expect(logger.lines).toEqual([LOST_IN_USE]);
});

it('survives the end of a connection during a query, and hands the next one a new connection', async () => {
  const { database, logger } = open(empty.url);

  const running = sql`select pg_sleep(5)`.execute(database);
  const waiting = connectionId(database);
  const outcome = running.catch((error: unknown) => error);
  await vi.waitFor(async () => {
    expect(await terminateConnections("query like 'select pg_sleep%'")).toBe(1);
  });

  expect(String(await outcome)).toContain('terminating connection');
  expect(await waiting).toBeGreaterThan(0);
  expect(logger.lines).toEqual([LOST_IN_USE]);
});

it('survives the end of a connection between two queries of a transaction', async () => {
  const { database, logger } = open(empty.url);

  const transaction = database.transaction().execute(async (trx) => {
    await connectionId(trx);
    expect(await terminateConnections()).toBe(1);
    await vi.waitFor(() => {
      expect(logger.lines).toEqual([LOST_IN_USE]);
    });
    await connectionId(trx);
  });

  await expect(transaction).rejects.toThrow('terminating connection');
  expect(await connectionId(database)).toBeGreaterThan(0);
  expect(logger.lines).toEqual([LOST_IN_USE]);
});

it('survives the end of a new connection right after its login', async () => {
  const proxy = await startProxy(empty.url);
  const { database, logger } = open(proxy.url);
  proxy.endNextConnectionAfterLogin();

  await expect(connectionId(database)).rejects.toThrow('terminating connection');

  expect(await connectionId(database)).toBeGreaterThan(0);
  expect(logger.lines).toEqual([LOST_IN_USE]);
});

it('reports the error of the app when the connection of its transaction is lost', async () => {
  const { database, logger } = open(empty.url);

  const transaction = database.transaction().execute(async (trx) => {
    await connectionId(trx);
    expect(await terminateConnections()).toBe(1);
    await vi.waitFor(() => {
      expect(logger.lines).toEqual([LOST_IN_USE]);
    });
    throw new Error('sold out');
  });

  await expect(transaction).rejects.toThrow('sold out');
  expect(await connectionId(database)).toBeGreaterThan(0);
  expect(logger.lines).toEqual([LOST_IN_USE]);
});

it('keeps a connection on which the server answered with an error', async () => {
  const { database, logger } = open(empty.url);
  const before = await connectionId(database);

  await expect(sql`select 1 / 0`.execute(database)).rejects.toThrow('division by zero');

  expect(await connectionId(database)).toBe(before);
  expect(logger.lines).toEqual([]);
});

it('can stop a running query on the server when its caller gives up', async () => {
  const { database } = open(empty.url);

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

it('survives the loss of the connection that cancels a query', async () => {
  const report = vi.spyOn(console, 'error').mockReturnValue();
  onTestFinished(() => {
    report.mockRestore();
  });
  const proxy = await startProxy(empty.url);
  const { database } = open(proxy.url);
  proxy.resetConnectionsThatSend('pg_cancel_backend');

  const slow = sql`select pg_sleep(0.5)`.execute(database, {
    signal: AbortSignal.timeout(200),
    inflightQueryAbortStrategy: 'cancel query',
  });

  await expect(slow).rejects.toThrow('aborted');
  expect(await connectionId(database)).toBeGreaterThan(0);
  // Kysely reports it here itself.
  expect(report).toHaveBeenCalledWith(expect.stringContaining('ECONNRESET'));
});

it('logs a lost idle connection once and connects again', async () => {
  const { database, logger } = open(empty.url);
  await connectionId(database);

  expect(await terminateConnections()).toBe(1);
  await vi.waitFor(() => {
    expect(logger.lines).toEqual([LOST_IDLE]);
  });

  expect(await connectionId(database)).toBeGreaterThan(0);
  expect(logger.lines).toEqual([LOST_IDLE]);
});
