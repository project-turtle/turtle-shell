/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks picture-in-picture windows (js/ui/turtle/pip.js)
// headless, with real GTK4 client windows of one app: a main window and a
// window titled "Picture-in-Picture", the window menu, and a tag-along
// window (on all workspaces) in the overview and the desktop's switch
// animation. Run with TURTLE_PIP=1
// TURTLE_PER_MONITOR_WORKSPACES=1 (set by tests/meson.build).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {appWindows} from 'resource:///org/gnome/shell/ui/turtle/dockApps.js';
import {WindowMenu} from 'resource:///org/gnome/shell/ui/windowMenu.js';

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

// What fn(items) returns for the items of a window's menu.
function withMenu(win, fn) {
    const source = new St.Widget();
    Main.uiGroup.add_child(source);
    const menu = new WindowMenu(win, source);
    try {
        return fn(menu._getMenuItems().filter(item => item.label?.text));
    } finally {
        menu.destroy();
        source.destroy();
    }
}

// The labels of a window's menu items.
const menuOf = win => withMenu(win, items => items.map(item => item.label.text));
// Whether the item is checked.
const checked = (win, label) => withMenu(win, items =>
    items.find(item => item.label.text === label)?._ornament === PopupMenu.Ornament.CHECK);
// Chooses the item.
const choose = (win, label) => withMenu(win, items =>
    items.find(item => item.label.text === label).activate(Clutter.get_current_event()));

