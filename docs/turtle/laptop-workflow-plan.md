# Laptop test workflow

**Status (2026-12-04):** implemented. Rehearsed end to end in the VM, including a real
`gnome-session --session=turtle` login and uninstall. Tiers 0 and 1 are set up on
`rylys-laptop` and build `20261204-200746` is deployed. Agents follow `AGENTS.md` and use
`tools/laptop/turtlectl`.

**Learned in the rehearsal:**
- `gnome-session` needs a `turtle.session` file. It's found through
  `~turtle/.config/gnome-session`, which links to the deployed build.
- logind won't open a new session from inside an SSH/sudo session. To run the real session
  without a screen (VM only), use
  `systemd-run -p PAMName=login -p User=turtle -E XDG_SESSION_TYPE=wayland ... gnome-session --session=turtle`.
- In the turtle session, a user extension listed in `enabled-extensions` stays
  `enabled: false, canChange: false`.

## Original plan

Target: `ryly@rylys-laptop`. This is a real daily-driver machine. I inspected it read-only on
2026-12-04 and changed nothing:
- Software: Fedora 45 with gnome-shell 51.1, mutter 51.1, gnome-session 51.0 and gdm 51.1.1.
  These are the same versions as the desktop and VM, so the same build runs on all three.
- Hardware: 20 cores, 22 GB RAM, 458 GB free in /home.
- Tools: rootless podman and toolbox are installed. mutter-devel, mutter-devkit, mutter-tests
  and python3-dbusmock are not.
- Security: SELinux is enforcing.
- Extensions: 17 user extensions are enabled. These include `dash-to-dock` and `blur-my-shell`,
  which would clash with the fork.

## Facts that drive the design

1. **The GNOME 51 session is plain systemd.** GDM runs `gnome-session --session=X`. That starts
   `gnome-session@X.target`, whose drop-in `Requires=org.gnome.Shell@<mode>.service`
   (`ExecStart=/usr/bin/gnome-shell --mode=%i`). A drop-in for one instance therefore affects
   only that session. The stock `gnome` session (`org.gnome.Shell@user`) is never touched.
2. **A crash can wipe extension settings.** `org.gnome.Shell@.service` has
   `OnFailure=org.gnome.Shell-disable-extensions.service`. That runs
   `gsettings set org.gnome.shell disable-user-extensions true` if the shell dies within 60s of
   start (`js/ui/extensionSystem.js:59`). On a shared account, one early crash of the fork
   would turn off every extension in stock GNOME. The turtle unit must override `OnFailure=`.
3. **Session modes can't turn user extensions off.** They can only add extensions
   (`_getEnabledExtensions`, `extensionSystem.js:546`). The fork needs a tiny patch, such as a
   mode flag `allowUserExtensions: false`. Without it the fork would load your dash-to-dock on
   top of its own dock.
4. **Session modes are found through `XDG_DATA_DIRS`** (`fileUtils.collectFromDatadirs`). A
   `turtle.json` mode can live in the fork's own prefix. No file is needed in `/usr`.
5. **GDM only reads system data dirs**, so a login-screen entry needs one root-owned
   `.desktop` file. `/usr/local/share/wayland-sessions/` is probably enough; I'll verify that on
   first install. The fallback is `/usr/share/wayland-sessions/`.
6. **One user means one systemd user manager.** A second GNOME session for `ryly` can't run
   alongside your live one. A separate test user can, via fast user switching.
7. **The VM's test cleanup ran `pkill -x gnome-shell`.** On the laptop that would kill your
   real session. All turtle processes must run inside a boundary that can be torn down on its
   own: a container or a named transient systemd unit.

## Proposed tiers

Everything lives under one root on the laptop: `~/turtle-shell/`, which holds `src/`,
`logs/`, `container/` and `tools/`.

### Tier 0: one-time setup (needs your sudo once, via a secret prompt)
- `useradd turtle`: a **dedicated test account** for real-session testing. Its own home,
  dconf, extensions, keyring and systemd user manager. Your account is never touched.
