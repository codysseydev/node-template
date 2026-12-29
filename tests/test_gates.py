"""Gate run: generate a sample product, run every step of its .factory/recipe.yml in order, and plant a rule violation.

Needs Node 26, pnpm, Docker and the network, and takes about a minute, so it only runs when NODE_TEMPLATE_GATES=1:
    NODE_TEMPLATE_GATES=1 python3 -m unittest tests.test_gates -v"""
import os, re, subprocess, sys, tempfile, time, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_settings  # turns off the background maintenance of Git

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SCRIPT = os.path.join(REPO, "scripts", "new-repo.py")
STEP_TIMEOUT = 1800
# The recipe has to set these itself, so a value in the caller's shell cannot hide a missing one.
STRIPPED_ENV = ("TEST_DATABASE_URL", "DATABASE_URL", "NODE_OPTIONS", "NODE_TEMPLATE_GATES", "GIT_DIR", "GIT_WORK_TREE")


def parse_recipe(path):
    """Reads the restricted recipe shape: sections, `- name:` lines and one-line `run:` lines.
    Returns a list of (section, name, command) in file order."""
    steps, section, name = [], None, None
    with open(path, encoding="utf-8") as f:
        for number, line in enumerate(f.read().splitlines(), 1):
            if not line.strip() or line.lstrip().startswith("#") or line == "version: 1":
                continue
            if m := re.fullmatch(r"(setup|checks|teardown):(?: \[\])?", line):
                section = m.group(1)
            elif m := re.fullmatch(r"  - name: (.+)", line):
                name = m.group(1).strip()
            elif m := re.fullmatch(r"    run: (.+)", line):
                steps.append((section, name, m.group(1).strip()))
            else:
                raise ValueError(f"{path}:{number}: not in the recipe shape: {line!r}")
    return steps


class RecipeShapeTest(unittest.TestCase):
    """Always runs."""

    def test_the_recipe_of_a_product_has_every_check(self):
        steps = parse_recipe(os.path.join(REPO, "template", ".factory", "recipe.yml"))
        self.assertEqual([("setup", "install"), ("setup", "services"), ("checks", "typecheck"), ("checks", "lint"),
                          ("checks", "format"), ("checks", "knip"), ("checks", "test"), ("teardown", "down")],
                         [(section, name) for section, name, _ in steps])

    def test_only_the_gates_step_of_the_root_recipe_starts_the_gate_run(self):
        steps = {name: command for _, name, command in parse_recipe(os.path.join(REPO, ".factory", "recipe.yml"))}
        self.assertEqual(["gates"], [name for name, command in steps.items() if "NODE_TEMPLATE_GATES=1" in command])


@unittest.skipUnless(os.environ.get("NODE_TEMPLATE_GATES") == "1", "set NODE_TEMPLATE_GATES=1 to run the gate run")
class GateRunTest(unittest.TestCase):
    # The slug names the Compose project, so it carries the process id: two runs on one machine do not share it.
    SLUG = f"node-template-gates-{os.getpid()}"
    # Longer than the line width of Prettier and with an apostrophe: either one breaks a pitch in a TypeScript string.
    PITCH = "The gate run's sample pitch, long enough to pass one hundred columns if it ever lands in a TypeScript string."

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = os.path.join(tmp.name, self.SLUG)
        self.env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
        made = self.run_command([sys.executable, SCRIPT, "--name", "Sample Product", "--slug", self.SLUG, "--pitch", self.PITCH,
                                 "--target", self.repo, "--no-git", "--modules", "Orders,SessionPacks"], cwd=REPO)
        self.assertEqual(0, made.returncode, made.stdout)

    def run_command(self, command, cwd=None):
        return subprocess.run(command, shell=isinstance(command, str), cwd=cwd or self.repo, env=self.env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=STEP_TIMEOUT)

    def write(self, rel, text):
        path = os.path.join(self.repo, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)

    def test_every_recipe_step_passes_and_a_planted_import_fails(self):
        steps = parse_recipe(os.path.join(self.repo, ".factory", "recipe.yml"))
        lockfile = os.path.join(self.repo, "pnpm-lock.yaml")
        with open(lockfile, encoding="utf-8") as f:
            before = f.read()
        try:
            for section, name, command in steps:
                if section == "teardown":
                    continue
                start = time.time()
                run = self.run_command(command)
                print(f"{section}/{name}: exit {run.returncode} in {time.time() - start:.1f}s", flush=True)
                self.assertEqual(0, run.returncode, f"{command}\n{run.stdout[-4000:]}")
            with open(lockfile, encoding="utf-8") as f:
                self.assertEqual(before, f.read(), "the recipe changed pnpm-lock.yaml")

            # A slice of one module that reaches into a slice of another one, past its index.ts.
            self.write("src/modules/session-packs/price/price.ts", "export const price = 1;\n")
            self.write("src/modules/orders/place-order/total.ts",
                       "import { price } from '../../session-packs/price/price.ts';\n\nexport const total = price;\n")
            guard = self.run_command("pnpm exec vitest run test/architectureRules.test.ts")
            print(f"planted import: exit {guard.returncode}")
            self.assertNotEqual(0, guard.returncode)
            self.assertIn("NISO-002 src/modules/orders/place-order/total.ts:1", guard.stdout)
            self.assertIn("1 failed", guard.stdout)
        finally:
            for section, name, command in steps:
                if section == "teardown":
                    print(f"{section}/{name}: exit {self.run_command(command).returncode}")


if __name__ == "__main__":
    unittest.main()
