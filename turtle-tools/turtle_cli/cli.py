"""Unified command-line interface for turtle-shell (./turtle)."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from typing import List

from . import laptop, settings, vms
from .config import TurtleError, dim, info, load_tests, ok, repo_root, source_dir, step
from .locks import LockManager, resolve_owner

HELP = """\
turtle: one CLI for VMs, agent locks, scenarios, and laptop deploys.

Locks & queue (agents share 2 VMs + 1 laptop; commands below auto-acquire):
  ./turtle lock status
  ./turtle lock acquire <vm|vm1|vm2|laptop> [--wait SECS] [--note TEXT] [--quiet]
  ./turtle lock release [vm|vm1|vm2|laptop|all] [--force]

VM pool (throwaway Fedora 45 KVM VMs in _work/vms/):
  ./turtle vm init [--count N|auto] [--cpus C] [--memory 4G] [--force]
                                           create clean CoW snapshot + VM overlays
  ./turtle vm scale <N|auto> [--cpus C] [--memory 4G] [--dry-run]
                                           resize VM pool (auto detects host CPU/RAM)
  ./turtle vm status                       VM states, vCPU/RAM/RSS, snapshots, and locks
  ./turtle vm up [vm1|vm2]                 start VM as detached systemd user service
  ./turtle vm down [vm1|vm2|all]           gracefully power off VM(s)
  ./turtle vm ssh [vm] [-- CMD...]         run command in VM (defaults to your held VM)
  ./turtle vm sync [vm]                    checksum-safe rsync of gnome-shell + tools
  ./turtle vm build [vm] [--clean]         sync + ninja build inside VM
  ./turtle vm test <name...> [opts]        run shell test(s) from turtle-tools/tests.list or a .js path
  ./turtle vm session [opts]               run real-app turtleSession (Nautilus + Text Editor)
  ./turtle vm suite [--all|--upstream|--settled] [--shots] [--jobs N] [--serial]
                                           run core Turtle suite + turtleSession in parallel across free VMs
  ./turtle vm probe <scenario> [--eval ..] boot a starting scenario and capture screenshots
  ./turtle vm negative-test <test> --revert <ref>|--patch <file>
                                           verify a test fails without your fix (no stale-build trap)
  ./turtle vm snapshot list|save|restore|delete [name] [--vm vm1] [--up]
  ./turtle vm reset [vm] [--up]            restore VM to 'clean' snapshot

Laptop (ryly@rylys-laptop, safe wrapper over turtle-tools/laptop/turtlectl):
  ./turtle laptop status                   versions, current build, turtle sessions (read-only)
  ./turtle laptop builds                   list deployed builds (read-only)
  ./turtle laptop logs [--raw] [args...]   turtle user's journal for this boot (read-only)
  ./turtle laptop sync                     sync repo to laptop (protects subprojects)
  ./turtle laptop build [--no-sync]        sync + container build on laptop
  ./turtle laptop test [names...]          headless tests in laptop container
  ./turtle laptop deploy [--skip-session-check] [--no-build] [--full-test|--no-test] [id]
                                           sync + build + smoke test + deploy (gated on turtleSession)
  ./turtle laptop rollback [id]            roll back /opt/turtle-shell/current immediately
  ./turtle laptop prune [keep]             prune old builds
  ./turtle laptop image                    rebuild turtle-dev container after dnf upgrade
  ./turtle laptop stop                     stop managed turtlectl containers
  ./turtle laptop nested --yes-user-asked  open nested --devkit window (only when user asks)

