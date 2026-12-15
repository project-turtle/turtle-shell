// turtle-shell: tints GTK4/libadwaita apps with the shell's wallpaper colors,
// live (settings org.gnome.shell.turtle.tint: enabled + apps).
//
// How it reaches apps:
//  - Colors: ~/.config/gtk-4.0/turtle-colors.css holds the exact accent and
//    the tinted surface colors as libadwaita CSS variables and named colors,
//    in separate light and dark blocks (skipped under high contrast). Turtle
//    adds one line, @import url("turtle-colors.css"), to the top of the
//    user's gtk.css and keeps the rest of that file as it is.
//  - Live updates: GTK reads gtk.css once, but re-parses it (re-reading every
//    @import from disk) when reduced-motion, contrast or color scheme change.
//    After rewriting the file, Turtle's portal backend (settingsPortal.js)
//    sends a reduced-motion "pulse" through the portal only, so open GTK 4.22+
//    apps reload it within a frame. Older GTK ignores the rules (they are all
//    inside @media blocks it can't parse) and keeps stock colors.
//  - Accent in code and the shell: the portal also gives apps the exact
//    accent (Firefox uses it; libadwaita rounds it to its 9 accents), and
//    GNOME's accent setting is set to the nearest of the 9 (the shell's own
//    accent, and apps when Turtle's backend isn't running).
//  - Flatpak apps see the file only with read access to xdg-config/gtk-4.0
//    (a switch in Turtle Settings). Snap apps can't; they stay untinted.
//
// Turning it off blanks turtle-colors.css (open apps reload to stock) and
// removes the @import line. The session's cleanup script also blanks the
// file at logout, so a stock GNOME session on the same account stays stock.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from '../main.js';
import * as DynamicColors from './dynamicColors.js';
import {SettingsPortal} from './settingsPortal.js';
import {
    blueFromArgb,
    buildAppPalette,
    greenFromArgb,
    hexFromArgb,
    nearestGnomeAccent,
    redFromArgb,
} from './materialColor.js';

const TINT_SCHEMA = 'org.gnome.shell.turtle.tint';
const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';

export const COLORS_FILE_NAME = 'turtle-colors.css';
export const IMPORT_LINE = `@import url("${COLORS_FILE_NAME}");`;
const IMPORT_RE = /^[ \t]*@import\s+url\(\s*["']?turtle-colors\.css["']?\s*\)\s*;[ \t]*\r?\n?/m;

// Written while app tinting is off: open apps that still import it reload to
// stock colors, and no "file not found" warnings.
const BLANK_CSS = '/* Turtle Shell app colors: off. */\n';

// Wallpaper and hue slider changes come in bursts; each rewrite makes every
// open GTK4 app re-read its stylesheet twice.
const WRITE_DELAY_MS = 250;

// libadwaita named colors (old @name syntax) matching the CSS variables, for
// app stylesheets that still use them.
const NAMED_COLORS = {
    'accent-bg-color': 'accent_bg_color',
    'window-bg-color': 'window_bg_color',
    'view-bg-color': 'view_bg_color',
    'headerbar-bg-color': 'headerbar_bg_color',
    'headerbar-backdrop-color': 'headerbar_backdrop_color',
    'sidebar-bg-color': 'sidebar_bg_color',
    'sidebar-backdrop-color': 'sidebar_backdrop_color',
    'secondary-sidebar-bg-color': 'secondary_sidebar_bg_color',
    'secondary-sidebar-backdrop-color': 'secondary_sidebar_backdrop_color',
    'card-bg-color': 'card_bg_color',
    'dialog-bg-color': 'dialog_bg_color',
    'popover-bg-color': 'popover_bg_color',
    'thumbnail-bg-color': 'thumbnail_bg_color',
};

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'delete_async');

let manager = null;

/** @returns {boolean} whether app tinting runs in this session */
export function isEnabled() {
    return !!Main.sessionMode.appTint || GLib.getenv('TURTLE_APP_TINT') === '1';
}

/** @returns {boolean} whether the tint schema has the apps key */
export function isAvailable() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(TINT_SCHEMA, true);
    return !!schema?.has_key('apps');
}

/** @returns {AppTint|null} */
export function getManager() {
    return manager;
}

/** @returns {AppTint} */
export function enable() {
    manager ??= new AppTint();
    return manager;
}

/**
 * @param {object} palette - from buildAppPalette()
 * @returns {string} the contents of turtle-colors.css
 */
export function cssForPalette(palette) {
    const block = (scheme, colors) => {
        const all = {'accent-bg-color': palette.accent, ...colors};
        const named = Object.entries(all)
            .filter(([name]) => NAMED_COLORS[name])
            .map(([name, argb]) => `  @define-color ${NAMED_COLORS[name]} ${hexFromArgb(argb)};`);
        const vars = Object.entries(all)
            .map(([name, argb]) => `    --${name}: ${hexFromArgb(argb)};`);
        return [
            `@media (prefers-color-scheme: ${scheme}) and (not (prefers-contrast: more)) {`,
            ...named,
            '  :root {',
            ...vars,
            '  }',
            '}',
        ].join('\n');
    };

    return [
        '/* Turtle Shell app colors, from the wallpaper (Settings > Appearance).',
        ' * Rewritten by Turtle Shell: changes here are lost. */',
        '',
        block('light', palette.light),
        '',
        block('dark', palette.dark),
        '',
    ].join('\n');
}

