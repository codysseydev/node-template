# Factory project file: node-template

Holds the specifics of node-template for the factory playbook in codysseydev/codyssey-skills (`playbooks/factory.md`). A PR that changes a check command or the local setup updates this file in the same change.

## Checks

The gates are the checks in `.factory/recipe.yml`: `unit` (`tests.test_new_repo`), `drift` (`tests.test_skills_drift`) and `gates` (`tests.test_gates`, with `NODE_TEMPLATE_GATES=1`). Together they run every test file in `tests/`. A new test file has to be added to one of them, because each check names its file. This repository is a template and not an app, so nothing runs at the root besides the recipe.

The `gates` check generates a product with `--modules Orders,SessionPacks` in a temp directory, runs every step of that product's own recipe (`install`, `services`, `typecheck`, `lint`, `format`, `knip`, `test`, `down`) and expects the guard test to fail on a planted import across modules.

A skipped test also exits 0, so read the output: no check should report skipped tests. Without `NODE_TEMPLATE_GATES=1` the gate run is skipped, and `drift` skips its comparison with the source when codysseydev/codyssey-skills cannot be reached.

## Review

Review the diff of `template/`, `module-template/`, `scripts/` and `tests/` with `kanon-pr-audit`. `node-kanon` is the rulebook for code under `template/`. A generated product must pass its own recipe, so a change to `template/` or `module-template/` is confirmed by the `gates` check, not by `unit` and `drift` alone. `template/.factory/recipe.yml` is the recipe that every generated product gets. It is not the recipe of this repository.

The files in `template/.claude/skills/` are copies and are never edited by hand: review the upstream change, not the copy. `scripts/skills-manifest.json` names the pinned commit of codysseydev/codyssey-skills. A rule change goes upstream first and comes back by moving the pin:

1. `python3 scripts/sync-skills.py --update --ref <sha>` rewrites the copies and the manifest. Pin only a commit that is on `main` of codyssey-skills.
2. Copy the `ts` blocks of `template/.claude/skills/node-kanon/references/guard-rows.md` into `template/test/architectureRules.test.ts`, in order and with an empty line between them. The `drift` check fails until the two match.

## Scaffolding

`python3 scripts/new-repo.py --name <name> --slug <slug> --pitch <line> --target <dir> [--modules A,B] [--date YYYY-MM-DD] [--no-git]` builds a product repository. Use it to try a change of the template by hand. The target must be missing or empty, and it belongs outside this repository. After a change of a dependency, run `pnpm install` in a generated product and copy `package.json` (with its token) and `pnpm-lock.yaml` back into `template/`. There is no implementer agent.

## Local setup

No dependency install. Do not run pnpm inside `template/`. What each check needs:

- `unit`: Python 3.9 or newer (standard library only) and Git 2.28 or newer.
- `drift`: the same, and the pinned commit of codyssey-skills. It reads the commit from the checkout that `KANON_SKILLS_DIR` names, or else fetches it once into `.cache/` (gitignored), so a fresh clone needs the network.
- `gates`: Node 26, pnpm, Docker with Compose, and the network for the packages and the `postgres:18` image.

## Cleanup

The recipe has no teardown step. The `gates` check removes its temp directory and its Compose project when it ends, also when a step fails. A run that is killed halfway leaves both behind. To find and remove the project:

1. `docker compose ls -a --filter name=node-template-gates-` lists the projects.
2. `docker compose -p <project> down -v --remove-orphans` removes one with its network and volumes. First make sure that no gate run is in progress in another worktree, because its project is in the same list.

`.cache/` is gitignored and may stay.

## Notes

The Compose project of a gate run is `node-template-gates-<process id>-factory`. The name differs per run, so two runs on one machine do not clash, and no other template repository uses it. PostgreSQL is published on a free port of 127.0.0.1 that Docker picks.

No check builds `template/Dockerfile` or runs the workflows in `template/.github/workflows/`. After a change to the Dockerfile, generate a product, build its image and call `/api/health/status` by hand.

The README holds the flag and token reference.

## Post-merge

After a merge, the archive run reads the deploy check on the merge commit and looks for new Sentry issues. This repository has neither: it is not deployed and reports to no Sentry project.

- Deploy check: none
- Sentry: none
