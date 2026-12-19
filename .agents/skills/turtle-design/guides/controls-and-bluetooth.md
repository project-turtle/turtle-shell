# Controls, Bluetooth devices, and Turtle Extensions

## Controls (top bar & quick settings)

Items in the top bar and quick settings are **Controls** (`js/ui/turtle/controls/`): a model rendered wherever placed (top bar, quick settings, both, or neither).

- **Default look:** matches stock quick settings (4-column grid: pills 2×1, sliders and top row 4×1) and the Turtle top bar.
- **Quick settings styles (Edit Mode right-click → Style):** **Large** (2×1 pill), **Small** (1×1 icon tile, never widens menu, tooltip name), **Slider** (4×1). Top row holds compact buttons. Zones are ordered lists so dynamic items reflow (a 2×1 after a 1×1 in column 4 starts a new row).
- **2×1 tile layouts (`tileLayout.js`):** Large toggle+menu tiles expose right-click **Click Action** (`Open Menu` / `Toggle`) and **Split Button** (on by default):
  - Toggle + split (stock): tile toggles, arrow opens menu.
  - Open Menu + split: round icon badge toggles (only badge lights when active), rest opens menu, no arrow.
  - Toggle, not split: whole tile toggles; right-click puts **Show Menu** first.
  - Open Menu, not split: whole tile opens menu (faint trailing chevron); header switch toggles.
  - Middle-click triggers the alternate action in the 3 non-stock layouts. Defaults: **Wi-Fi, Ethernet, Bluetooth, Power Mode** use Open Menu + split; others use Toggle + split. "Wired" is named **Ethernet** with the connected profile as subtitle; Keyboard uses `keyboard-brightness-symbolic`.