Reference repos (gitignored in ref/, manifest in turtle-tools/refs.json):
  ./turtle ref status                      list reference clones and their checked-out commit
  ./turtle ref sync [names...]             shallow-clone or update read-only ref/* repos

Turtle Settings (turtle-settings/, a gnome-control-center fork):
  ./turtle settings vendor <tag> [--branch NAME]
                                           add an upstream snapshot to vendor/gnome-control-center
                                           (then merge that branch; see the settings-upstream guide)

Other:
  ./turtle tests                           list all tests in turtle-tools/tests.list
  ./turtle scenarios                       list built-in VM probe scenarios

Global options:
  --src PATH       use a different turtle-shell checkout/worktree (default: auto-detect)
  --owner NAME     override lock identity (default: $TURTLE_LOCK_OWNER / $T3CODE_THREAD_ID)
"""

SCENARIOS = [
    ("dual-side-by-side", "2 monitors side-by-side (1280x720 each), 2 GTK windows"),
    ("stacked-primary-bottom", "2 monitors stacked vertically: secondary above primary"),
    ("stacked-primary-top", "2 monitors stacked vertically: primary above secondary"),
    ("scaled-2x", "200% HiDPI scaling on primary monitor + GTK window"),
    ("overview-transition", "normal window + striped wallpaper, desktop/mid/open overview shots"),
    ("fullscreen-dual", "2 monitors side-by-side, fullscreen window on primary"),
    ("real-apps", "turtle session mode with pre-launched Nautilus + Text Editor services"),
]


def _extract_global(argv: List[str]) -> tuple[dict, List[str]]:
    g = {"src": None, "owner": None}
    rest: List[str] = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--src" and i + 1 < len(argv):
            g["src"] = argv[i + 1]
            i += 2
        elif a.startswith("--src="):
            g["src"] = a.split("=", 1)[1]
            i += 1
        elif a == "--owner" and i + 1 < len(argv):
            g["owner"] = argv[i + 1]
            i += 2
        elif a.startswith("--owner="):
            g["owner"] = a.split("=", 1)[1]
            i += 1
        else:
            rest.append(a)
            i += 1
    return g, rest


def _run_lock(args: List[str], owner: str | None) -> None:
    locks = LockManager()
    action = args[0] if args else "status"
    rest = args[1:]
    if action == "status":
        print(locks.status_text(rest[0] if rest else None), end="")
        return
    if action == "acquire":
        p = argparse.ArgumentParser(prog="./turtle lock acquire", add_help=True)
        p.add_argument("target", nargs="?", default="vm")
        p.add_argument("--wait", type=int, default=0)
        p.add_argument("--note", default="")
        p.add_argument("-q", "--quiet", action="store_true")
        ns = p.parse_args(rest)
        who = resolve_owner(owner)
        if not who:
            raise TurtleError("no lock owner: set TURTLE_LOCK_OWNER or pass --owner", 2)
        locks.acquire(ns.target, who, wait_secs=ns.wait, note=ns.note, quiet=ns.quiet)
        return
    if action == "release":
        p = argparse.ArgumentParser(prog="./turtle lock release", add_help=True)
        p.add_argument("target", nargs="?", default="all")
        p.add_argument("--force", action="store_true")
        ns = p.parse_args(rest)
        who = resolve_owner(owner)
        if not who and not ns.force:
            raise TurtleError("no lock owner: set TURTLE_LOCK_OWNER or pass --owner", 2)
        locks.release(ns.target, who, force=ns.force)
        return
    raise TurtleError(f"unknown lock command '{action}' (status, acquire, release)", 2)


def _run_vm(args: List[str], src: str | None, owner: str | None) -> None:
    if not args:
        vms.cmd_status()
        return
    sub, rest = args[0], args[1:]

    if sub == "init":
        p = argparse.ArgumentParser(prog="./turtle vm init")
        p.add_argument("--force", action="store_true")
        p.add_argument("--count", default=None, help="number of VMs or 'auto'")
        p.add_argument("--cpus", type=int, default=None, help="vCPUs per VM")
        p.add_argument("--memory", default=None, help="RAM per VM (e.g. 4G)")
        ns = p.parse_args(rest)
        vms.cmd_init(force=ns.force, count_spec=ns.count, cpus=ns.cpus, memory=ns.memory)
        return
    if sub == "scale":
        p = argparse.ArgumentParser(prog="./turtle vm scale")
        p.add_argument("count", nargs="?", default="auto", help="number of VMs (1-16) or 'auto'")
        p.add_argument("--cpus", type=int, default=None, help="vCPUs per VM")
        p.add_argument("--memory", default=None, help="RAM per VM (e.g. 4G)")
        p.add_argument("-n", "--dry-run", action="store_true", help="show recommendation without changing anything")
        ns = p.parse_args(rest)
        vms.cmd_scale(ns.count, cpus=ns.cpus, memory=ns.memory, dry_run=ns.dry_run)
        return
    if sub == "status":
        vms.cmd_status()
        return
    if sub == "up":
        locks = LockManager()
        who = resolve_owner(owner)
        target = rest[0] if rest else (locks.held_by(who, "vm")[0] if who and locks.held_by(who, "vm") else "vm1")
        vms.ensure_vm_up(target)
        return
    if sub == "down":
        locks = LockManager()
        target = rest[0] if rest else "all"
        if target == "all":
            for v in locks.vm_names:
                vms.stop_vm(v)
        else:
            vms.stop_vm(target)
        return
    if sub == "ssh":
        locks = LockManager()
        who = resolve_owner(owner)
        if rest and rest[0] in locks.vm_names:
            target, cmd_parts = rest[0], rest[1:]
        else:
            held = locks.held_by(who, "vm") if who else []
            target = held[0] if held else "vm1"
            cmd_parts = rest
        if cmd_parts and cmd_parts[0] == "--":
            cmd_parts = cmd_parts[1:]
        vms.ensure_vm_up(target)
        if not cmd_parts:
            raise TurtleError("provide a command for './turtle vm ssh [vm] <cmd>'", 2)
        vms.ssh_run(target, " ".join(cmd_parts), capture=False, check=True)
        return
    if sub == "sync":
        locks = LockManager()
        who = resolve_owner(owner)
        target = rest[0] if rest else (locks.held_by(who, "vm")[0] if who and locks.held_by(who, "vm") else "vm1")
        vms.sync_vm(target, source_dir(src))
        print(ok(f"synced {target}"))
        return
    if sub == "build":
        p = argparse.ArgumentParser(prog="./turtle vm build")
        p.add_argument("vm", nargs="?")
        p.add_argument("--clean", action="store_true")
        p.add_argument("--no-sync", action="store_true")
        ns = p.parse_args(rest)
        locks = LockManager()
        who = resolve_owner(owner)
        target = ns.vm or (locks.held_by(who, "vm")[0] if who and locks.held_by(who, "vm") else "vm1")
        vms.build_vm(target, source_dir(src), clean=ns.clean, do_sync=not ns.no_sync)
        print(ok(f"built on {target}"))
        return
    if sub in ("test", "session"):
        p = argparse.ArgumentParser(prog=f"./turtle vm {sub}")
        if sub == "test":
            p.add_argument("tests", nargs="+")
        p.add_argument("--vm", default=None)
        p.add_argument("--mode", choices=["user", "turtle"], default=None)
        p.add_argument("--fatal", type=int, choices=[0, 1], default=None)
        p.add_argument("--bg", default="default", help="default, striped, or VM path")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--clean-build", action="store_true")
        p.add_argument("--no-shots", action="store_true", help="skip capturing screenshots (except turtleSession)")
        p.add_argument("--wait", type=int, default=300)
        p.add_argument("--keep-lock", action="store_true")
        ns = p.parse_args(rest)
        names = ["turtleSession"] if sub == "session" else ns.tests
        vms.cmd_test(
            names,
            vm=ns.vm,
            src_override=src,
            mode=ns.mode,
            fatal=(bool(ns.fatal) if ns.fatal is not None else None),
            bg=ns.bg,
            do_sync=not ns.no_sync,
            do_build=not ns.no_build,
            clean_build=ns.clean_build,
            capture_shots=not ns.no_shots,
            wait_secs=ns.wait,
            owner=owner,
            keep_lock=ns.keep_lock,
        )
        return
    if sub == "suite":
        p = argparse.ArgumentParser(prog="./turtle vm suite")
        p.add_argument("--parallel", action="store_true", help="(default) run across all free VMs with multi-slot concurrency")
        p.add_argument("--serial", action="store_true", help="run sequentially on one VM")
        p.add_argument("--jobs", type=int, default=None, help="concurrent test slots per VM (default: auto from vCPUs)")
        p.add_argument("--all", action="store_true", help="include settled and upstream tests")
        p.add_argument("--settled", action="store_true", help="include settled Turtle tests (dockDrop, dockFolders)")
        p.add_argument("--upstream", action="store_true", help="include upstream GNOME Shell tests")
        p.add_argument("--shots", action="store_true", help="capture screenshots for all tests (default: turtleSession only)")
        p.add_argument("--no-session", action="store_true", help="skip turtleSession")
        p.add_argument("--bg", default="default")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        vms.cmd_suite(
            parallel=not ns.serial,
            with_session=not ns.no_session,
            include_settled=ns.all or ns.settled,
            include_upstream=ns.all or ns.upstream,
            with_shots=ns.shots,
            jobs=ns.jobs,
            src_override=src,
            bg=ns.bg,
            do_sync=not ns.no_sync,
            do_build=not ns.no_build,
            wait_secs=ns.wait,
            owner=owner,
        )
        return
    if sub == "probe":
        p = argparse.ArgumentParser(prog="./turtle vm probe")
        p.add_argument("scenario")
        p.add_argument("--eval", dest="eval_arg", default=None, help="inline async JS or path to .js module")
        p.add_argument("--mode", choices=["user", "turtle"], default="turtle")
        p.add_argument("--bg", default="striped")
        p.add_argument("--vm", default=None)
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        vms.cmd_probe(
            ns.scenario,
            eval_arg=ns.eval_arg,
            mode=ns.mode,
            bg=ns.bg,
            vm=ns.vm,
            src_override=src,
            do_sync=not ns.no_sync,
            do_build=not ns.no_build,
            wait_secs=ns.wait,
            owner=owner,
        )
        return
    if sub == "negative-test":
        p = argparse.ArgumentParser(prog="./turtle vm negative-test")
        p.add_argument("test")
        p.add_argument("--revert", default=None, help="git ref before the fix (e.g. HEAD~1)")
        p.add_argument("--patch", default=None, help="diff file that disables the fix")
        p.add_argument("--vm", default=None)
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        vms.cmd_negative_test(
            ns.test,
            revert_ref=ns.revert,
            patch_file=ns.patch,
            vm=ns.vm,
            src_override=src,
            wait_secs=ns.wait,
            owner=owner,
        )
        return
    if sub == "snapshot":
        p = argparse.ArgumentParser(prog="./turtle vm snapshot")
        p.add_argument("action", nargs="?", default="list", choices=["list", "save", "restore", "delete"])
        p.add_argument("name", nargs="?")
        p.add_argument("--vm", default=None)
        p.add_argument("--up", action="store_true")
        ns = p.parse_args(rest)
        vms.cmd_snapshot(ns.action, ns.name, ns.vm, ns.up, owner)
        return
    if sub == "reset":
        p = argparse.ArgumentParser(prog="./turtle vm reset")
        p.add_argument("vm", nargs="?")
        p.add_argument("--up", action="store_true")
        ns = p.parse_args(rest)
        vms.cmd_snapshot("restore", "clean", ns.vm, ns.up, owner)
        return

    raise TurtleError(f"unknown vm command '{sub}' (run './turtle help')", 2)


def _run_laptop(args: List[str], src: str | None, owner: str | None) -> None:
    if not args:
        laptop.cmd_status()
        return
    sub, rest = args[0], args[1:]

    if sub == "status":
        laptop.cmd_status()
        return
    if sub == "builds":
        laptop.cmd_builds()
        return
    if sub == "logs":
        raw = "--raw" in rest
        extra = [a for a in rest if a != "--raw"]
        laptop.cmd_logs(raw=raw, extra_args=extra)
        return
    if sub == "sync":
        p = argparse.ArgumentParser(prog="./turtle laptop sync")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        laptop.cmd_sync(src, ns.wait, owner)
        return
    if sub == "build":
        p = argparse.ArgumentParser(prog="./turtle laptop build")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        laptop.cmd_build(src, not ns.no_sync, ns.wait, owner)
        return
    if sub == "test":
        p = argparse.ArgumentParser(prog="./turtle laptop test")
        p.add_argument("tests", nargs="*")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        laptop.cmd_test(ns.tests, ns.wait, owner)
        return
    if sub == "deploy":
        p = argparse.ArgumentParser(prog="./turtle laptop deploy")
        p.add_argument("id", nargs="?")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--no-test", action="store_true", help="skip even the minimal smoke test on the laptop")
        p.add_argument("--full-test", action="store_true", help="run the full container test suite on the laptop before deploying")
        p.add_argument("--skip-session-check", action="store_true")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        if ns.no_test:
            test_mode = "none"
        elif ns.full_test:
            test_mode = "full"
        else:
            test_mode = "smoke"
        laptop.cmd_deploy(
            build_id=ns.id,
            src_override=src,
            do_build=not ns.no_build,
            test_mode=test_mode,
            skip_session_check=ns.skip_session_check,
            wait_secs=ns.wait,
            owner=owner,
        )
        return
    if sub == "rollback":
        p = argparse.ArgumentParser(prog="./turtle laptop rollback")
        p.add_argument("id", nargs="?")
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        laptop.cmd_rollback(ns.id, ns.wait, owner)
        return
    if sub == "nested":
        if "--yes-user-asked" not in rest:
            raise TurtleError(
                "'nested' opens a window on the user's real desktop. "
                "Run it only when the user asks, with --yes-user-asked.",
                2,
            )
        extra = [a for a in rest if a != "--yes-user-asked"]
        laptop.cmd_simple("nested", extra, 60, owner)
        return
    if sub in ("prune", "image", "stop"):
        laptop.cmd_simple(sub, rest, 300, owner)
        return

    raise TurtleError(f"unknown laptop command '{sub}' (run './turtle help')", 2)


def _run_ref(args: List[str]) -> None:
    manifest_path = repo_root() / "turtle-tools" / "refs.json"
    with manifest_path.open("r", encoding="utf-8") as fh:
        refs = json.load(fh)
    ref_dir = repo_root() / "ref"
    action = args[0] if args else "status"
    names = args[1:] if len(args) > 1 else list(refs.keys())

    if action == "status":
        for name, spec in refs.items():
            target = ref_dir / name
            if not (target / ".git").exists():
                print(f"  {name:<18} {dim('missing')}  ({spec['ref']})")
            else:
                res = subprocess.run(
                    ["git", "-C", str(target), "log", "-1", "--oneline"],
                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=False,
                )
                head = res.stdout.strip() or "unknown"
                print(f"  {name:<18} {ok('present')}  {dim(head)}")
        return

    if action == "sync":
        ref_dir.mkdir(parents=True, exist_ok=True)
        for name in names:
            if name not in refs:
                raise TurtleError(f"unknown ref '{name}' (valid: {', '.join(refs.keys())})", 2)
            spec = refs[name]
            target = ref_dir / name
            if not (target / ".git").exists():
                step(f"cloning {info(name)} ({spec['ref']}) -> {target}")
                res = subprocess.run(
                    ["git", "clone", "--depth=1", "--branch", spec["ref"], spec["url"], str(target)],
                    check=False,
                )
                if res.returncode != 0:
                    raise TurtleError(f"failed to clone {name}")
            else:
                step(f"updating {info(name)} ({spec['ref']})")
                res = subprocess.run(
                    ["git", "-C", str(target), "fetch", "--depth=1", "origin", spec["ref"]],
                    check=False,
                )
                if res.returncode == 0:
                    subprocess.run(["git", "-C", str(target), "checkout", "FETCH_HEAD"], check=False)
        print(ok("reference repos synced"))
        return

    raise TurtleError(f"unknown ref command '{action}' (status, sync)", 2)


def main(argv: List[str] | None = None) -> int:
    raw = list(sys.argv[1:] if argv is None else argv)
    g, args = _extract_global(raw)

    if not args or args[0] in ("help", "-h", "--help"):
        print(HELP)
        return 0

    cmd, rest = args[0], args[1:]
    try:
        if cmd == "lock":
            _run_lock(rest, g["owner"])
        elif cmd == "vm":
            _run_vm(rest, g["src"], g["owner"])
        elif cmd == "laptop":
            _run_laptop(rest, g["src"], g["owner"])
        elif cmd == "ref":
            _run_ref(rest)
        elif cmd == "settings":
            settings.run(rest, g["src"])
        elif cmd == "tests":
            specs = load_tests(source_dir(g["src"]))
            for s in specs.values():
                env_s = " ".join(f"{k}={v}" for k, v in s.env.items()) or "-"
                print(f"{s.name:<24} tier={s.tier:<8} scope={s.scope:<4} mode={s.mode:<6} fatal={int(s.fatal)}  env={env_s}")
        elif cmd == "scenarios":
            for name, desc in SCENARIOS:
                print(f"{name:<24} {desc}")
        else:
            raise TurtleError(f"unknown command '{cmd}' (run './turtle help')", 2)
        return 0
    except TurtleError as exc:
        if str(exc):
            sys.stderr.write(f"turtle: {exc}\n")
        return exc.code
    except KeyboardInterrupt:
        sys.stderr.write("\nturtle: interrupted\n")
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
