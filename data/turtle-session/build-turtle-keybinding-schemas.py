#!/usr/bin/env python3
"""Generate Turtle-relocated keybinding GSettings schemas.

Relocates GNOME Shell and Mutter keybinding schemas into
/org/gnome/shell/turtle/keybindings/ so Turtle Shell, stock Mutter, and Turtle
Settings read and write a separate set of shell/window-manager shortcuts from
stock GNOME.

Note: org.gnome.settings-daemon.plugins.media-keys is intentionally NOT
relocated because stock gsd-media-keys passes a hardcoded path
(/org/gnome/settings-daemon/plugins/media-keys/) to g_settings_new_with_path()
in migrate_keybinding_settings(), which aborts if the schema specifies a
different path.
"""

import argparse
import pathlib
import sys
import xml.etree.ElementTree as ET

# (source xml filename, schema id, target dconf path, default overrides)
# Defaults reflect the Turtle Shell keymap (copied from the turtle session on
# the test device). org.gnome.settings-daemon.plugins.media-keys keeps its
# stock dconf path because gsd-media-keys hardcodes it, while overriding only
# its session-scoped defaults.
RELOCATIONS = [
    (
        'org.gnome.desktop.wm.keybindings.gschema.xml',
        'org.gnome.desktop.wm.keybindings',
        '/org/gnome/shell/turtle/keybindings/wm/',
        {
            # Super+Space is reserved for Spotlight in Turtle Shell.
            'switch-input-source': "['<Primary><Super>space', 'XF86Keyboard']",
            'switch-input-source-backward': "['<Primary><Shift><Super>space', '<Shift>XF86Keyboard']",
            # Windows & app switching
            'close': "['<Super>w']",
            'toggle-fullscreen': "['<Super>f']",
            'toggle-maximized': '[]',
            'show-desktop': "['<Shift><Super>h']",
            'switch-applications': "['<Super>Tab']",
            'switch-applications-backward': "['<Shift><Super>Tab']",
            'begin-move': '[]',
            'begin-resize': '[]',
            'raise-or-lower': '[]',
            'cycle-group': '[]',
            'cycle-group-backward': '[]',
            'cycle-panels': '[]',
            'cycle-panels-backward': '[]',
            'cycle-windows': '[]',
            'cycle-windows-backward': '[]',
            # Workspaces & monitors
            'switch-to-workspace-left': "['<Alt><Super>Left']",
            'switch-to-workspace-right': "['<Alt><Super>Right']",
            'switch-to-workspace-1': "['<Shift><Alt><Super>Left']",
            'switch-to-workspace-last': "['<Shift><Alt><Super>Right']",
            'move-to-workspace-left': "['<Control><Alt><Super>Left']",
            'move-to-workspace-right': "['<Control><Alt><Super>Right']",
            'move-to-workspace-1': "['<Shift><Control><Alt><Super>Left']",
            'move-to-workspace-last': "['<Shift><Control><Alt><Super>Right']",
            'move-to-monitor-down': "['<Shift><Super>Down']",
            # System
            'panel-run-dialog': "['<Super>slash']",
        },
    ),
    (
        'org.gnome.mutter.gschema.xml',
        'org.gnome.mutter.keybindings',
        '/org/gnome/shell/turtle/keybindings/mutter/',
        {},
    ),
    (
        'org.gnome.mutter.wayland.gschema.xml',
        'org.gnome.mutter.wayland.keybindings',
        '/org/gnome/shell/turtle/keybindings/mutter-wayland/',
        {
            'restore-shortcuts': "['<Shift><Control><Alt><Super>Delete']",
        },
    ),
    (
        'org.gnome.shell.gschema.xml',
        'org.gnome.shell.keybindings',
        '/org/gnome/shell/turtle/keybindings/shell/',
        {
            # Super+V opens the clipboard history in Turtle Shell, so the
            # notification list moves to Super+N (which no longer focuses
            # the active notification).
            'toggle-message-tray': "['<Super>n', '<Super>m']",
            'focus-active-notification': '[]',
            'toggle-application-view': "['<Super>a']",
            # Super alone can be set to open Spotlight instead
            # (super-key-action), so the overview keeps a shortcut.
            'toggle-overview': "['<Alt><Super>space']",
            'show-screenshot-ui': "['<Shift><Super>s']",
            'screenshot': "['Print']",
            'screenshot-window': "['<Super>Print']",
            'show-screen-recording-ui': "['<Shift><Super>r']",
        },
    ),
    (
        'org.gnome.settings-daemon.plugins.media-keys.gschema.xml',
        'org.gnome.settings-daemon.plugins.media-keys',
        '/org/gnome/settings-daemon/plugins/media-keys/',
        {
            # Launchers are Turtle Shell's own (org.gnome.shell.turtle
            # launchers, js/ui/turtle/launchers.js, which has Super+C,
            # Super+E and these keys): gsd-media-keys' are off.
            'calculator': '[]',
            'home': '[]',
            'www': '[]',
            'email': '[]',
            'control-center': '[]',
            'calculator-static': '[]',
            'home-static': '[]',
            'www-static': '[]',
            'email-static': '[]',
            'control-center-static': '[]',
            'logout': "['<Shift><Super>l']",
            'help': '[]',
            'magnifier': '[]',
            'magnifier-zoom-in': '[]',
            'magnifier-zoom-out': '[]',
            'screenreader': '[]',
        },
    ),
]


