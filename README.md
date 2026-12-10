# Turtle Shell

A GNOME Shell **51.1** fork that builds in what people usually add with extensions: a dock, per-monitor workspaces, a Spotlight-style search, and an adaptive top bar. It runs on Fedora's stock Mutter; nothing else on the system is replaced.

It's experimental. It tracks one GNOME release at a time (51.1 today) and is developed and tested on Fedora.

## What's different from stock GNOME

- **Dock:** a bottom dock with intellihide, running apps per workspace, file drag-and-drop onto app icons, pinned folders with file-grid popups, drives and trash.
- **Per-monitor workspaces:** each monitor switches workspaces on its own, keeps its workspaces across unplug/replug, and drops empty ones in the middle.
- **Overview:** one state, no app grid; each monitor gets a row of live workspace thumbnails, with drag and drop between them and 1:1 touchpad swipes.
- **Spotlight:** search (`Super+Space`), the app grid (`Super+A`, three-finger swipe down) and clipboard history (`Super+V`) in one overlay.
- **Top bar:** clock left, workspace dots center; clear by default, solid behind maximized windows, slides away for fullscreen. Other monitors get floating workspace pills.
- **Also:** blur behind shell surfaces, wallpaper-tinted colors, tray icons, customizable top bar and quick settings controls, a small extension API ([examples](examples/)), and Turtle Settings (`turtle-settings/`, a fork of GNOME Settings).

## Building and testing

GNOME Shell can't be safely run inside the desktop session you're working in, so everything is built and tested in throwaway Fedora VMs, driven by `./turtle`:

```sh
./turtle vm init --count auto     # once, after making the base VM image (below)
./turtle vm test dock             # sync, build and run one test in a VM
./turtle vm session               # real Nautilus + Text Editor in a Turtle session
./turtle vm suite                 # all core tests, across every VM
./turtle help                     # everything else
```

- First-time VM setup: [docs/turtle/vm-setup.md](docs/turtle/vm-setup.md)
- Trying it as your real desktop, on a separate test machine and login: [docs/turtle/laptop-setup.md](docs/turtle/laptop-setup.md)

`./turtle` was built for several AI coding agents sharing a few VMs, so it has a lock queue (`./turtle lock status`). For a single person it just takes a free VM and gives it back.

## Layout

| Path | What |
|---|---|
| `js/ui/turtle/` | Turtle's shell features (dock, workspaces, Spotlight, top bar, …) |
| `js/ui/`, `src/`, `data/` | GNOME Shell, with small, marked hooks into Turtle's modules |
| `turtle-settings/` | Turtle Settings, a gnome-control-center fork ([updating it](.agents/skills/turtle-engineering/guides/code/settings-upstream.md)) |
| `tests/shell/` | Headless shell tests; `turtle-tools/tests.list` says how each one runs |
| `turtle-tools/` | `./turtle` (`turtle_cli/`), the VM test runner and scenarios, test-device tooling (`laptop/`) |
| `examples/` | Example Turtle Extensions |
| `docs/turtle/` | Setup guides, the redesign mockup, research notes |
| `AGENTS.md`, `.agents/skills/` | Instructions for AI agents working on the repo; [architecture](.agents/skills/turtle-engineering/guides/code/architecture.md) and [GNOME 51 pitfalls](.agents/skills/turtle-engineering/guides/code/mutter-and-shell-pitfalls.md) are useful to people too |

## License

GNOME Shell's license, GPL-2.0-or-later ([COPYING](COPYING)); Turtle Settings keeps GNOME Settings' license ([turtle-settings/COPYING](turtle-settings/COPYING)). A few files are vendored or ported from other projects and say so in their header (for example `js/ui/turtle/appIndicators/` and `js/ui/turtle/blurPopupStyle.js`).
