"""Builds sample repositories from the real template and inspects them. Needs no Node and no Docker."""
import contextlib, importlib.util, io, json, os, re, subprocess, sys, tempfile, unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_settings  # turns off the background maintenance of Git

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
TOKEN_RE = re.compile(r"\{\{[A-Z][A-Z0-9_]*\}\}")
GIT_ENV = {
    "GIT_AUTHOR_NAME": "Test Author", "GIT_AUTHOR_EMAIL": "author@example.test",
    "GIT_COMMITTER_NAME": "Test Committer", "GIT_COMMITTER_EMAIL": "committer@example.test",
    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
}

spec = importlib.util.spec_from_file_location("new_repo", os.path.join(REPO, "scripts", "new-repo.py"))
new_repo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(new_repo)


def read(*parts):
    with open(os.path.join(*parts), encoding="utf-8") as f:
        return f.read()


def tracked_files(root):
    """Relative paths of the files in root, without the folders that new-repo.py never copies."""
    found = []
    for base, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if d not in new_repo.SKIP_NAMES and d != ".git"]
        found += [os.path.relpath(os.path.join(base, n), root) for n in names if n not in new_repo.SKIP_NAMES]
    return sorted(found)


class NewRepoTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.target = os.path.join(self.tmp.name, "sample-product")

    def run_main(self, *extra, name="Sample Product", slug="sample-product", pitch="One line.", date="2026-12-29", target=None):
        # The "=" form keeps a value that starts with a hyphen from being read as a flag.
        argv = [f"--name={name}", f"--slug={slug}", f"--pitch={pitch}", f"--date={date}", f"--target={target or self.target}", *extra]
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {**GIT_ENV, "HOME": self.tmp.name}), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = new_repo.main(argv)
        return code, out.getvalue(), err.getvalue()

    def build(self, *extra, **kwargs):
        code, out, err = self.run_main("--no-git", *extra, **kwargs)
        self.assertEqual((0, ""), (code, err))
        return out

    def assert_refused(self, part, *extra, **kwargs):
        code, _, err = self.run_main(*extra, **kwargs)
        self.assertEqual(2, code, err)
        self.assertIn(part, err)
        self.assertFalse(os.path.exists(self.target))

    def test_copies_every_template_file_and_leaves_no_token(self):
        out = self.build()
        self.assertIn("Modules: health\n", out)
        self.assertEqual(tracked_files(new_repo.TEMPLATE), tracked_files(self.target))
        for rel in tracked_files(self.target):
            self.assertIsNone(TOKEN_RE.search(rel + read(self.target, rel)), rel)

    def test_fills_the_name_slug_pitch_and_date(self):
        self.build(pitch="Says 'hi' and \"hi\" back.")
        self.assertEqual("sample-product", json.loads(read(self.target, "package.json"))["name"])
        self.assertIn("APP_NAME=sample-product\n", read(self.target, ".env.example"))
        readme = read(self.target, "README.md")
        self.assertIn("# Sample Product", readme)
        self.assertIn("Says 'hi' and \"hi\" back.", readme)
        self.assertIn("2026-12-29", readme)

    def test_a_product_gets_no_license(self):
        self.build()
        self.assertTrue(os.path.isfile(os.path.join(REPO, "LICENSE")))
        self.assertFalse(os.path.exists(os.path.join(self.target, "LICENSE")))
        package = json.loads(read(self.target, "package.json"))
        self.assertNotIn("license", package)
        self.assertIs(True, package["private"])

    def test_the_skills_are_copied_unchanged(self):
        self.build()
        skills = os.path.join(".claude", "skills")
        for name in tracked_files(os.path.join(new_repo.TEMPLATE, skills)):
            self.assertEqual(read(new_repo.TEMPLATE, skills, name), read(self.target, skills, name), name)

    def test_modules_are_scaffolded_without_a_public_api(self):
        out = self.build("--modules", "Orders, session-packs,APIKeys")
        self.assertIn("Modules: health, orders, session-packs, api-keys\n", out)
        modules = os.path.join(self.target, "src", "modules")
        self.assertEqual(["api-keys", "health", "orders", "session-packs"], sorted(os.listdir(modules)))
        # A module that nobody calls has no index.ts (NISO-007).
        self.assertEqual(["README.md"], tracked_files(os.path.join(modules, "session-packs")))
        self.assertTrue(read(modules, "session-packs", "README.md").startswith("# session-packs\n"))

    def test_refuses_bad_module_names(self):
        for raw in ("Session_Packs", "session packs", "2orders", "orders-", "or--ders", "ordersPacks", "orders,", "../orders",
                    "Common", "core", "services", "api", "Utils"):
            with self.subTest(raw):
                self.assert_refused("error: ", "--modules", raw)

    def test_refuses_the_sample_module_and_reserved_names(self):
        for raw in ("Health", "Shared", "config", "persistence", "app", "main", "tests"):
            with self.subTest(raw):
                self.assert_refused(repr(raw), "--modules", raw)

    def test_refuses_a_module_listed_twice(self):
        self.assert_refused("listed twice", "--modules", "SessionPacks,session-packs")

    def test_refuses_bad_input(self):
        for kwargs in ({"slug": "Sample"}, {"slug": "a--b"}, {"slug": "a-"}, {"slug": ""}, {"name": " "}, {"name": 'A "b"'},
                       {"name": "Bob's"}, {"name": "Two\nLines"}, {"pitch": "one\ntwo"}, {"date": "2026-13-01"}, {"date": "today"}):
            with self.subTest(kwargs):
                self.assert_refused("error: ", **kwargs)

    def test_refuses_a_slug_that_ends_with_a_newline_or_names_a_package_of_the_product(self):
        for slug in ("sample-product\n", "fastify", "zod", "vitest", "a" * 51):
            with self.subTest(slug):
                self.assert_refused("--slug", slug=slug)
        self.assert_refused("--date", date="2026-12-29\n")

    def test_refuses_text_that_markdown_reads_as_markup(self):
        for text in ("Book *any* coach", "Two  spaces", " Leading", "Trailing ", "A {{FOO}} token", "- a list", "1. a list",
                     "# a heading", "+ more", "snake_case", "`code`", "a\tb", "a\u00a0b", "One [link]", "A closing #"):
            with self.subTest(text):
                self.assert_refused("--pitch", pitch=text)
                self.assert_refused("--name", name=text)

    def test_accepts_ordinary_punctuation_in_the_pitch(self):
        self.build(pitch="Book a coach (or two) - it's 50% off, R&D & C# included: \"now\"!")

    def test_refuses_a_target_that_holds_files(self):
        os.makedirs(self.target)
        with open(os.path.join(self.target, "keep.txt"), "w", encoding="utf-8") as f:
            f.write("mine")
        code, _, err = self.run_main()
        self.assertEqual(2, code)
        self.assertIn("refusing to write", err)
        self.assertEqual(["keep.txt"], os.listdir(self.target))

    def test_fails_when_a_token_is_left(self):
        template = os.path.join(self.tmp.name, "template")
        os.makedirs(template)
        with open(os.path.join(template, "a.txt"), "w", encoding="utf-8") as f:
            f.write("{{UNKNOWN_TOKEN}}")
        with open(os.path.join(template, "package.json"), "w", encoding="utf-8") as f:
            f.write('{"dependencies": {}, "devDependencies": {}}')
        with mock.patch.object(new_repo, "TEMPLATE", template):
            code, _, err = self.run_main()
        self.assertEqual(2, code)
        self.assertIn("a.txt", err)
        self.assertFalse(os.path.exists(self.target), "a failed run leaves nothing that blocks the next one")

    def test_a_failed_commit_leaves_the_empty_target_as_it_was(self):
        os.makedirs(self.target)
        with mock.patch.object(new_repo, "run_git", side_effect=subprocess.CalledProcessError(128, "git")):
            with self.assertRaises(subprocess.CalledProcessError):
                self.run_main()
        self.assertEqual([], os.listdir(self.target))

    def test_git_sees_a_module_that_is_named_like_a_generated_folder(self):
        modules = "Coverage,dist,build,cache,docs,logs"
        code, _, err = self.run_main("--modules", modules)
        self.assertEqual(0, code, err)
        for module in modules.lower().split(","):
            path = os.path.join(self.target, "src", "modules", module, "persistence", "store.ts")
            os.makedirs(os.path.dirname(path))
            open(path, "w", encoding="utf-8").close()
        listed = subprocess.run(["git", "ls-files", "-o", "--exclude-standard", "src"], cwd=self.target, capture_output=True, text=True, check=True)
        self.assertEqual(sorted(f"src/modules/{m}/persistence/store.ts" for m in modules.lower().split(",")), sorted(listed.stdout.splitlines()))

    def test_makes_the_first_commit_on_main_with_every_file(self):
        code, _, err = self.run_main()
        self.assertEqual(0, code, err)

        def git(*args):
            return subprocess.run(["git", *args], cwd=self.target, capture_output=True, text=True, check=True).stdout
        self.assertEqual("main\n", git("branch", "--show-current"))
        self.assertEqual("Create the Sample Product backend repo from the Node.js template\n", git("log", "--format=%s"))
        self.assertEqual("", git("status", "--porcelain"))
        # A file that the template's own .gitignore hides would be missing from every product.
        self.assertEqual(tracked_files(new_repo.TEMPLATE), sorted(git("ls-files").splitlines()))


