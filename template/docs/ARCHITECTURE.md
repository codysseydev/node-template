# Architecture

One Node.js process serves the HTTP API. Features are vertical slices in modules. `src/app.ts` builds the app with plain constructor calls, and there is no container.

## Folders

| Path                                | Holds                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| `src/main.ts`                       | The start file: reads the config, builds the app, listens, drains on SIGTERM                  |
| `src/app.ts`                        | The composition root: `buildApp(config)` creates every adapter, handler and route             |
| `src/config/`                       | The typed config. The only place that reads `process.env`                                     |
| `src/modules/<module>/<use-case>/`  | One use case: handler, entry file, schema, contracts, tests                                   |
| `src/modules/<module>/index.ts`     | What other modules may call: the facades                                                      |
| `src/modules/<module>/contracts.ts` | The events, errors and types that other modules name. Added when the first one exists         |
| `src/shared/`                       | Infrastructure that knows no module: the HTTP edge, the error body, input parsing, the logger |
| `src/persistence/`                  | The connection pool, the migration runner and `migrations/`                                   |
| `scripts/migrate.ts`                | Applies the migrations                                                                        |
| `test/`                             | Tests of the whole app, the guard test and test helpers                                       |

## The path of a request

1. Fastify reads the request within the size and time limits that `src/shared/http-app.ts` sets.
2. The route in `src/app.ts` calls the entry class of the slice, for example `GetStatusHttp`.
3. The entry class parses the input with `parseInput` and a Zod schema, and calls one handler.
4. The handler works through contracts. A class in a `persistence/` folder implements them with Kysely.
5. A mapper builds the response, field by field.

A thrown error becomes a response in one place, `src/shared/error-response.ts`:

| Error                                                    | Status                 | Body                     |
| -------------------------------------------------------- | ---------------------- | ------------------------ |
| Input that fails its schema                              | 422                    | `message` and `errors`   |
| A missing body, or one that is not JSON                  | 400                    | `message`                |
| A domain error listed in `DOMAIN_ERRORS`                 | the status in the list | the message of the error |
| A request that Fastify refuses, such as an unknown route | 4xx                    | `message`                |
| Anything else                                            | 500, logged once       | a fixed `message`        |

## Database

The app opens a pool on the first query, so it starts without a database, and the health endpoint then reports `database_reachable: false`. Every connection and query has a time limit from the config.

Migrations are TypeScript files in `src/persistence/migrations/` with an `up` function. Kysely records each one in the database and applies them in the order of their names. There is no `down`: a mistake is repaired by the next migration.

A module with tables declares their types in its own `persistence/` folder, and `src/app.ts` adds them to `Tables`.

## Browser access

One origin, `FRONTEND_ORIGIN`, may call the API with cookies. There is no authentication yet: add it before the first endpoint that belongs to a user.