function rgbFromArgb(argb) {
    return [redFromArgb(argb), greenFromArgb(argb), blueFromArgb(argb)].map(v => v / 255);
}

async function loadText(file) {
    try {
        const [bytes] = await file.load_contents_async(null);
        return new TextDecoder().decode(bytes);
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw e;
    }
}

async function saveText(file, text) {
    try {
        file.get_parent().make_directory_with_parents(null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
    // Written to a temporary file and renamed: apps never read half a file.
    await file.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(text)),
        null, false, Gio.FileCreateFlags.NONE, null);
}

// A gtk.css that is a symlink (dotfile managers) is edited at its target,
// so the link stays.
async function resolveLink(file) {
    try {
        const info = await file.query_info_async('standard::is-symlink,standard::symlink-target',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
        if (!info.get_is_symlink())
            return file;
        return file.get_parent().resolve_relative_path(info.get_symlink_target());
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return file;
        throw e;
    }
}

class AppTint {
    constructor() {
        const dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-4.0']);
        this._colorsFile = Gio.File.new_for_path(GLib.build_filenamev([dir, COLORS_FILE_NAME]));
        this._gtkCssFile = Gio.File.new_for_path(GLib.build_filenamev([dir, 'gtk.css']));

        this._settings = new Gio.Settings({schema_id: TINT_SCHEMA});
        this._interfaceSettings = new Gio.Settings({schema_id: INTERFACE_SCHEMA});
        this._colors = DynamicColors.enable();
        this._portal = new SettingsPortal();

        this._writeId = 0;
        this._writing = null;
        this._dirty = false;

        this._colors?.connectObject('changed', () => this._queueWrite(), this);
        this._settings.connectObject('changed::apps', () => this._queueWrite(), this);

        // Right away at startup: apps opened now already get the colors.
        this._write();
    }

    /** @returns {boolean} whether apps are being tinted */
    get active() {
        return !!this._colors &&
            this._settings.get_boolean('enabled') &&
            this._settings.get_boolean('apps');
    }

    /** @returns {Gio.File} turtle-colors.css */
    get colorsFile() {
        return this._colorsFile;
    }

    /** @returns {Promise} resolves when pending writes are done (tests) */
    async flush() {
        if (this._writeId) {
            GLib.source_remove(this._writeId);
            this._writeId = 0;
            this._write();
        }
        while (this._writing)
            await this._writing; // eslint-disable-line no-await-in-loop
    }

    _queueWrite() {
        if (this._writeId)
            GLib.source_remove(this._writeId);
        this._writeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WRITE_DELAY_MS, () => {
            this._writeId = 0;
            this._write();
            return GLib.SOURCE_REMOVE;
        });
    }

    // One write at a time; a change during a write runs one more after it.
    _write() {
        if (this._writing) {
            this._dirty = true;
            return;
        }
        this._writing = this._sync()
            .catch(e => logError(e, 'turtle-app-tint: could not update the app colors'))
            .finally(() => {
                this._writing = null;
                if (this._dirty) {
                    this._dirty = false;
                    this._write();
                }
            });
    }

    async _sync() {
        const active = this.active;
        let css = BLANK_CSS;

        if (active) {
            const palette = buildAppPalette(this._colors.activeSeed, {
                intensity: this._settings.get_string('intensity'),
            });
            css = cssForPalette(palette);
            this._portal.setAccent(rgbFromArgb(palette.accent));

            const accent = nearestGnomeAccent(palette.accent);
            if (this._interfaceSettings.get_string('accent-color') !== accent)
                this._interfaceSettings.set_string('accent-color', accent);
        } else {
            this._portal.setAccent(null);
        }

        const old = await loadText(this._colorsFile);
        // Nothing to undo: never create files while off.
        if (!active && old === null)
            return;

        if (active)
            await this._setImport(true);
        if (old !== css) {
            await saveText(this._colorsFile, css);
            this._portal.pulseReducedMotion();
        }
        if (!active)
            await this._setImport(false);
    }

    async _setImport(wanted) {
        const file = await resolveLink(this._gtkCssFile);
        const text = await loadText(file);
        const has = text !== null && IMPORT_RE.test(text);
        if (has === wanted)
            return;

        if (wanted) {
            // @import rules must come before any other rule.
            await saveText(file, `${IMPORT_LINE}\n${text ?? ''}`);
            return;
        }

        const rest = text.replace(IMPORT_RE, '');
        if (rest.trim() === '')
            await file.delete_async(GLib.PRIORITY_DEFAULT, null);
        else
            await saveText(file, rest);
    }

    destroy() {
        if (this._writeId) {
            GLib.source_remove(this._writeId);
            this._writeId = 0;
        }
        this._colors?.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._portal.destroy();
        manager = null;
    }
}
