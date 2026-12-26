# Windows, blur, PiP, Tag Along, and pointer

## Blur & Transparency

- **Live blurred surfaces:** dock, popovers (quick settings, calendar/notifications, right-click menus, window picker, app indicator menus), notification banners, Spotlight, OSDs, switchers, modal dialogs, dock labels, window drop strip, folder popups, and screenshot UI controls.
- **Overview & screenshot window picker:** blurred wallpaper behind workspaces (strip thumbnails use translucent fill over blur, no wallpaper). Screenshot window choices exclude non-overview windows (drop helper, folder popups).
- **Never blur behind app windows.**
- **Settings:** `transparent-ui` (`Transparency & Blur`, Appearance → Shell Appearance) disables live blur and makes shell surfaces opaque (still tinted if tinting is on) without affecting Top Bar `Style`. Detailed blur, border, drop shadow, surface tones, dimming, and seam color controls live in **Appearance → Shell Appearance → Advanced** (see [settings](settings.md)).

## Bring Forward & Dim Background Windows

- **Terminology:** **Bring Forward** vs **Click Through**; a window whose next click only focuses/raises it is a **waiting** window; **Dim Background Windows** darkens or tints waiting windows.
- **Settings (Windows → Background Windows, live):** `background-click` choice cards: **Click Through** (`'click-through'`, default), **Bring Forward** (`'bring-forward'`: first left click on unfocused window only focuses/raises), **When Covered** (`'when-covered'`: only while overlapped by another normal window/dialog/toolbar by ≥1 px on frame rects, ignoring shadows/PiP/menus/shell chrome/helpers).
- **Behavior:** only left clicks (and touchpad taps) are held back. Hover, scroll, right/middle click, touch, and pen pass through. **Press-and-drag works in one go** (moving past drag threshold replays press to app). Never held back for Super+click, open app menus, drops, PiP/helper windows, or focus-follows-mouse. **Pause Hover Effects** was tried and rejected — do not re-add without asking.
- **Dim Background Windows (`dim-background-windows`, hidden under Click Through):** 200 ms fade on waiting windows. `dim-style` is `'darken'` (`dim-darkness` default `0.15`) or `'tint'` (`dim-tone` default `14`, `dim-opacity` default `0.25`, derived from wallpaper palette even when shell Dynamic Tinting is off), plus optional 4 px actor-bounds `dim-blur` (default off). Fades out/in 1:1 with overview progress; skipped on parents already dimmed for attached modals; parked workspaces pre-apply dim so windows slide in already dimmed.
- **Companion windows (`companion-apps`, app IDs; default: the Files preview opened with Space; no Settings UI yet):** a focused companion leaves the window it was opened from (its parent, else the last window used) undimmed and clickable right away; windows that were already dimmed stay dimmed. A companion never counts as covering a window, and doesn't wait while its parent has the focus.

## Dragging files

Two separate illustrated switches in **Windows → Dragging Files** (both on by default; `Advanced` holds `bring-forward-while-dragging-delay`, default `600 ms`):

- **Drag From Background (`drag-without-bringing-forward`):** left press on unfocused window goes to the app immediately without focusing/raising; focuses and raises on release, ~250 ms past drag threshold if no file drag started (e.g. text selection), or immediately on Mutter move/resize grab. Same exceptions as Bring Forward.
- **Raise on Hover (`bring-forward-while-dragging`):** lingering a dragged file over a window **lifts** it to the front; moving to another window restores the previous window's exact stack order and lifts the new one. Moving over shell chrome (dock/top bar) or cancelling restores immediately. The dropped-on window always focuses and raises. Disabled in overview, Spotlight, and window-move drags.
- **Reaching other windows:** a dragged file also opens the workspace strip and switches workspaces at the screen edges ([panel](panel-and-workspaces.md)), and opens an app's window picker or a folder's popup ([dock](dock-and-folders.md)); always on, no setting.

## Picture-in-picture windows (`pip.js`, `pipSnap.js`, `pipHover.js`)

Matched by exact title (`org.gnome.shell.turtle.pip`, **Windows → Picture-in-Picture** + **Advanced** for titles and overview size):

