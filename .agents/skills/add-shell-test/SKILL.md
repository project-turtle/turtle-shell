---
name: add-shell-test
description: |
  Step-by-step recipe for adding a headless or real-app GNOME Shell test in turtle-shell, registering it in both meson and turtle-tools/tests.list, verifying the negative case safely, and inspecting screenshots.
---

# Add a shell test

Follow this checklist whenever adding a new test under `tests/shell/`.

## 1. Write the test (`tests/shell/<name>.js`)

- Avoid the headless test traps listed in [mutter-and-shell-pitfalls](../turtle-engineering/guides/code/mutter-and-shell-pitfalls.md#headless-test--build-traps):
  - Call `Scripting.disableHelperAutoExit()` at startup if the test can run >25 s.
  - Park the virtual pointer away from `(0, 0)` immediately (prevents accidental hot-corner overview).
  - Set `new Gio.Settings({schema_id: 'org.gnome.mutter'}).set_boolean('edge-tiling', true)` if testing drag-to-top maximize or tiling.
  - Retain any `MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0)` on `globalThis` so GC doesn't unplug it.
  - Check real rendered state (`actor.visible`, geometry, screenshots to `$TURTLE_SCREENSHOT_DIR`), not only `metaWindow.is_hidden()`.
  - Keep screenshots named sequentially (`<prefix>-01-step.png`) and always close spawned GTK4 child processes in `finally`.
- For quick prototyping or one-off reproductions, prefer `./turtle vm probe <scenario> --eval ...` (reuses `turtle-tools/vm/scenarios/lib/harness.js`) before promoting to a permanent test.

## 2. Register in BOTH places

1. **`tests/meson.build`**: add `{ 'name': '<name>', 'env': {...} }` to `shell_tests`.
2. **`turtle-tools/tests.list`**: add one line so **both** `./turtle vm` and `turtle-tools/laptop/turtlectl` run it with the exact right mode, timeout, fatal-warnings flag, env vars, and tier (`core`, `settled`, or `upstream`):
   ```text
   myFeature | all | user | 1 | 150 | - | TURTLE_PANEL=1 TURTLE_PER_MONITOR_WORKSPACES=1 | core
   ```
   (Do **not** edit `turtle-tools/laptop/turtlectl` — it reads `turtle-tools/tests.list` automatically.)

## 3. Run and visually inspect

```sh
./turtle vm test <name> --bg striped
```

Open the pulled screenshots in `_work/shots/<run>-<name>/` with `read_file` to verify geometry, clipping, contrast, and z-order.

## 4. Verify the negative case (without the stale-build trap)

Confirm your test actually catches the bug when the fix is absent:

```sh
./turtle vm negative-test <name> --revert HEAD~1
```

(Never `sed` inside `~/gnome-shell` on a VM — `negative-test` uses an isolated scratch copy and touches files so ninja always rebuilds.)

## 5. Run regression suite

```sh
./turtle vm suite
```

If your feature changes real-session behavior (dock, panel, workspaces, Spotlight, folders), also add a check to `tests/shell/turtleSession.js`.
