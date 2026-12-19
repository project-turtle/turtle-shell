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
- **One concern per group:** keep groups focused (roughly 2–7 rows). Split a panel into its own top-level page when two distinct feature families outgrow one page (such as `Windows` vs. `Workspaces`).

## 2. Appearance Color Hub & Cross-Linking

- **`Appearance` owns shell colors and visual tuning.** Blur, borders, shadows, surface tones, dimming look, and seam color live under `Appearance → Shell Appearance → Advanced`.
- **Color-only duplication is allowed; sizing and behavior stay out of Appearance.** A feature page may duplicate a color/style selector (and its immediate tone control) bound to the exact same GSettings key, paired with an `Advanced` link row pointing to `Appearance → Shell Appearance → Advanced` (focused on the matching group):
  - `Windows → Background Windows`: shows `Dimming Style` (`Darken` | `Wallpaper Tint`) synced with Appearance, plus `Advanced` → `Appearance → Shell Appearance → Advanced` (Background Window Dimming).
  - `Workspaces → Switching → Seam`: shows `Seam Width` (only here, never in Appearance), synced `Style` (`Black` | `Wallpaper Tint`) + `Tone` when tinted, plus `Advanced` → `Appearance → Shell Appearance → Advanced` (Workspace Seam).
- **Wallpaper tinting works independently of shell surface tinting.** Choosing `Wallpaper Tint` for dimmed windows or the workspace seam always derives its color from the active wallpaper palette even if `Dynamic Tinting` is off.

## 3. Progressive Disclosure

### Expandable toggle rows (`AdwExpanderRow`)
Use `AdwExpanderRow` with `show-enable-switch: true` when an on/off feature directly owns 2–5 closely related child settings:
- Turning the switch off disables and collapses the child rows; turning it on enables and expands them.
- Examples: `Live Blur`, `Border`, `Drop Shadow`, `Seam`, `Clipboard History`.
- **Never nest expanders.** Do not place an `AdwExpanderRow` inside another `AdwExpanderRow`. Secondary conditional controls inside an expander stay regular shown/hidden rows (e.g., `Tone` inside `Seam`).

### Hide vs. gray out
- **Hide what has no effect.** When another setting makes a row irrelevant, hide it (`visible: false`):
  - `Dim Background Windows` hides when `Background Windows` is `Click Through`.
  - `Dimming Style` and its `Advanced` link hide when `Dim Background Windows` is off.
  - In `Background Window Dimming`, `Darkness` shows only for `Darken`; `Tone` and `Opacity` show only for `Wallpaper Tint`.
  - `Custom Hue` hides unless the Custom color swatch is selected (`color-source == 'custom'`).
  - `Intensity` hides when `Apply Color To` is `Accent Only` (`enabled == false`).
  - `Flatpak Apps` prompt row hides unless `Shell & Apps` is selected, GTK 4 stylesheet override is on, and Flatpak GTK 4 access is disabled; clicking `Enable` enables Flatpak access, hides the row, and shows a restart notice dialog (`AdwAlertDialog`).
  - `Include Flatpak Apps` in `Appearance → Advanced` hides when `GTK 4 Stylesheet Override` is off.
  - `Tag Along` and `Advanced` under `Picture-in-Picture` hide when `Picture-in-Picture` is off.
  - `Reveal Sensitivity` hides when Dock `Visibility` is `Always Show`; `Reveal in Fullscreen` hides when Top Bar `Visibility` hides it beyond fullscreen (or adapts per mode).
  - Blur controls in `Appearance → Advanced` hide when `Transparency & Blur` is off.
- **Gray out (`sensitive: false`) only for external unavailability** (missing permission, daemon offline, unsupported hardware).

### `Advanced` subpages
- Put fine-tuning parameters (durations, curve shapes, hover delays, blur radii, opacities, tones, title matchers) on a subpage reached via a navigation row titled **`Advanced`** at the **end** of its owning `AdwPreferencesGroup`.
- **No "Developer Tuning" labels or disclaimers.** Treat tuning as a supported user feature—never label it "Development Settings" or warn that keys "may change or go away".
- **Scoped `Restore Defaults`:** each `AdwPreferencesGroup` on an `Advanced` subpage gets a flat `Restore Defaults` button in its header (`header-suffix`) that resets **only** the GSettings keys in that group—never keys on the parent page.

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
  - `Windows`: `Background Windows` (3 choice cards), `Dim Background Windows`, `Drag From Background`, `Raise on Hover`, `Minimize` (2 choice cards: `Genie`, `Scale`), `Edge Tiling`, `Picture-in-Picture` (still SVG).
  - `Workspaces`: `Slide Wallpaper`, `App Switcher` (2 choice cards: `All Workspaces`, `Current Workspace`).
  - `Desktop & Dock`: `Drag to Minimize`.
  - `Mouse & Touchpad`: `Shake to Find Pointer`.
