/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks picture-in-picture windows (js/ui/turtle/pip.js)
// headless, with real GTK4 client windows of one app: a main window and a
// window titled "Picture-in-Picture". Run with TURTLE_PIP=1
// TURTLE_PER_MONITOR_WORKSPACES=1 (set by tests/meson.build).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {appWindows} from 'resource:///org/gnome/shell/ui/turtle/dockApps.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.turtle.PipTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {});
app.connect('startup', () => {
    app.hold();
    const a = new Gio.SimpleAction({name: 'open', parameter_type: new GLib.VariantType('s')});
    a.connect('activate', (_a, p) => {
        const title = p.unpack();
        const pip = title === 'Picture-in-Picture';
        const w = new Gtk.ApplicationWindow({application: app, title,
            default_width: pip ? 320 : 500, default_height: pip ? 180 : 360});
        w.present();
    });
    app.add_action(a);
});
app.run([]);
`;

const display = global.display;
const rt = () => display.get_current_time_roundtrip();
let vws, pip, settings;

const {check, waitFor, settle, screenshot} = createTestHelpers('pip test', {
    shotPrefix: 'pip',
    pollMs: 20,
});

function find(title) {
    return display.list_all_windows().find(w => w.get_title() === title);
}

function clientOpen(title) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(APP_ID, `/${APP_ID.replaceAll('.', '/')}`,
            'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', ['open', [new GLib.Variant('s', title)], {}]),
            null, Gio.DBusCallFlags.NONE, -1, null,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}

async function openWindow(title) {
    await clientOpen(title);
    await waitFor(() => find(title)?.get_compositor_private() && !find(title).is_hidden(),
        `window ${title} to show`);
    await settle(300);
    return find(title);
}

function waitForSignal(obj, signal) {
    return new Promise(resolve => {
        const id = obj.connect(signal, () => {
            obj.disconnect(id);
            resolve();
        });
    });
}

async function showOverview() {
    if (Main.overview.visible)
        return;
    const shown = waitForSignal(Main.overview, 'shown');
    Main.overview.show();
    await shown;
    await settle();
}

async function hideOverview() {
    if (!Main.overview.visible)
        return;
    const hidden = waitForSignal(Main.overview, 'hidden');
    Main.overview.hide();
    await hidden;
    await settle();
}

// The overview's preview of a window, or null.
function overviewPreview(win) {
    const search = actor => {
        if (actor.metaWindow === win && actor.constructor.name.includes('WindowPreview'))
            return actor;
        for (const child of actor.get_children()) {
            const found = search(child);
            if (found)
                return found;
        }
        return null;
    };
    return search(Main.layoutManager.overviewGroup);
}

const near = (a, b, tolerance = 3) => Math.abs(a - b) <= tolerance;

async function testDetection(M, P) {
    await waitFor(() => pip.isPip(P) && P.is_above() && P.is_on_all_workspaces(),
        'the PiP to be made always on top and on all workspaces');
    check(!pip.isPip(M) && !M.is_above() && !M.is_on_all_workspaces(), 'the main window is left alone');

    // Live settings: what was turned on is turned off again.
    settings.set_boolean('always-on-top', false);
    await settle();
    check(!P.is_above() && P.is_on_all_workspaces(), 'always-on-top off: no longer above');
    settings.reset('always-on-top');
    await settle();
    check(P.is_above(), 'always-on-top back on');

    settings.set_strv('titles', ['Something else']);
    await settle();
    check(!pip.isPip(P) && !P.is_above() && !P.is_on_all_workspaces(),
        'a title no longer listed: an ordinary window again');
    settings.reset('titles');
    await waitFor(() => pip.isPip(P) && P.is_above() && P.is_on_all_workspaces(), 'PiP again');
}

async function testFocus(M, P) {
    M.activate(rt());
    await settle();
    check(display.focus_window === M, 'the main window has the focus');

    // Activated without a click (e.g. mutter focusing a new window): the
    // focus goes back.
    P.activate(rt());
    await settle(300);
    check(display.focus_window === M, `activating the PiP doesn't keep the focus there (${display.focus_window?.get_title()})`);

    // Chosen explicitly (Super+Tab with PiPs listed, a notification): it
    // keeps the focus.
    Main.activateWindow(P, rt());
    await settle(300);
    check(display.focus_window === P, 'Main.activateWindow() gives the PiP the focus');
    M.activate(rt());
    await settle();

    // A click on it: it has the focus while the button is down, and gives
    // it back on release (click-focus 'return').
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const f = P.get_frame_rect();
    const [cx, cy] = [f.x + f.width / 2, f.y + f.height / 2];
    // A new virtual pointer starts at (0, 0), in the hot corner.
    pointer.notify_absolute_motion(now(), cx, cy);
    await settle(300);
    await hideOverview();
    pointer.notify_absolute_motion(now(), cx, cy);
    await settle(300);
    pointer.notify_absolute_motion(now(), cx, cy);
    await settle(200);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await waitFor(() => display.focus_window === P, 'a click to focus the PiP', 2000);
    await settle(200);
    check(display.focus_window === P, 'the PiP keeps the focus while the button is held');
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await waitFor(() => display.focus_window === M, 'the focus to return on release', 2000);
    check(true, 'releasing the click gives the focus back to the main window');

    settings.set_string('click-focus', 'keep');
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await settle(100);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await settle(400);
    check(display.focus_window === P, 'click-focus keep: the PiP keeps the focus after a click');

    // Super+Tab with the focus on the PiP: not listed, the first press
    // goes to the window used before it.
    const popup = new AltTab.WindowSwitcherPopup();
    const listed = popup._items.map(item => item.window);
    check(listed.includes(M) && !listed.includes(P), 'the PiP is not in the window switcher');
    // (As show() does, without its modal grab.)
    if (!popup._switcherList.get_parent())
        popup.add_child(popup._switcherList);
    popup._initialSelection(false, 'switch-windows');
    check(popup._items[popup._selectedIndex]?.window === M,
        'with the focus on the PiP the first press selects the previous window');
    popup.destroy();
    settings.reset('click-focus');

    pointer.notify_absolute_motion(now(), 10, 300);
    M.activate(rt());
    await settle();
}

