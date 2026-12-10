"""Safe on-device workflow wrapper for ryly@rylys-laptop via tools/laptop/turtlectl.

All real-machine safety rules from AGENTS.md are enforced here:
- Only calls tools/laptop/turtlectl over SSH (never pkill, sudo, dnf, or gsettings).
- Acquires the `laptop` lock before any mutating action (sync/build/test/deploy/rollback).
- Pre-deploy gate verifies that `turtleSession` passed in the VM for the current source tree.
- Always prints the exact deployed build ID so reports never cite a stale ID.
"""

from __future__ import annotations

import json
import re
import shlex
import subprocess
import time
from pathlib import Path
from typing import List, Optional

from .config import (
    TurtleError,
    dim,
    fail,
    info,
    load_targets,
    ok,
    repo_root,
    source_dir,
    source_fingerprint,
    step,
    warn,
)
from .locks import LockManager, resolve_owner
from .vms import session_stamp_path

LOG_HIGHLIGHT_RE = re.compile(
    r"turtle-|JS ERROR|CRITICAL|WARNING|too much recursion|segfault|crashed|failed",
    re.IGNORECASE,
)


def _laptop_cfg() -> dict:
    return load_targets()["laptop"]


def _ssh(cmd: str, capture: bool = False, check: bool = True) -> subprocess.CompletedProcess:
    cfg = _laptop_cfg()
    res = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", cfg["host"], cmd],
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
        text=True,
        check=False,
    )
    if check and res.returncode != 0:
        out = (res.stdout or "").strip()
        raise TurtleError(f"laptop command failed (rc={res.returncode})" + (f"\n{out}" if out else ""), res.returncode)
    return res


def _turtlectl(
    subcmd: str,
    capture: bool = False,
    check: bool = True,
    env: Optional[dict] = None,
) -> subprocess.CompletedProcess:
    cfg = _laptop_cfg()
    prefix = ""
    if env:
        prefix = " ".join(f"{k}={shlex.quote(str(v))}" for k, v in env.items()) + " "
    return _ssh(f"{prefix}{cfg['remote_dir']}/turtle-tools/laptop/turtlectl {subcmd}", capture=capture, check=check)


def _owner_or_die(explicit: Optional[str]) -> str:
    who = resolve_owner(explicit)
    if not who:
        raise TurtleError("no lock owner: set TURTLE_LOCK_OWNER (or T3CODE_THREAD_ID)", 2)
    return who


def sync_laptop(src_override: Optional[str] = None) -> None:
    cfg = _laptop_cfg()
    src = source_dir(src_override)

    # rsync --delete would wipe the laptop's copy, and the build would leave
    # Turtle Settings out without a word.
    if (src / "turtle-settings").is_dir() and not (src / "turtle-settings" / "meson.build").is_file():
        raise TurtleError(
            f"{src}/turtle-settings is empty (a branch from before it moved into "
            "this repo, when it was a submodule); merge main into it first")

    step(f"syncing {src.name} -> {cfg['host']}:{cfg['remote_dir']}/")
    # --checksum --no-times: copy files whose content changed and give them
    # a fresh mtime there. With the host's mtimes (-a alone), a file edited
    # before the laptop's last build looks older than that build's outputs
    # and ninja silently reuses the old JS/CSS bundles.
    rsync_cmd = [
        "rsync", "-a", "--checksum", "--no-times", "--delete",
        "--exclude", "_work",
        "--exclude", "ref",
        "--exclude", "build",
        "--exclude", "_build",
        "--exclude", ".git",
        "--exclude", ".turtle.local.json",
        "--exclude", ".claude/worktrees",
        "--filter", "P subprojects/*/",
        "--filter", "P subprojects/packagecache/",
        f"{src}/",
        f"{cfg['host']}:{cfg['remote_dir']}/",
    ]
    res = subprocess.run(rsync_cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False)
    if res.returncode != 0:
        raise TurtleError(f"rsync to laptop failed:\n{res.stdout}")


