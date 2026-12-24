"""VM pool, snapshots, and running tests, scenarios and probes in the VMs."""

from __future__ import annotations

import concurrent.futures
import json
import os
import queue
import re
import shlex
import shutil
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from .config import (
    TestSpec,
    TurtleError,
    dim,
    fail,
    info,
    load_targets,
    load_tests,
    local_targets_path,
    lock_dir,
    ok,
    source_dir,
    source_fingerprint,
    state_root,
    step,
    warn,
    work_dir,
)
from .locks import Lease, LockManager, require_owner

NOISE_RE = re.compile(r"GDM|VolumeMonitor|dbus\.proxies|TimeLimits|MESA|IBUS-WARNING")
INTERESTING_RE = re.compile(
    r"error|warn|critical|test ok|test:|test failed|session test|layout test|probe|scenario|"
    r"turtle-|exception|at .*\.js:|helper|FAIL|PASS",
    re.IGNORECASE,
)


def vms_root() -> Path:
    p = work_dir() / "vms"
    p.mkdir(parents=True, exist_ok=True)
    return p


def snapshots_dir() -> Path:
    p = vms_root() / "snapshots"
    p.mkdir(parents=True, exist_ok=True)
    return p


def shots_root() -> Path:
    p = work_dir() / "shots"
    p.mkdir(parents=True, exist_ok=True)
    return p


# Scenarios for `./turtle vm probe` (implemented in vm/scenarios/run-scenario.js).
SCENARIOS = [
    ("dual-side-by-side", "2 monitors side by side (1280x720 each), 2 GTK windows"),
    ("overview-transition", "normal window + striped wallpaper, desktop/mid/open overview shots"),
    ("real-apps", "turtle session mode with pre-launched Nautilus + Text Editor services"),
]


def session_pass_path(tree: str) -> Path:
    """Where a passing turtleSession run is recorded, one file per code tree.

    Keyed on the code itself (see config.source_fingerprint), so agents on
    different branches never overwrite each other's record.
    """
    d = work_dir() / "session-pass"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{tree}.json"


def _vm_cfg(name: str) -> dict:
    cfg = load_targets()
    vms = cfg.get("vms", {})
    if name not in vms:
        raise TurtleError(f"unknown VM '{name}' (valid: {', '.join(vms.keys())})", 2)
    return vms[name]


def _template_cfg() -> dict:
    return load_targets()["vm_template"]


def _vm_dir(name: str) -> Path:
    return vms_root() / name


def _ssh_key() -> Path:
    local = vms_root() / "vm_key"
    if local.is_file():
        return local
    tpl = _template_cfg()
    return Path(tpl["dir"]).expanduser() / tpl["ssh_key"]


def _ssh_control_path(name: str) -> Path:
    d = lock_dir() / "ssh"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"cm-{name}.sock"


