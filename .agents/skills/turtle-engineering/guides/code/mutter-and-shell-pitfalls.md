# Mutter 51 & GNOME Shell 51 pitfalls

Hard-won lessons from building and testing Turtle Shell. Check here before debugging a mysterious crash, hang, or visual glitch.

## Per-monitor workspaces & parking

1. **Never undo a Mutter workspace switch synchronously inside `active-workspace-changed`.**
   Switching back immediately inside the signal triggers Mutter to switch again → `"too much recursion"` (20,000+ loops/sec), which throws before `_switchWorkspace` signals completion. Mutter then thinks a workspace switch is in progress *forever* and defers hiding/showing every window (breaking the whole desktop and leaving the invisible dock drop helper stuck swallowing clicks). Always undo on an idle/deferred callback and guard re-entrancy.
2. **Never provisionally park new windows before their first map.**
   An app launched from the dock with an activation token (e.g. Nautilus) tries to focus its window while parked, forcing Mutter onto `PARK`. Let new windows land where Mutter puts them and reconcile cleanly.
3. **Why parking beats `inhibit_mapped()`.**
   VM tests proved Mutter 51's `inhibit_mapped()` breaks three things the shell cannot fix: misses/falsely fires "needs attention" alerts, tells X11 apps they are minimized, and keeps tiled windows on different workspaces linked during resize. Parking on workspace `1` avoids all three on stock Mutter.
4. **Workspace-switch order matters.**
   Always show the new workspace's windows, focus one, *then* hide the old ones — otherwise focus jumps to another monitor.
5. **Never react to window moves while Mutter is deleting a workspace.**
   It crashes Mutter; defer reconciliation until deletion finishes.
6. **App window order goes stale under parking.**
   Clicking a dock icon or Alt-Tabbing can pick a parked window first unless window lists prioritize visible windows on the active workspace.
7. **Empty-workspace cleanup vs overview & hotplug.**
   Empty middle workspaces are removed in the overview too (user request 2026-12-06), so nothing may assume indices are stable while it is open: `virtualWorkspaces.js` emits `renumbered` (old→new map) synchronously, `VirtualWorkspacesView` permutes its workspace actors (keeping window previews, jumping the scroll to the shown workspace) and `WorkspaceStrip` collapses/grows thumbnails. Only a drag over a monitor's strip holds its removal off (`holdCompaction()`), so thumbnails don't renumber under the cursor; a release only re-queues `changed` if something was deferred (an extra `changed` mid-drag rebuilds thumbnails, so rebuilt clones of a window dragged out of a thumbnail must stay hidden). On monitor replug, move windows back *before* running empty-workspace cleanup.
   - **Overview window previews must leave a workspace synchronously when the window moves** (`window-moved` → `VirtualWorkspace.removeMovedWindows()`), like stock `window-removed`. Removing a dragged preview later (in the idle `changed`, or from `syncStacking`) destroys it mid restore-animation: DnD re-parents it and `WindowPreview._restack()` stacks it against a sibling in another parent (`clutter_actor_set_child_above_sibling: assertion 'sibling->priv->parent == self'`). A newly inserted workspace must also not add a window before the old workspace dropped it (one preview per window: `metaWindow._delegate`).
   - Stock bug kept as is: a window *entering* a monitor's workspace while another preview of that workspace is being dragged hits the same assertion (`_addWindowClone` → `setStackAbove` on the dragged preview).
8. **Rapid swipes during a switch animation.**
   Starting a new 3-finger swipe while an ease animation is running cancels the ease; the stop handler must not tear down the overlay without adopting its current progress, or the next swipe jumps from a stale offset.

## Mutter 51 struts, monitors, grabs & systemd

9. **Mid-screen struts on stacked monitors cause two distinct bugs.**
   - Sliding the top bar upward for fullscreen on a bottom primary monitor pushes its actor into the top monitor; if layout still tracks it as a strut, Mutter stretches the strut across the primary monitor and shifts the fullscreen window up ~75 px. Keep the strut anchored to the primary monitor and clip sliding actors (`dock`, `panel`, `pills`) to their own monitor.
   - Mutter applies 32 px of edge resistance to *every* horizontal edge (panel bottom, monitor seam, panel top) for both window top and window bottom. Extending a strut 1 px over the seam breaks other stops; `windowDrop.js` instead detects Mutter holding a moved window behind the bar and nudges it to the pointer position pre-frame.
