import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TEST_ENVIRONMENT, testConfig } from '../../../test/support/environment.ts';
import { readConfig } from '../config.ts';

beforeEach(() => {
  for (const [name, value] of Object.entries(TEST_ENVIRONMENT)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it('reads every variable into the typed config', () => {
  expect(readConfig()).toEqual(testConfig());
});

it.each(Object.keys(TEST_ENVIRONMENT))('does not start without %s', (name) => {
  vi.stubEnv(name, undefined);
  expect(() => readConfig()).toThrow(`${name}: `);
});

it.each([
  ['PORT', 'eighty', 'must be a whole number'],
  ['PORT', '65536', 'must be a TCP port'],
  ['FRONTEND_ORIGIN', 'http://localhost:3000/', 'must be one http(s) origin'],
  ['FRONTEND_ORIGIN', '*', 'must be one http(s) origin'],
  ['FRONTEND_ORIGIN', 'ftp://localhost', 'must be one http(s) origin'],
  ['DATABASE_URL', 'mysql://app:app@localhost/app', 'must be a postgres:// URL'],
  ['DATABASE_POOL_SIZE', '0', 'must be above 0'],
  ['DATABASE_POOL_SIZE', '262144', 'must be at most 262143'],
  ['SHUTDOWN_DEADLINE_MS', '2147483648', 'must be at most 2147483647'],
  ['HTTP_REQUEST_TIMEOUT_MS', '2147483648', 'must be at most 2147483647'],
  ['HTTP_BODY_LIMIT_BYTES', '2147483648', 'must be at most 2147483647'],
])('refuses %s=%s', (name, value, message) => {
  vi.stubEnv(name, value);
  expect(() => readConfig()).toThrow(`${name}: ${message}`);
});

it('does not print the value of a bad variable', () => {
  vi.stubEnv('DATABASE_URL', 'mysql://app:s3cret@localhost/app');
  expect(() => readConfig()).toThrow(/^(?!.*s3cret)/s);
});
