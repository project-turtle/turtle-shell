# Pitfalls: Rendering, blur, effects, DnD, and Turtle Extensions

Hard-won lessons on KMS direct scanout, `Shell.BlurEffect`, window actor effects, overview DnD, and Turtle Extensions.

## Chrome rendering & direct scanout

- **Direct scanout hides chrome over monitor-covering windows.** Mutter scans out the top window directly whenever its paint box equals the monitor (`meta-compositor-view-native.c` `find_candidate()`), skipping the stage paint and hiding shell chrome above it. On non-primary monitors (no top-bar strut), even a *maximized* window qualifies. Chrome resting over such a window (`workspacePills.js`, `dock.js` over fullscreen, `virtualWorkspaces.js` swipe overlay) must hold `global.compositor.disable_unredirect()`.
  - `actor.ease()` already holds it during animations (`environment.js`); only chrome *at rest* needs its own hold.
  - The hold is compositor-wide and disables VRR, so acquire it only while actually visible over a monitor-covering window.
  - Headless VMs never scan out; verify holds in tests using `turtleHelpers.js` `trackUnredirect()`.
- **St `box-shadow` shifts weight with actor size.** Below `2 × (border-radius + blur) + 1` px St blurs the true shape; above it, St 9-slices a prerender at mismatched scale (`st-theme-node-drawing.c`). For growing boxes (Spotlight), draw shadows with `St.ShadowHelper` (`spotlight.js` `Frame`).
- **Shadows for Cairo drawings:** `text-shadow`/`icon-shadow` only cover labels and icons. Custom extension indicators use `views.js` `IndicatorShadow` (`St.ShadowHelper` refreshed per paint) inside a horizontal `St.BoxLayout` (not `St.Bin`, whose `ClutterBinLayout` collapses `y_align: FILL` children to 0 px unless they need expand).

## Blur (`blur.js`, `shell-blur-effect.c`)

- **Background blur must not read its own last drawing.** On clipped hardware redraws, the stage view outside the redraw clip still contains the blurred surface from the previous frame; blitting the whole box feeds blur into itself (smearing/darkening). `shell-blur-effect.c` caches its capture, re-copies only `clutter_paint_context_get_redraw_clip()` (inset 1 logical px at fractional scale), and queues a full repaint when uncovered. Headless VMs always full-redraw, so this path only runs on real hardware.
- **`offscreen_redirect: ALWAYS` freezes background blur.** BoxPointer, Dash, and dialogs paint offscreen and reuse the texture when only what's *behind* them changes. `blur.js` switches tracked ancestors to `AUTOMATIC_FOR_OPACITY` and reads backdrops from the stage view framebuffer (not the current offscreen).
- **St box-shadows paint under the whole translucent box,** darkening blurred surfaces; use `HollowShadowEffect` (outside shape only) instead.
- **Cogl blending follows pipeline state, not fragment snippet alpha.** A pipeline with an opaque base color disables blending even if a snippet outputs alpha — give it a translucent base color. In GJS, `ClutterPaintContext.get_redraw_clip()` and `vfunc_modify_paint_volume` work; `get_stage_view()`/`get_frame()` aren't callable.
- **Untransformed `Meta.BackgroundActor` clips to the redraw region.** When content box equals transformed rect (e.g. full primary monitor at `0, 0`), `MetaBackgroundContent` intersects with the redraw clip, causing an `ACTOR`-mode `Shell.BlurEffect` to cache a half-painted overview wallpaper on real hardware. Keep it slightly offset/oversized (`OVERVIEW_BLEED` in `blur.js`).
- **Never attach `HollowShadowEffect` (or another painting effect) directly to a `MetaWindowActor`.** On folder popups it prevented the shell from ever going idle (`waitLeisure()`/`settle()` hung). Attach the shadow to a sibling actor behind it (`params.shadowActor` in `blur.track()`).

## Effects on window actors

- **Any effect disables Mutter culling** (`meta-cullable.c`), forcing occluded windows behind it to paint. Remove effects once they become no-ops (`backgroundClick.js`).
- **Effect order:** the first added effect wraps later ones (Clutter 51 has no insert-at-index; add in order or remove and re-add).
- **`Shell.BlurEffect` modes:** `ACTOR` mode stays strictly inside actor bounds and takes physical pixels (multiply by theme context `scale_factor`). `BACKGROUND` mode reads the current framebuffer, so inside another effect's offscreen it sees nothing — place a sibling backdrop actor under the window instead.
- **`Clutter.ShaderEffect` uniforms aren't GObject properties:** animate via `Clutter.Timeline`, not `ease()`. Snippet colors are premultiplied (scale all 4 channels for alpha; premultiply tint by alpha); pass `vec3` via `set_uniform_float(name, 3, [r, g, b])`.
- **Setting `Clutter.BrightnessContrastEffect.brightness` property crashes GJS/Clutter 51** (property is `Cogl.Color`, setter takes `float` → warning + segfault; also triggered by `ease_property('@effects.<name>.brightness', ...)` whenever an ease skips animation). Call `effect.set_brightness(float)` / `set_brightness_full()` driven by a `Clutter.Timeline`.

## Overview drag and drop

- **DnD picks with `Clutter.PickMode.ALL`** (including non-reactive actors). An overlay decoration (like the current-workspace frame over a thumbnail) swallows drops unless an ancestor owns `_delegate` with `handleDragOver`/`acceptDrop`. `WorkspaceStrip` itself is the drop target and hit-tests thumbnails and gaps geometrically.

## Turtle Extensions

- **`GObject.gtypeNameBasedOnJSPath` caller-name collision:** GJS names classes without `GTypeName` after the calling file on the stack. Wrapping `GObject.registerClass` makes every caller collide under the wrapper's filename; `extensions/context.js` computes GJS's expected `GTypeName` for non-extension callers.
- **GJS warns fatally on `guint64` > 2^53** (including unused signal args). `GnomeAutoar` reports unknown sizes as `G_MAXUINT64` — don't connect its `progress` signal (`installer.js` reads ZIP central directory and disk bytes instead).
- **Never make a sync D-Bus call from the shell to itself** (`new_sync()`, `call_sync()` to `org.gnome.Shell`): deadlocks the main loop for 25 s. Use async calls or a subprocess (`turtle-ext`).
- **Popup item `activate` closes the whole menu:** `MenuBuilder` toggles/radios/`keepOpen` override `activate()`. In tests, closing quick settings with `{animate: false}` while a control submenu is open sets the dim effect's `brightness` directly (fatal GJS warning/crash) — close the control's menu first, animated.
- **Per-test XDG dirs:** `gnome-shell-test-tool` isolates XDG data/config/cache (and Turtle isolates state); always use `GLib.get_user_*_dir()`, never hardcode `$HOME`.