10. **Edge barriers must skip shared monitor edges.**
    A dock or pill barrier along a monitor boundary blocks the pointer from crossing into an adjacent stacked monitor. Only place barriers on outer spans with no neighboring monitor.
11. **Mutter drop-maximize uses the last motion before release.**
    Quickly moving a window from the top bar down onto the dropped workspace strip can still trigger Mutter's top-edge maximize on release. `windowDrop.js` explicitly unmaximizes on strip drop (unless the window was already maximized before the drag).
12. **Systemd unit name check in `src/shell-util.c`.**
    GNOME skips starting `gsd-xsettings` (making X11 apps tiny on HiDPI!) and system IBus unless the shell's systemd unit matches `org.gnome.Shell*` (patched in `shell-util.c` to also accept `turtle-shell@*`).
13. **Upstream Mutter 51 bug: X11 → Wayland drops fail on scaled (HiDPI) screens.**
    Mutter positions its hidden X11 drop proxy window in Wayland logical coordinates while X11 uses 2× pixels. Affects stock GNOME too; works at 100% scaling.
14. **Stock GNOME bugs hit by Turtle features.**
    - Unplugging a monitor while an OSD popup is open destroyed the actor while its hide timer kept running (fixed in `osdWindow.js`).
    - A vertical swipe that never opens the overview still called overview hide (`HIDDEN -> HIDING`, fixed for Spotlight swipe-down).
    - Shutdown destroys `uiGroup` children (`workspacePills`, `panelLook`) before manager teardown — always guard against disposed actors on destroy.

15. **"X is ready" means Mutter refused an activation (focus-stealing prevention).**
    Mutter refuses when the request's timestamp (event time, or the startup token's launch time) is older than `display.get_last_user_time()`, then flags the window (`demands_attention`) only if it is obscured (overlapped, minimized, or on another workspace; parked windows always are). `windowAttentionHandler.js` handles the flag unless the window has the focus: raised if it came within 1.5 s of a click (below), else a dock mark (accent background + one bounce, `dockApps.js` `markAttention()`); the stock banner only for windows with no dock icon. Traps:
    - Activating with timestamp `0` outside an event makes Mutter use *now* as a new user time, so every app still launching gets refused. Use the event time, else `global.display.get_last_user_time()` (`eventTime()` in `virtualWorkspaces.js`).
    - **Launching** with timestamp `0` outside an event is worse: `create_app_launch_context(0, …)` falls back to `global.get_current_time()`, which is also `0` there, so the startup sequence's time is 0, older than any click, and the app (already running, e.g. Files behind a window) is always refused. Drop helper messages (folder popup `popup-open`, drops on app icons) and code after an `await` have no event: pass `userTime()` from `dockPlaces.js` (event time, else last user time). Handing focus back with `focus(0)` only sets the last *focus* time and is harmless. Tests: `dockFolders`/`dockPlaces` check the times passed, `turtleSession` step 9a the real Files.
    - The click rule can't see clicks directly: input to Wayland clients never reaches shell event filters (Mutter's own filter returns `STOP`), and the last user time is set by key presses too. It uses the backend's `last-device-changed`: the last user time counts as a click only if a pointing device became the last device before it (+100 ms slack, the signal comes from an idle). Shell activations with time 0 also bump the last user time, so a test that calls the handler should set `Main.windowAttentionHandler.clickActivationWindow = 0` (see `turtleSettings` 5b).
    - Settings pages (`gnome-<page>-panel.desktop`) start a second `gnome-control-center` that hands off over D-Bus. The running Settings then presents with its own token (GTK dropped the forwarded one) and is always refused (VM-confirmed 2026-12-08). `settingsPanels.js` raises Settings with the event time, then uses its `launch-panel` action.
    - New Wayland windows with no matching startup sequence take the focus at map, so a fast app (Text Editor) is focused when its stale token is refused (flag, no banner). Slow apps (Firefox, Chrome) ask later, after Turtle has placed them. To test that, call `window.activate(<old time>)` after placement (`turtleSession` step 7e).

