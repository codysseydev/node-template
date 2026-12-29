#!/usr/bin/env python3
"""Create a product backend repository from the Node.js template.

Usage: python3 scripts/new-repo.py --name "Sample Product" --slug sample-product \\
           --pitch "One line." --target <dir> [--modules Orders,session-packs] \\
           [--date YYYY-MM-DD] [--no-git]
Exit code: 2 on bad input or a leftover token, otherwise 0. A run that fails removes what it wrote."""
import argparse, datetime, json, os, re, shutil, subprocess, sys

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
# Never copied from the template or the module scaffold.
SKIP_NAMES = {"node_modules", "__pycache__", ".DS_Store"}
JSON_SUFFIXES = (".json", ".jsonc")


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


def copy_symlink(src, dest):
    if os.path.lexists(dest):
        os.remove(dest)
    os.symlink(os.readlink(src), dest)


def copy_tree(source, target, tokens):
    """Copy source into target, substituting tokens in names and text. Existing files are overwritten.

    Symlinks are copied as symlinks, never followed: os.walk lists a symlink to a directory in
    `dirs` without descending, and shutil.copy would follow a symlink to a file."""
    for root, dirs, files in os.walk(source, followlinks=False):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_NAMES)
        rel_root = os.path.relpath(root, source)
        dest_root = target if rel_root == "." else os.path.join(target, substitute(rel_root, tokens))
        os.makedirs(dest_root, exist_ok=True)
        for name in dirs:
            src = os.path.join(root, name)
            if os.path.islink(src):
                copy_symlink(src, os.path.join(dest_root, substitute(name, tokens)))
        for name in sorted(files):
            if name in SKIP_NAMES:
                continue
            src = os.path.join(root, name)
            dest = os.path.join(dest_root, substitute(name, tokens))
            if os.path.islink(src):
                copy_symlink(src, dest)
                continue
            if os.path.lexists(dest):
                os.remove(dest)
            try:
                with open(src, encoding="utf-8", newline="") as f:
                    text = f.read()
            except UnicodeDecodeError:
                shutil.copy2(src, dest)
                continue
            with open(dest, "w", encoding="utf-8", newline="") as f:
                f.write(substitute_file_text(name, text, tokens))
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
    with open(os.path.join(TEMPLATE, "package.json"), encoding="utf-8") as f:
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
    subprocess.run(["git", *args], cwd=target, check=True, stdout=subprocess.DEVNULL)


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
    target = os.path.abspath(args.target)
    if os.path.exists(target) and (not os.path.isdir(target) or os.listdir(target)):
        print(f"error: {target} exists and is not an empty directory; refusing to write into it", file=sys.stderr)
        return 2

    tokens = {"{{PRODUCT_NAME}}": args.name, "{{PRODUCT_SLUG}}": args.slug,
              "{{PRODUCT_PITCH}}": args.pitch, "{{DATE}}": args.date}
    existed = os.path.isdir(target)
    try:
        os.makedirs(target, exist_ok=True)
        copy_tree(TEMPLATE, target, tokens)
        for module in modules:
            copy_tree(MODULE_TEMPLATE, target, {**tokens, "{{MODULE}}": module})
        left = leftover_tokens(target)
        if left:
            raise InputError("unreplaced {{ tokens remain in: " + ", ".join(left))
        if not args.no_git:
            run_git(target, "init", "-b", "main")
            run_git(target, "add", "-A")
            run_git(target, "commit", "-m", f"Create the {args.name} backend repo from the Node.js template")
    except BaseException as e:
        # The target was missing or empty before, so everything in it comes from this run.
        shutil.rmtree(target, ignore_errors=True)
        if existed:
            os.makedirs(target, exist_ok=True)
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
