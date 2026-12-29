import type { Config } from '../../src/config/config.ts';

/** A full environment for a child process. Port 0 takes a free port. */
export const TEST_ENVIRONMENT = {
  APP_NAME: 'test-app',
  APP_ENVIRONMENT: 'testing',
  HOST: '127.0.0.1',
  PORT: '0',
  FRONTEND_ORIGIN: 'http://localhost:3000',
  HTTP_BODY_LIMIT_BYTES: '1000',
  HTTP_REQUEST_TIMEOUT_MS: '5000',
  DATABASE_URL: 'postgres://app:app@127.0.0.1:1/app',
  DATABASE_POOL_SIZE: '2',
  DATABASE_CONNECT_TIMEOUT_MS: '1000',
  DATABASE_QUERY_TIMEOUT_MS: '2000',
  DATABASE_MIGRATION_TIMEOUT_MS: '10000',
  SHUTDOWN_DEADLINE_MS: '5000',
};

/** The same values as a config. The default database URL points at a port where nothing listens. */
export function testConfig(databaseUrl: string = TEST_ENVIRONMENT.DATABASE_URL): Config {
  return {
    app: { name: 'test-app', environment: 'testing' },
    http: {
      host: '127.0.0.1',
      port: 0,
      frontendOrigin: 'http://localhost:3000',
      bodyLimitBytes: 1000,
      requestTimeoutMs: 5000,
    },
    database: {
      url: databaseUrl,
      poolSize: 2,
      connectTimeoutMs: 1000,
      queryTimeoutMs: 2000,
      migrationTimeoutMs: 10_000,
    },
    shutdownDeadlineMs: 5000,
  };
}