def _close_ssh_control(name: str) -> None:
    sock = _ssh_control_path(name)
    if not sock.exists():
        return
    cfg = _vm_cfg(name)
    tpl = _template_cfg()
    subprocess.run(
        [
            "ssh", "-q", "-O", "exit",
            "-o", f"ControlPath={sock}",
            "-p", str(cfg["port"]),
            f"{tpl['user']}@127.0.0.1",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    sock.unlink(missing_ok=True)


def _ssh_base(name: str, *, multiplex: bool = True) -> List[str]:
    cfg = _vm_cfg(name)
    tpl = _template_cfg()
    cmd = [
        "ssh",
        "-q",
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
        "-o", "LogLevel=ERROR",
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=5",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=4",
    ]
    if multiplex:
        sock = _ssh_control_path(name)
        cmd.extend([
            "-o", "ControlMaster=auto",
            "-o", f"ControlPath={sock}",
            "-o", "ControlPersist=120",
        ])
    else:
        cmd.extend([
            "-o", "ControlMaster=no",
            "-o", "ControlPath=none",
        ])
    cmd.extend([
        "-p", str(cfg["port"]),
        "-i", str(_ssh_key()),
        f"{tpl['user']}@127.0.0.1",
    ])
    return cmd


def _ssh_rsh(name: str) -> str:
    cfg = _vm_cfg(name)
    sock = _ssh_control_path(name)
    return (
        f"ssh -q -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "
        f"-o LogLevel=ERROR -o BatchMode=yes -o ServerAliveInterval=15 -o ControlMaster=auto "
        f"-o ControlPath={shlex.quote(str(sock))} -o ControlPersist=120 "
        f"-p {cfg['port']} -i {shlex.quote(str(_ssh_key()))}"
    )


def _backing_file_of(qcow2: Path) -> Optional[Path]:
    res = subprocess.run(
        ["qemu-img", "info", "--output=json", str(qcow2)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        return None
    try:
        data = json.loads(res.stdout)
    except json.JSONDecodeError:
        return None
    full = data.get("full-backing-filename") or data.get("backing-filename")
    if not full:
        return None
    p = Path(full)
    if not p.is_absolute():
        p = (qcow2.parent / p).resolve()
    return p


def _ensure_backing_link(target_dir: Path, source_disk: Path) -> None:
    backing = _backing_file_of(source_disk)
    if backing and backing.exists():
        link = target_dir / backing.name
        if not link.exists():
            link.symlink_to(backing)


def _reflink_copy(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(
        ["cp", "--reflink=auto", "-f", str(src), str(dst)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"copy failed ({src} -> {dst}): {res.stderr.strip()}")
    _ensure_backing_link(dst.parent, src)


def is_vm_running(name: str) -> bool:
    pidfile = _vm_dir(name) / "vm.pid"
    if not pidfile.is_file():
        return False
    try:
        pid = int(pidfile.read_text(encoding="utf-8").strip())
        os.kill(pid, 0)
        return True
    except (ValueError, OSError):
        return False


def is_ssh_ready(name: str) -> bool:
    res = subprocess.run(
        [*_ssh_base(name), "true"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return res.returncode == 0


def ssh_run(
    name: str,
    cmd: str,
    capture: bool = False,
    check: bool = True,
    *,
    multiplex: bool = True,
) -> subprocess.CompletedProcess:
    res = subprocess.run(
        [*_ssh_base(name, multiplex=multiplex), cmd],
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
        text=True,
        check=False,
    )
    # A stale or overloaded ControlMaster socket exits 255 with empty output.
    # Tear it down and retry once on a direct SSH connection.
    if multiplex and res.returncode == 255:
        _close_ssh_control(name)
        res = subprocess.run(
            [*_ssh_base(name, multiplex=False), cmd],
            stdout=subprocess.PIPE if capture else None,
            stderr=subprocess.STDOUT if capture else None,
            text=True,
            check=False,
        )
    if check and res.returncode != 0:
        out = (res.stdout or "").strip()
        raise TurtleError(f"{name}: command failed (rc={res.returncode})" + (f"\n{out}" if out else ""), res.returncode)
    return res


def vm_lease(owner: Optional[str]) -> Lease:
    return Lease(LockManager(), require_owner(owner))


def _save_targets(cfg: dict) -> None:
    path = local_targets_path()
    path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")


def _parse_mem_gib(mem_str: str) -> float:
    m = re.match(r"^\s*(\d+(?:\.\d+)?)\s*([GMK]?)i?B?\s*$", mem_str, re.IGNORECASE)
    if not m:
        raise TurtleError(f"invalid memory size '{mem_str}' (use e.g. 4G, 6G, 4096M)", 2)
    val = float(m.group(1))
    unit = m.group(2).upper()
    if unit == "M":
        return val / 1024.0
    if unit == "K":
        return val / (1024.0 * 1024.0)
    return val


def detect_host_resources() -> dict:
    threads = os.cpu_count() or 4
    cores = threads
    try:
        out = subprocess.run(["lscpu"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=False).stdout
        c_match = re.search(r"Core\(s\) per socket:\s*(\d+)", out)
        s_match = re.search(r"Socket\(s\):\s*(\d+)", out)
        if c_match and s_match:
            cores = int(c_match.group(1)) * int(s_match.group(1))
    except OSError:
        pass

    total_gib = 8.0
    avail_gib = 4.0
    try:
        meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
        t_m = re.search(r"^MemTotal:\s*(\d+)\s*kB", meminfo, re.MULTILINE)
        a_m = re.search(r"^MemAvailable:\s*(\d+)\s*kB", meminfo, re.MULTILINE)
        if t_m:
            total_gib = int(t_m.group(1)) / (1024.0 * 1024.0)
        if a_m:
            avail_gib = int(a_m.group(1)) / (1024.0 * 1024.0)
    except OSError:
        pass

    free_disk_gib = shutil.disk_usage(state_root()).free / (1024.0 ** 3)
    return {
        "threads": threads,
        "cores": cores,
        "total_ram_gib": round(total_gib, 1),
        "avail_ram_gib": round(avail_gib, 1),
        "free_disk_gib": round(free_disk_gib, 1),
    }


def recommend_pool(
    cpus_override: Optional[int] = None,
    memory_override: Optional[str] = None,
) -> dict:
    """Compute a comfortable VM count and per-VM sizing for this host."""
    host = detect_host_resources()
    threads = host["threads"]
    total_ram = host["total_ram_gib"]

    # Reserve ~25% of host threads (min 2) and ~30% of RAM (min 8 GiB) so the daily-driver desktop stays responsive.
    usable_threads = max(2, threads - max(2, threads // 4))
    usable_ram = max(4.0, total_ram - max(8.0, total_ram * 0.30))

    # Measured peak on turtleSession (Nautilus + Text Editor + gnome-shell + llvmpipe): ~2.5 GiB RSS, ~53 MB build dir.
    # 4 GiB gives comfortable headroom for both real-app tests and full C/ninja builds.
    if memory_override:
        mem_str = memory_override
        mem_gib = _parse_mem_gib(memory_override)
    else:
        mem_gib = 4.0 if total_ram >= 16.0 else 3.0
        mem_str = f"{int(mem_gib)}G"

    if cpus_override is not None:
        if cpus_override < 1 or cpus_override > threads:
            raise TurtleError(f"--cpus must be between 1 and {threads}", 2)
        vcpus = cpus_override
    else:
        vcpus = 4 if threads >= 12 else (2 if threads >= 6 else 1)

    by_cpu = max(1, usable_threads // vcpus)
    by_ram = max(1, int(usable_ram // mem_gib))
    count = max(1, min(by_cpu, by_ram, 8))

    return {
        "host": host,
        "count": count,
        "cpus": vcpus,
        "memory": mem_str,
        "memory_gib": mem_gib,
        "usable_threads": usable_threads,
        "usable_ram_gib": round(usable_ram, 1),
        "by_cpu": by_cpu,
        "by_ram": by_ram,
    }


def _vm_rss_mib(name: str) -> Optional[int]:
    pidfile = _vm_dir(name) / "vm.pid"
    if not pidfile.is_file():
        return None
    try:
        pid = int(pidfile.read_text(encoding="utf-8").strip())
        status = Path(f"/proc/{pid}/status").read_text(encoding="utf-8")
        m = re.search(r"^VmRSS:\s*(\d+)\s*kB", status, re.MULTILINE)
        return int(m.group(1)) // 1024 if m else None
    except (OSError, ValueError):
        return None


# ---- Pool init, scaling & lifecycle ----

def cmd_init(
    force: bool = False,
    count_spec: Optional[str] = None,
    cpus: Optional[int] = None,
    memory: Optional[str] = None,
) -> None:
    if count_spec is not None or cpus is not None or memory is not None:
        cmd_scale(count_spec or "auto", cpus=cpus, memory=memory, dry_run=False, force_init=force)
        return
    _init_disks(force=force)


def _init_disks(force: bool = False) -> None:
    tpl = _template_cfg()
    tpl_dir = Path(tpl["dir"]).expanduser()
    tpl_disk = tpl_dir / tpl["disk"]
    tpl_seed = tpl_dir / tpl["seed"]
    tpl_key = tpl_dir / tpl["ssh_key"]

    for req in (tpl_disk, tpl_seed, tpl_key):
        if not req.is_file():
            raise TurtleError(f"VM template missing required file: {req}")

    # Refuse to snapshot a live legacy VM disk.
    legacy_pid = tpl_dir / "vm.pid"
    if legacy_pid.is_file():
        try:
            pid = int(legacy_pid.read_text(encoding="utf-8").strip())
            os.kill(pid, 0)
            raise TurtleError(
                f"the base VM in {tpl_dir} is running (pid {pid}); power it off first "
                f"so clean.qcow2 is consistent"
            )
        except (ValueError, ProcessLookupError):
            pass

    clean = snapshots_dir() / "clean.qcow2"
    if clean.exists() and not force:
        step(f"clean snapshot already exists: {clean} (use --force to refresh from template)")
    else:
        step(f"creating CoW clean snapshot from {tpl_disk}")
        _reflink_copy(tpl_disk, clean)

    dst_key = vms_root() / "vm_key"
    shutil.copy2(tpl_key, dst_key)
    os.chmod(dst_key, 0o600)
    dst_seed = vms_root() / "seed.img"
    if not dst_seed.exists() or force:
        shutil.copy2(tpl_seed, dst_seed)

    cfg = load_targets()
    for name in cfg["vms"]:
        vdir = _vm_dir(name)
        vdir.mkdir(parents=True, exist_ok=True)
        disk = vdir / "disk.qcow2"
        if disk.exists() and not force:
            step(f"{name}: disk already initialized ({disk})")
            _ensure_backing_link(vdir, clean)
            continue
        if is_vm_running(name):
            raise TurtleError(f"{name} is currently running; stop it first ('./turtle vm down {name}')")
        step(f"cloning {name} disk from clean snapshot (CoW reflink)")
        _reflink_copy(clean, disk)

    print(ok("VM pool initialized:") + f" {', '.join(cfg['vms'].keys())} (snapshots in {snapshots_dir()})")


def cmd_scale(
    spec: str,
    *,
    cpus: Optional[int] = None,
    memory: Optional[str] = None,
    dry_run: bool = False,
    force_init: bool = False,
) -> None:
    rec = recommend_pool(cpus_override=cpus, memory_override=memory)
    host = rec["host"]

    if spec == "auto":
        count = rec["count"]
        vcpus = rec["cpus"]
        mem_str = rec["memory"]
        mem_gib = rec["memory_gib"]
    else:
        try:
            count = int(spec)
        except ValueError:
            raise TurtleError(f"invalid VM count '{spec}' (use a positive integer or 'auto')", 2)
        if count < 1 or count > 16:
            raise TurtleError("VM count must be between 1 and 16", 2)
        vcpus = cpus if cpus is not None else rec["cpus"]
        mem_str = memory if memory is not None else rec["memory"]
        mem_gib = _parse_mem_gib(mem_str)

    print(
        f"{info('Host:')} {host['cores']} cores / {host['threads']} threads, "
        f"{host['total_ram_gib']} GiB RAM ({host['avail_ram_gib']} GiB available), "
        f"{host['free_disk_gib']} GiB free"
    )
    budget = (
        f"[budget: {rec['usable_threads']} threads, {rec['usable_ram_gib']} GiB RAM; "
        f"cpu limit={rec['by_cpu']}, ram limit={rec['by_ram']}]"
    )
    print(
        f"{info('Recommended (auto):')} {rec['count']} VMs × ({rec['cpus']} vCPU, {rec['memory']}) "
        f"{dim(budget)}"
    )
    est_rss = round(count * min(mem_gib, 2.5), 1)
    max_ram = round(count * mem_gib, 1)
    print(
        f"{info('Target pool:')} {count} VM(s) × ({vcpus} vCPU, {mem_str}) -> "
        f"max {count * vcpus} vCPUs / {max_ram} GiB RAM (~{est_rss} GiB typical active RSS)"
    )
    if count * vcpus > host["threads"]:
        print(warn(f"warning: {count * vcpus} total vCPUs oversubscribes {host['threads']} host threads (fine if not all run at once)"))
    if max_ram > host["total_ram_gib"] * 0.8:
        print(warn(f"warning: {max_ram} GiB max RAM is >80% of host RAM ({host['total_ram_gib']} GiB)"))

    if dry_run:
        print(dim("(dry-run: no files changed)"))
        return

    cfg = load_targets()
    old_vms = list(cfg.get("vms", {}).keys())
    new_names = [f"vm{i}" for i in range(1, count + 1)]
    removed = [n for n in old_vms if n not in new_names]

    if removed:
        locks = LockManager()
        with locks._mutex():
            for n in removed:
                h = locks._read_holder(n)
                if h is not None:
                    raise TurtleError(f"cannot remove {n}: currently locked by {h.owner}")
        for n in removed:
            if is_vm_running(n):
                stop_vm(n)
            vdir = _vm_dir(n)
            if vdir.exists():
                step(f"removing {n} directory ({vdir})")
                shutil.rmtree(vdir)

    # Existing VMs keep their port and unit name; new ones continue after them.
    old_cfg = cfg.get("vms", {})
    used_ports = {v.get("port") for n, v in old_cfg.items() if n in new_names}
    next_port = 2222
    new_vms = {}
    for name in new_names:
        port = old_cfg.get(name, {}).get("port")
        if port is None:
            while next_port in used_ports:
                next_port += 1
            port = next_port
            used_ports.add(port)
        new_vms[name] = {
            "port": port,
            "cpus": vcpus,
            "memory": mem_str,
            "unit": old_cfg.get(name, {}).get("unit", f"turtle-vm-{name}"),
        }

    cfg["vms"] = new_vms
    cfg.setdefault("pools", {})["vm"] = new_names
    _save_targets(cfg)
    step(f"updated .turtle.local.json ({len(new_names)} VMs: {', '.join(new_names)})")

    _init_disks(force=force_init)
    print(ok(f"VM pool scaled to {count}:") + f" {', '.join(new_names)} ({vcpus} vCPU, {mem_str} each)")
    running_existing = [n for n in new_names if is_vm_running(n)]
    if running_existing:
        print(dim(f"note: restart running VM(s) ({', '.join(running_existing)}) for new vCPU/RAM settings to apply"))


# Tests abort gnome-shell and ibus-daemon a lot, and each saved core is up to 20 MB of disk writes.
# With Storage=none a crash and its stack trace still reach the VM's journal; only the core file is gone.
# Set on every boot, so VMs reset to an older snapshot get it too.
NO_CORE_FILES = (
    "f=/etc/systemd/coredump.conf.d/50-turtle.conf; [ -f $f ] || "
    "{ sudo mkdir -p ${f%/*} && printf '[Coredump]\\nStorage=none\\n' | sudo tee $f >/dev/null; }"
)


def ensure_vm_up(name: str, wait_ssh: int = 90) -> None:
    vdir = _vm_dir(name)
    disk = vdir / "disk.qcow2"
    if not disk.is_file():
        raise TurtleError(f"{name} is not initialized; run './turtle vm init' first")

    if is_vm_running(name) and is_ssh_ready(name):
        return

    if not is_vm_running(name):
        cfg = _vm_cfg(name)
        seed = vms_root() / "seed.img"
        pidfile = vdir / "vm.pid"
        serial = vdir / "serial.log"
        pidfile.unlink(missing_ok=True)

        step(f"starting {info(name)} via systemd-run ({cfg['unit']}, port {cfg['port']}, {cfg['cpus']} vCPU, {cfg['memory']})")
        # Reset failed unit if a previous run died uncleanly.
        subprocess.run(
            ["systemctl", "--user", "reset-failed", f"{cfg['unit']}.service"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        cmd = [
            "systemd-run",
            "--user",
            f"--unit={cfg['unit']}",
            "--collect",
            "-p", "Type=forking",
            "-p", f"PIDFile={pidfile}",
            f"--working-directory={vdir}",
            "qemu-system-x86_64",
            "-enable-kvm",
            "-cpu", "host",
            "-smp", str(cfg["cpus"]),
            "-m", str(cfg["memory"]),
            # cache=unsafe ignores the guest's flushes, so its writes gather in the host's RAM and reach
            # the SSD in fewer, larger batches. If the host itself crashes, the disk may be corrupt:
            # `./turtle vm reset` restores it.
            "-drive", f"file={disk},if=virtio,cache=unsafe",
            "-drive", f"file={seed},if=virtio,format=raw,readonly=on",
            "-nic", f"user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:{cfg['port']}-:22",
            "-display", "none",
            "-serial", f"file:{serial}",
            "-daemonize",
            "-pidfile", str(pidfile),
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False)
        if res.returncode != 0:
            raise TurtleError(f"failed to start {name}: {res.stdout.strip()}")

    step(f"waiting for SSH on {name} (port {_vm_cfg(name)['port']})...")
    deadline = time.monotonic() + wait_ssh
    while time.monotonic() < deadline:
        if is_ssh_ready(name):
            # vm-run-test.sh refuses to run without this marker (safety belt
            # against running it on a real machine).
            ssh_run(name, "mkdir -p ~/turtle-tools && touch ~/.turtle-vm", capture=True, check=False)
            ssh_run(name, NO_CORE_FILES, capture=True, check=False)
            print(f"{ok('ready')} {name}")
            return
        time.sleep(1.5)
    raise TurtleError(f"timed out waiting for SSH on {name} (check {vdir / 'serial.log'})")


def stop_vm(name: str) -> None:
    if not is_vm_running(name):
        print(f"{name}: already stopped")
        return
    step(f"powering off {name}")
    if is_ssh_ready(name):
        ssh_run(name, "sudo poweroff", capture=True, check=False)
        deadline = time.monotonic() + 20.0
        while time.monotonic() < deadline and is_vm_running(name):
            time.sleep(0.5)
    if is_vm_running(name):
        unit = _vm_cfg(name)["unit"]
        subprocess.run(
            ["systemctl", "--user", "stop", f"{unit}.service"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        time.sleep(1.0)
    (_vm_dir(name) / "vm.pid").unlink(missing_ok=True)
    _close_ssh_control(name)
    print(f"{name}: stopped")


def cmd_status() -> None:
    cfg = load_targets()
    locks = LockManager()
    print(info("VMs:"))
    for name, vc in cfg["vms"].items():
        disk = _vm_dir(name) / "disk.qcow2"
        spec_s = f"{vc['cpus']} vCPU, {vc['memory']}, port {vc['port']}"
        if not disk.is_file():
            state = dim(f"uninitialized ({spec_s}; run './turtle vm init')")
        elif is_vm_running(name):
            ssh = ok("ssh ok") if is_ssh_ready(name) else warn("booting")
            rss = _vm_rss_mib(name)
            rss_s = f", RSS {rss} MiB" if rss is not None else ""
            state = f"{ok('running')} ({ssh}, {spec_s}{rss_s})"
        else:
            state = dim(f"stopped ({spec_s})")
        print(f"  {name:<6} {state}")
    snaps = sorted(p.stem for p in snapshots_dir().glob("*.qcow2") if not p.is_symlink())
    print(info("Snapshots:") + " " + (", ".join(snaps) if snaps else dim("none")))
    print(info("Locks:"))
    for line in locks.status_text().strip().splitlines():
        print(f"  {line}")


# ---- Snapshots ----

def cmd_snapshot(action: str, snap_name: Optional[str], vm: Optional[str], boot_after: bool, owner: Optional[str]) -> None:
    if action == "list":
        snaps = sorted(p for p in snapshots_dir().glob("*.qcow2") if not p.is_symlink())
        if not snaps:
            print("No snapshots yet. Run './turtle vm init' first.")
            return
        for p in snaps:
            st = p.stat()
            ts = datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M")
            gb = st.st_size / (1024 ** 3)
            print(f"  {p.stem:<20} {gb:5.2f} GiB  ({ts})")
        return

    if not snap_name or not re.match(r"^[A-Za-z0-9._-]+$", snap_name):
        raise TurtleError("snapshot name must match [A-Za-z0-9._-]+", 2)

    if action == "delete":
        if snap_name == "clean":
            raise TurtleError("refusing to delete the 'clean' snapshot", 2)
        p = snapshots_dir() / f"{snap_name}.qcow2"
        if not p.is_file():
            raise TurtleError(f"snapshot '{snap_name}' does not exist")
        p.unlink()
        print(f"deleted snapshot '{snap_name}'")
        return

    if action not in ("save", "restore"):
        raise TurtleError(f"unknown snapshot action '{action}' (list, save, restore, delete)", 2)
    with vm_lease(owner) as lease:
        target = lease.take(vm or "vm", wait_secs=300, note=f"snapshot {action} {snap_name}")
        _snapshot_save_restore(action, snap_name, target, boot_after)


def _snapshot_save_restore(action: str, snap_name: str, target: str, boot_after: bool) -> None:
    disk = _vm_dir(target) / "disk.qcow2"
    snap_path = snapshots_dir() / f"{snap_name}.qcow2"

    if action == "save":
        if not disk.is_file():
            raise TurtleError(f"{target} disk not initialized")
        was_running = is_vm_running(target)
        if was_running:
            step(f"stopping {target} before snapshotting (ensures clean filesystem)")
            stop_vm(target)
        step(f"saving snapshot '{snap_name}' from {target} (CoW reflink)")
        _reflink_copy(disk, snap_path)
        # The VM's last writes may still be in RAM only (cache=unsafe): a snapshot has to be on the disk.
        with open(snap_path, "rb") as f:
            os.fsync(f.fileno())
        print(ok(f"saved snapshot '{snap_name}'") + f" -> {snap_path}")
        if boot_after or was_running:
            ensure_vm_up(target)
    elif action == "restore":
        if not snap_path.is_file():
            raise TurtleError(f"snapshot '{snap_name}' does not exist (see './turtle vm snapshot list')")
        if is_vm_running(target):
            stop_vm(target)
        step(f"restoring '{snap_name}' onto {target} (CoW reflink)")
        _reflink_copy(snap_path, disk)
        print(ok(f"restored '{snap_name}' onto {target}"))
        if boot_after:
            ensure_vm_up(target)


# ---- Sync, Build, Test, Probe ----

def sync_vm(name: str, src: Path) -> None:
    ensure_vm_up(name)
    rsh = _ssh_rsh(name)
    tpl = _template_cfg()
    dest_host = f"{tpl['user']}@127.0.0.1"

    # --checksum --no-times: copy only files whose content differs, and give
    # them a fresh mtime in the VM. With the host's mtimes (-a alone), a file
    # older than the VM's last build (another branch, a reverted edit, a
    # restored meson.build) looks up to date and ninja silently keeps the
    # old output: stale JS bundles, schemas, or a build.ninja that still
    # lists deleted sources.
    step(f"syncing {src.name} -> {name}:~/gnome-shell")
    res = subprocess.run(
        [
            "rsync", "-a", "--checksum", "--no-times", "--delete",
            "--exclude", "build",
            "--exclude", "_build",
            "--exclude", "_work",
            "--exclude", "ref",
            "--exclude", ".git",
            "--exclude", ".turtle.local.json",
            "--exclude", "turtle-tools",
            "--exclude", ".agents",
            "--exclude", ".claude",
            "--exclude", "docs",
            "--exclude", "man",
            "--exclude", ".gitlab",
            "--exclude", ".gitlab-ci",
            "--filter", "P subprojects/*/",
            "--filter", "P subprojects/packagecache/",
            # (Settings' downloaded subprojects: gvc)
            "--filter", "P turtle-settings/subprojects/*/",
            "-e", rsh,
            f"{src}/",
            f"{dest_host}:gnome-shell/",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"rsync to {name} failed:\n{res.stdout}")

    # The test runner, wallpaper and scenarios come from the same tree.
    vm_tools = src / "turtle-tools" / "vm"
    res2 = subprocess.run(
        [
            "rsync", "-a", "--delete",
            "-e", rsh,
            f"{vm_tools}/vm-run-test.sh",
            f"{vm_tools}/assets",
            f"{vm_tools}/scenarios",
            f"{dest_host}:turtle-tools/",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    if res2.returncode != 0:
        raise TurtleError(f"rsync tools to {name} failed:\n{res2.stdout}")
    ssh_run(name, "touch ~/.turtle-vm", capture=True, check=False)


def build_vm(name: str, src: Path, clean: bool = False, do_sync: bool = True) -> None:
    if do_sync:
        sync_vm(name, src)
    else:
        ensure_vm_up(name)

    # The VMs are shared, so the last build may be another branch's.
    # Reconfigure when the tree changes, so meson regenerates everything
    # that depends on the file lists (schemas, resources, sources).
    tree_id = f"{src}@{source_fingerprint(src)['branch']}"
    last = ssh_run(name, "cat ~/.turtle-build-src 2>/dev/null", capture=True, check=False).stdout.strip()
    reconfigure = not clean and last != tree_id
    note = " (clean)" if clean else (" (reconfigure: last build was another tree)" if reconfigure and last else "")
    step(f"building gnome-shell on {name}{note}")
    remote = (
        ("rm -rf ~/gnome-shell/build && " if clean else "")
        + "cd ~/gnome-shell && "
        "if [ -f build/build.ninja ]; then "
        + ("meson setup --reconfigure build >~/meson.log 2>&1 || { tail -20 ~/meson.log; exit 1; }; " if reconfigure else ":; ")
        + "else meson setup build -Dtests=true -Dman=false -Dgtk_doc=false -Dextensions_tool=false "
        ">~/meson.log 2>&1 || { tail -20 ~/meson.log; exit 1; }; fi && "
        "(ninja -C build > ~/ninja.log 2>&1 || { echo '=== ninja error ==='; "
        "grep -B2 -A8 -E 'Error|error:|FAILED:' ~/ninja.log | head -40; exit 1; }) && "
        f"echo {shlex.quote(tree_id)} > ~/.turtle-build-src"
    )
    ssh_run(name, remote, capture=False, check=True)


# Turtle Settings (turtle-settings/) builds into its own prefix in the VM,
# only for tests that start it (TURTLE_SETTINGS_APP=1 in tests.list). Tests
# find it through $TURTLE_SETTINGS_PREFIX (vm-run-test.sh).
SETTINGS_BUILD = "~/settings-build"
SETTINGS_PREFIX = "~/settings-prefix"


def needs_settings(spec: Optional[TestSpec]) -> bool:
    return bool(spec and spec.env.get("TURTLE_SETTINGS_APP") == "1")


def build_settings_vm(name: str, src: Path, clean: bool = False) -> None:
    """Build and install turtle-settings in `name` (after build_vm synced it)."""
    tree_id = f"{src}@{source_fingerprint(src)['branch']}"
    last = ssh_run(name, "cat ~/.turtle-settings-build-src 2>/dev/null", capture=True, check=False).stdout.strip()
    reconfigure = not clean and last != tree_id
    note = " (clean)" if clean else (" (reconfigure: last build was another tree)" if reconfigure and last else "")
    step(f"building Turtle Settings on {name}{note}")
    b, p = SETTINGS_BUILD, SETTINGS_PREFIX
    remote = (
        (f"rm -rf {b} && " if clean else "")
        + f"if [ -f {b}/build.ninja ]; then "
        + (f"meson setup --reconfigure {b} ~/gnome-shell/turtle-settings >~/settings-meson.log 2>&1 "
           "|| { tail -20 ~/settings-meson.log; exit 1; }; " if reconfigure else ":; ")
        + f"else meson setup {b} ~/gnome-shell/turtle-settings --prefix=$HOME/settings-prefix "
        "-Dtests=false -Ddocumentation=false -Dsnap=false -Dmalcontent=false "
        ">~/settings-meson.log 2>&1 || { tail -20 ~/settings-meson.log; exit 1; }; fi && "
        f"(ninja -C {b} > ~/settings-ninja.log 2>&1 || {{ echo '=== ninja error ==='; "
        "grep -B2 -A8 -E 'Error|error:|FAILED:' ~/settings-ninja.log | head -40; exit 1; }) && "
        # A fresh prefix each time: no files left from another branch.
        f"rm -rf {p} && meson install -C {b} --no-rebuild --quiet >/dev/null && "
        f"glib-compile-schemas {p}/share/glib-2.0/schemas && "
        f"echo {shlex.quote(tree_id)} > ~/.turtle-settings-build-src"
    )
    ssh_run(name, remote, capture=False, check=True)


def _pull_shots(name: str, remote_dir: str, local_dir: Path) -> List[Path]:
    local_dir.mkdir(parents=True, exist_ok=True)
    tpl = _template_cfg()
    rsh = _ssh_rsh(name)
    subprocess.run(
        ["rsync", "-a", "-e", rsh, f"{tpl['user']}@127.0.0.1:{remote_dir}/", f"{local_dir}/"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return sorted(local_dir.glob("*.png"))


def push_file(name: str, local: Path, remote: str) -> None:
    tpl = _template_cfg()
    res = subprocess.run(
        ["rsync", "-a", "-e", _ssh_rsh(name), str(local), f"{tpl['user']}@127.0.0.1:{remote}"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"copy to {name} failed:\n{res.stdout.strip()}")


def _parse_push_specs(pushes: Optional[List[str]]) -> List[Tuple[Path, str]]:
    """Validate `--push LOCAL:REMOTE` arguments before taking a VM lock."""
    parsed: List[Tuple[Path, str]] = []
    for raw in pushes or []:
        local_s, sep, remote = raw.partition(":")
        if not sep or not local_s or not remote:
            raise TurtleError(f"invalid --push '{raw}' (expected LOCAL:REMOTE)", 2)
        local = Path(local_s).expanduser().resolve()
        if not local.exists():
            raise TurtleError(f"--push path not found: {local}", 2)
        parsed.append((local, remote))
    return parsed


def _apply_pushes(name: str, pushes: List[Tuple[Path, str]]) -> None:
    """Copy files or directories into `name` under the current VM lease."""
    tpl = _template_cfg()
    rsh = _ssh_rsh(name)
    for local, remote in pushes:
        if local.is_dir():
            rdir = remote.rstrip("/")
            ssh_run(name, f"mkdir -p {shlex.quote(rdir)}", capture=True, check=True)
            res = subprocess.run(
                [
                    "rsync", "-a", "--delete", "--exclude", ".git",
                    "-e", rsh,
                    f"{local}/",
                    f"{tpl['user']}@127.0.0.1:{rdir}/",
                ],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False,
            )
            if res.returncode != 0:
                raise TurtleError(f"copy dir to {name} failed ({local} -> {remote}):\n{res.stdout.strip()}")
        else:
            parent = str(Path(remote).parent)
            if parent and parent not in (".", "/"):
                ssh_run(name, f"mkdir -p {shlex.quote(parent)}", capture=True, check=True)
            push_file(name, local, remote)


def pull_file(name: str, remote: str, local: Path) -> None:
    tpl = _template_cfg()
    res = subprocess.run(
        ["rsync", "-a", "-e", _ssh_rsh(name), f"{tpl['user']}@127.0.0.1:{remote}", str(local)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"copy from {name} failed:\n{res.stdout.strip()}")


def _filter_log(raw: str, max_lines: int = 80) -> str:
    kept = []
    for line in raw.splitlines():
        if NOISE_RE.search(line):
            continue
        if INTERESTING_RE.search(line):
            kept.append(line)
    if not kept:
        kept = raw.splitlines()[-30:]
    return "\n".join(kept[-max_lines:])


# Approximate run-time ordering so heavy tests start first in the dynamic queue.
_TEST_WEIGHTS: Dict[str, int] = {
    "turtleSession": 100,
    "settingsPages": 90,
    "overviewWorkspaces": 70,
    "turtlePanel": 65,
    "settingsLaunchers": 65,
    "windowDrop": 60,
    "spotlight": 58,
    "dock": 55,
    "turtleExtensions": 55,
    "dockFolders": 52,
    "monitorLayouts": 50,
    "dockDrop": 40,
    "virtualWorkspaces": 35,
    "turtleSettings": 25,
    "basic": 20,
}

_RUN_ID_RE = re.compile(r"^(\d{8}-\d{6})-")


def _prune_work_artifacts(keep_runs: int = 50, tmp_max_age_days: int = 7) -> None:
    """Keep the newest `keep_runs` run IDs under _work/logs and _work/shots, and expire old _work/tmp files."""
    for subdir in (work_dir() / "logs", shots_root()):
        if not subdir.is_dir():
            continue
        by_run: Dict[str, List[Path]] = {}
        for entry in subdir.iterdir():
            m = _RUN_ID_RE.match(entry.name)
            if not m:
                continue
            by_run.setdefault(m.group(1), []).append(entry)
        if len(by_run) <= keep_runs:
            continue
        for old_rid in sorted(by_run.keys())[:-keep_runs]:
            for path in by_run[old_rid]:
                try:
                    if path.is_dir():
                        shutil.rmtree(path, ignore_errors=True)
                    else:
                        path.unlink(missing_ok=True)
                except OSError:
                    pass

    tmp_dir = work_dir() / "tmp"
    if tmp_dir.is_dir():
        cutoff = time.time() - tmp_max_age_days * 86400
        for entry in tmp_dir.iterdir():
            try:
                if entry.stat().st_mtime < cutoff:
                    if entry.is_dir():
                        shutil.rmtree(entry, ignore_errors=True)
                    else:
                        entry.unlink(missing_ok=True)
            except OSError:
                pass


def _sweep_vm_tests(name: str) -> None:
    """Kill any orphaned test processes from a crashed previous run before starting a suite."""
    ssh_run(
        name,
        "for p in gnome-shell Xwayland gnome-shell-per wireplumber pipewire ibus-daemon "
        "nautilus gnome-text-edit; do pkill -9 -x \"$p\" 2>/dev/null || true; done; "
        "pkill -9 -f '[d]busmock' 2>/dev/null || true; "
        "pkill -9 -f '[d]bus-daemon.*mutter-testroot' 2>/dev/null || true; "
        "pkill -9 -f 'turtle-dock-drop-helper' 2>/dev/null || true; "
        "rm -rf /tmp/turtle-run-* /tmp/mutter-testroot-* 2>/dev/null || true",
        capture=True,
        check=False,
    )


def run_one_test(
    name: str,
    test_name: str,
    *,
    spec: Optional[TestSpec] = None,
    script_override: Optional[str] = None,
    mode_override: Optional[str] = None,
    fatal_override: Optional[bool] = None,
    bg: str = "default",
    extra_env: Optional[Dict[str, str]] = None,
    run_id: Optional[str] = None,
    src_subdir: str = "gnome-shell",
    capture_shots: bool = True,
    cleanup_global: bool = False,
) -> Tuple[bool, Path, List[Path], str]:
    """Run a single shell test on `name`. Returns (passed, log_path, screenshots, summary)."""
    rid = run_id or datetime.now().strftime("%Y%m%d-%H%M%S")
    mode = mode_override or (spec.mode if spec else "user")
    fatal = fatal_override if fatal_override is not None else (spec.fatal if spec else True)
    timeout = spec.timeout if spec else 150
    opts = " ".join(spec.opts) if spec and spec.opts else ""

    env_map: Dict[str, str] = {}
    if spec:
        env_map.update(spec.env)
    if extra_env:
        env_map.update(extra_env)

    remote_shots = f"/tmp/turtle-shots-{rid}-{test_name}" if capture_shots else ""
    env_map["SRC"] = f"$HOME/{src_subdir}"
    env_map["MODE"] = mode
    env_map["FATAL"] = "1" if fatal else "0"
    env_map["TIMEOUT"] = str(timeout)
    env_map["SHOTS_DIR"] = remote_shots
    if cleanup_global:
        env_map["CLEANUP_GLOBAL"] = "1"
    if opts:
        env_map["EXTRA_OPTS"] = opts
    if bg == "striped":
        env_map["BG"] = "$HOME/turtle-tools/assets/striped-bg.png"
    elif bg != "default":
        env_map["BG"] = bg

    script_path = script_override or f"$HOME/{src_subdir}/tests/shell/{test_name}.js"

    # Build env assignments safely (allowing $HOME expansion where intended).
    env_parts = []
    for k, v in env_map.items():
        if "$HOME" in v:
            env_parts.append(f'{k}="{v}"')
        else:
            env_parts.append(f"{k}={shlex.quote(v)}")
    if capture_shots:
        prep_shots = f"rm -rf {shlex.quote(remote_shots)} && mkdir -p {shlex.quote(remote_shots)} && "
    else:
        prep_shots = ""
    remote_cmd = f"{prep_shots}{' '.join(env_parts)} $HOME/turtle-tools/vm-run-test.sh \"{script_path}\""

    # Dedicated SSH connection per test avoids ControlMaster channel drops under
    # parallel suite slots. Retry once if the SSH transport itself drops (rc=255).
    res = ssh_run(name, remote_cmd, capture=True, check=False, multiplex=False)
    retried = False
    if res.returncode == 255:
        retried = True
        ensure_vm_up(name)
        res = ssh_run(name, remote_cmd, capture=True, check=False, multiplex=False)

    log_text = res.stdout or ""
    if res.returncode != 0:
        diag = f"[turtle] test '{test_name}' on {name} exited with rc={res.returncode}"
        if retried:
            diag += " (after 1 SSH transport retry)"
        if res.returncode == 255:
            diag += " — SSH connection dropped before the VM returned test output"
        elif res.returncode == 124:
            diag += f" — timed out after {timeout}s"
        elif res.returncode == 137:
            diag += " — killed with SIGKILL (OOM or timeout kill)"
        elif res.returncode == 139:
            diag += " — segmentation fault (SIGSEGV)"
        if not log_text.strip():
            log_text = diag + "\n"
        else:
            log_text = log_text.rstrip("\n") + "\n" + diag + "\n"

    logs_dir = work_dir() / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_path = logs_dir / f"{rid}-{name}-{test_name}.log"
    log_path.write_text(log_text, encoding="utf-8")

    shots: List[Path] = []
    if capture_shots:
        local_shots_dir = shots_root() / f"{rid}-{test_name}"
        shots = _pull_shots(name, remote_shots, local_shots_dir)
        if not shots and local_shots_dir.exists():
            try:
                local_shots_dir.rmdir()
            except OSError:
                pass
        ssh_run(name, f"rm -rf {shlex.quote(remote_shots)}", capture=True, check=False)

    passed = res.returncode == 0
    return passed, log_path, shots, _filter_log(log_text)


def _write_session_stamp(fp: dict, vm_name: str, shots_dir: Path) -> None:
    """Record a turtleSession pass for the code it ran on (`fp` from before the sync)."""
    stamp = {
        **fp,
        "timestamp": datetime.now().isoformat(timespec="seconds"),
        "epoch": int(time.time()),
        "vm": vm_name,
        "shots_dir": str(shots_dir),
    }
    session_pass_path(fp["tree"]).write_text(json.dumps(stamp, indent=2) + "\n", encoding="utf-8")
    # Keep the newest 50 records.
    records = sorted(session_pass_path("x").parent.glob("*.json"), key=lambda q: q.stat().st_mtime)
    for old in records[:-50]:
        old.unlink(missing_ok=True)


def _prepare(target: str, src: Path, *, do_sync: bool, do_build: bool, clean: bool = False) -> None:
    if do_build:
        build_vm(target, src, clean=clean, do_sync=do_sync)
    elif do_sync:
        sync_vm(target, src)
    else:
        ensure_vm_up(target)


def cmd_test(
    test_names: List[str],
    *,
    vm: Optional[str],
    src_override: Optional[str],
    mode: Optional[str],
    fatal: Optional[bool],
    bg: str,
    do_sync: bool,
    do_build: bool,
    clean_build: bool,
    capture_shots: bool = True,
    pushes: Optional[List[str]] = None,
    wait_secs: int,
    owner: Optional[str],
) -> None:
    src = source_dir(src_override)
    specs = load_tests(src)
    push_specs = _parse_push_specs(pushes)
    # Resolve every name before taking a VM.
    resolved: List[Tuple[str, Optional[TestSpec], Optional[Path]]] = []
    for t in test_names:
        if t in specs:
            resolved.append((t, specs[t], None))
            continue
        p = Path(t)
        if p.suffix == ".js" and p.is_file():
            resolved.append((p.stem, None, p))
            continue
        raise TurtleError(f"unknown test '{t}' (not in turtle-tools/tests.list and not an existing .js file)", 2)

    fp = source_fingerprint(src)
    with vm_lease(owner) as lease:
        target = lease.take(vm or "vm", wait_secs=wait_secs, note=f"test {' '.join(test_names)}")
        _prepare(target, src, do_sync=do_sync, do_build=do_build, clean=clean_build)
        if do_build and any(needs_settings(spec) for _, spec, _ in resolved):
            build_settings_vm(target, src, clean=clean_build)
        if push_specs:
            _apply_pushes(target, push_specs)

        rid = datetime.now().strftime("%Y%m%d-%H%M%S")
        failed: List[str] = []
        for t_label, spec, custom in resolved:
            script_override = None
            if custom is not None:
                script_override = f"/tmp/turtle-custom-{rid}-{custom.name}"
                push_file(target, custom, script_override)

            want_shots = capture_shots or (t_label == "turtleSession")
            step(f"running {info(t_label)} on {target} (mode={mode or (spec.mode if spec else 'user')})")
            t0 = time.monotonic()
            passed, log_path, shots, summary = run_one_test(
                target,
                t_label,
                spec=spec,
                script_override=script_override,
                mode_override=mode,
                fatal_override=fatal,
                bg=bg,
                run_id=rid,
                capture_shots=want_shots,
                cleanup_global=True,
            )
            dt = time.monotonic() - t0
            if passed:
                print(f"{ok('PASS')} {t_label}  {dim(f'({dt:.1f}s, log: {log_path})')}")
                if t_label == "turtleSession" and do_sync and do_build:
                    _write_session_stamp(fp, target, shots_root() / f"{rid}-{t_label}")
            else:
                print(f"{fail('FAIL')} {t_label}  {dim(f'({dt:.1f}s, log: {log_path})')}")
                failed.append(t_label)
            if len(resolved) == 1 or not passed:
                print(summary)
            _print_shots(shots)

        _prune_work_artifacts()
        if failed:
            raise TurtleError(f"failed tests: {', '.join(failed)}", 1)


def _print_shots(shots: List[Path]) -> None:
    """List screenshot files by name: their numbering shifts, so never guess them."""
    if not shots:
        return
    print(f"  screenshots ({len(shots)}): {shots[0].parent}/")
    for sh in shots:
        print(f"    {sh.name}")


def cmd_suite(
    *,
    include_all: bool,
    src_override: Optional[str],
    bg: str,
    do_sync: bool,
    do_build: bool,
    wait_secs: int,
    owner: Optional[str],
) -> None:
    """Run the suite across every free VM, a few tests at a time per VM."""
    src = source_dir(src_override)
    specs = load_tests(src)
    allowed_tiers = {"core", "settled", "upstream"} if include_all else {"core"}

    selected: List[TestSpec] = []
    skipped: Dict[str, List[str]] = {}
    for spec in specs.values():
        if spec.scope not in ("all", "vm"):
            continue
        if spec.tier in allowed_tiers:
            selected.append(spec)
        else:
            skipped.setdefault(spec.tier, []).append(spec.name)
    if not selected:
        raise TurtleError("no tests selected for suite", 2)

    fp = source_fingerprint(src)
    with vm_lease(owner) as lease:
        acquired = [lease.take("vm", wait_secs=wait_secs, note="vm suite")]
        # Take any other free VMs too, without waiting for busy ones.
        for candidate in lease.locks.pools.get("vm", lease.locks.vm_names):
            if candidate not in acquired:
                extra = lease.take(candidate, note=f"vm suite shard {len(acquired) + 1}", block=False)
                if extra:
                    acquired.append(extra)

        # Two tests at a time on a 4-vCPU VM.
        slots_per_vm = {v: max(1, min(2, int(_vm_cfg(v).get("cpus", 4)) // 2)) for v in acquired}
        total_workers = sum(slots_per_vm.values())
        rid = datetime.now().strftime("%Y%m%d-%H%M%S")
        skip_parts = []
        for tier, names in sorted(skipped.items()):
            if tier == "broken":
                skip_parts.append(f"known broken: {', '.join(names)}")
            else:
                skip_parts.append(f"{len(names)} {tier} (use --all)")
        skip_note = f" (skipped {'; '.join(skip_parts)})" if skip_parts else ""
        step(f"preparing {', '.join(acquired)} for suite ({len(selected)} tests, {total_workers} slots){skip_note}")

        # Settings builds before any test runs (on every VM: any may pick
        # the test), so its compile never slows a running test down.
        want_settings = do_build and any(needs_settings(spec) for spec in selected)

        def _prep(v: str) -> None:
            _prepare(v, src, do_sync=do_sync, do_build=do_build)
            if want_settings:
                build_settings_vm(v, src)
            _sweep_vm_tests(v)

        with concurrent.futures.ThreadPoolExecutor(max_workers=len(acquired)) as pool:
            for f in [pool.submit(_prep, v) for v in acquired]:
                f.result()

        # Heaviest first, so turtleSession starts at once.
        work_q: "queue.Queue[TestSpec]" = queue.Queue()
        for spec in sorted(selected, key=lambda x: (-_TEST_WEIGHTS.get(x.name, 30), -x.timeout, x.name)):
            work_q.put(spec)

        vm_sems = {v: threading.Semaphore(slots_per_vm[v]) for v in acquired}
        vm_excl = {v: threading.Lock() for v in acquired}
        print_lock = threading.Lock()
        failed: List[str] = []

        def _worker(v: str) -> None:
            sem, excl, cap = vm_sems[v], vm_excl[v], slots_per_vm[v]
            while True:
                # Take a slot BEFORE popping, so a worker waiting for an
                # exclusive test never hoards one another VM could run now.
                sem.acquire()
                try:
                    spec = work_q.get_nowait()
                except queue.Empty:
                    sem.release()
                    return
                # Real-app and Settings tests get the whole VM so CPU/llvmpipe contention doesn't flake them.
                exclusive = (
                    spec.env.get("REAL_APPS") == "1"
                    or spec.env.get("TURTLE_SETTINGS_APP") == "1"
                    or spec.name == "turtleSession"
                )
                permits = cap if exclusive else 1
                if exclusive and cap > 1:
                    sem.release()
                    with excl:
                        for _ in range(cap):
                            sem.acquire()
                try:
                    t_item = time.monotonic()
                    passed, log_path, shots, summary = run_one_test(
                        v, spec.name, spec=spec, bg=bg, run_id=rid,
                        capture_shots=(spec.name == "turtleSession"),
                    )
                    dt = time.monotonic() - t_item
                    with print_lock:
                        tag = ok("PASS") if passed else fail("FAIL")
                        print(f"{tag} {spec.name:<24} [{v}] {dt:4.1f}s  {dim(str(log_path))}", flush=True)
                        _print_shots(shots)
                        if not passed:
                            print(summary, flush=True)
                            failed.append(spec.name)
                    if passed and spec.name == "turtleSession" and do_sync and do_build:
                        _write_session_stamp(fp, v, shots_root() / f"{rid}-turtleSession")
                finally:
                    for _ in range(permits):
                        sem.release()

        t0 = time.monotonic()
        with concurrent.futures.ThreadPoolExecutor(max_workers=total_workers) as pool:
            for f in [pool.submit(_worker, v) for v in acquired for _ in range(slots_per_vm[v])]:
                f.result()

        _prune_work_artifacts()
        elapsed = int(time.monotonic() - t0)
        total = len(selected)
        if failed:
            raise TurtleError(f"suite failed ({len(failed)}/{total} failed in {elapsed}s): {', '.join(failed)}", 1)
        print(ok(f"ALL {total}/{total} PASSED") + f" in {elapsed}s across {', '.join(acquired)} ({total_workers} slots)")


def cmd_probe(
    scenario: str,
    *,
    eval_arg: Optional[str],
    mode: str,
    bg: str,
    vm: Optional[str],
    src_override: Optional[str],
    do_sync: bool,
    do_build: bool,
    pushes: Optional[List[str]] = None,
    wait_secs: int,
    owner: Optional[str],
) -> None:
    names = [n for n, _ in SCENARIOS]
    if scenario not in names:
        raise TurtleError(f"unknown scenario '{scenario}' (valid: {', '.join(names)})", 2)
    if eval_arg and eval_arg.endswith(".js") and not Path(eval_arg).is_file():
        raise TurtleError(f"--eval file not found: {eval_arg}", 2)
    push_specs = _parse_push_specs(pushes)
    src = source_dir(src_override)
    with vm_lease(owner) as lease:
        target = lease.take(vm or "vm", wait_secs=wait_secs, note=f"probe {scenario}")
        _prepare(target, src, do_sync=do_sync, do_build=do_build)
        if push_specs:
            _apply_pushes(target, push_specs)
        _run_probe(target, scenario, eval_arg=eval_arg, mode=mode, bg=bg)


def _run_probe(target: str, scenario: str, *, eval_arg: Optional[str], mode: str, bg: str) -> None:
    rid = datetime.now().strftime("%Y%m%d-%H%M%S")
    env: Dict[str, str] = {
        "TURTLE_SCENARIO": scenario,
        "TURTLE_PANEL": "1",
        "TURTLE_PER_MONITOR_WORKSPACES": "1",
        "TURTLE_SPOTLIGHT": "1",
    }
    if scenario == "real-apps":
        env["REAL_APPS"] = "1"
    if eval_arg:
        p = Path(eval_arg)
        if p.is_file():
            dest = f"/tmp/turtle-probe-eval-{rid}.js"
            push_file(target, p, dest)
            env["TURTLE_EVAL_FILE"] = dest
        else:
            env["TURTLE_EVAL_CODE"] = eval_arg

    fatal = scenario != "real-apps"
    step(f"probing scenario {info(scenario)} on {target} (mode={mode}, bg={bg})")
    passed, log_path, shots, summary = run_one_test(
        target,
        f"probe-{scenario}",
        script_override="$HOME/turtle-tools/scenarios/run-scenario.js",
        mode_override=mode,
        fatal_override=fatal,
        bg=bg,
        extra_env=env,
        run_id=rid,
    )
    tag = ok("PASS") if passed else fail("FAIL")
    print(f"{tag} probe:{scenario}  {dim(f'(log: {log_path})')}")
    print(summary)
    _print_shots(shots)
    _prune_work_artifacts()
    if not passed:
        raise TurtleError(f"probe '{scenario}' failed", 1)


def cmd_negative_test(
    test_name: str,
    *,
    revert_ref: Optional[str],
    patch_file: Optional[str],
    allow_dirty: bool = False,
    vm: Optional[str],
    src_override: Optional[str],
    wait_secs: int,
    owner: Optional[str],
) -> None:
    """Safely verify that a test FAILS without a fix, in an isolated ~/gnome-shell-neg copy.

    Never touches ~/gnome-shell so the rsync/ninja mtime stale-build trap cannot happen.
    """
    src = source_dir(src_override)
    specs = load_tests(src)
    if test_name not in specs:
        raise TurtleError(f"unknown test '{test_name}'", 2)
    spec = specs[test_name]
    if not revert_ref and not patch_file:
        raise TurtleError("specify --revert <git-ref> (e.g. HEAD~1) or --patch <file.diff>", 2)
    if patch_file and not Path(patch_file).is_file():
        raise TurtleError(f"patch file not found: {patch_file}", 2)
    if revert_ref and revert_ref != "HEAD" and not allow_dirty:
        dirty = subprocess.run(
            ["git", "-C", str(src), "status", "--porcelain", "--", ".",
             ":(exclude)tests/", ":(exclude)turtle-tools/", ":(exclude).agents/",
             ":(exclude)*.md", ":(exclude)docs/"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=False,
        ).stdout.strip()
        if dirty:
            raise TurtleError(
                f"uncommitted shell changes detected while using --revert {revert_ref}:\n{dirty}\n"
                "Commit your fix first to compare against HEAD~1, pass --revert HEAD to undo only "
                "your uncommitted edits, or pass --allow-dirty if reverting both is intentional.",
                2,
            )

    with vm_lease(owner) as lease:
        target = lease.take(vm or "vm", wait_secs=wait_secs, note=f"negative-test {test_name}")
        try:
            _negative_test(target, src, spec, revert_ref=revert_ref, patch_file=patch_file)
        finally:
            ssh_run(target, "rm -rf ~/gnome-shell-neg /tmp/neg.patch", capture=True, check=False)


def _negative_test(
    target: str, src: Path, spec: TestSpec, *, revert_ref: Optional[str], patch_file: Optional[str]
) -> None:
    test_name = spec.name
    # The scratch copy reuses ~/gnome-shell/build, so build this tree first.
    build_vm(target, src)
    step(f"preparing isolated ~/gnome-shell-neg on {target}")
    ssh_run(
        target,
        "rm -rf ~/gnome-shell-neg && cp -a --reflink=auto ~/gnome-shell ~/gnome-shell-neg",
        capture=True,
    )
    if patch_file:
        patch_bytes = Path(patch_file).read_bytes()
        apply_flags = ""
    else:
        # `git diff <ref>` is ref -> working tree (committed and
        # uncommitted tracked changes); applying it in reverse takes the
        # synced tree back to the ref (only what sync_vm copies).
        diff = subprocess.run(
            ["git", "-C", str(src), "diff", "--binary", revert_ref, "--", ".",
             # tests stay as they are now; the rest isn't synced to the VM
             ":(exclude)tests/", ":(exclude)turtle-tools/", ":(exclude).agents/",
             ":(exclude)*.md", ":(exclude)subprojects/", ":(exclude)turtle-settings/",
             ":(exclude)docs/", ":(exclude)man/", ":(exclude).gitlab*", ":(exclude).claude/"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        if diff.returncode != 0:
            raise TurtleError(f"git diff {revert_ref} failed: {diff.stderr.decode().strip()}", 2)
        patch_bytes = diff.stdout
        apply_flags = "-R "
    if not patch_bytes.strip():
        raise TurtleError("nothing to revert: the patch/diff is empty (outside tests/)", 2)
    # The copied build dir reaches some C sources/headers through absolute
    # ~/gnome-shell paths (and rewriting them breaks GIR generation), so
    # only JS/CSS/data changes are reliably reverted.
    if re.search(rb"^diff --git a/\S+\.(c|h) ", patch_bytes, re.M):
        print(warn("negative-test: the patch touches C sources; the scratch build may still "
                   "compile parts of them from ~/gnome-shell (JS/CSS/data are reliable)"))
    tmp_patch = work_dir() / f"neg-{os.getpid()}.patch"
    tmp_patch.write_bytes(patch_bytes)
    try:
        push_file(target, tmp_patch, "/tmp/neg.patch")
    finally:
        tmp_patch.unlink(missing_ok=True)
    # The VMs have no `patch`; `git apply` works outside a repository too.
    # Then touch exactly the patched files so ninja always rebuilds them
    # (and the JS gresource).
    res = ssh_run(
        target,
        f"cd ~/gnome-shell-neg && git apply {apply_flags}--verbose /tmp/neg.patch && "
        f"git apply {apply_flags}--numstat /tmp/neg.patch | cut -f3- | "
        "while IFS= read -r f; do if [ -e \"$f\" ]; then touch \"$f\"; fi; done && "
        "{ ninja -C build >/tmp/neg-ninja.log 2>&1 || { echo '=== ninja error ==='; "
        "grep -B2 -A8 -E 'Error|error:|FAILED:' /tmp/neg-ninja.log | head -40; exit 1; }; }",
        capture=True,
        check=False,
    )
    if res.returncode != 0:
        raise TurtleError(f"could not apply the negative patch or rebuild:\n{(res.stdout or '')[-3000:]}", 1)
    step(f"running {info(test_name)} against unfixed scratch build (expecting FAIL)")
    passed, log_path, _, summary = run_one_test(
        target,
        test_name,
        spec=spec,
        src_subdir="gnome-shell-neg",
    )
    if passed:
        print(summary)
        raise TurtleError(f"negative-test UNEXPECTEDLY PASSED ({test_name} did not catch the missing fix!)", 1)
    print(ok("CONFIRMED FAIL without fix") + f" ({test_name}, log: {log_path})")
    print(summary)
