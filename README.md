# node-template

A template for the backend of a product: an HTTP API in TypeScript on Node.js. `template/` is a tokenized app and `scripts/new-repo.py` fills in a product name, a slug and the modules. The app follows the rules of `node-kanon` in [codysseydev/codyssey-skills](https://github.com/codysseydev/codyssey-skills).

## The app

- Vertical slices in modules: one folder per use case, one handler per slice. Other modules reach a module through its `index.ts` only.
- `src/app.ts` wires the app by hand through `buildApp(config)`. There is no container.
- Node runs the TypeScript source. There is no build step.
- One sample slice, `src/modules/health/get-status/`, serves `GET /api/health/status`, the report that the sample page of [nextjs-template](https://github.com/codysseydev/nextjs-template) reads.
- Every guard row of `node-kanon` runs in `test/architectureRules.test.ts`, with empty allowlists.

## Stack

Versions are in `template/package.json`.

| Area       | Choice                                                    |
| ---------- | --------------------------------------------------------- |
| Runtime    | Node 26, ES modules, pnpm 12                              |
| Language   | TypeScript 7, erasable syntax only                        |
| HTTP       | Fastify 5, `@fastify/cors`                                |
| Database   | PostgreSQL 18, Kysely with `pg`, the migrator of Kysely   |
| Validation | Zod                                                       |
| Checks     | tsc, Oxlint with type-aware rules, Prettier, knip, Vitest |

## Requirements

- To make a repository: Python 3.9 or newer, standard library only, and Git 2.28 or newer with `user.name` and `user.email` set.
- To work in the repository it makes: Node 26, pnpm and Docker. Its own `README.md` has the setup.

## Make a repository

```
git clone https://github.com/codysseydev/node-template.git
cd node-template
python3 scripts/new-repo.py --name "Sample Product" --slug sample-product \
    --pitch "One line." --target ../sample-product --modules Orders,session-packs
```

The target must be missing or empty, and outside this repository. The script copies only files that Git tracks, so a new file in the template needs `git add` first. It fills the tokens, refuses to finish when a token is left, runs `git init` and makes the first commit. Exit code 2 means bad input, a leftover token, a template that is not in a Git clone or lacks a tracked file, or a path in the target that another process made first. A run that fails removes the files and folders it made. Files at other paths stay. Then follow the `README.md` of the new repository.

| Flag        | Meaning                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `--name`    | Product name. The limits of the pitch, and no quote, dollar sign or ampersand |
| `--slug`    | Lowercase letters, digits and single hyphens, at most 50 characters. Names the package and the Compose projects, so it cannot be the name of a dependency |
| `--pitch`   | One line of plain text. Markdown characters such as `*` and `_` are refused, because Prettier would rewrite them |
| `--target`  | Directory to create                                                                                              |
| `--modules` | Comma-separated names, `Orders` or `session-packs`. Each gets a folder in `src/modules/` with a README to replace. A technical layer such as `services` or `common` is refused (NISO-001) |
| `--date`    | `YYYY-MM-DD`, default today                                                                                      |
| `--no-git`  | Skip `git init` and the first commit                                                                             |

Tokens: `{{PRODUCT_NAME}}`, `{{PRODUCT_SLUG}}`, `{{PRODUCT_PITCH}}` and `{{DATE}}`, and in `module-template/` also `{{MODULE}}`. They may stand in file names. Keep the name and the pitch out of TypeScript files: a quote or a long line breaks a check.

## Skill copies

`template/.claude/skills/` holds byte-for-byte copies of `node-kanon`, `kanon-pr-audit`, `node-kanon-audit`, `core-kanon` and `typescript-kanon` from one pinned commit of codyssey-skills. `scripts/skills-manifest.json` records the commit, the folder list and a hash per file.

```
python3 scripts/sync-skills.py                      # restore the copies from the pinned commit
python3 scripts/sync-skills.py --check              # offline: exit 1 and list every drifted, missing or extra file
python3 scripts/sync-skills.py --update --ref <sha> # move the pin and rewrite copies and manifest
```

The folder list is written by hand because `playbooks/scripts/stack-sets.json` has no `node` entry at the pinned commit. After a change of the pin, copy the `ts` blocks of `node-kanon/references/guard-rows.md` into `template/test/architectureRules.test.ts`, in order and with an empty line between them. `tests/test_skills_drift.py` fails until the two match.

## Test the template

```
python3 -m unittest discover -s tests
NODE_TEMPLATE_GATES=1 python3 -m unittest tests.test_gates -v
```

The first command needs neither Node nor Docker. It fetches the pinned commit of codyssey-skills once, into `.cache/`, and skips that comparison when the network is not there. Set `KANON_SKILLS_DIR` to a checkout to avoid the fetch. The second generates a product with two modules, runs every step of its `.factory/recipe.yml` and checks that the guard test reports a planted import across modules. It needs Node 26, pnpm, Docker and the network.

The recipe runs Node on the host and PostgreSQL in Docker. `docker-compose.factory.yml` publishes the database on a free port of 127.0.0.1 that Docker picks, so a stack of another product does not clash with it. The Compose project is `<slug>-factory`, as in [laravel-template](https://github.com/codysseydev/laravel-template) and [symfony-template](https://github.com/codysseydev/symfony-template). Two worktrees of one product share it, and the `down` step of one run removes the database of the other, so run the recipe of a product in one worktree at a time.

No check builds `template/Dockerfile`. It was built by hand on macOS on 2027-01-01: the image of a sample product started, applied the migration and answered on `/api/health/status` with and without a database. Repeat this after a change to the file.

## Not tested yet

- The GitHub workflows in `template/.github/workflows/` have never run.
- The database pool is tested with a restart of PostgreSQL and with frozen connections, but not with a failover to another server, TLS or PgBouncer.
- The checks have run on macOS only.

## Change a dependency

Generate a product, change the version there, run `pnpm install` and copy `package.json` (with its token) and `pnpm-lock.yaml` back into `template/`. Do not run pnpm inside `template/`.

## License

This repository is under the MIT license, see `LICENSE`. The skill copies in `template/.claude/skills/` come from codyssey-skills, which has the same license and copyright holder.

A repository made with `new-repo.py` does not have to include this license or its copyright notice. The script does not copy `LICENSE` into it, and the `package.json` there has no `license` field. Choose a license for your product yourself.
