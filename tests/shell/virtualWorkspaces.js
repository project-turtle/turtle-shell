/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks per-monitor virtual workspaces (js/ui/virtualWorkspaces.js)
// headless, with two monitors and real GTK4 client windows. Run with
// TURTLE_PER_MONITOR_WORKSPACES=1 (set by tests/meson.build).

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import * as DynamicColors from 'resource:///org/gnome/shell/ui/turtle/dynamicColors.js';
import * as SwitchSeam from 'resource:///org/gnome/shell/ui/turtle/switchSeam.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.turtle.VwsTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
const app = new Gtk.Application({application_id: '${APP_ID}'});
const windows = new Map();
function open(name) {
    const w = new Gtk.ApplicationWindow({application: app, title: 'VwsTest-' + name,
        default_width: 400, default_height: 300});
    windows.set(name, w);
    w.present();
}
function action(name, fn) {
    const a = new Gio.SimpleAction({name, parameter_type: new GLib.VariantType('s')});
    a.connect('activate', (_a, p) => fn(p.unpack()));
    app.add_action(a);
}
app.connect('activate', () => {});
app.connect('startup', () => {
    app.hold();
    action('open', open);
    action('present', n => windows.get(n)?.present());
    action('dialog', n => {
        const d = new Gtk.Window({title: 'VwsTest-' + n + '-dialog', modal: true,
            transient_for: windows.get(n), default_width: 200, default_height: 100});
        windows.set(n + '-dialog', d);
        d.present();
    });
    action('destroy', n => windows.get(n)?.destroy());
    // 'child|parent' ('child|' for none)
    action('reparent', arg => {
        const [child, parent] = arg.split('|');
        windows.get(child).transient_for = windows.get(parent) ?? null;
    });
});
app.run([]);
`;

const display = global.display;
const wm = global.workspace_manager;
const rt = () => display.get_current_time_roundtrip();
let vws;
let realSwitches = 0;

function dumpWindowsOnTimeout(kind) {
    if (kind !== 'timeout')
        return;
    for (const w of display.list_all_windows()) {
        console.log(`vws test timeout: ${w.get_title()} type=${w.get_window_type()} ws=${w.get_workspace()?.index()} ` +
            `hidden=${w.is_hidden()} mapped=${w.mapped} showing=${w.showing_on_its_workspace?.()} mon=${w.get_monitor()}`);
    }
}

const {check, waitFor, settle, screenshot} = createTestHelpers('vws test', {
    pollMs: 20,
    onFailure: dumpWindowsOnTimeout,
});

function find(name) {
    return display.list_all_windows().find(w => w.get_title() === `VwsTest-${name}`);
}

function clientAction(name, arg, platform = {}) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(APP_ID, `/${APP_ID.replaceAll('.', '/')}`,
            'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', [name, [new GLib.Variant('s', arg)], platform]),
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

async function openWindow(name, monitor) {
    await clientAction('open', name);
    if (GLib.getenv('VWS_PROBE')) {
        for (let i = 0; i < 20; i++) {
            await Scripting.sleep(100);
            const w = find(name);
            console.log(`probe ${i}: ${w ? `ws=${w.get_workspace()?.index()} hidden=${w.is_hidden()} min=${w.minimized} mapped=${w.mapped} actorVis=${w.get_compositor_private()?.visible}` : 'none'}`);
            if (i === 12 && w) {
                console.log('probe: toggling workspace');
                w.change_workspace(wm.get_workspace_by_index(1));
                w.change_workspace(wm.get_workspace_by_index(0));
            }
        }
    }
    await waitFor(() => find(name) && !find(name).is_hidden(), `window ${name} to show`);
    find(name).move_to_monitor(monitor);
    await settle();
    return find(name);
}

const visible = w => !w.is_hidden() && w.get_workspace()?.index() === 0;

function state(tag) {
    const parts = ['A', 'B', 'C', 'D', 'E'].map(n => {
        const w = find(n);
        return w ? `${n}[m${w.get_monitor()} vws=${vws.getWorkspaceOf(w)} ws=${w.get_workspace()?.index()} hid=${w.is_hidden() ? 1 : 0}]` : '';
    });
    console.log(`vws test state ${tag}: active=[${vws.getActive(0)},${vws.getActive(1)}] ` +
        `real=${wm.get_active_workspace_index()} n=${wm.n_workspaces} focus=${display.focus_window?.get_title()} ${parts.join(' ')}`);
}

// The Activities button's dots for one monitor: [active value, dot count].
function dots(monitor) {
    const group = Main.panel.statusArea.activities?._workspaceIndicators
        ?.getMonitorGroup?.(monitor);
    if (!group)
        return null;
    const count = group.indicators.get_children().filter(d => !d.destroying).length;
    return [group.adjustment.value, count];
}

function checkDots(monitor, active, what) {
    const d = dots(monitor);
    const count = vws.getCount(monitor);
    check(d && Math.abs(d[0] - active) < 0.01 && d[1] === count,
        `${what}: m${monitor} dots ${JSON.stringify(d)}, want [${active},${count}]`);
}

async function testSwitching() {
    const A = await openWindow('A', 0);
    const B = await openWindow('B', 1);
    state('two windows');
    check(vws.getWorkspaceOf(A) === 0 && vws.getWorkspaceOf(B) === 0, 'new windows join the current workspace of their monitor');
    check(visible(A) && visible(B), 'both windows visible');
    checkDots(0, 0, 'one group of dots per monitor');
    checkDots(1, 0, 'one group of dots per monitor');

    vws.switchMonitor(1, 1, {animate: false});
    await settle();
    await Scripting.sleep(400); // dots ease
    state('m1 -> 1');
    checkDots(1, 1, 'the dots follow a switch');
    checkDots(0, 0, 'other monitors\' dots stay');
    check(visible(A), 'monitor 0 is unaffected by a switch on monitor 1');
    check(B.is_hidden() && B.get_workspace().index() === 1, 'B is parked');
    check(wm.get_active_workspace_index() === 0, 'the real workspace never changes');

    const C = await openWindow('C', 1);
    state('C opened on m1');
    check(vws.getWorkspaceOf(C) === 1 && visible(C), 'a window opened on monitor 1 joins its workspace 1');

    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    state('m1 -> 0');
    check(visible(B) && C.is_hidden() && visible(A), 'switching back shows B and hides C');
}

async function testActivation() {
    const B = find('B');
    const C = find('C');
    B.activate(rt());
    await settle();

    C.activate(rt());
    await settle();
    state('C.activate');
    check(vws.getActive(1) === 1 && visible(C) && B.is_hidden(), 'activating a hidden window reveals its workspace');
    check(display.focus_window === C, 'the activated window has focus');

    Main.activateWindow(B);
    await settle();
    state('Main.activateWindow(B)');
    check(vws.getActive(1) === 0 && visible(B) && C.is_hidden(), 'Main.activateWindow reveals the workspace');

    const app = Shell.WindowTracker.get_default().get_window_app(C);
    app.activate_window(C, rt());
    await settle();
    state('ShellApp.activate_window(C)');
    check(vws.getActive(1) === 1 && visible(C) && display.focus_window === C,
        'ShellApp.activate_window reveals the workspace without a real switch');

    // A modal dialog opened by a hidden window stays hidden with it.
    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    await clientAction('dialog', 'C');
    await waitFor(() => find('C-dialog'), 'dialog of C');
    await Scripting.sleep(400);
    await settle();
    const dialog = find('C-dialog');
    state('dialog of hidden C');
    check(dialog.is_hidden() && C.is_hidden(), 'a dialog of a hidden window stays hidden');
    dialog.activate(rt());
    await settle();
    state('dialog.activate');
    check(vws.getActive(1) === 1 && visible(C) && visible(dialog), 'activating the dialog reveals its parent\'s workspace');
    dialog.delete(rt());
    await waitFor(() => !find('C-dialog'), 'dialog to close');
    await settle();
    check(realSwitches === 0, `no real workspace switch so far (${realSwitches})`);
}

async function testGuards() {
    const A = find('A');
    const B = find('B');
    const C = find('C');
    A.activate(rt());
    await settle();

    // Stray real switch (e.g. X11 _NET_CURRENT_DESKTOP).
    wm.get_workspace_by_index(1).activate(rt());
    await settle();
    state('stray switch');
    check(wm.get_active_workspace_index() === 0, 'a stray switch is undone');
    check(visible(A) && visible(C) && B.is_hidden(), 'visibility is unchanged after a stray switch');
    check(display.focus_window === A, 'focus is restored after a stray switch');
    check(!Main.wm._workspaceAnimation._switchData, 'no stock workspace animation runs');

    // Something removes PARK (e.g. X11 _NET_NUMBER_OF_DESKTOPS=1).
    wm.remove_workspace(wm.get_workspace_by_index(1), rt());
    await settle();
    state('PARK removed');
    check(wm.n_workspaces === 2, 'PARK is restored');
    check(B.is_hidden() && visible(A) && visible(C), 'parked windows are hidden again');

    // An activation of a parked window that the user-time hook misses
    // (simulated: the hook sees a lowered timestamp). mutter switches to
    // PARK to focus it; undoing that from inside mutter used to recurse
    // without end ("too much recursion", then nothing repainted).
    vws._lastUserTime.set(B, 0xffffffff);
    let switchesDuring = 0;
    const id = wm.connect('active-workspace-changed', () => switchesDuring++);
    B.activate(rt());
    await settle();
    wm.disconnect(id);
    state('missed activation');
    check(switchesDuring <= 2, `a missed activation causes one stray switch, not a storm (${switchesDuring})`);
    check(wm.get_active_workspace_index() === 0, 'STAGE is active again');
    check(visible(B) && display.focus_window === B && vws.getActive(1) === 0,
        'the window of a missed activation is revealed and focused');
    check(B.get_compositor_private().visible, 'and its actor is painted');
    check(C.is_hidden() && !C.get_compositor_private().visible, 'the other workspace stays hidden');
    // Back to m1 on workspace 1 (C shown) for the next tests.
    vws.switchMonitor(1, 1, {animate: false});
    await settle();
    realSwitches = 0;
}

// The running switch overlay: one still wallpaper under the sliding strip
// (wallpaper-slide off), or a copy per workspace moving with it (on); and
// the seam above the windows (seam: whether it should be there; color: its
// expected color, black by default).
function checkWallpaper(slide, what, {seam: drawn = true, color = null} = {}) {
    const overlay = Main.layoutManager.uiGroup.get_children()
        .find(a => a.name === 'turtle-vws-switch');
    if (!overlay) {
        check(false, `the switch overlay is up to check its wallpaper ${what}`);
        return;
    }
    const isWallpaper = a => a instanceof Meta.BackgroundGroup;
    const children = overlay.get_children();
    const named = name => children.find(a => a.name === name);
    const strip = named('turtle-vws-switch-strip');
    const wallpapers = named('turtle-vws-switch-wallpapers');
    const seam = named('turtle-vws-switch-seam');
    const still = children.filter(isWallpaper).length;
    const groups = strip?.get_children() ?? [];
    const copies = wallpapers?.get_children().filter(isWallpaper).length ?? 0;
    if (slide) {
        check(still === 0 && groups.length > 1 && copies === groups.length,
            `each workspace slides on its own wallpaper ${what} (still ${still}, copies ${copies}/${groups.length})`);
        const offset = (wallpapers?.translation_x ?? NaN) - strip.translation_x;
        check(offset === 0, `the wallpapers move with the windows ${what} (${offset})`);
    } else {
        check(isWallpaper(children[0]) && still === 1 && groups.length > 1 && !wallpapers,
            `one still wallpaper under the sliding windows ${what} (still ${still}, copies ${copies})`);
    }
    if (!drawn) {
        check(!seam, `no seam ${what}`);
        return;
    }
    check(seam?.visible && seam.width > 1 && children.indexOf(seam) > children.indexOf(strip),
        `the seam is drawn over the windows ${what} (${seam?.visible}, ${Math.round(seam?.width)} px)`);
    const rgb = c => c ? `${c.red},${c.green},${c.blue},${c.alpha}` : 'none';
    const expected = color ?? new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 255});
    check(rgb(seam?.background_color) === rgb(expected),
        `the seam's color ${what} (${rgb(seam?.background_color)}, expected ${rgb(expected)})`);
}

