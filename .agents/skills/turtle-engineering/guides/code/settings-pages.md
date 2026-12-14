# Turtle Settings pages

Turtle's own pages live in `turtle-settings/panels/turtle/`: a Blueprint file and a C file per page (`cc-turtle-windows-panel.*` is Window Management), with pictures and icons in `turtle.gresource.xml`. Settled layout and wording are in [redesign-spec](../../../turtle-design/guides/redesign-spec.md) ("Settings pages").

## Building blocks

- **Picture rows:** `CcIllustratedRow` (upstream, one setting with a picture) and `CcTurtleChoiceRow` (Turtle's, a row of picture choices; the picked one gets the accent background, no radio buttons). Add choices in C with `cc_turtle_choice_row_add_option()`.
- **Development settings** go on a subpage behind an "Advanced"/"… Look" row, in a group that says they may change or go away. `cc_turtle_add_percent_scale()` (`cc-turtle-pip-page.c`) makes a 0..1 slider shown as a percentage.
- **Hide what the shell can't do:** Settings can run against an older Turtle Shell, so check a key exists (`has_key()`) before showing its row.

## Pictures (illustrations)

Pictures look like the Mouse & Touchpad page's: one-color line drawings tinted with the accent color, as short loops that play while the pointer is over them.

- `assets/make-illustrations.py` draws them all. Each scene is a small Python function of time (0..1, looping) that returns layers: windows, a pointer, click ripples. Run it with names to redo just those, or with `--preview <dir>` for still frames to look at before encoding.
- The result is a white-on-black WebM (a brightness mask; `CcMaskPaintable` paints the white parts in the accent color), drawn at twice the size and named `…@2x.webm` so it stays sharp on scaled screens.
- A window in front hides what is behind it by cutting it out, not by painting over it (there is only one color).
- A setting with nothing to act out gets a still SVG instead (the script writes `<name>.svg`).
- Keep scenes short (2 to 4 s) and act out what the option does. Commit the generated files along with the script, and list new ones in `turtle.gresource.xml`.
- Needs Python with librsvg (gi `Rsvg`), pycairo and ffmpeg (VP9) on the host. No shell is involved.

## Seeing a page for real

Settings builds and runs in the VMs ([vm-pool](../testing/vm-pool.md#turtle-settings-in-the-vms)): write a test like `tests/shell/settingsLaunchers.js` (`TURTLE_SETTINGS_APP=1 GSETTINGS_BACKEND=keyfile` in `tests.list`, scope `vm`) that starts `$TURTLE_SETTINGS_PREFIX/bin/gnome-control-center <panel> [args]` from the test shell, takes screenshots and drives it with a virtual keyboard.

- Start it with `XDG_DATA_DIRS` and `GSETTINGS_SCHEMA_DIR` led by the prefix's `share` (and a copy of `data/turtle-keybindings` for the Keyboard panel), `XDG_CURRENT_DESKTOP=GNOME`, without `G_DEBUG` (its own warnings would abort it), and with `GTK_IM_MODULE=simple`: through the session's ibus, virtual key presses get lost.
- Open the page straight from the command line (`keyboard shortcuts turtle-launchers add APP-ID`) rather than clicking to it: the test can't see where GTK widgets are.
- Keys: Tab follows the dialog's focus chain (look at a screenshot after each key the first time), mnemonics (`_Add`, `_New Window`) are the surest. Don't type into GTK popovers (a combo row's list): keys there were unreliable.
- `GSETTINGS_BACKEND=keyfile` makes Settings and the shell see each other's changes (a second or so).

On the laptop: put a throwaway test in `tests/shell/` that starts the freshly built `gnome-control-center <panel>` (from `_work/stage/<newest>/opt/turtle-shell/current`, with a keyfile GSettings backend in a temporary folder), and moves a virtual pointer to hover, scroll and click. Then `./turtle laptop sync`, delete the file locally at once, run `./turtle laptop test <name>`, copy the shots, and sync again so it is gone from the laptop too. Never commit it.

- Move the new virtual pointer a few times and wait about 300 ms before scrolling, or the first scrolls are lost.
- Clicks on a subpage's back button didn't register; start Settings again to see another part. A second start joins the running Settings, so the old window may stay open behind the new one.
