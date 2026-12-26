# Dock, window picker, and pinned folders

## Dock layout, visibility & sizing

- **Native bottom dock** on the primary monitor, no strut, stays visible during external file drags, clips to its own monitor when stacked above another.
- **Visibility (`dock-hide-mode`, Desktop & Dock → Dock → Visibility):**
  - `dodge-windows` (Dodge Windows): hides when any window covers it.
  - `dodge-active` (Dodge Active Window): hides only for the focused window (or its parent if a dialog is focused).
  - `always-hide` (Always Hide).
  - `overview-only` (Overview Only): never shown on desktop, only in overview.
- **Animation duration (`dock-slide-duration`, 200 ms; Desktop & Dock → Dock → Animation Duration, 0–1000 ms in 50 ms steps):** how long showing and hiding takes; 0 is instant.
- **Edge reveal (`dock-pressure-sensitivity`):** `'extra'` Firm / `'standard'` Normal / `'sensitive'` Light / `'instant'` Touch (reveals immediately on reaching the bottom edge with zero pressure).
- **Fullscreen:** pushed away by fullscreen windows (even if pointer rests there); bottom-edge push reveals it over fullscreen (hover/menu/folder popup keep it open), then it hides again. Drags elsewhere in the fullscreen app don't reveal it.
- **Sizing (`dock-icon-size`, 24–64, default 48):** scales the whole dock (padding, corner radii, bottom gap scale by `size/64`; icon spacing by `size/48`; borders and separator thickness stay constant). Crowded-dock icon shrinking does not shrink spacing. **Dragging a separator** up/down resizes the dock 1:1 in even steps (vertical resize cursor on separators).
- **Dock right-click menu** (Show Apps, separators, or dock background — not icons): bold **Dock** title, **Visibility** (current dotted), **Apps Button** switch (`dock-show-apps-button`), **Trash Icon** switch (`dock-show-trash`), **Dock Settings…** (Desktop & Dock). Still reachable on separators/background when Apps Button is hidden.
- **Icon animations:** icons grow/fade in and shrink out as apps/pins change, and dock width eases with them (startup icons don't animate). Labels show and hide instantly on hover (no delay or fade), with a small arrow pointing at the icon; label and arrow are one shape (same blur, background, border and shadow, no seam; `dockLabel.js`). No "Pinned to Dash"/"Unpinned" notifications.
- **Scroll (`dock-scroll-workspaces`, on by default):** mouse wheel over the dock switches the primary monitor's workspace (touchpad scrolls stay with Super+swipe).

## Running apps, dots & attention

- **Running apps:** every running app appears on the dock (pinned or unpinned) regardless of workspace. Focused app gets a subtle background tint (`turtle-focused`).
- **Window dots:** one dot per top-level taskbar window, up to 4 (dots/spacing shrink below 48 px dock size: 5 px at 48 → 3 px at 24). On-screen windows are opaque and come first; other-workspace/minimized windows are translucent. While any window is elsewhere, at least the last dot stays translucent even with 4+ on screen. Dots represent counts (only the delta between counts fades 1:1 during a workspace switch). Clicking an app with only dimmed dots slides to its most recent window.
- **No "is ready" banners:** if Mutter's focus-stealing prevention refuses an activation, the window raises anyway if requested within ~1.5 s of a mouse click/tap (never key presses). Otherwise its dock icon gets an accent background until focused/closed and bounces once (visible even while the dock is slid away, except over fullscreen; reduced motion briefly reveals the dock instead). Stock banners remain only for windows without a dock icon.
- **Workspace transitions:** activating a window on another workspace always slides smoothly, never jumps.

## Clicks, window picker & drags

- **Click action (`dock-click-action`, Desktop & Dock → Dock → Click Action):**
  - `show-previews` (default): multi-window apps open the **window picker** (double-click closes picker and focuses/raises MRU window); single-window focuses it.
  - `focus-first`: focuses MRU window; clicking again while focused opens the picker.
  - `focus-only`: always focuses MRU window, no picker (right-click menu still lists windows).
  - Middle-click, Ctrl+click, and overview clicks stay stock.
- **Window picker:** popup above the icon with full-size live previews and titles across all monitors/workspaces, grouped by workspace (monitors left→right, workspaces in order, thin separator between groups, open order within a workspace). Titles: current-workspace open = bold, other-workspace open = regular, minimized = regular dimmed. Minimized previews are translucent; previews are never darkened by Dim Background Windows. Past monitor width, scrolls horizontally (opens scrolled to current workspace; smooth wheel, kinetic touchpad including vertical swipes, faded edges, overlay scrollbar). Click focuses; hover shows close button.
- **Window picker drags:** dragging a preview outside the overview grows into the full-size opaque window once it leaves the dock/picker area (real window hides; dropping places it there, keeping maximized/fullscreen state; stopped by top bar unless a monitor is above). Over the workspace indicator/pill/strip or back over the dock, it shrinks to a **mini window**; releasing as a mini window over the dock/picker cancels the drag and leaves the window untouched.
- **File held over an app icon:** dropping it on the icon opens it with the app; resting ~400 ms opens the window picker, whatever the Click Action, and also for one window or an app that can't open the file. Resting ~400 ms on a preview goes to that window (its workspace, unminimized, in front) and closes the picker, to drop the file there. No close buttons then; long lists scroll near their ends; leaving the picker and icon closes it.
- **Dragging an app icon out (desktop):** pops out the app's MRU window that is minimized or on another workspace (never one already visible on the current workspace) and behaves like a picker preview drag (never dimmed; top bar stops it). Over the dock itself, normal reorder/pin/trash still work. With no hidden/minimized window, the drag stays stock. In the overview, dragging a dock icon onto a workspace/strip/gap opens a new window there without switching.
- **App right-click menu (`appMenu.js`):** Open Windows (even with 1 window), New Window + app actions, Pin to Dock / Unpin, **App Details** submenu (Show Desktop File, Open in Software), and Quit (or **Quit N Windows**).

## Minimize & Genie

- **Shrink into dock icon:** minimizing shrinks windows (including maximized and fullscreen) into their app's dock icon position (even when dock is hidden, from any monitor) and unminimizing grows them back out. Entering/leaving overview grows/shrinks minimized windows out of/into their dock icon. Only dockless windows and reduced-motion keep stock animations.
- **Genie (`genie.js`, Windows → Minimize → Genie / Scale + Advanced):** faux macOS genie via affine 3D tilt (no mesh/shader) as one continuous curved motion (bottom edge leads into the icon, top trails; reversed on unminimize). Defaults: duration `350 ms` (50 ms steps), head start `20%`, narrowing `60%`, stretch `0%`, taper `95%`, fade start `30%`.
- **Inert while animating (`windowInert.js`):** minimizing/unminimizing windows ignore pointer/touch clicks until `unminimize-input-at` (default `90%`, Windows → Minimize → Advanced → Clickable At).
- **Drag to dock minimizes (`dock-drop-minimize`, on by default; Desktop & Dock → Dock):** holding a dragged window ~150 ms over the dock or bottom edge (when no monitor is below) shrinks it to a mini window, reveals the dock, and highlights its app icon; releasing minimizes it into the icon while restoring its pre-drag geometry/maximized state.
- **Top bar stops every window drag:** Super+drag, picker drags, and dock icon drags stop at the top bar (or top screen edge) like titlebar drags, unless a monitor sits above the bar's monitor.

## Pinned folders, drives & trash

- **Layout:** right end of the dock after a separator (`Downloads` pinned by default), followed by removable mounted drives (no network shares), then **Trash** last. The separator hides when nothing follows it.
- **Pinned folders:** drag folder from Files to reveal "Pin to Dock" slot; drag to reorder; middle-click opens a new Files window; click opens the GTK4 **folder popup** (bidirectional Wayland DnD; file ops via Nautilus `FileOperations2`).
- **Folder options (`dock-folder-options`, per-folder right-click menu):** Open in Files, **Sort By** (Newest default / Alphabetical), **View As** (Grid default / List), **Show N Newest** (5, 10, 20, 50 default, 200, Unlimited — takes N newest first, then sorts), Remove from Dock. List view has fixed width, one row per file; Newest places newest at the bottom nearest the dock and opens scrolled there. Forgotten on unpin.
- **Folder popup sizing, live updates & animation:** sized exactly to its rows so fitting rows never scroll; waits until the helper paints the requested folder/size before showing. Watches its folder live while open; releases cached files/thumbnails 30 s after closing. Folder popups and the window picker grow/shrink out of their dock icon (~200 ms open, ~150 ms close; `popupGrow.js`).
- **File held over a folder or drive:** dropping it on the icon still puts it in the folder; resting ~400 ms opens its popup without taking the focus. A folder in the popup under the pointer highlights and takes the drop, otherwise the popup's own folder does (also for files dragged within the popup). It closes ~250 ms after the pointer leaves popup and icon, or after the drop. A file dragged out of a popup and held over an app icon closes the popup to make room for the window picker. Folders inside the popup don't open.
- **Drives & Trash:** clicking raises the most recent Files window showing it or opens a **new** Files window (never navigates an existing one). Drive menu: Open in Files / Eject / Remove from Dock (until remounted). Trash menu: Open in Files / Empty Trash… / Trash Settings… / Hide Trash Icon. Dropping on Trash: files → move to trash, pinned app/folder → unpin, drive → eject (trash icon switches to eject); hover label explains the action.