async function testDockAndActivation(M, P) {
    const tracker = Shell.WindowTracker.get_default();
    const app = tracker.get_window_app(M);
    check(app && tracker.get_window_app(P) === app, `both windows belong to one app (${app?.get_id()})`);
    let windows = appWindows(app);
    check(windows.includes(M) && !windows.includes(P), 'the dock leaves the PiP out (dots, picker)');
    settings.set_boolean('hide-from-dock', false);
    windows = appWindows(app);
    check(windows.includes(P), 'hide-from-dock off: the dock lists it');
    settings.reset('hide-from-dock');

    // The main window parked on another workspace: activating the app goes
    // there, not to the PiP (which is on every workspace).
    vws.switchMonitor(0, 1, {animate: false});
    await settle(300);
    check(vws.getActive(0) === 1 && M.is_hidden() && !P.is_hidden(),
        'on workspace 2 the PiP stays, the main window is parked');
    check(display.focus_window !== P, 'switching workspaces doesn\'t focus the PiP');
    // (Outside an input event: a real timestamp, as a dock click has.)
    app.activate_full(-1, rt());
    await settle(400);
    check(vws.getActive(0) === 0 && display.focus_window === M,
        `activating the app goes to the main window (ws ${vws.getActive(0)}, focus ${display.focus_window?.get_title()})`);
}

async function testSlide(P) {
    vws.switchMonitor(0, 1, {animate: true});
    await Scripting.sleep(80);
    const overlay = Main.layoutManager.uiGroup.get_children().find(a => a.name === 'turtle-vws-switch');
    const actor = P.get_compositor_private();
    check(overlay?.get_children().some(c => c instanceof Clutter.Clone && c.source === actor),
        'the PiP stays above the sliding workspaces');
    await screenshot('slide');
    await Scripting.sleep(500);
    await settle();
    vws.switchMonitor(0, 0, {animate: false});
    await settle();
}

