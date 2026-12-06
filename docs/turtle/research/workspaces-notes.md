# Per-monitor workspaces: implementation notes

Implementation: `js/ui/turtle/virtualWorkspaces.js`, `js/ui/turtle/workspaceStrip.js`, `js/ui/turtle/workspacePills.js`, `js/ui/turtle/windowDrop.js`, plus minimal hooks in `main.js`, `windowManager.js`, `workspaceAnimation.js`, `altTab.js`, `windowMenu.js`, `workspace.js`, `workspacesView.js`, `overviewControls.js`, `panel.js`, and `src/shell-app.c`.

Enabled by `perMonitorWorkspaces: true` in `data/modes/turtle.json` (or `TURTLE_PER_MONITOR_WORKSPACES=1` in tests). Logs use prefix `turtle-vws:`.

## How it works

- **Parking model:** real workspace `0` (`STAGE`, always active) holds every monitor's visible windows; real workspace `1` (`PARK`, never shown) holds all hidden windows. `num-workspaces=2`, `dynamic-workspaces=false`, `workspaces-only-on-primary=false`.
- **Per-monitor state:** each monitor is keyed by vendor/product/serial (fallback: connector) so unplugging and replugging restores its workspaces and windows. Empty middle workspaces disappear on leave (deferred while the overview is open); each monitor always keeps one trailing empty workspace (`+`).
- **Inputs & navigation:**
  - `Super+PageUp/PageDown` switches the focused window's monitor; `Super+Shift+PageUp/PageDown` and window-menu Move move the focused window and follow it.
  - 3-finger horizontal swipe (and `Super` + finger scroll) slides that monitor's windows + wallpaper copy 1:1; rapid swipes mid-animation adopt the current animated progress.
  - Primary top-bar workspace indicator + non-primary floating `workspacePills` reflect engine `changed` / `progress` signals; scrolling switches that monitor, clicking toggles the single-state overview, and dragging a window onto either drops a `WorkspaceStrip` for moving windows without switching.
  - Dock (`dash.js` `setAppFilter`) lists unpinned running apps only when on screen and dims pinned apps whose windows are all parked (clicking activates and jumps to the app's workspace).
- **Hardening:**
  - Show → focus → hide switch order prevents cross-monitor focus jumps.
  - Synchronous `notify::user-time` reveal catches app activations (dock, Alt-Tab, links, notifications) before Mutter switches to `PARK`.
  - Stray real workspace switches are undone in a high-priority idle (never synchronously inside `active-workspace-changed`), restoring focus and skipping stock `_switchWorkspace` animations.
  - `notify::n-workspaces` restores `PARK` if an X11 client sets `_NET_NUMBER_OF_DESKTOPS=1`.
  - Window moves during workspace deletion are reconciled in an idle (synchronous reaction crashes Mutter).
  - `src/shell-app.c` invalidates app window sort order on `workspace-changed` and disables real workspace switching on activate.

## Critical post-mortem: why provisional parking broke real login

Early prototypes parked every new window until first map to hide background dialogs. On the first real laptop login, launching Nautilus from the dock with an activation token activated the window while still parked → Mutter switched to `PARK` → synchronous guard switched back → `"too much recursion"` (20,000+ loops/sec) before `_switchWorkspace` signalled completion → Mutter stayed permanently stuck in `meta_compositor_is_switching_workspace()`, deferring every `meta_window_actor_hide`/`show` (including the invisible dock drop helper, which swallowed every dock click).

**Fixes:** dropped provisional parking, made the stray-switch guard idle-deferred, hid the drop helper holder directly when unmapped, and added the real-app `tests/shell/turtleSession.js` pre-deploy gate (checks `actor.visible` and screenshots, not only `is_hidden()`).

## Accepted rare limits (stock Mutter)

- An X11 app updating `_NET_WM_USER_TIME` on a hidden window can reveal itself; `wmctrl`/`xdotool` (`ts=0`) bypass focus-stealing prevention; a dialog attached to its parent *after* mapping isn't caught until the next switch.
- Only `ParkingBackend` is implemented (`inhibit_mapped` fallback is unnecessary unless a future Mutter update breaks parking).