- Always on top (Mutter TOP layer, above fullscreen; no toggle). Tags along on every workspace of its monitor when `all-workspaces` is on (default).
- Cannot be hidden/minimized (no Hide menu item, `Super+H` ignored, un-minimizes if app hides it). Window menu omits Pin to Top, and omits Tag Along while the setting controls it.
- Excluded from dock dots/picker, `Super+Tab`/`Alt+Tab` (from PiP, first press returns to prior window), and app activation. A click focuses it; the focus goes back to the prior window once the pointer leaves it (not on release, which felt janky). The window used before it stays undimmed and clickable meanwhile.
- Dock dodges PiP like normal windows; dragging a tagging-along PiP does not drop the workspace strip; stays put above sliding desktop workspaces.
- **Overview (when tagging along):** no workspace preview; a click-through copy floats above the overview in its monitor's nearest corner at `overview-scale` (default `100%`, capped by `overview-max-size` default `0.25`), turning translucent on pointer hover scaled 1:1 with overview progress. Non-tag-along PiP behaves as a normal overview window.
- **Snap To (`snap-to`: `off` default, `edges` = edges and corners, `corners`; a dropdown):** let go of, a PiP glides to an edge or corner (or always a corner) of the monitor holding most of it and rests 12 px from it (**Edge Gap**). Thrown, it keeps the pointer's speed, slows down, and settles at the edge ahead. Pressed while gliding, it stops. Resized, it stays at its edge. At the top the bar pushes it 1:1: down as the bar comes, back up to the screen edge as it goes (fullscreen, workspace switches, overview). New ones open at the last spot, else bottom right, else a free corner. Never tiled or maximized by dropping it at an edge.
- **Tucked away (with Snap To on):** let go of with a third or more of it past the left or right side of the screen, only 24 px of it stay in view (in Corners Only, at the top or bottom). A click on that bit brings it back to its edge; dragging it pulls it out, or moves it along the side. Never at a side with another monitor next to it. It doesn't dodge or ghost there, and the overview shows it in full.
- **On Hover (`hover-action`, three cards):** **Stay** (`stay`, default) — an ordinary window to click and drag. **Dodge** (`dodge`) — slides off the screen at the edge it is at (a side edge from a corner) and in again at the opposite one, as high up, with or without Snap To; if the pointer or another PiP is there, at the nearest corner to it that is free. Never shows on a neighboring monitor. **Ghost** (`ghost`) — turns see-through (25%). With both, everything the pointer does reaches what is under it at all times, so the video never shows its controls until Super is held. Touches go through too.
- **Edge Gap (`snap-gap`, switch, on by default):** the 12 px between a snapped or dodged PiP and the edge or top bar; off, it sits right at them. Shown while Snap To is on or On Hover is Dodge.
- **Super holds a dodging or ghosting PiP:** solid, in place, and clickable (its close button too) while Super is down. Super+click clicks it instead of moving it; drag it by its title bar, or by its picture where the app allows it. Clicked or moved, it is left alone until the pointer leaves it. A tap of Super still opens the overview; a longer hold over a PiP doesn't.

## Tag-along windows & window menu

- **Tag-along windows (`isTagAlongWindow()`):** ordinary windows pinned to every workspace via window menu **Tag Along** (normal dock/Super+Tab/focus behavior; PiP excluded). Stays put in its stack position during desktop workspace slides; omitted from workspace strip thumbnails; in overview, every workspace reserves a slot and it glides 1:1 behind other windows while moving (back to normal stack at rest, raises on hover).
- **Window menu (`js/ui/windowMenu.js`, plain text items top→bottom):** Take Screenshot | Hide (omitted for PiP), Maximize/Restore, Full Screen | Pin to Top, Tag Along | Close. Maximizing or going fullscreen turns off and grays out Pin to Top and Tag Along (only PiP restores them on exit). Move, Resize, Move to Workspace/Monitor, and icon-button rows are intentionally removed.

## Logging out with apps open (`quitApps.js`)

Log Out, Restart and Power Off quit the open apps before the session ends (no setting):

- The confirmation dialog is unchanged. After it, apps are asked to quit; if that takes over ~0.4 s, a small card appears at the top center below the top bar: `Logging Out…` / `Restarting…` / `Powering Off…`, with a spinner, `Closing 2 of 3 apps`, app icons that pulse while open and disappear once the app has quit, `Cancel` and `Log Out Now` / `Restart Now` / `Power Off Now`. It never blocks the screen, so apps can show their own save prompts.
- After 10 s, apps still open get a round yellow `?` badge (`turtle-help-symbolic`, with a border and shadow), and a yellow-tinted box below the icons, in place of the count, says `Text Editor is waiting for you`; clicking an icon brings that app forward. It then waits for the user.
- Nobody there (the dialog's countdown ran out, or the screen is locked): the session ends after those 10 s anyway.
- Chromium browsers and Electron apps quit as a whole, not window by window, so they reopen all their windows. Firefox and its forks aren't asked and don't show on the card.

## Pointer & touchpad speed

- **Shake to Find Pointer (`shakeToLocate.js`, Mouse & Touchpad → Mouse):** rapid horizontal/diagonal shaking replaces cursor with a crisp vector arrow (hotspot at tip) growing smoothly up to 5× (fixed 3.5× with reduced motion), shrinking back ~0.5 s after stopping. Drawn above all chrome on every monitor. Suppressed while buttons held, during window/shell drags, hidden cursor, fullscreen monitor, lock screen, or magnifier. Settings: `shake-to-enlarge` (on) and `shake-to-enlarge-sensitivity` (low/medium/high).
- **Touchpad speed (Mouse & Touchpad → Touchpad → Speed):** **Scroll Speed** (`org.gnome.desktop.peripherals.touchpad` `scroll-speed`) and **Gesture Speed** (`touchpad-gesture-speed`), log scale ~0.1×–4× live, plus **Calibrate…** (3 two-finger full-pad upward swipes: full pad ≈ 800 logical px scroll, half pad ≈ 1 workspace/view gesture).