def relocate_schema(src_path: pathlib.Path, schema_id: str, new_path: str,
                    overrides: dict[str, str], out_path: pathlib.Path,
                    strict: bool = False) -> bool:
    tree = ET.parse(src_path)
    root = tree.getroot()

    target = None
    for schema in root.findall('schema'):
        if schema.get('id') == schema_id:
            target = schema
            break
    if target is None:
        msg = f'Schema {schema_id!r} not found in {src_path}'
        if strict:
            raise RuntimeError(msg)
        print(f'warning: {msg}', file=sys.stderr)
        return False

    target.set('path', new_path)

    for key_name, default_val in overrides.items():
        key_el = None
        for k in target.findall('key'):
            if k.get('name') == key_name:
                key_el = k
                break
        if key_el is None:
            msg = f'Key {key_name!r} not found in {schema_id}'
            if strict:
                raise RuntimeError(msg)
            print(f'warning: {msg}; skipping override', file=sys.stderr)
            continue
        default_el = key_el.find('default')
        if default_el is None:
            default_el = ET.SubElement(key_el, 'default')
        default_el.text = default_val

    out_root = ET.Element('schemalist')
    if root.get('gettext-domain'):
        out_root.set('gettext-domain', root.get('gettext-domain'))
    out_root.append(target)

    out_tree = ET.ElementTree(out_root)
    ET.indent(out_tree, space='  ')
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_tree.write(out_path, encoding='utf-8', xml_declaration=True)
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--system-schemas', required=True, type=pathlib.Path,
                        help='Directory with installed system *.gschema.xml')
    parser.add_argument('--shell-schema', type=pathlib.Path, default=None,
                        help='Optional path to built org.gnome.shell.gschema.xml')
    parser.add_argument('--out-dir', required=True, type=pathlib.Path,
                        help='Output directory for relocated schema XMLs')
    parser.add_argument('--strict', action='store_true',
                        help='Fail if any source schema or override key is missing')
    args = parser.parse_args()

    for filename, schema_id, new_path, overrides in RELOCATIONS:
        if filename == 'org.gnome.shell.gschema.xml' and args.shell_schema:
            src = args.shell_schema
        else:
            src = args.system_schemas / filename
        if not src.exists():
            msg = f'missing source schema {src}'
            if args.strict:
                print(f'error: {msg}', file=sys.stderr)
                return 1
            print(f'warning: {msg}; skipping {schema_id}', file=sys.stderr)
            continue
        out = args.out_dir / f'turtle-relocated-{schema_id}.gschema.xml'
        relocate_schema(src, schema_id, new_path, overrides, out, strict=args.strict)

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