16. **Mutter re-constrains a window from its *unconstrained* rect.**
    A work-area change (struts set with `set_builtin_struts()`) or a workspace change queues a move-resize (`meta_window_idle_move_resize()`, MOVE|RESIZE flags) that constrains `window->unconstrained_rect` again: where the user or app last asked for it, not where it is. So a window pushed below the top bar by its strut goes back up into the bar's space as soon as the strut is dropped again. `panelLook.js` drops the bar's strut only on `STAGE` (workspace 0) while the shown workspace hides the bar. `PARK` keeps the strut, so its external constraint stops parked windows of such a workspace from being pushed down (`_keepInBarSpace()`). `getWorkAreaForMonitor()` still leaves the bar out, so the overview layout doesn't move.

## GTK4 drop/folder helper & dock UI

17. **Never call `make_above()` or `inhibit_mapped()` before a helper window is in Mutter's stack.**
    Calling `make_above()` too early logs a startup assertion warning; calling `inhibit_mapped()` synchronously inside `shown` leaves the window visible. Defer both to after first `shown` / next redraw.
18. **Never create GTK tooltips or extra popups inside `turtle-dock-drop-helper.js`.**
    An unexpected GTK popup toplevel from the `Meta.WaylandClient` helper crashes or confuses the shell's window management. Keep only its two titled toplevels.
