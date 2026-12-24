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
//  - Files (Nautilus) ignores that pulse: it is also GNOME's file chooser, and
//    the helper library for that (libgxdp) ties GTK's reduced-motion to the
//    saved GNOME setting instead of the portal. While Files runs, Turtle also
//    flips the saved setting (org.gnome.desktop.a11y.interface
//    reduced-motion) for FLIP_MS and back. The user's value is written to
//    $XDG_STATE_HOME/turtle-shell/reduced-motion-restore first; if the shell
//    stops mid-flip, the next start and the session's cleanup script put it
//    back.
//  - Accent: the portal also gives apps the exact accent (Firefox uses it;
//    libadwaita rounds it to its 9 accents), the shell's own theme uses the
//    exact accent too (St.ThemeContext accent override), and GNOME's accent
//    setting is set to the nearest of the 9 (for apps when Turtle's backend
//    isn't running).
//  - Flatpak apps see the file only with read access to xdg-config/gtk-4.0
//    (a switch in Turtle Settings). Snap apps can't; they stay untinted.
//
// Turning it off blanks turtle-colors.css (open apps reload to stock) and
// removes the @import line. The session's cleanup script also blanks the
// file at logout, so a stock GNOME session on the same account stays stock.

import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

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
const A11Y_SCHEMA = 'org.gnome.desktop.a11y.interface';

// Files, which reads reduced-motion from the saved setting (see above).
const FILES_BUS_NAME = 'org.gnome.Nautilus';
// How long the saved reduced-motion setting stays flipped: long enough for
// Files to read the flipped value before it changes back.
const FLIP_MS = 300;
const REDUCED_MOTION_VALUES = ['no-preference', 'reduce'];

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

