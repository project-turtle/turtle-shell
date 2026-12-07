# VM pool, queue locks, and snapshots

All builds, headless shell tests, and real-app session tests run inside throwaway Fedora 45 KVM VMs managed by `./turtle vm`.

## Pool & taking turns (configurable VMs + 1 laptop)

Configured in `.turtle.local.json (defaults in turtle-tools/targets.example.json)` (managed via `./turtle vm scale <N|auto>`):
- **`vm` pool**: `vm1..vmN` in `_work/vms/` (ports `2222..`, default auto-sized from host CPU/RAM — e.g. 3 VMs × 4 vCPU / 4 GiB on an 8C/16T 62 GiB host)
- **`laptop`**: `ryly@rylys-laptop`

```sh
./turtle vm scale auto --dry-run                 # preview auto-recommended VM count & sizing
./turtle vm scale auto                           # configure + CoW-clone optimal pool for this host
./turtle vm scale 4 --cpus 4 --memory 4G         # explicit count and per-VM resources
```

Multiple agents share these targets through a fair FIFO queue:

```sh
./turtle lock status
./turtle lock acquire vm --wait 300 --note "testing panelLook"     # gets whichever VM frees up first
./turtle lock acquire vm1 --wait 300 --note "continuing on vm1"    # specific VM
./turtle lock acquire laptop --wait 300 --note "deploying build"   # physical laptop
./turtle lock release                                              # releases all your holds
```

- Identity comes automatically from `$TURTLE_LOCK_OWNER`, else `$T3CODE_THREAD_ID`, else `$CLAUDE_CODE_SESSION_ID`.
- Holds expire after 20 min (`TURTLE_LOCK_TTL=1200`) unless renewed; re-acquiring or running `./turtle` commands renews your hold.
- Waiters keep their FIFO place for 90 s (`TURTLE_QUEUE_TTL=90`) after `--wait` exits 1, so you can do other work and re-run `acquire --wait`.
- `./turtle vm test`, `session`, `suite`, `probe`, `negative-test`, and `./turtle laptop build|test|deploy` **auto-acquire** and **auto-release** when you didn't already hold a lock. Hold a lock explicitly (`./turtle lock acquire vm`) if you want to keep the same VM across several commands.
- Never `--force` another agent's hold unless the user explicitly tells you to.

## One-time pool initialization

```sh
./turtle vm init
```

This creates a Btrfs CoW reflink `clean` snapshot in `_work/vms/snapshots/clean.qcow2` from `~/vms/turtle/disk.qcow2` (leaving `~/vms/turtle/` untouched) and clones independent writable disks for `vm1` and `vm2` in milliseconds with ~0 extra disk space.

## Running VMs & tests

- **Never launch QEMU directly from an agent shell** — T3 cleans up child process scopes when a turn ends, which SIGTERMs QEMU. `./turtle vm up` always detaches via `systemd-run --user --unit=turtle-vm-<name> --collect -p Type=forking`.
- **Never run `meson test --suite shell` in the VM.** It hangs at startup even on upstream `minimal` because the meson path runs X11 (libpulse/Xwayland deadlock) and timed-out shells linger. Always use `./turtle vm test` (which uses `turtle-tools/vm/vm-run-test.sh` with `--no-x11`, cleanup, and `GDK_DISABLE=vulkan`).

```sh
# Single test (syncs with --checksum, builds, runs, pulls screenshots to _work/shots/)
./turtle vm test monitorLayouts
./turtle vm test turtlePanel --bg striped

# End-to-end real-app test (Nautilus + Text Editor in turtle mode; required before laptop deploy)
./turtle vm session

# Core suite (8 core Turtle headless tests + turtleSession) in parallel across all free VMs!
./turtle vm suite

# Full suite including settled (dockDrop, dockFolders) and 7 upstream GNOME tests
./turtle vm suite --all

# Capture screenshots for all tests in a suite (by default, suite captures turtleSession only)
./turtle vm suite --shots

# Worktree support (run from inside a worktree or pass --src); the test's
# mode/env/timeout come from the --src tree's turtle-tools/tests.list
./turtle --src /path/to/worktree vm test dockFolders
```

## Safe negative testing (avoid the stale-build trap!)

Never `sed` a file inside `~/gnome-shell` on a VM to test without your fix — syncing the older host file back won't bump mtime unless `--checksum` overwrites it, and ninja can silently reuse the old JS gresource. Use:

```sh
./turtle vm negative-test monitorLayouts --revert HEAD~1
./turtle vm negative-test windowDrop --patch /tmp/disable-fix.diff
```

This copies `~/gnome-shell` into an isolated `~/gnome-shell-neg` inside the VM, applies the patch with `git apply` (the VMs have no `patch`), touches the patched files so ninja always rebuilds, confirms the test FAILS, and deletes `~/gnome-shell-neg` (even on errors).

- `--revert <ref>` reverts everything between `<ref>` and your working tree (committed and uncommitted tracked changes), except `tests/`, `turtle-tools/`, `.agents/`, `*.md` and `subprojects/`, so the current tests run against the old code. New untracked files are not removed.
- Reliable for JS, CSS and data. The copied build dir still reaches some C sources through absolute `~/gnome-shell` paths (rewriting them breaks GIR generation), so the tool warns when a patch touches `.c`/`.h` files.
- Check the log shows your test's own assertion failing, not a startup crash.

## Snapshots

Because `/home` is Btrfs, snapshots are instant CoW reflinks under `_work/vms/snapshots/`:

```sh
./turtle vm snapshot list
./turtle vm snapshot save pre-mutter-exp --vm vm1
./turtle vm snapshot restore pre-mutter-exp --vm vm1 --up
./turtle vm reset vm1 --up      # restore 'clean' snapshot
```

Use snapshots before risky experiments (installing packages, trying a custom Mutter build, modifying system schemas inside the VM) or to reset a VM after a bad crash.

## Screenshots & logs

- Logs go to `_work/logs/<run>-<vm>-<test>.log` (full raw output; console shows filtered errors/checks).
- Screenshots are pulled automatically into `_work/shots/<run>-<test>/` for single `./turtle vm test`, `./turtle vm probe`, and `turtleSession` (pass `--shots` on `vm suite` to capture screenshots for all tests, or `--no-shots` on `vm test` to skip).
- Old `_work/logs/` and `_work/shots/` runs beyond the newest 50 are pruned automatically.
- Pass `--bg striped` whenever testing wallpaper slides, overview shrink transitions, or transparent top bar legibility.
