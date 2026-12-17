# AGENTS.md

Turtle Shell: a GNOME Shell **51.2** fork (branch `main`; remote `origin` = this project, remote `gnome` = upstream GNOME Shell) that replaces extensions with native shell features (dock, per-monitor workspaces, Spotlight, single-state overview with workspace strips, adaptive transparent top bar, folder popups), running on **stock Fedora Mutter** (no Mutter fork). `turtle-settings/` is its gnome-control-center fork.

If the main checkout has an `AGENTS.local.md` (gitignored; from a worktree it is in `$(git rev-parse --path-format=absolute --git-common-dir)/../`), read it too: it describes this particular machine and test device.

**The host and the test device are real, daily-driver computers.** Read [safety](.agents/skills/turtle-engineering/guides/workflow/safety.md) before running builds, tests, or deploys.

## Hard rules
1. **Never install or run `gnome-shell` or `mutter` on the host.** Build and test only in the throwaway VMs (`./turtle vm ...`) or the test device's container (`./turtle laptop ...`).
2. **Use `./turtle` for VMs and laptop builds/deploys.** No raw `qemu` or raw `ssh`/`rsync`/`scp` to VMs (`./turtle vm ssh|push|pull` wrap them with locks). Direct `ssh` to the test device (e.g. `ryly@rylys-laptop` or `turtle@rylys-laptop`) is allowed for read-only inspection and debugging, while builds/deploys/rollbacks still go through `./turtle laptop ...`.
3. **Never kill processes by name on a real machine.** No `pkill`, `killall`, or `kill $(pgrep ...)`: the user's own `gnome-shell`, `Xwayland` and `pipewire` share those names.
4. **Never touch the user's desktop session or settings.** No `gsettings`/`dconf` writes, nothing in `~/.config`, `~/.local` or `~/.cache` outside this repo, no edits to the user's systemd units, and never log out, lock, suspend, or reboot.
5. **No system changes.** No `dnf`, `rpm -i`, `flatpak install`, or `sudo` on the host or the test device.
6. **Stay inside the repo.** Scratch files, logs and screenshots go in `_work/`.
7. **Work in your own git worktree and branch**, never in the main checkout: other agents are often working at the same time. `./turtle` works from any worktree. If the thread started in the main checkout, move it before editing ([process: started in the main checkout?](.agents/skills/turtle-engineering/guides/workflow/process.md#started-in-the-main-checkout)).
8. **Do what was asked.** Describe anything bigger (refactors, new tools, repo or history changes) and wait for a yes. Never rewrite history, force-push, rename remotes, delete branches, commit to `main`, or push unless asked.
9. **Pass `./turtle vm session` before deploying to the test device.** Headless tests alone miss real-app, activation and drawing regressions.

## Tooling & commits
- `./turtle help` lists everything: tests in VMs, the lock queue, snapshots, probes, reference repos (`./turtle ref sync`) and test-device deploys.
- `ref/*` are gitignored, read-only reference clones (Mutter, dash-to-dock, …).
- Never add yourself as a co-author in git commits.

## Guides

Rules live in small, single-topic guides under `.agents/skills/`. Read a skill's `SKILL.md` first; it points to the right guide.

- [turtle-engineering](.agents/skills/turtle-engineering/SKILL.md): safety, process (worktrees, scope, which tests to run), VMs and locks, scenarios, the test device, architecture, and Mutter/GNOME Shell 51 pitfalls
- [turtle-design](.agents/skills/turtle-design/SKILL.md): settled UX decisions (do not re-ask settled choices)
- Recipes: [add-shell-test](.agents/skills/add-shell-test/SKILL.md), [deploy-laptop](.agents/skills/deploy-laptop/SKILL.md)

## Terms

Use these names consistently in code, docs, and replies:

- **Turtle Shell**: this GNOME Shell fork.
- **Turtle session**: the `turtle` session mode (`data/modes/turtle.json`, `allowUserExtensions: false`), run on the test device by an isolated `turtle` login user.
- **Test device** (or **laptop**): the real machine `./turtle laptop` deploys to (`laptop.host` in `.turtle.local.json`).
- **Dock**: the native bottom dock (`js/ui/turtle/dock.js`) wrapping stock `Dash`, with intellihide, workspace-filtered running apps, and pinned folders.
- **Window picker**: the popup of an app's window previews opened by clicking its focused dock icon again (`js/ui/turtle/dockApps.js`).
- **Drop helper**: the GTK4 `Meta.WaylandClient` subprocess (`data/turtle-dock-drop-helper.js`) that handles real Wayland file DnD over the dock and draws **folder popups**.
- **Folder popup**: the GTK4 file grid opened by clicking a pinned folder on the dock (`js/ui/turtle/dockFolders.js`).
- **Tag-along window**: a window the user put on every workspace (window menu "Tag Along", formerly "Always on Visible Workspace"; `isTagAlongWindow()` in `js/ui/turtle/virtualWorkspaces.js`). It follows to whichever workspace its monitor shows; in the overview every workspace keeps a place for it and it glides between them.
- **PiP window**: a picture-in-picture video window (Firefox, Chrome), matched by title; always on top, out of the dock and Super+Tab; when it tags along (setting, default on) it floats above the overview (`js/ui/turtle/pip.js`).
- **Virtual workspaces** / **parking**: Turtle's per-monitor workspace engine (`js/ui/turtle/virtualWorkspaces.js`). Visible windows sit on Mutter's workspace `0` (`STAGE`); hidden windows are parked on never-shown real workspace `1` (`PARK`).
- **Top bar** (or **panel**): the primary monitor's top bar: clock left, **workspace indicator** center, system menu right; clear by default, solid black behind maximized/full-width-tiled windows, slides away for fullscreen (`js/ui/turtle/panelLook.js`).
- **Workspace pill**: the floating dock-style workspace indicator at the top of each non-primary monitor (`js/ui/turtle/workspacePills.js`).
- **Workspace strip**: the per-monitor row of live workspace thumbnails ending with the trailing empty workspace, shown in the overview (`js/ui/turtle/workspaceStrip.js`) and dropped below the indicator/pill during window drags (`js/ui/turtle/windowDrop.js`). Dropping a window on a thumbnail moves it there; dropping it in a **gap** between thumbnails (or before the first) opens a **slot** and makes a new workspace at that position.
- **Mini window**: the small translucent copy of a dragged window that follows the cursor while it is over the workspace strip or the dock (`_shrinkWindow()` in `js/ui/turtle/windowDrop.js`; for a window picker drag, the shrunken drag copy in `js/ui/turtle/dockApps.js`).
- **App indicators** (tray icons): StatusNotifierItem/AppIndicator and legacy XEmbed tray icons in the top bar's right side (`js/ui/turtle/appIndicators.js`, vendored extension code in `js/ui/turtle/appIndicators/`).
- **Spotlight**: the search overlay (`js/ui/turtle/spotlight.js`) that replaces the removed app grid and overview search box. It has three **views**: **Search** (Super+Space: apps, commands, Settings pages), **Apps** (the app grid: Super+A, Show Apps, 3-finger swipe down) and **Clipboard** (Super+V).
- **Clipboard history**: the copied items shown by Spotlight's Clipboard view (`js/ui/turtle/clipboardHistory.js`, settings `org.gnome.shell.turtle.clipboard`).
- **BudsLink**: a separate Flathub app (`io.github.maniacx.BudsLink`) that speaks earbuds' own protocols; Turtle never ships or installs it, and uses its D-Bus service when it's installed (`js/ui/turtle/bluetooth/budsLink.js`) for each earbud's battery and **Noise Control**.
- **Device card**: what opens under a Bluetooth device in the Bluetooth menu (batteries, BudsLink's buttons, More Settings, Customize: a Turtle-only name and icon; `js/ui/turtle/bluetooth/deviceMenu.js`).
- **VM pool**: the throwaway Fedora KVM VMs (`vm1..vmN`) in the main checkout's `_work/vms/`, copied from one base image ([docs/turtle/vm-setup.md](docs/turtle/vm-setup.md)).
- **Scenario**: a starting state for a quick probe (`dual-side-by-side`, `overview-transition`, `real-apps`) run via `./turtle vm probe`.
