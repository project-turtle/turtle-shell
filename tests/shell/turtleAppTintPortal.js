/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: app tinting through the real xdg-desktop-portal
// (js/ui/turtle/appTint.js, settingsPortal.js, data/xdg-desktop-portal/):
//  - xdg-desktop-portal finds turtle.portal and turtle-portals.conf through
//    XDG_DATA_DIRS (as in the session, from session-data/), with
//    XDG_CURRENT_DESKTOP=Turtle:GNOME, and stacks Turtle's Settings backend
//    ahead of GNOME's;
//  - it starts while the shell doesn't own the backend's name (as at login)
//    and still uses the backend once the name appears;
//  - a running libadwaita app (using the portal) gets the tinted colors and
//    the exact accent in CSS, and libadwaita's own accent is the nearest of 9;
//  - a new hue reaches the open app live, with no other setting changing
//    (the portal reduced-motion pulse);
//  - after GNOME's backend announces its (rounded) accent, the last accent
//    apps hear is the exact one;
//  - turning it off brings the open app back to stock and the portal accent
//    back to GNOME's.
// Needs xdg-desktop-portal and xdg-desktop-portal-gnome (VM only), and
// GSETTINGS_BACKEND=keyfile so GNOME's backend sees the shell's settings.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as AppTint from 'resource:///org/gnome/shell/ui/turtle/appTint.js';
import * as DynamicColors from 'resource:///org/gnome/shell/ui/turtle/dynamicColors.js';
import {SettingsPortal} from 'resource:///org/gnome/shell/ui/turtle/settingsPortal.js';
import {
    buildAppPalette,
    hexFromArgb,
    nearestGnomeAccent,
} from 'resource:///org/gnome/shell/ui/turtle/materialColor.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const XDP = '/usr/libexec/xdg-desktop-portal';
const XDP_GNOME = '/usr/libexec/xdg-desktop-portal-gnome';
const PORTAL = 'org.freedesktop.portal.Desktop';
const OBJECT_PATH = '/org/freedesktop/portal/desktop';
const BACKEND = 'org.freedesktop.impl.portal.desktop.turtle';

// libadwaita 1.10's accents (src/adw-accent-color.c).
const ADW_ACCENTS = {
    blue: '#3584e4', teal: '#2190a4', green: '#3a944a', yellow: '#c88800', orange: '#ed5b00',
    red: '#e62d42', pink: '#d56199', purple: '#9141ac', slate: '#6f8396',
};

// Reports the colors libadwaita resolves for its window background and
// accent variables, and libadwaita's own accent, whenever they change.
const CLIENT = `
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
const hex = c => '#' + [c.red, c.green, c.blue]
    .map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
const app = new Adw.Application({application_id: 'org.turtle.AppTintPortalTestClient',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const css = new Gtk.CssProvider();
    css.load_from_string('.probe-window { color: var(--window-bg-color); } ' +
        '.probe-accent { color: var(--accent-bg-color); }');
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    const sm = Adw.StyleManager.get_default();
    const win = new Adw.ApplicationWindow({application: app, title: 'AppTint-Portal-Test',
        default_width: 300, default_height: 200});
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    const windowLabel = new Gtk.Label({label: 'window', css_classes: ['probe-window']});
    const accentLabel = new Gtk.Label({label: 'accent', css_classes: ['probe-accent']});
    box.append(windowLabel);
    box.append(accentLabel);
    win.set_content(box);
    win.present();
    Gtk.Settings.get_default().connect('notify::gtk-interface-reduced-motion', s =>
        print('reduced-motion ' + s.gtk_interface_reduced_motion));
    let last = '';
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
        const now = 'colors window=' + hex(windowLabel.get_color()) +
            ' accent=' + hex(accentLabel.get_color()) +
            ' adw=' + hex(sm.get_accent_color_rgba()) + ' dark=' + sm.dark;
        if (now !== last)
            print(now);
        last = now;
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
`;

const {check, waitFor, settle} = createTestHelpers('turtleAppTintPortal', {pollMs: 20});

function spawn(argv, env, onLine) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
    });
    for (const [k, v] of Object.entries(env))
        launcher.setenv(k, v, true);
    const proc = argv.wayland
        ? Meta.WaylandClient.new_subprocess(global.context, launcher, argv.args).get_subprocess()
        : launcher.spawnv(argv.args);
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const read = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line = null;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch {}
        if (line === null)
            return;
        onLine?.(line);
        read();
    });
    read();
    return proc;
}

