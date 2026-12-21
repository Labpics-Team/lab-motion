"""Reuse source checks from the merge queue only when the push is covered."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_compose_inputs import includes_native
from source_transition import Transition, changed_paths, from_github, git_read


MAIN = "refs/heads/main"
QUEUE_REF = re.compile(r"gh-readonly-queue/main/pr-[1-9][0-9]*-([0-9a-f]{40})")
NATIVE = "Compose SDK compatibility / "
REQUIRED = {"CI", NATIVE + "inputs", NATIVE + "result"}
PLATFORMS = {NATIVE + "desktop-android", NATIVE + "apple"}
MAX_PUSH_COMMITS = 8


def _integer(value):
    return type(value) is int and value > 0


def _qualification(fetch, repo, sha, older):
    path = f"/repos/{repo}/actions"
    response = fetch(f"{path}/workflows/ci.yml/runs?event=merge_group&head_sha={sha}&per_page=2")
    if response["total_count"] != 1 or len(response["workflow_runs"]) != 1:
        return None
    run = response["workflow_runs"][0]
    branch = QUEUE_REF.fullmatch(run["head_branch"])
    if (run["event"] != "merge_group" or run["head_sha"] != sha or not branch
            or branch.group(1) not in older or run["path"] != ".github/workflows/ci.yml"
            or run["status"] != "completed" or run["conclusion"] != "success"
            or any(run[key]["full_name"] != repo for key in ("repository", "head_repository"))
            or not all(_integer(run[key]) for key in ("id", "run_attempt", "workflow_id"))):
        return None
    response = fetch(f"{path}/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")
    jobs = response["jobs"]
    if response["total_count"] != len(jobs):
        return None
    results = {}
    for job in jobs:
        name = job["name"]
        if name not in REQUIRED | PLATFORMS:
            continue
        if (name in results or job["status"] != "completed" or job["head_sha"] != sha
                or job["run_id"] != run["id"] or job["run_attempt"] != run["run_attempt"]):
            return None
        results[name] = job["conclusion"]
    if set(results) != REQUIRED | PLATFORMS or any(results[name] != "success" for name in REQUIRED):
        return None
    native = {results[name] for name in PLATFORMS}
    if native not in ({"success"}, {"skipped"}):
        return None
    return run["workflow_id"], native == {"success"}


def verified(root, env, fetch):
    try:
        if env["GITHUB_EVENT_NAME"] != "push" or env["GITHUB_REF"] != MAIN:
            return False
        event = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
        if event["ref"] != MAIN or event["forced"] is not False:
            return False
        transition = from_github(root, env)
        if not transition or transition.kind != "push":
            return False
        head, before = transition.after, transition.before
        commits = git_read(root, "rev-list", "--first-parent", f"--max-count={MAX_PUSH_COMMITS + 1}",
                           head).decode("ascii").splitlines()
        if not commits or commits[0] != head or before not in commits[1:]:
            return False
        commits = commits[:commits.index(before) + 1]
        repo = env["GITHUB_REPOSITORY"]
        final = _qualification(fetch, repo, head, commits[1:])
        if not final:
            return False
        if final[1] or not includes_native(changed_paths(root, transition)):
            return True

        # The final group checked the whole source, with Compose as the only
        # input-dependent exception. An earlier build is usable only if the
        # same Compose inputs reach the final checked tree.
        for index, sha in enumerate(commits[1:-1], 1):
            tree = git_read(root, "rev-parse", sha + "^{tree}").decode("ascii").strip()
            suffix = Transition("push", sha, head, tree, transition.after_tree)
            if includes_native(changed_paths(root, suffix)):
                continue
            if _qualification(fetch, repo, sha, commits[index + 1:]) == (final[0], True):
                return True
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        return False
    return False


def fetch_api(path):
    data = subprocess.check_output([
        "curl", "--proto", "=https", "-fsS", "--max-time", "8",
        "-H", "Accept: application/vnd.github+json",
        "-H", "Authorization: Bearer " + os.environ["GH_TOKEN"],
        os.environ["GITHUB_API_URL"] + path,
    ], stderr=subprocess.PIPE, timeout=10)
    return json.loads(data)


if __name__ == "__main__":
    if verified(os.environ.get("GITHUB_WORKSPACE", "."), os.environ, fetch_api):
        print("verified=true")