async function testWindowMenu(M, P) {
    const want = 'Take Screenshot,Hide,Maximize,Full Screen,Pin to Top,Tag Along,Close';
    check(menuOf(M).join() === want, `the window menu: ${want} (${menuOf(M).join()})`);
    check(menuOf(P).join() === 'Take Screenshot,Maximize,Full Screen,Close',
        `a PiP's menu has no Hide, no Pin to Top, nor Tag Along while its setting decides (${menuOf(P).join()})`);

    // Full Screen works as Super+F.
    choose(M, 'Full Screen');
    await waitFor(() => M.is_fullscreen(), 'Full Screen to make the window full screen');
    check(checked(M, 'Full Screen'), 'Full Screen makes the window full screen, and is then checked');
    choose(M, 'Full Screen');
    await waitFor(() => !M.is_fullscreen(), 'Full Screen again to leave full screen');
    check(!checked(M, 'Full Screen'), 'chosen again, it leaves full screen');
    await settle();

    // Going full screen turns Pin to Top and Tag Along off (both greyed
    // out while full screen).
    M.make_above();
    M.stick();
    await waitFor(() => M.is_above() && M.is_on_all_workspaces(), 'M pinned and tagging along');
    choose(M, 'Full Screen');
    await waitFor(() => M.is_fullscreen(), 'Full Screen');
    await waitFor(() => !M.is_above() && !M.is_on_all_workspaces(),
        'going full screen to turn off Pin to Top and Tag Along');
    check(true, 'going full screen turns off Pin to Top and Tag Along');
    const sensitive = label => withMenu(M, items =>
        items.find(item => item.label.text === label)?.sensitive);
    check(!sensitive('Pin to Top') && !sensitive('Tag Along'),
        'while full screen, Pin to Top and Tag Along are greyed out');
    M.unmake_fullscreen();
    await waitFor(() => !M.is_fullscreen(), 'M to leave full screen');
    check(sensitive('Pin to Top') && sensitive('Tag Along') && !M.is_above(),
        'out of full screen they are available again (and stay off)');
    // Maximized too.
    M.make_above();
    M.stick();
    await waitFor(() => M.is_above() && M.is_on_all_workspaces(), 'M pinned and tagging along');
    M.maximize();
    await waitFor(() => M.is_maximized() && !M.is_above() && !M.is_on_all_workspaces(),
        'maximizing to turn off Pin to Top and Tag Along');
    check(!sensitive('Pin to Top') && !sensitive('Tag Along'),
        'maximizing turns off Pin to Top and Tag Along, greyed out while maximized');
    M.unmaximize();
    await waitFor(() => !M.is_maximized(), 'M to unmaximize');
    await settle();
    // A PiP gets them back as it leaves full screen.
    P.make_fullscreen();
    await waitFor(() => P.is_fullscreen() && !P.is_above() && !P.is_on_all_workspaces(),
        'a full screen PiP not on top nor tagging along');
    check(true, 'a PiP going full screen is no longer on top nor tagging along');
    P.unmake_fullscreen();
    await waitFor(() => !P.is_fullscreen() && P.is_above() && P.is_on_all_workspaces(),
        'the PiP back on top and tagging along');
    check(true, 'out of full screen the PiP is on top and tags along again');
    P.maximize();
    await waitFor(() => P.is_maximized() && !P.is_above(), 'a maximized PiP not on top');
    P.unmaximize();
    await waitFor(() => !P.is_maximized() && P.is_above() && P.is_on_all_workspaces(),
        'the PiP back on top and tagging along after maximized');
    check(true, 'a maximized PiP is not on top; unmaximized it is again');

    // A PiP can't be hidden: Super+H does nothing, and hidden anyway it
    // shows again.
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const superH = async () => {
        const now = () => GLib.get_monotonic_time();
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_h, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_h, Clutter.KeyState.RELEASED);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await settle(300);
    };
    let pipHidden = 0;
    const hiddenId = P.connect('notify::minimized', () => (pipHidden += P.minimized ? 1 : 0));
    Main.activateWindow(P, rt());
    await waitFor(() => display.focus_window === P, 'the PiP to have the focus');
    await superH();
    check(pipHidden === 0 && !P.minimized, `Super+H doesn't hide a PiP (${pipHidden})`);
    P.minimize();
    await waitFor(() => !P.minimized, 'a hidden PiP to show again');
    check(true, 'a PiP hidden anyway shows again');
    P.disconnect(hiddenId);
    M.activate(rt());
    await waitFor(() => display.focus_window === M, 'the main window to have the focus');
    await superH();
    await waitFor(() => M.minimized, 'Super+H to hide the main window');
    check(true, 'Super+H still hides other windows');
    M.unminimize();
    M.activate(rt());
    await settle(500);

    choose(M, 'Pin to Top');
    await waitFor(() => M.is_above(), 'Pin to Top to keep the window on top');
    check(checked(M, 'Pin to Top'), 'Pin to Top keeps the window on top, and is then checked');
    choose(M, 'Pin to Top');
    await waitFor(() => !M.is_above(), 'Pin to Top again to unpin');
    check(!checked(M, 'Pin to Top'), 'chosen again, it unpins');

    // How it looks.
    const f = M.get_frame_rect();
    Main.wm._windowMenuManager.showWindowMenuForWindow(M, Meta.WindowMenuType.WM,
        new Mtk.Rectangle({x: f.x + 60, y: f.y + 20, width: 1, height: 1}));
    await settle(400);
    await screenshot('window-menu');
    Main.wm._windowMenuManager._manager.activeMenu?.close();
    await settle(300);

    settings.set_boolean('all-workspaces', false);
    await settle();
    check(menuOf(P).includes('Tag Along'), 'with tag along off for PiPs, the PiP\'s menu has Tag Along');
    settings.reset('all-workspaces');
    await waitFor(() => P.is_on_all_workspaces(), 'the PiP to tag along again');
}

