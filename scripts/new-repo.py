#!/usr/bin/env python3
"""Create a product backend repository from the Node.js template.

Usage: python3 scripts/new-repo.py --name "Sample Product" --slug sample-product \\
           --pitch "One line." --target <dir> [--modules Orders,session-packs] \\
           [--date YYYY-MM-DD] [--no-git]
The target must be missing or empty, and outside this repository.
Only files that Git tracks are copied, so a new file in the template needs `git add` first.
Exit code: 0 when the repository is made, 2 on bad input, a leftover token, a template that is not in a Git clone or
lacks a tracked file, or a path in the target that another process made first, 1 when a git command or anything else
fails.
A run that fails removes the files it made, `.git` with all it holds, and the folders it made, also those above the
target. Ctrl-C does the same, but can leave `.git` when it arrives while Git starts. The removal goes by path, so a file
goes even when another process has changed or replaced it since. Other files stay, and so do the folders that hold them
and all that is behind a symlink which took the place of a folder. A run that is killed removes nothing."""
import argparse, contextlib, datetime, json, os, pathlib, re, shutil, signal, subprocess, sys, threading

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
TEMPLATE = os.path.join(REPO, "template")
MODULE_TEMPLATE = os.path.join(REPO, "module-template")

TOKEN_RE = re.compile(r"\{\{[A-Z][A-Z0-9_]*\}\}")
# Used with fullmatch: "$" also matches before a newline at the end.
SLUG_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
KEBAB_RE = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")
STUDLY_RE = re.compile(r"[A-Z][A-Za-z0-9]*")
# npm accepts longer names, but the slug is also part of container names.
MAX_SLUG = 50
BAD_NAME_CHARS = '"\'$&'
# The name and the pitch land in Markdown files. Prettier rewrites text that reads as markup, and then the
# format check of the new repository fails.
MARKDOWN_CHARS = "*_`\\[]{}<>|~"
MARKDOWN_START_RE = re.compile(r"[^\w\"'(]|\d+[.)](?: |$)")
# Compared after normalization to kebab-case.
SAMPLE_MODULE = "health"
# Folder and file names of the template that a module may not take, because imports would read the same.
REFUSED_MODULES = {"app", "config", "main", "modules", "persistence", "scripts", "shared", "src", "test", "tests"}
# A module is a business capability, not a technical layer and not a catch-all (NISO-001).
LAYER_MODULES = {"api", "common", "core", "helpers", "lib", "services", "util", "utils"}
JSON_SUFFIXES = (".json", ".jsonc")
# The variables of `git rev-parse --local-env-vars` that hold settings and not the place of a repository.
GIT_SETTINGS = {"GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"}


class InputError(Exception):
    pass


def substitute(text, tokens):
    for key, value in tokens.items():
        text = text.replace(key, value)
    return text


def substitute_file_text(name, text, tokens):
    """JSON files get JSON-escaped values, so a quote in the pitch cannot break them."""
    if not name.endswith(JSON_SUFFIXES):
        return substitute(text, tokens)
    escaped = {k: json.dumps(v, ensure_ascii=False)[1:-1] for k, v in tokens.items()}
    return substitute(text, escaped)


class Output:
    """The paths that one run made, so that a failed run removes these and no others."""

    def __init__(self):
        # Path -> the function that removes it, in the order in which the paths were made.
        self.made = {}

    def make(self, path, remove, create, *args):
        """Calls create(*args), which has to fail when path exists, and returns its result. The path is recorded first, so
        an interrupt in the middle leaves no file behind. A path that exists already belongs to another process: it is
        not recorded, and the run stops."""
        if not os.path.lexists(path):
            self.made[path] = remove
            try:
                return create(*args)
            except FileExistsError:
                del self.made[path]
        raise InputError(f"{path} exists already and is not from this run; refusing to write over it")

    def folder(self, path):
        # A symlink there now is not the folder that the run made, so make() refuses it.
        if path not in self.made or os.path.islink(path):
            self.make(path, os.rmdir, os.mkdir, path)

    def symlink(self, path, destination):
        self.make(path, os.remove, os.symlink, destination, path)

    def file(self, path, data):
        with self.make(path, os.remove, open, path, "xb") as f:
            f.write(data)

    def git_folder(self, path):
        """An empty `.git` for `git init`, which would take over a repository that is there. Git fills the folder, so it is
        removed with all it holds, but only after mkdir has shown that the folder is from this run."""
        self.make(path, os.rmdir, os.mkdir, path)
        self.made[path] = lambda made: shutil.rmtree(made, ignore_errors=True)

    def remove(self):
        """Removes the newest path first, so a folder comes after what the run put into it. rmdir keeps a folder that holds
        files of another process."""
        for path, remove in reversed(self.made.items()):
            folder = os.path.dirname(path)
            # The run made its paths below real folders. A symlink on the way now leads to files of another process.
            if os.path.realpath(folder) == folder:
                with contextlib.suppress(OSError):
                    remove(path)


