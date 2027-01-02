"""Builds sample repositories from the real template and inspects them. Needs no Node and no Docker."""
import concurrent.futures, contextlib, errno, importlib.util, io, json, os, re, resource, shutil, signal, subprocess, sys, tempfile, unittest, warnings
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_settings  # the Git environment of the test run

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


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def everything_in(root):
    """Every path below root, .git included: the bytes of a file, None for a folder."""
    found = {}
    for base, dirs, names in os.walk(root):
        found.update((os.path.relpath(os.path.join(base, d), root), None) for d in dirs)
        for name in names:
            with open(os.path.join(base, name), "rb") as f:
                found[os.path.relpath(os.path.join(base, name), root)] = f.read()
    return found


def git(*args, cwd):
    """Without the ignore file of the user, which Git also reads from its default place."""
    return subprocess.run(["git", "-c", f"core.excludesFile={os.devnull}", *args], cwd=cwd, env={**os.environ, **GIT_ENV},
                          capture_output=True, text=True, check=True).stdout


def tracked_files(root):
    """Relative paths of the files below root that Git tracks, for a folder of the template."""
    return sorted(git("ls-files", "-z", cwd=root).split("\0")[:-1])


def files_in(root):
    """Relative paths of all files below root without .git, for a product: a file that does not belong there shows up."""
    return sorted(path for path, data in everything_in(root).items() if data is not None and path.split(os.sep)[0] != ".git")


class NewRepoTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.target = os.path.join(self.tmp.name, "sample-product")

    def run_main(self, *extra, name="Sample Product", slug="sample-product", pitch="One line.", date="2026-12-29", target=None, environment=None):
        # The "=" form keeps a value that starts with a hyphen from being read as a flag.
        argv = [f"--name={name}", f"--slug={slug}", f"--pitch={pitch}", f"--date={date}", f"--target={target or self.target}", *extra]
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {**GIT_ENV, "HOME": self.tmp.name, **(environment or {})}), \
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

    def git(self, *args, cwd=None):
        return git(*args, cwd=cwd or self.target)

    def failing_git(self, script=""):
        """The environment for a run whose commit fails: every commit runs a hook that ends with exit 1. The setting comes
        in variables, which have to reach Git like those of tests/git_settings.py."""
        hooks = os.path.join(self.tmp.name, "hooks")
        write(os.path.join(hooks, "pre-commit"), f"#!/bin/sh\n{script}\nexit 1\n")
        os.chmod(os.path.join(hooks, "pre-commit"), 0o755)
        return {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.hooksPath", "GIT_CONFIG_VALUE_0": hooks}

    def run_with_failing_commit(self, script="", **kwargs):
        with self.assertRaises(subprocess.CalledProcessError) as raised:
            self.run_main(environment=self.failing_git(script), **kwargs)
        self.assertIn("commit", raised.exception.cmd)

    def run_while_somebody_else(self, act, *extra):
        """A run during which somebody else takes a path that the run needs: act() is called after the check of the target
        and the copy of the template, before the modules are copied."""
        copy_tree = new_repo.copy_tree

        def copy_then_act(source, *rest):
            copy_tree(source, *rest)
            if source == new_repo.TEMPLATE:
                act()
        with mock.patch.object(new_repo, "copy_tree", copy_then_act):
            return self.run_main(*extra)

    def assert_stopped_at(self, path, run):
        code, _, err = run
        self.assertEqual(2, code, err)
        self.assertIn(f"error: {os.path.join(os.path.realpath(self.target), path)} exists already and is not from this run", err)

    def template(self, files):
        """Uses a folder with these files as the template. Like the real one, it is in a Git repository that tracks them."""
        clone = os.path.join(self.tmp.name, "clone")
        template = os.path.join(clone, "template")
        for path, text in {"package.json": '{"dependencies": {}, "devDependencies": {}}', **files}.items():
            write(os.path.join(template, path), text)
        git("init", "--quiet", cwd=clone)
        git("add", "-A", cwd=template)
        patch = mock.patch.object(new_repo, "TEMPLATE", template)
        patch.start()
        self.addCleanup(patch.stop)
        return template

    def small_template(self):
        """A template with a file in the root, one in a folder, one that is not text and a symlink."""
        template = self.template({"src/a.txt": "{{PRODUCT_NAME}}"})
        with open(os.path.join(template, "src", "logo.bin"), "wb") as f:
            f.write(b"\xff\x00")
        os.symlink("package.json", os.path.join(template, "link"))
        git("add", "-A", cwd=template)
        return template

    def interrupted_run(self, line):
        """Runs the script and raises KeyboardInterrupt before the given line that it executes, counted from the first line
        of main. Returns False when the run ended before that line. The lines after a refusal do not count: they are the
        cleanup, which ignores Ctrl-C and has its own test."""
        seen, refused = 0, False

        def trace(frame, event, detail):
            nonlocal seen, refused
            if frame.f_code.co_filename != new_repo.__file__:
                return None
            if event == "exception" and detail[0] is new_repo.InputError:
                refused = True
            if event == "line" and not refused:
                seen += 1
                if seen == line:
                    raise KeyboardInterrupt
            return trace
        previous = sys.gettrace()
        # git_environment makes no file, and its loop has a line for every variable of the machine.
        with warnings.catch_warnings(), mock.patch.object(new_repo, "git_environment", lambda: dict(os.environ)):
            # An interrupt right after open() leaves the closing of the file to Python.
            warnings.simplefilter("ignore", ResourceWarning)
            sys.settrace(trace)
            try:
                self.run_main("--no-git", target=os.path.join(self.target, "new", "product"))
            except KeyboardInterrupt:
                return True
            finally:
                sys.settrace(previous)
        return False

    def test_copies_every_template_file_and_leaves_no_token(self):
        out = self.build()
        self.assertIn("Modules: health\n", out)
        self.assertEqual(tracked_files(new_repo.TEMPLATE), files_in(self.target))
        for rel in files_in(self.target):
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
        self.assertEqual(["README.md"], files_in(os.path.join(modules, "session-packs")))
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
        self.template({"a.txt": "{{UNKNOWN_TOKEN}}"})
        code, _, err = self.run_main()
        self.assertEqual(2, code)
        self.assertIn("a.txt", err)
        self.assertFalse(os.path.exists(self.target), "a failed run leaves nothing that blocks the next one")

    def test_a_failed_run_empties_the_target_that_was_there_and_keeps_the_folder(self):
        os.makedirs(self.target)
        before = os.stat(self.target).st_ino
        self.run_with_failing_commit()
        self.assertEqual([], os.listdir(self.target))
        self.assertEqual(before, os.stat(self.target).st_ino, "the folder was removed and made again")

    def test_a_failed_run_empties_the_folder_behind_a_symlink(self):
        folder = os.path.join(self.tmp.name, "folder")
        os.makedirs(folder)
        os.symlink(folder, self.target)
        self.run_with_failing_commit()
        self.assertEqual([], os.listdir(folder))
        self.assertTrue(os.path.islink(self.target))

    def test_a_failed_run_removes_the_parent_folders_it_made_and_no_other(self):
        there = os.path.join(self.tmp.name, "there")
        os.makedirs(there)
        self.run_with_failing_commit(target=os.path.join(there, "new", "deeper", "product"))
        self.assertEqual([], os.listdir(there))

    def test_a_failed_run_keeps_the_files_of_somebody_else(self):
        self.run_with_failing_commit("echo mine > keep.txt; echo mine > src/keep.txt")
        self.assertEqual({"keep.txt": b"mine\n", "src": None, os.path.join("src", "keep.txt"): b"mine\n"}, everything_in(self.target))

    def test_a_failed_run_keeps_the_files_behind_a_symlink_that_replaced_a_folder_of_the_run(self):
        outside, modules = os.path.join(self.tmp.name, "outside"), os.path.join("src", "modules")
        for name in tracked_files(os.path.join(new_repo.TEMPLATE, modules)):
            write(os.path.join(outside, name), "mine")
        before = everything_in(outside)
        self.assertNotEqual({}, before)
        self.run_with_failing_commit(f"mv {modules} '{self.tmp.name}/moved'; ln -s '{outside}' {modules}")
        self.assertEqual(before, everything_in(outside))

    def test_a_failed_run_removes_a_half_written_file(self):
        limits = resource.getrlimit(resource.RLIMIT_FSIZE)
        self.addCleanup(resource.setrlimit, resource.RLIMIT_FSIZE, limits)
        # Stands in for a full disk: the write of a file fails after its first 100 bytes.
        resource.setrlimit(resource.RLIMIT_FSIZE, (100, limits[1]))
        with self.assertRaises(OSError) as raised:
            self.run_main("--no-git")
        self.assertEqual(errno.EFBIG, raised.exception.errno)
        self.assertFalse(os.path.exists(self.target))

    def test_ctrl_c_during_the_cleanup_does_not_stop_it(self):
        self.addCleanup(signal.signal, signal.SIGINT, signal.signal(signal.SIGINT, signal.default_int_handler))
        rmdir = os.rmdir

        def rmdir_after_ctrl_c(*args, **kwargs):
            signal.raise_signal(signal.SIGINT)
            rmdir(*args, **kwargs)
        with mock.patch.object(os, "rmdir", rmdir_after_ctrl_c), contextlib.suppress(KeyboardInterrupt, subprocess.CalledProcessError):
            self.run_main(environment=self.failing_git())
        self.assertFalse(os.path.exists(self.target))
        self.assertIs(signal.default_int_handler, signal.getsignal(signal.SIGINT))

    def test_a_failed_run_outside_the_main_thread_leaves_nothing(self):
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            error = pool.submit(self.run_main, environment=self.failing_git()).exception()
        self.assertFalse(os.path.exists(self.target))
        self.assertIsInstance(error, subprocess.CalledProcessError)

    def test_an_interrupt_before_any_line_leaves_nothing_of_the_run(self):
        os.makedirs(self.target)
        self.small_template()
        self.assertFalse(self.interrupted_run(0))
        complete = everything_in(self.target)
        shutil.rmtree(os.path.join(self.target, "new"))
        line = 1
        while self.interrupted_run(line):
            left = everything_in(self.target)
            # After its last check the run is complete, and an interrupt does not take the repository away again.
            self.assertIn(left, ({}, complete), f"line {line}")
            if left:
                shutil.rmtree(os.path.join(self.target, "new"))
            line += 1
        self.assertGreater(line, 100)

    def test_an_interrupt_before_any_line_keeps_the_file_of_somebody_else(self):
        src = os.path.join(self.target, "new", "product", "src")
        os.makedirs(os.path.dirname(src))
        make_folder = os.mkdir
        appeared = []

        def mkdir(path, *args, **kwargs):
            make_folder(path, *args, **kwargs)
            if os.path.realpath(path) == os.path.realpath(src):
                write(os.path.join(src, "a.txt"), "mine")
                appeared.append(path)
        self.small_template()
        with mock.patch.object(os, "mkdir", mkdir):
            line = 1
            while self.interrupted_run(line):
                self.assertEqual({"src": None, os.path.join("src", "a.txt"): b"mine"} if appeared else {},
                                 everything_in(os.path.dirname(src)), f"line {line}")
                if appeared:
                    shutil.rmtree(src)
                    appeared.clear()
                line += 1
        self.assertGreater(line, 100)
        self.assertEqual("mine", read(src, "a.txt"))

    def test_does_not_overwrite_or_delete_a_file_that_appears_during_the_run(self):
        orders = os.path.join("src", "modules", "orders")
        readme = os.path.join(orders, "README.md")
        run = self.run_while_somebody_else(lambda: write(os.path.join(self.target, readme), "mine"), "--modules", "orders")
        self.assertEqual("mine", read(self.target, readme))
        self.assertEqual([readme], files_in(self.target))
        self.assert_stopped_at(orders, run)

    def test_does_not_overwrite_or_delete_a_file_that_appears_at_the_moment_of_the_write(self):
        mine = os.path.join(os.path.realpath(self.tmp.name), "sample-product", "package.json")

        def late_open(path, *args, **kwargs):
            if os.path.realpath(path) == mine and not os.path.exists(mine):
                write(mine, "mine")
            return open(path, *args, **kwargs)
        with mock.patch.object(new_repo, "open", late_open, create=True):
            run = self.run_main("--no-git")
        self.assertEqual("mine", read(mine))
        self.assertEqual(["package.json"], os.listdir(self.target))
        self.assert_stopped_at("package.json", run)

    def test_does_not_use_or_delete_a_git_folder_that_appears_during_the_run(self):
        run = self.run_while_somebody_else(lambda: write(os.path.join(self.target, ".git", "keep.txt"), "mine"))
        self.assertEqual(["keep.txt"], os.listdir(os.path.join(self.target, ".git")))
        self.assertEqual([".git"], os.listdir(self.target))
        self.assert_stopped_at(".git", run)

    def test_an_interrupt_keeps_a_git_folder_that_appears_at_the_same_moment(self):
        mine, git_dir = os.path.join(self.tmp.name, "mine"), os.path.join(os.path.realpath(self.tmp.name), "sample-product", ".git")
        write(os.path.join(mine, "keep.txt"), "mine")

        def interrupted(call):
            """Somebody else makes .git and Ctrl-C follows, just when the run makes .git with os.mkdir or with `git init`."""
            def act(first, *args, **kwargs):
                if first in (git_dir, ["git", "init", "-b", "main"]):
                    os.rename(mine, git_dir)
                    raise KeyboardInterrupt
                return call(first, *args, **kwargs)
            return act
        with mock.patch.object(os, "mkdir", interrupted(os.mkdir)), mock.patch.object(subprocess, "run", interrupted(subprocess.run)), \
                self.assertRaises(KeyboardInterrupt):
            self.run_main()
        self.assertEqual({".git": None, os.path.join(".git", "keep.txt"): b"mine"}, everything_in(self.target))

    def test_does_not_write_through_a_symlink_that_replaces_a_folder_of_the_run(self):
        outside, modules = os.path.join(self.tmp.name, "outside"), os.path.join("src", "modules")
        os.makedirs(outside)
        link = os.path.join(self.target, modules)

        def replace():
            os.rename(link, os.path.join(self.tmp.name, "moved"))
            os.symlink(outside, link)
        run = self.run_while_somebody_else(replace, "--modules", "orders")
        self.assertEqual({}, everything_in(outside))
        self.assertTrue(os.path.islink(link))
        self.assert_stopped_at(modules, run)

    def test_does_not_write_through_a_symlink_that_replaces_a_folder_higher_up(self):
        self.template({"src/deep/a.txt": "a", "src/deep/b.txt": "b"})
        outside, src = os.path.join(self.tmp.name, "outside"), os.path.join(self.target, "src")
        os.makedirs(os.path.join(outside, "deep"))
        copymode = shutil.copymode

        def copymode_then_replace(source, dest):
            copymode(source, dest)
            if source.endswith("a.txt"):
                os.rename(src, os.path.join(self.tmp.name, "moved"))
                os.symlink(outside, src)
        with mock.patch.object(shutil, "copymode", copymode_then_replace):
            run = self.run_main()
        self.assertEqual({"deep": None}, everything_in(outside))
        self.assert_stopped_at("src", run)

    def test_does_not_write_through_a_symlink_that_appears_during_the_run(self):
        outside = os.path.join(self.tmp.name, "outside")
        os.makedirs(outside)
        orders = os.path.join("src", "modules", "orders")
        link = os.path.join(self.target, orders)
        run = self.run_while_somebody_else(lambda: os.symlink(outside, link), "--modules", "orders")
        self.assertEqual([], os.listdir(outside))
        self.assertTrue(os.path.islink(link))
        self.assert_stopped_at(orders, run)

    def template_repository(self):
        """A copy stands in for this repository, so a run that is not refused writes into the copy."""
        repo = os.path.join(self.tmp.name, "repo")
        os.makedirs(os.path.join(repo, "template"))
        patch = mock.patch.object(new_repo, "REPO", repo)
        patch.start()
        self.addCleanup(patch.stop)
        return repo

    def assert_refused_inside(self, repo, target):
        code, _, err = self.run_main("--no-git", target=target)
        self.assertEqual(2, code, err)
        self.assertIn("inside the template repository", err)
        self.assertEqual({"template": None}, everything_in(repo))

    def test_refuses_a_target_inside_this_repository(self):
        repo = self.template_repository()
        self.assert_refused_inside(repo, os.path.join(repo, "template", "src", "product"))

    def test_refuses_a_target_inside_this_repository_behind_a_symlink(self):
        repo = self.template_repository()
        link = os.path.join(self.tmp.name, "link")
        os.symlink(os.path.join(repo, "template"), link)
        self.assert_refused_inside(repo, os.path.join(link, "product"))

    def test_accepts_a_target_next_to_this_repository_whose_name_starts_the_same(self):
        self.build(target=self.template_repository() + "-product")

    def test_the_first_commit_ignores_the_ignore_file_of_the_user(self):
        config, ignore = (os.path.join(self.tmp.name, name) for name in ("user.gitconfig", "user.gitignore"))
        write(config, f"[core]\n\texcludesFile = {ignore}\n")
        write(ignore, ".claude/\n.factory/\nCLAUDE.md\n")
        code, _, err = self.run_main(environment={"GIT_CONFIG_GLOBAL": config})
        self.assertEqual(0, code, err)
        self.assertEqual(tracked_files(new_repo.TEMPLATE), sorted(self.git("ls-files").splitlines()))

    def test_private_files_in_the_template_are_not_copied(self):
        template = self.template({"src/a.txt": "a"})
        for path in (".claude/settings.local.json", ".env", ".npmrc", "src/server.key"):
            write(os.path.join(template, path), "private")
        code, _, err = self.run_main()
        self.assertEqual(0, code, err)
        self.assertEqual(["package.json", "src/a.txt"], files_in(self.target))
        self.assertEqual("package.json\nsrc/a.txt\n", self.git("ls-files"))

    def test_a_template_without_tracked_files_is_refused(self):
        """A downloaded archive has no repository of its own. Git may still find one in a folder above it."""
        outer = os.path.join(self.tmp.name, "outer")
        template = os.path.join(outer, "template")
        write(os.path.join(template, "package.json"), '{"dependencies": {}, "devDependencies": {}}')
        # The folder for temporary files can itself be in a repository, so Git stops looking here. It answers in English.
        environment = {"GIT_CEILING_DIRECTORIES": os.path.realpath(self.tmp.name), "LC_ALL": "C"}
        message = f"error: Git lists no files in {template}; run this script from a clone of the template repository\n"
        with mock.patch.object(new_repo, "TEMPLATE", template):
            self.assert_refused(message + "fatal: not a git repository", environment=environment)
            git("init", "--quiet", cwd=outer)
            self.assert_refused(message, environment=environment)

    def test_a_tracked_file_that_is_not_on_disk_is_refused(self):
        template = self.template({"src/a.txt": "a", "src/b.txt": "b"})
        for path in ("src/b.txt", "package.json"):
            with self.subTest(path):
                os.remove(os.path.join(template, path))
                self.assert_refused(f"error: Git tracks {os.path.join(template, path)}, but it is not on disk\n")

    def test_an_edit_that_is_not_committed_is_copied(self):
        write(os.path.join(self.template({"a.txt": "old"}), "a.txt"), "new")
        self.build()
        self.assertEqual("new", read(self.target, "a.txt"))

    def test_a_product_ignores_the_local_settings_of_claude_code(self):
        self.run_main()
        settings = ".claude/settings.local.json"
        # check-ignore ends with exit code 1, and git() raises, when no rule matches.
        self.assertEqual(f"{settings}\n", self.git("check-ignore", settings))

    def test_a_run_inside_a_git_hook_leaves_the_repository_of_the_hook_alone(self):
        pointers = {"GIT_DIR": ".git", "GIT_WORK_TREE": "", "GIT_INDEX_FILE": ".git/index",
                    "GIT_OBJECT_DIRECTORY": ".git/objects", "GIT_COMMON_DIR": ".git"}
        for name, path in pointers.items():
            with self.subTest(name):
                other, target = (os.path.join(self.tmp.name, f"{folder}-{name}") for folder in ("other", "product"))
                write(os.path.join(other, "mine.txt"), "mine")
                self.git("init", "--quiet", "-b", "main", cwd=other)
                self.git("add", "-A", cwd=other)
                self.git("commit", "--quiet", "-m", "Mine", cwd=other)
                before = everything_in(other)
                try:
                    self.run_main(target=target, environment={name: os.path.join(other, path)})
                finally:
                    after = everything_in(other)
                    self.assertEqual([], sorted(p for p in before.keys() | after.keys() if before.get(p, 0) != after.get(p, 0)),
                                     "changed in the other repository")
                self.assertEqual("", self.git("status", "--porcelain", cwd=target))
                self.assertEqual(tracked_files(new_repo.TEMPLATE), sorted(self.git("ls-tree", "-r", "--name-only", "HEAD", cwd=target).splitlines()))
                self.assertEqual("Test Author <author@example.test>\n", self.git("log", "--format=%an <%ae>", cwd=target))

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
        self.assertEqual("main\n", self.git("branch", "--show-current"))
        self.assertEqual("Create the Sample Product backend repo from the Node.js template\n", self.git("log", "--format=%s"))
        self.assertEqual("", self.git("status", "--porcelain"))
        # A file that the template's own .gitignore hides would be missing from every product.
        self.assertEqual(tracked_files(new_repo.TEMPLATE), sorted(self.git("ls-files").splitlines()))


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
