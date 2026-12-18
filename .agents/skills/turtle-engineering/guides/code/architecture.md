# Architecture

Turtle Shell is a **GNOME Shell 51.2 fork** (one repo, branch `main`; remote `origin` = this project on GitHub, remote `gnome` = upstream GNOME Shell) running on **stock Fedora Mutter** (no Mutter fork).

## Design principle: small upstream diff

Rebasing onto a new GNOME release every 6 months stays cheap only if new functionality lives in Turtle's own modules and hooks into upstream files stay minimal.
- New features live in `js/ui/turtle/` (registered in `js/js-resources.gresource.xml`; a module missing there fails at runtime, not at build time).
- Upstream `js/ui/*` files get small, clearly marked hooks gated by session-mode flags (`hasPerMonitorWorkspaces`, `hasSpotlight`, `hasTurtlePanel`, `allowUserExtensions`, …).
- Do **not** fork Mutter unless a feature is genuinely impossible without it: a custom Mutter means tracking every Fedora security/point update and fixing SONAME/rpath conflicts.
- Each module's header comment explains how it works; this map only says where things are.

## Module map

| File | Responsibility |
|---|---|
| `data/modes/turtle.json` | Session mode: `allowUserExtensions: false`, panel layout, enables Turtle features |
| `data/org.gnome.shell.turtle.gschema.xml` | Turtle's GSettings schemas (`org.gnome.shell.turtle` and children), published in `session-data/glib-2.0/schemas/` on the laptop |
| `data/turtle-dock-drop-helper.js` | GTK4 subprocess (`Meta.WaylandClient`): invisible dock file-drop target and the folder popup grid (thumbnails, Wayland DnD both ways) |
| `data/turtle-ext.js` | `turtle-ext` CLI for Turtle Extensions (`$PREFIX/session-bin/`) |
| `js/ui/turtle/dock.js` | Native bottom dock wrapping stock `Dash.Dash`: no strut, intellihide, edge-pressure reveal, running apps, monitor-clipped slide |
| `js/ui/turtle/dockApps.js` | Dock app icons: a dot per window, focused-app tint, the attention mark (accent background + one bounce, instead of "is ready"; called from `windowAttentionHandler.js`), the **window picker** (drags via `windowDrop.beginShellDrag()`) |
| `js/ui/turtle/dockDrop.js` | Shell side of dock file drops with the drop helper |
| `js/ui/turtle/dockFolders.js` | Pinned folders on the dock: pin slot, reorder, menu, Nautilus `FileOperations2` copy/move, popup placement |
| `js/ui/turtle/dockPlaces.js` | Mounted drives and the trash after the pinned folders: open/raise in Files, eject, trash full/empty, drag-to-trash unpins |
| `js/ui/turtle/genie.js` | **Genie minimize**: the window is sucked into its dock icon (and back out) as one trapezoid, edge facing the dock first; only the actor's transform (an affine 3D tilt the stage camera projects onto the trapezoid) and opacity; hooked from `windowManager.js` `_minimizeWindow()`/`_unminimizeWindow()`; development settings `org.gnome.shell.turtle.minimize-animation` (Window Management → Minimize Animation) |
| `js/ui/turtle/popupGrow.js` | Dock popups (folder popups, window picker) grow out of and shrink into their icon |
| `js/ui/turtle/virtualWorkspaces.js` | Per-monitor workspace engine: visible windows on Mutter workspace `0` (`STAGE`), hidden ones parked on `1` (`PARK`); monitor identity across hotplug; empty-middle cleanup (`holdCompaction()` during drags); insert at index; `launchOn()`; `renumbered` and `window-moved` signals; per-monitor swipe |
| `js/ui/turtle/switchProgress.js` | What chrome (top bar look, dock) follows 1:1: a monitor's workspace switch and the overview's progress |
| `js/ui/turtle/switchSeam.js` | The **seam**: the bar where two workspaces meet during a desktop switch (grows stuck to an edge, lets go and slides, shrinks into the far edge); keys `seam`, `seam-width`, tint `seam-tint` |
| `js/ui/turtle/workspaceStrip.js` | Per-monitor row of live workspace thumbnails (overview and drag drop strip); the strip is the DnD target (`targetAt()`: a thumbnail, or a gap → new workspace) |
| `js/ui/turtle/windowDrop.js` | During window drags: drops the strip below the indicator/pill after 150 ms hover, shrinks the window clone to the cursor, undoes unwanted top-edge maximize, skips mid-screen edge resistance |
| `js/ui/turtle/workspacePills.js` | Floating workspace indicator at the top of non-primary monitors |
| `js/ui/turtle/panelLook.js` | Clear top bar with text shadow; solid black behind maximized/full-width-tiled windows; slides away for fullscreen |
| `js/ui/turtle/spotlight.js` | Spotlight overlay replacing the app grid and overview search: Search (`Super+Space`), Apps (`Super+A`, 3-finger swipe down), Clipboard (`Super+V`) views; app drags |
| `js/ui/turtle/launchers.js` | Launchers: shortcuts that open apps (Open / New Window, Home Folder, default browser/email); settings `launchers` in `org.gnome.shell.turtle`; grabbed by the shell (`Main.launchers`); Settings side in `turtle-settings/panels/keyboard/cc-turtle-launchers.c` |
| `js/ui/turtle/shortcuts.js` | Spotlight's shortcut recorder helpers: accelerator from keys, validity, conflicts with every known keybinding and launcher |
| `js/ui/turtle/spotlightItems.js` | Search's non-app items (system actions, commands, Settings pages), `matchTier()` ranking, accelerator labels |
| `js/ui/turtle/clipboardHistory.js` | Clipboard history (`Meta.Selection`); settings `org.gnome.shell.turtle.clipboard`; saved under `$XDG_DATA_HOME/turtle-shell/clipboard/` (0600) |
| `js/ui/turtle/kineticScroll.js` | Kinetic (inertial) touchpad scrolling for an `St.ScrollView` |
| `js/ui/turtle/blur.js` | Blur behind shell surfaces (flag `blur`, `TURTLE_BLUR=1` in tests; settings `org.gnome.shell.turtle.blur`); surfaces register with `Blur.track(actor, group)` |
| `js/ui/turtle/blurPopupStyle.js` | Translucent controls inside blurred popups (Blur my Shell's popup styles, GPL-3.0) |
| `src/shell-blur-effect.c` | Stock blur effect, extended: BACKGROUND mode keeps its capture between frames, `corner-radius`, view-scale-aware radius |
| `js/ui/turtle/materialColor.js` | Material 3 color extraction and HCT palette engine (pure JS) |
| `js/ui/turtle/dynamicColors.js` | Wallpaper seed colors and the tinted shell palette (settings `org.gnome.shell.turtle.tint`) |
| `js/ui/turtle/appTint.js` | **App tinting** (flag `appTint`, `TURTLE_APP_TINT=1`; tint keys `enabled` + `apps`): writes `~/.config/gtk-4.0/turtle-colors.css` (exact accent and tinted libadwaita surfaces, light and dark, not under high contrast), keeps one `@import` line at the top of the user's `gtk.css`, sets the nearest GNOME accent and the shell's exact accent (`St.ThemeContext.set_accent_color_override()`), and has the portal backend pulse so open GTK 4.22+ apps re-read it. While Files runs (it ignores the pulse) it also flips the saved reduced-motion setting for 300 ms, with the user's value in `$XDG_STATE_HOME/turtle-shell/reduced-motion-restore` until it is back (put back at the next start or by `turtle-session-cleanup` if the shell stopped mid-flip); `turtle-session-cleanup` also blanks the colors file at logout |
| `js/ui/turtle/settingsPortal.js` | Turtle's xdg-desktop-portal Settings backend (`org.freedesktop.impl.portal.desktop.turtle`, owned by the shell): the exact accent while tinting, NotFound for everything else, and the portal-only reduced-motion pulse. `data/xdg-desktop-portal/` (`turtle.portal`, `turtle-portals.conf`) is copied into `session-data/`, where xdg-desktop-portal finds it through `XDG_DATA_DIRS` |
| `js/ui/turtle/popupLayer.js` | Moves Wayland app popups (xdg_popup) above the shell's chrome, like X11 override-redirect windows |
| `js/ui/turtle/settingsPanels.js` | Opening a Settings page raises the running Settings instead of a "Settings is ready" notification |
| `js/ui/turtle/appIndicators.js` + `appIndicators/` | Tray icons (flag `appIndicators`, `TURTLE_APP_INDICATORS=1`; settings `org.gnome.shell.turtle.appindicator`). `appIndicators/` is vendored from [gnome-shell-extension-appindicator](https://github.com/ubuntu/gnome-shell-extension-appindicator) with upstream file names (diff against `ref/appindicator`); local changes are marked `turtle-shell` |
| `js/ui/turtle/controls/` | **Controls** in the top bar and quick settings (flag `turtleControls`, `TURTLE_CONTROLS=1`; settings `org.gnome.shell.turtle.controls`): model (`control.js`), placements (`registry.js`), stock item adapters (`gnomeAdapters.js`), views, quick settings grid (`qsLayout.js`), 2×1 tile layouts (`tileLayout.js`), the sound device above the volume sliders (`sliderDevice.js` on the shared `sliderLabel.js`), top bar zones (`panelLayout.js`), Edit Mode, built-ins (`builtin/`) |
| `js/ui/turtle/bluetooth/` | **Bluetooth devices** (flag `turtleBluetooth`, `TURTLE_BLUETOOTH=1`; settings `org.gnome.shell.turtle.bluetooth`): `store.js` merges the stock `BtClient` (handed over by `js/ui/status/bluetooth.js`), BudsLink and the Turtle-only names/icons (by address) into one `BtDevice` per device; `budsLink.js` is the client of the separate **BudsLink** app's session D-Bus service (never shipped or installed by Turtle; held while earbuds/headphones are connected, heartbeat every 120 s); `deviceMenu.js` draws the device list (joined button: connect/disconnect, arrow → card with battery rings, BudsLink's buttons, the BudsLink tip, Customize). Icons named as BudsLink sends them (`bbm-*-symbolic`, from Bluetooth Battery Meter, GPL-3.0) are in `data/icons/scalable/status/`. Controls: `controls/builtin/noiseControl.js`, `controls/builtin/bluetoothDevices.js`. Settings → Bluetooth shows a banner linking to BudsLink while it isn't installed |
| `js/ui/turtle/extensions/` | **Turtle Extensions** (`Main.turtleControls.extensions`): manifest, per-extension store, apiVersion 1 context, dev reloader, `.turtle-ext` installer (GitHub Releases), manager (crash guard), D-Bus API `org.gnome.Shell.Turtle.Extensions`. Settings UI in `turtle-settings/panels/turtle/`; examples in `examples/` |
| `js/ui/turtle/keyDisplay.js` | Shortcut keycaps on screen for recording the README clips only (`TURTLE_SHOW_SHORTCUTS=1` → `Main.keyDisplay`, else nothing is created); `show()`/`showKeyvals()` called by `docs/media/scripts/vm/recorder.js` |
| `js/ui/turtle/shakeToLocate.js` | Shake to enlarge the pointer (flag `shakeToLocate`, `TURTLE_SHAKE_TO_LOCATE=1`; keys `shake-to-enlarge*` in `org.gnome.shell.turtle`) |
| `js/ui/turtle/touchpadSpeed.js` | Touchpad **gesture** speed (key `touchpad-gesture-speed`) |
| `js/ui/turtle/backgroundClick.js` | **Bring Forward**: clicking a background window only brings it to the front (flag `backgroundClick`, `TURTLE_BACKGROUND_CLICK=1`; keys `background-click`, `dim-background-windows`, `dim-darkness`, `dim-tint`, `dim-tint-color`, `dim-blur`): decides per click (focused? covered? menu open?), tracks the waiting windows for **Dim Background Windows** (one shader effect: tinted and darker; plus a 4 px `Shell.BlurEffect` in actor mode while `dim-blur` is on). The dim is scaled by the overview's progress (`switchProgress.js`), and parked windows get the dim they will have once their workspace is shown (its most recent window clear, the rest waiting), so a switch slides them in dimmed. A click on a waiting window's title bar buttons always goes in (`isOnWindowControls()`: the window corner(s) `button-layout` puts them in, header bar or Mutter title bar tall, ~40 px per button); resting the pointer there (80 ms) undims the whole window until it leaves (`hoveredControlsWindow`, cursor tracker `position-invalidated`) |
| `src/shell-background-click.c` | Its mechanics: interposes `clutter_event_add_filter()` to wrap Mutter's own event filter (clicks on app windows never reach shell filters), holds back the press/release, replays the press past the drag threshold; for **Drag Without Bringing Forward** (key `drag-without-bringing-forward`) hands the press to the app without Mutter focusing/raising the window, then activates it on the release, 250 ms past the drag threshold, or on `grab-op-begin`, unless a Wayland file drag started (`MetaDnd` `dnd-enter`); kill switch `TURTLE_DISABLE_BACKGROUND_CLICK_HOOK=1`; JS API `Shell.util_set_background_click_handler()`, `Shell.util_set_background_drag_handler()`, `Shell.util_get_hooked_event_type()` |
| `js/ui/turtle/dragHover.js` | **Bring Forward While Dragging** (same flag; keys `bring-forward-while-dragging`, `bring-forward-while-dragging-delay`): follows Wayland drags through `MetaDnd`, lifts the window held under the pointer, puts it back (re-raising the windows that were above it) for another window, shell chrome or a cancel, and activates the drop window |
| `src/shell-scroll-hook.c` | Touchpad **scroll** speed on stock Mutter: interposes libmutter's `libinput_event_pointer_get_scroll_value()` (never give libshell a version script); kill switch `TURTLE_DISABLE_SCROLL_HOOK=1`; real-event test `tests/turtle/run-scroll-hook-uinput.sh` (root, VM only). Research: `docs/turtle/research/scroll-speed/` |
| `src/shell-util.c` | Recognizes `turtle-shell@*` systemd units alongside `org.gnome.Shell*` (so `gsd-xsettings` and IBus start) |
| `src/shell-app.c` | Workspace-aware app window order (windows on screen first), activation without a real workspace switch |
| `turtle-settings/` | Turtle's gnome-control-center fork (a plain folder); see [settings-upstream](settings-upstream.md) |

## Reference repos (`ref/`, read-only, `./turtle ref sync`)

- `ref/mutter/`: Mutter 51.2 source. Check it before guessing compositor, grab, strut or DnD behavior.
- `ref/dash-to-dock/`: dock behaviors (intellihide, workspace isolation).
- `ref/paperwm/`: per-monitor workspaces and clones.
- `ref/desktop-icons-ng/`: `Meta.WaylandClient` GTK4 DnD helpers.
- `ref/appindicator/`: upstream of `js/ui/turtle/appIndicators/`.

## Session data on the laptop

`turtle-tools/laptop/session/turtle-shell-launch` sets `XDG_DATA_DIRS="$PREFIX/session-data:..."` (not the full `$PREFIX/share`, which would shadow system `.desktop` files). `turtlectl build` fills `session-data/` with the modes, the Turtle schema, relocated keybinding schemas and the Settings desktop files. A new Turtle GSchema file must be copied there in `turtlectl`'s `cmd_build` as well as listed in `data/meson.build`.
