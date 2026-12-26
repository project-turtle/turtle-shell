# Pitfalls: Workspaces, Mutter 51, focus, and input

Hard-won lessons on per-monitor workspaces, Mutter 51 struts/grabs/focus, Wayland drags, gestures, scrolling, pointer hiding, and PiP/tag-along windows.

## Per-monitor workspaces & parking

- **Never undo a Mutter workspace switch synchronously inside `active-workspace-changed`.** Switching back immediately re-triggers Mutter → `"too much recursion"` before `_switchWorkspace` signals completion, leaving Mutter permanently stuck mid-switch and deferring every window show/hide. Always undo in a deferred idle callback with re-entrancy guard.
- **Never provisionally park new windows before their first map.** Apps launched with an activation token (e.g. Nautilus) try to focus their window while parked, forcing Mutter onto `PARK`. Let new windows land and reconcile cleanly.
- **Why parking beats `inhibit_mapped()`.** Mutter 51's `inhibit_mapped()` breaks attention alerts, reports X11 apps as minimized, and keeps tiled windows on different workspaces resize-linked. Parking on workspace `1` avoids all three on stock Mutter.
- **Workspace-switch order matters.** Always show the new workspace's windows, focus one, *then* hide the old ones — otherwise focus jumps to another monitor.
- **Never react to window moves while Mutter is deleting a workspace.** It crashes Mutter; defer reconciliation until deletion finishes.
- **App window order goes stale under parking.** Clicking a dock icon or Alt-Tabbing picks a parked window first unless window lists prioritize visible windows on the active workspace (`src/shell-app.c`).
- **Empty-workspace cleanup vs overview & hotplug:**
  - Empty middle workspaces vanish immediately in the overview too (`renumbered` emitted synchronously; `VirtualWorkspacesView` permutes actors and `WorkspaceStrip` collapses/grows thumbnails). Only a drag over a monitor's strip holds removal (`holdCompaction()`), and release only re-queues `changed` if work was deferred (rebuilt clones of a dragged thumbnail window must stay hidden). On monitor replug, restore windows *before* empty cleanup.
  - **Overview previews must leave synchronously on move** (`window-moved` → `VirtualWorkspace.removeMovedWindows()`). Removing a dragged preview later destroys it mid restore-animation and trips `clutter_actor_set_child_above_sibling: assertion 'sibling->priv->parent == self'`. A newly inserted workspace must not add a window before the old workspace drops it (one preview per window: `metaWindow._delegate`).
- **Rapid swipes during a switch animation.** Starting a new 3-finger swipe cancels the ease; the stop handler must adopt the current animated progress before tearing down the overlay, or the next swipe jumps from a stale offset.
- **No signal for a changed parent:** Mutter doesn't tell when a window's transient parent changes or closes. Look again at the next event (map, focus, switch) and keep a dialog's workspace when its parent goes.

## Mutter 51 struts, monitors, grabs & systemd

- **Mid-screen struts on stacked monitors:**
  - Sliding the top bar upward for fullscreen on a bottom primary monitor pushes its actor into the top monitor; if layout still tracks it as a strut, Mutter stretches the strut across the primary monitor and shifts fullscreen up ~75 px. Keep the strut anchored to the primary monitor and clip sliding chrome (`dock`, `panel`, `pills`) to their own monitor.
  - Mutter applies 32 px of edge resistance to every horizontal edge (panel bottom, monitor seam, panel top). Don't extend a strut across the seam; `windowDrop.js` detects Mutter holding a moved window behind the bar and nudges it pre-frame.
- **Edge barriers must skip shared monitor edges.** Place dock/pill barriers only on outer spans with no neighboring monitor, or they trap the pointer at monitor seams.
- **Mutter drop-maximize uses the last motion before release.** Dragging quickly from the top bar onto the dropped workspace strip can still trigger maximize on release; `windowDrop.js` explicitly unmaximizes on strip drop (unless already maximized before the drag).
- **Mutter re-constrains from `unconstrained_rect`.** A strut change (`set_builtin_struts()`) or workspace switch re-constrains `window->unconstrained_rect`, pulling windows pushed down by the bar back into bar space when the strut drops. `panelLook.js` drops the strut only on `STAGE` while hidden; `PARK` keeps the strut with an external constraint (`_keepInBarSpace()`), and `getWorkAreaForMonitor()` still excludes the bar so overview layout stays steady.
- **Systemd unit name check (`src/shell-util.c`).** GNOME skips `gsd-xsettings` (leaving X11 apps tiny on HiDPI) and IBus unless the systemd unit matches `org.gnome.Shell*` (patched to also match `turtle-shell@*`).
- **Stock GNOME teardown/edge bugs:** guard against destroyed `uiGroup` children (`workspacePills`, `panelLook`) on shutdown, destroyed OSD actors on monitor unplug (`osdWindow.js`), and overview hide calls from aborted vertical swipes.

## Focus-stealing prevention ("X is ready")

