# Architecture

One Node.js process serves the HTTP API. Features are vertical slices in modules. `src/app.ts` builds the app with plain constructor calls, and there is no container.

## Folders

| Path                                | Holds                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| `src/main.ts`                       | The start file: reads the config, builds the app, listens, drains on SIGTERM                  |
| `src/app.ts`                        | The composition root: `buildApp(config)` creates every adapter, handler and route             |
| `src/config/`                       | The typed config. The only place that reads `process.env`                                     |
| `src/modules/<module>/<use-case>/`  | One use case: handler, entry file, schema, contracts, tests                                   |
| `src/modules/<module>/index.ts`     | What other modules may call: the facades. Added with the first call                           |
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

`DATABASE_QUERY_TIMEOUT_MS` is the limit of the server. The client waits one second longer, so the server stops a slow query itself and the connection stays usable.

A connection that breaks, that the server ends or that gives no answer in time leaves the pool, and one line in the log says so. Each lost connection fails at most one request or transaction, and the process keeps running when PostgreSQL restarts. When the callback of a transaction throws, the caller gets that error, also when the connection is gone. An unused connection is closed after 10 seconds. After a silent loss of the network, all dead connections are therefore gone after 11 seconds plus `DATABASE_QUERY_TIMEOUT_MS`, which is 16 seconds with the values of `.env.example`.

The code is `PooledConnection` in `src/persistence/database.ts`. It is not tested with the streams of Kysely: they need the package `pg-cursor`, which this app does not install. A query parameter that `pg` cannot serialize, such as an object that contains itself, never reaches the server: the query fails, and the healthy connection is replaced and logged as lost.

Migrations are TypeScript files in `src/persistence/migrations/` with an `up` function. Kysely records each one in the database and applies the missing ones in the order of their names. A name starts with the UTC time at which the file was made, so two branches do not take the same number. A migration that merges after a newer one is still applied (`allowUnorderedMigrations`). On a fresh database it runs before the newer one, so a migration that needs another branch waits until that one is merged. There is no `down`: a mistake is repaired by the next migration.

A module with tables declares their types in its own `persistence/` folder, and `src/app.ts` adds them to `Tables`.

## Browser access

One origin, `FRONTEND_ORIGIN`, may call the API with cookies. There is no authentication yet: add it before the first endpoint that belongs to a user.

Authentication with a cookie needs all of these, because the browser sends the cookie on requests that another site starts:

- The session cookie is `HttpOnly`, `Secure` and `SameSite=Lax`, or `SameSite=None` when the frontend is on another site.
- A request that changes something is checked against CSRF before its handler runs. The CORS headers do not do this: they keep another site from reading the answer, but a plain form post still arrives and runs. Refuse a POST, PUT, PATCH or DELETE whose `Origin` header is not `FRONTEND_ORIGIN`, or require a token that the frontend reads from a cookie and sends back in a header.
- The frontend made from the Next.js template expects the token form: it reads the cookie `XSRF-TOKEN`, sends the header `X-XSRF-TOKEN` and treats status 419 as a CSRF failure.
- A GET or HEAD request changes nothing.
- Record the choice in `docs/decisions/`.
