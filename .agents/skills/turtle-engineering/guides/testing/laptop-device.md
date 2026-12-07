# Testing and deploying on the laptop

Target: `ryly@rylys-laptop` (Fedora 45, gnome-shell/mutter 51.1, SELinux enforcing, 17 user extensions on `ryly`'s account). Read [safety](../workflow/safety.md) first.

## Machine layout

| Path | Owner | Purpose |
|---|---|---|
| `~/turtle-shell/` | `ryly` | Synced copy of this repo (`_work/` holds build, stage, logs, shots, sandbox) |
| `/opt/turtle-shell/builds/<id>/` | `ryly` | Deployed builds (compiled with `--prefix=/opt/turtle-shell/current`) |
| `/opt/turtle-shell/current` | `ryly` | Atomic symlink to the active build |
| `/usr/local/share/wayland-sessions/turtle.desktop` | `root` | GDM entry "Turtle Shell" (`gnome-session --session=turtle`) |
| `/home/turtle/` | `turtle` | Isolated non-admin test account; `~/.config/systemd/user` links to `current/systemd/user` |

## Commands (always via `./turtle laptop ...`)

Read-only (no lock needed):

```sh
./turtle laptop status              # host/image versions, current build, active turtle sessions
./turtle laptop builds              # list deployed builds (* marks current)
./turtle laptop logs                # filtered turtle-* / JS ERROR / CRITICAL lines from this boot
./turtle laptop logs --raw -n 200   # raw journalctl args for the turtle user
```

Mutating (auto-acquires the `laptop` lock in the agent queue):

```sh
./turtle laptop sync                # safe rsync (protects gnome-shell/subprojects/)
./turtle laptop build               # sync + container build in turtle-dev
./turtle laptop test [names...]     # headless tests in turtle-dev (reads turtle-tools/tests.list)
./turtle laptop deploy              # pre-deploy gate -> sync -> build -> minimal smoke test -> atomic deploy (use --full-test or --no-test)
./turtle laptop rollback [id]       # instant atomic rollback to previous build
./turtle laptop prune [keep]        # clean old deployed/staged builds (default keep 5)
./turtle laptop image               # rebuild turtle-dev container after a host dnf upgrade
./turtle laptop stop                # remove managed turtlectl containers
```

`./turtle laptop deploy` **enforces the pre-deploy gate**: it checks `_work/last-session-pass.json` to confirm `./turtle vm session` passed on the exact current git HEAD + working-tree diff. It also reads back and prints the live `current:` line from the laptop so you always report the true build ID.

## How the Turtle session starts

1. GDM runs `gnome-session --session=turtle` → `gnome-session@turtle.target`.
2. That pulls in stock GNOME services plus `turtle-shell@turtle.service` (`turtle-tools/laptop/session/`).
3. The unit runs `/opt/turtle-shell/current/bin/turtle-shell-launch --mode=turtle` and omits stock GNOME's crash hook (`OnFailure=org.gnome.Shell-disable-extensions.service`).
4. The launcher refuses to start if host `rpm -q mutter gnome-shell` differs from `BUILD-INFO` (after a `dnf upgrade`, run `./turtle laptop image` then deploy).
5. Deploying never interrupts an active Turtle session; changes take effect on the next Turtle login.

## Testing X11 apps on the laptop

If the user needs to run an X11 app inside their Turtle session (e.g. X11 Nautilus DnD check):
- Run it from a terminal **inside** the Turtle desktop (Ptyxis), not from an SSH TTY (SSH has `XDG_SESSION_TYPE=tty` and no display).
- `nautilus -q` is required first because Nautilus is single-instance; otherwise `GDK_BACKEND=x11 nautilus --new-window ~` just opens a window in the existing Wayland instance.
- Verify with `xlsclients | grep -i nautilus`.
- Note: on scaled (HiDPI) screens, dragging from an X11 app onto a Wayland window (including the dock drop target) fails due to an upstream Mutter 51 coordinate bug (see [mutter-and-shell-pitfalls](../code/mutter-and-shell-pitfalls.md)).
