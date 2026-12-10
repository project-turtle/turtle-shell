"""Configuration, paths, manifest loading, and terminal formatting for ./turtle."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional


class TurtleError(Exception):
    def __init__(self, message: str, code: int = 1):
        super().__init__(message)
        self.code = code


def repo_root() -> Path:
    """The checkout this ./turtle script lives in (may be a worktree)."""
    env = os.environ.get("TURTLE_ROOT")
    if env:
        return Path(env).resolve()
    return Path(__file__).resolve().parents[2]


_STATE_ROOT: Optional[Path] = None


def state_root() -> Path:
    """The main checkout, which owns the shared _work/, ref/ and .turtle.local.json.

    Every worktree shares one VM pool, so ./turtle run from a worktree uses
    the main checkout's state instead of an empty one of its own.
    """
    global _STATE_ROOT
    if _STATE_ROOT is None:
        root = repo_root()
        res = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
        )
        common = Path(res.stdout.strip()) if res.returncode == 0 and res.stdout.strip() else None
        _STATE_ROOT = common.parent if common and common.name == ".git" else root
    return _STATE_ROOT


def source_dir(override: Optional[str] = None) -> Path:
    """Resolve the turtle-shell checkout root (supports worktrees via --src or TURTLE_SRC)."""
    if override:
        p = Path(override).expanduser().resolve()
        if not (p / "meson.build").is_file():
            raise TurtleError(f"--src {p} does not look like a turtle-shell / gnome-shell checkout")
        return p
    env = os.environ.get("TURTLE_SRC")
    if env:
        return Path(env).expanduser().resolve()
    cwd = Path.cwd().resolve()
    for candidate in (cwd, *cwd.parents):
        if (candidate / "meson.build").is_file() and (candidate / "js" / "ui").is_dir():
            return candidate
    return repo_root()


def work_dir() -> Path:
    p = state_root() / "_work"
    p.mkdir(parents=True, exist_ok=True)
    return p


def lock_dir() -> Path:
    given = os.environ.get("TURTLE_LOCK_DIR")
    if given:
        p = Path(given).expanduser()
    else:
        base = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"
        p = Path(base) / f"turtle-shell-locks-{os.getuid()}"
    p.mkdir(parents=True, exist_ok=True)
    return p


def local_targets_path() -> Path:
    return state_root() / ".turtle.local.json"


def load_targets() -> dict:
    local = local_targets_path()
    path = local if local.is_file() else (repo_root() / "turtle-tools" / "targets.example.json")
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


@dataclass(frozen=True)
class TestSpec:
    name: str
    scope: str          # "all" or "vm"
    mode: str           # "user" or "turtle"
    fatal: bool
    timeout: int
    opts: List[str]
    env: Dict[str, str]
    tier: str = "core"  # "core", "settled", or "upstream"


def load_tests(src: Optional[Path] = None) -> Dict[str, TestSpec]:
    # The tested tree's list (a worktree may register or change tests).
    path = (src or repo_root()) / "turtle-tools" / "tests.list"
    if not path.is_file():
        path = repo_root() / "turtle-tools" / "tests.list"
    specs: Dict[str, TestSpec] = {}
    with path.open("r", encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split("|")]
            if len(parts) not in (7, 8):
                raise TurtleError(f"malformed line in {path}: {raw!r}", 2)
            name, scope, mode, fatal_s, timeout_s, opts_s, env_s = parts[:7]
            tier = parts[7] if len(parts) == 8 and parts[7] not in ("", "-") else "core"
            opts = [] if opts_s in ("", "-") else opts_s.split()
            env: Dict[str, str] = {}
            if env_s not in ("", "-"):
                for token in env_s.split():
                    k, sep, v = token.partition("=")
                    if not sep:
                        raise TurtleError(f"bad env token {token!r} in {path}", 2)
                    env[k] = v
            specs[name] = TestSpec(
                name=name,
                scope=scope,
                mode=mode,
                fatal=(fatal_s == "1"),
                timeout=int(timeout_s),
                opts=opts,
                env=env,
                tier=tier,
            )
    return specs


# Paths that never change the built shell; editing them must not invalidate a
# passing turtleSession run.
_NON_BUILD_PATHS = (":(exclude)*.md", ":(exclude).agents", ":(exclude).claude",
                    ":(exclude)docs")


def _git_out(src: Path, *args: str, env: Optional[dict] = None) -> str:
    res = subprocess.run(
        ["git", "-C", str(src), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        env=env,
        check=False,
    )
    return res.stdout.strip() if res.returncode == 0 else ""


def source_fingerprint(src: Path) -> dict:
    """Identify the code in `src` (committed or not) for the deploy gate.

    `tree` hashes the content of every tracked and untracked (not ignored)
    file, using a scratch index so the real one is untouched. It depends only
    on the files, not on commits: committing tested code keeps the same
    tree, and so does switching to another branch with identical code.
    """
    head = _git_out(src, "rev-parse", "--short", "HEAD") or "unknown"
    branch = _git_out(src, "branch", "--show-current") or "detached"
    dirty = bool(_git_out(src, "status", "--porcelain", "--untracked-files=normal"))
    tree = "unknown"
    index = _git_out(src, "rev-parse", "--path-format=absolute", "--git-path", "index")
    if index:
        fd, tmp_index = tempfile.mkstemp(prefix="turtle-index-")
        os.close(fd)
        try:
            if Path(index).is_file():
                shutil.copyfile(index, tmp_index)
            else:
                os.unlink(tmp_index)
            env = {**os.environ, "GIT_INDEX_FILE": tmp_index}
            subprocess.run(["git", "-C", str(src), "add", "-A", "--", "."],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env, check=False)
            listing = _git_out(src, "ls-files", "-s", "--", ".", *_NON_BUILD_PATHS, env=env)
            if listing:
                tree = hashlib.sha1(listing.encode()).hexdigest()[:12]
        finally:
            Path(tmp_index).unlink(missing_ok=True)
    return {"tree": tree, "head": head, "branch": branch, "dirty": dirty, "src": str(src)}


def source_label(fp: dict) -> str:
    """Short human label for a fingerprint, e.g. 'main@1a2b3c4+dirty'."""
    return f"{fp['branch']}@{fp['head']}" + ("+dirty" if fp["dirty"] else "")


# Terminal styling (honors NO_COLOR / FORCE_COLOR like ./deck).
_COLOR = (
    os.environ.get("NO_COLOR") is None
    and (
        os.environ.get("FORCE_COLOR") is not None
        or (sys.stdout.isatty() and os.environ.get("TERM") != "dumb")
    )
)


def paint(code: str, text: str) -> str:
    return f"\033[{code}m{text}\033[0m" if _COLOR else text


def step(text: str) -> None:
    print(f"{paint('2', '->')} {text}", flush=True)


def ok(text: str) -> str:
    return paint("1;32", text)


def warn(text: str) -> str:
    return paint("33", text)


def fail(text: str) -> str:
    return paint("1;31", text)


def info(text: str) -> str:
    return paint("1;36", text)


def dim(text: str) -> str:
    return paint("2", text)
