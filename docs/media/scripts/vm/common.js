// Shared setup for README clips (runs inside the VM's test shell).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

export const HOME = GLib.get_home_dir();
export const STAGE = GLib.getenv('TURTLE_MEDIA_STAGE') || '/home/dev/turtle-media/stage';

const display = global.display;

export function settings(schema) {
    return new Gio.Settings({schema_id: schema});
}

// Extra environment for the apps a clip starts (startPortal()).
const appEnv = {};

export function spawn(argv, env = {}) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
    });
    launcher.unsetenv('G_DEBUG');
    for (const [k, v] of Object.entries({...appEnv, ...env}))
        launcher.setenv(k, v, true);
    return launcher.spawnv(argv);
}

/**
 * Desktop settings for the shell and for apps, in every config dir the run's
 * apps may use (the apps a clip starts share the shell's XDG_CONFIG_HOME):
 *  - the color scheme (dark by default);
 *  - a steady text caret: carets blink on wall-clock timers, which would
 *    strobe at the slow-down factor in a slowed-down recording;
 *  - only a close button on windows, like stock GNOME.
 * The test bus has no settings portal, and GTK 4.24 then reads the caret
 * and the window buttons from gtk-4.0/settings.ini only (its own default
 * shows minimize and maximize too), so that file is written as well,
 * before the clip starts its apps.
 */
export function appSettings(scheme = 'prefer-dark') {
    const values = [
        ['org.gnome.desktop.interface', 'color-scheme', scheme],
        ['org.gnome.desktop.interface', 'cursor-blink', 'false'],
        ['org.gnome.desktop.wm.preferences', 'button-layout', 'appmenu:close'],
        ['org.gnome.TextEditor', 'style-variant', scheme === 'prefer-dark' ? 'dark' : 'light'],
    ];
    const runTmp = GLib.path_get_dirname(GLib.getenv('XDG_RUNTIME_DIR') ?? '/tmp/x/runtime');
    for (const config of [`${runTmp}/xdg/config`, GLib.get_user_config_dir()]) {
        const env = {XDG_CONFIG_HOME: config, GSETTINGS_BACKEND: 'keyfile'};
        for (const [schema, key, value] of values)
            spawn(['gsettings', 'set', schema, key, value], env);
        GLib.mkdir_with_parents(`${config}/gtk-4.0`, 0o755);
        GLib.file_set_contents(`${config}/gtk-4.0/settings.ini`, [
            '[Settings]',
            'gtk-decoration-layout=appmenu:close',
            'gtk-cursor-blink=false',
            '',
        ].join('\n'));
    }
    // The shell's own (Spotlight's caret, the shell's dark style).
    const iface = settings('org.gnome.desktop.interface');
    iface.set_string('color-scheme', scheme);
    iface.set_boolean('cursor-blink', false);
    settings('org.gnome.desktop.wm.preferences').set_string('button-layout', 'appmenu:close');
}

/**
 * Starts xdg-desktop-portal (with GNOME's backend, and Turtle's Settings
 * backend ahead of it, as in the session) on the test bus, and has the apps
 * started from here on use it: app tinting reaches open apps live only
 * through the portal (as in tests/shell/turtleAppTintPortal.js). Returns a
 * function that stops it.
 */
export async function startPortal() {
    const XDP = '/usr/libexec/xdg-desktop-portal';
    const src = GLib.build_filenamev([GLib.path_get_dirname(GLib.path_get_dirname(
        GLib.getenv('GNOME_SHELL_DATADIR') ?? '/home/dev/gnome-shell/build/data')), 'data', 'xdg-desktop-portal']);
    const dataDir = GLib.dir_make_tmp('turtle-media-portal-XXXXXX');
    const portals = `${dataDir}/xdg-desktop-portal/portals`;
    GLib.mkdir_with_parents(portals, 0o755);
    for (const [name, to] of [['turtle.portal', portals], ['turtle-portals.conf', GLib.path_get_dirname(portals)]]) {
        Gio.File.new_for_path(`${src}/${name}`).copy(Gio.File.new_for_path(`${to}/${name}`),
            Gio.FileCopyFlags.OVERWRITE, null, null);
    }
    const env = {XDG_CURRENT_DESKTOP: 'Turtle:GNOME', XDG_DATA_DIRS: `${dataDir}:/usr/local/share:/usr/share`};
    const procs = [spawn([`${XDP}-gnome`], env), spawn([XDP], env)];
    const owned = () => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', ['org.freedesktop.portal.Desktop']),
        null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack()[0];
    await waitFor(owned, 'xdg-desktop-portal', 20000);
    // GTK uses the portal only when the bus can start it, which the test
    // bus can't: ask for it.
    appEnv.GDK_DEBUG = 'portals';
    console.log('media: xdg-desktop-portal is up');
    return () => procs.forEach(p => p.force_exit());
}

/** Kept for older clips. */
export const darkApps = appSettings;

export function dismissNotifications() {
    for (const source of Main.messageTray.getSources())
        source.destroy();
}

