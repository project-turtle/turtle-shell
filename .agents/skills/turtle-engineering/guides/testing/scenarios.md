# Scenarios and probes

For a quick look at a starting condition, or a one-off reproduction, use a probe instead of writing a test.

```sh
./turtle scenarios                          # list them
./turtle vm probe dual-side-by-side         # screenshots of the starting state
./turtle vm probe dual-side-by-side --eval '
  spawned[0].window.make_fullscreen();
  await H.settle(400);
  await H.screenshot("fullscreen");
'
./turtle vm probe real-apps --eval _work/my-probe.js   # module exporting: export async function probe({H, Main, Scripting, spawned})
```

| Scenario | Starting state |
|---|---|
| `dual-side-by-side` | Two 1280×720 monitors side by side, a GTK4 window on each |
| `overview-transition` | Striped wallpaper + a window; shots of desktop, mid-overview, open overview |
| `real-apps` | `turtle` mode with Nautilus + Text Editor available on D-Bus |

Other layouts are one line of `--eval` on `dual-side-by-side`: `await H.applyLayout('stacked-primary-top')` (or `stacked-primary-bottom`, `side-by-side`).

In `--eval`, `H`, `Main`, `Scripting`, `Clutter`, `Meta` and `spawned` are in scope. Probes default to `--bg striped` and `--mode turtle`.

## What the harness (`turtle-tools/vm/scenarios/lib/harness.js`) handles

`createHarness(prefix)` + `await H.init()` avoid the usual headless traps:
1. `Scripting.disableHelperAutoExit()`, so runs over 30 s don't fail at exit.
2. Enables `org.gnome.mutter edge-tiling` (the memory GSettings backend lacks GNOME's override).
3. Adds a second virtual monitor and keeps it on `globalThis` so GC doesn't unplug it.
4. Parks the pointer mid-screen (a new virtual pointer starts at `(0, 0)`: the hot corner).
5. Helpers: `applyLayout()`, `spawnGtkWindow()`, `startMove()`, `swipe()`, `painted(w)`, `screenshot(name)`.

## Looking at results

- The default test wallpaper is plain gray, which hides wallpaper motion and looks like the overview backdrop. Use `--bg striped` for wallpaper, overview and clear-bar checks.
- Open the PNGs the run lists and check geometry, z-order, clipping and legibility before saying a visual fix works.
