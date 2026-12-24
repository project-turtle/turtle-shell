# VMs, locks and snapshots

Builds and tests run in throwaway Fedora KVM VMs (`vm1..vmN`, in the main checkout's `_work/vms/`), copied from one base image. First-time setup: [docs/turtle/vm-setup.md](../../../../../docs/turtle/vm-setup.md).

## Running tests

```sh
./turtle vm test dock                       # sync this checkout, build, run, pull screenshots
./turtle vm test turtlePanel --bg striped   # colorful wallpaper (see scenarios)
./turtle vm test dock spotlight             # several tests on one VM, one build
./turtle vm session                         # real Nautilus + Text Editor in turtle mode
./turtle vm suite                           # core tests + turtleSession across all free VMs
./turtle vm suite --all                     # + settled (dockDrop, dockFolders) and upstream GNOME tests
./turtle tests                              # list tests and tiers
```

- The code tested is the checkout you run `./turtle` from (or `--src PATH`). Tests, their mode, env, and timeout come from that tree's `turtle-tools/tests.list`.
- Logs go to `_work/logs/<run>-<vm>-<test>.log` and screenshots to `_work/shots/<run>-<test>/` (newest 50 runs kept). Put temporary scripts, patches, or screenshot crops in `_work/tmp/` (auto-pruned after 7 days).
- `--clean-build` deletes the VM's build dir first. You rarely need it: syncs give changed files a fresh mtime, and a VM that last built another branch/worktree reconfigures meson automatically.
- **Pushing extra files or external extensions into the same VM:** pass `--push LOCAL:REMOTE` (repeatable; works on both files and directories) to `./turtle vm test` or `./turtle vm probe` so the copy and run happen atomically under one VM lease — avoiding the mismatch where `vm push` and `vm probe` grab different VMs.
- Never run `meson test` in a VM (it hangs: X11/libpulse deadlock). `./turtle vm test` runs `turtle-tools/vm/vm-run-test.sh` with `--no-x11`.
- Never start QEMU yourself. `./turtle` starts VMs as detached `systemd-run --user` units, so they survive the end of a turn.

## Turtle Settings in the VMs

The VMs build `turtle-settings/` into `~/settings-prefix` only when needed:

- Tests with `TURTLE_SETTINGS_APP=1` in `tests.list` trigger a Settings build automatically (`./turtle vm test` or `./turtle vm suite`), run exclusively on their VM in suites so CPU contention doesn't flake GTK4/Adwaita rendering, and find the prefix at `$TURTLE_SETTINGS_PREFIX`. `./turtle vm build --settings` builds it by hand.
- `settingsLaunchers.js` is the example: it launches `$TURTLE_SETTINGS_PREFIX/bin/gnome-control-center` with `GSETTINGS_BACKEND=keyfile` so Settings and the shell share live changes. See [settings-pages](../code/settings-pages.md#seeing-a-page-for-real).
- `negative-test` does not rebuild `turtle-settings/`: verify a Settings test catches a bug by hand (revert, run, restore).

## Locks

Several agents share the VMs and the laptop through a FIFO queue. Every `./turtle vm` and `./turtle laptop` command that uses a machine acquires and releases a lock automatically. Two concurrent commands get different VMs.

```sh
./turtle lock status
./turtle lock acquire vm --wait 300 --note "testing panelLook"   # keep one VM across several commands
./turtle lock release                                           # release everything you hold
```

- Identity: `--owner`, else `$TURTLE_LOCK_OWNER`, else the agent session id, else `human-$USER` in a terminal.
- A hold expires after 20 min without renewal (`TURTLE_LOCK_TTL`); running commands renew their own holds.
- After `--wait` times out you keep your queue slot for 90 s (`TURTLE_QUEUE_TTL`).
- `vm ssh`, `push`, `pull`, `sync`, and `build` refuse a VM someone else holds; `vm down` skips it.
- Never `--force` another agent's hold unless the user tells you to.

## Negative tests (prove the test catches the bug)

```sh
./turtle vm negative-test monitorLayouts --revert HEAD~1
./turtle vm negative-test monitorLayouts --revert HEAD          # undo uncommitted edits only
./turtle vm negative-test windowDrop --patch _work/tmp/disable-fix.diff
```

It builds your tree, copies it to `~/gnome-shell-neg` in the VM, applies the reverse diff (or patch), rebuilds, and expects the test to FAIL.

- Commit your fix before using `--revert HEAD~1` (or pass `--revert HEAD` to undo only uncommitted edits). `./turtle vm negative-test` refuses `--revert <non-HEAD>` when tracked shell files have uncommitted edits unless `--allow-dirty` is passed.
- `--revert REF` undoes everything between REF and your working tree except `tests/`, `turtle-tools/`, docs, `turtle-settings/`, and files not synced to VMs.
- Reliable for JS, CSS, and data. C sources/headers may still resolve through absolute `~/gnome-shell` paths (it prints a warning when a patch touches `.c`/`.h`).
- **A change that touches a `meson.build` can pass unexpectedly** with `--revert`: the scratch copy likely reconfigures from the original `~/gnome-shell`, fix included. Use `--patch` with a diff that only disables the JS hook.
- Confirm the log shows your test's own assertion failing, not a startup crash.
- Never edit files inside a VM's `~/gnome-shell` by hand.

## Files and commands in a VM

```sh
./turtle vm ssh -- 'journalctl -b | tail'    # runs in the VM you hold (or vm1)
./turtle vm push _work/tmp/probe.js /tmp/probe.js
./turtle vm pull /tmp/out.txt _work/tmp/out.txt
```

## Pool and snapshots

```sh
./turtle vm status
./turtle vm scale auto --dry-run            # recommended VM count for this host
./turtle vm scale 4 --cpus 4 --memory 4G
./turtle vm snapshot save pre-exp --vm vm1  # before risky experiments (packages, custom mutter…)
./turtle vm snapshot restore pre-exp --vm vm1 --up
./turtle vm reset vm1 --up                  # back to the 'clean' snapshot
```

Snapshots are `cp --reflink` copies under `_work/vms/snapshots/` (instant on Btrfs/XFS, full copies elsewhere).

To spare the host's SSD:

- VM disks run with QEMU's `cache=unsafe`: writes wait in the host's RAM. If the host crashes or loses power while a VM runs, that VM's disk may be corrupt. Reset it (`./turtle vm reset vmN --up`).
- Crashes in a VM leave no core file. The stack trace is still in the journal: `./turtle vm ssh vmN -- coredumpctl info`. If you need the core for `gdb`, override it on a VM you hold: put `[Coredump]` and `Storage=external` in `/etc/systemd/coredump.conf.d/90-keep.conf`, reproduce the crash, then delete that file.
