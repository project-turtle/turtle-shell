# Turtle Settings pages

Turtle's own pages live in `turtle-settings/panels/turtle/`: a Blueprint file and a C file per page (`cc-turtle-windows-panel.*` is Windows, `cc-turtle-workspaces-panel.*` is Workspaces), with pictures and icons in `turtle.gresource.xml`. Any new panel sidebar icon (`panels/turtle/icons/scalable/org.gnome.Settings-<id>-symbolic.svg`) must also be listed in `packaging/assemble-session-data.sh` so the laptop session and RPM builds copy it into `session-data/icons/hicolor/scalable/apps/`. Settled layout, copy, controls, and illustration rules are in [settings](../../../turtle-design/guides/settings.md) and [redesign-spec](../../../turtle-design/guides/redesign-spec.md).

## Building blocks

- **Picture rows:** `CcIllustratedRow` (upstream, one setting with a picture) and `CcTurtleChoiceRow` (Turtle's, a row of 2–3 picture choices; the picked one gets the accent background, no radio buttons). Add choices in C with `cc_turtle_choice_row_add_option()`.
- **Expandable toggle rows:** `AdwExpanderRow` with `show-enable-switch: true` for on/off features with 2–5 direct child settings. Never nest expanders.
- **`Advanced` subpages:** put fine-tuning controls on a subpage behind an `Advanced` row at the end of its owning group. Each group on the subpage has a flat `Restore Defaults` button in its header resetting only that group's keys. `cc_turtle_add_percent_scale()` (`cc-turtle-pip-page.c`) makes a 0..1 slider shown as a percentage.
- **Hide what the shell can't do:** Settings can run against an older Turtle Shell, so check a key exists (`has_key()`) before showing its row.
- **Shared row builders:** `panels/common/cc-turtle-rows.{c,h}` (sliders with `%`/`px`/`ms` units in tabular numerals, segmented `AdwToggleGroup` rows, expander and navigation rows, scoped `Restore Defaults`, subpages). Use them instead of hand-building rows. `gnome-control-center background shell-advanced [dimming|seam]` opens Appearance → Shell Appearance → Advanced at that group (the Windows and Workspaces `Advanced` links do this). `gnome-control-center windows minimize` opens Windows → Minimize → Advanced.

## Pictures (illustrations)

Pictures look like the Mouse & Touchpad page's: one-color line drawings tinted with the accent color, as short loops that play while the pointer is over them.

- `assets/make-illustrations.py` draws them all. Each scene is a small Python function of time (0..1, looping) that returns layers: windows, a pointer, click ripples. Run it with names to redo just those, or with `--preview <dir>` for still frames to look at before encoding.
- The result is a white-on-black WebM (a brightness mask; `CcMaskPaintable` paints the white parts in the accent color), drawn at twice the size and named `…@2x.webm` so it stays sharp on scaled screens.
- A window in front hides what is behind it by cutting it out, not by painting over it (there is only one color).
- A setting with nothing to act out gets a still SVG instead (the script writes `<name>.svg`).
- Keep scenes short (2 to 4 s) and act out what the option does. Commit the generated files along with the script, and list new ones in `turtle.gresource.xml`.
- Needs Python with librsvg (gi `Rsvg`), pycairo and ffmpeg (VP9) on the host. No shell is involved.

## Seeing a page for real

Settings builds and runs in the VMs ([vm-pool](../testing/vm-pool.md#turtle-settings-in-the-vms)). `./turtle vm test settingsPages` photographs every Turtle page and subpage (and fails on GTK/Adwaita warnings). For a new check, write a test like `tests/shell/settingsLaunchers.js` (`TURTLE_SETTINGS_APP=1 GSETTINGS_BACKEND=keyfile` in `tests.list`, scope `vm`) that starts `$TURTLE_SETTINGS_PREFIX/bin/gnome-control-center <panel> [args]` from the test shell, takes screenshots and drives it with a virtual keyboard.

- Start it with `XDG_DATA_DIRS` and `GSETTINGS_SCHEMA_DIR` led by the prefix's `share` (and a copy of `data/turtle-keybindings` for the Keyboard panel), `XDG_CURRENT_DESKTOP=GNOME`, without `G_DEBUG` (its own warnings would abort it), and with `GTK_IM_MODULE=simple`: through the session's ibus, virtual key presses get lost.
- Open the page straight from the command line (`keyboard shortcuts turtle-launchers add APP-ID`) rather than clicking to it: the test can't see where GTK widgets are.
- Scroll with the pointer over the page's empty margin: over a row, wheel steps move its slider (and change the setting).
- Expanders open with their title's mnemonic (Alt+letter) only when no other visible widget shares the letter; otherwise it only focuses.
- Keys: Tab follows the dialog's focus chain (look at a screenshot after each key the first time), mnemonics (`_Add`, `_New Window`) are the surest. Don't type into GTK popovers (a combo row's list): keys there were unreliable.
- `GSETTINGS_BACKEND=keyfile` makes Settings and the shell see each other's changes (a second or so).

On the laptop: put a throwaway test in `tests/shell/` that starts the freshly built `gnome-control-center <panel>` (from `_work/stage/<newest>/opt/turtle-shell/current`, with a keyfile GSettings backend in a temporary folder), and moves a virtual pointer to hover, scroll and click. Then `./turtle laptop sync`, delete the file locally at once, run `./turtle laptop test <name>`, copy the shots, and sync again so it is gone from the laptop too. Never commit it.

- Move the new virtual pointer a few times and wait about 300 ms before scrolling, or the first scrolls are lost.
- Clicks on a subpage's back button didn't register; start Settings again to see another part. A second start joins the running Settings, so the old window may stay open behind the new one.
