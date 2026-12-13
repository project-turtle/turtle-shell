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

- The code tested is the checkout you run `./turtle` from (or `--src PATH`). Tests, their mode, env and timeout come from that tree's `turtle-tools/tests.list`.
- Every run prints its log path and the screenshot file names. Logs: `_work/logs/<run>-<vm>-<test>.log`; screenshots: `_work/shots/<run>-<test>/`. The newest 50 runs are kept.
- `--clean-build` deletes the VM's build dir first. You shouldn't need it: syncs give changed files a fresh mtime, and a VM that last built another branch or worktree reconfigures meson before building.
- Never run `meson test` in a VM (it hangs: X11/libpulse deadlock). `./turtle vm test` runs `turtle-tools/vm/vm-run-test.sh` with `--no-x11`.
- Never start QEMU yourself. `./turtle` starts VMs as detached `systemd-run --user` units, so they survive the end of an agent's turn.

## Turtle Settings in the VMs

The VMs build `turtle-settings/` too (since 2026-12-13; the `clean` snapshot has `gnome-control-center`'s build dependencies and `blueprint-compiler`), into `~/settings-prefix`, only when needed:

- A test with `TURTLE_SETTINGS_APP=1` in `tests.list` gets Settings built before it runs (`./turtle vm test`; `./turtle vm suite` builds it on every VM before any test runs, so the compile never slows a test) and finds it at `$TURTLE_SETTINGS_PREFIX`. `./turtle vm build --settings` builds it by hand. A first build takes about a minute.
- `settingsLaunchers.js` is the example: it starts `$TURTLE_SETTINGS_PREFIX/bin/gnome-control-center` from the test shell, with the prefix's data and schemas first, and shares settings with the shell through `GSETTINGS_BACKEND=keyfile` (in `tests.list`; the default is `memory`, which Settings can't see). See [settings-pages](../code/settings-pages.md#seeing-a-page-for-real) for driving it.
- `negative-test` doesn't rebuild Settings: prove a Settings test catches a bug by hand (revert, run, restore).

## Locks

Several agents share the VMs and the laptop through a FIFO queue. Every `./turtle vm` and `./turtle laptop` command that uses a machine takes a lock for itself and gives it back when done. Two commands you start at the same time get different VMs.

```sh
./turtle lock status
./turtle lock acquire vm --wait 300 --note "testing panelLook"   # keep one VM across several commands
./turtle lock release                                           # release everything you hold
```

- Identity: `--owner`, else `$TURTLE_LOCK_OWNER`, else the agent session id, else `human-$USER` in a terminal.
- A hold expires after 20 min without renewal (`TURTLE_LOCK_TTL`). Running commands renew their own holds; an explicit hold is renewed by any command that uses it.
- After `--wait` times out you keep your place in the queue for 90 s (`TURTLE_QUEUE_TTL`).
- `vm ssh`, `push`, `pull`, `sync` and `build` refuse a VM someone else holds; `vm down` skips it.
- Never `--force` another agent's hold unless the user tells you to.

## Negative tests (prove the test catches the bug)

```sh
./turtle vm negative-test monitorLayouts --revert HEAD~1
./turtle vm negative-test windowDrop --patch _work/disable-fix.diff
```

It builds your tree, copies it to `~/gnome-shell-neg` in the VM, applies the reverse diff (or your patch), rebuilds and expects the test to FAIL.

- `--revert REF` undoes everything between REF and your working tree except `tests/`, `turtle-tools/`, docs, `turtle-settings/` (not rebuilt for negative tests) and files the VMs don't get.
- Reliable for JS, CSS and data. The copied build still reaches some C sources through absolute `~/gnome-shell` paths, so it warns when a patch touches `.c`/`.h`.
- Check the log shows your test's own assertion failing, not a startup crash.
- Never edit files inside a VM's `~/gnome-shell` by hand.

## Files and commands in a VM

```sh
./turtle vm ssh -- 'journalctl -b | tail'    # runs in the VM you hold (or vm1)
./turtle vm push _work/probe.js /tmp/probe.js
./turtle vm pull /tmp/out.txt _work/out.txt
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
