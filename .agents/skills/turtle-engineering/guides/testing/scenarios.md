# Scenarios and visual probes

Reproducing starting conditions (stacked monitors, HiDPI scaling, overview mid-animation, real apps) used to require writing throwaway probe scripts every time. Use `./turtle vm probe` and the shared harness instead.

## Built-in scenarios

List them anytime with `./turtle scenarios`:

| Scenario | Starting condition | Useful for |
|---|---|---|
| `dual-side-by-side` | Two 1280×720 monitors horizontally + 2 GTK4 windows | Per-monitor workspaces, pills, cross-monitor drags |
| `stacked-primary-bottom` | Secondary monitor above primary + GTK4 window on bottom | Top-bar struts mid-desktop, fullscreen offset, seam edge resistance |
| `stacked-primary-top` | Primary monitor above secondary + GTK4 window on top | Hidden dock clipping into lower monitor, shared-edge pointer barriers |
| `scaled-2x` | 200% HiDPI scaling on primary + GTK4 window | Wayland vs X11 logical/pixel coordinate bugs, text shadows |
| `overview-transition` | Striped wallpaper + GTK4 window; snaps desktop, mid-overview, open overview | Panel backdrop, wallpaper shrink behind clear top bar |
| `fullscreen-dual` | Dual monitors with fullscreen window on primary | Top bar slide-away, keeping primary fullscreen while switching secondary |
| `real-apps` | `turtle` mode with Nautilus + Text Editor pre-launched on D-Bus | Dock launches, activation tokens, real file DnD |

## Running a probe

```sh
# Capture screenshots of a starting condition (uses colorful striped wallpaper by default)
./turtle vm probe stacked-primary-bottom

# Run an inline async JS snippet inside that scenario (H, Main, Scripting, Clutter, Meta, spawned are in scope)
./turtle vm probe stacked-primary-bottom --eval '
  spawned[0].window.make_fullscreen();
  await H.settle(400);
  await H.screenshot("fullscreen");
'

# Or pass a .js module exporting `export async function probe({H, Main, Scripting, spawned})`
./turtle vm probe real-apps --eval _work/my-probe.js
```

Screenshots are pulled automatically to `_work/shots/<run>-probe-<scenario>/`.

## What the shared harness (`turtle-tools/vm/scenarios/lib/harness.js`) handles automatically

`createHarness(prefix)` + `await H.init()` eliminates the most common headless test traps:
1. Calls `Scripting.disableHelperAutoExit()` so runs over 30 s don't crash on PerfHelper exit.
2. Enables `org.gnome.mutter edge-tiling` (memory GSettings backend omits GNOME's schema override).
3. Adds a second virtual monitor via `MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0)` and retains it on `globalThis` so GC never unplugs it.
4. Parks the virtual pointer at the center of the primary monitor immediately (new virtual pointers start at `(0, 0)`, which triggers the top-left hot corner and opens the overview!).
5. Provides `H.applyLayout(...)`, `H.spawnGtkWindow(...)`, `H.startMove(...)` (with focus settle + `begin_grab_op` fallback), `H.swipe(...)`, `H.painted(w)` (checks actor visibility + workspace 0, not only `is_hidden()`), and `H.screenshot(name)`.

## Visual verification tips

- Default test wallpaper is plain gray — it hides wallpaper slides and looks identical to the overview backdrop. Always pass `--bg striped` when inspecting wallpaper motion, overview transitions, or clear-bar contrast.
- Always open the captured PNGs directly (`read_file` on the PNG path) to inspect geometry, z-order, clipping, and text legibility before claiming a visual fix works.
