# Turtle Settings Design Guidelines

Design rules for Turtle Settings (`turtle-settings/`, libadwaita + GNOME HIG). Apply these to every panel, subpage, row, label, and illustration. Keep terminology aligned with the [glossary](glossary.md).

## 1. Organization & Information Architecture

- **Group by user mental model, not implementation.** A feature's controls live on the page where a user expects to find that feature.
- **Sidebar order for Turtle panels:**
  - `Appearance` (`background`) — wallpaper, dark/light style, accent color, and shell appearance (transparency, blur, tinting, tones).
  - `Desktop & Dock` (`turtle`) — dock and top bar behavior.
  - `Windows` (`windows`) — background windows, dragging files, minimize, tiling/session, picture-in-picture.
  - `Workspaces` (`workspaces`) — workspace switching, seam, and app switcher scope.
  - `Spotlight` (`spotlight`) and `Extensions` (`extensions`) — below Apps.
- **Order within each group:** most common controls at the top, optional behaviors in the middle, `Advanced` navigation row at the bottom. A parent control always sits above the settings it governs.
- **Accessibility-style subpage hubs:** panels with multiple distinct areas (`Desktop & Dock`, `Windows`, `Workspaces`, `Appearance → Shell Appearance → Advanced`) use a short top-level hub of icon-prefixed `$CcListRow` navigation rows with concise subtitles and live state readouts (`On`/`Off`, active mode). Each subpage holds focused groups (2–6 rows) without pushing to a third level (except `Appearance → Shell Appearance → Advanced`, which is itself a hub).
- **Adaptive device hubs (`Mouse & Touchpad`):** avoid titlebar tab bars. When 2+ pointing devices are connected (e.g., Mouse + Touchpad), list each device as a subpage row above `General`; when only 1 pointing device is connected, show that device's controls inline above `General` with no extra subpage layer.
- **One concern per group:** keep groups focused (roughly 2–7 rows). Split a panel into its own top-level page when two distinct feature families outgrow one page (such as `Windows` vs. `Workspaces`).

## 2. Appearance Color Hub & Cross-Linking

- **`Appearance` owns shell colors and visual tuning.** Blur, borders, shadows, surface tones, dimming look, and seam color live under `Appearance → Shell Appearance → Advanced`.
- **Color-only duplication is allowed; sizing and behavior stay out of Appearance.** A feature page may duplicate a color/style selector (and its immediate tone control) bound to the exact same GSettings key, paired with an `Advanced` link row pointing to the matching subpage under `Appearance → Shell Appearance → Advanced`:
  - `Windows → Background Windows`: shows `Dimming Style` (`Darken` | `Wallpaper Tint`) synced with Appearance, plus `Advanced` → `Appearance → Shell Appearance → Background Window Dimming`.
  - `Workspaces → Switching → Seam`: shows `Seam Width` (only here, never in Appearance), synced `Style` (`Black` | `Wallpaper Tint`) + `Tone` when tinted, plus `Advanced` → `Appearance → Shell Appearance → Workspace Seam`.
- **Wallpaper tinting works independently of shell surface tinting.** Choosing `Wallpaper Tint` for dimmed windows or the workspace seam always derives its color from the active wallpaper palette even if `Dynamic Tinting` is off.

## 3. Progressive Disclosure

### Expandable rows (`AdwExpanderRow`)
Use `AdwExpanderRow` when a feature directly owns 2–5 closely related child settings and benefits from staying inline (`show-enable-switch: true` when the feature itself toggles on/off, or a plain expander for grouping):
- Turning an enable switch off disables and collapses the child rows; turning it on enables and expands them.
- Examples: `Live Blur`, `Border`, `Drop Shadow`, `Clipboard History` (with enable switch); Spotlight `Search` and `App Grid` (grouping expanders).
- Only put a row under an enable switch if it does nothing with the switch off. `Background Opacity` and `Background Color` stay outside `Live Blur`: they are used without it too.
- **Never nest expanders.** Do not place an `AdwExpanderRow` inside another `AdwExpanderRow`. Secondary conditional controls inside an expander stay regular shown/hidden rows.

