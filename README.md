<!-- AI AGENTS: Do not read this README, it's for humans and may be confusing for you. Instead read AGENTS.md -->

# Turtle Shell

A GNOME Shell **51.1** fork with a native dock, per-monitor workspaces, Spotlight search, a single-state overview, and an adaptive top bar — running on stock Fedora Mutter with no extensions required.

## What's different from stock GNOME

- **Native dock:** bottom dock with intellihide, workspace-filtered running apps, file drag-and-drop onto app icons, and pinned folders with file-grid popups.
- **Per-monitor workspaces:** every monitor switches workspaces independently, remembers its workspaces across unplug/replug, and drops empty middle workspaces automatically.
- **Single-state overview:** the app grid is gone. Each monitor gets its own live workspace strip with 1:1 trackpad swipes and drag-and-drop between monitors.
- **Spotlight:** fast app search via `Super+Space`, `Super+A`, the dock button, a 3-finger swipe down, or typing in the overview.
- **Adaptive top bar & workspace pills:** clock on the left, workspace dots in the center, top-left slide-in notifications, clear by default (solid black behind maximized or full-width tiled windows), and slides away for fullscreen. Other monitors get floating workspace pills.

## Quick start

Everything runs through `./turtle` from this directory (builds and tests run in throwaway KVM VMs or a rootless container on the test laptop — never on your host desktop).

```sh
# One-time VM pool setup (auto-sizes VMs from host CPU/RAM via instant CoW clones)
./turtle vm init --count auto
./turtle vm scale 4          # resize the VM pool anytime (or 'auto')

# Run tests in a VM
./turtle vm test dock
./turtle vm session          # real Nautilus + Text Editor in turtle mode
./turtle vm suite --parallel # full regression suite sharded across your VMs

# Deploy to the test laptop (syncs, builds, tests, deploys atomically)
./turtle laptop deploy
./turtle laptop rollback     # revert to the previous build if anything breaks
```

Run `./turtle help` for the full command list (snapshots, monitor-layout probes, reference repos, logs, and locks).

## Layout

- `js/ui/turtle/` — Turtle Shell's native UI modules (dock, workspaces, Spotlight, strips, pills, panel look)
- `turtle-tools/` — `./turtle` CLI, VM test runner, scenarios, test manifest, and `laptop/turtlectl`
- `docs/turtle/` — redesign mockup, laptop workflow plan, and distilled research notes
- `ref/` — gitignored read-only upstream reference repos (`./turtle ref sync` to clone/update)
