# {{PRODUCT_NAME}}

{{PRODUCT_PITCH}}

This is the backend of {{PRODUCT_NAME}}: an HTTP API in TypeScript on Node.js, with Fastify, PostgreSQL and Kysely.

## Requirements

- Node 26. `.nvmrc` holds the major, and `package.json` stops the install on another one.
- pnpm. `packageManager` in `package.json` names the exact version, and pnpm switches to it.
- Docker, for PostgreSQL.

## Setup

```bash
cp .env.example .env          # local values, ready to use
pnpm install
docker compose up -d --wait   # PostgreSQL on 127.0.0.1:5432
pnpm migrate                  # reads .env
pnpm dev                      # http://localhost:8000
curl http://localhost:8000/api/health/status
```

`.env.example` lists every variable. All of them are required: the app does not start when one is missing or malformed, and the error names it. When port 5432 is taken, start the database with `FORWARD_DB_PORT=5433 docker compose up -d --wait` and change the port in both URLs of `.env`.

## Checks

```bash
pnpm typecheck   # tsc
pnpm lint        # Oxlint with type-aware rules
pnpm format      # prettier --check
pnpm knip        # unused files, exports and packages
pnpm test        # Vitest, the guard test included
```

The tests need a PostgreSQL server at `TEST_DATABASE_URL`, which they read from `.env`. Each test file that needs a database creates its own and drops it afterwards. When the server cannot be reached the tests fail.

`.factory/recipe.yml` lists the checks every change must pass and starts its own database for them. Its Compose project is `{{PRODUCT_SLUG}}-factory`. Two worktrees share it, and the `down` step of one removes the database of the other, so run the recipe in one worktree at a time. `.github/workflows/` runs the same checks on pull requests to `main`, and `pnpm audit` for production dependencies.

## Run it in production

There is no build step: Node runs the TypeScript source (NTOOL-004). The start command is

```bash
node --disable-sigusr1 --disable-proto=delete src/main.ts
```

Run `node` itself as the main process and not `pnpm start`, so that SIGTERM reaches it. On SIGTERM the app finishes the open requests, closes its connections and exits with 0, or exits with 1 after `SHUTDOWN_DEADLINE_MS`. The `Dockerfile` does this. In a container set `HOST=0.0.0.0`.

Run `node scripts/migrate.ts` with the same environment before a new version starts.

## Where things live

- Layout and the path of a request: `docs/ARCHITECTURE.md`
- Decisions about this codebase: `docs/decisions/`
- Coding rules: the Kanon skills in `.claude/skills/`, starting with `node-kanon`

## Health endpoint

`GET /api/health/status` answers 200 with `{"data":{"app":"...","environment":"...","database_reachable":true}}`. `database_reachable` is `false` when the database does not answer.

Generated on {{DATE}}.
