export type StatusReport = {
  readonly app: string;
  readonly environment: string;
  readonly databaseReachable: boolean;
};

export type DatabaseProbe = {
  isReachable(): Promise<boolean>;
};

type AppIdentity = { readonly name: string; readonly environment: string };

export class GetStatusHandler {
  readonly #app: AppIdentity;
  readonly #database: DatabaseProbe;

  constructor(app: AppIdentity, database: DatabaseProbe) {
    this.#app = app;
    this.#database = database;
  }

  async handle(): Promise<StatusReport> {
    return {
      app: this.#app.name,
      environment: this.#app.environment,
      databaseReachable: await this.#database.isReachable(),
    };
  }
}
