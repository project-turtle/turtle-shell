---
name: turtle-engineering
description: |
  How to build, test, debug, and deploy turtle-shell safely: real-machine safety rules, VM pool and agent lock queue, CoW snapshots, scenario probes, laptop deployment via turtlectl, fork architecture, and GNOME Shell 51 / Mutter 51 pitfalls. Read FIRST before running VMs, editing shell code, writing tests, or touching the laptop.
---

# Turtle engineering

Small guides, one topic each. Read the ones matching your task. When you hit a new Mutter/GNOME Shell quirk or workflow trap, add it to the matching guide.

## Workflow

| Guide | Read when |
|---|---|
| [safety](guides/workflow/safety.md) | Always, before touching VMs, containers, or the laptop |
| [process](guides/workflow/process.md) | Starting work, committing, or preparing a user handoff |

## Testing & targets

| Guide | Read when |
|---|---|
| [vm-pool](guides/testing/vm-pool.md) | Acquiring a VM, taking turns in the lock queue, using snapshots, running tests or suites |
| [scenarios](guides/testing/scenarios.md) | Reproducing stacked monitors, HiDPI scaling, overview animations, or real apps |
| [laptop-device](guides/testing/laptop-device.md) | Syncing, building, testing, deploying, rolling back, or reading logs on `ryly@rylys-laptop` |

## Code

| Guide | Read when |
|---|---|
| [architecture](guides/code/architecture.md) | Finding where code lives, adding modules/schemas/modes, keeping the upstream diff small |
| [mutter-and-shell-pitfalls](guides/code/mutter-and-shell-pitfalls.md) | Debugging workspace switches, struts, grabs, DnD, GTK4 helpers, or headless test flakes |
| [settings-upstream](guides/code/settings-upstream.md) | Updating `turtle-settings/` to a new gnome-control-center release (vendor branch, `./turtle settings vendor`) |