// The seam's path (switchSeam.js geometry()) across a 1000 px monitor.
function testSeamGeometry() {
    const W = 1000;
    const at = s => SwitchSeam.geometry(s, W, 120);
    const near = (a, b) => Math.abs(a - b) < 0.01;
    let g = at(0);
    check(near(g.width, 0), `seam: nothing at rest (${g.width})`);
    g = at(60);
    check(near(g.width, 60) && near(g.left + g.width, W), `seam: grows stuck to the right edge (${g.left}, ${g.width})`);
    g = at(120);
    check(near(g.width, 120) && near(g.left + g.width, W), `seam: lets go at its width (${g.left}, ${g.width})`);
    g = at(150);
    check(near(g.width, 120) && g.left + g.width / 2 > W - 150,
        `seam: slides behind the real boundary at first (${g.left}, ${g.width})`);
    g = at(500);
    check(near(g.width, 120) && near(g.left + g.width / 2, 500),
        `seam: on the real boundary halfway (${g.left}, ${g.width})`);
    g = at(800);
    check(g.left + g.width / 2 < W - 800, `seam: ahead of the real boundary later (${g.left}, ${g.width})`);
    g = at(940);
    check(near(g.left, 0) && near(g.width, 60), `seam: shrinks stuck to the left edge (${g.left}, ${g.width})`);
    // The same path whichever way the switch goes: mirrored, it's itself.
    const mirrored = [60, 150, 333, 800, 940].every(s => {
        const a = at(s);
        const b = at(W - s);
        return near(b.width, a.width) && near(b.left, W - a.left - a.width);
    });
    check(mirrored, 'seam: the same path in both directions');
    // A seam too wide for the monitor lets go a quarter of the way anyway
    // (narrower), and nothing jumps.
    g = SwitchSeam.geometry(250, W, 400);
    check(near(g.width, 250) && near(g.left, 750), `seam: a wide one lets go a quarter of the way (${g.left}, ${g.width})`);
    for (const size of [120, 400]) {
        let prev = SwitchSeam.geometry(0, W, size);
        let worst = 0;
        for (let s = 1; s <= W; s++) {
            const next = SwitchSeam.geometry(s, W, size);
            worst = Math.max(worst, Math.abs(next.left - prev.left), Math.abs(next.width - prev.width));
            prev = next;
        }
        check(worst < 4 && near(prev.width, 0), `seam: no jump at ${size} px (worst ${worst.toFixed(2)} px a step)`);
    }
    // The seam actor follows the strip's progress (in workspaces).
    const parent = new Clutter.Actor();
    const seam = new SwitchSeam.Seam(parent, W, 100, 120);
    seam.update(0.06, 3);
    check(seam.actor.visible && near(seam.actor.x, 940) && near(seam.actor.width, 60),
        `seam: placed for the progress (${seam.actor.x}, ${seam.actor.width})`);
    seam.update(1.5, 3);
    check(near(seam.actor.x + seam.actor.width / 2, 500), `seam: between any two workspaces (${seam.actor.x})`);
    seam.update(1, 3);
    check(!seam.actor.visible, 'seam: hidden on a workspace');
    parent.destroy();
}