### Hide vs. gray out
- **Hide what has no effect.** When another setting makes a row irrelevant, hide it (`visible: false`):
  - `Dim Background Windows` hides when `Background Windows` is `Click Through`.
  - `Dimming Style` and its `Advanced` link hide when `Dim Background Windows` is off.
  - In `Background Window Dimming`, `Darkness` shows only for `Darken`; `Tone` and `Opacity` show only for `Wallpaper Tint`.
  - `Custom Hue` hides unless the Custom color swatch is selected (`color-source == 'custom'`).
  - `Intensity` hides when `Apply Color To` is `Accent Only` (`enabled == false`).
  - `Flatpak Apps` prompt row hides unless `Shell & Apps` is selected, GTK 4 stylesheet override is on, and Flatpak GTK 4 access is disabled; clicking `Enable` enables Flatpak access, hides the row, and shows a restart notice dialog (`AdwAlertDialog`).
  - `Include Flatpak Apps` in `Appearance → Shell Appearance → App Styling` hides when `GTK 4 Stylesheet Override` is off.
  - `Tag Along`, `Snap To`, `On Hover`, `Overview`, and `Window Titles` under `Picture-in-Picture` hide when `Picture-in-Picture` is off; `Edge Gap` also when `Snap To` is `Off` and `On Hover` isn't `Dodge`.
  - `Reveal Sensitivity` hides when Dock `Visibility` is `Always Show`; `Reveal in Fullscreen` hides when Top Bar `Visibility` hides it beyond fullscreen (or adapts per mode).
  - `Slide Wallpaper` under `Workspaces → Switching` shows only for the `Slide` animation style.
  - `Animation Duration` under `Desktop & Dock → Dock` hides for `Overview Only` and when `Animations` is off.
  - `Seam Width`, `Style`, `Tone`, and `Advanced` under `Workspaces → Switching → Seam` hide when `Workspace Seam` is off.
  - `Surface Tones` row in `Appearance → Shell Appearance → Advanced` hides when `Apply Color To` is `Accent Only`; blur controls hide when `Transparency & Blur` is off.
- **Gray out (`sensitive: false`) only for external unavailability** (missing permission, daemon offline, unsupported hardware).

### Tuning groups & `Advanced` links
- Keep tuning groups (durations, curve shapes, hover delays, blur radii, opacities, tones, title matchers) directly on the feature's subpage so users never navigate 3 levels deep (`Windows → Dragging Files → Hover Delay`, `Windows → Minimize → Timing / Genie Shape`, `Windows → Picture-in-Picture → Overview / Window Titles`). Reserve `Advanced` link rows for jumping to `Appearance → Shell Appearance` (`Background Window Dimming`, `Workspace Seam`) or opening the `Shell Appearance` hub from `Appearance`.
- **No "Developer Tuning" labels or disclaimers.** Treat tuning as a supported user feature—never label it "Development Settings" or warn that keys "may change or go away".
- **Scoped `Restore Defaults`:** each tuning `AdwPreferencesGroup` gets a flat `Restore Defaults` button in its header (`header-suffix`) that resets **only** the GSettings keys in that group—never unrelated keys on the page.

## 4. Controls & Formatting

- **Positive switch polarity:** turning a switch **on** enables or adds behavior; turning it **off** disables or removes it. Never use negative toggles ("Disable Updates" → **`Automatic Updates`**). Never reveal extra settings by turning a switch off.
- **2-option choices:** use a compact linked toggle / `AdwToggleGroup` (`Darken` | `Wallpaper Tint`, `Black` | `Wallpaper Tint`) for inline choices, or a 2-card `CcTurtleChoiceRow` when motion/behavior needs visual comparison (`Genie` | `Scale`, `All Workspaces` | `Current Workspace`).
- **3+ option choices:** use `AdwComboRow` for text choices, or `CcTurtleChoiceRow` for up to 3 visually distinct behaviors (`Click Through` | `Bring Forward` | `When Covered`). Never put 4 or more cards in `CcTurtleChoiceRow`.
- **Sliders (`GtkScale`):**
  - Apply live while dragging (no Apply button).
  - Show values with clear, human-readable units using tabular numerals: percentages (`80%`, never `0.80`), pixels (`30 px`, `120 px`), milliseconds (`600 ms`), or discrete notch labels (`Firm`, `Normal`, `Light`, `Touch`).
  - Bare numbers are allowed only for abstract scales explained in the group description (e.g., HCT tones `0–30` / `0–100`: "Lightness of tinted surfaces (lower is darker)").
- **Steppers (`AdwSpinRow`):** use for small integer counts or limits (`History Limit`).
- **Schema compatibility:** check `has_key()` before showing rows backed by newer shell keys so Settings degrades cleanly against an older Turtle Shell.

## 5. Copywriting

- **Capitalization (GNOME HIG):**
  - **Title Case** for page titles, group titles, row titles, combo/card/segment option labels, and button labels (`Reveal Sensitivity`, `Drag From Background`, `Restore Defaults`).
  - **Sentence case** for subtitles, group descriptions, and dialog body text.
