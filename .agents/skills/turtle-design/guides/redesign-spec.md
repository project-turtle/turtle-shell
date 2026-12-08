# Turtle Shell redesign spec (settled decisions)

Approved by the user on 2026-12-05 (mockup: `docs/turtle/redesign-mockup.html`). Follow these choices without re-asking them.

## Core direction

macOS-like, mouse- and keyboard-friendly GNOME Shell fork with fluid 1:1 trackpad gestures.

## Top bar (primary monitor)

- **Layout:** clock on the left (stock calendar/notifications menu unchanged, opens from left edge), **workspace indicator** in the center (primary monitor's dots only), system menu on the right unchanged. Activities button removed; top-left hot corner kept.
- **Notifications:** banners appear top-left under the clock and slide in/out from the left edge.
- **Appearance:** fully clear by default with white text/icons/dots and a soft text shadow (not a full panel shadow). Turns solid black **only** when a maximized or vertically tiled window (even a single tiled half) is shown below the visible bar — never for floating windows that merely touch it, and never for windows that hide the bar when top-edge reveal is off. Always clear in the overview (wallpaper shrinks inward behind the clear bar from the first frame).
- **Bar space while hidden (2026-12-07):** while the bar is hidden for a maximized/tiled window (panel-hide-mode), floating windows of that workspace may be moved or placed anywhere, including the bar's space (they stay there when the workspace is parked and shown again). Once that workspace shows the bar again (the window restored, closed or moved away), they are pushed down below it.
- **Button hover (2026-12-07):** on the clear bar (also in the overview) a hovered or pressed button gets a solid black pill; on the black bar, the usual lighter pill. The clock on the left has no padding outside its pill (its pill reaches the bar's edge like the system menu's on the right).
- **Fullscreen:** slides up out of sight, no top-edge reveal; returns 1:1 with the overview gesture. Keeps its reserved strut anchored on the primary monitor so maximized windows behind fullscreen don't resize.
- **Lock / login screens:** keep stock GNOME layout (clock centered).
- **App indicators (tray icons, added 2026-12-06 at the user's request):** StatusNotifierItem / AppIndicator and legacy XEmbed tray icons show in the right side of the bar, before the system menu, styled like the other clear-bar icons (white symbolic icons with the soft shadow). Same behavior as the Ubuntu AppIndicator extension (whose code is vendored): right click opens the app's menu, left click opens it too (or double click activates the app when it supports activation), middle click is secondary activate, scroll goes to the app; Passive items are hidden. The shell owns the tray watcher for the whole session; icons are hidden (menus closed) on the lock screen instead of being destroyed.

## Workspaces & workspace pills

- **Per-monitor independent workspaces** (stock Mutter parking engine). Each monitor keeps its own workspaces across unplug/replug (identified by vendor/model/serial).
- **Empty workspaces:** an empty middle workspace disappears when you leave it, in the overview too (changed by the user on 2026-12-06: e.g. dragging the last window off a workspace in the overview removes it right away, its thumbnail collapsing; held off only while a drag is over that monitor's strip). The workspace a monitor shows stays even when empty. Each monitor always keeps one trailing empty workspace (drawn as a plain empty thumbnail, no `+` — changed by the user on 2026-12-06; it is still a drop target).
- **Workspace indicator (primary):** clicking anywhere on it toggles the overview (individual dots aren't clickable); scrolling switches the primary monitor's workspace.
- **Dragging windows to the indicator:** hovering a dragged window over the indicator for ~150 ms drops a `WorkspaceStrip` below the bar. While over the strip, the window shrinks to a translucent copy at the cursor above the strip. The current workspace's thumbnail leaves the held window out while it is shrunk at the cursor. Dropping on a workspace (the trailing empty one makes a new workspace), or between two workspaces / before the first (makes a new workspace there; the slot opens after resting ~300 ms on the gap, and only then is the gap a drop target), moves the window there without it ever showing on the current workspace (restoring its pre-drag position, undoing Mutter's top-edge maximize) without switching; releasing in the bar still maximizes.
- **Non-primary monitors:** floating **workspace pill** at the top with that monitor's dots, intellihide when covered (its slide follows workspace switches and the overview 1:1, like the dock), edge-push reveal (outer edges only), click → overview, scroll → switch, and drag-to-pill drop strip. The gap above the pill, up to the screen edge, takes clicks, scrolls, hover and window drags like the pill (like the top bar's buttons reaching the edge). It looks like the top bar's indicator floating on the wallpaper: no background, white dots with the bar's soft shadow. While a window is under it (shown anyway by edge push, hover, or a window drag) it gets a solid black pill behind the dots, fading back to clear once the window is gone; like the bar's black it follows workspace switches and the overview 1:1 (changed by the user on 2026-12-06; it used to be a dark dock-style pill).
- **Wallpaper slide:** switching workspaces slides each workspace on its own wallpaper copy (like stock GNOME).

## Overview

- **One state only:** the app grid is removed. A second swipe up does nothing; double Super only toggles the overview; overview's own search box is removed.
- **Per-monitor workspace strips:** live thumbnails at the top of each monitor (right below the top bar on the primary, at the very top on the others), ending with the trailing empty workspace drawn plain (no `+`); click switches that monitor (clicking current exits overview); dragging windows onto thumbnails (the current workspace's too) or another monitor moves them, and windows can be dragged out of thumbnails onto another thumbnail (any strip) or another monitor's workspace, like stock thumbnails.
- **Strip drops (overview and window-drag drop strip, 2026-12-06):** thumbnails get no highlight or border while a window is dragged over them (the frame around the current workspace stays). Dropping between two thumbnails or before the first makes a new workspace at that position: while hovering there, the neighbouring thumbnails part smoothly to open a half-width placeholder slot that becomes the new workspace's thumbnail on drop. The window moves there without switching. No slot is offered next to a window's own workspace when it is alone there (nothing would change).
- **1:1 swipes:** workspaces sit side-by-side and follow fingers 1:1; rapid swipes during a switch animation pick up from the current animated position.

## Spotlight

- **Triggers:** `Super+Space` (overrides input-source switch, which moves to `Ctrl+Super+Space`), `Super+A`, dock Show Apps button, 3-finger swipe down on the desktop, and typing in the overview.
- **Monitor choice:** pointer's monitor for 3-finger swipe and dock click; focused window's monitor for keyboard shortcuts and typing in the overview.
- **Behavior:** apps only, ↑/↓/Tab to choose, `Enter` opens/focuses (switches workspace if already running), `Ctrl+Enter` opens new window (where supported), `Esc`/outside click closes.

## Dock & pinned folders

- Native bottom dock on the primary monitor, no strut, intellihide (stays visible during external file drags, clips to its own monitor when stacked above another).
- **Fullscreen:** pushed away by a fullscreen window (even with the pointer resting on it); pushing the bottom edge reveals it over the window (then hover/menu/folder popup keep it), and it slides away again after. A drag elsewhere in the fullscreen app doesn't bring it. The top bar and workspace pills stay hidden in fullscreen with no reveal; the overview brings the bar back (user decision 2026-12-06).
- **Running apps:** every running app is listed, pinned or not, wherever its windows are (changed by the user on 2026-12-06; previously unpinned apps showed only while on screen). A window's dot is opaque while it is on screen (on a monitor's current workspace, not minimized) and dimmed while it isn't, fading 1:1 with a workspace switch (see Dots); clicking an app with only dimmed dots slides to its most recent window.
- **Dots (2026-12-06):** one dot per window of the app (top-level taskbar windows), up to 4. Dots for windows on screen are opaque and come first; the rest (other workspaces, minimized) are translucent. E.g. one window on each monitor plus one minimized → two opaque dots, then one translucent.
- **Focused app:** its icon gets a slight background tint (`turtle-focused`).
- **Clicks:** clicking an app focuses its most recent window (stock). Clicking it again while it is focused and has more than one window opens the **window picker** (Dash to Dock style): a popup above the icon with a live preview and title per window, across all monitors and workspaces, in the order the windows were opened (never by recent use, never "other workspaces last"). Titles of windows not on screen are dimmed. Click a preview to focus that window; hover shows a close button. Drag a preview onto the desktop to bring the window to that monitor's current workspace, or onto the workspace indicator / a pill to drop the strip and move it to a workspace there (shrunken translucent copy at the cursor, like a titlebar drag).
- **Workspace transitions:** activating a window on another workspace (dock click, picker, alt-tab, notifications, apps presenting themselves) slides there like a switch, never jumps.
- **Overview app drops:** dragging a dock icon onto a workspace (strip thumbnail or a monitor's big workspace view) opens a new window of the app there without switching; dropping it in a strip gap opens it on a new workspace at that position.
- **Icon animations:** icons grow/fade in and shrink out as apps are pinned, open, close or are unpinned, and the dock's width eases with them (the favorites separator too). The icons present at startup don't animate.
- **Pinned folders:** right end of the dock after a separator (`Downloads` pinned by default). Drag folder from Files to reveal "Pin to Dock" slot; right-click for Open in Files / Remove from Dock; drag to reorder; middle click opens a new Files window of the folder; click opens GTK4 **folder popup** (newest-first grid with async thumbnails, bidirectional Wayland DnD with Files/apps; file ops go through Nautilus `FileOperations2`).
- **Drives and trash (2026-12-07):** after the pinned folders come the mounted drives (removable mounts that can be ejected/unmounted, no network shares), then the **trash**, always last. Clicking a drive or the trash raises the most recent Files window showing it, or opens a **new** Files window (never navigates an existing one); no popup. Drive right-click: Open in Files / Eject / Remove from Dock (hidden only until it is mounted again). Trash right-click: Open in Files / Empty Trash… (Files confirms). The trash icon shows empty/full.
- **Dropping on the trash:** files from apps are moved to the trash (Files `TrashURIs`); a pinned app or folder dragged onto it is unpinned; a drive is ejected, and while a drive is dragged the trash turns into an eject icon. Over the trash the label says what a drop does ("Move to Trash", "Remove from Dock", "Eject"). Files can also be dropped on a drive like on a folder.
- **Labels:** dock item labels (app names, etc.) show instantly on hover, no delay or fade-in.
- **No pin/unpin notifications:** pinning or unpinning apps posts no "Pinned to Dash"/"Unpinned" notification (the icon animates instead).

## Blur (added 2026-12-06 at the user's request, like Blur my Shell)

- **Blurred, live (windows behind show through):** the dock, every popover (quick settings, calendar/notifications, app/dock/folder right-click menus, window picker, app indicator menus), notification banners, Spotlight, OSDs, switchers, modal dialogs, dock labels, the window drop strip and the folder popup.
- **Overview:** the wallpaper, blurred, under the workspaces (nothing else is behind it). The workspace strip thumbnails (overview and drop strip) have **no wallpaper**: a translucent fill over the blur.
- **Never** blur behind app windows (e.g. a translucent terminal).
- **Settings** (`org.gnome.shell.turtle.blur`, Turtle Settings → Dock/Overview/Popup Blur, temporary development settings): per group blur on/off, radius, background color and opacity; the dock also border (color, opacity, width) and drop shadow (opacity, size). The user tunes these, then the chosen values become the defaults.
- The top bar stays clear / solid black (not blurred).

## Deferred (not built yet — do not sneak in unasked)

- Quick settings 1×1 / 2×1 rearrangeable tile registry.
