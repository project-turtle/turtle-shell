// turtle-shell: checks Spotlight (js/ui/spotlight.js) headless, driven by a
// virtual keyboard and pointer, with real GTK4 test apps. Run with
// TURTLE_SPOTLIGHT=1 (set by tests/meson.build). Screenshots go to
// $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-spotlight-test';
const TEST_ID = 'org.turtle.SpotlightTest';
const OTHER_ID = 'org.turtle.SpotlightOther';

// A GTK app that opens a window titled "<name>-<n>" on every activation.
const APP = name => `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${name}'});
let n = 0;
app.connect('activate', () => {
    n++;
    new Gtk.ApplicationWindow({application: app, title: '${name}-' + n,
        default_width: 360, default_height: 240}).present();
});
app.run([]);
`;

const {check, waitFor, screenshot} = createTestHelpers('spotlight test', {
    shotPrefix: 'spotlight',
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
        'Comment=A test app for Spotlight',
        `Exec=gjs -m ${script}`,
        'Icon=application-x-executable',
        'StartupNotify=false',
        // A unique GtkApplication opens new windows only through this
        // (ShellApp.can_open_new_window).
        'Actions=new-window;',
        '',
        '[Desktop Action new-window]',
        'Name=New Window',
        `Exec=gjs -m ${script}`,
        '',
    ].join('\n'));
}

const windowsOf = id => global.display.list_all_windows()
    .filter(w => w.get_title()?.startsWith(`${id}-`));

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this.keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    }

    async click(x, y) {
        const now = () => GLib.get_monotonic_time();
        this.pointer.notify_absolute_motion(now(), x, y);
        await Scripting.sleep(60);
        this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(40);
        this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(120);
    }

    async key(keyval, pressed) {
        this.keyboard.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(10);
    }

    async tap(keyval, modifiers = [], pauseMs = 60) {
        for (const m of modifiers)
            await this.key(m, true); // eslint-disable-line no-await-in-loop
        await this.key(keyval, true);
        await this.key(keyval, false);
        for (const m of modifiers.reverse())
            await this.key(m, false); // eslint-disable-line no-await-in-loop
        if (pauseMs > 0)
            await Scripting.sleep(pauseMs);
    }

    async type(text) {
        for (const ch of text)
            await this.tap(Clutter.unicode_to_keysym(ch.codePointAt(0)), [], 10); // eslint-disable-line no-await-in-loop
        await Scripting.sleep(80);
    }
}

function names(spotlight) {
    return spotlight._results.map(r => r.app.get_id());
}

async function waitClosed(spotlight, what) {
    await waitFor(() => !spotlight.isOpen && !spotlight.visible, what);
}