/** @returns {string} where the user's reduced-motion value waits mid-flip */
export function reducedMotionRestorePath() {
    return GLib.build_filenamev([GLib.get_user_state_dir(), 'turtle-shell', 'reduced-motion-restore']);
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
 * @param {object} [options]
 * @param {boolean} [options.accent=true] - include --accent-bg-color
 * @param {boolean} [options.surfaces=true] - include tinted surface variables
 * @returns {string} the contents of turtle-colors.css
 */
export function cssForPalette(palette, options = {}) {
    const includeAccent = options.accent ?? true;
    const includeSurfaces = options.surfaces ?? true;
    const block = (scheme, colors) => {
        const all = {};
        if (includeAccent)
            all['accent-bg-color'] = palette.accent;
        if (includeSurfaces)
            Object.assign(all, colors);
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
        '/* Turtle Shell app colors (Settings > Appearance).',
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

async function loadBytes(file) {
    try {
        const [bytes] = await file.load_contents_async(null);
        return bytes;
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw e;
    }
}

async function loadText(file) {
    const bytes = await loadBytes(file);
    return bytes && new TextDecoder().decode(bytes);
}

function saveText(file, text) {
    return saveBytes(file, new TextEncoder().encode(text));
}

async function saveBytes(file, bytes) {
    try {
        file.get_parent().make_directory_with_parents(null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
    // Written to a temporary file and renamed: apps never read half a file.
    await file.replace_contents_bytes_async(new GLib.Bytes(bytes),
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

        this._a11ySettings = new Gio.Settings({schema_id: A11Y_SCHEMA});
        this._restoreFile = Gio.File.new_for_path(reducedMotionRestorePath());

        this._writeId = 0;
        this._writing = null;
        this._dirty = false;
        this._flipId = 0;
        this._flipSaved = null;
        this._flipResolve = null;

        this._recoverReducedMotion();

        this._filesRunning = false;
        this._filesWatchId = Gio.bus_watch_name_on_connection(Gio.DBus.session,
            FILES_BUS_NAME, Gio.BusNameWatcherFlags.NONE,
            () => (this._filesRunning = true),
            () => (this._filesRunning = false));

        this._colors?.connectObject('changed', () => this._queueWrite(), this);
        this._settings.connectObject('changed::apps', () => this._queueWrite(), this);
        if (this._settings.settings_schema.has_key('app-css'))
            this._settings.connectObject('changed::app-css', () => this._queueWrite(), this);

        // Right away at startup: apps opened now already get the colors.
        this._write();
    }

    /** @returns {boolean} whether the active color needs an exact non-GNOME accent */
    get usesCustomAccent() {
        return !!this._colors && this._settings.get_string('color-source') !== 'gnome';
    }

    /** @returns {boolean} whether GTK 4 / libadwaita app surfaces are tinted */
    get tintsAppSurfaces() {
        return !!this._colors &&
            this._settings.get_boolean('enabled') &&
            this._settings.get_boolean('apps');
    }

    /** @returns {boolean} whether managing turtle-colors.css is enabled */
    get appCssEnabled() {
        if (!this._settings.settings_schema.has_key('app-css'))
            return true;
        return this._settings.get_boolean('app-css');
    }

    /** @returns {boolean} whether turtle-colors.css is actively providing colors */
    get active() {
        return this.appCssEnabled && (this.usesCustomAccent || this.tintsAppSurfaces);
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
        const customAccent = this.usesCustomAccent;
        const tintSurfaces = this.tintsAppSurfaces;
        const appCss = this.appCssEnabled;
        const writeAccent = appCss && customAccent;
        const writeSurfaces = appCss && tintSurfaces;
        const writeAny = writeAccent || writeSurfaces;
        let css = BLANK_CSS;

        const palette = (customAccent || writeAny)
            ? buildAppPalette(this._colors.activeSeed, {
                intensity: this._colors.enabled ? this._colors.effectiveIntensity : 'soft',
            })
            : null;

        if (customAccent && palette) {
            this._portal.setAccent(rgbFromArgb(palette.accent));
            this._setShellAccent(palette.accent);

            const accent = nearestGnomeAccent(palette.accent);
            if (this._interfaceSettings.get_string('accent-color') !== accent)
                this._interfaceSettings.set_string('accent-color', accent);
        } else {
            this._portal.setAccent(null);
            this._setShellAccent(null);
        }

        if (writeAny && palette)
            css = cssForPalette(palette, {accent: writeAccent, surfaces: writeSurfaces});

        const old = await loadText(this._colorsFile);
        // Nothing to undo: never create files while off.
        if (!writeAny && old === null)
            return;

        if (writeAny)
            await this._setImport(true);
        if (old !== css) {
            await saveText(this._colorsFile, css);
            this._portal.pulseReducedMotion();
            if (this._filesRunning)
                await this._flipReducedMotion();
        }
        if (!writeAny)
            await this._setImport(false);
    }

    /** @param {number|null} argb - the exact accent, or null for GNOME's */
    _setShellAccent(argb) {
        const color = argb === null ? null : new Cogl.Color({
            red: redFromArgb(argb),
            green: greenFromArgb(argb),
            blue: blueFromArgb(argb),
            alpha: 255,
        });
        St.ThemeContext.get_for_stage(global.stage).set_accent_color_override(color);
    }

    // Flips the saved reduced-motion setting and back, so Files re-reads its
    // CSS (see the top of this file).
    async _flipReducedMotion() {
        const saved = this._a11ySettings.get_string('reduced-motion');
        if (!REDUCED_MOTION_VALUES.includes(saved))
            return;
        try {
            // Written before the flip: the way back if the shell stops mid-flip.
            await saveText(this._restoreFile, saved);
        } catch (e) {
            logError(e, 'turtle-app-tint: not refreshing Files');
            return;
        }

        this._flipSaved = saved;
        this._a11ySettings.set_string('reduced-motion',
            saved === 'reduce' ? 'no-preference' : 'reduce');
        await new Promise(resolve => {
            this._flipId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FLIP_MS, () => {
                this._flipId = 0;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._flipResolve = resolve;
        });
        this._endFlip();
    }

    _endFlip() {
        if (this._flipId) {
            GLib.source_remove(this._flipId);
            this._flipId = 0;
            this._flipResolve?.();
        }
        this._flipResolve = null;
        if (this._flipSaved === null)
            return;
        this._putBackReducedMotion(this._flipSaved);
        this._flipSaved = null;
    }

    _putBackReducedMotion(saved) {
        if (this._a11ySettings.get_string('reduced-motion') !== saved)
            this._a11ySettings.set_string('reduced-motion', saved);
        // Saved for sure before the way back is removed.
        Gio.Settings.sync();
        try {
            this._restoreFile.delete(null);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                logError(e, 'turtle-app-tint: could not remove the reduced-motion restore file');
        }
    }

    // A flip the shell didn't finish (it crashed or was killed): put the
    // user's setting back.
    _recoverReducedMotion() {
        let saved;
        try {
            const [, bytes] = this._restoreFile.load_contents(null);
            saved = new TextDecoder().decode(bytes).trim();
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                logError(e, 'turtle-app-tint: could not read the reduced-motion restore file');
            return;
        }
        if (REDUCED_MOTION_VALUES.includes(saved)) {
            console.log(`turtle-app-tint: putting reduced-motion back to ${saved} after an unfinished refresh`);
            this._putBackReducedMotion(saved);
        } else {
            this._putBackReducedMotion(this._a11ySettings.get_string('reduced-motion'));
        }
    }

    async _setImport(wanted) {
        const file = await resolveLink(this._gtkCssFile);
        // One character per byte: the user's file goes back as it was,
        // whatever its encoding.
        const bytes = await loadBytes(file);
        const text = bytes && Array.from(bytes, b => String.fromCharCode(b)).join('');
        const save = t => saveBytes(file, Uint8Array.from(t, c => c.charCodeAt(0)));
        const has = text !== null && IMPORT_RE.test(text);
        if (has === wanted)
            return;

        if (wanted) {
            // @import rules must come before any other rule.
            await save(`${IMPORT_LINE}\n${text ?? ''}`);
            return;
        }

        const rest = text.replace(IMPORT_RE, '');
        if (rest.trim() === '')
            await file.delete_async(GLib.PRIORITY_DEFAULT, null);
        else
            await save(rest);
    }

    destroy() {
        if (this._writeId) {
            GLib.source_remove(this._writeId);
            this._writeId = 0;
        }
        this._endFlip();
        if (this._filesWatchId) {
            Gio.bus_unwatch_name(this._filesWatchId);
            this._filesWatchId = 0;
        }
        this._colors?.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._setShellAccent(null);
        this._portal.destroy();
        manager = null;
    }
}
