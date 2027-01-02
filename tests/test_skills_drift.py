"""The Kanon skill copies match the manifest and the pinned commit, and the guard test matches the guard rows.

The comparison with the source reads the commit from KANON_SKILLS_DIR, or without it from a shallow fetch into
.cache/codyssey-skills. It is skipped only when the source repository cannot be reached."""
import importlib.util, json, os, re, subprocess, sys, tempfile, unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_settings  # the Git environment of the test run

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SCRIPT = os.path.join(REPO, "scripts", "sync-skills.py")

spec = importlib.util.spec_from_file_location("sync_skills", SCRIPT)
sync_skills = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync_skills)


class SkillsDriftTest(unittest.TestCase):
    def test_the_node_set_is_shipped_without_tests(self):
        doc = sync_skills.load_manifest()
        self.assertEqual(["node-kanon", "kanon-pr-audit", "node-kanon-audit", "core-kanon", "typescript-kanon"], doc["skills"])
        self.assertEqual(set(doc["skills"]), {name.split("/")[0] for name in doc["files"]})
        for name in doc["files"]:
            self.assertFalse(name.endswith(".test.mjs") or "/fixtures/" in name, name)

    def test_the_copies_match_the_manifest_offline(self):
        with tempfile.TemporaryDirectory() as empty:
            env = {k: v for k, v in os.environ.items() if k != "KANON_SKILLS_DIR"}
            run = subprocess.run([sys.executable, SCRIPT, "--check"], capture_output=True, text=True, env={**env, "PATH": empty})
        self.assertEqual(0, run.returncode, run.stdout + run.stderr)

    def test_the_manifest_matches_the_source_at_the_pinned_commit(self):
        commit = sync_skills.load_manifest()["source"]["commit"]
        repo = os.environ.get("KANON_SKILLS_DIR") or sync_skills.CACHE
        if not os.environ.get("KANON_SKILLS_DIR") and not sync_skills.has_commit(repo, commit):
            try:
                sync_skills.fetch(commit)
            except subprocess.CalledProcessError:
                if subprocess.run(["git", "ls-remote", sync_skills.SOURCE_URL, "HEAD"], capture_output=True).returncode != 0:
                    self.skipTest(f"{sync_skills.SOURCE_URL} cannot be reached")
                raise
        self.assertTrue(sync_skills.has_commit(repo, commit), f"{repo} does not have the pinned commit {commit}")
        self.assertEqual([], sync_skills.source_problems(repo))

    def test_the_guard_test_holds_the_rows_of_node_kanon_in_order(self):
        with open(os.path.join(sync_skills.SKILLS, "node-kanon", "references", "guard-rows.md"), encoding="utf-8") as f:
            blocks = re.findall(r"^```ts\n(.*?)^```", f.read(), re.S | re.M)
        with open(os.path.join(REPO, "template", "test", "architectureRules.test.ts"), encoding="utf-8") as f:
            self.assertEqual("\n".join(blocks), f.read())


