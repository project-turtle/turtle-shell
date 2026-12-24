# Pitfalls: GTK4 helpers, dock UI, and headless tests

Hard-won lessons on `turtle-dock-drop-helper.js`, dock drag/popup UI, X11→Wayland drops, and headless test/build traps.

## GTK4 drop/folder helper & dock UI

- **Never call `make_above()` or `inhibit_mapped()` before a helper window is in Mutter's stack.** `make_above()` too early warns; synchronous `inhibit_mapped()` inside `shown` leaves the window visible. Defer both to after first `shown` / next redraw.
- **Never create GTK tooltips or extra popups inside `turtle-dock-drop-helper.js`.** Unexpected GTK popup toplevels from a `Meta.WaylandClient` helper break shell window management. Keep only its two titled toplevels.
- **Resizing a helper window:**
  - GTK's `xdg_toplevel.set_min_size` lags one commit and Mutter clamps `move_resize_frame()` to the last minimum received. Keep minimum size independent of folder content (never bind `GridView.min_columns` to the folder's column count).
  - Under `inhibit_mapped()`, Mutter sends no frame callbacks so GTK stops painting and a same-size reuse flashes stale content. Map at opacity 0 and reveal only after the helper reports `popup-painted` on the next frame callback.
- **`Gtk.DirectoryList` `monitored` stalls permanently on transient files.** If a file disappears before `g_file_query_info_async()` finishes (browser download/copy temp files), `handle_events()` blocks forever on `NULL`. `FolderModel` in `data/turtle-dock-drop-helper.js` uses its own `Gio.FileMonitor` + debounced diff into a `Gio.ListStore` instead (`dockFolders` step 9b).
- **Upstream Mutter 51 bug: X11 → Wayland drops fail on scaled (HiDPI) screens.** Mutter places its hidden X11 drop proxy in Wayland logical coordinates while X11 uses scaled pixels. Affects stock GNOME too; works at 100% scale.
- **Dock drag & layout traps:**
  - Don't copy `timeoutThreshold: 200` from the app grid onto dock folder icons (blocks drags on a non-scrolling dock).
  - `getIconItems()` returns creation order, not visual order — compute reorder indices from on-screen coordinates excluding the dragged icon's gap.
  - Keep the dock revealed throughout an external file drag (`intellihide` otherwise hides it when the pointer leaves).
  - Resync drop targets when inner dash children change (outer dash allocation may not change).
  - Stock `Dash` only animates icons while the overview is visible and idle; the dock sets `dash.animateOutsideOverview`, and the favorites separator is a `DashItemContainer` so width eases smoothly.
  - DnD emits `drag-begin` *before* calling `getDragActor()`; look up the drag actor lazily.
  - Never set a negative CSS `margin` on an `St` actor (unsigned Clutter margins cause fatal `StDrawingArea` `-2147483648` NaN allocations inside `BoxPointer`).

## Animated SVG (`Gtk.Svg`, Tips pictures)

Tips pictures are drawn by `data/tips/make-pictures.py` and played by `data/tips/tipPicture.js` (their header comments explain the format; `gjs -m data/tips/view-pictures.js` shows them; test `tipsPictures`).

- **A stylesheet only counts when set before `load_from_bytes()`**, and a `<style>` inside the file wins over it. To change colors, load again.
- **There is no way to jump to a time.** Put `begin="-2s"` on every animation and load again to start two seconds in.
- **Without `set_frame_clock()` a picture shows its first frame**, even with a negative `begin`.
- **Unknown attributes are reported as errors** (`data-*`, `aria-*`): keep them out of the files.
- **Clips work inside clips and inside moving groups**, but GTK redraws only what changed and can leave the top pixel row of a removed text behind in a VM (specks in the Tips header bar). `GSK_DEBUG=full-redraw` makes it go away; it isn't in our code.
- **GTK can't read a CSS variable from code.** Give an empty widget `color: var(--accent-bg-color)` and use `get_color()`. `css_changed` doesn't run on widgets with `visible: false`, so keep it visible (it has no size).

## Headless test & build traps

