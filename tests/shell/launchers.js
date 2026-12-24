// turtle-shell: checks launchers (js/ui/turtle/launchers.js) headless with
// real GTK4 test apps and a virtual keyboard: the default list, Open (starts
// the app, then brings its window forward without "is ready") and New
// Window on the same app, the Home Folder and Web Browser targets (the
// default apps for inode/directory and https), removing launchers, and
// conflicts. TURTLE_LAUNCHERS=1.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Shortcuts from 'resource:///org/gnome/shell/ui/turtle/shortcuts.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-launchers-test';
const APP_ID = 'org.turtle.LauncherTest';
const FOLDER_ID = 'org.turtle.LauncherFolder';
const BROWSER_ID = 'org.turtle.LauncherBrowser';

// A GTK app that opens a window titled "<id>-<n>" on every activation.
const APP = id => `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${id}'});
let n = 0;
app.connect('activate', () => {
    n++;
    new Gtk.ApplicationWindow({application: app, title: '${id}-' + n,
        default_width: 360, default_height: 240}).present();
});
app.run([]);
`;

const {check, waitFor, screenshot} = createTestHelpers('launchers test', {
    shotPrefix: 'launchers',
    pollMs: 50,
});

function writeApp(id, name, mimeTypes = '') {
    GLib.mkdir_with_parents(ROOT, 0o755);
    const script = `${ROOT}/${id}.js`;
    GLib.file_set_contents(script, APP(id));
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(GLib.build_filenamev([dir, `${id}.desktop`]), [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${name}`,
        `Exec=gjs -m ${script} %U`,
        'Icon=application-x-executable',
        'StartupNotify=false',
        ...mimeTypes ? [`MimeType=${mimeTypes}`] : [],
        // (a unique GtkApplication opens new windows only through this)
        'Actions=new-window;',
        '',
        '[Desktop Action new-window]',
        'Name=New Window',
        `Exec=gjs -m ${script}`,
        '',
    ].join('\n'));
}

// The folder and browser test apps are the defaults (this run's own
// XDG_CONFIG_HOME).
function writeDefaults() {
    const dir = GLib.get_user_config_dir();
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(GLib.build_filenamev([dir, 'mimeapps.list']), [
        '[Default Applications]',
        `inode/directory=${FOLDER_ID}.desktop`,
        `x-scheme-handler/https=${BROWSER_ID}.desktop`,
        '',
    ].join('\n'));
}

const windowsOf = id => global.display.list_all_windows()
    .filter(w => w.get_title()?.startsWith(`${id}-`));

function isReadyNotifications() {
    return Main.messageTray.getSources()
        .flatMap(source => source.notifications)
        .filter(n => n.title?.includes('is ready'));
}

class Keyboard {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async key(keyval, pressed) {
        this.device.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(10);
    }

    async tap(keyval, modifiers = []) {
        for (const m of modifiers)
            await this.key(m, true); // eslint-disable-line no-await-in-loop
        await this.key(keyval, true);
        await this.key(keyval, false);
        for (const m of [...modifiers].reverse())
            await this.key(m, false); // eslint-disable-line no-await-in-loop
        await Scripting.sleep(80);
    }
}

const SUPER_ALT = [Clutter.KEY_Super_L, Clutter.KEY_Alt_L];

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();
    const launchers = Main.launchers;
    check(launchers, 'launchers are on');

    // The defaults: gsd-media-keys' launchers with their keys.
    const has = (target, accel) => launchers.list().some(l =>
        l.target === target && l.action === 'open' && l.accels.includes(accel));
    check(has('home-folder', '<Super>e') && has('org.gnome.Calculator.desktop', '<Super>c') &&
        has('org.gnome.Settings.desktop', 'XF86Tools') && has('web-browser', 'XF86WWW') &&
        has('email', 'XF86Mail'),
    `the default launchers (${JSON.stringify(launchers.list())})`);

    writeApp(APP_ID, 'Launcher Test');
    writeApp(FOLDER_ID, 'Launcher Folder', 'inode/directory;');
    writeApp(BROWSER_ID, 'Launcher Browser', 'x-scheme-handler/https;');
    writeDefaults();
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => [APP_ID, FOLDER_ID, BROWSER_ID].every(id => appSystem.lookup_app(`${id}.desktop`)),
        'the test apps to be installed', 15000);

    const keyboard = new Keyboard();
    const monitor = Main.layoutManager.primaryMonitor;
    keyboard.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    await Scripting.sleep(300);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    const appId = `${APP_ID}.desktop`;
    try {
        // Open: starts the app.
        launchers.set(appId, 'open', '<Super><Alt>1');
        await keyboard.tap(Clutter.KEY_1, SUPER_ALT);
        await waitFor(() => windowsOf(APP_ID).length === 1 &&
            windowsOf(APP_ID)[0] === global.display.focus_window, 'Open to start the app', 15000);
        check(true, 'Open starts an app that isn\'t running');

        // Home Folder (Super+E, a default): a new window of the default
        // app for folders.
        await keyboard.tap(Clutter.KEY_e, [Clutter.KEY_Super_L]);
        await waitFor(() => windowsOf(FOLDER_ID).length === 1 &&
            windowsOf(FOLDER_ID)[0] === global.display.focus_window,
        'Super+E to open the home folder in the folder app', 15000);
        check(true, 'Super+E opens the home folder with the default app for folders');

        // Open again: the app's window comes forward, no new one, no
        // "is ready".
        await keyboard.tap(Clutter.KEY_1, SUPER_ALT);
        await waitFor(() => windowsOf(APP_ID)[0] === global.display.focus_window,
            'Open to bring the app\'s window forward');
        await Scripting.sleep(500);
        check(windowsOf(APP_ID).length === 1, 'Open doesn\'t open another window');
        check(isReadyNotifications().length === 0 && !windowsOf(APP_ID)[0].demands_attention,
            'and there is no "is ready" notification');
        await screenshot('open');

        // New Window on the same app, next to its Open launcher.
        launchers.set(appId, 'new-window', '<Super><Alt>2');
        check(launchers.find(appId, 'open') && launchers.find(appId, 'new-window'),
            'an app has an Open and a New Window launcher');
        await keyboard.tap(Clutter.KEY_2, SUPER_ALT);
        await waitFor(() => windowsOf(APP_ID).length === 2, 'New Window to open a second window', 15000);
        await waitFor(() => windowsOf(APP_ID).includes(global.display.focus_window) &&
            global.display.focus_window.get_title() === `${APP_ID}-2`, 'the new window to be focused');
        check(true, 'New Window opens and focuses a new window');
        await screenshot('new-window');

        // Held down (it repeats), it still opens one.
        for (const m of SUPER_ALT)
            await keyboard.key(m, true);
        await keyboard.key(Clutter.KEY_2, true);
        await Scripting.sleep(900);
        await keyboard.key(Clutter.KEY_2, false);
        for (const m of SUPER_ALT)
            await keyboard.key(m, false);
        await Scripting.sleep(2000);
        check(windowsOf(APP_ID).length === 3, `a held shortcut opens once (${windowsOf(APP_ID).length} windows)`);

        // Web Browser: the default app for https.
        launchers.set('web-browser', 'open', '<Super><Alt>3');
        await keyboard.tap(Clutter.KEY_3, SUPER_ALT);
        await waitFor(() => windowsOf(BROWSER_ID).length === 1, 'Web Browser to open the default browser', 15000);
        check(true, 'Web Browser opens the default app for https');

        // Conflicts name the launcher.
        const conflict = Shortcuts.findConflict('<Super><Alt>1', launchers.binding(appId, 'new-window'));
        check(conflict?.name === 'Launcher Test', `a launcher's shortcut is a conflict (${conflict?.name})`);
        const newWindowConflict = Shortcuts.findConflict('<Super><Alt>2', launchers.binding(appId, 'open'));
        check(newWindowConflict?.name === 'Launcher Test (New Window)',
            `named with its action (${newWindowConflict?.name})`);
        newWindowConflict.remove();
        check(launchers.find(appId, 'new-window')?.accels.length === 0,
            'replacing it takes the key from the launcher');

        // Removing: a default keeps its place with no shortcut, another
        // launcher goes.
        launchers.set('home-folder', 'open', null);
        check(launchers.find('home-folder', 'open')?.accels.length === 0,
            'a default launcher stays, with no shortcut');
        launchers.set(appId, 'open', null);
        check(!launchers.find(appId, 'open'), 'another launcher goes');
        const folders = windowsOf(FOLDER_ID).length;
        await keyboard.tap(Clutter.KEY_e, [Clutter.KEY_Super_L]);
        await Scripting.sleep(1500);
        check(windowsOf(FOLDER_ID).length === folders, 'Super+E does nothing once removed');
    } finally {
        launchers._settings.reset('launchers');
        for (const id of [APP_ID, FOLDER_ID, BROWSER_ID]) {
            for (const w of windowsOf(id))
                w.delete(global.display.get_current_time_roundtrip());
        }
        await Scripting.sleep(300);
    }
}
