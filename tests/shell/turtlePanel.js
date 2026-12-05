// turtle-shell: checks the turtle panel layout headless, with two monitors
// and a real GTK4 client window: the clock on the left, the primary
// monitor's workspace indicator in the center, no Activities button, and
// notification banners that slide in from the left edge. Run with
// TURTLE_PANEL=1 and TURTLE_PER_MONITOR_WORKSPACES=1 (tests/meson.build).
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

export var METRICS = {};

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const APP_ID = 'org.turtle.PanelTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: 'PanelTest',
        default_width: 500, default_height: 360}).present();
});
app.run([]);
`;

const display = global.display;
let vws, panel, input, keyboard;
let shot = 0;

function check(condition, message) {
    if (!condition)
        throw new Error(`panel test failed: ${message}`);
    console.log(`panel test ok: ${message}`);
}

async function waitFor(predicate, message, timeoutMs = 5000) {
    const end = GLib.get_monotonic_time() + timeoutMs * 1000;
    while (!predicate()) {
        if (GLib.get_monotonic_time() > end)
            throw new Error(`panel test failed: timed out waiting for ${message}`);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(10);
    }
}

async function settle() {
    await Scripting.sleep(150);
    await Scripting.waitLeisure();
}

async function screenshot(name) {
    const dir = GLib.getenv('TURTLE_SCREENSHOT_DIR');
    if (!dir)
        return;
    shot++;
    const file = Gio.File.new_for_path(`${dir}/panel-${String(shot).padStart(2, '0')}-${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Shell.Screenshot().screenshot(false, stream);
    stream.close(null);
}

function rect(actor) {
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return {x, y, w, h};
}

function center(actor) {
    const {x, y, w, h} = rect(actor);
    return [x + w / 2, y + h / 2];
}

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async move(x, y, delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(delay);
    }

    async click([x, y]) {
        await this.move(x, y, 250);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.PRESSED);
        await Scripting.sleep(100);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.RELEASED);
        await Scripting.sleep(200);
    }

    async scroll(direction) {
        this.pointer.notify_discrete_scroll(GLib.get_monotonic_time(), direction,
            Clutter.ScrollSource.WHEEL);
        await Scripting.sleep(100);
    }
}

async function key(keyval) {
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
    await Scripting.sleep(30);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    await Scripting.sleep(100);
}

function waitOverview(signal) {
    return new Promise(resolve => {
        const id = Main.overview.connect(signal, () => {
            Main.overview.disconnect(id);
            resolve();
        });
    });
}

async function hideOverview() {
    if (Main.overview.visible) {
        const hidden = waitOverview('hidden');
        Main.overview.hide();
        await hidden;
    }
    await settle();
}

function testLayout() {
    const {statusArea} = panel;
    check(!statusArea.activities, 'no Activities button');

    const dateMenu = statusArea.dateMenu;
    const indicator = statusArea.workspaceIndicator;
    check(panel._leftBox.contains(dateMenu.container), 'the clock is in the left box');
    check(panel._centerBox.contains(indicator.container),
        'the workspace indicator is in the center box');
    check(panel._rightBox.contains(statusArea.quickSettings.container),
        'quick settings stay on the right');

    const p = rect(panel);
    const clock = rect(dateMenu);
    check(clock.x - p.x < 20, `the clock starts at the left edge (x=${clock.x})`);
    check(!dateMenu._indicatorPad.visible, 'no centering pad before the clock');

    const [cx] = center(indicator);
    check(Math.abs(cx - (p.x + p.w / 2)) < 2,
        `the indicator is centered (${cx} of ${p.w})`);
}

function dotsOf(indicator) {
    const groups = indicator._workspaceIndicators._groups;
    return {groups, dots: groups[0]?.indicators._getActiveIndicators().length};
}

async function testIndicator() {
    const indicator = panel.statusArea.workspaceIndicator;
    const primary = Main.layoutManager.primaryIndex;
    let {groups, dots} = dotsOf(indicator);
    check(groups.length === 1 && groups[0].monitor === primary,
        'one group of dots, for the primary monitor');
    check(dots === vws.getCount(primary),
        `a dot per workspace of the primary monitor (${dots})`);

    // Clicks anywhere on it toggle the overview: near each end and the middle.
    const {x, y, w, h} = rect(indicator);
    for (const at of [[x + 3, y + h / 2], [x + w / 2, y + h / 2], [x + w - 3, y + 2]]) {
        const shown = waitOverview('shown');
        // eslint-disable-next-line no-await-in-loop
        await input.click(at);
        // eslint-disable-next-line no-await-in-loop
        await shown;
        check(Main.overview.visible && indicator.has_style_pseudo_class('checked'),
            `a click at ${Math.round(at[0] - x)},${Math.round(at[1] - y)} enters the overview`);
        // eslint-disable-next-line no-await-in-loop
        await settle();
        const hidden = waitOverview('hidden');
        // eslint-disable-next-line no-await-in-loop
        await input.click(at);
        // eslint-disable-next-line no-await-in-loop
        await hidden;
        check(!Main.overview.visible, 'a second click leaves it');
        // eslint-disable-next-line no-await-in-loop
        await settle();
    }

    // The keyboard: focus it (as Ctrl+Alt+Tab does) and press Return.
    indicator.grab_key_focus();
    const shown = waitOverview('shown');
    await key(Clutter.KEY_Return);
    await shown;
    check(Main.overview.visible, 'Return on the focused indicator enters the overview');
    await screenshot('overview');
    await hideOverview();

    // Scrolling switches the primary monitor only.
    const other = 1 - primary;
    const before = vws.getActive(other);
    await input.move(...center(indicator), 250);
    await input.scroll(Clutter.ScrollDirection.DOWN);
    await waitFor(() => vws.getActive(primary) === 1, 'scroll down switches');
    check(vws.getActive(other) === before, 'scrolling leaves the other monitor alone');
    await settle();
    ({dots} = dotsOf(indicator));
    check(dots === vws.getCount(primary), `the dots follow (${dots})`);
    const {adjustment} = indicator._workspaceIndicators._groups[0];
    await waitFor(() => Math.abs(adjustment.value - 1) < 0.01, 'the active dot moves');
    await screenshot('scrolled');

    await Scripting.sleep(300); // the scroll rate limit
    await input.scroll(Clutter.ScrollDirection.UP);
    await waitFor(() => vws.getActive(primary) === 0, 'scroll up switches back');
    check(true, 'scroll up switches back');
    await settle();
}

