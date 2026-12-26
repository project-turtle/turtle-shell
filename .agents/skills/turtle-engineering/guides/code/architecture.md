# Architecture

Turtle Shell is a **GNOME Shell 51.2 fork** (branch `main`; `origin` = this repo, `gnome` = upstream GNOME Shell) running on **stock Fedora Mutter** (no Mutter fork).

## Design principle: small upstream diff

Rebasing onto a new GNOME release every 6 months stays cheap only if new functionality lives in Turtle's own modules and hooks into upstream files stay minimal.
- New features live in `js/ui/turtle/` (registered in `js/js-resources.gresource.xml`; a missing entry fails at runtime, not at build time — `python3 turtle-tools/pr-check.py` catches it).
- Upstream `js/ui/*` files get small, clearly marked hooks gated by session-mode flags (`hasPerMonitorWorkspaces`, `hasSpotlight`, `hasTurtlePanel`, `allowUserExtensions`, …).
- Do **not** fork Mutter unless a feature is genuinely impossible without it: a custom Mutter means tracking every Fedora update and fixing SONAME/rpath conflicts.
- Each module's header comment explains how it works; this map only says where things are.

## Module map

| File | Responsibility |
|---|---|
| `data/modes/turtle.json` | Session mode: `allowUserExtensions: false`, panel layout, enables Turtle features |
| `data/org.gnome.shell.turtle.gschema.xml` | Turtle's GSettings schemas (`org.gnome.shell.turtle` and children), published in `session-data/glib-2.0/schemas/` |
| `data/turtle-dock-drop-helper.js` | GTK4 subprocess (`Meta.WaylandClient`): invisible dock file-drop target and folder popup grid |
| `data/turtle-ext.js` | `turtle-ext` CLI for Turtle Extensions (`$PREFIX/session-bin/`) |
| `js/ui/turtle/dock.js` | Native bottom dock wrapping stock `Dash.Dash`: no strut, intellihide, edge-pressure reveal, running apps, monitor-clipped slide |
| `js/ui/turtle/dockApps.js` | Dock app icons: per-window dots, focused tint, attention mark (replaces "is ready"), **window picker** (drags via `windowDrop.beginShellDrag()`) |
| `js/ui/turtle/appMenu.js` | Dock right-click app menu and shared Spotlight app actions (`App Details` submenu, `Quit N Windows`) |
| `js/ui/turtle/dockMenu.js` | Dock's own right-click menu (visibility, Apps button, Trash, Settings) and drag-to-resize on dock separators |
| `js/ui/turtle/dockDrop.js` | Shell side of dock file drops with the drop helper |
| `js/ui/turtle/dockDragHover.js` | Files held over a dock icon: opens the window picker (apps) or the folder popup (folders, drives) without a grab or the focus, goes to the window held over (polls the pointer) |
| `js/ui/turtle/dockFolders.js` | Pinned folders on the dock: pin slot, reorder, menu, Nautilus `FileOperations2` copy/move, popup placement |
| `js/ui/turtle/dockPlaces.js` | Mounted drives and trash after pinned folders: open/raise in Files, eject, trash full/empty, drag-to-trash unpins |
| `js/ui/turtle/genie.js` | **Genie minimize** (affine 3D trapezoid shrink/grow into dock icon); hooked from `windowManager.js`; settings `org.gnome.shell.turtle.minimize-animation` (Windows → Minimize → Advanced) |
| `js/ui/turtle/windowInert.js` | Makes minimizing/unminimizing window actor trees non-reactive until near arrival (`unminimize-input-at`) so clicks pass through |
| `js/ui/turtle/popupGrow.js` | Dock popups (folder popups, window picker) grow out of and shrink into their icon |
| `js/ui/turtle/popupScroll.js` | Wraps `PopupMenu` boxes in a monitor-height-bounded `MenuScrollView` so tall menus scroll |
| `js/ui/turtle/virtualWorkspaces.js` | Per-monitor workspace engine: visible windows on Mutter `0` (`STAGE`), hidden on `1` (`PARK`); monitor identity, empty-middle cleanup (`holdCompaction()`), insert-at-index, `launchOn()`, per-monitor swipe |
| `js/ui/turtle/switchProgress.js` | Shared 1:1 progress tracker that drives chrome (top bar, dock, dim) during workspace switches and overview transitions |
| `js/ui/turtle/switchSeam.js` | Workspace-switch **seam** bar (`seam`, `seam-width`, `seam-tint`) |
| `js/ui/turtle/workspaceStrip.js` | Per-monitor row of live workspace thumbnails (overview & drag drop strip) and drop-target hit testing (`targetAt()`) |
| `js/ui/turtle/windowDrop.js` | Window and file drags: drops workspace strip after 150 ms hover (files: `strip.holdFile()` switches workspace, `_updateEdge()` handles the screen edges); for windows, shrinks window clone to cursor, cancels unwanted top-edge maximize, skips mid-screen edge resistance |
| `js/ui/turtle/workspacePills.js` | Floating workspace indicator at the top of non-primary monitors |
| `js/ui/turtle/panelLook.js` | Adaptive top bar: clear with shadow, solid black behind maximized/full-width-tiled windows, slides away for fullscreen |
| `js/ui/turtle/spotlight.js` | Spotlight overlay: Search (`Super+Space`), Apps (`Super+A`, 3-finger swipe down), Clipboard (`Super+V`), app drags |
| `js/ui/turtle/launchers.js` | Custom app-launcher shortcuts (`launchers` key, `Main.launchers`; Settings side in `turtle-settings/panels/keyboard/cc-turtle-launchers.c`) |
| `js/ui/turtle/tips.js` | Shell side of the **Tips app** (`Main.tips`, `TURTLE_TIPS=1`): opens its welcome on the first login after installing, and Spotlight or Settings pages for it (D-Bus `org.gnome.Shell.Turtle.Tips`) |
| `data/tips/` | The **Tips app** (GTK 4, GJS): texts in `tips.json`, pictures drawn by `make-pictures.py`; plan in `docs/turtle/tips-app.md` |
| `js/ui/turtle/screenOff.js` | **Screen Off** without locking (`Main.screenOff`, `TURTLE_SCREEN_OFF=1`, `turn-off-screen` shortcut): Mutter's `PowerSaveMode` plus a modal grab that swallows the waking input |
| `js/ui/turtle/shortcuts.js` | Spotlight shortcut-recorder helpers: accelerator formatting, validity, conflict checks |
| `js/ui/turtle/spotlightItems.js` | Search's non-app items (system actions, commands, Settings pages), `matchTier()` ranking, accelerator labels |
| `js/ui/turtle/clipboardHistory.js` | Clipboard history (`Meta.Selection`, `org.gnome.shell.turtle.clipboard`), persisted under `$XDG_DATA_HOME/turtle-shell/clipboard/` (0600) |
| `js/ui/turtle/kineticScroll.js` | Kinetic (inertial) touchpad scrolling for `St.ScrollView` |
| `js/ui/turtle/blur.js` | Blur behind shell surfaces (flag `blur`, `TURTLE_BLUR=1`, `org.gnome.shell.turtle.blur`); `Blur.track(actor, group)` |
| `js/ui/turtle/blurPopupStyle.js` | Translucent controls inside blurred popups (Blur my Shell styles, GPL-3.0) |
| `src/shell-blur-effect.c` | Extended stock blur effect: cached `BACKGROUND` capture, `corner-radius`, view-scale-aware radius |
| `js/ui/turtle/materialColor.js` | Material 3 color extraction and HCT palette engine (pure JS) |
| `js/ui/turtle/dynamicColors.js` | Wallpaper seed colors and tinted shell palette (`org.gnome.shell.turtle.tint`) |
| `js/ui/turtle/appTint.js` | **App tinting** (`TURTLE_APP_TINT=1`, `tint.enabled` + `tint.apps`): writes `~/.config/gtk-4.0/turtle-colors.css`, sets shell/GNOME accent, pulses portal so open GTK 4 apps reload (with short reduced-motion flip for Files; cleaned up by `turtle-session-cleanup`) |
| `js/ui/turtle/settingsPortal.js` | Turtle's `xdg-desktop-portal` Settings backend (`org.freedesktop.impl.portal.desktop.turtle`, packaged from `data/xdg-desktop-portal/` into `session-data/`) |
| `js/ui/turtle/popupLayer.js` | Raises Wayland app popups (`xdg_popup`) above shell chrome |
| `js/ui/turtle/settingsPanels.js` | Raises the running Turtle Settings window when opening a Settings page instead of "Settings is ready" |
| `js/ui/turtle/pip.js` | Picture-in-Picture floating layer (`TURTLE_PIP=1`, `org.gnome.shell.turtle.pip`): always on top, tag-along, excluded from dock/Super+Tab, floats above overview |
| `js/ui/turtle/pipSnap.js` | Where PiP windows rest: **Snap To** (`snap-to`; owned by `pip.js` as `Main.pip.snap`): throwing, gliding to edges and corners, following the top bar, undoing mutter's edge tiling. Also slides the ones that dodge |
| `js/ui/turtle/pipHover.js` | **On Hover** for PiP windows (`hover-action`: Dodge, Ghost; `Main.pip.hover`): letting the pointer through, and holding them with Super |
| `js/ui/turtle/quitApps.js` | **Quit apps before logout** (`TURTLE_QUIT_APPS=1`): `EndSessionDialog._confirm()` asks open apps to quit (SIGTERM for Chromium/Electron, Firefox left alone, else close windows) and shows the "Logging Out…" card |
| `js/ui/turtle/appIndicators.js` + `appIndicators/` | Tray icons (`TURTLE_APP_INDICATORS=1`, `org.gnome.shell.turtle.appindicator`), vendored from Ubuntu's appindicator extension (`ref/appindicator`; local edits marked `turtle-shell`) |
| `js/ui/turtle/trayIconShadow.js` | Radial drop shadow wrapper behind tray icons on the clear top bar (works for raw `IconPixmap` and XEmbed icons) |
| `js/ui/turtle/controls/` | **Controls** in top bar & quick settings (`TURTLE_CONTROLS=1`, `org.gnome.shell.turtle.controls`): model, registry, stock adapters, views, grids/tiles, slider device labels, top bar zones, Edit Mode, built-ins (`builtin/`) |
| `js/ui/turtle/bluetooth/` | **Bluetooth devices** (`TURTLE_BLUETOOTH=1`, `org.gnome.shell.turtle.bluetooth`): merged `BtClient` + optional **BudsLink** D-Bus client + custom names/icons (`store.js`, `budsLink.js`, `deviceMenu.js`, `sound.js`); built-in controls `noiseControl.js` & `bluetoothDevices.js` |
| `js/ui/turtle/extensions/` | **Turtle Extensions** (`Main.turtleControls.extensions`): manifest (`apiVersion` "major.minor", shell API 1.1), per-extension store, extension context, shared meters (`meters.js`: `ctx.meters`, `menu.addMeter()`), dev reloader, `.turtle-ext` installer, crash guard, D-Bus API `org.gnome.Shell.Turtle.Extensions` |
| `js/ui/turtle/buildInfo.js` | Reads build metadata (version, git SHA, channel) from `$PREFIX/BUILD-INFO` with `Config` fallback |
| `js/ui/turtle/keyDisplay.js` | Shortcut keycap overlay for README media recording only (`TURTLE_SHOW_SHORTCUTS=1`) |
| `js/ui/turtle/shakeToLocate.js` | Shake to enlarge pointer (`TURTLE_SHAKE_TO_LOCATE=1`, `shake-to-enlarge*`) |
| `js/ui/turtle/touchpadSpeed.js` | Touchpad **gesture** speed (`touchpad-gesture-speed`) |
| `js/ui/turtle/backgroundClick.js` | **Bring Forward** (`TURTLE_BACKGROUND_CLICK=1`) and **Dim Background Windows** shader/blur effect synced with `switchProgress.js` |
| `src/shell-background-click.c` | Interposes `clutter_event_add_filter()` for Bring Forward, Drag Without Bringing Forward, and Super+click on a held PiP (`Shell.util_set_modified_click_handler()`) (`TURTLE_DISABLE_BACKGROUND_CLICK_HOOK=1`) |
| `js/ui/turtle/dragHover.js` | **Bring Forward While Dragging** (`MetaDnd` hover-lift and restore) |
| `src/shell-scroll-hook.c` | Touchpad **scroll** speed: interposes `libinput_event_pointer_get_scroll_value()` (never add a version script to libshell; `TURTLE_DISABLE_SCROLL_HOOK=1`) |
| `src/shell-util.c` | Recognizes `turtle-shell@*` systemd units alongside `org.gnome.Shell*` (starts `gsd-xsettings` and IBus) |
| `src/shell-app.c` | Workspace-aware app window order and activation without a real workspace switch |
| `turtle-settings/` | Turtle's gnome-control-center fork (plain folder; see [settings-upstream](settings-upstream.md)) |

## Reference repos (`ref/`, read-only, `./turtle ref sync`)

- `ref/mutter/`: Mutter 51.2 source. Check it before guessing compositor, grab, strut, or DnD behavior.
- `ref/dash-to-dock/`: dock behaviors (intellihide, workspace isolation).
- `ref/paperwm/`: per-monitor workspaces and clones.
- `ref/desktop-icons-ng/`: `Meta.WaylandClient` GTK4 DnD helpers.
- `ref/appindicator/`: upstream of `js/ui/turtle/appIndicators/`.

## Session data assembly

`turtle-tools/laptop/session/turtle-shell-launch` sets `XDG_DATA_DIRS="$PREFIX/session-data:..."` (not the full `$PREFIX/share`, which would shadow system `.desktop` files) and generates relocated GNOME/Mutter/gsd keybinding schemas at session start into `$XDG_RUNTIME_DIR`. Both `turtlectl build` and the Fedora RPM spec call `packaging/assemble-session-data.sh` to assemble `session-data/` (modes, compiled Turtle schema, dconf locks, Settings `.desktop` shadows and panel icons, portal configs, and `turtle-ext://` handler). Any new Turtle GSchema file or panel sidebar icon must be added to `packaging/assemble-session-data.sh` as well as meson.
