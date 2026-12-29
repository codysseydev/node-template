import type { FastifyInstance } from 'fastify';
import type { Config } from './config/config.ts';
import { GetStatusHandler } from './modules/health/get-status/get-status.handler.ts';
import { GetStatusHttp } from './modules/health/get-status/get-status.http.ts';
import { PostgresDatabaseProbe } from './modules/health/get-status/persistence/postgres-database-probe.ts';
import { openDatabase } from './persistence/database.ts';
import type { DomainErrorStatus } from './shared/error-response.ts';
import { createHttpApp } from './shared/http-app.ts';
import { JsonLogger, type Logger } from './shared/logger.ts';

/** The tables of every module. A module with tables adds its own type here: `OrdersTables & BillingTables`. */
type Tables = Record<never, never>;

/** The domain errors that a client may see, each with its status (NHTTP-008). */
const DOMAIN_ERRORS: readonly DomainErrorStatus[] = [];

export type App = {
  readonly http: FastifyInstance;
  /** Finishes the requests in progress, then closes the connections. */
  close(): Promise<void>;
};

type Replacements = { readonly logger?: Logger };

export async function buildApp(config: Config, replacements: Replacements = {}): Promise<App> {
  const logger = replacements.logger ?? new JsonLogger();
  const database = openDatabase<Tables>(config.database, logger);

  const http = await createHttpApp({ ...config.http, domainErrors: DOMAIN_ERRORS, logger });

  const databaseProbe = new PostgresDatabaseProbe(database, logger);
  const getStatusHttp = new GetStatusHttp(new GetStatusHandler(config.app, databaseProbe));
  http.get('/api/health/status', () => getStatusHttp.respond());

  return {
    http,
    async close() {
      await http.close();
      await database.destroy();
    },
  };
}
