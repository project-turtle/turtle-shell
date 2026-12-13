---
name: add-shell-test
description: |
  Step-by-step recipe for adding a headless or real-app GNOME Shell test in turtle-shell, registering it in both meson and turtle-tools/tests.list, verifying the negative case safely, and inspecting screenshots.
---

# Add a shell test

## 1. Write the test (`tests/shell/<name>.js`)

Use the helpers in `tests/shell/turtleHelpers.js`, and avoid the headless traps in [mutter-and-shell-pitfalls](../turtle-engineering/guides/code/mutter-and-shell-pitfalls.md#headless-test--build-traps):
- `Scripting.disableHelperAutoExit()` at startup if the test can run over 25 s.
- Move the virtual pointer away from `(0, 0)` first (hot corner).
- Set `org.gnome.mutter edge-tiling` to `true` if you test drag-to-top maximize or tiling.
- Keep any `MetaTest.TestMonitor` on `globalThis` so GC doesn't unplug it.
- Check what is drawn (`actor.visible`, geometry, screenshots to `$TURTLE_SCREENSHOT_DIR`), not only `metaWindow.is_hidden()`.
- Name screenshots in order (`<prefix>-01-step.png`), and close spawned GTK4 processes in `finally`.
- To check how something looks (colors, dimming, blur), read pixels with `Shell.Screenshot.pick_color()` and compare them with a reading taken before; `turtleBackgroundClick.js` has a `pickColor()` helper. A plain one-color test window can't show blur or other changes that only move edges: give it something with contrast.
- Something that only moves on the next frame (pointer-following actors, `BEFORE_REDRAW` laters) needs a frame's wait before you compare.

For a quick experiment, use `./turtle vm probe <scenario> --eval ...` first ([scenarios](../turtle-engineering/guides/testing/scenarios.md)).

## 2. Register it in both places

1. `tests/meson.build`: add `{ 'name': '<name>', 'env': {...} }` to `shell_tests`.
2. `turtle-tools/tests.list`: one line with mode, fatal-warnings, timeout, env and tier (`core`, `settled`, `upstream`, or `broken`). Both `./turtle vm` and the laptop's `turtlectl` read it.
   ```text
   myFeature | all | user | 1 | 150 | - | TURTLE_PANEL=1 TURTLE_PER_MONITOR_WORKSPACES=1 | core
   ```

## 3. Run it and look

```sh
./turtle vm test <name> --bg striped
```

Open the screenshot files the run lists and check geometry, clipping, contrast and z-order.

## 4. Prove it catches the bug

```sh
./turtle vm negative-test <name> --revert HEAD~1     # or --patch <file>
```

The log must show your test's own check failing, not a startup crash.

## 5. Run the suite

```sh
./turtle vm suite
```

If the feature changes real-session behavior (dock, panel, workspaces, Spotlight, folders), add a check to `tests/shell/turtleSession.js` too.
