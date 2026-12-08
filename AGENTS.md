# AGENTS.md

Turtle Shell: a GNOME Shell **51.1** fork (single unified repo, branch `main`, remote `upstream` → GNOME Shell) that replaces extensions with native shell features — dock, per-monitor workspaces, Spotlight, single-state overview with workspace strips, adaptive transparent top bar, and folder popups — running on **stock Fedora Mutter** (no Mutter fork).

**You are working on real daily-driver machines:** this desktop host and the test laptop (`ryly@rylys-laptop`) are in everyday use. Read [safety](.agents/skills/turtle-engineering/guides/workflow/safety.md) before running builds, tests, or deploys.

## Hard rules on real machines
1. **Never install or run `gnome-shell` or `mutter` on this desktop host.** Build and test only in the throwaway KVM VMs (`./turtle vm ...`) or inside the laptop's container (`./turtle laptop ...`).
2. **Use `./turtle` (and on the laptop, `turtle-tools/laptop/turtlectl`) for everything.** Never run ad-hoc `ssh`/`rsync`/`qemu` commands when `./turtle` wraps them with locks and safety checks.
3. **Never kill processes by name on a real machine.** No `pkill`, `killall`, or `kill $(pgrep ...)` on this host or the laptop — the user's own `gnome-shell`, `Xwayland`, and `pipewire` share those names. (Only the throwaway VM's internal `vm-run-test.sh` kills test processes inside the VM.)
4. **Never touch the owner's desktop session or settings.** No `gsettings`/`dconf` writes, nothing in `~/.config`, `~/.local`, or `~/.cache` outside this repo, no `systemctl --user` edits to the user's units (only `turtle-vm-*` transient units via `./turtle vm`), and never log out, lock, suspend, or reboot.
5. **No host system changes.** No `dnf`, `rpm -i`, `flatpak install`, or `sudo` on the host or laptop. The only root scripts are `turtle-tools/laptop/setup-root.sh` and `uninstall-root.sh` (only with explicit user approval via `request_secret`).
6. **Stay inside the repo directory.** Everything you create lives here (`_work/` holds VM overlays, snapshots, logs, and screenshots; `.turtle.local.json` holds local VM/laptop config).
7. **Always run `turtleSession` in a VM before deploying to the laptop.** Headless unit tests alone miss real-app / activation-token / rendering regressions.

## Tooling & commits
- Use `./turtle` from the repo root (`./turtle help`). It manages the agent lock queue (configurable VM pool + 1 laptop), CoW snapshots, scenarios, reference repos (`./turtle ref sync`), and safe laptop deploys.
- This repository root is the GNOME Shell fork (`main` branch, `upstream` remote = `gitlab.gnome.org/GNOME/gnome-shell.git`). `ref/*` repos are gitignored read-only reference clones.
- Never add yourself as a co-author in git commits.

## Guides

Rules live in small, single-topic guides under `.agents/skills/`. Read a skill's `SKILL.md` first; it points to the right guide.

- [turtle-engineering](.agents/skills/turtle-engineering/SKILL.md): safety, workflow, VM pool & locks, scenarios, laptop testing, architecture, and Mutter/GNOME Shell 51 pitfalls
- [turtle-design](.agents/skills/turtle-design/SKILL.md): settled UX decisions for the Turtle Shell redesign (do not re-ask settled choices)
- Recipes: [add-shell-test](.agents/skills/add-shell-test/SKILL.md), [deploy-laptop](.agents/skills/deploy-laptop/SKILL.md), [research-debate](.agents/skills/research-debate/SKILL.md)

## Terms

Use these names consistently in code, docs, and replies:

- **Turtle Shell**: this GNOME Shell fork.
- **Turtle session**: the isolated `turtle` login user and `turtle` session mode (`data/modes/turtle.json`, `allowUserExtensions: false`) on `ryly@rylys-laptop`.
- **Dock**: the native bottom dock (`js/ui/turtle/dock.js`) wrapping stock `Dash`, with intellihide, workspace-filtered running apps, and pinned folders.
- **Window picker**: the popup of an app's window previews opened by clicking its focused dock icon again (`js/ui/turtle/dockApps.js`).
- **Drop helper**: the GTK4 `Meta.WaylandClient` subprocess (`data/turtle-dock-drop-helper.js`) that handles real Wayland file DnD over the dock and draws **folder popups**.
- **Folder popup**: the GTK4 file grid opened by clicking a pinned folder on the dock (`js/ui/turtle/dockFolders.js`).
- **Virtual workspaces** / **parking**: Turtle's per-monitor workspace engine (`js/ui/turtle/virtualWorkspaces.js`). Visible windows sit on Mutter's workspace `0` (`STAGE`); hidden windows are parked on never-shown real workspace `1` (`PARK`).
- **Top bar** (or **panel**): the primary monitor's top bar — clock left, **workspace indicator** center, system menu right; clear by default, solid black behind maximized/full-width-tiled windows, slides away for fullscreen (`js/ui/turtle/panelLook.js`).
- **Workspace pill**: the floating dock-style workspace indicator at the top of each non-primary monitor (`js/ui/turtle/workspacePills.js`).
- **Workspace strip**: the per-monitor row of live workspace thumbnails ending with the trailing empty workspace, shown in the overview (`js/ui/turtle/workspaceStrip.js`) and dropped below the indicator/pill during window drags (`js/ui/turtle/windowDrop.js`). Dropping a window on a thumbnail moves it there; dropping it in a **gap** between thumbnails (or before the first) opens a **slot** and makes a new workspace at that position.
- **App indicators** (tray icons): StatusNotifierItem/AppIndicator and legacy XEmbed tray icons in the top bar's right side (`js/ui/turtle/appIndicators.js`, vendored extension code in `js/ui/turtle/appIndicators/`).
- **Spotlight**: the search overlay (`js/ui/turtle/spotlight.js`) that replaces the removed app grid and overview search box. It has three **views**: **Search** (Super+Space: apps, commands, toggles, Settings pages), **Apps** (the app grid: Super+A, Show Apps, 3-finger swipe down) and **Clipboard** (Super+V).
- **Clipboard history**: the copied items shown by Spotlight's Clipboard view (`js/ui/turtle/clipboardHistory.js`, settings `org.gnome.shell.turtle.clipboard`).
- **VM pool**: the throwaway Fedora 45 KVM VMs (`vm1..vmN`) under `_work/vms/` cloned from `~/vms/turtle/disk.qcow2` via Btrfs reflinks.
- **Scenario**: a reusable starting environment (`stacked-primary-bottom`, `stacked-primary-top`, `scaled-2x`, `overview-transition`, `fullscreen-dual`, `real-apps`) run via `./turtle vm probe`.