/** Copies the staged sample files to $HOME and tidies the shell for a clip. */
export async function prepare({
    folders = ['Downloads', 'Documents'],
    topBarLeft = [],
    topBarRight = ['turtle-tray', 'turtle.bluetooth-devices'],
    scheme = 'prefer-dark',
} = {}) {
    GLib.spawn_command_line_sync(`cp -r ${STAGE}/files/. ${HOME}/`);
    // XDG user dirs, for apps started from here.
    GLib.mkdir_with_parents(`${HOME}/.config`, 0o755);
    GLib.file_set_contents(`${HOME}/.config/user-dirs.dirs`, [
        'DESKTOP', 'DOCUMENTS', 'DOWNLOAD', 'MUSIC', 'PICTURES', 'VIDEOS',
    ].map(d => `XDG_${d}_DIR="$HOME/${{
        DESKTOP: 'Desktop', DOCUMENTS: 'Documents', DOWNLOAD: 'Downloads',
        MUSIC: 'Music', PICTURES: 'Pictures', VIDEOS: 'Videos',
    }[d]}"`).join('\n'));

    // No build/version label in marketing clips.
    settings('org.gnome.shell.turtle.controls').set_string('panel-layout', JSON.stringify({
        left: topBarLeft, centerBefore: [], centerAfter: [], right: topBarRight,
    }));
    settings('org.gnome.shell.turtle').set_strv('dock-folders',
        folders.map(f => `file://${HOME}/${f}`));
    appSettings(scheme);
    dismissNotifications();
    await Scripting.sleep(600);
    dismissNotifications();
    await Scripting.sleep(300);
}

export function windowsOf(wmClass) {
    return display.list_all_windows().filter(w => w.get_wm_class() === wmClass &&
        w.get_window_type() === 0 && !w.get_transient_for());
}

async function waitFor(predicate, what, timeoutMs = 20000) {
    const end = GLib.get_monotonic_time() + timeoutMs * 1000;
    while (!predicate()) {
        if (GLib.get_monotonic_time() > end)
            throw new Error(`media: timed out waiting for ${what}`);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(50);
    }
}

async function newWindow(wmClass, start, what) {
    const before = windowsOf(wmClass);
    start();
    await waitFor(() => windowsOf(wmClass).some(w => !before.includes(w) &&
        w.get_compositor_private()?.visible && w.get_frame_rect().width > 50), what);
    const w = windowsOf(wmClass).find(x => !before.includes(x));
    await Scripting.sleep(400);
    return w;
}

/** Moves and resizes a window's frame (unmaximizing it first). */
export async function place(window, x, y, width, height) {
    if (window.is_maximized?.())
        window.unmaximize?.();
    window.move_resize_frame(true, x, y, width, height);
    await Scripting.sleep(250);
    window.move_resize_frame(true, x, y, width, height);
    await Scripting.sleep(250);
}

export async function openFiles(dir, rect = null) {
    const w = await newWindow('org.gnome.Nautilus',
        () => spawn(['nautilus', '--new-window', `${HOME}/${dir}`]), `Files in ${dir}`);
    if (rect)
        await place(w, ...rect);
    return w;
}

export async function openEditor(file, rect = null) {
    const w = await newWindow('org.gnome.TextEditor',
        () => spawn(['gnome-text-editor', '--new-window', `${HOME}/${file}`]), `Text Editor with ${file}`);
    if (rect)
        await place(w, ...rect);
    return w;
}

/**
 * Starts the VM's Turtle Settings build at a panel (see settingsLaunchers.js).
 * Its style is forced (ADW_DEBUG_COLOR_SCHEME): in the VM it stays light
 * whatever color-scheme says.
 */
export async function openSettings(args, rect = null, {scheme = 'prefer-dark'} = {}) {
    const prefix = GLib.getenv('TURTLE_SETTINGS_PREFIX') || '/home/dev/settings-prefix';
    const w = await newWindow('org.gnome.Settings', () => spawn([`${prefix}/bin/gnome-control-center`, ...args], {
        XDG_DATA_DIRS: `${prefix}/share:${GLib.getenv('XDG_DATA_DIRS') ?? '/usr/share'}`,
        GSETTINGS_SCHEMA_DIR: `${prefix}/share/glib-2.0/schemas:${GLib.getenv('GSETTINGS_SCHEMA_DIR') ?? ''}`,
        XDG_CURRENT_DESKTOP: 'GNOME',
        GTK_IM_MODULE: 'simple',
        ADW_DEBUG_COLOR_SCHEME: scheme,
    }), `Settings ${args.join(' ')}`);
    if (rect)
        await place(w, ...rect);
    return w;
}

export function app(id) {
    return Shell.AppSystem.get_default().lookup_app(`${id}.desktop`);
}

/** Center of an actor in stage coordinates. */
export function center(actor) {
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return [Math.round(x + w / 2), Math.round(y + h / 2)];
}

/**
 * Replaces the test tool's 1280x720 virtual monitor by one of another size
 * (for clips whose menus need more room). Call before prepare().
 */
export async function useScreen(width, height) {
    const changed = () => new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    let wait = changed();
    // Kept on globalThis: a collected test monitor is unplugged.
    globalThis.turtleMediaMonitor = MetaTest.TestMonitor.new(global.context, width, height, 60.0);
    await wait;
    const call = (method, params) => Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig',
        '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig',
        method, params, null, Gio.DBusCallFlags.NONE, -1, null);
    const [serial, monitors] = (await call('GetCurrentState', null)).deepUnpack();
    const target = monitors.map(([spec, modes]) => ({
        connector: spec[0],
        mode: modes.find(m => m[1] === width && m[2] === height),
    })).find(m => m.mode);
    if (!target)
        throw new Error(`media: no ${width}x${height} monitor`);
    wait = changed();
    await call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1,
        [[0, 0, 1.0, 0, true, [[target.connector, target.mode[0], {}]]]], {}]));
    await wait;
    await Scripting.sleep(800);
    console.log(`media: screen ${Main.layoutManager.primaryMonitor.width}x${Main.layoutManager.primaryMonitor.height}, ` +
        `${Main.layoutManager.monitors.length} monitor(s)`);
}

export {waitFor};
