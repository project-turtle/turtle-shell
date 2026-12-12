"""Fedora COPR helpers for ./turtle copr status | build."""

from __future__ import annotations

import datetime
import json
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Optional

from .config import TurtleError, dim, fail, info, load_targets, ok, source_dir, step, warn

COPR_BASE = "https://copr.fedorainfracloud.org"
DEFAULT_OWNER = "rylydou"
DEFAULT_PROJECT = "turtle-shell-nightly"
DEFAULT_PACKAGE = "turtle-shell"
WORKFLOW_NAME = "copr-nightly.yml"

ACTIVE_STATES = {"running", "pending", "importing", "starting", "waiting"}
TERMINAL_STATES = {"succeeded", "failed", "canceled", "skipped"}


def _copr_cfg(project_override: Optional[str] = None, package_override: Optional[str] = None) -> dict:
    cfg = dict(load_targets().get("copr") or {})
    owner = cfg.get("owner") or DEFAULT_OWNER
    project = cfg.get("project") or DEFAULT_PROJECT
    package = package_override or cfg.get("package") or DEFAULT_PACKAGE
    if project_override:
        if "/" not in project_override:
            raise TurtleError(f"--project must be OWNER/PROJECT (got '{project_override}')", 2)
        owner, project = project_override.split("/", 1)
    webhook_url = (os.environ.get("COPR_WEBHOOK_URL") or cfg.get("webhook_url") or "").strip()
    return {
        "owner": owner,
        "project": project,
        "package": package,
        "webhook_url": webhook_url,
    }


def _api_get(path: str, params: Optional[dict] = None) -> dict:
    url = f"{COPR_BASE}/api_3/{path.lstrip('/')}"
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": "turtle-cli"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise TurtleError(f"COPR API request failed ({url}): {exc}") from exc


def _list_builds(cfg: dict, limit: int = 5) -> list[dict]:
    data = _api_get(
        "build/list",
        {
            "ownername": cfg["owner"],
            "projectname": cfg["project"],
            "packagename": cfg["package"],
            "limit": limit,
            "order": "id",
            "order_type": "DESC",
        },
    )
    return list(data.get("items") or [])


def _extract_git_sha(build: dict) -> str:
    ver = (build.get("source_package") or {}).get("version") or ""
    m = re.search(r"git([0-9a-fA-F]{7,12})", ver)
    return m.group(1)[:8].lower() if m else ""


