"""Fair FIFO queue and lock manager for the VMs and the test laptop.

Targets are single machines (`vm1`, `laptop`) or a pool (`vm` = any free VM).

Identity order:
  1. --owner flag
  2. $TURTLE_LOCK_OWNER
  3. an agent session id ($T3CODE_THREAD_ID, $CLAUDE_CODE_SESSION_ID)
  4. "human-<user>" when run from a terminal.

A command that has to take a lock itself (see `Lease`) holds it as
`<owner>~<pid>`, so two commands started at once by the same owner get
different VMs instead of sharing one. Such a hold still counts as the
owner's own (`is_mine`).

State directory (default $XDG_RUNTIME_DIR/turtle-shell-locks-<uid>):
  mutex.lock          flock-protected critical section
  holders/<target>    owner\tsince\trenewed\tnote\tpool
  queue/<ns>.<req>.<owner>  FIFO ticket; mtime keeps ticket alive for QUEUE_TTL seconds.
"""

from __future__ import annotations

import fcntl
import os
import re
import sys
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterator, List, Optional

from .config import TurtleError, dim, load_targets, lock_dir, ok, warn

DEFAULT_HOLD_TTL = int(os.environ.get("TURTLE_LOCK_TTL", "1200"))   # 20 min
DEFAULT_QUEUE_TTL = int(os.environ.get("TURTLE_QUEUE_TTL", "90"))   # 90 sec


@dataclass
class Holder:
    target: str
    owner: str
    since: int
    renewed: int
    note: str
    pool: str = ""


@dataclass
class Ticket:
    path: Path
    seq: int
    request: str   # target name or pool name
    owner: str
    mtime: float


