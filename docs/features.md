# Turtle Shell features

Every user-facing feature and change Turtle Shell builds on top of GNOME Shell 51.2.

## Dock

- **Visibility and edge reveal.** Choose Dodge Windows, Dodge Active Window, Always Hide, or Overview Only, with four bottom-edge reveal sensitivities (Firm, Normal, Light, Touch).
- **Resizing.** Drag any dock separator up or down like on macOS, or adjust icon size in Settings. Padding, corner radius, spacing, and dots scale with the dock.
- **Window dots.** Up to four dots per app show how many windows are open. Opaque dots represent windows visible on screen, dimmed dots represent minimized or off-workspace windows, and counts fade 1:1 during workspace switches.
- **Live window picker.** Click a multi-window app for full-size live previews grouped by monitor and workspace, with kinetic sideways scrolling when there are many windows. Double-click the dock icon to jump straight to the most recent window, or switch click behavior to Focus First or Focus Only.
- **Drag windows out of the dock.** Drag a window preview from the picker onto the desktop to bring it to the current workspace, or drop it on the workspace strip to move it elsewhere. Dragging an app icon itself onto the desktop pulls its most recent minimized or off-workspace window forward.
- **Pinned folders.** Drag folders from Files onto the right side of the dock to open macOS-style grid or list popups. Drag files in and out directly, and customize each folder's sort order (Newest or Alphabetical), layout (Grid or List), and item limit.
- **Drives and trash.** Removable drives appear beside pinned folders, followed by the trash icon. Drop files on a drive or the trash, drop a pinned app or folder on the trash to unpin it, or drop a drive on the trash to eject it.
- **Drag to minimize and genie animation.** Drag any window to the bottom edge to minimize it into its dock icon with a macOS-style genie or scale animation. Unminimizing returns the window to its previous position.
- **Scroll to switch workspaces.** Scroll the mouse wheel over the dock to switch workspaces on the primary monitor.
- **Menus.** Right-click the dock background or separators for visibility modes, Apps button toggle, Trash toggle, and Dock Settings. Right-clicking an app icon lists open windows, app actions, Pin/Unpin, App Details (Show Desktop File, Open in Software), and Quit N Windows.
- **No "Window is ready" banners.** Launches triggered by a click focus directly. Background apps requesting attention highlight and bounce their dock icon instead of posting a notification banner.

## Multi-monitor workspaces and overview

- **Independent per-monitor workspaces.** Switch workspaces on one monitor without moving windows on any other monitor.
- **Monitor memory.** Unplug an external display and plug it back in, and its workspaces return intact.
- **Automatic cleanup.** Empty middle workspaces disappear automatically when you leave them or drag their last window away. Each monitor keeps one trailing empty workspace.
- **Floating workspace pills.** Every secondary monitor gets a floating workspace indicator at the top that auto-hides behind windows, turns solid on hover or edge push, toggles the overview on click, and switches workspaces on scroll.
- **Single-step overview.** Opening the overview goes straight to windows and per-monitor live workspace strips, with no second-step app grid.
- **Insert workspaces on drop.** Drag a window onto a workspace thumbnail, across to another monitor, or pause over a gap between thumbnails to open a new workspace slot at that position.
- **Desktop drop strip.** Drag any window up to the top bar workspace indicator or a workspace pill to drop down the workspace strip without opening the overview.
- **Switching feel.** Workspaces follow touchpad swipes 1:1, with optional Quick Workspace Scroll for rapid wheel switching, optional Slide Wallpaper, and a configurable Seam bar between sliding workspaces.

## Spotlight and clipboard history

