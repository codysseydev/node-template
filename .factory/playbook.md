# Factory project file: node-template

Holds the specifics of node-template for the factory playbook in codysseydev/codyssey-skills (`playbooks/factory.md`). A PR that changes a check command or the local setup updates this file in the same change.

## Checks

The gates are the checks in `.factory/recipe.yml`: `unit` (`python3 -m unittest discover -s tests`, which skips the gate run), `drift` (`python3 scripts/sync-skills.py --check`, offline) and `gates` (`NODE_TEMPLATE_GATES=1 python3 -m unittest tests.test_gates -v`). This repository is a template and not an app, so nothing runs at the root besides the recipe. The `gates` check generates a product with `--modules Orders,SessionPacks` in a temp directory, runs every step of that product's own recipe (`install`, `services`, `typecheck`, `lint`, `format`, `knip`, `test`, `down`) and expects the guard test to fail on a planted import across modules.

## Review

Review the diff of `template/`, `module-template/`, `scripts/` and `tests/` with `kanon-pr-audit`. `node-kanon` is the rulebook for code under `template/`. The files in `template/.claude/skills/` are copies: review the upstream change, not the copy.

## Scaffolding

`python3 scripts/new-repo.py --name <name> --slug <slug> --pitch <line> --target <dir> [--modules A,B] [--date YYYY-MM-DD] [--no-git]` builds a product repository. Use it to try a change of the template by hand.

## Local setup

Needs Python 3 (standard library only), and for `gates` Node 26, pnpm, Docker and the network. Do not run pnpm inside `template/`.

## Cleanup

The `gates` check removes its temp directory and its Compose project, whose name starts with `node-template-gates-`. `.cache/` is gitignored and may stay.
