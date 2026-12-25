# Spotlight, clipboard history, and launchers

## Spotlight views

Three views sharing one search box (`js/ui/turtle/spotlight.js`):

- **Search (`Super+Space`, typing in overview):** overrides input-source switch (moved to `Ctrl+Super+Space`). Plain list of apps, system commands (lock, log out, power off, restart, suspend, switch user, screenshot), Turtle commands (Clear/Pause/Resume Clipboard History, Empty Trash, Show Overview, Turtle Settings), a fixed list of Settings pages, and the Apps/Clipboard view entries. No quick toggles (avoid duplicating Settings pages). Rows show icon + name, muted shortcut on the right, description only as hover tooltip. Shows ~5.5 rows before scrolling; empty query shows nothing.
- **Apps (`Super+A`, dock Show Apps, 3-finger swipe down via `spotlight-swipe-action` in Mouse & Touchpad → Touchpad):** wider panel below the search box with horizontally scrollable category filter chips (Productivity, Creativity, Sound & Video, Internet, Games, Developer Tools, Education & Science, Utilities, System; only non-empty categories; never truncated, faded edges, no scrollbar; click filters, second click resets) over a 7-column app grid (up to ~7.5 rows, always above monitor bottom). Unsearched grid has no initial selection (arrow keys start at first app); typing selects best match.
  - **Recent apps row:** unsearched and unfiltered, the grid starts with one row (up to 7) of the most recently **launched** apps (when an app starts running, from anywhere; bringing back a running app's window doesn't reorder it, unlike the app switcher), then a thin divider, then all apps A–Z. Duplicates are fine: an app can be in both. Apps pinned to the dock are left out by default. Settings → Spotlight → **Recent Apps** (`spotlight-recent-apps`, on) and **Include Dock Apps** (`spotlight-recent-dock-apps`, off; hidden while Recent Apps is off). The list lives in `$XDG_STATE_HOME/turtle-shell/recent-apps` (`recentApps.js`). Up/Down keep the column (or the row's last app) across the shorter recents row.
  - **Icon:** the Apps view's icon (search box and the Search "Apps" row) is `turtle-apps-symbolic` (GNOME Icon Library "pegged-wheels").
- **Clipboard (`Super+V`):** clipboard history with pinned items first. Text items have no icon; images show a thumbnail with format title ("PNG image"), PNG dimensions, and file size. Choosing an item sets the clipboard only (user pastes with `Ctrl+V`; never synthesize paste). Per-item hover/right-click `⋯` menu: Pin/Unpin, Delete. Search-box `⋯` menu: Pause/Resume, Clear All (keeps pinned), Settings… (Settings → Spotlight). Shows a notice while paused or disabled.

## Visuals, placement & behavior

- **View indicator:** no view chip or badge; the search icon swaps to the view's icon (app grid / clipboard) with matching placeholder ("Search", "Applications", "Clipboard") right after the blinking caret. Overlay scrollbars; kinetic touchpad scrolling (flick glides, touch/click stops it).
- **Placement:** search box top at 20% of monitor height (moves up on short/scaled monitors, never above 44 px below the top bar, so ~5.5 app rows fit).
- **Monitor choice:** pointer's monitor for 3-finger swipe and dock click; focused window's monitor for shortcuts and typing in overview. While open, a 3-finger swipe down on another monitor moves it there: it fades out quickly (never two at once), then opens in the swipe view following the fingers; a swipe up anywhere closes it.
- **Super alone:** Settings → Keyboard → Keyboard Shortcuts → **Super Key** dropdown: Overview (default), Spotlight Search, Spotlight Apps, or Off (`super-key-action` in `org.gnome.shell.turtle`; Off empties Mutter's `overlay-key`). Super toggles the Spotlight view like its own shortcut, also over Spotlight. The overview always keeps **`Super+Alt+Space`** (`toggle-overview` default in the Turtle session).
- **Switching views:** each view's shortcut opens it, switches to it, or closes Spotlight if already shown. Prefix `a ` / `v ` switches to Apps / Clipboard; Backspace in empty Apps/Clipboard returns to Search.
- **Animation:** fades in while sliding down (1:1 with 3-finger swipe); in Apps/Clipboard the results panel grows below the search box without scaling.
- **Selection & keys:** ↑/↓/Tab (and ←/→ in grid). Keyboard selection uses accent color; pointer hover only gives a neutral highlight. `Enter` opens/focuses (slides workspace if running), `Ctrl+Enter` opens new window, `Esc`/outside click closes.
- **Speed guarantee (settled — push back on anything that breaks it):** all searchable data stays in memory and ranks synchronously per keystroke (capped at 20 in Search). No external/async search providers (Files, GNOME Calculator's provider, Software, emoji), no recent files, no clipboard items in Search, no window-by-title matches. The built-in calculator below is allowed because it runs synchronously in the shell.

## Calculator (in Search)

- `js/ui/turtle/spotlightCalc.js`, a small parser (no `eval()`). Math or a unit conversion puts its answer as the **first row, already selected**: calculator icon (conversion arrows for units), the answer in large bold text, and how the query was read, muted, on the right (`1 + 3`, `300 °F → °C`, `sin(90) · degrees`). Matching apps and commands follow below.
- **Only real calculations answer:** a lone number (`2048`), constant (`e`, `pi`), percent, or unknown word shows nothing, so app searches aren't taken over. Invalid or unfinished math (`1+`, `1/0`, `tan(90)`) shows nothing (no error rows). Missing closing brackets are added (`sqrt(2` answers while typing).
- **Math:** `+ − × ÷ ^ ** % !`, brackets, `x` between numbers, implicit multiplication (`2pi`, `3(4+1)`), `15% of 80`, `80 + 15%` (= 92), constants `pi π tau τ e`, functions `sqrt √ cbrt sin cos tan asin acos atan sinh cosh tanh ln log log2 exp abs round floor ceil`.
- **Angles in degrees** by default; ending with `in rad`, `in tau`/`in turns` or `in deg` reads that calculation's angles in that unit (`sin(90) in rad`). Inverse trig answers carry the unit (`asin(1)` = `90°`).
- **Conversions:** `<amount> <unit> to|in|as|→ <unit>` for length, mass, temperature, volume (US measures), area, speed, time, data size (kB/MB decimal, KiB/MiB binary) and angle. A bare amount converts to its usual partner (`5 km` → mi, `300F` → °C, `kg` ↔ `lb`); time and data have no partner. **No currencies** (would need the network).
- **Numbers:** 10 significant digits for math (so `0.1+0.2` = `0.3`), 6 for conversions, scientific form beyond 10¹⁵ or below 10⁻⁹ (`1.2676506 × 10³⁰`). Shown in the locale's format; copied plain (no grouping, `.` decimal).
- **Actions:** `Enter`/click copies the answer (number only) and closes; it lands in Clipboard history like any copy. Never pastes. Right-click / `Menu`: **Copy Result**, **Copy Equation** (`2 + 2 = 4`), **Open in Calculator** (GNOME Calculator with `--equation` for math; just opens it for conversions or `in rad`; hidden if Calculator isn't installed).
- **Setting:** Settings → Spotlight → **Calculator** switch (`spotlight-calculator`, on by default).
- **Dragging apps out (list or grid):** fades Spotlight away and raises the dock. Drop on dock → pin; drop on desktop, overview workspace, strip thumbnail, or gap → opens a new window there. Cancelled drag (`Esc`) restores Spotlight.

## App/command right-click menu & shortcut recorder

- **Right-click menu (or `Menu` / `Shift+F10`):**
  - Apps: Pin/Unpin from Dock, **Set Shortcut…** (or **Change Shortcut…** / **Remove Shortcut**), Show Desktop File, Open in Software.
  - Shortcut-capable commands (Lock Screen, Log Out, Power Off, Restart, Take a Screenshot, Show Overview, Apps, Clipboard): Set/Change/Remove Shortcut.
  - Menu stays anchored where opened (doesn't follow hover onto sibling rows) and the row keeps its hover highlight while open.
- **Shortcut recorder (`shortcuts.js`):** replaces the search box inline while shell/WM shortcuts pause. Accepts combos with Ctrl/Alt/Super or function/media keys; `Backspace` removes; `Esc` cancels. Conflicts are named ("Already used by Spotlight") and `Enter` takes over. App shortcuts write the app's **Open** launcher (Search displays Open shortcut, falling back to New Window if only that exists).

## Clipboard history rules

- Settings (`org.gnome.shell.turtle.clipboard`, Settings → Spotlight → Clipboard): enabled by default (turning off clears unpinned items, keeping pinned), save images off by default, max 20 unpinned items (pinned exempt), unpinned items in memory capped at 100 MB (`max-memory`, Settings → `Memory Limit`; oldest images dropped first, then oldest text, never the newest copy; images saved to disk don't count), persist history across logouts off by default (pinned always saved in `$XDG_DATA_HOME/turtle-shell/clipboard/` with `0600` permissions; pause state persists).
- Never records secret copies (`x-kde-passwordManagerHint`) or copies on the lock screen. Prefers text when an item offers both text and image.

## Custom Launchers

- Settings → Keyboard → Keyboard Shortcuts → **Launchers** (`launchers` key in `org.gnome.shell.turtle`, `js/ui/turtle/launchers.js`), replacing gsd-media-keys launchers.
- Each launcher pairs an app (or Home Folder / Web Browser / Email) with an **Open** ("Brings its last used window forward, or starts it") or **New Window** action and one or more shortcuts. Shell runs them directly so running apps raise cleanly without "is ready" banners.
- Defaults (all Open; Home Folder always opens a new Files window): Settings (`Tools`), Home Folder (`Super+E`, `Explorer`), Web Browser (`WWW`), Calculator (`Super+C`, `Calculator`), Email (`Mail`).
- Deep link: `gnome-control-center keyboard shortcuts turtle-launchers [add [APP-ID]]`.
