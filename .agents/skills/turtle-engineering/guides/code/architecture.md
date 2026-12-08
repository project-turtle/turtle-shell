# Architecture

Turtle Shell is a **GNOME Shell 51.1 fork** (single unified repo, branch `main`, remote `upstream` → GNOME Shell `51.1`) running on **stock Fedora Mutter** (no Mutter fork).

## Design principle: small upstream diff

Rebasing onto a new GNOME release every 6 months stays cheap only if new functionality lives in dedicated Turtle modules and hooks into upstream files stay minimal.
- New features live in dedicated `js/ui/*.js` files registered in `js/js-resources.gresource.xml`.
- Upstream `js/ui/*` files get small, clearly marked hooks gated by session-mode flags (`hasPerMonitorWorkspaces`, `hasSpotlight`, `hasTurtlePanel`, `allowUserExtensions`).
- Do **not** fork Mutter unless a feature is genuinely impossible without it; maintaining a custom Mutter means tracking ~5 Fedora security/point updates per cycle and fixing SONAME/rpath loading conflicts.

## Module map

| File | Responsibility |
|---|---|
| `data/modes/turtle.json` | Session mode: `allowUserExtensions: false`, panel layout (`clock` left, `workspaceIndicator` center, right unchanged), enables Turtle features |
| `data/org.gnome.shell.turtle.gschema.xml` | Fork-only GSettings schema (pinned dock folders, etc.), compiled at build time (`build_by_default: true`) and published in `session-data/glib-2.0/schemas/` |
| `data/turtle-dock-drop-helper.js` | Standalone GTK4 subprocess spawned via `Meta.WaylandClient`. Hosts two titled toplevels: (1) invisible dock file-drop target, (2) pinned folder popup grid with async thumbnails and bidirectional Wayland DnD |
| `js/ui/turtle/dock.js` | Native bottom dock wrapping stock `Dash.Dash` (no strut, intellihide, edge pressure reveal, all running apps with dimmed dots for apps with no window on screen, animated icon add/remove, monitor-clipped slide) |
| `js/ui/turtle/dockApps.js` | The dock's app icons via `Dash.setRunningStyle()` / `setActivateHandler()`: a dot per window (up to 4, opaque = on screen), focused-app tint, and the **window picker** (`PopupMenu` of live previews in opening order; drags go to a `DesktopDropTarget` or the indicator strip via `windowDrop.beginShellDrag()`) |
| `js/ui/turtle/dockDrop.js` | Coordinates shell-side dock file drops with `turtle-dock-drop-helper.js`, keeps dock revealed during drags, hides helper reliably on end |
| `js/ui/turtle/dockFolders.js` | Pinned folders section at the right end of the dock (separator, pin-to-dock slot, reorder, right-click menu, Nautilus `FileOperations2` D-Bus copy/move, popup placement) |
| `js/ui/turtle/dockPlaces.js` | Mounted drives and the trash after the pinned folders (a section inside `FolderSection`): click raises a Files window showing it (`FileManager1.OpenWindowsWithLocations`) or opens a new one (`nautilus --new-window`); drive menu (Eject / Remove from Dock until remounted); trash full/empty via gvfs; dock icons dragged onto the trash are unpinned/ejected (`trashAction`), with drag labels; files dropped on it are trashed by the helper (`trash` target kind) |
| `js/ui/turtle/virtualWorkspaces.js` | Per-monitor workspace engine: visible windows on Mutter workspace `0` (`STAGE`), hidden windows parked on workspace `1` (`PARK`); monitor identity by vendor/product/serial across hotplug; empty-middle cleanup (also in the overview, held per monitor by `holdCompaction()` while a drag is over its strip); inserting a workspace at an index (`moveWindowTo(..., {insert: true})`, `canInsert()`); `launchOn(app, monitor, ws, {insert})` opens a new window of an app on a workspace (kept for it until the window maps); activation reveals slide there (the switch commits first, the overlay plays after); `renumbered` (synchronous old→new index map) and `window-moved` signals so overview views move per-workspace actors instead of rebuilding; accidental-switch undo; per-monitor swipe (no workspace-switch OSD) |
| `js/ui/turtle/spotlight.js` | Spotlight overlay replacing the app grid & overview search: Search (`Super+Space`, typing in overview), Apps grid (`Super+A`, Show Apps, 3-finger swipe down) and Clipboard (`Super+V`) views; synchronous whole-list ranking; per-item ⋯ menus; app drags (`AppDragSource`, `isTurtleAppSource`: dock pins via `Dash.getAppFromSource()`, `DesktopDropTarget` / `windowDrop.beginShellDrag(null, …)` open on a workspace). `shellKeybindingSettings()` moves the notification list to Super+N when the shell keybindings aren't relocated (tests) |
| `js/ui/turtle/spotlightItems.js` | Search's non-app items (system actions, Turtle commands, quick toggles, Settings pages, the views), `matchTier()` ranking, accelerator labels from the live keybinding settings |
| `js/ui/turtle/clipboardHistory.js` | Clipboard history (`Meta.Selection` `owner-changed`): text (+ images if enabled), dedupe-to-top, pin, max items, pause, secret/lock-screen skip, saving (`$XDG_DATA_HOME/turtle-shell/clipboard/`, 0600). Settings `org.gnome.shell.turtle.clipboard` |
| `js/ui/turtle/workspaceStrip.js` | Per-monitor live workspace thumbnail strip (trailing empty workspace, no `+`; windows draggable out of thumbnails in the overview), used in overview and window-drag drop strip. The strip itself is the DnD target (`targetAt()`: thumbnail, or gap before thumbnail *i* → new workspace); no drop highlight; a half-width slot opens for gap drops; thumbnails grow/collapse on insert/removal (`renumbered`) |
| `js/ui/turtle/panelLook.js` | Clear top bar with text shadow, solid black only for maximized or full-width-tiled windows on primary, 1:1 fullscreen slide-away |
| `js/ui/turtle/windowDrop.js` | Polls pointer during Mutter `MOVING` grabs, drops `WorkspaceStrip` below indicator/pill after 150 ms hover (thumbnail or gap targets via `strip.targetAt()`), shrinks translucent window clone to cursor (shell DnD drags from the window picker use the same dwell via `beginShellDrag()`), undoes unwanted top-edge maximize on strip drop, skips mid-screen bar/seam edge resistance |
| `js/ui/turtle/workspacePills.js` | Floating workspace indicator pill at the top of non-primary monitors (clear like the top bar's indicator, black over a window, following switches/overview 1:1; intellihide, click → overview, scroll → switch, drag target) |
| `js/ui/turtle/blur.js` | Blur behind shell surfaces (session mode flag `blur`, `TURTLE_BLUR=1` in tests; settings `org.gnome.shell.turtle.blur`). Surfaces register with `Blur.track(actor, group)` (dock, popovers via `boxpointer.js open()`, banners, OSDs, switchers, dialogs, dash labels, Spotlight, drop strip, folder popup window): `Shell.BlurEffect` BACKGROUND mode, colors/borders from a generated custom stylesheet, shadows drawn outside the shape (`HollowShadowEffect`). The overview's blurred wallpaper (ACTOR mode, per monitor) sits at the bottom of `overviewGroup` |
| `src/shell-blur-effect.c` | Stock blur effect, extended: BACKGROUND mode keeps its capture between frames and re-copies only the repainted region (queues a whole repaint when that didn't cover it), reads from the stage view's framebuffer (also inside offscreen-painted ancestors), fades with paint opacity, scales the radius by the view scale, and has `corner-radius` |
| `js/ui/turtle/appIndicators.js` | App indicator / tray icons in the top bar (session mode flag `appIndicators`, `TURTLE_APP_INDICATORS=1` in tests). Replaces the extension's `extension.js`: owns `org.kde.StatusNotifierWatcher` for the whole session and hides the icons on the lock screen. Settings: `org.gnome.shell.turtle.appindicator` (same keys as the extension) |
| `js/ui/turtle/appIndicators/` | Vendored [gnome-shell-extension-appindicator](https://github.com/ubuntu/gnome-shell-extension-appindicator) protocol code (SNI, DBusMenu, XEmbed tray), upstream file names kept so it can be re-synced from `ref/appindicator`; local changes are marked `turtle-shell` (interfaces from the JS gresource, `tools/busAnalyzer.js` installed in `$pkgdatadir/appindicator`, lock-screen hiding) |
| `src/shell-util.c` | Recognizes `turtle-shell@*` systemd unit names alongside `org.gnome.Shell*` so X11 settings (`gsd-xsettings`) and IBus start properly |
| `src/shell-app.c` | Workspace-aware app window ordering (windows on screen first) and activation without a real workspace switch |

## Reference repos (`ref/`, read-only)

- `ref/mutter/` — Mutter 51.1 source (check before guessing compositor/grab/strut/DnD behavior!)
- `ref/dash-to-dock/` — reference for dock behaviors (intellihide, workspace isolation)
- `ref/paperwm/` — reference for per-monitor virtual workspaces and clones
- `ref/desktop-icons-ng/` — reference for `Meta.WaylandClient` GTK4 DnD helpers
- `ref/appindicator/` — upstream of the vendored `js/ui/turtle/appIndicators/` (diff against it when updating)

## Session data & schemas on the laptop

`turtle-tools/laptop/session/turtle-shell-launch` sets `XDG_DATA_DIRS="$PREFIX/session-data:..."` (NOT the full `$PREFIX/share`, which would shadow system `.desktop` files). Only `modes/` and `org.gnome.shell.turtle.gschema.xml` are exposed in `session-data/`. Any new Turtle GSchema must be added to `turtle-tools/laptop/turtlectl`'s `cmd_build` copy step as well as `data/meson.build`.