- Create `/opt/turtle-shell/`, owned by `ryly` and world-readable. Builds are deployed here as
  `/opt/turtle-shell/builds/<git-sha>/` with a `current` symlink, so switching and rollback are
  atomic.
- Install `/usr/local/share/wayland-sessions/turtle.desktop`
  (`Exec=gnome-session --session=turtle`).
- Nothing else is installed on the host: no `dnf install` and no `/usr` overrides.
  `/usr/bin/gnome-shell` is never modified.

### Tier 1: build and headless tests (for agents, any time, invisible to you)
- Use a rootless **podman container** (`turtle-dev`, Fedora 45 plus gnome-shell build deps,
  mutter-tests and dbusmock). Pin its `mutter-devel` to the host's exact version.
- The container mounts only `~/turtle-shell` (with `--userns=keep-id` and
  `--security-opt label=disable`), not the whole home directory as toolbox would. It has a
  private PID namespace, so cleanup is `podman rm -f`, and limits such as `--memory=8g` and
  `--cpus=8`.
- Inside it: meson build, the headless shell tests (dock test plus the upstream suite, with
  `--no-x11` and `GDK_DISABLE=vulkan`) and screenshots. This is the VM workflow without the VM.

### Tier 2: nested window on your desktop (only when you're around, or on request)
- `gnome-shell --devkit` runs the fork in a window inside your session. It runs in the
  container with only your Wayland socket and `/dev/dri` passed in.
- It gets its own `dbus-run-session` and its own XDG config, data, cache and state dirs under
  `~/turtle-shell/sandbox`. So it can't claim `org.gnome.Shell` on your bus or write to your
  dconf.
- This is good for quick visual checks with real GPU, scaling and input, without logging out.

### Tier 3: real login session as the `turtle` user (you drive it, agents deploy and read logs)
- The `turtle` user gets a drop-in at
  `~/.config/systemd/user/gnome-session@turtle.target.d/turtle.conf` and its own shell unit,
  which:
  - runs `ExecStart=/opt/turtle-shell/current/bin/turtle-shell-launch --mode=turtle`
  - sets `OnFailure=gnome-session-shutdown.target`, without the disable-extensions hook
  - sets `Environment=XDG_DATA_DIRS=/opt/turtle-shell/current/share:/usr/local/share:/usr/share`
- `turtle-shell-launch` checks that the host's `rpm -q mutter gnome-shell` matches the
  versions the build was made against. On a mismatch it exits with a clear journal message,
  so a dnf upgrade can only make the turtle session fail to start. Then it execs the binary.
- In the GDM user list choose "turtle", then "Turtle Shell" from the gear menu. Your own
  session stays logged in in the background, and you switch back with the user switcher.
  Your account keeps "GNOME" as its session.
- Recovery if the turtle session breaks: you're returned to GDM, where you pick your own user.
  SSH and a TTY also stay available.

## Agent rules (to be written into `~/turtle-shell/AGENTS.md`)
- Agents use only `tools/turtlectl`: `build`, `test`, `nested`, `deploy`, `rollback`,
  `logs`, `status`, `uninstall`.
- Never `pkill` or `killall` by name. Never touch the `ryly` session, its dconf,
  `~/.config` or `~/.local`. No `dnf` or `rpm` on the host. No `sudo` except in the Tier 0
  scripts, and only with the user's approval.
- Never log anyone out, change `ryly`'s default session, or reboot.
- Every run writes to `~/turtle-shell/logs/<timestamp>-<cmd>.log`. Real-session logs come from
  `journalctl _UID=$(id -u turtle)` (read-only).

## Uninstall (everything Tier 0 and Tier 3 adds)
- `userdel -r turtle`
- `rm -r /opt/turtle-shell`
- `rm /usr/local/share/wayland-sessions/turtle.desktop`
- `rm -r ~/turtle-shell`
- `podman rmi turtle-dev`

## Rehearsal before touching the laptop
Run Tier 0 and Tier 3 end to end in the desktop VM first (`~/vms/turtle`). Add gdm and
gnome-session, then start the turtle session with `gdm-headless-login-session`. This checks
the unit wiring and the `.desktop` location before anything is installed on the laptop.
