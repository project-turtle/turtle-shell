# Dock file drop & pinned folder popups: implementation notes

Implementation: `js/ui/turtle/dockDrop.js`, `js/ui/turtle/dockFolders.js`, `data/turtle-dock-drop-helper.js`, `data/org.gnome.shell.turtle.gschema.xml`, plus hooks in `js/ui/turtle/dock.js`, `js/ui/dash.js`, `js/ui/main.js`, `data/meson.build`, and `src/shell-util.c`.

Enabled by `dockFileDrop: true` and `dockFolders: true` in `data/modes/turtle.json`. Logs use `turtle-dock-drop:` and `turtle-dock-folders:`.

## Adopted GTK4 helper architecture

1. **Single helper subprocess (`data/turtle-dock-drop-helper.js`):** launched via `Meta.WaylandClient` (`GSK_RENDERER=cairo`, `GTK_A11Y=none`) speaking JSON-lines over stdin/stdout. Hosts two titled `UTILITY` toplevels:
   - **Drop target:** invisible window (paints alpha `0.01` so GTK commits a buffer; shell holder at opacity `0` remains pickable) adopted directly above `Main.dock` in `uiGroup`. `inhibit_mapped()` while idle so dock clicks pass through; uninhibited on `Meta.Dnd` `dnd-enter` and re-inhibited 800 ms after `dnd-leave`.
   - **Folder popup:** GTK4 file grid (up to 6×4 then scrolls), sorted newest-first (`max(mtime, ctime)` with microsecond tie-break), async thumbnails via `GnomeDesktop`, click to open, bidirectional Wayland DnD with apps.
2. **Why `UTILITY` window type:** with the strut-free dock (`affectsStruts: false`), `UTILITY` aligns pixel-exact over the dash, never steals focus on map, stays skip-taskbar (out of Alt-Tab, overview, and dock), and beats underlying normal windows for X11 drops (unlike `DESKTOP` or `DOCK`).
3. **Resilience:** missing/crashing helper restarts up to 3 times then disables gracefully without affecting the dock.
4. **Pinned folders & file ops:** stored in `org.gnome.shell.turtle` `dock-folders` (default `['xdg:DOWNLOAD']`). Dragging a folder from Files shows a "Pin to Dock" slot; dropping files on a folder icon copies/moves via `org.gnome.Nautilus.FileOperations2` (`CopyURIs`/`MoveURIs`, preserving progress/conflicts/Undo, GIO fallback); dropping files on an app icon uses `app_info.launch_uris()` (copy-only so sources never delete files).

## Key GTK4 / Mutter gotchas discovered

- **Never call `make_above()` before first `shown`, or `inhibit_mapped()` synchronously inside `shown`:** defer `make_above()` to first `shown` (avoids Mutter stack assertion) and defer `inhibit_mapped()` to the next redraw so it sticks.
- **No GTK tooltips inside the helper:** tooltips spawn extra toplevel popups that confuse/crash shell window adoption.
- **Explicit drag read & `G_TYPE_FILE`:** GTK `DropTarget.preload` did not populate `value` here, so the helper calls `Gdk.Drop.read_value_async`; outbound popup drags provide `G_TYPE_FILE` (boxed `Gdk.FileList` via `GObject.Value.set_boxed` arrived empty in GJS).
- **Dash layout & drag threshold:** resync drop target rects from `_dashContainer` (and on drag motion) since the outer dock allocation doesn't change when icons reorder; folder icons omit `DND.makeDraggable`'s `timeoutThreshold: 200` so drags start immediately; reorder computes index from visual order excluding the dragged gap.
- **Systemd unit check (`src/shell-util.c`):** patched to recognize `turtle-shell@*` alongside `org.gnome.Shell*` so `gsd-xsettings` (X11 HiDPI scaling) and system IBus start in the Turtle session.

## Known limits

- **Upstream Mutter 51 bug (X11 → Wayland drops on HiDPI screens):** `meta-xwayland-dnd.c`'s `repick_drop_surface` positions the hidden X11 drop proxy using Wayland logical coordinates instead of `meta_xwayland_get_effective_scale()`, breaking all X11 → Wayland drops on scaled screens (in stock GNOME too; works at 100% scale).
- X11 drags emit no `dnd-position-change`, so dragging from an X11 app doesn't auto-reveal a hidden dock at the bottom edge.
- Primary-monitor dock only; hovering an app icon opens its window picker, and hovering a folder or drive its popup (`dockDragHover.js`), but folders inside the popup don't spring open; no multi-select or item context menu inside the folder popup; 0.8 s post-drag window while the drop helper unmaps; strings not yet translatable.
