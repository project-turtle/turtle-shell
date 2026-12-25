// turtle-shell: the Tips app (data/tips/) and the shell's side of it
// (js/ui/turtle/tips.js).
//  - The first login: the shell finds that it is one, and opens the real app
//    on its welcome. A virtual keyboard goes through it, into the app.
//  - Then tipsAppDriver.js goes through every page of the app from the
//    inside. It prints what it wants from here: "shot <name>", "point <x>
//    <y>" (at a place in its window), "click", "spotlight <view>" and
//    "settings <page>" (after clicking something for that), and waits for a
//    line on stdin. Settings is a stand-in that shows its arguments.
// Fails on anything GTK complains about too.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Tips from 'resource:///org/gnome/shell/ui/turtle/tips.js';

import {createTestHelpers, now} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.gnome.Shell.Turtle.Tips';
const TESTS = Gio.File.new_for_uri(import.meta.url).get_parent();
const APP = TESTS.resolve_relative_path('../../data/tips/turtle-tips.js').get_path();
const SETTINGS_PAGES = ['turtle', 'keyboard', 'mouse'];

const FAKE_SETTINGS = `#!/usr/bin/env -S gjs -m
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'org.turtle.FakeSettings'});
app.connect('activate', () => new Gtk.ApplicationWindow({
    application: app, title: 'settings ' + ARGV.join(' '), default_width: 400, default_height: 300,
}).present());
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('tipsApp', {shotPrefix: 'tipsapp'});

const readLine = stream => new Promise((resolve, reject) => {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (_stream, result) => {
        try {
            resolve(stream.read_line_finish_utf8(result)[0]);
        } catch (e) {
            reject(e);
        }
    });
});

const windows = () => global.display.list_all_windows();
const windowOf = title => windows().find(w => w.title === title && w.get_frame_rect().width > 1);

function writeDesktopFile(id, lines) {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(`${dir}/${id}.desktop`, ['[Desktop Entry]', 'Type=Application', ...lines, ''].join('\n'));
}

function installApps() {
    writeDesktopFile(APP_ID, [
        'Name=Tips', `Exec=gjs -m ${APP}`, 'Actions=welcome;',
        '[Desktop Action welcome]', 'Name=Welcome', `Exec=gjs -m ${APP} --welcome`,
    ]);
    const settings = GLib.build_filenamev([GLib.get_user_data_dir(), 'fake-settings']);
    GLib.file_set_contents(settings, FAKE_SETTINGS);
    GLib.chmod(settings, 0o755);
    for (const page of SETTINGS_PAGES)
        writeDesktopFile(`gnome-${page}-panel`, [`Name=${page}`, `Exec=${settings} ${page}`]);
}

async function testFirstLogin(keyboard) {
    check(Main.tips.firstLogin, 'a new user\'s first login is noticed');
    const state = GLib.build_filenamev([GLib.get_user_state_dir(), 'turtle-shell']);
    check(GLib.file_test(state, GLib.FileTest.IS_DIR), 'it is remembered');
    check(!Tips.takeFirstLogin(), 'the next login is not the first');

    const press = async key => {
        keyboard.notify_keyval(Clutter.get_current_event_time(), key, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(Clutter.get_current_event_time(), key, Clutter.KeyState.RELEASED);
        await settle(900);
    };
    Main.tips.openWelcome();
    await waitFor(() => windowOf('Tips'), 'the welcome', 15000);
    const welcome = windowOf('Tips');
    await settle(1500);
    check(global.display.focus_window === welcome, 'the welcome has the focus');
    const {width, height} = welcome.get_frame_rect();
    check(width >= 560 && width < 640 && height > 500 && height < 690, `the welcome has a good size (${width}x${height})`);
    await screenshot('welcome');
    /* eslint-disable no-await-in-loop */
    for (let i = 0; i < 5; i++) {
        await press(Clutter.KEY_Return);
        await screenshot(`welcome-${i + 2}`);
        check(welcome.get_frame_rect().height === height, 'the welcome keeps its size');
    }
    /* eslint-enable no-await-in-loop */
    await press(Clutter.KEY_Return);
    await waitFor(() => windows().length === 1 && windowOf('Tips') && windowOf('Tips') !== welcome,
        'the app instead of the welcome');
    await settle(800);
    check(global.display.focus_window === windowOf('Tips'), 'the app has the focus');
    await screenshot('from-welcome');

    // Typing anywhere searches.
    for (const key of [Clutter.KEY_v, Clutter.KEY_o, Clutter.KEY_l])
        await press(key); // eslint-disable-line no-await-in-loop
    await screenshot('typed');
    windowOf('Tips').delete(global.display.get_current_time_roundtrip());
    await waitFor(() => !windows().length, 'the app to close');
}

async function testDriver(pointer) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
    });
    // (its warnings are checked below, they needn't abort it)
    launcher.unsetenv('G_DEBUG');
    launcher.setenv('GTK_A11Y', 'none', true);
    const proc = launcher.spawnv(['gjs', '-m', TESTS.get_child('tipsAppDriver.js').get_path()]);
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const failures = [];
    let done = false;
    try {
        /* eslint-disable no-await-in-loop */
        for (;;) {
            const line = await readLine(stdout);
            if (line === null)
                break;
            console.log(`tipsApp driver: ${line}`);
            const [word, ...rest] = line.split(' ');
            const what = rest.join(' ');
            if (line === 'done')
                done = true;
            else if (/^FAIL|WARNING|CRITICAL|Error/.test(line))
                failures.push(line);

            if (word === 'shot') {
                await screenshot(what);
            } else if (word === 'point') {
                const {x, y} = windowOf('Tips').get_frame_rect();
                pointer.notify_absolute_motion(now(), x + Number(rest[0]), y + Number(rest[1]));
                await settle(400);
            } else if (word === 'click') {
                for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
                    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
            } else if (word === 'spotlight') {
                await waitFor(() => Main.spotlight.isOpen, `Spotlight (${what})`);
                await settle(400);
                check(Main.spotlight.mode === what, `Open Spotlight opens Spotlight's ${what} view`);
                Main.spotlight.close();
                await waitFor(() => !Main.spotlight.isOpen, 'Spotlight to close');
            } else if (word === 'settings') {
                await waitFor(() => windowOf(line), `Settings (${what})`, 10000);
                await settle(400);
                check(global.display.focus_window === windowOf(line), 'Settings opens in front, with the focus');
                windowOf(line).delete(global.display.get_current_time_roundtrip());
                await waitFor(() => !windowOf(line), 'Settings to close');
            } else {
                continue;
            }
            proc.get_stdin_pipe().write_all('\n', null);
        }
        /* eslint-enable no-await-in-loop */
    } finally {
        proc.force_exit();
    }
    check(failures.length === 0, `the app works (${failures.join(' | ') || 'no complaints'})`);
    check(done, 'the driver ran to the end');
}

/** @returns {void} */
export async function run() {
    await Scripting.disableHelperAutoExit();
    await Scripting.waitLeisure();
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');
    Main.messageTray.bannerBlocked = true;

    const seat = global.stage.get_context().get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    installApps();
    const apps = Shell.AppSystem.get_default();
    await waitFor(() => apps.lookup_app(`${APP_ID}.desktop`) && apps.lookup_app('gnome-turtle-panel.desktop'),
        'the shell to notice the new apps', 15000);
    await testFirstLogin(keyboard);
    await testDriver(pointer);
}