@contextlib.contextmanager
def ctrl_c_ignored():
    """Python lets only the main thread change a signal handler, and only the main thread gets the KeyboardInterrupt."""
    handler = signal.getsignal(signal.SIGINT)
    # None is a handler that Python did not set and cannot restore.
    if handler is None or threading.current_thread() is not threading.main_thread():
        yield
        return
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        yield
    finally:
        signal.signal(signal.SIGINT, handler)


def git_environment():
    """The environment without the variables that point Git to another repository. Git sets them while it runs a hook."""
    listed = subprocess.run(["git", "rev-parse", "--local-env-vars"], check=True, stdout=subprocess.PIPE, text=True).stdout
    dropped = set(listed.split()) - GIT_SETTINGS
    return {key: value for key, value in os.environ.items() if key not in dropped}


def not_on_disk(path):
    return InputError(f"Git tracks {path}, but it is not on disk")


def tracked_files(source):
    """The paths below source that Git tracks, relative to source. A private file such as .env is not in this list."""
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=source, env=git_environment(), capture_output=True)
    paths = sorted({os.fsdecode(path) for path in listed.stdout.split(b"\0") if path})
    if listed.returncode != 0 or not paths:
        reason = listed.stderr.decode("utf-8", "replace")
        raise InputError(f"Git lists no files in {source}; run this script from a clone of the template repository\n{reason}".rstrip())
    for path in paths:
        if not os.path.lexists(os.path.join(source, path)):
            raise not_on_disk(os.path.join(source, path))
    return paths


def copy_tree(source, target, tokens, output):
    """Copy the files of source that Git tracks into target, as they are on disk, substituting tokens in names and text.
    Nothing is overwritten.

    A tracked symlink is copied as a symlink, never followed."""
    for path in tracked_files(source):
        src = os.path.join(source, path)
        *folders, name = substitute(path, tokens).split("/")
        dest_root = target
        for folder in folders:
            dest_root = os.path.join(dest_root, folder)
            # Called again for every file, so a folder that became a symlink stops the run.
            output.folder(dest_root)
        dest = os.path.join(dest_root, name)
        if os.path.islink(src):
            output.symlink(dest, os.readlink(src))
            continue
        with open(src, "rb") as f:
            data = f.read()
        with contextlib.suppress(UnicodeDecodeError):
            data = substitute_file_text(name, data.decode("utf-8"), tokens).encode("utf-8")
        output.file(dest, data)
        shutil.copymode(src, dest)


def leftover_tokens(target):
    found = []
    for root, dirs, files in os.walk(target, followlinks=False):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules")]
        for name in dirs + files:
            if TOKEN_RE.search(name):
                found.append(os.path.relpath(os.path.join(root, name), target))
        for name in files:
            path = os.path.join(root, name)
            if os.path.islink(path):
                continue
            try:
                with open(path, encoding="utf-8") as f:
                    if TOKEN_RE.search(f.read()):
                        found.append(os.path.relpath(path, target))
            except UnicodeDecodeError:
                pass
    return sorted(set(found))


def to_kebab(item):
    """Orders, SessionPacks, orders and session-packs all work. Anything else raises InputError."""
    if KEBAB_RE.fullmatch(item):
        return item
    if STUDLY_RE.fullmatch(item):
        words = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", "-", item)
        return words.lower()
    raise InputError(f"module name {item!r} must be StudlyCase (Orders, SessionPacks) or lowercase kebab-case (orders, session-packs), letters and digits only")


def parse_modules(raw):
    """Return the module names of the --modules value in kebab-case."""
    if not raw:
        return []
    seen = {}
    modules = []
    for item in (part.strip() for part in raw.split(",")):
        if not item:
            raise InputError("--modules has an empty name; check for a stray comma or space")
        kebab = to_kebab(item)
        if kebab == SAMPLE_MODULE:
            raise InputError(f"module name {item!r} is already in the template (src/modules/{SAMPLE_MODULE})")
        if kebab in REFUSED_MODULES:
            raise InputError(f"module name {item!r} becomes {kebab!r}, which is reserved for shared code")
        if kebab in LAYER_MODULES:
            raise InputError(f"module name {item!r} is a technical layer or a catch-all; name a business capability, such as orders (NISO-001)")
        if kebab in seen:
            raise InputError(f"module name {item!r} is listed twice: it becomes {kebab!r}, the same as {seen[kebab]!r}")
        seen[kebab] = item
        modules.append(kebab)
    return modules


