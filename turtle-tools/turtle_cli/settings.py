"""Upstream gnome-control-center snapshots for turtle-settings/.

turtle-settings/ is a thin gnome-control-center fork kept in this repo. Its
history starts at a plain upstream snapshot, so there is no shared history
with gnome-control-center to merge from. Instead, the branch
vendor/gnome-control-center holds untouched upstream snapshots under
turtle-settings/, one commit per upstream version. Merging that branch into
a Turtle branch is a normal three-way merge: git compares the old and new
upstream snapshots against Turtle's changes.

`./turtle settings vendor <tag>` adds the next snapshot. It writes git
objects and moves one branch only: no checkout, worktree, or index is touched.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import List, Optional

from .config import TurtleError, info, ok, source_dir, step, work_dir

UPSTREAM_URL = "https://gitlab.gnome.org/GNOME/gnome-control-center.git"
VENDOR_BRANCH = "vendor/gnome-control-center"
PREFIX = "turtle-settings"
# Upstream submodules. Turtle fetches gvc with turtle-settings/subprojects/gvc.wrap.
DROP_PATHS = [".gitmodules", "subprojects/gvc"]


def _git(repo: Path, *args: str, env: Optional[dict] = None, input: Optional[bytes] = None) -> str:
    res = subprocess.run(
        ["git", "-C", str(repo), *args],
        input=input, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env={**os.environ, **(env or {})}, check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"git {' '.join(args)} failed:\n{res.stderr.decode(errors='replace').strip()}")
    return res.stdout.decode().strip()


def _try_git(repo: Path, *args: str) -> Optional[str]:
    res = subprocess.run(["git", "-C", str(repo), *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False)
    return res.stdout.decode().strip() if res.returncode == 0 else None


def _branch_tip(repo: Path, branch: str) -> str:
    tip = _try_git(repo, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}^{{commit}}")
    if tip:
        return tip
    remote = _try_git(repo, "rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{branch}^{{commit}}")
    if remote:
        _git(repo, "branch", "--track", branch, f"origin/{branch}")
        return remote
    raise TurtleError(
        f"no branch '{branch}' here or on origin (run 'git fetch origin' first; "
        f"see the turtle-settings upstream guide)")


def cmd_vendor(ref: str, branch: str, src_override: Optional[str]) -> None:
    repo = source_dir(src_override)
    old_tip = _branch_tip(repo, branch)
    if _git(repo, "ls-tree", "--name-only", old_tip) != PREFIX:
        raise TurtleError(f"{branch} must contain only {PREFIX}/ (found other paths at {old_tip[:9]})")

    scratch = Path(tempfile.mkdtemp(prefix="settings-vendor-", dir=work_dir()))
    try:
        # A depth-1 fetch keeps this quick, but it must not happen in the main
        # repo: that would make it a shallow repository. Copy the objects over.
        _git(scratch, "init", "-q")
        step(f"fetching gnome-control-center {info(ref)}")
        fetched = None
        for spec in (f"refs/tags/{ref}", f"refs/heads/{ref}", ref):
            if _try_git(scratch, "fetch", "-q", "--depth=1", UPSTREAM_URL, spec) is not None:
                fetched = _git(scratch, "rev-parse", "FETCH_HEAD^{commit}")
                break
        if not fetched:
            raise TurtleError(f"gnome-control-center has no tag or branch '{ref}'")
        upstream_tree = _git(scratch, "rev-parse", f"{fetched}^{{tree}}")
        gvc = _try_git(scratch, "rev-parse", "--verify", "--quiet", f"{fetched}:subprojects/gvc")
        author = _git(scratch, "log", "-1", "--format=%an%x00%ae%x00%ad", "--date=raw", fetched).split("\0")

        objects = _git(scratch, "rev-list", "--objects", upstream_tree) + "\n"
        pack = subprocess.run(["git", "-C", str(scratch), "pack-objects", "--stdout"],
                              input=objects.encode(), stdout=subprocess.PIPE, check=True).stdout
        _git(repo, "index-pack", "--stdin", input=pack)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)

    # Drop the upstream submodules in a throwaway index, then nest the tree
    # under turtle-settings/.
    fd, index = tempfile.mkstemp(prefix="settings-vendor-index-", dir=work_dir())
    os.close(fd)
    os.unlink(index)
    try:
        env = {"GIT_INDEX_FILE": index}
        _git(repo, "read-tree", upstream_tree, env=env)
        _git(repo, "update-index", "--force-remove", *DROP_PATHS, env=env)
        tree = _git(repo, "write-tree", env=env)
    finally:
        if os.path.exists(index):
            os.unlink(index)
    root = _git(repo, "mktree", input=f"040000 tree {tree}\t{PREFIX}\n".encode())

    if root == _git(repo, "rev-parse", f"{old_tip}^{{tree}}"):
        print(ok(f"{branch} already has gnome-control-center {ref}; nothing to do"))
        return

    message = (
        f"turtle-settings: gnome-control-center {ref} (upstream snapshot)\n\n"
        f"Untouched upstream {UPSTREAM_URL} {ref} ({fetched}),\n"
        f"made by './turtle settings vendor {ref}'. Upstream submodules\n"
        f"({', '.join(DROP_PATHS)}) are left out; Turtle fetches gvc with\n"
        f"turtle-settings/subprojects/gvc.wrap.\n"
    )
    commit_env = {"GIT_AUTHOR_NAME": author[0], "GIT_AUTHOR_EMAIL": author[1], "GIT_AUTHOR_DATE": author[2]}
    commit = _git(repo, "commit-tree", root, "-p", old_tip, env=commit_env, input=message.encode())
    _git(repo, "update-ref", "-m", f"turtle settings vendor {ref}", f"refs/heads/{branch}", commit, old_tip)

    print(ok(f"{branch}: {old_tip[:9]} -> {commit[:9]} (gnome-control-center {ref})"))
    if gvc:
        print(f"   upstream gvc is at {info(gvc)}: put it in {PREFIX}/subprojects/gvc.wrap (revision=)")
    print("   next: merge it into a Turtle branch, e.g.\n"
          f"     git switch -c turtle-settings-{ref} main && git merge {branch}\n"
          f"   then build and test, and push {branch} together with the merge")


def run(args: List[str], src: Optional[str]) -> None:
    import argparse

    sub, rest = (args[0], args[1:]) if args else ("help", [])
    if sub == "vendor":
        p = argparse.ArgumentParser(prog="./turtle settings vendor")
        p.add_argument("ref", help="gnome-control-center tag (e.g. 52.0) or branch")
        p.add_argument("--branch", default=VENDOR_BRANCH,
                       help=f"snapshot branch to extend (default {VENDOR_BRANCH}); use a scratch branch for a trial run")
        ns = p.parse_args(rest)
        cmd_vendor(ns.ref, ns.branch, src)
        return
    raise TurtleError("usage: ./turtle settings vendor <tag> [--branch NAME]", 2)
