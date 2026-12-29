import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { buildApp } from '../src/app.ts';
import { testConfig } from './support/environment.ts';
import { RecordingLogger } from './support/recording-logger.ts';
import { createMigratedDatabase } from './support/test-database.ts';

let database: Awaited<ReturnType<typeof createMigratedDatabase>>;

beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

async function statusFrom(databaseUrl: string, logger: RecordingLogger) {
  const app = await buildApp(testConfig(databaseUrl), { logger });
  onTestFinished(() => app.close());
  const url = await app.http.listen({ host: '127.0.0.1', port: 0 });
  const response = await fetch(`${url}/api/health/status`);
  const body: unknown = await response.json();
  return { status: response.status, body };
}

it('reports a reachable database', async () => {
  const logger = new RecordingLogger();
  expect(await statusFrom(database.url, logger)).toEqual({
    status: 200,
    body: { data: { app: 'test-app', environment: 'testing', database_reachable: true } },
  });
  expect(logger.lines).toEqual([]);
});

it('still answers when the database is not reachable, and logs why', async () => {
  const logger = new RecordingLogger();
  expect(await statusFrom(testConfig().database.url, logger)).toEqual({
    status: 200,
    body: { data: { app: 'test-app', environment: 'testing', database_reachable: false } },
  });
  expect(logger.lines).toEqual([{ level: 'warn', message: 'The database is not reachable' }]);
});