- **When not to illustrate:**
  - Simple switches whose meaning is already obvious (`Apps Button`, `Trash`, `Quick Workspace Scroll`, `Reopen Windows`).
  - Color, tint, or gradient options that don't read well in monochrome accent masks (`Top Bar Style`, `Dimming Style`). For color-mode previews (`Style` and `Apply Color To`), draw static live-colored desktop illustrations with Cairo instead of monochrome masks.
  - Pickers with 4+ options (`Dock Visibility`).
  - `AdwExpanderRow` headers (`Seam`, `Clipboard History`).
- **Format:** white-on-black WebM luminance masks (`…@2x.webm`, 2–4 s loops playing on hover), generated by `turtle-settings/panels/turtle/assets/make-illustrations.py` and tinted with the accent color by `CcMaskPaintable`. Use a still SVG only when motion adds nothing (`Picture-in-Picture`).

## 7. Panel Map & Defaults Reference

| Panel | Groups & Key Controls | `Advanced` Subpages / Links |
|---|---|---|
| **Appearance** (`background`) | **Style**, **Color** (single-row swatches [wallpaper swatches \| 9 GNOME presets \| Custom], `Custom Hue` [when Custom], 3-step illustrated `Apply Color To` [`Accent Only` \| `Shell` \| `Shell & Apps`], `Intensity` slider [`Neutral` / `Soft` / `Bright` / `Bold`, when surfaces tinted], conditional `Flatpak Apps` `Enable` prompt [when `Shell & Apps` & Flatpak disabled; shows restart dialog]), **Shell Appearance** (`Transparency & Blur`, `Advanced`), **Background** | **Shell Appearance → Advanced**: `Surfaces & Effects` (`Live Blur` [radius `30 px`, bg opacity `80%`], `Border` [opacity `20%`, width `1 px`, `Tint Border`, `Border Tone` `80`], `Drop Shadow` [opacity `80%`, size `4 px`]), `Surface Tones` (`Dock Tone` `14`, `Popup Tone` `14`, `Overview Tone` `14`, `Overview Opacity` `60%`, `Tint Popup Controls`), `App Styling Compatibility` (`GTK 4 Stylesheet Override`, `Include Flatpak Apps`), `Background Window Dimming` (`Style`: `Darken` [`15%`] \| `Wallpaper Tint` [tone `14`, opacity `25%`], `Blur Dimmed Windows`), `Workspace Seam` (`Style`: `Black` \| `Wallpaper Tint` [tone `14`]) |
| **Desktop & Dock** (`turtle`) | **Dock** (`Icon Size`, `Visibility`, `Reveal Sensitivity`, `Click Action`, `Drag to Minimize`, `Scroll to Switch Workspaces`, `Apps Button`, `Trash`), **Top Bar** (`Visibility`, `Reveal in Fullscreen` / `Reveal at Top Edge`, `Style`) | — |
| **Windows** (`windows`) | **Background Windows** (3 cards, `Dim Background Windows`, synced `Dimming Style`, `Advanced` -> Appearance), **Dragging Files** (`Drag From Background`, `Raise on Hover`, `Advanced`), **Minimize** (`Genie` \| `Scale` cards, `Advanced`), **Windows** (`Edge Tiling`, `Reopen Windows`), **Title Bar Buttons** (drag-and-drop editor for stock `button-layout`: title bar preview with left/right buttons, `Hidden` row; click a button for `Move Left`/`Move Right`/`Hide`; `Restore Defaults`), **Title Bar Actions** (`Double Click`, `Middle Click`, `Secondary Click` combos for the stock `action-*-titlebar` keys; `Restore Defaults`), **Picture-in-Picture** (`Picture-in-Picture`, `Tag Along`, `Advanced`) | Background Windows `Advanced` → Appearance (`Background Window Dimming`); Dragging Files `Advanced` (`Hover Delay`, default `600 ms`); Minimize `Advanced` (`Timing`: `Duration`, `Clickable At` [`90%` of the way back], `Genie Shape`); Picture-in-Picture `Advanced` (`Window Titles`, `Overview`: `Overview Scale`, `Maximum Size`) |
| **Workspaces** (`workspaces`) | **Switching** (`Slide Wallpaper`, `Seam` expander -> `Seam Width`, synced `Style`, `Tone`, `Advanced` -> Appearance; `Quick Workspace Scroll`), **App Switcher** (`All Workspaces` \| `Current Workspace` cards) | Seam `Advanced` → Appearance (`Workspace Seam`) |
| **Spotlight** (`spotlight`) | **Spotlight** (`Keyboard Shortcut`, `Calculator`, `Recent Apps` -> `Include Dock Apps` shown only while on), **Clipboard** (`Clipboard History` expander -> `Save Images`, `History Limit`, `Keep After Logout`, `Keyboard Shortcut`) | — |
| **Extensions** (`extensions`) | **Extensions** (per-extension `Automatic Updates` positive switch, etc.), **Updates** (`Check for and install updates daily`) | — |
| **Mouse & Touchpad** (`mouse`) | Mouse: `Shake to Find Pointer` (illustrated) + sensitivity slider; Touchpad: `Three-Finger Swipe Down` (`Off` / `Spotlight Apps` / `Spotlight Search`), Speed & Calibrate | — |