Mutter refuses activations whose timestamp is older than `display.get_last_user_time()` and flags `demands_attention` if obscured (parked windows always are). `windowAttentionHandler.js` raises the window if requested within 1.5 s of a pointer click/tap, else sets the dock attention mark (`dockApps.js`).

- **Timestamp `0` traps:**
  - Activating with `0` outside an event makes Mutter treat *now* as user time, causing in-flight app launches to fail focus-stealing checks. Pass the event time, else `global.display.get_last_user_time()` (`eventTime()` in `virtualWorkspaces.js`).
  - **Launching** with timestamp `0` outside an event (drop-helper IPC, after `await`) sets startup time to `0`, so already-running apps (like Files) are always refused. Pass `userTime()` from `dockPlaces.js`. (`focus(0)` only updates focus time and is safe.)
- **Detecting recent clicks:** Wayland client clicks never reach shell event filters (Mutter's filter returns `STOP`). `windowAttentionHandler.js` tracks `last-device-changed` (+100 ms slack) to distinguish pointer activity from typing. Tests invoking the handler directly should set `Main.windowAttentionHandler.clickActivationWindow = 0`.
- **Settings panel handoff:** launching `gnome-<page>-panel.desktop` drops the startup token across D-Bus, so `settingsPanels.js` raises the existing Settings window with the event time before calling `launch-panel`.
- **Fast vs slow Wayland apps in tests:** fast apps with no startup sequence grab focus at map; test refusal by calling `window.activate(<old time>)` after placement (`turtleSession`).

## Focus, raising & Wayland drags (`backgroundClick.js`, `dragHover.js`)

- **Forwarding a click without focusing/raising:** Mutter ties focus/raise to the event's actor (`get_window_for_event()` in `src/core/events.c`), while Wayland pointer delivery uses the pointer pick. Passing the stage as actor in `shell-background-click.c` (`forward_unfocused()`) delivers the press to the app without focusing/raising, and its pointer serial still allows starting Wayland drags and valid xdg-activation tokens.
- **`MetaDnd` signals (`dnd-enter`, `dnd-position-change`, `dnd-leave`)** fire for all Wayland drags (never pure X11-to-X11 inside Xwayland). `dnd-leave` does not indicate drop vs cancel and Clutter 51 has no `clutter_get_current_event()`, so `Shell.util_get_hooked_event_type()` tracks the last non-crossing event through Mutter's filter (button release = drop, Escape = cancel; ignore crossing events emitted when the drag grab drops).
- **Raise on move/resize grab:** under raise-on-click, Mutter assumes the click already raised the window (`meta-window-drag.c`). A held/unfocused press must raise on `grab-op-begin` so moving a background window doesn't slide it behind others.
- **Restoring exact stack order:** Mutter has no "stack below X" API (only `raise()`/`lower()`). Restore a lifted window's old position by re-raising the windows that were above it in order.

## Gestures, grabs & menus (`controls/`)

- **Clutter actions only fire on reactive actors.** Attach capture-phase gestures to the nearest reactive ancestor (e.g. menu actor, not a non-reactive grid).
- **`ClickGesture` with `recognize_on_press` acts as an input shield:** moving to `RECOGNIZING` strips all actors from the sprite event chain (`controls/editMode.js`).
- **`Clutter.ClickAction` is removed in Clutter 51;** use `Clutter.ClickGesture({required_button})` + `recognize`.
- **Crossing events must propagate:** `ENTER`/`LEAVE` handlers must return `EVENT_PROPAGATE` (`clutter_actor_event()` warns otherwise).
- **`PopupMenuManager.removeMenu()` leaves `activeMenu` set:** clear `activeMenu` and close before `addMenu()`, or closing pops a grab twice ("incorrect pop").
- **Submenu `open-state-changed` leaks into `QuickSettingsMenu`:** when a top-bar dropdown borrows a control's menu (`controls/views.js` `emitOpenState()`), save/restore `_activeMenu` and stub `_setDimmed`, or gliding from system menu to the control pops the new grab mid-open.
- **GSettings write re-entrancy:** writing multiple keys fires `changed` synchronously per key; guard reload handlers during writes (`controls/registry.js`).
- **Never read `GObject.BindingGroup.source` inside a binding-triggered `notify::` handler:** `source` holds the group mutex, causing a silent shell deadlock (e.g. Network `_primaryIndicatorBinding` on Wi-Fi login; defer to `BEFORE_REDRAW` in `controls/qsLayout.js`). To diagnose a hung real session, `kill -ABRT <pid>` from a TTY dumps the JS stack to the journal.
- **Off-stage actors:** park unplaced views in a hidden child of `Main.uiGroup` (never unparented) to avoid theme-lookup criticals and shutdown GC destroy errors.

## Pointer & scrolling

- **Hiding the cursor drops Wayland pointer focus.** First holder of `inhibit_cursor_visibility()` lets `meta_seat_native` clear pointer focus (`get_sprite()` becomes null). Hold `seat.inhibit_unfocus()` while hidden and release in reverse order (show cursor first, then drop unfocus inhibit).
- **Cursor visibility is refcounted and shared** with lock screen and magnifier: one missed `uninhibit_cursor_visibility()` leaves no cursor until logout. Funnel every exit path through one guarded flag.
- **Held mouse buttons are visible globally:** clicks over apps never reach shell filters (outside `shell-background-click.c`), but `global.get_pointer()` modifier mask reports `BUTTON1_MASK`… everywhere.
- **Touchpad scrolls emit emulated wheel clicks:** Mutter emits a discrete UP/DOWN scroll with `Clutter.EventFlags.FLAG_POINTER_EMULATED` every 10 libinput units. Note the exact constant name: `Clutter.EventFlags.POINTER_EMULATED` is `undefined` (`& undefined === 0`!). Tests must scroll ≥10 units per step to exercise real touchpad behavior.

## Picture-in-picture & tag-along windows

- **Wait for first map before `make_above()` / `stick()`.** Calling either before first map trips `meta_window_set_stack_position_no_sync: assertion 'window->stack_position >= 0'`. Don't use `window.mapped` as "ever mapped" (it flips false when minimized).
- **On-all-workspaces windows bypass virtual workspaces:** `_isManaged()` is false, `getWorkspaceOf()` is `undefined`, stick changes arrive via `notify::on-all-workspaces`, and `ShellApp.get_windows()` sorts them first (`app.activate()` picks PiP unless filtered). Distinguish tag-along windows from shell helpers with `isTagAlongWindow()`.
- **Never show, hide, or restack inside `vfunc_allocate()`.** That queues a relayout mid-layout and aborts in `clutter_actor_finish_layout()`. Transforms/opacity are safe (use opacity + `reactive = false` for 1:1 gesture hides instead of a frame-late `BEFORE_REDRAW`). Hidden children aren't allocated (`WorkspaceLayout.slotOf()` reads their slot). `WorkspacesView._onScrollAdjustmentChanged()` skips updates while relayout is pending.
- **`WorkspacesDisplay.prepareToEnterOverview()` re-adds secondary views on top of `overviewGroup`:** floating overview layers (`pip.js`) must re-raise on `overviewGroup` `child-added`.
- **Letting the pointer through a window:** set `reactive = false` on *all* its surface actors (the window actor alone does nothing). Mutter turns subsurfaces back on as they update (browser videos), so watch `notify::reactive` and `child-added` (`ClickThrough` in `pipHover.js`). Clutter only picks again under a still pointer after a relayout: `actor.queue_relayout()` (`global.sync_pointer()` is gone in 51).
- **Turn it off before the pointer arrives:** the app gets the pointer's enter before the shell hears of the motion, and shows its hover controls. PiPs that dodge or ghost let the pointer through all the time; the shell compares `global.get_pointer()` with their frame.
- **Sliding a window off its monitor:** move its actor (`translation_x`) with a clip to the monitor, not the window: a neighboring monitor would show it, and mutter would move it there. Give it opacity 254 meanwhile: mutter culls what is under an opaque surface without regard for the clip, leaving undrawn (white) patches.
- **Super and the pointer over an app's window never reach the shell:** listen to the cursor tracker's `position-invalidated` and the keymap's `state-changed` (any modifier, at once), and poll `global.get_pointer()` while it matters.
- **Focus a window before its app can start a resize.** If a resize begins on a window without the focus, Mutter 51 sends the resized window's size to the window that loses it (`is_drag_resizing_window()` compares two `NULL`s). Stock Mutter focuses on every press; a press handed over with the stage as its actor (`shell-background-click.c`) doesn't. Where the window has to stay unfocused, send the other one its size again in `grab-op-begin` (`restore_focused_size()`): both messages go out together.
- **Re-picking under a still pointer without waiting for a frame:** turn `reactive` off and on again on the actor the pointer is on (`_setThrough()` in `pipHover.js`). Only that actor has `has_pointer`, not its parents.
- **`Clutter.Clone` ignores its source's opacity:** copies of a see-through window (workspace slides, overview) must bind or set their own.
- **Moving a window straight up or down with most of it off the screen** makes Mutter warn "No rect to shove into found!" (it keeps x fixed, and keeps up to 75 px on the screen), which fails tests. Ask for another x too and let the external constraint set the right one (`_place()` in `pipSnap.js`).
- **A drag that starts on a small shell actor needs a grab from the press on** (`global.stage.grab()`): once the pointer is over an app's window, Mutter sends the motion there and the gesture never hears of it (`_createHandle()` in `pipSnap.js`).
- **Edge tiling can't be turned off for one window.** Mutter tiles or maximizes in `end_grab_op`, before `grab-op-end`. `pipSnap.js` keeps the frame with a `Meta.ExternalConstraint` and unmaximizes in a `Meta.LaterType.RESIZE` later; `refusesTiling()` leaves out the preview and the resize animation.
- **`position-changed` fires before the window's actor moves.** Anything that copies the actor updates on the actor's `notify::position` or after `move_frame()` returns, else it is a frame late.
- **Never move a window that is leaving fullscreen:** until its app has drawn it smaller it is still as large as the screen, and a move makes Mutter keep that size. Wait for the smaller size first (`_onFullscreen()` in `pipSnap.js`).