- **Short, parallel titles:** aim for 1–4 words. Sibling rows use the same grammatical shape (`Apps Button` / `Trash`, not `Show Apps Button` / `Trash Icon`).
- **Omit redundant subtitles:** if the title is clear on its own (`Icon Size`, `Apps Button`, `Trash`, `Save Images`), leave the subtitle empty. When a subtitle is needed, keep it to one plain sentence without a trailing period.
- **Keep hints out of titles:** never put `(comma separated)` or units in a row title; put format guidance in the group description and units in the value readout.
- **Plain English, no jargon:**
  - Say "supported apps", not "GTK 4 apps".
  - Say "picture-in-picture windows" in full, never "PiP" or "video popout". ("Floating video players" only explains what they are.)
  - Say "Transparency & Blur", not "Transparent UI"; "Color" for the unified swatch group (single row: wallpaper swatches | GNOME presets | Custom) with "Custom Hue" revealed when Custom is picked, followed by the 3-step illustrated `Apply Color To` row (`Accent Only` | `Shell` | `Shell & Apps`), conditional `Intensity` slider, and conditional `Flatpak Apps` prompt.
  - Follow [glossary](glossary.md) terms: `Bring Forward`, `Click Through`, `Tag Along`, `Seam`, `Top Bar`, `Dock`, `Spotlight`.
- **Dynamic subtitles:** for `AdwComboRow` or segmented choices whose effect varies by mode, update the row subtitle to explain the currently selected option.

## 6. Animated Illustrations

- **When to illustrate:** use `CcIllustratedRow` or `CcTurtleChoiceRow` (2–3 cards) when spatial behavior, motion, or timing is immediately clearer visually than in prose:
  - `Windows`: `Background Windows` (3 choice cards), `Dim Background Windows`, `Drag From Background`, `Raise on Hover`, `Minimize` (2 choice cards: `Genie`, `Scale`), `Edge Tiling`, `Picture-in-Picture` (still SVG), its `On Hover` (3 choice cards: `Stay`, `Dodge`, `Ghost`).
  - `Workspaces`: `Animation` (3 choice cards: `Slide`, `Fade`, `Wipe`), `Slide Wallpaper`, `App Switcher` (2 choice cards: `All Workspaces`, `Current Workspace`).
  - `Desktop & Dock`: `Drag to Minimize`.
  - `Mouse & Touchpad`: `Shake to Find Pointer`.
- **When not to illustrate:**
  - Simple switches whose meaning is already obvious (`Apps Button`, `Trash`, `Quick Workspace Scroll`, `Reopen Windows`).
  - Color, tint, or gradient options that don't read well in monochrome accent masks (`Top Bar Style`, `Dimming Style`). For color-mode previews (`Style` and `Apply Color To`), draw static live-colored desktop illustrations with Cairo instead of monochrome masks.
  - Pickers with 4+ options (`Dock Visibility`).
  - `AdwExpanderRow` headers (`Seam`, `Clipboard History`).
- **Format:** white-on-black WebM luminance masks (`…@2x.webm`, 2–4 s loops playing on hover), generated by `turtle-settings/panels/turtle/assets/make-illustrations.py` and tinted with the accent color by `CcMaskPaintable`. Use a still SVG only when motion adds nothing (`Picture-in-Picture`).

## 7. Panel Map & Defaults Reference