async function testOverview(M, P, O) {
    const mon = Main.layoutManager.primaryMonitor;
    P.move_frame(true, mon.x + mon.width - 400, mon.y + mon.height - 330);
    await settle(300);
    await screenshot('desktop');

    await showOverview();
    const layer = pip.overviewLayer;
    const clone = layer?.cloneOf(P);
    check(clone, 'the PiP floats above the overview');
    check(!overviewPreview(P), 'the PiP has no window preview in the overview');
    check(overviewPreview(M), 'the main window has its preview');
    check(overviewPreview(O), 'a window on all workspaces shows on the workspace shown');
    const scale = settings.get_double('overview-corner-scale');
    const margin = settings.get_int('overview-corner-margin');
    const actor = P.get_compositor_private();
    const f = P.get_frame_rect();
    const frameRight = clone.x + (f.x - actor.x + f.width) * clone.scale_x;
    const frameBottom = clone.y + (f.y - actor.y + f.height) * clone.scale_y;
    check(near(clone.scale_x, scale, 0.01), `pushed away it is smaller (${clone.scale_x})`);
    check(near(frameRight, mon.x + mon.width - margin) && near(frameBottom, mon.y + mon.height - margin),
        `pushed into the bottom right corner (${Math.round(frameRight)},${Math.round(frameBottom)})`);
    await screenshot('overview-corner');

    layer.toggle();
    await Scripting.sleep(500);
    check(near(clone.scale_x, 1, 0.01) && near(clone.x, actor.x) && near(clone.y, actor.y),
        'clicked, it comes back to its place');
    await screenshot('overview-back');
    layer.toggle();
    await Scripting.sleep(500);
    check(near(clone.scale_x, scale, 0.01), 'clicked again, pushed away again');

    settings.set_string('other-sticky', 'like-pip');
    await settle();
    check(pip.overviewLayer?.cloneOf(O) && !overviewPreview(O),
        'other-sticky like-pip: the window on all workspaces floats like a PiP');
    settings.reset('other-sticky');
    await settle();
    check(!pip.overviewLayer?.cloneOf(O), 'other-sticky regular again');
    await hideOverview();
    check(!pip.overviewLayer, 'the overview layer is gone with the overview');
}

async function testDock(P) {
    const actor = P.get_compositor_private();
    settings.set_string('dock', 'pip-over');
    await settle();
    check(actor.get_parent() === global.top_window_group, 'pip-over: the PiP is drawn above the chrome');
    settings.set_string('dock', 'dodge');
    await settle();
    check(actor.get_parent() === global.window_group, 'dodge: the PiP is among the windows again');

    const dash = Main.dock?.dashRect;
    if (!dash || dash.width <= 0) {
        console.log('pip test: no dock, skipping pip-avoids');
        return;
    }
    settings.set_string('dock', 'pip-avoids');
    P.move_frame(true, dash.x, dash.y);
    await waitFor(() => P.get_frame_rect().y + P.get_frame_rect().height <= dash.y,
        'the PiP to move above the dock', 2000);
    check(true, `pip-avoids: a PiP dropped on the dock moves above it (y ${P.get_frame_rect().y})`);
    settings.reset('dock');
    await settle();
}

export async function run() {
    if (Main.layoutManager._startingUp)
        await waitForSignal(Main.layoutManager, 'startup-complete');
    await hideOverview();
    vws = Main.virtualWorkspaces;
    pip = Main.pip;
    check(vws && pip, 'per-monitor workspaces and PiP handling are on');
    settings = pip.settings;

    const dir = GLib.dir_make_tmp('turtle-pip-XXXXXX');
    const clientPath = `${dir}/client.js`;
    GLib.file_set_contents(clientPath, CLIENT);
    const client = Gio.Subprocess.new(['gjs', '-m', clientPath], Gio.SubprocessFlags.NONE);
    try {
        await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [APP_ID]),
            null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack()[0], 'test client');

        const M = await openWindow('PipTest-Main');
        const P = await openWindow('Picture-in-Picture');
        await settle(300);
        check(display.focus_window === M,
            `opening the PiP leaves the focus on the main window (${display.focus_window?.get_title()})`);

        await testDetection(M, P);
        await testFocus(M, P);
        await testDockAndActivation(M, P);
        await testSlide(P);
        // An ordinary window the user put on all workspaces (opened last:
        // being on every workspace, app activation would prefer it).
        const O = await openWindow('PipTest-Sticky');
        O.stick();
        O.move_frame(true, 40, 80);
        M.activate(rt());
        await settle();
        await testOverview(M, P, O);
        await testDock(P);
        console.log('pip test: all checks passed');
    } finally {
        for (const key of settings.settings_schema.list_keys())
            settings.reset(key);
        client.force_exit();
        await settle();
    }
}
