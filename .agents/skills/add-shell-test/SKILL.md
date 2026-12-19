---
name: add-shell-test
description: |
  Step-by-step recipe for adding a headless or real-app GNOME Shell test in turtle-shell, registering it in both meson and turtle-tools/tests.list, verifying the negative case safely, and inspecting screenshots.
---

# Add a shell test

## 1. Write the test (`tests/shell/<name>.js`)

Use the helpers in `tests/shell/turtleHelpers.js`, and avoid the headless traps in [pitfalls-tests-and-gtk](../turtle-engineering/guides/code/pitfalls-tests-and-gtk.md#headless-test-and-build-traps):
- `Scripting.disableHelperAutoExit()` at startup if the test can run over 25 s.
- Move the virtual pointer away from `(0, 0)` first (hot corner).
- Set `org.gnome.mutter edge-tiling` to `true` if you test drag-to-top maximize or tiling.
- Keep any `MetaTest.TestMonitor` on `globalThis` so GC doesn't unplug it.
- Check what is actually drawn — actor visibility, real **geometry/width/height**, and screenshots to `$TURTLE_SCREENSHOT_DIR` — not just `metaWindow.is_hidden()`. (A popup that collapses to half width or a `0×0` test window can otherwise make assertions vacuously pass.)
- Verify spawned test windows have non-zero size (`rect.width > 0 && rect.height > 0`) before asserting overlap or intellihide behavior.
- When testing touchpad interactions (swipes, kinetic scroll, gesture sizing), drive virtual touchpad/scroll events directly — keyboard shortcuts alone can pass while the gesture path breaks.
- Name screenshots in order (`<prefix>-01-step.png`), and close spawned GTK4 processes in `finally`.
- To check colors, dimming, or blur, sample pixels with `Shell.Screenshot.pick_color()` before and after (`turtleBackgroundClick.js` has `pickColor()`). Give test windows contrast rather than a flat solid fill when checking blur.
- Actors updated on `BEFORE_REDRAW` laters need a frame wait before measuring.

For a quick experiment, use `./turtle vm probe <scenario> --eval ...` first ([scenarios](../turtle-engineering/guides/testing/scenarios.md)).

## 2. Register it in both places

1. `tests/meson.build`: add `{ 'name': '<name>', 'env': {...} }` to `shell_tests` (skip only for VM-only `scope=vm` tests like `turtleSession` / `TURTLE_SETTINGS_APP=1`).
2. `turtle-tools/tests.list`: one line with mode, fatal-warnings, timeout, env, and tier (`core`, `settled`, `upstream`, or `broken`). Both `./turtle vm` and the laptop's `turtlectl` read it:
   ```text
   myFeature | all | user | 1 | 150 | - | TURTLE_PANEL=1 TURTLE_PER_MONITOR_WORKSPACES=1 | core
   ```
3. Run `python3 turtle-tools/pr-check.py` (host has no `eslint`; use `gjs -m` or the VM run for JS syntax checks).

## 3. Run it and inspect screenshots

```sh
./turtle vm test <name> --bg striped
```

Open the screenshot files the run lists and verify geometry, clipping, contrast, and z-order.

## 4. Prove it catches the bug

```sh
./turtle vm negative-test <name> --revert HEAD~1     # after committing the fix
./turtle vm negative-test <name> --revert HEAD       # for uncommitted edits only
```

The log must show your test's own check failing, not a startup crash.

## 5. Run the matching verification tier

Pick the test tier from [process](../turtle-engineering/guides/workflow/process.md#testing-pick-the-right-tier) (`./turtle vm session` for real-app/dock/panel/focus changes; `./turtle vm suite` for shared core changes). If the feature changes real-session behavior, add a check to `tests/shell/turtleSession.js` too.