19. **Dock drag gotchas.**
    - Do not copy `timeoutThreshold: 200` from the app grid onto dock folder icons (the dock doesn't scroll, so that blocks drags).
    - `getIconItems()` returns creation order, not visual order — compute reorder indices from on-screen positions excluding the dragged icon's gap.
    - Keep the dock revealed for the entire duration of an external file drag (`intellihide` otherwise hides it mid-drag when the pointer leaves).
    - Resync drop targets when the inner dash container's children change (the outer dash allocation may not change).
    - Stock `Dash` only animates icons in/out (and icon-size changes) while the overview is visible and still; elsewhere it shows/destroys them instantly. The dock sets `dash.animateOutsideOverview` (`Dash._canAnimateItems()`). Each `DashItemContainer` scales its preferred size, so the dash background width eases with it; the favorites separator is a `DashItemContainer` too so it doesn't pop.
    - `Scripting.waitLeisure()` (and harness `settle()`) waits for running animations to finish — sample mid-animation state with plain `Scripting.sleep()` / timeouts.
    - DnD emits `drag-begin` *before* it calls the source's `getDragActor()`; look the drag actor up lazily.
    - Never give an St actor a negative CSS `margin` (Clutter margins are unsigned): inside a `BoxPointer` popup it ends in a NaN allocation (`StDrawingArea tried to allocate a size of -2147483648`), fatal in tests.
    - In tests, emitting `clicked` (or calling `activate()`) without a real event activates with a stale timestamp that mutter's focus-stealing prevention rejects (demands attention, no reveal). Click with the virtual pointer instead.

## Headless test & build traps

20. **`meson test` hangs in the VM** (X11/libpulse deadlock); always run via `./turtle vm test` (`--no-x11`, `GDK_DISABLE=vulkan`, `MESA_SHADER_CACHE_DISABLE=1`, `PULSE_CLIENTCONFIG`).
21. **Never pass `G_DEBUG=fatal-warnings` to `turtleSession.js`.** Nautilus inherits it and aborts on a harmless missing Tracker3 miner warning, causing "timed out waiting for Files to open from the dock". Use `./turtle vm session` (sets `FATAL=0` and runs strict shell log checks for `CRITICAL`/`JS ERROR`).
22. **Missing GSettings overrides in tests.** `GSETTINGS_BACKEND=memory` lacks GNOME's schema overrides — e.g. `org.gnome.mutter edge-tiling` defaults to `false` in tests (`true` in real sessions). Set it explicitly in tests that rely on it (or use `harness.js`).
23. **Virtual pointer starts at `(0, 0)`.** That triggers the top-left hot corner and opens the overview! Always move the pointer away from `(0, 0)` first.
    - **In `user` mode the overview opens again when a test's first app windows map.** It holds `Main.pushModal(global.stage)`, so virtual-pointer clicks go to the stage, not the app (Mutter still focuses the window on release, which hides the cause). After the windows are placed, hide the overview again and wait for `Main.modalCount === 0` before clicking into apps (`turtlePopupLayer`, `turtleBackgroundClick`).
24. **`PerfHelper` auto-exits after 30 s idle.** Any test taking >30 s fails at shutdown with "Failed to exit helper" unless it calls `Scripting.disableHelperAutoExit()` at startup.
25. **Stale builds from old mtimes.** ninja rebuilds an output only if an input is newer. A file synced with the host's mtime (`rsync -a`) can be older than the last build's outputs (another branch built in between, an edit reverted), so ninja keeps the old JS bundle or compiled schema. `./turtle` syncs VMs and the laptop with `--checksum --no-times` (changed files get a fresh mtime), and reconfigures a VM build that last built another tree. Never edit files in a VM's `~/gnome-shell` by hand; use `./turtle vm negative-test` for "without the fix" runs.
26. **Checking `metaWindow.is_hidden()` is not enough.** A stuck Mutter workspace switch updates bookkeeping without repainting. Always verify `actor.visible` (`painted()`) and inspect screenshots.

## Chrome rendering

27. **Direct scanout hides chrome over monitor-covering windows.**
    Mutter scans out the top window directly, skipping the whole stage paint, whenever its paint box equals the monitor (`meta-compositor-view-native.c` `find_candidate()`); it ignores shell actors above it. On non-primary monitors (no top bar strut) a *maximized* window qualifies, so a revealed workspace pill vanished on real KMS hardware. Chrome shown over such a window must `global.compositor.disable_unredirect()` (as OSDs/boxpointers do; `workspacePills.js` `_syncUnredirect()`). Headless VMs never scan out, so this can't be reproduced there.
    - The same hit the per-monitor workspace swipe over a fullscreen window: the overlay was drawn but never shown until the switch committed (a sudden jump on release). `virtualWorkspaces.js` holds `disable_unredirect()` for the overlay's lifetime, as stock `workspaceAnimation.js` does; the dock holds it while shown over a fullscreen window (`dock.js` `_syncFullscreen()`).
    - Every animated `actor.ease()` already holds it for its duration (`environment.js` `_makeEasePrepareAndCleanup`), so only chrome *at rest* over a monitor-covering window needs its own hold.
    - The hold is compositor-wide (all monitors) and also turns off VRR (`meta_onscreen_native_allow_vrr` follows the same `find_candidate()`), so take it only while something is actually drawn over such a window.
    - Tests can't query mutter's count; `turtleHelpers.js` `trackUnredirect()` counts the shell's calls.
28. **St `box-shadow` changes weight with actor size.**
    Below `2 × (border-radius + blur) + 1` px St blurs the actual shape; above it, it 9-slices a min-size prerender laid out for 1.5 × blur while the texture holds 1 × (`st-theme-node-drawing.c`), giving a visibly heavier, wider shadow. For boxes that grow (Spotlight), paint the shadow with `St.ShadowHelper` from the actual shape (`spotlight.js` `Frame`).

## Blur (`blur.js`, `shell-blur-effect.c`)

29. **Background blur must not read its own last drawing.**
    On a clipped redraw, the stage view outside the redraw clip still holds the previous frame, including the blurred surface itself; blitting the whole surface each paint blurs it into itself (smears, darkening). The effect keeps its capture, re-copies only `clutter_paint_context_get_redraw_clip()` (inset a logical pixel at fractional scales), and queues a whole repaint when the clip didn't cover it. Headless VMs always redraw the whole stage, so this path only runs on real hardware.
30. **`offscreen_redirect: ALWAYS` freezes a background blur.**
    BoxPointer, the dash and dialogs are painted offscreen and the offscreen is reused while only what's *behind* them changes, so the blur never updates. `blur.js` switches tracked surfaces' ancestors to `AUTOMATIC_FOR_OPACITY` (offscreen only while fading). Read the backdrop from the stage view's framebuffer, not the paint context's current one (an offscreen while fading).
31. **St box-shadows are painted under the whole box,** darkening a translucent blurred surface; blurred surfaces get `HollowShadowEffect` (outside the shape only) instead.
32. **Cogl decides blending from the pipeline state, not snippets' output.** A pipeline with an opaque color and a fragment snippet producing alpha is drawn without blending (transparent pixels overwrite). Give it a translucent base color. In GJS, `ClutterPaintContext.get_stage_view()`/`get_frame()` aren't callable, `get_redraw_clip()` is; `vfunc_modify_paint_volume` works (`volume.union_box()`).
33. **A `Meta.BackgroundActor` "untransformed" on the stage draws only the redraw clip.**
    When its content box equals its transformed rect (e.g. a full-monitor wallpaper on the monitor at 0,0), `MetaBackgroundContent` intersects with the paint context's redraw clip. An ACTOR-mode `Shell.BlurEffect` over it then caches a partly drawn wallpaper (the overview blur was gray on the laptop's primary only). Keep such a background slightly offset/oversized (`OVERVIEW_BLEED` in `blur.js`). Headless VMs always redraw the whole stage, so this only shows on real hardware.