- **Three views in one overlay.** Open Search (`Super+Space`), Apps (`Super+A`, dock button, or three-finger swipe down), or Clipboard (`Super+V`) from the same interface. Type `a ` or `v ` to switch views, or press Backspace in an empty box to return to Search.
- **Instant search.** Matches apps, Settings pages, system commands (Lock, Log Out, Power Off, Restart, Suspend, Screenshot), and Turtle commands (Empty Trash, Clear or Pause Clipboard History) immediately on each keystroke with no delayed reordering.
- **Categorized app grid.** Browse all apps alphabetically or filter by category chip (Productivity, Creativity, Sound & Video, Internet, Games, Developer Tools, Education & Science, Utilities, System) with kinetic scrolling.
- **Clipboard history.** Search copied text and optional images (with thumbnails, pixel dimensions, and file size), pin items across logouts, pause recording, or clear unpinned history. Secret items from password managers and lock screen copies are never saved.
- **Shortcuts and dragging.** Right-click any app or command in Spotlight to pin it to the dock, show its `.desktop` file, open it in Software, or assign a global keyboard shortcut directly. Drag apps out of Spotlight to pin them on the dock or open a window on a workspace.
- **App launchers.** Assign global shortcuts to open an app or launch a new window, managed from Spotlight or the Launchers list in Keyboard Shortcuts settings.

## Top bar, quick settings, and controls

- **Top bar layout.** Clock sits on the left, primary monitor workspace dots sit in the center, and the system menu sits on the right. The Activities button and hot corner are removed, and notifications slide in below the clock.
- **Adaptive appearance.** Choose Transparent, Shadow, or Solid top bar styles. Transparent and Shadow bars turn solid black behind maximized or vertically tiled windows, stay clear in the overview, and slide away in fullscreen with optional top-edge reveal.
- **Tray icons.** Built-in AppIndicator, StatusNotifierItem, and legacy XEmbed tray icon support on the right side of the top bar.
- **Edit Mode.** Right-click the top bar or quick settings and pick Edit Layout to drag controls freely between the top bar and quick settings, resize quick settings tiles (Large 2x1, Small 1x1, Slider), or add and remove items from the searchable Controls Palette. Outside Edit Mode, `Super+drag` reorders controls in place.
- **Per-control customization.** Configure each tile's click action (Toggle or Open Menu), split-button style, top bar icon or text display, and system menu status icon behavior.
- **Audio device switching.** Quick settings sliders have a title line (icon, title, and what they control on the right). Volume and Microphone show the active device's short name there (a Bluetooth device's Turtle name and icon), with a dropdown when multiple devices exist.
- **Turn off the screen without locking.** Press `Ctrl+Super+L`, or add Screen Off to the Power Off menu (right-click it, then Menu Items). Any key, click, or mouse movement turns the screen back on with no password.
- **Built-in controls.** Includes Caffeine (timed keep-awake with countdown), Touchpad (keep the touchpad active while typing for games), Connected Devices (top bar battery bars), and Noise Control (when BudsLink is installed).

## Bluetooth and BudsLink