async function testDetection(M, P) {
    await waitFor(() => pip.isPip(P) && P.is_above() && P.is_on_all_workspaces(),
        'the PiP to be made always on top and on all workspaces');
    check(!pip.isPip(M) && !M.is_above() && !M.is_on_all_workspaces(), 'the main window is left alone');

    // Live settings: what was turned on is turned off again.
    settings.set_boolean('all-workspaces', false);
    await settle();
    check(P.is_above() && !P.is_on_all_workspaces(), 'all-workspaces off: on one workspace, still above');
    settings.reset('all-workspaces');
    await settle();
    check(P.is_on_all_workspaces(), 'all-workspaces back on');

    settings.set_strv('titles', ['Something else']);
    await settle();
    check(!pip.isPip(P) && !P.is_above() && !P.is_on_all_workspaces(),
        'a title no longer listed: an ordinary window again');
    settings.reset('titles');
    await waitFor(() => pip.isPip(P) && P.is_above() && P.is_on_all_workspaces(), 'PiP again');
}

async function testFocus(M, P, pointer) {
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

    // A click on it: it has the focus until the pointer leaves it.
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
    await settle(400);
    check(display.focus_window === P, 'and once it is released, with the pointer on it');
    pointer.notify_absolute_motion(now(), cx + 40, cy + 20);
    await settle(300);
    check(display.focus_window === P, 'moving over it changes nothing');
    pointer.notify_absolute_motion(now(), f.x + f.width + 60, f.y + f.height + 60);
    await waitFor(() => display.focus_window === M, 'the focus to return as the pointer leaves', 2000);
    check(true, 'the pointer leaving it gives the focus back to the main window');
    pointer.notify_absolute_motion(now(), cx, cy);
    await settle(300);
    check(display.focus_window === M, 'the pointer over it alone doesn\'t focus it');

    // Pressed on it and let go of elsewhere: only then.
    pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
    await waitFor(() => display.focus_window === P, 'a press to focus the PiP', 2000);
    pointer.notify_absolute_motion(now(), f.x + f.width + 60, f.y + f.height + 60);
    await settle(300);
    check(display.focus_window === P, 'it keeps the focus while the button is held, wherever the pointer is');
    pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
    await waitFor(() => display.focus_window === M, 'the focus to return on release outside', 2000);
    check(true, 'and gives it back once released outside');

    // Super+Tab with the focus on the PiP: not listed, the first press
    // goes to the window used before it.
    Main.activateWindow(P, rt());
    await settle(300);
    check(display.focus_window === P, 'the PiP has the focus again');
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

    pointer.notify_absolute_motion(now(), 10, 300);
    M.activate(rt());
    await settle();
}