- **Slider device label (`sliderDevice.js`, `sliderLabel.js`):** Volume and Microphone display their sound device above the slider (clickable dropdown button when multiple devices exist, replacing the side arrow; plain label for one device). Any slider control can provide `sliderLabel`.
- **Top bar zones:** after clock, before/after centered workspace indicator, before system menu (clock, indicator, system menu stay fixed). App Indicators is one placeable item (right zone by default).
- **Status icons:** a control placed in the top bar hides its duplicate status icon in the system menu. When no status icons remain, the system menu shows a Control Center placeholder icon. Right-click → **Top Bar Status Icon** (`Off` / `When Active` / `Always`).
- **Rigid menu header:** icon badge (accent when on), title, subtitle, optional suffix (e.g. Wi-Fi spinner), and a far-right toggle switch for toggleable controls (opt-out only where on/off makes no sense, e.g. Power Mode). Top bar dropdowns show the same menu (slider controls include their slider right under the header).
- **Compact views (top bar, 1×1, top row):** Click Action (`Open Menu` / `Toggle`; Caffeine toggles by default, stock controls open menu), middle-click does the other; wheel on a top-bar slider adjusts it.
- **Right-click menu:** omits inapplicable/locked options instead of graying them out. Outside Edit Mode: Show Menu (if click toggles), Top Bar Status Icon (unless in top bar), Show Icon / Show Text (at least one stays on), Click Action, control settings, **Edit Layout…**. In Edit Mode: Style and Remove from Top Bar / Quick Settings (no Edit Layout… or Show Menu). Elsewhere on top bar: only Edit Layout…, except the clock (outside Edit Mode, `areaSettings.js`): Show Date, Show Weekday, Show Seconds, 24-Hour Time (stock `org.gnome.desktop.interface` keys) and a **Menu Items** submenu hiding calendar Events / World Clocks / Weather (only those that would show; `calendar-hidden`). Right-clicking the Background Apps row or an empty spot of quick settings (outside Edit Mode) offers **Background Apps** (`show-background-apps`) + Edit Layout… (the empty spot too, since a hidden row can't be right-clicked). Battery offers **Show Percentage** (stock `show-battery-percentage`) except in the top bar, where Show Text does it.
- **Edit Mode (`editMode.js`):** locks quick settings open, turns top bar solid black with highlighted controls, dims everything else, and opens the blurred **Controls Palette** ("Search controls…", Reset, Done) grouped into the 6 categories (`categories.js`: **Connectivity**, **Sound & Display**, **System & Hardware**, **Utilities**, **Fun**, **Other**). Strict equal-cell grid, hover reveals extension source ("From <extension>"). Placed but currently hidden controls appear grayed out in place ("Hidden right now" tooltip) so they can be moved. Drag from palette to add, between zones to move, onto palette/desktop to remove. Clicking doesn't activate controls. **Super+drag** reorders controls within a zone outside Edit Mode.
- **Built-in controls:**
  - **Caffeine:** inhibits suspend/blanking; click toggles default duration, menu picks Until Turned Off / 5–120 min, shows time left, always off after restart.
  - **Power Off (`powerMenu.js`):** right-click → **Menu Items** submenu with a switch per item (Suspend, Hibernate, Restart, Power Off, Log Out, Switch User; saved as hidden ids in `power-menu-hidden`). Only items this machine allows get a switch; the last shown item's switch is grayed out so the menu can't be emptied. Hibernate is Turtle's own (logind), hidden by default. Log Out shows whenever allowed, even with a single user.
  - **Touchpad:** only shown with a touchpad; plain toggle (no menu, no right-click settings) letting touchpad work while typing for games; never soft-locks the touchpad.
  - **Lock screen:** top bar controls and Turtle's own quick settings controls hide; no context menus or Edit Mode.

## Bluetooth devices & BudsLink

- **BudsLink is an optional companion, never shipped by Turtle:** when `io.github.maniacx.BudsLink` is installed, Turtle uses its session D-Bus service while earbuds/headphones are connected for per-earbud/case batteries and device buttons (noise control, conversation awareness…). Without it, BlueZ/UPower single battery + custom names/icons work, with a dismissible tip in headphone/earbud cards (`budslink-tip-dismissed`) and a banner in Settings → Bluetooth.
- **Bluetooth & Connected Devices menu rows (`deviceMenu.js`):** compact 44 px flat rows (whole row is one click target; hover/press background covers full row). Left: round device icon button — accent blue when connected (clicking disconnects, "Disconnect" tooltip); flat when disconnected (row connects). Subtitle: battery (`68%` or `L 80% · R 76%`, amber ≤20%, or `Connected`). Right fixed-width slot (so nothing shifts):
  - Disconnected: **Edit** on hover/focus (spinner while connecting).
  - Connected non-audio device with card: `>` arrow turning down when open (spinner while disconnecting).
  - Connected audio output device: **speaker button** (always shown and half-strength lit while audio routes there, otherwise on hover/focus/open card; clicking switches output there or back to the last non-Bluetooth output; no Sound section inside the card, mic not switched here).
  - Connected device whose card would only hold Customize opens Customize straight from the row.
- **Ordering & folding:** connected first, then most recently connected (`device-last-connected`), then alphabetical; reorders only while closed. Lists >8 show 6 + "Show N More" (never "Show 1 More"; connected always above).
- **Device card:** shares rounded background with its row (one open per list). Multi-battery rings only when >1 battery (level under each, tooltip names part/charging, green ring + bolt while charging), BudsLink button rows (3+ icon modes expand chosen mode with label; 2 modes keep both labels) and extra controls, optional tip, **More Settings** (BudsLink window), and pencil (**Customize**: Turtle-only name + flat icon grid, Auto = BudsLink/BlueZ icon, Reset/Done).
- **Built-in Bluetooth controls:**
  - **Noise Control** (quick settings after Bluetooth): visible only when a BudsLink device offers modes; tile click cycles mode, top bar compact click opens menu by default (no header switch).
  - **Connected Devices** (top bar right by default, `audio-headset-symbolic`): shows connected battery devices as icon + slim vertical fill bar (amber ≤20%, green charging; earbuds show lower earbud; percentages off by default via right-click → Show Percentages). Dropdown lists connected device cards (auto-opens single card). Hidden when no connected device reports battery (shows placeholder in Edit Mode).
  - Lock screen: device cards keep only batteries and BudsLink buttons (no Customize/More Settings/tip); both Bluetooth controls hide.

## Turtle Extensions

Plugins adding Controls (`js/ui/turtle/extensions/`; GNOME Shell extensions stay disabled in the Turtle session):

- **Sources:** local folder link for dev (hot reload via right-click → Reload Extension, Settings Auto Reload, or `turtle-ext watch`), `.turtle-ext` ZIP package, or GitHub Releases (`owner/repo`, `owner/repo@tag`, optional SHA-256; pins live in `extensions.json`, never the manifest).
- **Install consent & links:** every install/link (Settings, `turtle-ext`, or `turtle-ext://install?...` links via `org.gnome.Shell.Turtle.Extensions.desktop`) asks in a shell confirmation dialog.
- **First-run placement, updates & safety:** new controls place once in quick settings (or top bar if unsupported) with a notification; disable/reload keeps placements, uninstall forgets them. Daily automatic updates (global + per-extension toggle) hot-load and keep the previous copy until the next healthy startup. Crash guard disables an extension that crashes during enable; two unexplained startup crashes enter Extensions Safe Mode.
- **API parity:** hidden on lock screen; otherwise supports all control views, top bar text defaults, 2×1 tile layout defaults, slider labels, menu items/switches/radios/submenus/sliders/custom widgets, header suffixes, custom indicators, and right-click settings.