class SyncTest(unittest.TestCase):
    """Runs the script's functions against a fake source repository."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.src, self.skills, self.manifest = (os.path.join(tmp.name, n) for n in ("src", "skills", "manifest.json"))
        self.write(self.src, sync_skills.STACK_SETS, json.dumps({"exclude": {"dirs": ["fixtures"], "suffixes": [".test.mjs"]}}))
        self.write(self.src, "kanon/a/SKILL.md", "# A\r\n")
        self.write(self.src, "kanon/a/references/old.md", "old\n")
        self.write(self.src, "kanon/a/x.test.mjs", "test\n")
        self.write(self.src, "kanon/a/fixtures/f.md", "fixture\n")
        self.write(self.src, "kanon/b/SKILL.md", "not in the set\n")
        self.git("init", "--quiet")
        self.first = self.commit()
        with open(self.manifest, "w", encoding="utf-8") as f:
            json.dump({"source": {"repository": "o/r", "commit": ""}, "skills": ["a"], "files": {}}, f)
        self.assertEqual([], self.sync(self.first, update=True))

    def write(self, root, name, text):
        path = os.path.join(root, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(text)

    def git(self, *args, cwd=None):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false",
                               "-c", "core.autocrlf=false", *args], cwd=cwd or self.src, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, cwd=None):
        self.git("add", "-A", cwd=cwd)
        self.git("commit", "--quiet", "-m", "x", cwd=cwd)
        return self.git("rev-parse", "HEAD", cwd=cwd)

    def repository_of_a_hook(self):
        """Another repository, and the environment of a hook that Git runs in it. Returns its path, commit and environment."""
        other = os.path.join(self.tmp, "other")
        self.write(other, "mine.txt", "mine")
        self.git("init", "--quiet", cwd=other)
        return other, self.commit(other), mock.patch.dict(os.environ, {"GIT_DIR": os.path.join(other, ".git")})

    def sync(self, commit, update=False):
        return sync_skills.sync(self.src, commit, self.skills, self.manifest, update)

    def check(self):
        return sync_skills.check(self.skills, sync_skills.load_manifest(self.manifest))

    def test_copies_bytes_and_leaves_tests_and_other_skills_out(self):
        self.assertEqual(["a/SKILL.md", "a/references/old.md"], sync_skills.on_disk(self.skills))
        self.assertEqual(b"# A\r\n", sync_skills.read_bytes(os.path.join(self.skills, "a", "SKILL.md")))

    def test_reports_a_changed_a_missing_and_an_extra_file_and_restores_the_copies(self):
        self.write(self.skills, "a/SKILL.md", "edited")
        os.remove(os.path.join(self.skills, "a/references/old.md"))
        self.write(self.skills, "a/extra.md", "mine")
        self.assertEqual(["a/references/old.md: missing", "a/SKILL.md: differs from the manifest sha256",
                          "a/extra.md: in .claude/skills/ but not in the manifest"], self.check())
        self.assertEqual(["a/extra.md: in .claude/skills/ but not in the manifest"], self.sync(self.first))

    def test_an_update_follows_a_moved_file(self):
        os.remove(os.path.join(self.src, "kanon/a/references/old.md"))
        self.write(self.src, "kanon/a/references/new.md", "new\n")
        second = self.commit()
        self.assertNotEqual([], sync_skills.source_problems(self.src, {**sync_skills.load_manifest(self.manifest), "source": {"commit": second}}))
        self.assertEqual([], self.sync(second, update=True))
        self.assertEqual(["a/SKILL.md", "a/references/new.md"], sync_skills.on_disk(self.skills))
        self.assertEqual(second, sync_skills.load_manifest(self.manifest)["source"]["commit"])

    def test_a_fetch_inside_a_git_hook_leaves_the_repository_of_the_hook_alone(self):
        self.write(self.src, "kanon/a/SKILL.md", "# A, second commit\n")
        second = self.commit()
        other, _, hook = self.repository_of_a_hook()
        git_dir, cache = os.path.join(other, ".git"), os.path.join(self.tmp, "cache")
        before = {name: sync_skills.read_bytes(os.path.join(git_dir, name)) for name in sync_skills.on_disk(git_dir)}
        with hook, mock.patch.object(sync_skills, "CACHE", cache), mock.patch.object(sync_skills, "SOURCE_URL", self.src):
            self.assertEqual(second, sync_skills.fetch(second))
        after = {name: sync_skills.read_bytes(os.path.join(git_dir, name)) for name in sync_skills.on_disk(git_dir)}
        self.assertEqual([], sorted(set(after) - set(before)), "new in the repository of the hook")
        self.assertEqual(before, after)
        self.assertEqual(second, self.git("rev-parse", "FETCH_HEAD", cwd=cache))

    def test_has_commit_inside_a_git_hook_reads_the_given_repository(self):
        _, commit, hook = self.repository_of_a_hook()
        with hook:
            self.assertEqual((True, False), (sync_skills.has_commit(self.src, self.first), sync_skills.has_commit(self.src, commit)))

    def test_source_files_inside_a_git_hook_reads_the_given_repository(self):
        _, _, hook = self.repository_of_a_hook()
        with hook:
            self.assertEqual({"a/SKILL.md": b"# A\r\n", "a/references/old.md": b"old\n"}, sync_skills.source_files(self.src, self.first, ["a"]))


if __name__ == "__main__":
    unittest.main()
