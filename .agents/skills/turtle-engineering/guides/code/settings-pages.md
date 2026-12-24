# Turtle Settings pages

Turtle's own pages live in `turtle-settings/panels/turtle/`: a Blueprint file and a C file per page (`cc-turtle-windows-panel.*` is Windows, `cc-turtle-workspaces-panel.*` is Workspaces), with pictures and icons in `turtle.gresource.xml`. Any new panel sidebar icon (`panels/turtle/icons/scalable/org.gnome.Settings-<id>-symbolic.svg`) must also be listed in `packaging/assemble-session-data.sh` so laptop and RPM builds copy it into `session-data/icons/hicolor/scalable/apps/`. Settled layout, copy, controls, and illustration rules are in [settings](../../../turtle-design/guides/settings.md) and the topic guides under [turtle-design](../../../turtle-design/SKILL.md).

## Building blocks

- **Picture rows:** `CcIllustratedRow` (upstream, one setting with a picture) and `CcTurtleChoiceRow` (Turtle's, a row of 2–3 picture choices; the picked one gets the accent background, no radio buttons). Add choices in C with `cc_turtle_choice_row_add_option()`.
- **Expandable toggle rows:** `AdwExpanderRow` with `show-enable-switch: true` for on/off features with 2–5 direct child settings. Never nest expanders.
- **`Advanced` subpages:** put fine-tuning controls on a subpage behind an `Advanced` row at the end of its owning group. Each group on the subpage has a flat `Restore Defaults` button in its header resetting only that group's keys. `cc_turtle_add_percent_scale()` (`cc-turtle-pip-page.c`) makes a 0..1 slider shown as a percentage.
- **Hide what the shell can't do:** Settings can run against an older Turtle Shell, so check a key exists (`has_key()`) before showing its row.
- **Shared row builders:** `panels/common/cc-turtle-rows.{c,h}` (sliders with `%`/`px`/`ms` units in tabular numerals, segmented `AdwToggleGroup` rows, expander and navigation rows, scoped `Restore Defaults`, subpages). Use them instead of hand-building rows. `gnome-control-center background shell-advanced [dimming|seam]` opens Appearance → Shell Appearance → Advanced at that group (the Windows and Workspaces `Advanced` links do this). `gnome-control-center windows minimize` opens Windows → Minimize → Advanced.
- **Sliders:** every `GtkScale` on a scrolling page needs `cc_turtle_scale_ignore_scroll()` (`cc_turtle_scale_row_new()` calls it), or scrolling the page changes the value under the pointer.
- **Opening a page over its open panel:** `cc_panel_close_subpages()`, then push. `adw_navigation_view_replace()` with a list that still holds the visible page keeps that page drawn, and getting key presses, under the new one.

## Pictures (illustrations)

Pictures match Mouse & Touchpad: one-color line drawings tinted with the accent color, as short loops that play on hover.

- `assets/make-illustrations.py` draws them all. Each scene is a small Python function of time (0..1, looping) returning layers (windows, pointer, ripples). Run with names to redo specific scenes, or `--preview <dir>` for still frames before encoding.
- Output is a white-on-black WebM (brightness mask painted in the accent color by `CcMaskPaintable`), drawn at 2× and named `…@2x.webm` so it stays sharp on scaled screens.
- A foreground window hides what's behind it by cutting it out (single color). Settings with nothing to animate use a still SVG (`<name>.svg`).
- Keep scenes short (2–4 s) and commit the generated files along with the script; register new files in `turtle.gresource.xml`.
- Needs Python with librsvg (gi `Rsvg`), pycairo, and ffmpeg (VP9) on the host. No shell is involved.

## Seeing a page for real

Settings builds and runs natively in the VMs ([vm-pool](../testing/vm-pool.md#turtle-settings-in-the-vms)). `./turtle vm test settingsPages` photographs every Turtle page and subpage (and fails on GTK/Adwaita warnings). For a new check, write a test like `tests/shell/settingsLaunchers.js` (`TURTLE_SETTINGS_APP=1 GSETTINGS_BACKEND=keyfile` in `tests.list`, scope `vm`) that starts `$TURTLE_SETTINGS_PREFIX/bin/gnome-control-center <panel> [args]` from the test shell, takes screenshots, and drives it with a virtual keyboard/pointer.

- Start Settings with `XDG_DATA_DIRS` and `GSETTINGS_SCHEMA_DIR` led by `$TURTLE_SETTINGS_PREFIX/share` (plus a copy of `data/turtle-keybindings` for Keyboard), `XDG_CURRENT_DESKTOP=GNOME`, without `G_DEBUG` (its own warnings would abort it), and with `GTK_IM_MODULE=simple` (otherwise ibus drops virtual key presses).
- Open pages directly from the CLI (`keyboard shortcuts turtle-launchers add APP-ID`) instead of clicking to them.
- Move a fresh virtual pointer a few times and wait ~300 ms before scrolling so the first scroll events aren't dropped.
- Expanders open via mnemonic (`Alt+letter`) only when unique; Tab follows the focus chain; avoid typing into GTK popovers (unreliable).
- `settingsBluetooth` and `settingsBluetoothPairing` cover the Bluetooth page with fake devices, sound, and BudsLink (`settingsBluetoothFakes.js`). They read and click widgets by name through accessibility (`settingsBluetoothUi.js`). Real pairing and sound need real hardware.
- `settingsInput` covers scrolling over sliders, keyboard use, and links into the open window.
- `GSETTINGS_BACKEND=keyfile` shares live GSettings changes between Settings and the shell (~1 s sync).
