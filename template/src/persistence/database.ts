import {
  Kysely,
  PostgresDialect,
  type PostgresCursor,
  type PostgresPoolClient,
  type PostgresQueryResult,
} from 'kysely';
import { Client, DatabaseError, Pool, type ClientConfig } from 'pg';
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
/** How much longer the client waits than the server works, so the server answers a slow query itself. */
const ANSWER_MARGIN_MS = 1000;
/** Node fires a timer with a longer delay at once. */
const MAX_TIMER_MS = 2_147_483_647;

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
    query_timeout: Math.min(options.queryTimeoutMs + ANSWER_MARGIN_MS, MAX_TIMER_MS),
    statement_timeout: options.queryTimeoutMs,
  });
  // The pool drops a broken idle connection itself. Without a listener the event would end the process.
  pool.on('error', (error) => {
    logger.warn('An idle database connection was lost', { error: describeError(error) });
  });
  const connectionLost = (error: unknown): void => {
    logger.warn('A database connection in use was lost', { error: describeError(error) });
  };
  return new Kysely<Tables>({
    dialect: new PostgresDialect({
      // Stops a running query over a connection of its own, also when the whole pool is busy.
      controlClient: CancelClient,
      pool: {
        options: pool.options,
        // With the callback the listener is on the connection before the pool returns. After an `await` the
        // server could already have ended it, and an error without a listener ends the process.
        connect: () =>
          new Promise((resolve, reject) => {
            pool.connect((error, client) => {
              if (client === undefined) reject(error ?? new Error('The pool gave no connection'));
              else resolve(new PooledConnection(client, connectionLost));
            });
          }),
        end: () => pool.end(),
      },
    }),
  });
}

/** Kysely rejects the cancellation when this connection breaks. Without a listener the event would end the process. */
class CancelClient extends Client {
  constructor(options: ClientConfig) {
    super(options);
    this.on('error', () => undefined);
  }
}

type Listener = (error: Error) => void;
type PoolClient = PostgresPoolClient & {
  on(event: 'error', listener: Listener): unknown;
  off(event: 'error', listener: Listener): unknown;
};

/**
 * One use of a pooled connection, from `connect` to `release`. A connection is lost when it breaks, when the
 * server ends it, or when a query gets no answer in time. A lost one is logged once, refuses every further
 * query at once and leaves the pool. `pg` itself ends the process when a connection breaks while it is in
 * use, and hands out one that stopped answering again.
 */
class PooledConnection implements PostgresPoolClient {
  readonly #client: PoolClient;
  readonly #onLost: (error: unknown) => void;
  #lost: { readonly error: unknown } | null = null;

  constructor(client: PoolClient, onLost: (error: unknown) => void) {
    this.#client = client;
    this.#onLost = onLost;
    client.on('error', this.#lose);
  }

  /** Kysely names the connection with it when it cancels a query. */
  get processID(): number | undefined {
    return this.#client.processID;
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
    this.#client.release(destroy || this.#lost !== null);
    this.#client.off('error', this.#lose);
  }

  async #run<Row>(sql: string, parameters: readonly unknown[]): Promise<PostgresQueryResult<Row>> {
    if (this.#lost === null) {
      try {
        return await this.#client.query<Row>(sql, parameters);
      } catch (error) {
        if (isAnswer(error)) throw error;
        this.#lose(error);
      }
    }
    // The server rolls back by itself when a connection ends. A failed rollback would make Kysely report
    // that failure and not the error that ended the transaction.
    if (sql === 'rollback') return { command: 'ROLLBACK', rowCount: 0, rows: [] };
    throw this.#lost?.error;
  }

  readonly #lose = (error: unknown): void => {
    if (this.#lost !== null) return;
    this.#lost = { error };
    this.#onLost(error);
  };
}

/** The server refused the query and still serves the connection. After a FATAL error it closes it. */
function isAnswer(error: unknown): boolean {
  return error instanceof DatabaseError && error.severity !== 'FATAL' && error.severity !== 'PANIC';
}
