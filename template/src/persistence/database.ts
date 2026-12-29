import {
  Kysely,
  PostgresDialect,
  type PostgresCursor,
  type PostgresPoolClient,
  type PostgresQueryResult,
} from 'kysely';
import { Client, DatabaseError, Pool } from 'pg';
import { describeError } from '../shared/describe-error.ts';
import type { Logger } from '../shared/logger.ts';

export type DatabaseOptions = {
  readonly url: string;
  readonly poolSize: number;
  readonly connectTimeoutMs: number;
  readonly queryTimeoutMs: number;
};

/** An unused connection is closed after this time, so a dead one that nobody uses leaves the pool too. */
const IDLE_TIMEOUT_MS = 10_000;

/**
 * Opens the connection pool. The first query connects, so an unreachable database does not stop the start.
 * `Tables` is the intersection of the table types of the modules, which `src/app.ts` passes.
 */
export function openDatabase<Tables>(options: DatabaseOptions, logger: Logger): Kysely<Tables> {
  const pool = new Pool({
    connectionString: options.url,
    max: options.poolSize,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: options.connectTimeoutMs,
    query_timeout: options.queryTimeoutMs,
    statement_timeout: options.queryTimeoutMs,
  });
  // The pool drops the broken connection itself. Without a listener the event would end the process.
  pool.on('error', (error) => {
    logger.warn('An idle database connection was lost', { error: describeError(error) });
  });
  return new Kysely<Tables>({
    dialect: new PostgresDialect({
      // Stops a running query over a connection of its own, also when the whole pool is busy.
      controlClient: Client,
      pool: {
        options: pool.options,
        connect: async () => new PooledConnection(await pool.connect()),
        end: () => pool.end(),
      },
    }),
  });
}

/**
 * One use of a pooled connection. When a query fails without an answer of the server, for example at the
 * time limit, the connection leaves the pool. `pg` itself would hand it out again, and after a failover or
 * a dropped network route every query on it would wait for the time limit.
 */
class PooledConnection implements PostgresPoolClient {
  readonly #client: PostgresPoolClient;
  #unanswered = false;

  constructor(client: PostgresPoolClient) {
    this.#client = client;
  }

  query<Row>(sql: string, parameters: readonly unknown[]): Promise<PostgresQueryResult<Row>>;
  query<Row>(cursor: PostgresCursor<Row>): PostgresCursor<Row>;
  query<Row>(
    query: string | PostgresCursor<Row>,
    parameters: readonly unknown[] = [],
  ): Promise<PostgresQueryResult<Row>> | PostgresCursor<Row> {
    return typeof query === 'string' ? this.#run(query, parameters) : this.#client.query(query);
  }

  release(destroy = false): void {
    this.#client.release(destroy || this.#unanswered);
  }

  async #run<Row>(sql: string, parameters: readonly unknown[]): Promise<PostgresQueryResult<Row>> {
    try {
      return await this.#client.query<Row>(sql, parameters);
    } catch (error) {
      if (!(error instanceof DatabaseError)) this.#unanswered = true;
      throw error;
    }
  }
}
