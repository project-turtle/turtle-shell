"""Configuration, paths, manifest loading, and terminal formatting for ./turtle."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional


class TurtleError(Exception):
    def __init__(self, message: str, code: int = 1):
        super().__init__(message)
        self.code = code


def repo_root() -> Path:
    env = os.environ.get("TURTLE_ROOT")
    if env:
        return Path(env).resolve()
    return Path(__file__).resolve().parents[2]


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
    p = repo_root() / "_work"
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
    return repo_root() / ".turtle.local.json"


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


def source_fingerprint(src: Path) -> dict:
    """Compute git HEAD + working-tree diff hash for staleness/session verification."""
    def _git(*args: str) -> bytes:
        res = subprocess.run(
            ["git", "-C", str(src), *args],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return res.stdout

    head = _git("rev-parse", "--short", "HEAD").decode("utf-8", "replace").strip() or "unknown"
    diff = _git("diff", "HEAD")
    untracked = _git("ls-files", "--others", "--exclude-standard")
    h = hashlib.sha1()
    h.update(diff)
    h.update(b"\0")
    h.update(untracked)
    return {"head": head, "diff_sha1": h.hexdigest()[:12], "src": str(src)}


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