async function testDockAndActivation(M, P) {
    const tracker = Shell.WindowTracker.get_default();
    const app = tracker.get_window_app(M);
    check(app && tracker.get_window_app(P) === app, `both windows belong to one app (${app?.get_id()})`);
    const windows = appWindows(app);
    check(windows.includes(M) && !windows.includes(P), 'the dock leaves the PiP out (dots, picker)');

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

// The overview's workspaces view of the primary monitor.
function primaryView() {
    const search = actor => {
        if (typeof actor._syncTagAlong === 'function' &&
            actor._monitorIndex === Main.layoutManager.primaryIndex)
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

function extents(actor) {
    const r = actor.get_transformed_extents();
    return {x: r.origin.x, y: r.origin.y, width: r.size.width, height: r.size.height};
}

async function scrollTo(view, value) {
    view._scrollAdjustment.remove_transition('value');
    view._scrollAdjustment.value = value;
    await settle(150);
}

async function testOverview(M, P, pointer) {
    const mon = Main.layoutManager.primaryMonitor;
    const now = () => GLib.get_monotonic_time();
    P.move_frame(true, mon.x + mon.width - 400, mon.y + mon.height - 330);
    await settle(300);
    await screenshot('desktop');

    await showOverview();
    const layer = pip.overviewLayer;
    const clone = layer?.cloneOf(P);
    check(clone, 'the PiP floats above the overview');
    check(!overviewPreview(P), 'the PiP has no window preview in the overview');
    check(overviewPreview(M), 'the main window has its preview');
    const actor = P.get_compositor_private();
    const f = P.get_frame_rect();
    const frameRight = clone.x + (f.x - actor.x + f.width) * clone.scale_x;
    const frameBottom = clone.y + (f.y - actor.y + f.height) * clone.scale_y;
    // Default overview-scale 1: as large as on the desktop, unless that's
    // over overview-max-size (0.25) of the monitor.
    const expected = Math.min(1, mon.width * 0.25 / f.width, mon.height * 0.25 / f.height);
    check(near(clone.scale_x, expected, 0.01),
        `pushed away it keeps its size, up to the limit (${clone.scale_x}, expected ${expected.toFixed(2)})`);
    check(near(frameRight, mon.x + mon.width - 24) && near(frameBottom, mon.y + mon.height - 24),
        `pushed into the bottom right corner (${Math.round(frameRight)},${Math.round(frameBottom)})`);
    await screenshot('overview-corner');

    // Clicks go through; the pointer over it makes it see-through.
    const [cx, cy] = [frameRight - f.width * clone.scale_x / 2, frameBottom - f.height * clone.scale_y / 2];
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, cx, cy);
    check(!clone.reactive && !layer.actor.contains(picked),
        `clicks on it reach the overview underneath (${picked?.constructor.name})`);
    pointer.notify_absolute_motion(now(), cx, cy);
    await waitFor(() => layer.isHovered(P) && clone.opacity < 128, 'the PiP to turn see-through', 2000);
    check(true, `with the pointer over it the PiP is see-through (${clone.opacity})`);
    await screenshot('overview-hover');
    // As much as the overview is open: half way, half as see-through.
    const state = Main.overview._overview.controls._stateAdjustment;
    state.value = 0.5;
    const half = clone.opacity;
    state.value = 1;
    check(half > 120 && half < 200, `half way open it is half as see-through (${half})`);
    // Above the other monitors' views, which a swipe makes again.
    const other = new St.Widget();
    Main.layoutManager.overviewGroup.add_child(other);
    check(Main.layoutManager.overviewGroup.get_last_child() === layer.actor,
        'the PiPs stay above what is added to the overview later');
    other.destroy();
    pointer.notify_absolute_motion(now(), mon.x + mon.width / 2, mon.y + mon.height / 2);
    await waitFor(() => !layer.isHovered(P) && clone.opacity === 255, 'the PiP to turn opaque again', 2000);
    check(true, 'the pointer gone, it is opaque again');

    // Its size there is capped.
    settings.set_double('overview-max-size', 0.1);
    await settle();
    const width = f.width * clone.scale_x;
    check(width <= mon.width * 0.1 + 1 && f.height * clone.scale_y <= mon.height * 0.1 + 1,
        `overview-max-size caps its size (${Math.round(width)} px wide)`);
    settings.reset('overview-max-size');
    await settle();
    settings.set_double('overview-scale', 0.5);
    await settle();
    check(near(clone.scale_x, Math.min(0.5, expected), 0.01),
        `overview-scale shrinks it (${clone.scale_x})`);
    settings.reset('overview-scale');
    await settle();

    await hideOverview();
    check(!pip.overviewLayer, 'the overview layer is gone with the overview');

    // A PiP that doesn't tag along is an ordinary preview on its workspace.
    settings.set_boolean('all-workspaces', false);
    await settle();
    await showOverview();
    check(!pip.overviewLayer?.cloneOf(P) && overviewPreview(P),
        'not tagging along, the PiP has a window preview instead of floating');
    await hideOverview();
    settings.reset('all-workspaces');
    await waitFor(() => P.is_on_all_workspaces(), 'the PiP to tag along again');
}

// The left or right edge of an actor's clip, on the stage.
function clipEdge(actor, right) {
    const [x, y, width] = actor.get_clip();
    const point = actor.apply_relative_transform_to_point(null,
        new Graphene.Point3D({x: right ? x + width : x, y, z: 0}));
    return point.x;
}

// Whether a tag-along window's preview shows (the others are faded out).
const shows = p => p.visible && p.opacity > 0;

// What fn() returns when the next frame has been drawn.
function afterNextFrame(fn) {
    return new Promise(resolve => {
        const id = global.stage.connect('after-paint', () => {
            global.stage.disconnect(id);
            resolve(fn());
        });
    });
}

// A tag-along window (O, shown with M on the first workspace; the second
// has no other window).
async function testTagAlong(M, O) {
    try {
        await showOverview();
        const view = primaryView();
        check(view && view._workspaces.length >= 2, 'the overview shows two workspaces or more');
        const strip = Main.overview._overview._controls._thumbnailsBox;
        const stripHas = w => strip._thumbnails.map(t =>
            t._windows.get_children().some(c => c.metaWindow === w));
        check(stripHas(M)[0] && !stripHas(O).some(Boolean),
            `the workspace strip leaves the tag-along window out (${stripHas(O)})`);
        const first = view._workspaces[0].previewOf(O);
        const second = view._workspaces[1].previewOf(O);
        check(first && second, 'the tag-along window has a preview on every workspace');
        check(shows(first) && !shows(second),
            'only the workspace shown shows it; the next keeps its place free');
        // At rest in the stack as on the desktop; below the other windows
        // only while it passes them.
        const belowM = () => {
            const stack = global.get_window_actors();
            return stack.indexOf(O.get_compositor_private()) <
                stack.indexOf(M.get_compositor_private());
        };
        const inStack = () => {
            const kids = first.get_parent().get_children();
            const mPreview = view._workspaces[0].previewOf(M);
            return mPreview && (kids.indexOf(first) < kids.indexOf(mPreview)) === belowM();
        };
        check(inStack(), `at rest it is in the stack as on the desktop (${belowM() ? 'below' : 'above'} the main window)`);
        // Above it, to see it go below as it passes.
        if (belowM()) {
            O.raise();
            await settle();
            check(!belowM() && inStack() && Main.overview.visible,
                `raised on the desktop, raised in the overview (${belowM()} ${inStack()} ${Main.overview.visible})`);
        }

        const at0 = extents(first);
        await scrollTo(view, 1);
        check(!shows(first) && shows(second), 'scrolled to the next workspace, its preview shows');
        const at1 = extents(second);
        check(!near(at0.x, at1.x, 10) || !near(at0.width, at1.width, 10),
            `alone on the next workspace it has another place (${Math.round(at0.x)} -> ${Math.round(at1.x)})`);

        for (const t of [0.25, 0.75]) {
            await scrollTo(view, t);
            const want = {
                x: at0.x + (at1.x - at0.x) * t,
                y: at0.y + (at1.y - at0.y) * t,
                width: at0.width + (at1.width - at0.width) * t,
            };
            const placed = p => {
                const e = extents(p);
                return near(e.x, want.x, 4) && near(e.y, want.y, 4) && near(e.width, want.width, 4);
            };
            const e = extents(first);
            check(shows(first) && shows(second) && placed(first) && placed(second),
                `at ${t} it glides between its places (${Math.round(e.x)},${Math.round(e.y)} ${Math.round(e.width)} wide, want ${Math.round(want.x)},${Math.round(want.y)} ${Math.round(want.width)})`);
            // Cut in two at the middle of the gap between the workspaces.
            const cutFirst = clipEdge(first, true);
            const cutSecond = clipEdge(second, false);
            const cardA = extents(view._workspaces[0]);
            const cardB = extents(view._workspaces[1]);
            const gap = (cardA.x + cardA.width + cardB.x) / 2;
            check(first.has_clip && second.has_clip && near(cutFirst, cutSecond, 1) &&
                near(cutFirst, gap, 2),
                `at ${t} each workspace shows its part, cut at the gap (${Math.round(cutFirst)}, ${Math.round(cutSecond)}, gap ${Math.round(gap)})`);
            check(first.get_parent().get_first_child() === first &&
                second.get_parent().get_first_child() === second &&
                !first.reactive && !second.reactive,
                `at ${t} it passes below the other windows`);
            if (t === 0.25)
                await screenshot('tag-along-glide');
        }

        await scrollTo(view, 0);
        check(shows(first) && !shows(second) && !first.has_clip &&
            near(first.translation_x, 0, 0.5) && near(first.scale_x, 1, 0.01),
            `at rest on the first workspace again (${shows(first)} ${shows(second)} ${first.translation_x} ${first.scale_x})`);
        check(inStack() && first.reactive && !second.reactive,
            'and back in the stack as on the desktop, clickable again');

        // A swipe moves the scroll several times a frame, while a relayout
        // is pending: the frame drawn right after still shows both parts in
        // place, and then none left behind (no one-frame flicker).
        view.queue_relayout();
        view._scrollAdjustment.value = 0.5;
        const mid = await afterNextFrame(() => [shows(first), shows(second),
            second.has_clip, Math.round(second.translation_x),
            first.get_parent().get_first_child() === first]);
        check(mid[0] && mid[1] && mid[2] && mid[3] !== 0 && mid[4],
            `the first frame after a jump shows both parts, in place, below (${mid})`);
        await settle(150);
        view.queue_relayout();
        view._scrollAdjustment.value = 0;
        const back = await afterNextFrame(() => [shows(first), shows(second), inStack()]);
        check(back[0] && !back[1] && back[2],
            `the first frame after jumping back leaves no part behind, back in the stack (${back})`);
        await settle(150);
    } finally {
        await hideOverview();
    }

    // The desktop's switch animation: it stays put, at its place in the
    // stack of each workspace.
    const actor = O.get_compositor_private();
    const stack = global.get_window_actors();
    const below = stack.indexOf(actor) < stack.indexOf(M.get_compositor_private());
    vws.switchMonitor(0, 1, {animate: true});
    await Scripting.sleep(120);
    const overlay = Main.layoutManager.uiGroup.get_children().find(a => a.name === 'turtle-vws-switch');
    const groups = overlay?.get_children().find(c => c.name === 'turtle-vws-switch-strip')
        ?.get_children() ?? [];
    const clones = groups.map(g => g.get_children().find(c => c.source === actor));
    check(groups.length >= 2 && clones.every(Boolean), 'every workspace has the tag-along window');
    const mClone = groups[0]?.get_children().find(c => c.source === M.get_compositor_private());
    const kids = groups[0]?.get_children() ?? [];
    check(mClone && (kids.indexOf(clones[0]) < kids.indexOf(mClone)) === below,
        `in the stack of its workspace (${below ? 'below' : 'above'} the main window)`);
    const xs = clones.map(c => extents(c).x);
    check(xs.every(x => near(x, actor.x, 1)), `held still while the workspaces slide (${xs.map(Math.round)} vs ${actor.x})`);
    await screenshot('tag-along-slide');
    await Scripting.sleep(500);
    await settle();
    vws.switchMonitor(0, 0, {animate: false});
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

        const seat = global.stage.context.get_backend().get_default_seat();
        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        await testDetection(M, P);
        await testWindowMenu(M, P);
        await testFocus(M, P, pointer);
        await testDockAndActivation(M, P);
        await testSlide(P);
        // An ordinary window the user put on all workspaces (opened last:
        // being on every workspace, app activation would prefer it).
        const O = await openWindow('PipTest-Sticky');
        O.stick();
        O.move_frame(true, 40, 80);
        M.activate(rt());
        await settle();
        await testOverview(M, P, pointer);
        await testTagAlong(M, O);
        console.log('pip test: all checks passed');
    } finally {
        for (const key of settings.settings_schema.list_keys())
            settings.reset(key);
        client.force_exit();
        await settle();
    }
}
