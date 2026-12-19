"""Command-line interface for turtle-shell (./turtle)."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import List, Optional

from . import copr, laptop, settings, vms
from .config import TurtleError, dim, fail, info, load_tests, ok, repo_root, source_dir, state_root, step
from .locks import Lease, LockManager, is_mine, require_owner, resolve_owner

HELP = """\
turtle: build and test Turtle Shell in throwaway VMs, and deploy it to a test device.

Run it from any checkout or worktree: the VM pool, logs and screenshots live in
the main checkout's _work/, and the code tested is the checkout you run it from.

Tests (each command takes a free VM, and gives it back when done):
  ./turtle vm test <name|file.js>...       sync, build and run tests on one VM
        [--vm VM] [--bg striped|PATH] [--mode user|turtle] [--fatal 0|1]
        [--push LOCAL:REMOTE ...] [--clean-build] [--no-sync] [--no-build]
        [--no-shots] [--wait SECS]
  ./turtle vm session [same options]       real-app turtleSession (Nautilus + Text Editor);
                                           a pass is required before a laptop deploy
  ./turtle vm suite [--all] [--bg ..] [--no-sync] [--no-build] [--wait SECS]
                                           core tests + turtleSession across all free VMs
                                           (--all adds the settled and upstream tiers)
  ./turtle vm negative-test <test> (--revert REF | --patch FILE) [--allow-dirty] [--vm VM]
                                           check the test fails without your fix
  ./turtle vm probe <scenario> [--eval JS|file.js] [--push LOCAL:REMOTE ...]
        [--bg ..] [--mode ..] [--vm VM]    start a scenario and take screenshots
  ./turtle tests | scenarios               list tests (tests.list) or probe scenarios

VMs:
  ./turtle vm status                       VMs, snapshots and locks
  ./turtle vm ssh [VM] [--] CMD...         run a command in a VM (default: the one you hold)
  ./turtle vm push [VM] LOCAL REMOTE       copy a file into a VM
  ./turtle vm pull [VM] REMOTE LOCAL       copy a file out of a VM
  ./turtle vm sync [VM]                    copy this checkout into the VM
  ./turtle vm build [VM] [--clean] [--no-sync] [--settings]
                                           --settings: also Turtle Settings (~/settings-prefix)
  ./turtle vm up [VM] | down [VM|all]      start / power off (down skips VMs others hold)
  ./turtle vm init [--count N|auto] [--force]
                                           first-time setup from the base image
                                           (see docs/turtle/vm-setup.md)
  ./turtle vm scale <N|auto> [--cpus C] [--memory 4G] [--dry-run]
  ./turtle vm snapshot list | save NAME | restore NAME | delete NAME [--vm VM] [--up]
  ./turtle vm reset [VM] [--up]            restore the 'clean' snapshot

Locks (agents share the VMs and the laptop through a FIFO queue):
  ./turtle lock status
  ./turtle lock acquire <vm|vmN|laptop> [--wait SECS] [--note TEXT] [--quiet]
                                           keep the same VM across several commands
  ./turtle lock release [vm|vmN|laptop|all] [--force]

Test device (laptop.host in .turtle.local.json; runs turtle-tools/laptop/turtlectl):
  ./turtle laptop status | builds          versions, live build, sessions (read-only)
  ./turtle laptop logs [--raw] [--build] [journalctl args...]
                                           turtle user's journal, filtered (--raw: all of it,
                                           e.g. --raw -b -1 for the previous boot;
                                           --build: newest build log)
  ./turtle laptop deploy [--skip-session-check]
                                           sync + build + smoke test + make it live
  ./turtle laptop rollback [ID]            switch back to the previous build
  ./turtle laptop sync | build | test [names...]
  ./turtle laptop prune [KEEP] | image | stop

Other:
  ./turtle copr status [--project OWNER/PROJECT] [--limit N]
                                           latest COPR builds vs origin/main
  ./turtle copr build [--force] [--watch] [--via auto|webhook|cli|gh]
                                           manually trigger a COPR nightly rebuild
  ./turtle ref status | sync [names...]    read-only reference clones in ref/ (turtle-tools/refs.json)
  ./turtle settings vendor <tag> [--branch NAME]
                                           add a gnome-control-center snapshot to vendor/gnome-control-center

