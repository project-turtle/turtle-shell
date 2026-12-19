"""Safe wrapper for the test device (laptop) over turtle-tools/laptop/turtlectl.

- Only runs turtlectl over SSH (never pkill, sudo, dnf, or gsettings).
- Holds the `laptop` lock for every command that changes something.
- `deploy` requires a turtleSession pass in a VM for the exact code being deployed.
- `deploy` prints the live build ID read back from the device.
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
    info,
    load_targets,
    ok,
    source_dir,
    source_fingerprint,
    source_label,
    step,
    warn,
)
from .locks import Lease, LockManager, require_owner
from .vms import session_pass_path

LOG_HIGHLIGHT_RE = re.compile(
    r"turtle-|JS ERROR|CRITICAL|WARNING|too much recursion|segfault|crashed|failed",
    re.IGNORECASE,
)


def _laptop_cfg() -> dict:
    cfg = load_targets().get("laptop")
    if not cfg or not cfg.get("host"):
        raise TurtleError("no test device configured: set laptop.host in .turtle.local.json", 2)
    return cfg


def _ssh(cmd: str, capture: bool = False, check: bool = True) -> subprocess.CompletedProcess:
    cfg = _laptop_cfg()
    res = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
         "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
         cfg["host"], cmd],
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
        text=True,
        check=False,
    )
    if res.returncode == 255:
        raise TurtleError(f"cannot reach {cfg['host']} over SSH (is it on and online?)", 255)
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


def _laptop_lease(owner: Optional[str], wait_secs: int, note: str) -> Lease:
    lease = Lease(LockManager(), require_owner(owner))
    lease.take("laptop", wait_secs=wait_secs, note=note)
    return lease


def sync_laptop(src: Path) -> None:
    cfg = _laptop_cfg()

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


def _check_session_gate(fp: dict, skip: bool) -> None:
    if skip:
        print(warn("warning: skipping the turtleSession pre-deploy gate (--skip-session-check)"))
        return
    stamp_path = session_pass_path(fp["tree"])
    if not stamp_path.is_file():
        raise TurtleError(
            f"pre-deploy gate blocked: no turtleSession pass recorded for this code ({source_label(fp)}).\n"
            "Run './turtle vm session' on this tree first and look at its screenshots."
        )
    try:
        stamp = json.loads(stamp_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise TurtleError("pre-deploy gate blocked: unreadable session record; re-run './turtle vm session'")
    age_min = (int(time.time()) - int(stamp.get("epoch", 0))) // 60
    print(
        ok("pre-deploy gate ok:")
        + f" turtleSession passed {age_min}min ago on {stamp.get('vm')} "
        + dim(f"(shots: {stamp.get('shots_dir')})")
    )


def _source_rev_env(fp: dict) -> dict:
    # Shown by `laptop status` and `laptop builds`, so the user can tell which code is live.
    return {"TURTLE_SOURCE_REV": f"{source_label(fp)}#{fp['tree'][:8]}"}


def _build(src: Path, fp: dict) -> str:
    step("building on laptop (turtlectl build)")
    res = _turtlectl("build", capture=True, check=False, env=_source_rev_env(fp))
    out = (res.stdout or "").strip()
    if res.returncode != 0:
        raise TurtleError(f"laptop build failed:\n{out[-3000:]}\n(full log: ./turtle laptop logs --build)", res.returncode)
    lines = [line.strip() for line in out.splitlines() if line.strip()]
    if not lines:
        raise TurtleError("laptop build printed no build id")
    return lines[-1]


def cmd_status() -> None:
    _turtlectl("status")


def cmd_builds() -> None:
    _turtlectl("builds")


def cmd_logs(raw: bool, build: bool, extra_args: List[str]) -> None:
    if build:
        _turtlectl("buildlog")
        return
    args = " ".join(shlex.quote(a) for a in extra_args)
    res = _turtlectl(f"logs {args}".strip(), capture=not raw, check=False)
    if raw:
        return
    text = res.stdout or ""
    lines = [line for line in text.splitlines() if LOG_HIGHLIGHT_RE.search(line)]
    if not lines:
        print(dim("No turtle/error lines in the turtle user's journal for this boot. "
                  "Use --raw for the full log, or --raw -b -1 for the previous boot (after a freeze or reboot)."))
        return
    print("\n".join(lines[-120:]))


def cmd_sync(src_override: Optional[str], wait_secs: int, owner: Optional[str]) -> None:
    with _laptop_lease(owner, wait_secs, "laptop sync"):
        sync_laptop(source_dir(src_override))
        print(ok("laptop synced"))


def cmd_build(src_override: Optional[str], wait_secs: int, owner: Optional[str]) -> None:
    src = source_dir(src_override)
    fp = source_fingerprint(src)
    with _laptop_lease(owner, wait_secs, "laptop build"):
        sync_laptop(src)
        print(ok("built on laptop:") + f" {_build(src, fp)}")


def cmd_test(tests: List[str], wait_secs: int, owner: Optional[str]) -> None:
    with _laptop_lease(owner, wait_secs, f"laptop test {' '.join(tests)}".strip()):
        arg = " ".join(shlex.quote(t) for t in tests)
        step("running turtlectl test on laptop")
        _turtlectl(f"test {arg}".strip())


def _current_laptop_source() -> Optional[str]:
    """Read the currently deployed `branch@sha...` label from the laptop, if any."""
    res = _turtlectl("status", capture=True, check=False)
    if res.returncode != 0:
        return None
    for line in (res.stdout or "").splitlines():
        if line.startswith("current:"):
            parts = line.split(None, 2)
            return parts[2].strip() if len(parts) >= 3 else None
    return None


def cmd_deploy(
    *,
    src_override: Optional[str],
    skip_session_check: bool,
    wait_secs: int,
    owner: Optional[str],
) -> None:
    """Sync, build, smoke-test that build against the host's libmutter, then make it current."""
    src = source_dir(src_override)
    fp = source_fingerprint(src)
    _check_session_gate(fp, skip=skip_session_check)

    with _laptop_lease(owner, wait_secs, "laptop deploy"):
        prev_src = _current_laptop_source()
        if prev_src and "@" in prev_src:
            prev_branch = prev_src.split("@", 1)[0]
            if prev_branch and prev_branch != fp["branch"]:
                print(warn(
                    f"note: replacing live laptop build from branch '{prev_branch}' ({prev_src}) "
                    f"with '{fp['branch']}' ({source_label(fp)})"
                ))
        sync_laptop(src)
        build_id = _build(src, fp)
        print(f"  staged build: {info(build_id)} ({source_label(fp)})")
        step("smoke test (minimal) against the host's libmutter")
        _turtlectl("test minimal")
        step(f"deploying {info(build_id)} to /opt/turtle-shell/current")
        _turtlectl(f"deploy {shlex.quote(build_id)}")
        # Read the live build back so reports never cite a stale ID.
        cur = _turtlectl("status", capture=True).stdout or ""
        for line in cur.splitlines():
            if line.startswith("current:") or line.startswith("turtle sessions:"):
                print(f"  {line}")
        print(ok("deployed.") + " Takes effect at the next Turtle login.")


def cmd_rollback(build_id: Optional[str], wait_secs: int, owner: Optional[str]) -> None:
    with _laptop_lease(owner, wait_secs, "laptop rollback"):
        _turtlectl(f"rollback {shlex.quote(build_id)}" if build_id else "rollback")


def cmd_simple(subcmd: str, extra: List[str], wait_secs: int, owner: Optional[str]) -> None:
    with _laptop_lease(owner, wait_secs, f"laptop {subcmd}"):
        arg = " ".join(shlex.quote(a) for a in extra)
        _turtlectl(f"{subcmd} {arg}".strip())
