# Research brief: touchpad scroll speed setting

## Problem
GNOME has no working scroll-sensitivity setting. On some touchpads two-finger scrolling is far too fast.
Goal: a Settings slider and/or calibration flow in Turtle Settings (`turtle-settings/`, a gnome-control-center 51.2.1 fork) that:
- applies **live** (no logout/restart),
- applies **globally** to every client: GTK, Qt, Chrome/Electron (Wayland and XWayland), SDL/GLFW/raw OpenGL apps,
- is **portable** beyond Fedora where possible.

## Constraints
- Turtle Shell is a GNOME Shell 51.1 fork that runs on **stock Fedora Mutter 51.1** (no Mutter fork). Turtle *does* build and ship its own `gnome-shell` binary and `libshell-51.so` / `libst-51.so`.
- Keep the upstream diff small.
- No root/system changes are acceptable as a requirement for end users of the feature unless justified.

## Source trees
- Repo root: GNOME Shell fork (`src/`, `js/`).
- `ref/mutter/` — Mutter at tag 51.1 (read-only reference).
- `turtle-settings/` — gnome-control-center fork; mouse panel in `turtle-settings/panels/mouse/`.
- Installed on the host (read-only inspection OK): `/usr/lib64/libmutter-51.so`, `/usr/bin/gnome-shell`, `/usr/include/libinput.h` (libinput 1.32.0), `/usr/share/glib-2.0/schemas/org.gnome.desktop.peripherals.gschema.xml` (gsettings-desktop-schemas 51.0).

## Evidence rule
Every factual claim must be tagged `[verified: file:line]`, `[verified: command + output]`, `[verified: URL]`, or `[unverified]`.

## Safety rule
**Never run or install `gnome-shell` or `mutter` on the desktop host.** Never kill processes by name. No gsettings/dconf writes, no sudo, no dnf. Building small standalone test C programs/libraries under `_work/` and running them is fine. VM experiments only via `./turtle vm` while holding a lock (`./turtle lock acquire vm --wait 300`); not required for this round.