def _check_session_gate(src: Path, skip: bool) -> None:
    if skip:
        print(warn("warning: skipping realistic turtleSession pre-deploy gate (--skip-session-check)"))
        return
    stamp_path = session_stamp_path()
    if not stamp_path.is_file():
        raise TurtleError(
            "pre-deploy gate blocked: no passing turtleSession run recorded.\n"
            "Run './turtle vm session' first and inspect its screenshots, "
            "or pass --skip-session-check if you verified it manually."
        )
    try:
        stamp = json.loads(stamp_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise TurtleError("pre-deploy gate blocked: unreadable session stamp; re-run './turtle vm session'")

    fp = source_fingerprint(src)
    age_min = (int(time.time()) - int(stamp.get("epoch", 0))) // 60
    if stamp.get("head") != fp["head"] or stamp.get("diff_sha1") != fp["diff_sha1"]:
        raise TurtleError(
            f"pre-deploy gate blocked: source changed since last turtleSession pass "
            f"(tested {stamp.get('head')}+{stamp.get('diff_sha1')}, current {fp['head']}+{fp['diff_sha1']}).\n"
            f"Run './turtle vm session' on the current tree first (or --skip-session-check)."
        )
    print(
        ok("pre-deploy gate ok:")
        + f" turtleSession passed {age_min}min ago on {stamp.get('vm')} "
        + dim(f"(shots: {stamp.get('shots_dir')})")
    )


def cmd_status() -> None:
    _turtlectl("status")


def cmd_builds() -> None:
    _turtlectl("builds")


def cmd_logs(raw: bool, extra_args: List[str]) -> None:
    args = " ".join(shlex.quote(a) for a in extra_args)
    res = _turtlectl(f"logs {args}".strip(), capture=not raw, check=False)
    if raw:
        return
    text = res.stdout or ""
    lines = [l for l in text.splitlines() if LOG_HIGHLIGHT_RE.search(l)]
    if not lines:
        print(dim("No turtle/error lines found in this boot's turtle journal (use --raw for full log)."))
        return
    print("\n".join(lines[-120:]))


def cmd_sync(src_override: Optional[str], wait_secs: int, owner: Optional[str]) -> None:
    locks = LockManager()
    who = _owner_or_die(owner)
    already = bool(locks.held_by(who, "laptop"))
    locks.acquire("laptop", who, wait_secs=wait_secs, note="laptop sync")
    try:
        sync_laptop(src_override)
        print(ok("laptop synced"))
    finally:
        if not already:
            locks.release("laptop", who)


def _source_rev_env(src: Path) -> dict:
    fp = source_fingerprint(src)
    return {"TURTLE_SOURCE_REV": f"{fp['head']}+{fp['diff_sha1'][:8]}"}


def cmd_build(src_override: Optional[str], do_sync: bool, wait_secs: int, owner: Optional[str]) -> None:
    locks = LockManager()
    who = _owner_or_die(owner)
    already = bool(locks.held_by(who, "laptop"))
    locks.acquire("laptop", who, wait_secs=wait_secs, note="laptop build")
    try:
        src = source_dir(src_override)
        if do_sync:
            sync_laptop(src_override)
        step("building on laptop via turtlectl build")
        res = _turtlectl("build", capture=True, env=_source_rev_env(src))
        build_id = (res.stdout or "").strip().splitlines()[-1].strip()
        print(ok("built on laptop:") + f" {build_id}")
    finally:
        if not already:
            locks.release("laptop", who)


def cmd_test(tests: List[str], wait_secs: int, owner: Optional[str]) -> None:
    locks = LockManager()
    who = _owner_or_die(owner)
    already = bool(locks.held_by(who, "laptop"))
    locks.acquire("laptop", who, wait_secs=wait_secs, note=f"laptop test {' '.join(tests)}".strip())
    try:
        arg = " ".join(shlex.quote(t) for t in tests)
        step("running turtlectl test on laptop")
        _turtlectl(f"test {arg}".strip())
    finally:
        if not already:
            locks.release("laptop", who)


def cmd_deploy(
    *,
    build_id: Optional[str],
    src_override: Optional[str],
    do_build: bool,
    test_mode: str = "smoke",
    skip_session_check: bool,
    wait_secs: int,
    owner: Optional[str],
) -> None:
    src = source_dir(src_override)
    _check_session_gate(src, skip=skip_session_check)

    locks = LockManager()
    who = _owner_or_die(owner)
    already = bool(locks.held_by(who, "laptop"))
    locks.acquire("laptop", who, wait_secs=wait_secs, note="laptop deploy")
    try:
        if do_build and not build_id:
            sync_laptop(src_override)
            step("building on laptop via turtlectl build")
            res = _turtlectl("build", capture=True, env=_source_rev_env(src))
            lines = [l.strip() for l in (res.stdout or "").splitlines() if l.strip()]
            build_id = lines[-1] if lines else None
            print(f"  staged build id: {info(build_id or 'latest')}")
        if test_mode == "smoke":
            step("running laptop smoke test (minimal) to verify host libmutter ABI")
            _turtlectl("test minimal")
        elif test_mode == "full":
            step("running full turtlectl test suite on laptop (--full-test)")
            _turtlectl("test")
        step(f"deploying build {info(build_id or 'latest')} to /opt/turtle-shell/current")
        _turtlectl(f"deploy {shlex.quote(build_id)}" if build_id else "deploy")
        # Read back exact current build ID so caller never misreports it!
        cur = _turtlectl("status", capture=True).stdout or ""
        for line in cur.splitlines():
            if line.startswith("current:") or line.startswith("turtle sessions:"):
                print(f"  {line}")
        print(ok("deployed.") + " Takes effect at the next Turtle login.")
    finally:
        if not already:
            locks.release("laptop", who)


def cmd_rollback(build_id: Optional[str], wait_secs: int, owner: Optional[str]) -> None:
    locks = LockManager()
    who = _owner_or_die(owner)
    already = bool(locks.held_by(who, "laptop"))
    locks.acquire("laptop", who, wait_secs=wait_secs, note="laptop rollback")
    try:
        _turtlectl(f"rollback {shlex.quote(build_id)}" if build_id else "rollback")
    finally:
        if not already:
            locks.release("laptop", who)


def cmd_simple(subcmd: str, extra: List[str], wait_secs: int, owner: Optional[str]) -> None:
    locks = LockManager()
    who = _owner_or_die(owner)
    already = bool(locks.held_by(who, "laptop"))
    locks.acquire("laptop", who, wait_secs=wait_secs, note=f"laptop {subcmd}")
    try:
        arg = " ".join(shlex.quote(a) for a in extra)
        _turtlectl(f"{subcmd} {arg}".strip())
    finally:
        if not already:
            locks.release("laptop", who)