34. **Never put a `HollowShadowEffect` (or another painting effect) on a `MetaWindowActor`.** On the folder popup's window actor it kept the shell from ever going idle (`Scripting.waitLeisure()`/`settle()` hung in `turtleSession`). Draw the shadow on a sibling actor behind it that follows it (`params.shadowActor` in `blur.track()`, see `dockFolders.js`).

## Overview drag and drop

35. **DnD picks with `Clutter.PickMode.ALL`.**
    `dnd.js` picks drop targets including non-reactive actors, so a decoration drawn over a target (the strip's current-workspace frame over its thumbnail) swallows drops unless an ancestor has a `_delegate` with `handleDragOver`/`acceptDrop`. That made the current workspace's thumbnail undroppable; the strip itself is now the drop target and hit-tests thumbnails and gaps geometrically.

## Gestures, grabs & menus (Turtle controls)

36. **Clutter actions only see events on reactive actors.** A capture-phase gesture on a non-reactive container (the quick settings grid) never runs; put it on the nearest reactive ancestor (the menu's actor).
37. **A recognizing gesture takes the press from everyone.** Moving to RECOGNIZING removes every actor from the event chain (`clutter_sprite_remove_all_actors_from_chain()`) and cancels the other gestures, so a capture-phase `ClickGesture` with `recognize_on_press` and a `may-recognize` filter (secondary button, Super) blocks St.Button clicks and `button-press-event` handlers under it: an input shield with no upstream hooks (`controls/editMode.js`).
38. **`console.warn()` is fatal in headless tests.** GJS logs it at WARNING level and tests run with `G_DEBUG=fatal-warnings`; use `console.log()` for expected failures (no session manager, no audio stream). Same for GJS's "Falling back to slow path" warning, e.g. quick settings' `_setDimmed()` easing its effect while hidden.
39. **ENTER/LEAVE handlers must return `EVENT_PROPAGATE`** (`clutter_actor_event()` warns otherwise): a grab actor's catch-all `event` handler must not stop crossing events.
40. **`PopupMenuManager.removeMenu()` leaves `activeMenu` set.** It drops the grab but not the reference; closing the menu after adding it back then pops a grab twice ("incorrect pop"). Clear `activeMenu`, and close before `addMenu()`.
41. **Writing several GSettings keys reloads in between.** `changed` fires synchronously on each write, so a handler that re-reads all keys overwrites in-memory edits not yet written; guard re-reads during your own writes (`controls/registry.js`).
42. **Off-stage actors:** keep views waiting for a placement in a hidden child of `Main.uiGroup`, not an unparented actor: theme lookups on off-stage widgets are criticals, and actors never destroyed with the stage get finalized by GC with JS destroy handlers connected (critical at shutdown).
43. **Never read a `GObject.BindingGroup`'s `source` from a notification its bindings cause.** Setting `source` binds (and syncs) with the group's mutex held, so a `notify::` handler on a target that reads `group.source` deadlocks the shell (idle, no error: `at-spi2-registryd` reports it unresponsive, portals time out). Network's primary indicator (`_primaryIndicatorBinding`) does this when the primary connection changes, e.g. Wi-Fi at login; defer to a `BEFORE_REDRAW` later (`controls/qsLayout.js`). A hung real session: ask the user to `kill -ABRT <pid>` from a text console; gnome-shell dumps the JS stack to the journal (`./turtle laptop logs --raw --since <time> -o cat`).
44. **Emitting `open-state-changed` on a quick settings submenu reaches `QuickSettingsMenu`.** It records the menu as its `_activeMenu` and closes it whenever quick settings closes. When a top bar dropdown borrows a control's menu (`controls/views.js` `emitOpenState()`), save and restore `_activeMenu` (and stub `_setDimmed`). Otherwise, gliding from the system menu to that control closes the dropdown in the middle of its own `open()`: the panel's menu manager pops the new grab, leaving an empty popup and dead input (2026-12-08 on the laptop; a VM shell crash).

## Pointer (shake to enlarge)

45. **Hiding the cursor drops the Wayland pointer focus.** `inhibit_cursor_visibility()` (first holder) makes mutter uninhibit unfocus on the seat, and with no unfocus inhibit left `meta_seat_native` takes the pointer focus off the surface under it (the app gets a leave; `get_sprite()` returns null). Hold `seat.inhibit_unfocus()` for as long as the cursor is hidden, like the magnifier, and release in reverse order (show the cursor first, then drop the unfocus inhibit) so the focus never drops in between; the stock magnifier does it the other way round.
46. **Cursor hide/show is refcounted and shared** with the lock screen and the magnifier: one missed `uninhibit_cursor_visibility()` leaves the user with no cursor until they log out. Keep a single guarded flag per owner and send every exit path (effect end, setting off, suppression, errors, destroy, stalled frames) through it.
47. **Clicks over app windows never reach the shell (except through `src/shell-background-click.c`, which wraps Mutter's filter), but held buttons do:** `global.get_pointer()`'s modifier mask has `BUTTON1_MASK`… while a button is down anywhere (virtual pointers too).
48. **Mutter rejects scale 2 on the test tool's 1280×720 virtual monitor** (a 640×360 logical monitor is below its minimum). `H.applyLayout('scaled-2x')` in `turtle-tools/vm/scenarios/lib/harness.js` adds a 2560×1440 test monitor and makes it the 2× primary.

## Turtle Extensions

49. **The shell runs with `GObject.gtypeNameBasedOnJSPath`.** GJS names a class without `GTypeName` after the *calling file* (`Gjs_<dir>_<file>_<Class>`, found from the stack). A wrapper around `GObject.registerClass` becomes "the caller" for every class (2026-12-09: all quick settings classes got `Gjs_extensions_context_*` → "already registered"). `extensions/context.js` recomputes GJS's name for non-extension callers and passes it as `GTypeName`.
50. **GJS warns on guint64 values above 2^53** ("cannot be safely stored in a JS Number"), fatal in tests — including signal arguments it marshals even if the handler ignores them. GnomeAutoar's `progress` signal and `get_total_size()` report unknown sizes as `G_MAXUINT64`: don't connect `progress`; `installer.js` reads the ZIP central directory itself and watches bytes on disk.
51. **Never make a sync D-Bus call from the shell to itself** (`Gio.DBusProxy.new_sync()` loading properties, `call_sync()` to `org.gnome.Shell`): the shell's main loop is the one that must answer, so it blocks until the 25 s timeout. Tests that exercise the shell's own D-Bus API use async calls (or a subprocess, like `turtle-ext`).
52. **`turtle-settings` gets gvc from a meson wrap** (`turtle-settings/subprojects/gvc.wrap`, pinned like gnome-shell's own `subprojects/gvc.wrap`), downloaded at `meson setup`; nothing to init in a new worktree. If the laptop build stops at "Subproject exists but has no meson.build file", an empty `turtle-settings/subprojects/gvc/` is left over on the laptop (rsync protects `subprojects/*/`): delete that folder there and rebuild.
53. **`gnome-shell-test-tool` gives every test its own XDG data/config/cache dirs** (and, in Turtle, state). Tests writing user data (Turtle Extensions, clipboard) find them via `GLib.get_user_*_dir()`; never hardcode `$HOME`.
54. **Every popup item's `activate` closes the whole menu** (`PopupMenuBase` connects it to `itemActivated()`). `MenuBuilder` toggles, radio groups and `addItem(..., {keepOpen: true})` replace the item's `activate()` so settings change in place. Side effect in tests: a menu that used to close itself now stays open, and closing quick settings with `{animate: false}` while a control's menu is open sets the stock dim effect's `brightness` (a `Cogl.Color`) directly, which GJS warns about (fatal in tests): close the control's menu first, animated.
55. **Shadows for Cairo drawings:** St draws `text-shadow`/`icon-shadow` only for labels and icons. Extension indicators get the bar's shadow from `views.js` `IndicatorShadow` (`St.ShadowHelper` made from what they draw, made again at each paint, since a helper alone only follows size changes). It's a horizontal `St.BoxLayout`, not an `St.Bin`: `ClutterBinLayout` only fills a child that *needs expand*, so a `y_align: FILL` indicator collapsed to its 0 px natural height.

## Scrolling

56. **Touchpad scrolls come with emulated wheel clicks.** Mutter follows each 10 libinput units of a finger scroll with a discrete UP/DOWN scroll event flagged emulated (`check_notify_discrete_scroll()` in `meta-seat-impl.c`), so a real flick sends one after nearly every smooth delta; skip them as St does. In JS the flag is `Clutter.EventFlags.FLAG_POINTER_EMULATED`: `Clutter.EventFlags.POINTER_EMULATED` is `undefined` and `& undefined` is always 0 (upstream `windowManager.js` has the same slip). Tests that scroll 1 unit per event never get the clicks; use steps of 10 or more (`kineticScroll.js` glided in the VM but never on hardware).

## Picture-in-picture & windows on all workspaces

57. **`make_above()` / `stick()` on a window that was never mapped trips `meta_window_set_stack_position_no_sync: assertion 'window->stack_position >= 0'`** (fatal in tests). Wayland clients set their title before the first commit, so title-based rules (`pip.js`) wait for the first map. Don't use `window.mapped` as "ready": it goes false again when the window is minimized.
58. **Windows on all workspaces fall through Turtle's virtual workspaces:** `_isManaged()` is false for them, `getWorkspaceOf()` is `undefined`, the engine's `workspace-changed` handling never sees them stick (it listens for `notify::on-all-workspaces` to tell the overview), and ShellApp sorts them first in `get_windows()` (they are "on the active workspace"), so `app.activate()` picks them over the app's real window. The shell's own helper surfaces (drop helper, folder popups) are stuck too: tell them apart with `isTagAlongWindow()`.
59. **Never show, hide or restack actors from inside `vfunc_allocate()`:** that queues a relayout during the layout pass, the actor still needs an allocation when the frame finishes, and clutter aborts in `clutter_actor_finish_layout()` ("Can't update stage views actor … because it needs an allocation", fatal in tests). Transforms (translation, scale, opacity) are fine; defer the rest to a `BEFORE_REDRAW` later. But a deferred show/hide lands a frame late, so in something that follows a gesture 1:1 it flickers for a frame: fade with opacity (plus `reactive = false`) instead of hiding (the tag-along glide, `workspacesView.js`). Hidden children aren't allocated either (`WorkspaceLayout` skips them; their `allocation` is stale): read a hidden window preview's place from `WorkspaceLayout.slotOf()`. And `WorkspacesView._onScrollAdjustmentChanged()` skips its update (workspace scales) while a relayout is pending, so a scroll set in the same frame as a relayout request is lost.
60. **`Clutter.ClickAction` is gone in Clutter 51;** use `Clutter.ClickGesture({required_button})` and its `recognize` signal.
61. **`WorkspacesDisplay.prepareToEnterOverview()` (also run when a swipe on the overview starts) destroys and re-adds the secondary monitors' views to `overviewGroup`,** on top of anything added there before: a layer meant to stay above the overview must re-raise itself on `overviewGroup`'s `child-added` (`pip.js`).
