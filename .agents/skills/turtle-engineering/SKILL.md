---
name: turtle-engineering
description: |
  How to build, test, debug, and deploy turtle-shell safely: real-machine safety rules, worktrees and scope, the VM pool and lock queue, snapshots, scenario probes, deploying to the test device, fork architecture, and GNOME Shell 51 / Mutter 51 pitfalls. Read FIRST before running VMs, editing shell code, writing tests, or touching the test device.
---

# Turtle engineering

Small guides, one topic each. Read the ones matching your task. When you hit a new Mutter/GNOME Shell quirk or workflow trap, add it to the matching guide.

## Workflow

| Guide | Read when |
|---|---|
| [safety](guides/workflow/safety.md) | Always, before touching VMs, containers, or the laptop |
| [process](guides/workflow/process.md) | Starting work (worktrees, scope), choosing which tests to run, committing, handing off |

## Testing & targets

| Guide | Read when |
|---|---|
| [vm-pool](guides/testing/vm-pool.md) | Running tests, suites and negative tests; Turtle Settings in the VMs; locks; files in a VM; snapshots |
| [scenarios](guides/testing/scenarios.md) | Quick probes: two monitors (side by side or stacked), overview animation, real apps |
| [laptop-device](guides/testing/laptop-device.md) | Deploying to the test device, rolling back, reading its logs |

## Code

| Guide | Read when |
|---|---|
| [architecture](guides/code/architecture.md) | Finding where code lives, adding modules/schemas/modes, keeping the upstream diff small |
| [mutter-and-shell-pitfalls](guides/code/mutter-and-shell-pitfalls.md) | Debugging workspace switches, struts, grabs, DnD, GTK4 helpers, or headless test flakes |
| [settings-pages](guides/code/settings-pages.md) | Adding or changing Turtle's own Settings pages: picture rows, making the animated pictures, development subpages, building, running and screenshotting Settings in the VMs (or on the laptop) |
| [settings-upstream](guides/code/settings-upstream.md) | Updating `turtle-settings/` to a new gnome-control-center release (vendor branch, `./turtle settings vendor`) |
