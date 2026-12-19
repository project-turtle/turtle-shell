# Testing on the test device (laptop)

The test device is a real Fedora machine (same gnome-shell/mutter version as the VMs) with a separate `turtle` login. Configured in `.turtle.local.json` (`laptop.host`, `laptop.remote_dir`); setup: [docs/turtle/laptop-setup.md](../../../../../docs/turtle/laptop-setup.md). Read [safety](../workflow/safety.md) first.

## Layout on the device

| Path | Owner | Purpose |
|---|---|---|
| `~/<remote_dir>/` | device owner | Synced copy of the checkout being deployed (`_work/` holds build, stage, logs) |
| `/opt/turtle-shell/builds/<id>/` | device owner | Deployed builds (built with `--prefix=/opt/turtle-shell/current`) |
| `/opt/turtle-shell/current` | device owner | Symlink to the live build, switched atomically |
| `/usr/local/share/wayland-sessions/turtle.desktop` | root | GDM entry "Turtle Shell" |
| `/home/turtle/` | `turtle` | The isolated test account |

## Commands

```sh
./turtle laptop status              # versions, live build (branch@commit), turtle sessions
./turtle laptop builds              # deployed builds (* = live)
./turtle laptop logs                # turtle-*/JS ERROR/CRITICAL lines from this boot
./turtle laptop logs --raw -b -1    # full journal of the previous boot (after a freeze or reboot)
./turtle laptop logs --build        # newest build log

./turtle laptop deploy              # gate -> sync -> build -> smoke test -> make it live
./turtle laptop rollback [id]       # back to the previous build, instantly
./turtle laptop test [names...]     # headless tests in the device's container
./turtle laptop image               # rebuild the container after a dnf upgrade on the device
./turtle laptop prune [keep]        # delete old builds (default keep 5)
```

- **Check `./turtle laptop status` first** whenever investigating a bug reported from the laptop — another branch's deploy may have replaced the live build.
- `deploy` needs a `./turtle vm session` pass for the exact code being deployed (`--skip-session-check` only when the user says so), warns when overwriting a live build from a different branch, smoke-tests against the device's libmutter, and prints the live `current:` line. Report that ID.
- The build records `branch@commit` (`+dirty` for uncommitted changes). Prefer deploying committed code.
- Deploying never interrupts a running Turtle session; the new build starts at the next Turtle login.
- If the device is offline, commands fail fast with "cannot reach". Don't retry in a loop; tell the user.

## How the Turtle session starts

1. GDM runs `gnome-session --session=turtle` → `gnome-session@turtle.target`.
2. That pulls in stock GNOME services plus `turtle-shell@turtle.service` (`turtle-tools/laptop/session/`).
3. The unit runs `/opt/turtle-shell/current/bin/turtle-shell-launch --mode=turtle` without stock GNOME's crash hook.
4. The launcher refuses to start if the host's `mutter`/`gnome-shell` packages differ from the build's `BUILD-INFO` (after a `dnf upgrade`: `./turtle laptop image`, then deploy).

## X11 apps in the Turtle session

- Run them from a terminal **inside** the Turtle desktop, not over SSH (no display there).
- Nautilus is single-instance: `nautilus -q` first, or `GDK_BACKEND=x11 nautilus --new-window ~` opens in the running Wayland instance. Check with `xlsclients`.
- On HiDPI screens, X11 → Wayland drops (including onto the dock) fail: an upstream Mutter 51 bug ([pitfalls-tests-and-gtk](../code/pitfalls-tests-and-gtk.md)).
