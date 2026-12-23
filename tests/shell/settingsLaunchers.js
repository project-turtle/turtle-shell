// turtle-shell: checks Turtle Settings' Launchers (Keyboard → Keyboard
// Shortcuts → Launchers, turtle-settings/panels/keyboard) against the shell's
// launchers (js/ui/turtle/launchers.js): Settings built in the VM
// ($TURTLE_SETTINGS_PREFIX, TURTLE_SETTINGS_APP=1) runs in the headless
// shell, sharing its settings (GSETTINGS_BACKEND=keyfile). A virtual
// keyboard adds a launcher in the Add Launcher dialog; the shell then opens
// the app with it.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Shortcuts from 'resource:///org/gnome/shell/ui/turtle/shortcuts.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-settings-launchers-test';
const APP_ID = 'org.turtle.SettingsLauncherTest';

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

const {check, waitFor, screenshot} = createTestHelpers('settingsLaunchers test', {
    shotPrefix: 'slaunchers',
    pollMs: 50,
});

function writeApp(id, name) {
    GLib.mkdir_with_parents(ROOT, 0o755);
    const script = `${ROOT}/${id}.js`;
    GLib.file_set_contents(script, APP(id));
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(GLib.build_filenamev([dir, `${id}.desktop`]), [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${name}`,
        `Exec=gjs -m ${script}`,
        'Icon=application-x-executable',
        'StartupNotify=false',
        '',
    ].join('\n'));
}

// Turtle's keybinding lists (data/turtle-keybindings, as the Turtle
// session's data dir has them): no gsd-media-keys launchers.
function keybindingData() {
    const src = GLib.getenv('SRC') ??
        GLib.path_get_dirname(GLib.path_get_dirname(GLib.getenv('GNOME_SHELL_DATADIR')));
    const from = Gio.File.new_for_path(`${src}/data/turtle-keybindings`);
    const dir = `${ROOT}/data/gnome-control-center/keybindings`;
    GLib.mkdir_with_parents(dir, 0o755);
    const files = from.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    for (let info; (info = files.next_file(null));) {
        if (info.get_name().endsWith('.xml')) {
            from.get_child(info.get_name()).copy(Gio.File.new_for_path(`${dir}/${info.get_name()}`),
                Gio.FileCopyFlags.OVERWRITE, null, null);
        }
    }
    return `${ROOT}/data`;
}

function startSettings(args) {
    const prefix = GLib.getenv('TURTLE_SETTINGS_PREFIX');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDERR_MERGE,
    });
    // (Settings' own warnings mustn't abort it)
    launcher.unsetenv('G_DEBUG');
    launcher.setenv('XDG_DATA_DIRS',
        `${keybindingData()}:${prefix}/share:${GLib.getenv('XDG_DATA_DIRS') ?? '/usr/share'}`, true);
    launcher.setenv('GSETTINGS_SCHEMA_DIR',
        `${prefix}/share/glib-2.0/schemas:${GLib.getenv('GSETTINGS_SCHEMA_DIR') ?? ''}`, true);
    launcher.setenv('XDG_CURRENT_DESKTOP', 'GNOME', true);
    // (keys straight to GTK: through the session's ibus, virtual key
    // presses get lost)
    launcher.setenv('GTK_IM_MODULE', 'simple', true);
    launcher.set_stdout_file_path(`${ROOT}/settings-${args.join('-')}.log`);
    return launcher.spawnv([`${prefix}/bin/gnome-control-center`, ...args]);
}

const settingsWindow = () => global.display.list_all_windows()
    .find(w => w.get_gtk_application_id() === 'org.gnome.Settings');

class Keyboard {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async key(keyval, pressed) {
        this.device.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(15);
    }

    async tap(keyval, modifiers = []) {
        for (const m of modifiers)
            await this.key(m, true); // eslint-disable-line no-await-in-loop
        await this.key(keyval, true);
        await this.key(keyval, false);
        for (const m of [...modifiers].reverse())
            await this.key(m, false); // eslint-disable-line no-await-in-loop
        await Scripting.sleep(250);
    }

    async type(text) {
        for (const ch of text)
            await this.tap(Clutter.unicode_to_keysym(ch.codePointAt(0))); // eslint-disable-line no-await-in-loop
    }
}

async function stopSettings(proc) {
    proc.force_exit();
    await waitFor(() => !settingsWindow(), 'Settings to close');
}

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
    check(GLib.getenv('TURTLE_SETTINGS_PREFIX'), 'Turtle Settings is built');
    const launchers = Main.launchers;
    check(launchers, 'launchers are on');

    writeApp(APP_ID, 'Settings Launcher Test');
    await waitFor(() => Shell.AppSystem.get_default().lookup_app(`${APP_ID}.desktop`),
        'the test app to be installed', 15000);

    const keyboard = new Keyboard();
    const monitor = Main.layoutManager.primaryMonitor;
    keyboard.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + monitor.width - 10, monitor.y + monitor.height - 10);
    await Scripting.sleep(300);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    // The Shortcuts page's Super Key row shows super-key-action as the
    // shell set it, then follows a change while open (looked at only: the
    // virtual keyboard isn't reliable in GTK popovers).
    const turtleSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    turtleSettings.set_string('super-key-action', 'apps');
    let proc = startSettings(['keyboard', 'shortcuts']);
    await waitFor(() => settingsWindow(), 'Settings to open', 20000);
    await Scripting.sleep(2000);
    // Scrolled to the end (where the row is), over the page's margin.
    const rect = settingsWindow().get_frame_rect();
    for (let i = 0; i < 4; i++) {
        keyboard.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
            rect.x + rect.width - 40 + i, rect.y + rect.height / 2 + i);
        await Scripting.sleep(60);
    }
    await Scripting.sleep(300);
    for (let i = 0; i < 15; i++) {
        keyboard.pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
            Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
        await Scripting.sleep(40);
    }
    await Scripting.sleep(500);
    await screenshot('super-key-apps');
    turtleSettings.set_string('super-key-action', 'search');
    await Scripting.sleep(1000);
    await screenshot('super-key-search');
    turtleSettings.reset('super-key-action');
    await stopSettings(proc);

    // System & Power lists Screen Off (screenOff.js), Turtle's own key
    // among gsd-media-keys' (looked at only).
    proc = startSettings(['keyboard', 'shortcuts', 'System & Power']);
    await waitFor(() => settingsWindow(), 'Settings to open', 20000);
    await Scripting.sleep(4000); // (the section slides in late on a busy VM)
    await screenshot('system-power');
    await stopSettings(proc);

    // The Launchers list: the defaults, and a launcher the shell adds.
    proc = startSettings(['keyboard', 'shortcuts', 'turtle-launchers']);
    await waitFor(() => settingsWindow(), 'Settings to open', 20000);
    await Scripting.sleep(2000);
    await screenshot('launchers');
    launchers.set(`${APP_ID}.desktop`, 'new-window', '<Super><Alt>8');
    await Scripting.sleep(1500);
    await screenshot('launchers-from-shell');
    launchers.set(`${APP_ID}.desktop`, 'new-window', null);
    await stopSettings(proc);

    // Add Launcher, for the test app (the search in its App list is only
    // looked at: the virtual keyboard isn't reliable in GTK popovers)
    proc = startSettings(['keyboard', 'shortcuts', 'turtle-launchers', 'add', `${APP_ID}.desktop`]);
    await waitFor(() => settingsWindow(), 'Settings to open with Add Launcher', 20000);
    await Scripting.sleep(2000);
    await screenshot('add');
    // Action: New Window (Alt+N, which also focuses the toggle)
    await keyboard.tap(Clutter.KEY_n, [Clutter.KEY_Alt_L]);
    await Scripting.sleep(300);
    await screenshot('add-action');
    // Shortcut (the next row): Super+Alt+9
    await keyboard.tap(Clutter.KEY_Tab);
    await keyboard.tap(Clutter.KEY_Return);
    await Scripting.sleep(500);
    await screenshot('add-recording');
    await keyboard.tap(Clutter.KEY_9, [Clutter.KEY_Super_L, Clutter.KEY_Alt_L]);
    await Scripting.sleep(500);
    await screenshot('add-shortcut');
    check(!launchers.find(`${APP_ID}.desktop`, 'new-window'), 'nothing is added before Add');
    // Add (Alt+A)
    await keyboard.tap(Clutter.KEY_a, [Clutter.KEY_Alt_L]);
    await Scripting.sleep(500);
    await screenshot('add-pressed');
    await waitFor(() => launchers.find(`${APP_ID}.desktop`, 'new-window'),
        'Add to add the launcher in the shell', 5000);
    const added = launchers.find(`${APP_ID}.desktop`, 'new-window');
    check(added.accels.length === 1 && Shortcuts.normalize(added.accels[0]) === Shortcuts.normalize('<Super><Alt>9'),
        `Add Launcher adds a New Window launcher with Super+Alt+9 (${JSON.stringify(added)})`);
    await Scripting.sleep(800);
    await screenshot('added');

    // Its shortcut opens a window of the app.
    await stopSettings(proc);
    await keyboard.tap(Clutter.KEY_9, [Clutter.KEY_Super_L, Clutter.KEY_Alt_L]);
    await waitFor(() => global.display.list_all_windows().some(w => w.get_title()?.startsWith(`${APP_ID}-`)),
        'the new launcher to open the app', 15000);
    check(true, 'the launcher added in Settings opens the app');
    for (const w of global.display.list_all_windows().filter(w => w.get_title()?.startsWith(`${APP_ID}-`)))
        w.delete(global.display.get_current_time_roundtrip());
    launchers._settings.reset('launchers');
    await Scripting.sleep(300);
}