async function testAnimationAndSwipe() {
    const B = find('B');
    const C = find('C');
    vws.switchMonitor(1, 0, {animate: true});
    await Scripting.sleep(100);
    check(Main.layoutManager.uiGroup.get_children().some(a => a.name === 'turtle-vws-switch'),
        'the switch animation runs on its own overlay');
    checkWallpaper(false, 'by default');
    const mid = dots(1)?.[0];
    check(mid > 0.01 && mid < 0.99, `the dots move with the animation (${mid})`);
    await Scripting.sleep(400);
    await settle();
    state('animated m1 -> 0');
    check(vws.getActive(1) === 0 && visible(B) && C.is_hidden(), 'the animated switch commits');
    checkDots(1, 0, 'the dots end on the new workspace');
    check(!Main.layoutManager.uiGroup.get_children().some(a => a.name === 'turtle-vws-switch'), 'the overlay is gone');

    // wallpaper-slide on: each workspace slides on its own wallpaper.
    const turtleSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    turtleSettings.set_boolean('wallpaper-slide', true);
    vws.switchMonitor(1, 1, {animate: true});
    await Scripting.sleep(100);
    checkWallpaper(true, 'with wallpaper-slide on');
    await Scripting.sleep(400);
    await settle();
    // The seam off: none drawn.
    turtleSettings.set_boolean('seam', false);
    vws.switchMonitor(1, 0, {animate: true});
    await Scripting.sleep(100);
    checkWallpaper(true, 'with the seam off', {seam: false});
    await Scripting.sleep(400);
    await settle();
    turtleSettings.reset('seam');
    // seam-tint: the wallpaper color at seam-tone instead of black, even
    // with shell tinting off.
    const tintSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    check(!tintSettings.get_boolean('seam-tint') && tintSettings.get_int('seam-tone') === 14,
        'seam: black by default, tint tone 14');
    tintSettings.set_boolean('enabled', false);
    tintSettings.set_boolean('seam-tint', true);
    // Started by blur.js in a real session; headless, start it here.
    const colors = DynamicColors.enable();
    const toneColor = tone => colors?.toneCoglColor(tone) ?? null;
    const rgb = c => (c ? `${c.red},${c.green},${c.blue}` : 'none');
    const tinted = toneColor(14);
    check(tinted && !(tinted.red === 0 && tinted.green === 0 && tinted.blue === 0),
        `the seam has a wallpaper color with shell tinting off (${rgb(tinted)})`);
    check(rgb(SwitchSeam.seamColor(tintSettings)) === rgb(tinted), 'seam: seam-tint uses seam-tone 14');
    vws.switchMonitor(1, 1, {animate: true});
    await Scripting.sleep(100);
    checkWallpaper(true, 'with seam-tint on', {color: tinted});
    // seam-tone, live during the switch.
    tintSettings.set_int('seam-tone', 28);
    const lighter = toneColor(28);
    await Scripting.sleep(30);
    checkWallpaper(true, 'with seam-tone 28 set mid-switch', {color: lighter});
    check(rgb(lighter) !== rgb(tinted), `seam: seam-tone 28 is another color (${rgb(lighter)})`);
    await Scripting.sleep(400);
    await settle();
    tintSettings.reset('seam-tint');
    tintSettings.reset('seam-tone');
    tintSettings.reset('enabled');
    turtleSettings.reset('wallpaper-slide');
    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    check(vws.getActive(1) === 0 && visible(B) && C.is_hidden(), 'back on m1 workspace 0');

    // Super + touchpad (finger) scroll drives the same swipe tracker as the
    // 3-finger gesture. Swipe left on monitor 1 -> next workspace.
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const mon1 = Main.layoutManager.monitors[1];
    pointer.notify_absolute_motion(now(), mon1.x + mon1.width / 2, mon1.y + mon1.height / 2);
    // A new virtual pointer can start in the hot corner.
    await Scripting.sleep(300);
    await hideOverview();
    // Move again and wait until the pointer is really on monitor 1 (the
    // first motion of a new device is sometimes processed late or lost).
    pointer.notify_absolute_motion(now(), mon1.x + mon1.width / 2, mon1.y + mon1.height / 2);
    await waitFor(() => {
        const [px] = global.get_pointer();
        return px >= mon1.x && px < mon1.x + mon1.width;
    }, 'the pointer to reach monitor 1');
    console.log(`vws test: swipe with actionMode=${Main.actionMode} overview=${Main.overview.visible}`);
    await settle();
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await Scripting.sleep(50);
    for (let i = 0; i < 40; i++) {
        pointer.notify_scroll_continuous(now(), 10, 0, Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
        await Scripting.sleep(16);
    }
    pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
        Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
    // Another key while Super is held: keeps Super's release from opening the overview.
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await Scripting.sleep(600);
    await settle();
    state('swipe on m1');
    check(vws.getActive(1) === 1 && vws.getActive(0) === 0 && visible(C) && B.is_hidden(),
        'a swipe on monitor 1 switches only monitor 1');
    checkDots(1, 1, 'the dots follow a swipe');
    check(realSwitches === 0, `no real workspace switch (${realSwitches})`);

    // A swipe that starts while the previous one still animates takes it
    // over where it is (it used to drop the animation and jump).
    const overlays = () => Main.layoutManager.uiGroup.get_children()
        .filter(a => a.name === 'turtle-vws-switch').length;
    const scroll = async (dx, n) => {
        for (let i = 0; i < n; i++) {
            pointer.notify_scroll_continuous(now(), dx, 0, Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(16);
        }
        pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
            Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
    };
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await Scripting.sleep(50);
    // (well over the 0.6 px/ms a swipe needs to go on, also when a frame is late)
    await scroll(14, 20);
    await waitFor(() => vws._switchAnimation?.target === 2, 'the first swipe to animate on', 1000);
    await Scripting.sleep(40);
    const before = vws.getProgress(1);
    await scroll(-4, 1);
    await Scripting.sleep(30);
    const after = vws.getProgress(1);
    check(overlays() === 1 && before > 1.05 && Math.abs(after - before) < 0.15,
        `a second swipe takes the animation over where it is (${before.toFixed(2)} -> ${after.toFixed(2)})`);
    await scroll(-14, 20);
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await Scripting.sleep(700);
    await settle();
    check(vws.getActive(1) === 1 && visible(C) && overlays() === 0,
        `and ends where it was swiped back to (${vws.getActive(1)})`);
}

// workspace-switch-style 'fade' and 'wipe': the windows stay where they are,
// the wallpaper never slides, and a switch to a workspace further away goes
// straight there.
async function testSwitchStyles() {
    const B = find('B');
    const C = find('C');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const stSettings = St.Settings.get();
    const mon1 = Main.layoutManager.monitors[1];
    const overlay = () => Main.layoutManager.uiGroup.get_children()
        .find(a => a.name === 'turtle-vws-switch');
    const named = name => overlay()?.get_children().find(a => a.name === name);
    const groups = () => named('turtle-vws-switch-pile')?.get_children() ?? [];
    const cloneOf = (ws, window) => groups()[ws]?.get_children()
        .find(a => a.source === window.get_compositor_private());
    const shown = () => groups().map((g, i) => g.visible ? i : -1).filter(i => i >= 0);
    // Where a window is drawn, against where it really is.
    const isStill = (ws, window) => {
        const clone = cloneOf(ws, window);
        const actor = window.get_compositor_private();
        const [x, y] = clone?.get_transformed_position() ?? [NaN, NaN];
        return Math.abs(x - actor.x) < 0.01 && Math.abs(y - actor.y) < 0.01;
    };
    const midway = () => waitFor(() => {
        const {t} = vws.getBlend(1);
        return t > 0.25 && t < 0.75;
    }, 'the switch to be part-way', 3000);
    const done = async () => {
        await waitFor(() => !overlay(), 'the switch to end', 5000);
        await settle();
    };

    check(settings.get_string('workspace-switch-style') === 'slide', 'windows slide by default');
    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    stSettings.slow_down_factor = 6;
    // (on, but it only goes with 'slide')
    settings.set_boolean('wallpaper-slide', true);

    // Fade: each workspace on its own still wallpaper, the higher one over
    // the lower one.
    settings.set_string('workspace-switch-style', 'fade');
    vws.switchMonitor(1, 1, {animate: true});
    await midway();
    let {t} = vws.getBlend(1);
    check(!named('turtle-vws-switch-wallpapers'), 'fade: the wallpaper doesn\'t slide');
    check(isStill(0, B) && isStill(1, C), 'fade: the windows stay where they are');
    check(JSON.stringify(shown()) === '[0,1]' && groups()[0].opacity === 255 &&
        Math.abs(groups()[1].opacity - 255 * t) < 2,
    `fade: the next workspace fades in over the other (${groups().map(g => g.opacity)}, t ${t.toFixed(2)})`);
    check(groups().every(g => g.get_first_child() instanceof Meta.BackgroundGroup),
        'fade: each workspace has the wallpaper, so it doesn\'t change on the way');
    check(named('turtle-vws-switch-seam')?.visible, 'fade: the seam is its own setting');
    await screenshot('switch-fade');
    await done();
    check(vws.getActive(1) === 1 && visible(C) && B.is_hidden(), 'fade: the switch commits');

    settings.set_boolean('seam', false);
    vws.switchMonitor(1, 0, {animate: true});
    await midway();
    check(!named('turtle-vws-switch-seam'), 'fade: no seam with it off');
    await screenshot('switch-fade-no-seam');
    await done();
    check(vws.getActive(1) === 0 && visible(B) && C.is_hidden(), 'fade: and back');
    settings.reset('seam');

    // Wipe: each workspace cut off at the edge, which the seam covers.
    settings.set_string('workspace-switch-style', 'wipe');
    vws.switchMonitor(1, 1, {animate: true});
    await midway();
    ({t} = vws.getBlend(1));
    const edge = mon1.width * (1 - t);
    const clip = ws => groups()[ws].get_clip();
    const [oldX, , oldWidth] = clip(0);
    const [newX, , newWidth] = clip(1);
    check(isStill(0, B) && isStill(1, C), 'wipe: the windows stay where they are');
    check(oldX === 0 && oldWidth === newX && newX + newWidth === mon1.width &&
        Math.abs(newX - edge) <= 1,
    `wipe: the two meet at the edge (${oldWidth}, ${newX}+${newWidth}, expected ${edge.toFixed(1)})`);
    const seam = named('turtle-vws-switch-seam');
    check(seam?.visible && seam.x <= newX + 1 && seam.x + seam.width >= newX - 1,
        `wipe: the seam covers the edge (${seam?.x.toFixed(1)}+${seam?.width.toFixed(1)}, edge ${newX})`);
    await screenshot('switch-wipe');
    await done();
    check(vws.getActive(1) === 1 && visible(C) && B.is_hidden(), 'wipe: the switch commits');

    // The seam covers the edge all the way, at any width.
    const W = 1000;
    let gap = 0;
    for (const size of [1, 40, 120, 400]) {
        for (let s = 0; s <= W; s++) {
            const {left, width} = SwitchSeam.geometry(s, W, size);
            gap = Math.max(gap, left - (W - s), W - s - (left + width));
        }
    }
    check(gap < 0.01, `wipe: the seam covers the edge at every step (off by ${gap.toFixed(3)} px)`);

    // Straight to a workspace further away: the one in between isn't shown.
    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    for (const style of ['fade', 'wipe']) {
        settings.set_string('workspace-switch-style', style);
        const seen = new Set();
        const blends = new Set();
        vws.switchMonitor(1, 2, {animate: true});
        const id = vws.connect('progress', () => {
            shown().forEach(ws => seen.add(ws));
            const {from, to} = vws.getBlend(1);
            blends.add(`${from}-${to}`);
        });
        await done(); // eslint-disable-line no-await-in-loop
        vws.disconnect(id);
        check(vws.getActive(1) === 2 && !seen.has(1) && seen.has(0) && seen.has(2),
            `${style}: from 0 to 2 without showing 1 (${[...seen]})`);
        check(JSON.stringify([...blends]) === '["0-2"]',
            `${style}: the dock and top bar skip it too (${[...blends]})`);
        vws.switchMonitor(1, 0, {animate: false});
        await settle(); // eslint-disable-line no-await-in-loop
    }

    // One more wheel step during such a switch: it lands, then goes on.
    vws.switchMonitor(1, 2, {animate: true});
    await midway();
    vws.switchRelative(1, -1, {quick: true});
    check(vws.getActive(1) === 2 && vws._switchAnimation?.target === 1,
        `a quick step during it goes on from where it was going (${vws._switchAnimation?.target})`);
    await done();
    check(vws.getActive(1) === 1 && visible(C) && B.is_hidden(), 'and ends one before it');

    // Activating a window during one: from where it was going.
    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    vws.switchMonitor(1, 2, {animate: true});
    await midway();
    C.activate(rt());
    await done();
    check(vws.getActive(1) === 1 && visible(C) && display.focus_window === C,
        'activating a window during it reveals the window');

    stSettings.slow_down_factor = 1;
    ['workspace-switch-style', 'wallpaper-slide'].forEach(k => settings.reset(k));
    check(realSwitches === 0, `no real workspace switch (${realSwitches})`);
}

// Empty workspaces disappear once the monitor shows another one.
async function testCompaction() {
    const B = find('B');
    const C = find('C');
    vws.switchMonitor(1, 1, {animate: false});
    await settle();
    check(vws.getCount(1) === 3, `m1 has B, C and one empty workspace (${vws.getCount(1)})`);
    vws.switchMonitor(1, 9, {animate: false});
    await settle();
    check(vws.getActive(1) === 2, `a switch past the empty workspace at the end stops there (${vws.getActive(1)})`);
    check(vws.getCount(1) === 3, `showing the empty workspace adds no other one (${vws.getCount(1)})`);
    const D = await openWindow('D', 1);
    state('D on m1 ws 2');
    check(vws.getWorkspaceOf(D) === 2 && visible(D), 'D opens on m1 workspace 2');

    C.delete(rt());
    await waitFor(() => !find('C'), 'C to close');
    await settle();
    state('C closed');
    check(vws.getWorkspaceOf(D) === 1 && vws.getActive(1) === 1 && visible(D) && B.is_hidden(),
        'the emptied middle workspace disappears and D moves down to workspace 1');
    check(vws.getCount(1) === 3, `m1: B, D and one empty workspace (${vws.getCount(1)})`);
    checkDots(1, 1, 'the dots follow the renumbering');

    // A workspace that becomes empty while it is shown stays until the
    // monitor shows another one.
    vws.switchMonitor(1, 2, {animate: false});
    await settle();
    const E = await openWindow('E', 1);
    vws.switchMonitor(1, 1, {animate: false});
    await settle();
    D.delete(rt());
    await waitFor(() => !find('D'), 'D to close');
    await settle();
    state('D closed while shown');
    check(vws.getActive(1) === 1 && vws.getWorkspaceOf(E) === 2,
        'the shown workspace is kept while it is empty');
    vws.switchMonitor(1, 0, {animate: false});
    await settle();
    state('m1 -> 0');
    check(vws.getWorkspaceOf(E) === 1 && vws.getCount(1) === 3,
        'and disappears once another workspace is shown');
    vws.switchMonitor(1, 1, {animate: false});
    await settle();
    check(realSwitches === 0, `no real workspace switch (${realSwitches})`);
}

// A window dropped between two workspaces makes a new one there; the
// workspaces after it move up one and nothing shows or hides on screen.
async function testInsert() {
    const [A, B, E] = ['A', 'B', 'E'].map(find);
    state('before insert');
    check(vws.getWorkspaceOf(B) === 0 && vws.getWorkspaceOf(E) === 1 && vws.getActive(1) === 1 &&
        vws.getCount(1) === 3 && A.get_monitor() === 0 && visible(A),
    'm1: B, E (shown) and an empty workspace; A on m0');
    const maps = [];
    const id = vws.connect('renumbered', (_vws, monitor, map) => maps.push([monitor, map]));

    // Before the first workspace of another monitor.
    check(vws.canInsert(A, 1, 0), 'A can go before m1\'s first workspace');
    check(vws.moveWindowTo(A, 1, 0, {insert: true}), 'A goes to a new first workspace of m1');
    await settle();
    state('A inserted at m1 0');
    check(A.get_monitor() === 1 && vws.getWorkspaceOf(A) === 0 && vws.getWorkspaceOf(B) === 1 &&
        vws.getWorkspaceOf(E) === 2 && vws.getCount(1) === 4,
    'A is on m1 workspace 0, B and E move up one');
    check(vws.getActive(1) === 2 && visible(E) && A.is_hidden() && B.is_hidden(),
        'm1 still shows E: no switch, A parked');
    check(JSON.stringify(maps) === '[[1,[1,2,3]]]',
        `'renumbered' tells the views (${JSON.stringify(maps)})`);
    check(vws.getCount(0) === 1, 'm0 is left with its empty workspace');

    // Next to its own workspace, which only it is on: nothing would change.
    check(!vws.canInsert(A, 1, 0) && !vws.canInsert(A, 1, 1) && vws.canInsert(A, 1, 2),
        'no insert next to a window\'s own workspace when it is alone there');

    // Between two workspaces: its old one, now empty, goes.
    maps.length = 0;
    check(vws.moveWindowTo(A, 1, 2, {insert: true}), 'A goes between B and E');
    await settle();
    state('A inserted at m1 2');
    check(vws.getWorkspaceOf(B) === 0 && vws.getWorkspaceOf(A) === 1 && vws.getWorkspaceOf(E) === 2 &&
        vws.getActive(1) === 2 && visible(E) && A.is_hidden() && vws.getCount(1) === 4,
    'A is between B and E, its emptied workspace is gone');
    check(JSON.stringify(maps) === '[[1,[0,1,3,4]],[1,[-1,0,1,2,3]]]',
        `'renumbered' for the insert and the removal (${JSON.stringify(maps)})`);
    vws.disconnect(id);

    // Back where it was.
    check(vws.moveWindowTo(A, 0, 0), 'A goes back to m0');
    await settle();
    state('A back');
    check(visible(A) && A.get_monitor() === 0 && vws.getWorkspaceOf(B) === 0 &&
        vws.getWorkspaceOf(E) === 1 && vws.getActive(1) === 1 && visible(E),
    'm1 is back to B and E (shown)');
    check(realSwitches === 0, `no real workspace switch (${realSwitches})`);
}

// Unplugging a monitor keeps its workspaces (after the others) and plugging
// it back in restores them.
async function testHotplug() {
    const A = find('A');
    const B = find('B');
    const E = find('E');
    state('before unplug');
    check(vws.getActive(1) === 1 && visible(E) && B.is_hidden(), 'm1 shows E (B on workspace 0)');

    const monitorsChanged = () => new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    let changed = monitorsChanged();
    globalThis.turtleTestMonitor.destroy();
    globalThis.turtleTestMonitor = null;
    await changed;
    await Scripting.sleep(300);
    await settle();
    state('unplugged');
    check(display.get_n_monitors() === 1, 'one monitor left');
    check(B.get_monitor() === 0 && E.get_monitor() === 0, 'mutter moved B and E to monitor 0');
    check(vws.getWorkspaceOf(A) === 0 && visible(A), 'monitor 0 still shows A');
    check(vws.getWorkspaceOf(B) === 1 && vws.getWorkspaceOf(E) === 2,
        `the unplugged monitor's workspaces come after monitor 0's (B ${vws.getWorkspaceOf(B)}, E ${vws.getWorkspaceOf(E)})`);
    check(B.is_hidden() && E.is_hidden(), 'and nothing lands on the workspace being shown');
    check(vws.getCount(0) === 4, `monitor 0: A, B, E and one empty (${vws.getCount(0)})`);

    changed = monitorsChanged();
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await changed;
    await Scripting.sleep(300);
    await settle();
    state('plugged back in');
    check(display.get_n_monitors() === 2, 'two monitors again');
    check(B.get_monitor() === 1 && E.get_monitor() === 1, 'B and E are back on monitor 1');
    check(vws.getWorkspaceOf(B) === 0 && vws.getWorkspaceOf(E) === 1 && vws.getActive(1) === 1,
        'with their workspaces, and monitor 1 shows the workspace it showed before');
    check(visible(E) && B.is_hidden() && visible(A), 'E is on screen again');
    check(vws.getCount(0) === 2, `monitor 0 is back to A and one empty (${vws.getCount(0)})`);
    checkDots(1, 1, 'the returning monitor gets its dots');
    check(realSwitches === 0, `no real workspace switch (${realSwitches})`);
}

// Dialogs and moves at awkward moments, on monitor 0.
async function testFamilies() {
    const showing = async ws => {
        vws.switchMonitor(0, ws, {animate: false});
        await settle();
    };

    // A dialog that outlives its window keeps the workspace.
    await showing(0);
    await openWindow('F', 0);
    await clientAction('dialog', 'F');
    await waitFor(() => find('F-dialog') && !find('F-dialog').is_hidden(), 'the dialog of F');
    await settle();
    await clientAction('destroy', 'F');
    await waitFor(() => !find('F'), 'F to close');
    await settle();
    const dialog = find('F-dialog');
    check(vws.getWorkspaceOf(dialog) === 0 && visible(dialog), 'a dialog stays when its window closes');
    await showing(1);
    check(dialog.is_hidden(), 'and leaves the screen with its workspace');
    await showing(0);
    check(visible(dialog), 'and comes back with it');
    await clientAction('destroy', 'F-dialog');
    await waitFor(() => !find('F-dialog'), 'the dialog to close');

    // A window that gets a parent later goes along with it.
    const A = find('A');
    await showing(1);
    const G = await openWindow('G', 0);
    check(vws.getWorkspaceOf(G) === 1, 'G opens on workspace 1');
    await clientAction('reparent', 'G|A');
    await waitFor(() => G.get_transient_for() === A, 'A to become the parent of G');
    await settle();
    await showing(0);
    check(visible(A) && visible(G), 'G shows with its new parent');
    await showing(1);
    check(A.is_hidden() && G.is_hidden(), 'and hides with it');
    await clientAction('reparent', 'G|');
    await clientAction('destroy', 'G');
    await waitFor(() => !find('G'), 'G to close');

    // Shown on all workspaces and taken off again on another one: it stays
    // there, and so does the user.
    await showing(0);
    const H = await openWindow('H', 0);
    H.stick();
    await settle();
    await showing(1);
    check(!H.is_hidden(), 'H is on every workspace');
    H.unstick();
    await settle();
    check(vws.getActive(0) === 1 && vws.getWorkspaceOf(H) === 1 && visible(H),
        `taken off, H stays on the workspace being shown (${vws.getActive(0)}, ${vws.getWorkspaceOf(H)})`);

    // Moving a window while its monitor is still switching: the user ends up
    // with the window.
    vws.switchMonitor(0, 0);
    check(vws._switchAnimation, 'a switch is running');
    vws.moveWindow(A, 1);
    await waitFor(() => !vws._switchAnimation, 'the switch to end');
    await settle();
    state('moved during a switch');
    check(vws.getWorkspaceOf(A) === vws.getActive(0) && visible(A),
        `the window moved during a switch is on screen (active ${vws.getActive(0)}, A ${vws.getWorkspaceOf(A)})`);

    // The overview opened during a switch shows the workspace switched to.
    H.delete(rt());
    await waitFor(() => !find('H'), 'H to close');
    await settle();
    vws.moveWindow(A, 0);
    await showing(0);
    vws.switchMonitor(0, 1);
    check(vws._switchAnimation, 'another switch is running');
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    check(vws.getActive(0) === 1, `the overview opened during a switch ends it (${vws.getActive(0)})`);
    await hideOverview();
    await showing(0);
    check(realSwitches === 0, `no real workspace switch (${realSwitches})`);
}

// A window moved to another workspace with the keyboard stays where it is on
// screen while the workspaces slide behind it.
async function testMoveWithWindow() {
    const overlay = () => Main.layoutManager.uiGroup.get_children()
        .find(a => a.name === 'turtle-vws-switch');
    const cloneIn = (parent, window) => parent?.get_children()
        .find(a => a.source === window.get_compositor_private());
    // A window's clone among those of a workspace.
    const slidingClone = (ws, window) => cloneIn(overlay()?.get_children()
        .find(a => a.name === 'turtle-vws-switch-strip')?.get_child_at_index(ws), window);
    const offset = (clone, window) =>
        clone.get_transformed_position()[0] - window.get_compositor_private().x;
    const carriedStill = window => {
        const clone = cloneIn(overlay(), window);
        return clone && clone === overlay().get_last_child() && Math.abs(offset(clone, window)) < 0.01;
    };
    const midway = () => waitFor(() => {
        const {t} = vws.getBlend(0);
        return vws.isSwitching(0) && t > 0.2 && t < 0.8;
    }, 'the slide to be part-way', 3000);
    const done = async () => {
        await waitFor(() => !overlay(), 'the slide to end', 5000);
        await settle();
    };
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const press = async key => {
        const keys = [Clutter.KEY_Super_L, Clutter.KEY_Shift_L, key];
        for (const k of keys)
            keyboard.notify_keyval(GLib.get_monotonic_time(), k, Clutter.KeyState.PRESSED);
        for (const k of keys.reverse())
            keyboard.notify_keyval(GLib.get_monotonic_time(), k, Clutter.KeyState.RELEASED);
        await Scripting.sleep(20);
    };

    vws.switchMonitor(0, 0, {animate: false});
    await settle();
    const stays = await openWindow('Stays', 0);
    const moved = await openWindow('Moved', 0);
    moved.activate(rt());
    await waitFor(() => moved.has_focus(), 'the window to move to have the focus');
    const width = Main.layoutManager.monitors[0].width;
    const stSettings = St.Settings.get();
    stSettings.slow_down_factor = 8;

    await press(Clutter.KEY_Page_Down);
    check(vws.getWorkspaceOf(moved) === 1 && vws.getActive(0) === 1,
        'the shortcut moves the window and the user to the next workspace');
    await midway();
    await screenshot('move-with-window');
    let progress = vws.getProgress(0);
    check(carriedStill(moved), 'the moved window stays in place, on top');
    check(!slidingClone(0, moved) && !slidingClone(1, moved), 'and doesn\'t slide as well');
    check(Math.abs(offset(slidingClone(0, stays), stays) + progress * width) < 2,
        `the window left behind slides away (${offset(slidingClone(0, stays), stays)} at ${progress.toFixed(2)})`);
    check(vws.isWindowOnWorkspace(moved, 0, 0) && vws.isWindowOnWorkspace(moved, 0, 1) &&
        !vws.isWindowOnWorkspace(stays, 0, 1), 'the bar and dock see the moved window all the way');

    // Back again before it ended: from where it was.
    progress = vws.getProgress(0);
    await press(Clutter.KEY_Page_Up);
    check(vws.getActive(0) === 0 && vws.isSwitching(0) && vws.getProgress(0) > 0.05 &&
        vws.getProgress(0) <= progress + 0.4,
    `moving back turns the slide around (${progress.toFixed(2)} -> ${vws.getProgress(0).toFixed(2)})`);
    check(carriedStill(moved), 'with the window still in place');
    await done();
    check(vws.getWorkspaceOf(moved) === 0 && visible(moved) && visible(stays) && moved.has_focus() &&
        moved.get_compositor_private().opacity === 255 && stays.get_compositor_private().opacity === 255,
    'both windows are back on the first workspace');

    // Another switch during the slide leaves the window on its workspace.
    await press(Clutter.KEY_Page_Down);
    await midway();
    vws.switchRelative(0, -1, {quick: true});
    check(!cloneIn(overlay(), moved) && slidingClone(1, moved),
        'a switch during it slides the moved window away with its workspace');
    await done();
    check(vws.getActive(0) === 0 && moved.is_hidden() && visible(stays), 'and leaves it there');

    stSettings.slow_down_factor = 1;
    for (const [window, name] of [[stays, 'Stays'], [moved, 'Moved']]) {
        window.delete(rt());
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => !find(name), `${name} to close`);
    }
    await settle();
}

async function hideOverview() {
    if (Main.overview.visible) {
        const hidden = new Promise(resolve => {
            const id = Main.overview.connect('hidden', () => {
                Main.overview.disconnect(id);
                resolve();
            });
        });
        Main.overview.hide();
        await hidden;
    }
    await settle();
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
    await hideOverview();
    vws = Main.virtualWorkspaces;
    check(vws, 'per-monitor workspaces are enabled');
    // Test monitors get a new serial each time; let the one this test
    // unplugs and plugs back in keep its name, like a real monitor.
    const monitorKey = vws.monitorKey.bind(vws);
    vws.monitorKey = lm => lm.get_monitors()[0]?.get_vendor() === 'MetaTestVendor'
        ? 'test|external' : monitorKey(lm);
    vws._keys = vws._computeKeys();

    const monitorsChanged = new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    // Keep a reference: the monitor goes away when the object is collected.
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await monitorsChanged;
    await settle();
    check(display.get_n_monitors() === 2, 'two monitors');
    check(wm.n_workspaces === 2 && wm.get_active_workspace_index() === 0, 'two real workspaces, STAGE active');

    wm.connect('active-workspace-changed', () => realSwitches++);

    // Switching shows no "Workspace n / m" popup (the indicator and the
    // pills show the workspace).
    const osds = [];
    const showOne = Main.osdWindowManager.showOne.bind(Main.osdWindowManager);
    Main.osdWindowManager.showOne = (monitor, icon, label, ...rest) => {
        osds.push(label);
        showOne(monitor, icon, label, ...rest);
    };

    // The perf helper isn't used here, so it quits by itself after 30 s:
    // don't ask it to at the end.
    await Scripting.disableHelperAutoExit();

    const dir = GLib.dir_make_tmp('turtle-vws-XXXXXX');
    const clientPath = `${dir}/client.js`;
    GLib.file_set_contents(clientPath, CLIENT);
    Gio.Subprocess.new(['gjs', '-m', clientPath], Gio.SubprocessFlags.NONE);
    await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [APP_ID]),
        null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack()[0], 'test client');

    await testSwitching();
    await testActivation();
    await testGuards();
    testSeamGeometry();
    await testAnimationAndSwipe();
    await testSwitchStyles();
    await testCompaction();
    await testInsert();
    await testHotplug();
    await testFamilies();
    await testMoveWithWindow();
    check(osds.length === 0, `no OSD popup on workspace switches (${osds})`);

    for (const w of display.list_all_windows()) {
        if (w.get_title()?.startsWith('VwsTest-'))
            w.delete(rt());
    }
    await settle();
    console.log('vws test: all checks passed');
}
