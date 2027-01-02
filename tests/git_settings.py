"""The Git environment of the test run. Imported by every test module that starts Git.

Git sets GIT_DIR and similar variables while it runs a hook. Tests that start inside a hook would follow them and commit
in the repository of the hook, so the variables that point Git to a repository are dropped here.

`git commit` and `git fetch` start maintenance in the background. It still writes into the repository when a test
deletes the folder, and the deletion fails with "Directory not empty". So maintenance is off.

Both reach the Git processes of the test run only; the Git configuration of the machine stays as it is."""
import os, subprocess

_listed = subprocess.run(["git", "rev-parse", "--local-env-vars"], check=True, stdout=subprocess.PIPE, text=True).stdout
# These two hold settings and not the place of a repository.
for _name in set(_listed.split()) - {"GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"}:
    os.environ.pop(_name, None)

_count = int(os.environ.get("GIT_CONFIG_COUNT") or 0)
os.environ[f"GIT_CONFIG_KEY_{_count}"] = "maintenance.auto"
os.environ[f"GIT_CONFIG_VALUE_{_count}"] = "false"
os.environ["GIT_CONFIG_COUNT"] = str(_count + 1)
