# {{PRODUCT_NAME}} agent guide

{{PRODUCT_PITCH}}

Backend API in TypeScript on Node.js: Fastify, PostgreSQL, Kysely, Zod, Vitest. The layout is in `docs/ARCHITECTURE.md`.

- Product brain: decisions, glossary, brief and event model live in the `{{PRODUCT_SLUG}}-docs` brain vault. Read it before planning.

## Rules

The rules are the Kanon skills in `.claude/skills/`. Before writing code, read `node-kanon/SKILL.md`: its table says which rule file to read for which change. `core-kanon` and `typescript-kanon` are the layers below it. `kanon-pr-audit` checks a branch against all three and reads its mode from `.ai/kanon.yml`.

The skill folders are copies. Do not edit them here.

`test/architectureRules.test.ts` holds the guard rows of `node-kanon`. An exception is an allowlist entry with a reason beside the row. The pattern of a row stays as it is.

## Commands

`.factory/recipe.yml` is the gate source: `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm knip`, `pnpm test`. `README.md` says how to start the database that the tests need.

## Add a use case

1. Create `src/modules/<module>/<use-case>/` with the command or query, the handler, the schema, the entry file and `tests/`.
2. Declare the contracts that the handler needs beside it. Put the Kysely code in a `persistence/` folder.
3. A schema change is a new file in `src/persistence/migrations/`, named `<UTC time>-<what it does>.ts`, such as `20270131094500-create-orders.ts`. Never rename or edit a merged one.
4. Wire the handler and the route in `src/app.ts`. A domain error that a client may see gets a row in `DOMAIN_ERRORS`.
5. Test the endpoint over HTTP in `test/`, and the handler with fakes in its slice.
6. When another module has to call this one, add `src/modules/<module>/<module>.facade.ts` with a test in `tests/` beside it, and an `index.ts` that exports the facade. A module that nobody calls has neither (NISO-007).

Never use em dashes in code comments, docs or commit messages.