- **`meson test` hangs in the VM** (X11/libpulse deadlock). Always run via `./turtle vm test` (`--no-x11`, `GDK_DISABLE=vulkan`, `MESA_SHADER_CACHE_DISABLE=1`, `PULSE_CLIENTCONFIG`).
- **Never pass `G_DEBUG=fatal-warnings` to `turtleSession.js`.** Nautilus inherits it and aborts on a harmless missing Tracker3 miner warning. Use `./turtle vm session` (`FATAL=0` + strict shell log check for `CRITICAL`/`JS ERROR`).
- **Spawned helper processes inherit `G_DEBUG=fatal-warnings`.** Pass `G_DEBUG=''` to helper subprocesses like `xdg-desktop-portal` (`turtleAppTintPortal`) so their first harmless warning doesn't kill them.
- **Portals and Files in headless tests:**
  - GTK only queries the Settings portal when `org.freedesktop.portal.Desktop` is bus-activatable; pass `GDK_DEBUG=portals` to test GTK apps when starting a portal manually (libadwaita doesn't need it).
  - Nautilus binds `gtk-interface-reduced-motion` / `-contrast` via libgxdp only when `XDG_SESSION_TYPE=wayland` is set (`turtleAppTintFiles`).
- **Missing GSettings overrides in `memory` backend.** `org.gnome.mutter edge-tiling` defaults to `false` in tests (`true` in real sessions); set it explicitly or use `harness.js`.
- **Virtual pointer starts at `(0, 0)`** (panel/bar edge). Move it away first. In `user` mode, mapping the first app windows re-opens the overview (`Main.pushModal(global.stage)`), swallowing virtual pointer clicks until you hide overview and wait for `Main.modalCount === 0`.
- **Virtual clicks vs synthetic `clicked`/`activate()`:** emitting `clicked` or `activate()` with no event triggers focus-stealing refusal; drive real virtual pointer clicks instead.
- **Closing the overview right after a window opens on the shown workspace** freezes the workspace layout before the new preview is allocated, so it paints unallocated (`needs an allocation` warnings, then `_st_create_shadow_pipeline_from_actor` CRITICALs that fail the strict log check). `turtleSession.js` (`testAppDropStaysQuiet`) hits this now and then; not fixed yet (2026-12-23).
- **`PerfHelper` auto-exits after 30 s idle.** Call `Scripting.disableHelperAutoExit()` at startup in any test that can run >25 s.
- **`Scripting.waitLeisure()` / `H.settle()` wait for animations to finish.** Sample mid-animation states with plain `Scripting.sleep()`.
- **Check drawn state, not just `metaWindow.is_hidden()`.** Verify `actor.visible` (`painted()`), non-zero window/popup geometry, and inspect screenshots.
- **A new `.desktop` file takes the shell several seconds to notice.** Wait for `appSystem.lookup_app(id)` before using it (`tipsApp`).
- **`metaWindow.delete()` needs `global.display.get_current_time_roundtrip()`** in tests. Time `0` gives a "bad serial" warning, which is fatal.
- **`Mtk.Region.get_extents()` segfaults the shell from JS** (GJS crashes copying the returned `Mtk.Rectangle`, e.g. on a paint context's redraw clip in a test probe). Use `contains_point()`, `is_empty()` or `subtract()` instead.
- **`console.warn()` is fatal in headless tests** (`G_DEBUG=fatal-warnings`). Use `console.log()` for expected non-fatal paths.
- **Pending timers during test shutdown crash on disposed actors.** `main.js` runs a shutdown main loop; pending timeouts (like the 4 s "Screen Lock disabled" banner) can fire after actors are disposed. Always cancel timeouts on destroy.
- **Mutter rejects 2× scale on 1280×720 virtual monitors** (640×360 logical is below minimum). Use `H.applyLayout('scaled-2x')` (2560×1440 monitor).
- **Build freshness & subprojects:**
  - `./turtle` syncs with `--checksum --no-times` and reconfigures meson across trees so ninja never keeps stale outputs; never edit VM `~/gnome-shell` files by hand (use `./turtle vm negative-test`).
  - `turtle-settings` pulls `gvc` via `turtle-settings/subprojects/gvc.wrap`. If a laptop build errors with "Subproject exists but has no meson.build file", delete the empty `turtle-settings/subprojects/gvc/` directory on the laptop and rebuild.