def _local_main_sha(src: Path) -> tuple[str, str]:
    for ref in ("origin/main", "main", "HEAD"):
        res = subprocess.run(
            ["git", "-C", str(src), "rev-parse", "--short=8", ref],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return ref, res.stdout.strip().lower()
    return "unknown", ""


def _fmt_state(state: str) -> str:
    if state == "succeeded":
        return ok(state)
    if state in ("failed", "canceled"):
        return fail(state)
    if state in ACTIVE_STATES:
        return warn(state)
    return dim(state or "unknown")


def _fmt_time(ts: Optional[int]) -> str:
    if not ts:
        return "-"
    dt = datetime.datetime.fromtimestamp(int(ts)).astimezone()
    return dt.strftime("%Y-%m-%d %H:%M")


def _build_url(cfg: dict, build_id: int) -> str:
    return f"{COPR_BASE}/coprs/{cfg['owner']}/{cfg['project']}/build/{build_id}/"


def cmd_status(
    *,
    src_override: Optional[str] = None,
    project_override: Optional[str] = None,
    limit: int = 5,
) -> None:
    cfg = _copr_cfg(project_override)
    src = source_dir(src_override)
    ref, main_sha = _local_main_sha(src)
    builds = _list_builds(cfg, limit=limit)

    print(f"COPR project: {info(cfg['owner'] + '/' + cfg['project'])} (package: {cfg['package']})")
    if main_sha:
        print(f"Local {ref}:  {info(main_sha)}")

    if not builds:
        print(dim("No builds found."))
        return

    latest_active_sha = ""
    for b in builds:
        if b.get("state") in ({"succeeded"} | ACTIVE_STATES):
            latest_active_sha = _extract_git_sha(b)
            if latest_active_sha:
                break

    if main_sha and latest_active_sha:
        if latest_active_sha == main_sha:
            print(ok("Up to date:") + f" COPR already has {main_sha}")
        else:
            print(warn("Behind:") + f" COPR has {latest_active_sha}, {ref} is {main_sha}")

    print()
    for b in builds:
        bid = b.get("id")
        state = b.get("state", "unknown")
        ver = (b.get("source_package") or {}).get("version") or "-"
        submitted = _fmt_time(b.get("submitted_on"))
        print(f"  #{bid}  {_fmt_state(state):<18}  {submitted}  {ver}")
        print(f"         {dim(_build_url(cfg, bid))}")


def _trigger_webhook(cfg: dict) -> None:
    url = cfg["webhook_url"]
    step(f"triggering COPR custom webhook for {cfg['owner']}/{cfg['project']} ({cfg['package']})")
    req = urllib.request.Request(url, data=b"", method="POST", headers={"User-Agent": "turtle-cli"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = resp.read().decode("utf-8", errors="replace").strip()
            if body:
                print(f"  {dim(body)}")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").strip()
        raise TurtleError(f"COPR webhook failed (HTTP {exc.code}): {detail}") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise TurtleError(f"COPR webhook failed: {exc}") from exc


def _trigger_copr_cli(cfg: dict) -> None:
    step(f"triggering COPR build via copr-cli ({cfg['owner']}/{cfg['project']})")
    res = subprocess.run(
        [
            "copr-cli",
            "build-package",
            "--nowait",
            "--name",
            cfg["package"],
            f"{cfg['owner']}/{cfg['project']}",
        ],
        check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"copr-cli failed (rc={res.returncode})", res.returncode)


def _trigger_gh(src: Path, force: bool) -> None:
    step(f"triggering GitHub Actions workflow {WORKFLOW_NAME}")
    res = subprocess.run(
        [
            "gh",
            "workflow",
            "run",
            WORKFLOW_NAME,
            "-f",
            f"force={'true' if force else 'false'}",
        ],
        cwd=str(src),
        check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"gh workflow run failed (rc={res.returncode})", res.returncode)


def _watch_build(cfg: dict, previous_id: int) -> None:
    step("waiting for new COPR build to appear...")
    build_id = None
    deadline = time.time() + 180
    while time.time() < deadline:
        builds = _list_builds(cfg, limit=3)
        for b in builds:
            if int(b.get("id") or 0) > previous_id:
                build_id = int(b["id"])
                break
        if build_id is not None:
            break
        time.sleep(5)

    if build_id is None:
        raise TurtleError("timed out waiting for new COPR build to appear")

    print(f"  watching build {info(f'#{build_id}')}: {_build_url(cfg, build_id)}")
    last_state = None
    while True:
        b = _api_get(f"build/{build_id}")
        state = b.get("state", "unknown")
        if state != last_state:
            print(f"  [{time.strftime('%H:%M:%S')}] state: {_fmt_state(state)}")
            last_state = state
        if state in TERMINAL_STATES:
            if state == "succeeded":
                ver = (b.get("source_package") or {}).get("version") or ""
                print(ok("COPR build succeeded:") + f" #{build_id} {ver}")
                return
            raise TurtleError(
                f"COPR build #{build_id} ended with state '{state}' ({_build_url(cfg, build_id)})"
            )
        time.sleep(15)


def cmd_build(
    *,
    src_override: Optional[str] = None,
    project_override: Optional[str] = None,
    force: bool = False,
    watch: bool = False,
    via: str = "auto",
) -> None:
    cfg = _copr_cfg(project_override)
    src = source_dir(src_override)
    builds = _list_builds(cfg, limit=5)
    previous_id = max((int(b.get("id") or 0) for b in builds), default=0)

    if not force:
        ref, main_sha = _local_main_sha(src)
        for b in builds:
            state = b.get("state", "")
            if state in ({"succeeded"} | ACTIVE_STATES) and _extract_git_sha(b) == main_sha and main_sha:
                print(
                    ok("COPR already has a build for")
                    + f" {ref} ({main_sha}): #{b['id']} ({state})"
                )
                print(dim("Pass --force to trigger a rebuild anyway."))
                return

    has_webhook = bool(cfg["webhook_url"])
    has_copr_cli = bool(shutil.which("copr-cli")) and (Path.home() / ".config" / "copr").is_file()
    has_gh = bool(shutil.which("gh"))

    if via == "webhook" or (via == "auto" and has_webhook):
        if not has_webhook:
            raise TurtleError(
                "no COPR webhook URL configured; set COPR_WEBHOOK_URL or copr.webhook_url in .turtle.local.json",
                2,
            )
        _trigger_webhook(cfg)
    elif via == "cli" or (via == "auto" and has_copr_cli):
        if not has_copr_cli:
            raise TurtleError("copr-cli or ~/.config/copr not found", 2)
        _trigger_copr_cli(cfg)
    elif via == "gh" or (via == "auto" and has_gh):
        if not has_gh:
            raise TurtleError("gh CLI not found", 2)
        _trigger_gh(src, force=True)
    else:
        raise TurtleError(
            "no COPR trigger method available.\n"
            "Configure one of:\n"
            "  1. Set copr.webhook_url in .turtle.local.json (from COPR Settings -> Integrations -> Custom webhook)\n"
            "  2. Install copr-cli and save your API token to ~/.config/copr\n"
            "  3. Install & authenticate gh CLI (triggers .github/workflows/copr-nightly.yml)"
        )

    print(ok("COPR rebuild triggered.") + f" Track at {COPR_BASE}/coprs/{cfg['owner']}/{cfg['project']}/builds/")
    if watch:
        _watch_build(cfg, previous_id)