def check_markdown_text(flag, text):
    if not text or " ".join(text.split()) != text or not text.isprintable():
        raise InputError(f"{flag} must be one line of text with single spaces between the words and none around them")
    if any(c in text for c in MARKDOWN_CHARS):
        raise InputError(f"{flag} must not contain any of {' '.join(MARKDOWN_CHARS)}, which Markdown reads as markup")
    if MARKDOWN_START_RE.match(text) or " #" in text:
        raise InputError(f"{flag} must not start like a Markdown list, quote or heading, or have a word that starts with #")


def template_packages():
    path = os.path.join(TEMPLATE, "package.json")
    if not os.path.lexists(path):
        raise not_on_disk(path)
    with open(path, encoding="utf-8") as f:
        package = json.load(f)
    return {**package["dependencies"], **package["devDependencies"]}


def validate(args):
    check_markdown_text("--name", args.name)
    if any(c in args.name for c in BAD_NAME_CHARS):
        raise InputError(f"--name must not contain any of {' '.join(BAD_NAME_CHARS)}")
    if not SLUG_RE.fullmatch(args.slug) or len(args.slug) > MAX_SLUG:
        raise InputError(f"--slug must be lowercase letters, digits and single hyphens, with a letter or digit at both ends and at most {MAX_SLUG} characters, for example sample-product")
    if args.slug in template_packages():
        raise InputError(f"--slug {args.slug!r} is the name of a package that the product installs, and a package cannot depend on its own name")
    check_markdown_text("--pitch", args.pitch)
    if not DATE_RE.fullmatch(args.date):
        raise InputError(f"--date must be YYYY-MM-DD, got {args.date!r}")
    try:
        datetime.date.fromisoformat(args.date)
    except ValueError:
        raise InputError(f"--date must be a real date in YYYY-MM-DD form, got {args.date!r}")
    return parse_modules(args.modules)


def run_git(target, *args):
    subprocess.run(["git", *args], cwd=target, env=git_environment(), check=True, stdout=subprocess.DEVNULL)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--name", required=True, help="product name, e.g. 'Sample Product'")
    ap.add_argument("--slug", required=True, help="product slug, e.g. sample-product")
    ap.add_argument("--pitch", required=True, help="one-line product pitch")
    ap.add_argument("--target", required=True, help="directory to create the repository in")
    ap.add_argument("--modules", help="comma-separated module names to scaffold, StudlyCase or kebab-case, e.g. Orders,session-packs")
    ap.add_argument("--date", default=datetime.date.today().isoformat(), help="YYYY-MM-DD, default today")
    ap.add_argument("--no-git", action="store_true", help="skip git init and the first commit")
    args = ap.parse_args(argv)

    try:
        modules = validate(args)
    except InputError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    target = os.path.realpath(args.target)
    folders = [target, *map(str, pathlib.Path(target).parents)]
    # samefile, because the same folder can be written in another letter case.
    if any(os.path.exists(folder) and os.path.samefile(folder, REPO) for folder in folders):
        print(f"error: {target} is inside the template repository; choose a directory outside of it", file=sys.stderr)
        return 2
    if os.path.exists(target) and (not os.path.isdir(target) or os.listdir(target)):
        print(f"error: {target} exists and is not an empty directory; refusing to write into it", file=sys.stderr)
        return 2

    tokens = {"{{PRODUCT_NAME}}": args.name, "{{PRODUCT_SLUG}}": args.slug,
              "{{PRODUCT_PITCH}}": args.pitch, "{{DATE}}": args.date}
    output = Output()
    try:
        for folder in reversed(folders):
            if not os.path.isdir(folder):
                output.folder(folder)
        copy_tree(TEMPLATE, target, tokens, output)
        for module in modules:
            copy_tree(MODULE_TEMPLATE, target, {**tokens, "{{MODULE}}": module}, output)
        left = leftover_tokens(target)
        if left:
            raise InputError("unreplaced {{ tokens remain in: " + ", ".join(left))
        if not args.no_git:
            output.git_folder(os.path.join(target, ".git"))
            run_git(target, "init", "-b", "main")
            # Without the ignore file of the user, which may list files of the template such as CLAUDE.md.
            run_git(target, "-c", f"core.excludesFile={os.devnull}", "add", "-A")
            run_git(target, "commit", "-m", f"Create the {args.name} backend repo from the Node.js template")
    except BaseException as e:
        # The target was empty before, but another process may have written into it since. So only what the run made goes.
        with ctrl_c_ignored():
            output.remove()
        if isinstance(e, InputError):
            print(f"error: {e}", file=sys.stderr)
            return 2
        raise

    print(f"Created {target}")
    print(f"Modules: {', '.join([SAMPLE_MODULE, *modules])}")
    print("Next: run the setup and check commands in .factory/recipe.yml")
    return 0


if __name__ == "__main__":
    sys.exit(main())