async function testClock() {
    const dateMenu = panel.statusArea.dateMenu;
    await input.click(center(dateMenu));
    await waitFor(() => dateMenu.menu.isOpen, 'the date menu');
    await settle();
    const box = rect(dateMenu.menu.box);
    check(box.x - rect(panel).x < 40, `the date menu opens at the left (x=${box.x})`);
    await screenshot('date-menu');
    dateMenu.menu.close();
    await settle();
}

async function testBanner() {
    const tray = Main.messageTray;
    const bin = tray._bannerBin;
    check(tray.bannerAlignment === Clutter.ActorAlign.START, 'banners sit at the left');

    // Every translation the banner goes through, to check the whole path.
    let path = [];
    bin.connectObject('notify::translation-x', () => path.push(bin.translation_x), bin);
    const slidPast = (from, to) => path.some(v => v < from) &&
        path.some(v => v > from + 40 && v < to - 20);

    const source = new MessageTray.Source({title: 'Turtle test', iconName: 'dialog-information-symbolic'});
    tray.add(source);
    const notification = new MessageTray.Notification({
        source,
        title: 'Hello from the left',
        body: 'This banner slides in from the left edge.',
    });
    source.addNotification(notification);

    await waitFor(() => tray._notificationState === MessageTray.State.SHOWN, 'the banner is shown');
    await settle();
    const width = rect(tray._banner).w;
    check(Math.min(...path) <= -width && slidPast(-width, 0) && bin.y === 0,
        `the banner slides in from past the left edge (from ${Math.round(Math.min(...path))}, ` +
        `${path.length} steps, width ${Math.round(width)})`);
    const banner = rect(tray._banner);
    const panelRect = rect(panel);
    check(bin.translation_x === 0 && banner.x - panelRect.x < 30 &&
        banner.y >= panelRect.y + panelRect.h,
        `the banner rests top-left under the panel (${Math.round(banner.x)},${Math.round(banner.y)})`);
    await screenshot('banner');

    // It leaves through the left edge too.
    path = [];
    tray._expireNotification();
    await waitFor(() => tray._notificationState === MessageTray.State.HIDDEN, 'the banner is gone');
    check(Math.min(...path) <= -width && slidPast(-width, 0) && bin.y === 0,
        `the banner leaves through the left edge (to ${Math.round(Math.min(...path))})`);
    bin.disconnectObject(bin);
    source.destroy();
    await settle();
}

export async function run() {
    if (!Main.layoutManager._startingUp) {
        await Scripting.sleep(0);
    } else {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();
    await hideOverview();
    vws = Main.virtualWorkspaces;
    panel = Main.panel;
    check(vws && Main.sessionMode.panel.center.includes('workspaceIndicator'),
        'per-monitor workspaces and the turtle panel are on');

    const seat = global.stage.context.get_backend().get_default_seat();
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    input = new Input();
    const m0 = Main.layoutManager.primaryMonitor;
    await input.move(m0.x + m0.width / 2, m0.y + m0.height / 2, 300);
    await hideOverview();

    const monitorsChanged = new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await monitorsChanged;
    await settle();
    check(display.get_n_monitors() === 2, 'two monitors');

    // A window on the primary monitor, so it has a second (empty) workspace.
    const dir = GLib.dir_make_tmp('turtle-panel-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    const find = () => display.list_all_windows().find(w => w.get_title() === 'PanelTest');
    await waitFor(() => find() && vws.getWorkspaceOf(find()) !== undefined, 'the test window', 10000);
    find().move_to_monitor(Main.layoutManager.primaryIndex);
    await settle();
    await waitFor(() => vws.getCount(Main.layoutManager.primaryIndex) === 2, 'two workspaces');
    await screenshot('desktop');

    testLayout();
    await testIndicator();
    await testClock();
    await testBanner();

    find()?.delete(display.get_current_time_roundtrip());
    await settle();
    console.log('panel test: all checks passed');
}