| Panel | Top-Level Page | Subpages & Groups |
|---|---|---|
| **Appearance** (`background`) | **Style**, **Color** (single-row swatches [wallpaper swatches \| 9 GNOME presets \| Custom], `Custom Hue` [when Custom], 3-step illustrated `Apply Color To` [`Accent Only` \| `Shell` \| `Shell & Apps`], `Intensity` slider [`Neutral` / `Soft` / `Bright` / `Bold`, when surfaces tinted], conditional `Flatpak Apps` `Enable` prompt [when `Shell & Apps` & Flatpak disabled; shows restart dialog]), **Shell Appearance** (`Transparency & Blur`, `Animations` [GNOME's `enable-animations`: everything off, for slow computers; not Reduced Motion], `Advanced`), **Background** | **Shell Appearance** hub (`background shell-advanced`): **Surfaces & Effects** (`surfaces`: `Live Blur` [radius `30 px`], `Background Opacity` `80%` [when `Transparency & Blur`], `Background Color` [when not tinted], `Border` [opacity `20%`, width `1 px`, `Tint Border`, `Border Tone` `80`], `Drop Shadow` [opacity `80%`, size `4 px`]), **Surface Tones** (`tones`, when surfaces tinted: `Dock Tone` `14`, `Popup Tone` `14`, `Overview Tone` `14`, `Overview Opacity` `60%`, `Tint Popup Controls`), **Background Window Dimming** (`dimming`: `Style`: `Darken` [`15%`] \| `Wallpaper Tint` [tone `14`, opacity `25%`], `Blur Dimmed Windows`), **Workspace Seam** (`seam`: `Style`: `Black` \| `Wallpaper Tint` [tone `14`]), **App Styling** (`compat`: `GTK 4 Stylesheet Override`, `Include Flatpak Apps`) |
| **Bluetooth** (`bluetooth`) | `Bluetooth` switch + `Pair New Device…` (popup), **Connected**, **Paired** (see [controls-and-bluetooth](controls-and-bluetooth.md#settings--bluetooth)) | One page per device: **Sound**, **Listening**, **Name & Icon**, **Device** (`Connect Automatically`, `Show in Quick Settings`, details) |
| **Desktop & Dock** (`turtle`) | Hub: **Dock** (`dock`), **Top Bar** (`top-bar`) | **Dock**: `Size & Visibility` (`Icon Size`, `Visibility`, `Reveal Sensitivity`, conditional `Animation Duration`), `Behavior` (`Click Action`, `Drag to Minimize`, `Scroll to Switch Workspaces`), `Items` (`Apps Button`, `Trash`); **Top Bar**: `Visibility` (`Visibility` [`In Fullscreen` / `When Maximized` / `Maximized & Tiled`], `Reveal in Fullscreen` / `Reveal at Top Edge`), `Appearance` (`Style`) |
| **Windows** (`windows`) | Hub: **Background Windows** (`background-windows`), **Dragging Files** (`dragging-files`), **Title Bar** (`title-bar`), **Minimize** (`minimize`), **Picture-in-Picture** (`picture-in-picture`), **Tiling & Session** (`tiling`) | **Background Windows**: 3 cards, `Dim Background Windows`, synced `Dimming Style`, `Advanced` → Appearance (`dimming`); **Dragging Files**: `Drag From Background`, `Raise on Hover`, `Hover Delay` (default `600 ms`); **Title Bar**: `Buttons` (drag-and-drop `button-layout` editor, `Restore Defaults`), `Actions` (`Double Click`, `Middle Click`, `Secondary Click`, `Restore Defaults`); **Minimize**: `Genie` \| `Scale` cards, `Timing` (`Duration`, `Clickable At` `90%`), `Genie Shape` (when Genie); **Picture-in-Picture**: `Picture-in-Picture`, `Tag Along`, `Snap To` (`Off` \| `Edges & Corners` \| `Corners Only`), `Edge Gap`, `On Hover` (`Stay` \| `Dodge` \| `Ghost` cards), `Overview` (`Overview Scale`, `Maximum Size`), `Window Titles`; **Tiling & Session**: `Edge Tiling`, `Reopen Windows` |
| **Workspaces** (`workspaces`) | Hub: **Switching** (`switching`), **App Switcher** (`app-switcher`) | **Switching**: `Animation` (`Slide` \| `Fade` \| `Wipe`), `Motion` (conditional `Slide Wallpaper`, `Quick Workspace Scroll`), `Seam` (`Workspace Seam` switch + conditional `Seam Width`, synced `Style`, `Tone`, `Advanced` → Appearance `seam`); **App Switcher**: `All Workspaces` \| `Current Workspace` cards |
| **Spotlight** (`spotlight`) | **Spotlight** (`Keyboard Shortcut`), **Features** (3 expandable rows: **Search** → `Calculator`, `Settings Pages`, `System Actions`, `Shell Actions`; **App Grid** → `Recent Apps`, conditional `Include Dock Apps`; **Clipboard History** toggleable expander → `Save Images`, `History Limit`, `Memory Limit`, `Keep After Logout`, `Keyboard Shortcut`) | — |
| **Extensions** (`extensions`) | **Extensions** (per-extension `Automatic Updates` positive switch, etc.), **Updates** (`Check for and install updates daily`) | — |
| **Mouse & Touchpad** (`mouse`) | Adaptive: 2+ devices show subpage rows (**Mouse**, **Touchpad**, **Pointing Stick**) above **General** (`Primary Button`, `Shake to Find Pointer` + `Sensitivity`) and **Test Settings**; 1 device puts its controls inline above **General** | **Mouse** (`mouse`): `Pointer Speed`, `Mouse Acceleration`, `Scroll Direction`, `Test Settings`; **Touchpad** (`touchpad`): `Touchpad` toggle (when disableable), `Speed & Calibration` (`Pointer Speed`, `Scroll Speed`, `Gesture Speed`, `Calibrate…`), `Gestures & Behavior` (`Three-Finger Swipe Down`, `Disable While Typing`, `Disable When Mouse Connected`), `Scroll Direction`, `Scroll Method`, `Clicking`, `Secondary Click`, `Test Settings`; **Pointing Stick** (`pointingstick`) |
