/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: tinting GTK4/libadwaita apps (js/ui/turtle/appTint.js,
// settingsPortal.js):
//  - writes ~/.config/gtk-4.0/turtle-colors.css with the exact accent and
//    tinted surfaces, and adds one @import line to the top of gtk.css,
//    keeping the user's own CSS;
//  - a real libadwaita window draws the tinted window color, in light and
//    dark, and picks up a rewritten file when its CSS is re-parsed (here a
//    color scheme change; in a session, the portal reduced-motion pulse);
//  - Turtle's portal Settings backend answers the exact accent (NotFound for
//    everything else, so GNOME's backend answers those), and sends the
//    reduced-motion pulse (opposite, then the real value) after each
//    rewrite, without changing the saved setting; no pulse when nothing
//    changed;
//  - GNOME's accent setting is set to the nearest of its 9 accents, and the
//    shell's own theme accent is the exact one;
//  - while Files runs (faked here; the real app in turtleAppTintFiles), each
//    rewrite also flips the saved reduced-motion setting and back, with the
//    user's value in the restore file during the flip; an unfinished flip
//    (restore file left behind) is put back;
//  - turning it off blanks the file (the window goes back to stock),
//    removes the @import line and hands the accent back (portal and shell).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as AppTint from 'resource:///org/gnome/shell/ui/turtle/appTint.js';
import * as DynamicColors from 'resource:///org/gnome/shell/ui/turtle/dynamicColors.js';
import {
    buildAppPalette,
    hexFromArgb,
    nearestGnomeAccent,
} from 'resource:///org/gnome/shell/ui/turtle/materialColor.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const TITLE = 'AppTint-Test';
const BUS_NAME = 'org.freedesktop.impl.portal.desktop.turtle';
const OBJECT_PATH = '/org/freedesktop/portal/desktop';
const IMPL_IFACE = 'org.freedesktop.impl.portal.Settings';
const STOCK_DARK_WINDOW = '#222226';
// St's accent presets (src/st/st-theme-context.c), as libadwaita's.
const GNOME_ACCENTS = {
    blue: '#3584e4', teal: '#2190a4', green: '#3a944a', yellow: '#c88800', orange: '#ed5b00',
    red: '#e62d42', pink: '#d56199', purple: '#9141ac', slate: '#6f8396',
};

function shellAccent() {
    const [color] = St.ThemeContext.get_for_stage(global.stage).get_accent_color();
    return color;
}

// A libadwaita window with nothing but its window background, driven over
// stdin: "dark"/"light" force the color scheme, which makes GTK re-parse
// the user CSS (and re-read turtle-colors.css from disk).
const CLIENT = `
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
const app = new Adw.Application({application_id: 'org.turtle.AppTintTestClient',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const sm = Adw.StyleManager.get_default();
    sm.color_scheme = Adw.ColorScheme.FORCE_LIGHT;
    const win = new Adw.ApplicationWindow({application: app, title: '${TITLE}',
        default_width: 400, default_height: 300});
    win.set_content(new Gtk.Label({label: 'Turtle'}));
    const stdin = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0})});
    const read = () => stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        const [line] = s.read_line_finish_utf8(res);
        if (line === null) {
            app.quit();
            return;
        }
        sm.color_scheme = line === 'dark' ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            print('ok ' + line + ' dark=' + sm.dark);
            return GLib.SOURCE_REMOVE;
        });
        read();
    });
    read();
    win.present();
    print('ready');
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleAppTint', {
    shotPrefix: 'tapptint',
});

function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function close(color, hex, tolerance = 3) {
    const [r, g, b] = hexToRgb(hex);
    return Math.abs(color.red - r) <= tolerance &&
        Math.abs(color.green - g) <= tolerance &&
        Math.abs(color.blue - b) <= tolerance;
}

const colorStr = c => `rgb(${c.red}, ${c.green}, ${c.blue})`;

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

function loadText(file) {
    try {
        const [, bytes] = file.load_contents(null);
        return new TextDecoder().decode(bytes);
    } catch {
        return null;
    }
}

function callPortal(method, args) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(BUS_NAME, OBJECT_PATH, IMPL_IFACE, method, args,
            null, Gio.DBusCallFlags.NO_AUTO_START, 2000, null, (conn, res) => {
                try {
                    resolve(conn.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}

async function readPortal(namespace, key) {
    try {
        const [value] = (await callPortal('Read', new GLib.Variant('(ss)', [namespace, key]))).deepUnpack();
        return value.deepUnpack();
    } catch (e) {
        return {error: Gio.DBusError.get_remote_error(e) ?? e.message};
    }
}

export async function run() {
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    Scripting.disableHelperAutoExit();

    const tint = AppTint.getManager();
    const colors = DynamicColors.getManager();
    check(!!tint && !!colors, 'app tinting runs');

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    check(settings.get_boolean('apps') && settings.get_boolean('enabled'), 'on by default');

    const dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-4.0']);
    const gtkCss = Gio.File.new_for_path(GLib.build_filenamev([dir, 'gtk.css']));
    const colorsCss = tint.colorsFile;
    const userCss = '/* my own CSS */\nlabel { letter-spacing: 1px; }\n';

    const palette = () => buildAppPalette(colors.activeSeed, {intensity: settings.get_string('intensity')});

    // Pulses: our backend's reduced-motion signals.
    const pulses = [];
    const signalId = Gio.DBus.session.signal_subscribe(null, IMPL_IFACE, 'SettingChanged',
        OBJECT_PATH, null, Gio.DBusSignalFlags.NONE,
        (_c, _sender, _path, _iface, _signal, params) => {
            const [ns, key, value] = params.deepUnpack();
            if (ns === 'org.freedesktop.appearance' && key === 'reduced-motion')
                pulses.push(value.deepUnpack());
        });

    let proc = null;
    try {
        // --- 1. GNOME preset + Tint Surfaces off: nothing in gtk.css, user's CSS kept
        settings.set_boolean('enabled', false);
        settings.set_string('color-source', 'gnome');
        await tint.flush();
        check(!(loadText(gtkCss) ?? '').includes('turtle-colors.css'), 'off: no @import in gtk.css');
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(gtkCss.get_path(), userCss);

        // --- 1b. Accent-only mode (custom color, Tint Surfaces off) ---------
        settings.set_string('color-source', 'custom');
        settings.set_int('custom-hue', 30);
        settings.set_string('intensity', 'soft');
        settings.set_boolean('app-css', true);
        await tint.flush();

        let p = palette();
        let css = loadText(colorsCss) ?? '';
        check(css.includes(`--accent-bg-color: ${hexFromArgb(p.accent)};`) &&
            !css.includes('--window-bg-color:'),
        `accent-only: turtle-colors.css sets exact accent ${hexFromArgb(p.accent)} without surface tint`);

        // --- 1c. Full mode (Tint Surfaces on, Shell & Apps) -----------------
        settings.set_boolean('enabled', true);
        settings.set_boolean('apps', true);
        await tint.flush();

        p = palette();
        css = loadText(colorsCss) ?? '';
        check(loadText(gtkCss) === `${AppTint.IMPORT_LINE}\n${userCss}`,
            'on: gtk.css starts with the @import and keeps the user\'s CSS');
        check(css.includes(`--accent-bg-color: ${hexFromArgb(p.accent)};`) &&
            css.includes(`@define-color accent_bg_color ${hexFromArgb(p.accent)};`),
        `turtle-colors.css has the exact accent ${hexFromArgb(p.accent)}`);
        check(css.includes(`--window-bg-color: ${hexFromArgb(p.light['window-bg-color'])};`) &&
            css.includes(`--window-bg-color: ${hexFromArgb(p.dark['window-bg-color'])};`),
        'turtle-colors.css has light and dark window colors');
        check(css.includes('(prefers-color-scheme: dark) and (not (prefers-contrast: more))'),
            'turtle-colors.css skips high contrast');

        // --- 2. Portal backend and GNOME accent ----------------------------
        const accentRgb = hexToRgb(hexFromArgb(p.accent)).map(v => v / 255);
        let read = await readPortal('org.freedesktop.appearance', 'accent-color');
        check(Array.isArray(read) && read.every((v, i) => Math.abs(v - accentRgb[i]) < 1e-6),
            `portal backend: exact accent (${JSON.stringify(read)})`);
        read = await readPortal('org.freedesktop.appearance', 'color-scheme');
        check(read.error === 'org.freedesktop.portal.Error.NotFound',
            `portal backend: NotFound for other keys (${JSON.stringify(read)})`);
        check(iface.get_string('accent-color') === nearestGnomeAccent(p.accent),
            `GNOME accent is the nearest one (${iface.get_string('accent-color')})`);
        check(close(shellAccent(), hexFromArgb(p.accent), 0),
            `shell accent is the exact one ${hexFromArgb(p.accent)} (${colorStr(shellAccent())})`);

        // --- 3. A real libadwaita window draws the colors ------------------
        const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-app-tint-client.js']);
        GLib.file_set_contents(scriptPath, CLIENT);
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDIN_PIPE,
        });
        launcher.setenv('GSK_RENDERER', 'cairo', true);
        launcher.setenv('GTK_A11Y', 'none', true);
        // Settings come from the test, not a portal (none in the test bus).
        launcher.setenv('GDK_DEBUG', 'no-portals', true);
        launcher.setenv('ADW_DISABLE_PORTAL', '1', true);
        const client = Meta.WaylandClient.new_subprocess(global.context, launcher,
            ['gjs', '-m', scriptPath]);
        proc = client.get_subprocess();
        const lines = [];
        const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
        const readLine = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
            let line = null;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch {}
            if (line === null)
                return;
            console.log(`turtleAppTint client: ${line}`);
            lines.push(line);
            readLine();
        });
        readLine();
        const send = async cmd => {
            const n = lines.length;
            proc.get_stdin_pipe().write_all(new TextEncoder().encode(`${cmd}\n`), null);
            await waitFor(() => lines.slice(n).some(l => l.startsWith(`ok ${cmd}`)), `client: ${cmd}`);
            await settle(200);
        };

        const find = () => global.display.list_all_windows().find(w => w.get_title() === TITLE);
        await waitFor(() => lines.includes('ready') && find()?.get_compositor_private()?.visible,
            'the libadwaita window maps', 15000);
        if (Main.overview.visible) {
            Main.overview.hide();
            await waitFor(() => !Main.overview.visible, 'overview hides');
        }
        await settle(500);
        const sample = async () => {
            const r = find().get_frame_rect();
            return pickColor(r.x + 40, r.y + r.height - 40);
        };

        let c = await sample();
        await screenshot('light');
        check(close(c, hexFromArgb(p.light['window-bg-color'])),
            `light window is tinted ${hexFromArgb(p.light['window-bg-color'])} (${colorStr(c)})`);
        await send('dark');
        c = await sample();
        await screenshot('dark');
        check(close(c, hexFromArgb(p.dark['window-bg-color'])),
            `dark window is tinted ${hexFromArgb(p.dark['window-bg-color'])} (${colorStr(c)})`);

        // --- 4. A new hue: rewritten file, one pulse, re-read on re-parse --
        const a11yBefore = a11y.get_string('reduced-motion');
        pulses.length = 0;
        settings.set_int('custom-hue', 200);
        await tint.flush();
        p = palette();
        await waitFor(() => pulses.length >= 2, 'reduced-motion pulse');
        const real = a11yBefore === 'reduce' ? 1 : 0;
        check(pulses.length === 2 && pulses[0] === 1 - real && pulses[1] === real,
            `pulse: opposite then the real value (${JSON.stringify(pulses)})`);
        check(a11y.get_string('reduced-motion') === a11yBefore, 'pulse: saved setting unchanged');
        read = await readPortal('org.freedesktop.appearance', 'accent-color');
        check(close({red: read[0] * 255, green: read[1] * 255, blue: read[2] * 255}, hexFromArgb(p.accent), 1),
            `portal backend: new accent ${hexFromArgb(p.accent)}`);
        await send('light');
        c = await sample();
        await screenshot('new-hue');
        check(close(c, hexFromArgb(p.light['window-bg-color'])),
            `re-parsed window has the new color ${hexFromArgb(p.light['window-bg-color'])} (${colorStr(c)})`);

        check(close(shellAccent(), hexFromArgb(p.accent), 0),
            `shell accent follows the new hue ${hexFromArgb(p.accent)} (${colorStr(shellAccent())})`);

        // --- 4b. Files running: the saved setting flips and comes back -----
        const restorePath = AppTint.reducedMotionRestorePath();
        const saved = a11y.get_string('reduced-motion');
        const flipped = saved === 'reduce' ? 'no-preference' : 'reduce';
        const seen = [];
        let restoreDuringFlip = null;
        const a11yId = a11y.connect('changed::reduced-motion', () => {
            const v = a11y.get_string('reduced-motion');
            seen.push(v);
            if (v === flipped)
                restoreDuringFlip = loadText(Gio.File.new_for_path(restorePath));
        });
        tint._filesRunning = true;
        settings.set_int('custom-hue', 120);
        await tint.flush();
        tint._filesRunning = false;
        await settle(200);
        a11y.disconnect(a11yId);
        check(JSON.stringify(seen) === JSON.stringify([flipped, saved]),
            `Files running: saved reduced-motion flipped and back (${JSON.stringify(seen)})`);
        check(restoreDuringFlip === saved, `the user's value waits in the restore file mid-flip (${restoreDuringFlip})`);
        check(a11y.get_string('reduced-motion') === saved && !GLib.file_test(restorePath, GLib.FileTest.EXISTS),
            'after the flip: user\'s value, no restore file');

        // An unfinished flip (shell stopped mid-flip) is put back.
        GLib.mkdir_with_parents(GLib.path_get_dirname(restorePath), 0o755);
        GLib.file_set_contents(restorePath, saved);
        a11y.set_string('reduced-motion', flipped);
        tint._recoverReducedMotion();
        check(a11y.get_string('reduced-motion') === saved && !GLib.file_test(restorePath, GLib.FileTest.EXISTS),
            `unfinished flip put back to ${saved}`);

        // --- 5. Same colors: no rewrite, no pulse ---------------------------
        pulses.length = 0;
        settings.set_int('dock-tone', settings.get_int('dock-tone') === 14 ? 15 : 14);
        await tint.flush();
        await settle(300);
        check(pulses.length === 0, 'no pulse when the app colors did not change');

        // --- 6. GNOME preset with surfaces on: surfaces-only CSS, native GNOME accent
        settings.set_string('color-source', 'gnome');
        iface.set_string('accent-color', 'purple');
        await tint.flush();
        const gnomeCss = loadText(colorsCss) ?? '';
        check(!gnomeCss.includes('--accent-bg-color:') && gnomeCss.includes('--window-bg-color:'),
            'gnome preset + apps: turtle-colors.css tints surfaces without overriding GNOME accent');
        read = await readPortal('org.freedesktop.appearance', 'accent-color');
        check(read.error === 'org.freedesktop.portal.Error.NotFound',
            `gnome preset: portal backend hands accent back (${JSON.stringify(read)})`);
        check(close(shellAccent(), GNOME_ACCENTS.purple, 0),
            `gnome preset: shell accent is GNOME purple (${colorStr(shellAccent())})`);

        // --- 7. GTK 4 stylesheet override off: gtk.css clean, stock window, custom shell accent kept
        settings.set_string('color-source', 'custom');
        settings.set_int('custom-hue', 120);
        settings.set_boolean('app-css', false);
        await tint.flush();
        p = palette();
        check(!(loadText(colorsCss) ?? '').includes('--window-bg-color'), 'app-css off: turtle-colors.css is blank');
        check(loadText(gtkCss) === userCss, 'app-css off: @import removed, the user\'s CSS kept');
        check(close(shellAccent(), hexFromArgb(p.accent), 0),
            `app-css off: shell accent still uses exact custom color ${hexFromArgb(p.accent)} (${colorStr(shellAccent())})`);
        await send('dark');
        c = await sample();
        check(close(c, STOCK_DARK_WINDOW), `app-css off: stock dark window (${colorStr(c)})`);

        // --- 8. GNOME preset + surfaces off: shell accent back to GNOME's ---
        settings.set_string('color-source', 'gnome');
        settings.set_boolean('enabled', false);
        await tint.flush();
        read = await readPortal('org.freedesktop.appearance', 'accent-color');
        check(read.error === 'org.freedesktop.portal.Error.NotFound',
            `off: portal backend hands the accent back (${JSON.stringify(read)})`);
        check(close(shellAccent(), GNOME_ACCENTS[iface.get_string('accent-color')], 0),
            `off: shell accent is GNOME's ${iface.get_string('accent-color')} again (${colorStr(shellAccent())})`);
    } finally {
        Gio.DBus.session.signal_unsubscribe(signalId);
        proc?.force_exit();
        for (const key of ['enabled', 'apps', 'app-css', 'color-source', 'custom-hue', 'intensity', 'dock-tone'])
            settings.reset(key);
        iface.reset('accent-color');
        await tint.flush();
        try {
            gtkCss.delete(null);
        } catch {}
    }
}
