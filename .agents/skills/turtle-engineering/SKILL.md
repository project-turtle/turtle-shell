---
name: turtle-engineering
description: |
  How to build, test, debug, and deploy turtle-shell safely: real-machine safety rules, worktrees and scope, the VM pool and lock queue, snapshots, scenario probes, deploying to the test device, fork architecture, and GNOME Shell 51 / Mutter 51 pitfalls. Read FIRST before running VMs, editing shell code, writing tests, or touching the test device.
---

# Turtle engineering

Small guides, one topic each. Read only the ones matching your task. When you hit a new Mutter/GNOME Shell quirk or workflow trap, add it to the matching guide (or the JS file's header comment if it only applies to one module).

## Workflow

| Guide | Read when |
|---|---|
| [safety](guides/workflow/safety.md) | Always, before touching VMs, containers, or the laptop |
| [process](guides/workflow/process.md) | Starting work (worktrees, scope), choosing which tests to run, committing, PRs, handing off |

## Testing & targets

| Guide | Read when |
|---|---|
| [vm-pool](guides/testing/vm-pool.md) | Running tests, suites, negative tests, `--push`, Turtle Settings in VMs, locks, snapshots |
| [scenarios](guides/testing/scenarios.md) | Quick probes: two monitors (side by side or stacked), overview animation, real apps |
| [laptop-device](guides/testing/laptop-device.md) | Deploying to the test device, rolling back, reading its logs |

## Code & pitfalls

| Guide | Read when |
|---|---|
| [architecture](guides/code/architecture.md) | Finding where code lives, adding modules/schemas/modes, keeping the upstream diff small |
| [pitfalls-workspaces-and-input](guides/code/pitfalls-workspaces-and-input.md) | Workspaces/parking, Mutter 51 struts/monitors/grabs, focus/raising/Wayland drags, gestures, scrolling, pointer, PiP |
| [pitfalls-rendering-and-ui](guides/code/pitfalls-rendering-and-ui.md) | Chrome rendering, blur, window actor effects, overview DnD, Turtle Extensions |
| [pitfalls-tests-and-gtk](guides/code/pitfalls-tests-and-gtk.md) | GTK4 drop/folder helper, dock UI, X11→Wayland drops, animated SVG (Tips pictures), headless test & build traps |
| [settings-pages](guides/code/settings-pages.md) | Adding or changing Turtle Settings pages, illustrations, `Advanced` subpages, testing Settings in VMs |
| [settings-upstream](guides/code/settings-upstream.md) | Updating `turtle-settings/` to a new gnome-control-center release (`./turtle settings vendor`) |
