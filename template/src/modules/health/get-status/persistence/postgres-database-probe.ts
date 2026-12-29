import { sql, type Kysely } from 'kysely';
import { describeError } from '../../../../shared/describe-error.ts';
import type { Logger } from '../../../../shared/logger.ts';
import type { DatabaseProbe } from '../get-status.handler.ts';

export class PostgresDatabaseProbe<Tables> implements DatabaseProbe {
  readonly #database: Kysely<Tables>;
  readonly #logger: Logger;

  constructor(database: Kysely<Tables>, logger: Logger) {
    this.#database = database;
    this.#logger = logger;
  }

  async isReachable(): Promise<boolean> {
    try {
      await sql`select 1`.execute(this.#database);
      return true;
    } catch (error) {
      // The answer is the failure itself: the report says that the database is not reachable.
      this.#logger.warn('The database is not reachable', { error: describeError(error) });
      return false;
    }
  }
}