// A 3-finger vertical swipe, through the overview's swipe tracker (or
// another one: Spotlight's own, while it is open and grabs the input).
// steps < 0 swipes down (towards Spotlight). With `stop`, the fingers rest
// before lifting (no fling).
async function swipe(steps, stop = false, tracker = Main.overview._swipeTracker) {
    const gesture = tracker._touchpadGesture;
    const monitor = Main.layoutManager.primaryMonitor;
    let time = Math.round(GLib.get_monotonic_time() / 1000);
    gesture.emit('begin', time, monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    const mid = {};
    for (let i = 0; i < Math.abs(steps); i++) {
        time += 16;
        gesture.emit('update', time, Math.sign(steps) * 20, 400);
        await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
        if (i === Math.floor(Math.abs(steps) / 2))
            mid.opacity = Main.spotlight._frame.opacity;
    }
    // Resting fingers: a real touchpad keeps sending updates with no motion.
    for (let i = 0; stop && i < 20; i++) {
        time += 16;
        gesture.emit('update', time, 0, 400);
        await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
    }
    time += 16;
    gesture.emit('end', time, 400);
    return mid;
}

// How much darker than the background the shadow makes the screen, every
// 4 px from just below the box's bottom edge down, at its center.
async function shadowProfile(spotlight) {
    await Scripting.sleep(300);
    const box = spotlight._box.get_transformed_extents();
    const x = Math.round(box.get_x() + box.get_width() / 2);
    const y = Math.round(box.get_y() + box.get_height());
    const stream = Gio.MemoryOutputStream.new_resizable();
    await new Shell.Screenshot().screenshot_area(x, y + 1, 1, 64, stream);
    stream.close(null);
    const pixbuf = GdkPixbuf.Pixbuf.new_from_stream(
        Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);
    const pixels = pixbuf.get_pixels();
    const stride = pixbuf.get_rowstride();
    const lum = row => pixels[row * stride] + pixels[row * stride + 1] + pixels[row * stride + 2];
    const bg = lum(pixbuf.get_height() - 1); // far below: the bare background
    const profile = [];
    for (let row = 0; row < 48; row += 4)
        profile.push(Math.round((bg - lum(row)) / 3));
    return profile;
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
    const spotlight = Main.spotlight;
    check(spotlight, 'Spotlight is enabled');
    check(!Main.overview._overview.controls._searchEntryBin.visible,
        'the overview has no search entry');
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    writeApp(TEST_ID, 'Turtle Spotlight Test');
    writeApp(OTHER_ID, 'Turtle Spotlight Other');
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(`${TEST_ID}.desktop`) &&
        appSystem.lookup_app(`${OTHER_ID}.desktop`), 'the test apps to be installed', 15000);

    const input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    await Scripting.sleep(300);
    // A new virtual pointer can start in the hot corner.
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    // Super+Space
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'Super+Space to open Spotlight');
    check(Main.actionMode === Shell.ActionMode.POPUP, 'Spotlight is modal');
    const box = spotlight._box.get_transformed_extents();
    check(box.get_x() >= monitor.x && box.get_x() + box.get_width() <= monitor.x + monitor.width &&
        Math.abs(box.get_x() + box.get_width() / 2 - (monitor.x + monitor.width / 2)) < 2,
    'it is centered on the monitor');
    check(!spotlight._list.visible, 'no results before typing');
    check(global.stage.key_focus === spotlight._text, 'the search box has the keyboard');
    await screenshot('empty');

    await input.type('turtle spotlight');
    const found = names(spotlight);
    check(found.length === 2 && found.includes(`${TEST_ID}.desktop`) && found.includes(`${OTHER_ID}.desktop`),
        `typing finds the apps (${found})`);
    check(spotlight._selected === 0, 'the top result is selected');
    await screenshot('results');
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 1, 'Down selects the next result');
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 0, 'Down wraps around');
    await input.tap(Clutter.KEY_Up);
    check(spotlight._selected === 1, 'Up wraps around');
    await input.type(' test');
    check(names(spotlight)[0] === `${TEST_ID}.desktop` && spotlight._selected === 0,
        `more text narrows the results (${names(spotlight)})`);

    // The pointer doesn't select: not when results appear under a resting
    // pointer, not when it moves over them.
    for (let i = 0; i < 5; i++)
        await input.tap(Clutter.KEY_BackSpace, [], 10);
    await Scripting.sleep(60);
    check(names(spotlight).length === 2, `two results again (${spotlight._text.text})`);
    const rowCenter = i => {
        const r = spotlight._results[i].get_transformed_extents();
        return [r.get_x() + r.get_width() / 2, r.get_y() + r.get_height() / 2];
    };
    const [rx, ry] = rowCenter(1);
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), rx, ry - 4);
    await Scripting.sleep(100);
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), rx, ry);
    await Scripting.sleep(200);
    check(spotlight._selected === 0, `moving over the second result doesn't select it (${spotlight._selected})`);
    await input.type('x'); // no results: the rows go away under the pointer
    check(names(spotlight).length === 0, 'no results for "turtle spotlightx"');
    await input.tap(Clutter.KEY_BackSpace); // and come back under it
    await Scripting.sleep(200);
    check(names(spotlight).length === 2 && spotlight._selected === 0,
        `results appearing under the pointer keep the top one selected (${spotlight._selected})`);
    check(spotlight._results.every(r => !r.hover && !r.has_style_pseudo_class('hover')),
        'the result under the pointer isn\'t highlighted');
    await screenshot('pointer-over-results');
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 1, 'the keyboard still selects');
    await input.tap(Clutter.KEY_Up);

    // Its shadow keeps its weight however tall the box is.
    check(!spotlight._box.get_theme_node().get_box_shadow(),
        'the box has no CSS box-shadow (St 9-slices it once the box is tall)');
    const withResults = await shadowProfile(spotlight);
    for (let i = 0; i < 16; i++)
        await input.tap(Clutter.KEY_BackSpace, [], 10);
    await Scripting.sleep(60);
    check(spotlight._text.text === '' && !spotlight._list.visible, 'cleared');
    const empty = await shadowProfile(spotlight);
    const diff = Math.max(...empty.map((d, i) => Math.abs(d - withResults[i])));
    check(withResults[0] > 4 && diff <= 3,
        `the shadow below the box looks the same with results (${withResults}) and without (${empty})`);

    // A click on a result opens that one.
    await input.type('turtle spotlight');
    const clicked = spotlight._results[1].app.get_id();
    const clickedId = clicked.replace(/\.desktop$/, '');
    await input.click(...rowCenter(1));
    await waitClosed(spotlight, 'a click on a result to close Spotlight');
    await waitFor(() => windowsOf(clickedId).length === 1, `a click to open ${clicked}`, 15000);
    check(true, 'a click on the second result opens it');
    windowsOf(clickedId).forEach(w => w.delete(global.display.get_current_time_roundtrip()));
    await waitFor(() => windowsOf(clickedId).length === 0, 'the clicked app\'s window to close');
    // Off the box again.
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + monitor.width / 2, monitor.y + monitor.height - 100);
    await Scripting.sleep(200);

    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Escape to close Spotlight');
    check(Main.actionMode === Shell.ActionMode.NORMAL, `Escape closes it (action mode ${Main.actionMode}, modals ${Main.modalCount})`);

    // Reopens empty; a click inside stays open, one outside closes it.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open again');
    check(spotlight._text.text === '', 'it reopens empty');
    const [ex, ey] = [box.get_x() + box.get_width() / 2, box.get_y() + 20];
    await input.click(ex, ey);
    check(spotlight.isOpen, 'a click in the box keeps it open');
    await input.click(monitor.x + 40, monitor.y + monitor.height - 40);
    await waitClosed(spotlight, 'a click outside to close Spotlight');
    check(true, 'a click outside closes it');

    // Enter opens the selected app.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.type('spotlight test');
    await input.tap(Clutter.KEY_Return);
    await waitClosed(spotlight, 'Enter to close Spotlight');
    await waitFor(() => windowsOf(TEST_ID).length === 1, 'the app to open its window', 15000);
    const first = windowsOf(TEST_ID)[0];
    await waitFor(() => global.display.focus_window === first, 'the new window to get focus');
    check(true, 'Enter launches the top result and closes Spotlight');

    // Enter on a running app brings its window back instead of a new one.
    first.minimize();
    await Scripting.sleep(300);
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.type('spotlight test');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => !first.minimized && global.display.focus_window === first,
        'the running app\'s window to come back');
    await Scripting.sleep(500);
    check(windowsOf(TEST_ID).length === 1, 'Enter on a running app shows its window');

    // Ctrl+Enter opens a new window.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.type('spotlight test');
    await input.tap(Clutter.KEY_Return, [Clutter.KEY_Control_L]);
    await waitFor(() => windowsOf(TEST_ID).length === 2, 'Ctrl+Enter to open a new window', 15000);
    check(true, 'Ctrl+Enter opens a new window');
    await waitClosed(spotlight, 'Spotlight to close');

    // It opens on the monitor of the focused window, and Super+Space toggles.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitClosed(spotlight, 'Super+Space to close Spotlight');
    check(true, 'Super+Space closes it again');

    // Super+A and the dock's Show Apps button open it too.
    await input.tap(Clutter.KEY_a, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Super+A to open Spotlight');
    check(!Main.overview.visible, 'Super+A opens Spotlight, not the app grid');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    const showApps = Main.dock.dash.showAppsButton;
    showApps.checked = true; // what a click on the toggle button does first
    showApps.emit('clicked', Clutter.BUTTON_PRIMARY);
    await waitFor(() => spotlight.isOpen, 'Show Apps to open Spotlight');
    check(!Main.overview.visible && !showApps.checked, 'the dock\'s Show Apps button opens Spotlight');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    // Typing in the overview starts a Spotlight search.
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    await Scripting.sleep(300);
    await input.type('t');
    await waitFor(() => spotlight.isOpen, 'typing in the overview to open Spotlight');
    check(spotlight._text.text === 't', `the typed key starts the search ("${spotlight._text.text}")`);
    await input.type('urtle spotlight');
    check(names(spotlight).length === 2, 'and the rest goes to the search box');
    await screenshot('overview');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Escape to close Spotlight in the overview');
    check(Main.overview.visible, 'Escape closes Spotlight but not the overview');
    await input.type('turtle spotlight test');
    await waitFor(() => spotlight.isOpen, 'Spotlight to open from the overview again');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => !Main.overview.visible && !spotlight.isOpen, 'opening an app to leave the overview');
    check(true, 'opening an app from Spotlight leaves the overview');
    await Scripting.sleep(500);

    // A 3-finger swipe down opens it, following the fingers.
    const mid = await swipe(-30);
    check(mid.opacity > 0 && mid.opacity < 255, `Spotlight fades in with the swipe (${mid.opacity})`);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'a swipe down to open Spotlight');
    check(!Main.overview.visible, 'a swipe down opens Spotlight, not the overview');
    await screenshot('swiped');

    // While it is open, a swipe up closes it, following the fingers, and
    // doesn't open the overview.
    check(global.stage.get_grab_actor() === spotlight &&
        Main.actionMode === Shell.ActionMode.POPUP,
    'open, Spotlight grabs the input (the overview\'s swipe tracker doesn\'t get it)');
    await swipe(4, true, spotlight._swipeTracker);
    await Scripting.sleep(600);
    check(spotlight.isOpen && spotlight._frame.opacity === 255,
        `a short swipe up snaps back open (open ${spotlight.isOpen}, opacity ${spotlight._frame.opacity})`);
    const up = await swipe(30, false, spotlight._swipeTracker);
    check(up.opacity > 0 && up.opacity < 255, `Spotlight fades out with a swipe up (${up.opacity})`);
    await waitClosed(spotlight, 'a swipe up to close Spotlight');
    await Scripting.sleep(400);
    check(!Main.overview.visible && Main.actionMode === Shell.ActionMode.NORMAL,
        `a swipe up closes Spotlight and doesn't open the overview (overview ${Main.overview.visible}, mode ${Main.actionMode})`);

    // Opened from the overview, a swipe up closes it and the overview stays.
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    await Scripting.sleep(300);
    await input.type('t');
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'typing in the overview to open Spotlight');
    await swipe(30, false, spotlight._swipeTracker);
    await waitClosed(spotlight, 'a swipe up to close Spotlight in the overview');
    await Scripting.sleep(400);
    check(Main.overview.visible && Main.actionMode === Shell.ActionMode.OVERVIEW,
        'a swipe up closes Spotlight over the overview, which stays');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');

    await swipe(-4, true);
    await Scripting.sleep(600);
    check(!spotlight.isOpen && !spotlight.visible, `a short swipe down snaps back (open ${spotlight.isOpen}, visible ${spotlight.visible}, opacity ${spotlight._frame.opacity}, gesture ${spotlight._gesture})`);
    await swipe(30);
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'a swipe up to open the overview');
    check(!spotlight.isOpen && !spotlight.visible, 'a swipe up still opens the overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');

    // Two monitors: the swipe opens it where the pointer is, the keyboard
    // where the focused window is.
    const monitorsChanged = new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await monitorsChanged;
    await Scripting.sleep(500);
    const monitors = Main.layoutManager.monitors;
    check(monitors.length === 2, 'two monitors');
    const primary = Main.layoutManager.primaryIndex;
    const other = monitors[1 - primary];
    const focused = windowsOf(TEST_ID)[0];
    focused.move_to_monitor(primary);
    focused.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => global.display.focus_window === focused && focused.get_monitor() === primary,
        'a focused window on the primary monitor');
    const onMonitor = m => {
        const [x] = spotlight._box.get_transformed_position();
        const [w] = spotlight._box.get_transformed_size();
        return Math.abs(x + w / 2 - (m.x + m.width / 2)) < 2;
    };
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        other.x + other.width / 2, other.y + other.height / 2);
    await Scripting.sleep(300);
    await swipe(-30);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'a swipe down on the other monitor');
    check(onMonitor(other), 'a swipe opens it on the monitor with the pointer');
    await screenshot('swiped-other-monitor');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Super+Space to open Spotlight');
    check(onMonitor(monitors[primary]),
        'Super+Space opens it on the monitor of the focused window, not the pointer\'s');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    for (const w of [...windowsOf(TEST_ID), ...windowsOf(OTHER_ID)])
        w.delete(global.display.get_current_time_roundtrip());
    await Scripting.sleep(500);
    console.log('spotlight test: all checks passed');
}