def sanitize_owner(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", raw.strip())
    return cleaned or None


def resolve_owner(explicit: Optional[str] = None, allow_tty_fallback: bool = True) -> Optional[str]:
    for candidate in (
        explicit,
        os.environ.get("TURTLE_LOCK_OWNER"),
        os.environ.get("T3CODE_THREAD_ID"),
        os.environ.get("CLAUDE_CODE_SESSION_ID"),
    ):
        owner = sanitize_owner(candidate)
        if owner:
            return owner
    if allow_tty_fallback and sys.stdin.isatty():
        return sanitize_owner(f"human-{os.environ.get('USER', 'user')}")
    return None


def is_mine(holder: str, owner: str) -> bool:
    """True for the owner's own holds, including per-command `<owner>~<pid>` ones."""
    return holder == owner or holder.startswith(owner + "~")


def require_owner(explicit: Optional[str] = None) -> str:
    owner = resolve_owner(explicit)
    if not owner:
        raise TurtleError("no lock owner: set TURTLE_LOCK_OWNER or pass --owner NAME", 2)
    return owner


def _command_alive(holder: str) -> bool:
    """False when `holder` is a per-command `<owner>~<pid>` hold whose process is gone."""
    _, sep, pid_s = holder.rpartition("~")
    if not sep or not pid_s.isdigit():
        return True
    try:
        os.kill(int(pid_s), 0)
    except ProcessLookupError:
        return False
    except OSError:
        pass
    return True


def _now() -> int:
    return int(time.time())


def _ago(ts: int) -> str:
    delta = max(0, _now() - ts)
    return f"{delta}s" if delta < 120 else f"{delta // 60}min"


class LockManager:
    def __init__(self, base: Optional[Path] = None, ttl: int = DEFAULT_HOLD_TTL):
        self.base = base or lock_dir()
        self.holders_dir = self.base / "holders"
        self.queue_dir = self.base / "queue"
        self.mutex_path = self.base / "mutex.lock"
        self.ttl = ttl
        self.holders_dir.mkdir(parents=True, exist_ok=True)
        self.queue_dir.mkdir(parents=True, exist_ok=True)

        cfg = load_targets()
        self.vm_names: List[str] = list(cfg.get("vms", {}).keys())
        self.pools: Dict[str, List[str]] = {
            k: list(v) for k, v in cfg.get("pools", {}).items()
        }
        self.targets: List[str] = [*self.vm_names, "laptop"]

    def valid_requests(self) -> List[str]:
        return [*self.pools.keys(), *self.targets]

    def candidates(self, request: str) -> List[str]:
        if request in self.pools:
            return list(self.pools[request])
        if request in self.targets:
            return [request]
        raise TurtleError(
            f"unknown lock target '{request}' (valid: {', '.join(self.valid_requests())})",
            2,
        )

    @contextmanager
    def _mutex(self) -> Iterator[None]:
        self.base.mkdir(parents=True, exist_ok=True)
        with self.mutex_path.open("a+") as fh:
            deadline = time.monotonic() + 10.0
            while True:
                try:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise TurtleError("lock state is busy (mutex timeout)", 2)
                    time.sleep(0.05)
            try:
                yield
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)

    def _read_holder(self, target: str) -> Optional[Holder]:
        p = self.holders_dir / target
        if not p.is_file():
            return None
        try:
            fields = p.read_text(encoding="utf-8").rstrip("\n").split("\t")
            if len(fields) < 3 or not fields[0]:
                return None
            h = Holder(
                target=target,
                owner=fields[0],
                since=int(fields[1]),
                renewed=int(fields[2]),
                note=fields[3] if len(fields) > 3 else "",
                pool=fields[4] if len(fields) > 4 else "",
            )
        except (OSError, ValueError):
            return None
        if h.renewed + self.ttl < _now():
            sys.stderr.write(
                f"turtle-lock: {target} hold by {h.owner} expired "
                f"(last renewed {_ago(h.renewed)} ago)\n"
            )
            p.unlink(missing_ok=True)
            return None
        if not _command_alive(h.owner):
            # A per-command hold whose ./turtle process was killed.
            p.unlink(missing_ok=True)
            return None
        return h

    def _write_holder(self, target: str, owner: str, since: int, note: str, pool: str = "") -> None:
        safe_note = note.replace("\t", " ").replace("\n", " ").strip()
        (self.holders_dir / target).write_text(
            f"{owner}\t{since}\t{_now()}\t{safe_note}\t{pool}\n",
            encoding="utf-8",
        )

    def _read_tickets(self) -> List[Ticket]:
        out: List[Ticket] = []
        cutoff = time.time() - DEFAULT_QUEUE_TTL
        for p in sorted(self.queue_dir.iterdir()):
            if not p.is_file():
                continue
            try:
                st = p.stat()
            except FileNotFoundError:
                continue
            if st.st_mtime < cutoff:
                p.unlink(missing_ok=True)
                continue
            parts = p.name.split(".", 2)
            if len(parts) != 3:
                continue
            try:
                seq = int(parts[0])
            except ValueError:
                continue
            out.append(Ticket(path=p, seq=seq, request=parts[1], owner=parts[2], mtime=st.st_mtime))
        out.sort(key=lambda t: t.seq)
        return out

    def _find_ticket(self, tickets: List[Ticket], request: str, owner: str) -> Optional[Ticket]:
        for t in tickets:
            if t.request == request and t.owner == owner:
                return t
        return None

    def _try_take(self, request: str, owner: str, note: str, join_queue: bool) -> Optional[str]:
        cand = self.candidates(request)
        holders = {t: self._read_holder(t) for t in self.targets}
        tickets = self._read_tickets()

        # 1. Already holding a matching target -> renew and return it.
        for t in cand:
            h = holders.get(t)
            if h and h.owner == owner:
                self._write_holder(t, owner, h.since, note or h.note, h.pool or (request if request in self.pools else ""))
                # Clean any stale ticket for this request by this owner.
                for tk in tickets:
                    if tk.owner == owner and tk.request == request:
                        tk.path.unlink(missing_ok=True)
                return t

        # 2. Create or refresh queue ticket if waiting.
        mine = self._find_ticket(tickets, request, owner)
        if join_queue:
            if mine is not None:
                os.utime(mine.path, None)
            else:
                seq = time.time_ns()
                tk_path = self.queue_dir / f"{seq:020d}.{request}.{owner}"
                tk_path.touch()
                mine = Ticket(path=tk_path, seq=seq, request=request, owner=owner, mtime=time.time())
                tickets.append(mine)
                tickets.sort(key=lambda x: x.seq)

        # 3. Check if any candidate target is free AND not claimed by an earlier waiter.
        my_seq = mine.seq if mine is not None else float("inf")
        for target in cand:
            if holders.get(target) is not None:
                continue
            blocked_by_earlier = False
            for tk in tickets:
                if tk.seq >= my_seq:
                    break
                if tk.owner == owner:
                    continue
                try:
                    tk_cands = self.candidates(tk.request)
                except TurtleError:
                    continue
                if target in tk_cands:
                    blocked_by_earlier = True
                    break
            if not blocked_by_earlier:
                pool_tag = request if request in self.pools else ""
                self._write_holder(target, owner, _now(), note, pool_tag)
                if mine is not None:
                    mine.path.unlink(missing_ok=True)
                return target
        return None

    def acquire(
        self,
        request: str,
        owner: str,
        wait_secs: int = 0,
        note: str = "",
        quiet: bool = False,
    ) -> str:
        """Acquire a target or pool member, optionally waiting in the FIFO queue."""
        self.candidates(request)  # validate early
        deadline = time.monotonic() + max(0, wait_secs)
        join_queue = wait_secs > 0
        announced_wait = False

        while True:
            with self._mutex():
                granted = self._try_take(request, owner, note, join_queue)
            if granted:
                if quiet:
                    print(granted)
                else:
                    print(f"turtle-lock: {ok(granted)} is yours ({owner})")
                return granted
            if time.monotonic() >= deadline:
                summary = self.status_text(filter_req=request).strip().splitlines()
                first = summary[0] if summary else "busy"
                sys.stderr.write(f"turtle-lock: {request} is busy ({first})\n")
                if join_queue:
                    sys.stderr.write(
                        f"turtle-lock: you keep your place in the queue for {DEFAULT_QUEUE_TTL}s; "
                        f"re-run acquire --wait to keep waiting\n"
                    )
                raise TurtleError("", 1)
            if not announced_wait and not quiet:
                sys.stderr.write(f"turtle-lock: waiting in queue for {request} (up to {wait_secs}s)...\n")
                announced_wait = True
            time.sleep(3.0)

    def held_by(self, owner: str, request: Optional[str] = None, exact: bool = True) -> List[str]:
        """Targets `owner` holds; with exact=False also its per-command holds."""
        cand = self.candidates(request) if request else list(self.targets)
        with self._mutex():
            out = []
            for t in cand:
                h = self._read_holder(t)
                if h and (h.owner == owner if exact else is_mine(h.owner, owner)):
                    out.append(t)
            return out

    def holder(self, target: str) -> Optional[Holder]:
        with self._mutex():
            return self._read_holder(target)

    def renew(self, target: str, owner: str) -> bool:
        """Push back the expiry of `owner`'s hold on `target`. False if it is gone."""
        with self._mutex():
            h = self._read_holder(target)
            if h is None or h.owner != owner:
                return False
            self._write_holder(target, owner, h.since, h.note, h.pool)
            return True

    def release(self, request: Optional[str], owner: Optional[str], force: bool = False) -> None:
        with self._mutex():
            tickets = self._read_tickets()
            if request in (None, "all"):
                targets_to_check = list(self.targets)
            else:
                targets_to_check = self.candidates(request)

            # Remove any waiting tickets for this owner matching request.
            if owner:
                for tk in tickets:
                    if tk.owner == owner and (
                        request in (None, "all") or tk.request == request or tk.request in targets_to_check
                    ):
                        tk.path.unlink(missing_ok=True)

            released: List[str] = []
            errors: List[str] = []
            for t in targets_to_check:
                h = self._read_holder(t)
                if h is None:
                    continue
                # `lock release` also drops the owner's per-command holds.
                if (owner and (h.owner == owner or (request in (None, "all") and is_mine(h.owner, owner)))) or force:
                    (self.holders_dir / t).unlink(missing_ok=True)
                    released.append(t)
                elif request not in (None, "all") and len(targets_to_check) == 1:
                    errors.append(f"{t} is held by {h.owner}, not you (--force clears it)")

            if errors:
                raise TurtleError("; ".join(errors), 1)
            if released:
                print(f"turtle-lock: released {', '.join(released)}")
            else:
                print("turtle-lock: nothing held to release")

    def status_text(self, filter_req: Optional[str] = None) -> str:
        with self._mutex():
            targets = self.candidates(filter_req) if filter_req else list(self.targets)
            tickets = self._read_tickets()
            lines: List[str] = []
            for t in targets:
                h = self._read_holder(t)
                if h is None:
                    lines.append(f"{t:<8} {ok('free')}")
                else:
                    left = max(1, (h.renewed + self.ttl - _now() + 59) // 60)
                    note = f" ({h.note})" if h.note else ""
                    lines.append(
                        f"{t:<8} {warn('held')} by {h.owner} for {_ago(h.since)}{note} "
                        f"{dim(f'[expires in {left}min]')}"
                    )
            if tickets:
                lines.append("queue:")
                for idx, tk in enumerate(tickets, 1):
                    if filter_req and tk.request != filter_req and tk.request not in targets:
                        continue
                    lines.append(f"  {idx}. {tk.owner} waiting for {tk.request}")
            return "\n".join(lines) + "\n"


class Lease:
    """Locks taken for the length of one command.

    `take()` reuses a hold the owner already has (from `./turtle lock acquire`)
    and otherwise acquires one as `<owner>~<pid>`. While the command runs, a
    background thread renews every hold it uses, so long suites never expire
    halfway. `close()` releases only what this lease acquired.

        with Lease(locks, owner) as lease:
            vm = lease.take("vm", wait_secs=300, note="test dock")
    """

    def __init__(self, locks: LockManager, owner: str):
        self.locks = locks
        self.owner = owner
        self.run_owner = f"{owner}~{os.getpid()}"
        self.used: Dict[str, str] = {}      # target -> holder name to renew
        self.acquired: List[str] = []       # targets to release on close
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def take(self, request: str, wait_secs: int = 300, note: str = "", block: bool = True) -> str:
        """Return a target for `request` (pool or machine), held for this command."""
        for t in self.locks.held_by(self.owner, request):
            if t not in self.used:
                self.used[t] = self.owner
                self._start()
                return t
        if not block and request in self.locks.targets and self.locks.holder(request) is not None:
            return ""
        try:
            t = self.locks.acquire(request, self.run_owner, wait_secs=wait_secs if block else 0, note=note)
        except TurtleError:
            if block:
                raise
            return ""
        self.used[t] = self.run_owner
        self.acquired.append(t)
        self._start()
        return t

    def _start(self) -> None:
        if self._thread is None:
            self._thread = threading.Thread(target=self._renew_loop, daemon=True)
            self._thread.start()

    def _renew_loop(self) -> None:
        interval = max(10, self.locks.ttl // 4)
        while not self._stop.wait(interval):
            for target, holder in list(self.used.items()):
                try:
                    self.locks.renew(target, holder)
                except TurtleError:
                    pass

    def close(self) -> None:
        self._stop.set()
        for t in self.acquired:
            try:
                self.locks.release(t, self.run_owner)
            except TurtleError as exc:
                sys.stderr.write(f"turtle-lock: {exc}\n")
        self.acquired.clear()

    def __enter__(self) -> "Lease":
        return self

    def __exit__(self, *exc) -> None:
        self.close()
