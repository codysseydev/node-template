import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import { describeError } from '../shared/describe-error.ts';
import type { Logger } from '../shared/logger.ts';

export type DatabaseOptions = {
  readonly url: string;
  readonly poolSize: number;
  readonly connectTimeoutMs: number;
  readonly queryTimeoutMs: number;
};

/**
 * Opens the connection pool. The first query connects, so an unreachable database does not stop the start.
 * `Tables` is the intersection of the table types of the modules, which `src/app.ts` passes.
 */
export function openDatabase<Tables>(options: DatabaseOptions, logger: Logger): Kysely<Tables> {
  const pool = new Pool({
    connectionString: options.url,
    max: options.poolSize,
    connectionTimeoutMillis: options.connectTimeoutMs,
    query_timeout: options.queryTimeoutMs,
    statement_timeout: options.queryTimeoutMs,
  });
  // The pool drops the broken connection itself. Without a listener the event would end the process.
  pool.on('error', (error) => {
    logger.warn('An idle database connection was lost', { error: describeError(error) });
  });
  return new Kysely<Tables>({ dialect: new PostgresDialect({ pool }) });
}