- **Compact device menu.** Devices sort by connected first, then most recently connected, with quick connect/disconnect buttons and expandable device cards.
- **Custom names and icons.** Rename devices and pick custom icons (for the charging case too, in Settings) in Turtle Shell without modifying the device itself or other apps.
- **Connect Automatically.** Turn it off for a device in Settings → Bluetooth, and it stays paired but only connects when you connect it.
- **Show in Quick Settings.** Turn it off for a device in Settings → Bluetooth to leave it out of the Bluetooth menu.
- **Top bar battery bars.** Connected devices that report battery show a slim vertical bar beside their icon in the top bar, with optional percentages, amber low-battery indicators, and green charging status.
- **Optional BudsLink support.** When [BudsLink](https://flathub.org/apps/io.github.maniacx.BudsLink) is installed, earbuds and headphones gain per-earbud and case battery rings, Noise Control modes, extra device controls, and a shortcut to BudsLink's settings.

## Appearance, blur, and color

- **Live blur.** Real-time blur behind the dock, popups, Spotlight, notifications, OSDs, switchers, folder popups, workspace drop strips, and the overview wallpaper.
- **Wallpaper color extraction.** Extracts accent swatches from your wallpaper alongside standard presets and a Custom Hue picker.
- **Apply color scope.** Apply your chosen color to Accent Only, Shell, or Shell & Apps (including optional Flatpak app support), with four intensity levels (Neutral, Soft, Bright, Bold).
- **Granular visual tuning.** One switch turns off Transparency & Blur entirely. Advanced settings expose blur radius, surface opacity, borders, drop shadows, surface tones, dimmed window styling, and workspace seam tinting, each with a scoped Restore Defaults button.

## Window behavior and multitasking

- **Background window clicks.** Choose Click Through (standard Linux/Windows behavior), Bring Forward (macOS-style first click raises the window without pressing buttons inside it), or When Covered (only raises first when overlapping another window).
- **Dim background windows.** Optionally darken, wallpaper-tint, or subtly blur inactive windows when Bring Forward is enabled.
- **Drag from background.** Drag a file straight out of an unfocused window without bringing that window in front of your drop target.
- **Raise on hover.** Hold a dragged file over another window to lift it temporarily; move over the dock or top bar to put it back. Dropping focuses the target window.
- **Picture-in-picture windows.** Browser picture-in-picture players stay above all windows including fullscreen, stay out of the dock and app switcher, follow across workspaces by default, and float click-through in the corner of the overview. With **Snap To** on, drag or throw them and they glide to an edge or corner (or only corners), and the top bar pushes them down as it appears. Push one past the left or right side of the screen to tuck it away with only a bit showing; click that to bring it back. **On Hover**, they can stay put, **Dodge**: slide off the screen and in at the other side, or **Ghost**: turn see-through and let clicks pass. **Edge Gap** off puts them right at the edges. Hold Super to use one that dodges or ghosts.
- **Tag-along windows.** Put any regular window on every workspace from its window menu. It stays in place during desktop switches and glides smoothly between workspaces in the overview.
- **Cleaner window menu.** Keeps Take Screenshot, Hide, Maximize/Restore, Full Screen, Pin to Top, Tag Along, and Close, and stops window drags at the top bar so titlebars never slip behind it.
- **App switcher scope.** Choose whether `Super+Tab` lists apps from All Workspaces or the Current Workspace only.
- **Apps quit before you log out.** Log Out, Restart, and Power Off ask open apps to quit first, so they can save or ask about unsaved work. A small card shows the apps still closing, points out any that need you after 10 seconds, and offers Cancel or Log Out Now. Chromium-based browsers quit as a whole, so all their windows can come back next time.
- **Window management defaults.** Includes Edge Tiling and optional Reopen Windows.

## Pointer, touchpad, and keyboard shortcuts

- **Shake to find pointer.** Shake the mouse or touchpad quickly back and forth to enlarge the cursor smoothly, with Low, Medium, and High sensitivity options.
- **Touchpad speed and calibration.** Separate Scroll Speed and Gesture Speed sliders, plus a three-swipe Calibrate assistant that tunes both to your touchpad size.
- **Three-finger swipe down.** Configurable to open Spotlight Apps, Spotlight Search, or Off.

### Default shortcuts

| Action | Shortcut |
|---|---|
| Spotlight Search | `Super+Space` |
| Spotlight Apps | `Super+A` or three-finger swipe down |
| Spotlight Clipboard | `Super+V` |
| Notification list | `Super+N` or `Super+M` |
| Switch keyboard layout | `Ctrl+Super+Space` |
| Full Screen | `Super+F` |
| Home Folder launcher | `Super+E` |
| Calculator launcher | `Super+C` |

## Turtle Extensions

- **Scoped control plugins.** GNOME Shell extensions stay disabled in the Turtle session to prevent update breakage. Turtle Extensions add custom controls to the top bar and quick settings through a dedicated API.
- **Safe installation and updates.** Install from `.turtle-ext` packages, GitHub Releases, local folders (with hot reload for development), or `turtle-ext://` links. Every install prompts for confirmation, daily updates keep a rollback copy, and repeated startup crashes activate Extensions Safe Mode.
- **Management.** Manage installed extensions and automatic updates in the Extensions panel of Turtle Settings or with the `turtle-ext` command.

## Turtle Settings and installation

- **Dedicated Settings app.** Turtle Settings forks GNOME Settings and groups shell options into Appearance, Desktop & Dock, Windows, Workspaces, Spotlight, Extensions, and Mouse & Touchpad, with animated illustrations and scoped Restore Defaults.
- **Side-by-side install.** Installs into a private prefix on Fedora with its own **Turtle Shell** login session, leaving stock GNOME Shell and GNOME Settings untouched.