function hasOwner(name) {
    const [owner] = Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [name]),
        null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack();
    return owner;
}

function readOne(key) {
    return new Promise(resolve => {
        Gio.DBus.session.call(PORTAL, OBJECT_PATH, 'org.freedesktop.portal.Settings', 'ReadOne',
            new GLib.Variant('(ss)', ['org.freedesktop.appearance', key]),
            null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null, (conn, res) => {
                try {
                    const [value] = conn.call_finish(res).deepUnpack();
                    resolve(value.deepUnpack());
                } catch (e) {
                    resolve({error: e.message});
                }
            });
    });
}

const rgbHex = rgb => hexFromArgb((0xff000000 |
    rgb.map(v => Math.round(v * 255)).reduce((a, v) => (a << 8) | v, 0)) >>> 0);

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

    check(GLib.file_test(XDP, GLib.FileTest.IS_EXECUTABLE) &&
        GLib.file_test(XDP_GNOME, GLib.FileTest.IS_EXECUTABLE), 'xdg-desktop-portal(-gnome) installed');
    check(!hasOwner(PORTAL), 'no portal running yet');

    const tint = AppTint.getManager();
    const colors = DynamicColors.getManager();
    check(!!tint && tint.active, 'app tinting runs');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    const palette = () => buildAppPalette(colors.activeSeed, {intensity: settings.get_string('intensity')});

    // session-data/xdg-desktop-portal, as assemble-session-data.sh makes it.
    const srcDir = GLib.build_filenamev([
        GLib.path_get_dirname(Gio.File.new_for_uri(import.meta.url).get_path()),
        '..', '..', 'data', 'xdg-desktop-portal']);
    const dataDir = GLib.dir_make_tmp('turtle-app-tint-XXXXXX');
    const portalsDir = GLib.build_filenamev([dataDir, 'xdg-desktop-portal', 'portals']);
    GLib.mkdir_with_parents(portalsDir, 0o755);
    for (const [from, to] of [['turtle.portal', portalsDir],
        ['turtle-portals.conf', GLib.path_get_dirname(portalsDir)]]) {
        Gio.File.new_for_path(GLib.build_filenamev([srcDir, from]))
            .copy(Gio.File.new_for_path(GLib.build_filenamev([to, from])), Gio.FileCopyFlags.OVERWRITE, null, null);
    }
    const portalEnv = {
        XDG_CURRENT_DESKTOP: 'Turtle:GNOME',
        XDG_DATA_DIRS: `${dataDir}:/usr/local/share:/usr/share`,
        // The test runs with fatal warnings; the portal warns that the
        // document portal is missing, and that must not kill it.
        G_DEBUG: '',
    };

    const procs = [];
    let signalId = 0;
    try {
        settings.set_string('color-source', 'custom');
        settings.set_int('custom-hue', 30);
        await tint.flush();

        // --- 1. The portal starts while the backend's name has no owner ----
        tint._portal.destroy();
        await waitFor(() => !hasOwner(BACKEND), 'backend name released');

        const xdpLog = [];
        procs.push(spawn({args: [XDP_GNOME]}, portalEnv, l => console.log(`xdp-gnome: ${l}`)));
        procs.push(spawn({args: ['stdbuf', '-oL', XDP, '--verbose']}, portalEnv, l => {
            console.log(`xdp: ${l}`);
            xdpLog.push(l);
        }));
        await waitFor(() => hasOwner(PORTAL), 'xdg-desktop-portal is up', 20000);
        await waitFor(() => xdpLog.some(l => /Settings.*turtle, gnome/.test(l)),
            'xdg-desktop-portal stacks turtle ahead of gnome for Settings', 5000);
        console.log(`turtleAppTintPortal xdp: ${xdpLog.find(l => /Settings.*turtle, gnome/.test(l))}`);

        let p = palette();
        let read = await readOne('accent-color');
        check(Array.isArray(read) && rgbHex(read) === ADW_ACCENTS[nearestGnomeAccent(p.accent)],
            `no backend yet: GNOME's accent (${JSON.stringify(read)})`);
        read = await readOne('color-scheme');
        check(typeof read === 'number', `GNOME's backend still answers color-scheme (${read})`);

        // The shell takes the name (as after login or a restart).
        tint._portal = new SettingsPortal();
        await waitFor(() => hasOwner(BACKEND), 'backend name owned again');
        settings.set_int('custom-hue', 60);
        await tint.flush();
        p = palette();
        await settle(300);
        read = await readOne('accent-color');
        check(Array.isArray(read) && rgbHex(read) === hexFromArgb(p.accent),
            `backend found after it appeared: exact accent ${hexFromArgb(p.accent)} (${JSON.stringify(read)})`);

        // Every accent apps hear through the portal.
        const heard = [];
        signalId = Gio.DBus.session.signal_subscribe(PORTAL, 'org.freedesktop.portal.Settings',
            'SettingChanged', OBJECT_PATH, 'org.freedesktop.appearance', Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _n, params) => {
                const [, key, value] = params.deepUnpack();
                console.log(`turtleAppTintPortal: portal SettingChanged ${key} ${value.print(false)}`);
                if (key === 'accent-color')
                    heard.push(rgbHex(value.deepUnpack()));
            });

        // --- 2. A libadwaita app through the portal -------------------------
        const lines = [];
        const scriptPath = GLib.build_filenamev([dataDir, 'client.js']);
        GLib.file_set_contents(scriptPath, CLIENT);
        procs.push(spawn({wayland: true, args: ['gjs', '-m', scriptPath]},
            // GTK uses the portal only when the bus can start it, which the
            // test bus can't (a session's can): ask for it.
            {GSK_RENDERER: 'cairo', GTK_A11Y: 'none', G_DEBUG: '', GDK_DEBUG: 'portals'}, l => {
                console.log(`turtleAppTintPortal client: ${l}`);
                lines.push(l);
            }));
        const latest = () => lines.filter(l => l.startsWith('colors ')).at(-1) ?? '';
        const shows = (windowHex, accentHex) =>
            latest().includes(`window=${windowHex} `) && latest().includes(`accent=${accentHex} `);

        await waitFor(() => shows(hexFromArgb(p.light['window-bg-color']), hexFromArgb(p.accent)),
            `app starts tinted (window ${hexFromArgb(p.light['window-bg-color'])}, accent ${hexFromArgb(p.accent)})`, 15000);
        const adwAccent = ADW_ACCENTS[nearestGnomeAccent(p.accent)];
        await waitFor(() => latest().includes(`adw=${adwAccent} `),
            `libadwaita's own accent is the nearest of 9 (${adwAccent})`);

        // --- 3. A new hue reaches the open app live ------------------------
        heard.length = 0;
        const t0 = GLib.get_monotonic_time();
        settings.set_int('custom-hue', 200);
        await tint.flush();
        p = palette();
        await waitFor(() => shows(hexFromArgb(p.light['window-bg-color']), hexFromArgb(p.accent)),
            `open app updates live (window ${hexFromArgb(p.light['window-bg-color'])}, accent ${hexFromArgb(p.accent)})`, 3000);
        console.log(`turtleAppTintPortal: live update ${((GLib.get_monotonic_time() - t0) / 1000).toFixed(0)} ms after the write`);
        check(latest().includes('dark=false'), 'still light: only the pulse changed');

        // GNOME's backend announced the new rounded accent too (keyfile
        // settings); the exact one must come last.
        await settle(1000);
        console.log(`turtleAppTintPortal: accents heard ${JSON.stringify(heard)}`);
        check(heard.length > 0 && heard.at(-1) === hexFromArgb(p.accent),
            `the last accent apps heard is the exact one (${JSON.stringify(heard)})`);

        // --- 4. Shell-only surfaces: window back to stock, exact accent kept
        settings.set_boolean('apps', false);
        await tint.flush();
        await waitFor(() => latest().includes('window=#fafafb ') && latest().includes(`accent=${hexFromArgb(p.accent)} `),
            'apps off: window back to stock while exact accent stays, live', 3000);

        // --- 5. GNOME preset: portal hands accent back to GNOME -------------
        settings.set_string('color-source', 'gnome');
        await tint.flush();
        await settle(500);
        read = await readOne('accent-color');
        check(Array.isArray(read) && Object.values(ADW_ACCENTS).includes(rgbHex(read)),
            `gnome preset: the portal accent is GNOME's again (${JSON.stringify(read)})`);
        check(heard.at(-1) === rgbHex(read), `gnome preset: apps heard GNOME's accent last (${heard.at(-1)})`);
    } finally {
        if (signalId)
            Gio.DBus.session.signal_unsubscribe(signalId);
        for (const proc of procs.reverse())
            proc.force_exit();
        for (const key of ['apps', 'color-source', 'custom-hue'])
            settings.reset(key);
        await tint.flush();
    }
}