class TemplateTextTest(unittest.TestCase):
    """Rules about the text of the files that this repository owns. The skill copies are not its own."""

    def own_files(self):
        listed = subprocess.run(["git", "ls-files", "-co", "--exclude-standard"], cwd=REPO, capture_output=True, text=True, check=True)
        for rel in listed.stdout.splitlines():
            if "/.claude/skills/" not in rel and os.path.isfile(os.path.join(REPO, rel)):
                yield rel, read(REPO, rel)

    def test_no_em_dash_and_no_path_of_a_developer_machine(self):
        for rel, text in self.own_files():
            self.assertNotIn(chr(0x2014), text, rel)
            # Written in two parts, so this file does not match itself.
            self.assertIsNone(re.search("/Use" + "rs/|/private" + "/tmp/", text), rel)

    def test_no_env_file_is_in_the_template(self):
        self.assertEqual([".env.example"], [rel for rel in tracked_files(new_repo.TEMPLATE) if os.path.basename(rel).startswith(".env")])

    def test_package_json_routes_to_node_kanon(self):
        package = json.loads(read(new_repo.TEMPLATE, "package.json"))
        names = {**package["dependencies"], **package["devDependencies"]}
        self.assertFalse({"next", "@nestjs/core"} & set(names))

    def test_every_version_is_exact(self):
        package = json.loads(read(new_repo.TEMPLATE, "package.json"))
        for name, version in {**package["dependencies"], **package["devDependencies"]}.items():
            self.assertRegex(version, r"^\d+\.\d+\.\d+$", name)


if __name__ == "__main__":
    unittest.main()
