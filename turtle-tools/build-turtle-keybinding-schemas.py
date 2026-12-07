#!/usr/bin/env python3
"""Generate Turtle-relocated keybinding GSettings schemas.

Relocates GNOME's keybinding schemas into /org/gnome/shell/turtle/keybindings/
so Turtle Shell, stock Mutter, gsd-media-keys, and Turtle Settings read and
write a completely separate set of keyboard shortcuts from stock GNOME.

Users start with clean Turtle defaults without touching or inheriting their
GNOME shortcuts, and switching between GNOME and Turtle sessions never
clobbers either session's bindings.
"""

import argparse
import pathlib
import sys
import xml.etree.ElementTree as ET

# (source xml filename, schema id, relocated dconf path, default overrides)
RELOCATIONS = [
    (
        'org.gnome.desktop.wm.keybindings.gschema.xml',
        'org.gnome.desktop.wm.keybindings',
        '/org/gnome/shell/turtle/keybindings/wm/',
        {
            # Super+Space is reserved for Spotlight in Turtle Shell.
            'switch-input-source': "['<Primary><Super>space', 'XF86Keyboard']",
            'switch-input-source-backward': "['<Primary><Shift><Super>space', '<Shift>XF86Keyboard']",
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
        {},
    ),
    (
        'org.gnome.shell.gschema.xml',
        'org.gnome.shell.keybindings',
        '/org/gnome/shell/turtle/keybindings/shell/',
        {},
    ),
    (
        'org.gnome.settings-daemon.plugins.media-keys.gschema.xml',
        'org.gnome.settings-daemon.plugins.media-keys',
        '/org/gnome/shell/turtle/keybindings/media-keys/',
        {},
    ),
]


def relocate_schema(src_path: pathlib.Path, schema_id: str, new_path: str,
                    overrides: dict[str, str], out_path: pathlib.Path) -> None:
    tree = ET.parse(src_path)
    root = tree.getroot()

    target = None
    for schema in root.findall('schema'):
        if schema.get('id') == schema_id:
            target = schema
            break
    if target is None:
        raise RuntimeError(f'Schema {schema_id!r} not found in {src_path}')

    target.set('path', new_path)

    for key_name, default_val in overrides.items():
        key_el = None
        for k in target.findall('key'):
            if k.get('name') == key_name:
                key_el = k
                break
        if key_el is None:
            raise RuntimeError(f'Key {key_name!r} not found in {schema_id}')
        default_el = key_el.find('default')
        if default_el is None:
            default_el = ET.SubElement(key_el, 'default')
        default_el.text = default_val

    out_root = ET.Element('schemalist')
    if root.get('gettext-domain'):
        out_root.set('gettext-domain', root.get('gettext-domain'))
    out_root.append(target)

    # Preserve relocatable custom-keybinding schema alongside media-keys.
    if schema_id == 'org.gnome.settings-daemon.plugins.media-keys':
        for schema in root.findall('schema'):
            if schema.get('id') == 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding':
                out_root.append(schema)

    out_tree = ET.ElementTree(out_root)
    ET.indent(out_tree, space='  ')
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_tree.write(out_path, encoding='utf-8', xml_declaration=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--system-schemas', required=True, type=pathlib.Path,
                        help='Directory with installed system *.gschema.xml')
    parser.add_argument('--shell-schema', type=pathlib.Path, default=None,
                        help='Optional path to built org.gnome.shell.gschema.xml')
    parser.add_argument('--out-dir', required=True, type=pathlib.Path,
                        help='Output directory for relocated schema XMLs')
    args = parser.parse_args()

    for filename, schema_id, new_path, overrides in RELOCATIONS:
        if filename == 'org.gnome.shell.gschema.xml' and args.shell_schema:
            src = args.shell_schema
        else:
            src = args.system_schemas / filename
        if not src.exists():
            print(f'error: missing source schema {src}', file=sys.stderr)
            return 1
        out = args.out_dir / f'turtle-relocated-{schema_id}.gschema.xml'
        relocate_schema(src, schema_id, new_path, overrides, out)

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