Global options (before the command):
  --src PATH       test another checkout (default: the one you're in)
  --owner NAME     lock identity (default: $TURTLE_LOCK_OWNER, an agent session id,
                   or human-$USER in a terminal)
"""


def _extract_global(argv: List[str]) -> tuple[dict, List[str]]:
    """Pull --src/--owner out of argv, leaving anything after `--` alone."""
    g = {"src": None, "owner": None}
    rest: List[str] = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--":
            rest.extend(argv[i:])
            break
        if a in ("--src", "--owner") and i + 1 < len(argv):
            g[a[2:]] = argv[i + 1]
            i += 2
        elif a.startswith("--src=") or a.startswith("--owner="):
            key, _, val = a[2:].partition("=")
            g[key] = val
            i += 1
        else:
            rest.append(a)
            i += 1
    return g, rest


def _run_lock(args: List[str], owner: Optional[str]) -> None:
    locks = LockManager()
    action = args[0] if args else "status"
    rest = args[1:]
    if action == "status":
        print(locks.status_text(rest[0] if rest else None), end="")
        return
    if action == "acquire":
        p = argparse.ArgumentParser(prog="./turtle lock acquire")
        p.add_argument("target", nargs="?", default="vm")
        p.add_argument("--wait", type=int, default=0)
        p.add_argument("--note", default="")
        p.add_argument("-q", "--quiet", action="store_true")
        ns = p.parse_args(rest)
        locks.acquire(ns.target, require_owner(owner), wait_secs=ns.wait, note=ns.note, quiet=ns.quiet)
        return
    if action == "release":
        p = argparse.ArgumentParser(prog="./turtle lock release")
        p.add_argument("target", nargs="?", default="all")
        p.add_argument("--force", action="store_true")
        ns = p.parse_args(rest)
        who = resolve_owner(owner)
        if not who and not ns.force:
            require_owner(owner)
        locks.release(ns.target, who, force=ns.force)
        return
    raise TurtleError(f"unknown lock command '{action}' (status, acquire, release)", 2)


def _default_vm(locks: LockManager, owner: Optional[str]) -> str:
    """The VM this owner holds (also from a running command), else the first VM."""
    who = resolve_owner(owner)
    if who:
        held = locks.held_by(who, "vm", exact=False)
        if held:
            return held[0]
    return locks.vm_names[0]


def _split_vm_arg(locks: LockManager, rest: List[str], owner: Optional[str]) -> tuple[str, List[str]]:
    if rest and rest[0] in locks.vm_names:
        return rest[0], rest[1:]
    return _default_vm(locks, owner), rest


def _vm_access(locks: LockManager, vm: str, owner: Optional[str], note: str) -> Lease:
    """A lease on `vm` for a short command; refuses a VM someone else holds."""
    who = require_owner(owner)
    h = locks.holder(vm)
    if h is not None and not is_mine(h.owner, who):
        raise TurtleError(f"{vm} is held by {h.owner} ({h.note}); pick another VM or wait ('./turtle lock status')", 1)
    lease = Lease(locks, who)
    if h is None:
        lease.take(vm, wait_secs=0, note=note)
    return lease


def _run_vm(args: List[str], src: Optional[str], owner: Optional[str]) -> None:
    if not args:
        vms.cmd_status()
        return
    sub, rest = args[0], args[1:]

    if sub == "status":
        vms.cmd_status()
        return
    if sub == "init":
        p = argparse.ArgumentParser(prog="./turtle vm init")
        p.add_argument("--force", action="store_true", help="re-copy the base image over existing VM disks")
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
        p.add_argument("-n", "--dry-run", action="store_true", help="show the recommendation only")
        ns = p.parse_args(rest)
        vms.cmd_scale(ns.count, cpus=ns.cpus, memory=ns.memory, dry_run=ns.dry_run)
        return

    locks = LockManager()
    if sub == "up":
        vm, _ = _split_vm_arg(locks, rest, owner)
        vms.ensure_vm_up(vm)
        return
    if sub == "down":
        target = rest[0] if rest else "all"
        who = resolve_owner(owner)
        for vm in (locks.vm_names if target == "all" else [target]):
            if vm not in locks.vm_names:
                raise TurtleError(f"unknown VM '{vm}' (valid: {', '.join(locks.vm_names)})", 2)
            h = locks.holder(vm)
            if h is not None and not (who and is_mine(h.owner, who)):
                print(dim(f"{vm}: skipped, held by {h.owner} ({h.note})"))
                continue
            vms.stop_vm(vm)
        return
    if sub == "ssh":
        vm, cmd_parts = _split_vm_arg(locks, rest, owner)
        if cmd_parts and cmd_parts[0] == "--":
            cmd_parts = cmd_parts[1:]
        if not cmd_parts:
            raise TurtleError("usage: ./turtle vm ssh [VM] [--] CMD...", 2)
        with _vm_access(locks, vm, owner, "vm ssh"):
            vms.ensure_vm_up(vm)
            # Like ssh itself, the words are joined and run by the VM's shell.
            res = vms.ssh_run(vm, " ".join(cmd_parts), capture=False, check=False)
        if res.returncode != 0:
            raise TurtleError("", res.returncode)
        return
    if sub in ("push", "pull"):
        vm, paths = _split_vm_arg(locks, rest, owner)
        if len(paths) != 2:
            raise TurtleError(f"usage: ./turtle vm {sub} [VM] {'LOCAL REMOTE' if sub == 'push' else 'REMOTE LOCAL'}", 2)
        with _vm_access(locks, vm, owner, f"vm {sub}"):
            vms.ensure_vm_up(vm)
            if sub == "push":
                vms.push_file(vm, Path(paths[0]), paths[1])
            else:
                vms.pull_file(vm, paths[0], Path(paths[1]))
        print(ok(f"copied ({vm})"))
        return
    if sub == "sync":
        vm, _ = _split_vm_arg(locks, rest, owner)
        with _vm_access(locks, vm, owner, "vm sync"):
            vms.sync_vm(vm, source_dir(src))
        print(ok(f"synced {vm}"))
        return
    if sub == "build":
        p = argparse.ArgumentParser(prog="./turtle vm build")
        p.add_argument("vm", nargs="?")
        p.add_argument("--clean", action="store_true", help="delete the build dir first")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--settings", action="store_true", help="also build Turtle Settings")
        ns = p.parse_args(rest)
        vm = ns.vm or _default_vm(locks, owner)
        with _vm_access(locks, vm, owner, "vm build"):
            vms.build_vm(vm, source_dir(src), clean=ns.clean, do_sync=not ns.no_sync)
            if ns.settings:
                vms.build_settings_vm(vm, source_dir(src), clean=ns.clean)
        print(ok(f"built on {vm}"))
        return
    if sub in ("test", "session"):
        p = argparse.ArgumentParser(prog=f"./turtle vm {sub}")
        if sub == "test":
            p.add_argument("tests", nargs="+")
        p.add_argument("--vm", default=None)
        p.add_argument("--mode", choices=["user", "turtle"], default=None)
        p.add_argument("--fatal", type=int, choices=[0, 1], default=None)
        p.add_argument("--bg", default="default", help="default, striped, or a path in the VM")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--clean-build", action="store_true", help="delete the VM's build dir first")
        p.add_argument("--no-shots", action="store_true", help="skip screenshots (except turtleSession)")
        p.add_argument("--push", action="append", default=[], metavar="LOCAL:REMOTE",
                       help="copy a local file or directory into the same VM before running (repeatable)")
        p.add_argument("--wait", type=int, default=300, help="seconds to wait for a free VM")
        ns = p.parse_args(rest)
        vms.cmd_test(
            ["turtleSession"] if sub == "session" else ns.tests,
            vm=ns.vm,
            src_override=src,
            mode=ns.mode,
            fatal=(bool(ns.fatal) if ns.fatal is not None else None),
            bg=ns.bg,
            do_sync=not ns.no_sync,
            do_build=not ns.no_build,
            clean_build=ns.clean_build,
            capture_shots=not ns.no_shots,
            pushes=ns.push,
            wait_secs=ns.wait,
            owner=owner,
        )
        return
    if sub == "suite":
        p = argparse.ArgumentParser(prog="./turtle vm suite")
        p.add_argument("--all", action="store_true", help="include the settled and upstream tiers")
        p.add_argument("--bg", default="default")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--wait", type=int, default=300, help="seconds to wait for a free VM")
        ns = p.parse_args(rest)
        vms.cmd_suite(
            include_all=ns.all,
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
        p.add_argument("scenario", help=", ".join(n for n, _ in vms.SCENARIOS))
        p.add_argument("--eval", dest="eval_arg", default=None, help="inline async JS or path to a .js module")
        p.add_argument("--mode", choices=["user", "turtle"], default="turtle")
        p.add_argument("--bg", default="striped")
        p.add_argument("--vm", default=None)
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--no-build", action="store_true")
        p.add_argument("--push", action="append", default=[], metavar="LOCAL:REMOTE",
                       help="copy a local file or directory into the same VM before running (repeatable)")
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
            pushes=ns.push,
            wait_secs=ns.wait,
            owner=owner,
        )
        return
    if sub == "negative-test":
        p = argparse.ArgumentParser(prog="./turtle vm negative-test")
        p.add_argument("test")
        p.add_argument("--revert", default=None, help="git ref before the fix (e.g. HEAD~1)")
        p.add_argument("--patch", default=None, help="diff that disables the fix")
        p.add_argument("--allow-dirty", action="store_true",
                       help="allow --revert <non-HEAD> even when tracked shell files have uncommitted edits")
        p.add_argument("--vm", default=None)
        p.add_argument("--wait", type=int, default=300)
        ns = p.parse_args(rest)
        vms.cmd_negative_test(
            ns.test,
            revert_ref=ns.revert,
            patch_file=ns.patch,
            allow_dirty=ns.allow_dirty,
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
        p.add_argument("--up", action="store_true", help="boot the VM afterwards")
        ns = p.parse_args(rest)
        vms.cmd_snapshot(ns.action, ns.name, ns.vm, ns.up, owner)
        return
    if sub == "reset":
        p = argparse.ArgumentParser(prog="./turtle vm reset")
        p.add_argument("vm", nargs="?")
        p.add_argument("--up", action="store_true", help="boot the VM afterwards")
        ns = p.parse_args(rest)
        vms.cmd_snapshot("restore", "clean", ns.vm, ns.up, owner)
        return

    raise TurtleError(f"unknown vm command '{sub}' (run './turtle help')", 2)


def _run_laptop(args: List[str], src: Optional[str], owner: Optional[str]) -> None:
    sub, rest = (args[0], args[1:]) if args else ("status", [])

    if sub == "status":
        laptop.cmd_status()
        return
    if sub == "builds":
        laptop.cmd_builds()
        return
    if sub == "logs":
        raw = "--raw" in rest
        build = "--build" in rest
        extra = [a for a in rest if a not in ("--raw", "--build")]
        laptop.cmd_logs(raw=raw, build=build, extra_args=extra)
        return

    p = argparse.ArgumentParser(prog=f"./turtle laptop {sub}")
    p.add_argument("--wait", type=int, default=300, help="seconds to wait for the laptop lock")
    if sub == "sync":
        ns = p.parse_args(rest)
        laptop.cmd_sync(src, ns.wait, owner)
        return
    if sub == "build":
        ns = p.parse_args(rest)
        laptop.cmd_build(src, ns.wait, owner)
        return
    if sub == "test":
        p.add_argument("tests", nargs="*")
        ns = p.parse_args(rest)
        laptop.cmd_test(ns.tests, ns.wait, owner)
        return
    if sub == "deploy":
        p.add_argument("--skip-session-check", action="store_true",
                       help="deploy without a turtleSession pass (only when the user says so)")
        ns = p.parse_args(rest)
        laptop.cmd_deploy(src_override=src, skip_session_check=ns.skip_session_check,
                          wait_secs=ns.wait, owner=owner)
        return
    if sub == "rollback":
        p.add_argument("id", nargs="?")
        ns = p.parse_args(rest)
        laptop.cmd_rollback(ns.id, ns.wait, owner)
        return
    if sub in ("prune", "image", "stop"):
        laptop.cmd_simple(sub, rest, 300, owner)
        return

    raise TurtleError(f"unknown laptop command '{sub}' (run './turtle help')", 2)


def _run_copr(args: List[str], src: Optional[str]) -> None:
    sub, rest = (args[0], args[1:]) if args else ("status", [])
    if sub == "status":
        p = argparse.ArgumentParser(prog="./turtle copr status")
        p.add_argument("--project", default=None, help="OWNER/PROJECT (default from .turtle.local.json or rylydou/turtle-shell-nightly)")
        p.add_argument("--limit", type=int, default=5, help="number of recent builds to show")
        ns = p.parse_args(rest)
        copr.cmd_status(src_override=src, project_override=ns.project, limit=ns.limit)
        return
    if sub == "build":
        p = argparse.ArgumentParser(prog="./turtle copr build")
        p.add_argument("--project", default=None, help="OWNER/PROJECT")
        p.add_argument("--force", action="store_true", help="rebuild even if origin/main was already built")
        p.add_argument("--watch", action="store_true", help="wait and stream build state until completion")
        p.add_argument("--via", choices=("auto", "webhook", "cli", "gh"), default="auto",
                       help="how to trigger COPR (default: auto)")
        ns = p.parse_args(rest)
        copr.cmd_build(src_override=src, project_override=ns.project,
                       force=ns.force, watch=ns.watch, via=ns.via)
        return
    raise TurtleError(f"unknown copr command '{sub}' (status, build)", 2)


def _run_ref(args: List[str]) -> None:
    with (repo_root() / "turtle-tools" / "refs.json").open("r", encoding="utf-8") as fh:
        refs = json.load(fh)
    ref_dir = state_root() / "ref"
    action = args[0] if args else "status"
    names = args[1:] or list(refs.keys())
    for name in names:
        if name not in refs:
            raise TurtleError(f"unknown ref '{name}' (valid: {', '.join(refs.keys())})", 2)

    if action == "status":
        for name in names:
            target = ref_dir / name
            if not (target / ".git").exists():
                print(f"  {name:<18} {dim('missing')}  ({refs[name]['ref']})")
                continue
            head = subprocess.run(
                ["git", "-C", str(target), "log", "-1", "--oneline"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=False,
            ).stdout.strip() or "unknown"
            print(f"  {name:<18} {ok('present')}  {dim(head)}")
        return

    if action == "sync":
        ref_dir.mkdir(parents=True, exist_ok=True)
        failed: List[str] = []
        for name in names:
            spec = refs[name]
            target = ref_dir / name
            if not (target / ".git").exists():
                step(f"cloning {info(name)} ({spec['ref']}) -> {target}")
                cmds = [["git", "clone", "--depth=1", "--branch", spec["ref"], spec["url"], str(target)]]
            else:
                step(f"updating {info(name)} ({spec['ref']})")
                cmds = [["git", "-C", str(target), "fetch", "--depth=1", "origin", spec["ref"]],
                        ["git", "-C", str(target), "checkout", "--quiet", "FETCH_HEAD"]]
            for cmd in cmds:
                if subprocess.run(cmd, check=False).returncode != 0:
                    failed.append(name)
                    break
        if failed:
            raise TurtleError(f"failed to sync: {', '.join(failed)}")
        print(ok("reference repos synced"))
        return

    raise TurtleError(f"unknown ref command '{action}' (status, sync)", 2)


def main(argv: Optional[List[str]] = None) -> int:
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
        elif cmd == "copr":
            _run_copr(rest, g["src"])
        elif cmd == "ref":
            _run_ref(rest)
        elif cmd == "settings":
            settings.run(rest, g["src"])
        elif cmd == "tests":
            for s in load_tests(source_dir(g["src"])).values():
                env_s = " ".join(f"{k}={v}" for k, v in s.env.items()) or "-"
                tier = fail(s.tier) if s.tier == "broken" else s.tier
                print(f"{s.name:<24} tier={tier:<8} scope={s.scope:<4} mode={s.mode:<6} fatal={int(s.fatal)}  env={env_s}")
        elif cmd == "scenarios":
            for name, desc in vms.SCENARIOS:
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
