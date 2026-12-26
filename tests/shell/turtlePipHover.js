/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks what picture-in-picture windows do with the pointer
// over them (js/ui/turtle/pipHover.js) headless, with real GTK4 client
// windows that report the clicks they get, a virtual pointer and a virtual
// keyboard: Ghost (see-through, clicks reach the window underneath), Dodge
// (off the screen and in at the other side, snapping or not), Super holding
// either still for clicks, moving and closing, and Edge Gap. Run with TURTLE_PIP=1 TURTLE_PANEL=1
// TURTLE_PER_MONITOR_WORKSPACES=1 (set by tests/meson.build).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers, rectStr} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.turtle.PipHoverTest';
// Appends the key of the window clicked, or 'hover' as the pointer enters a
// PiP, to the file in argv.
const CLIENT = `
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
const log = Gio.File.new_for_path(ARGV[0]);
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {});
app.connect('startup', () => {
    app.hold();
    const open = new Gio.SimpleAction({name: 'open', parameter_type: new GLib.VariantType('s')});
    // 'title|key'
    open.connect('activate', (_a, p) => {
        const [title, key] = p.unpack().split('|');
        const pip = title === 'Picture-in-Picture';
        const w = new Gtk.ApplicationWindow({application: app, title,
            default_width: pip ? 320 : 900, default_height: pip ? 200 : 560});
        const say = text => {
            const stream = log.append_to(Gio.FileCreateFlags.NONE, null);
            stream.write_all(text + ' ', null);
            stream.close(null);
        };
        const click = new Gtk.GestureClick();
        click.connect('pressed', () => say(key));
        if (pip) {
            const motion = new Gtk.EventControllerMotion();
            motion.connect('enter', () => say('hover'));
            w.add_controller(motion);
        }
        const area = new Gtk.Box({hexpand: true, vexpand: true});
        area.add_controller(click);
        if (pip) {
            // Resizes it from inside, like browsers' PiPs.
            const edge = new Gtk.Box({width_request: 30});
            const press = new Gtk.GestureClick();
            press.connect('pressed', () => {
                w.get_surface().begin_resize(Gdk.SurfaceEdge.WEST, press.get_device(),
                    press.get_current_button(), 0, 0, press.get_current_event_time());
                // The release never comes: mutter has the pointer now.
                press.reset();
            });
            edge.add_controller(press);
            area.append(edge);
        }
        w.set_child(area);
        w.present();
    });
    app.add_action(open);
});
app.run([]);
`;

const GAP = 12;
const SOLID = 255;
const display = global.display;
const now = () => GLib.get_monotonic_time();
let pip, settings, pointer, keyboard, mon, log;

const {check, waitFor, settle, screenshot} = createTestHelpers('pip hover test', {
    shotPrefix: 'pip-hover',
    pollMs: 10,
});

async function openWindow(title, key) {
    const before = new Set(display.list_all_windows());
    const find = () => display.list_all_windows().find(w =>
        !before.has(w) && w.get_title() === title);
    Gio.DBus.session.call(APP_ID, `/${APP_ID.replaceAll('.', '/')}`,
        'org.freedesktop.Application', 'ActivateAction',
        new GLib.Variant('(sava{sv})', ['open', [new GLib.Variant('s', `${title}|${key}`)], {}]),
        null, Gio.DBusCallFlags.NONE, -1, null, null);
    await waitFor(() => find()?.get_compositor_private() && !find().is_hidden() &&
        find().get_frame_rect().width > 0, `window ${key} to show`, 10000);
    const window = find();
    await settle(400);
    return window;
}

const clicks = () => {
    const [, bytes] = GLib.file_get_contents(log);
    return new TextDecoder().decode(bytes).trim();
};

// Clicks where the pointer is; returns the windows that got it.
async function click(button = Clutter.BUTTON_PRIMARY) {
    GLib.file_set_contents(log, '');
    pointer.notify_button(now(), button, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(60);
    pointer.notify_button(now(), button, Clutter.ButtonState.RELEASED);
    await Scripting.sleep(200);
    return clicks();
}

async function moveTo(x, y, ms = 80) {
    const [x0, y0] = global.get_pointer();
    for (let i = 1; i <= 8; i++) {
        pointer.notify_absolute_motion(now(), x0 + (x - x0) * i / 8, y0 + (y - y0) * i / 8);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(ms / 8);
    }
}

const middle = window => {
    const f = window.get_frame_rect();
    return [f.x + f.width / 2, f.y + f.height / 2 + 20];
};
let superDown = false;
// Only on a change: mutter warns about a second release, failing the run.
const superKey = down => {
    if (down === superDown)
        return;
    superDown = down;
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
};
const opacityOf = window => window.get_compositor_private().opacity;
const isIn = (window, [x, y]) => {
    const f = window.get_frame_rect();
    return x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height;
};
const inCorner = window => {
    const f = window.get_frame_rect();
    const near = (a, b) => Math.abs(a - b) <= 1;
    const box = Main.layoutManager.panelBox;
    return (near(f.x, mon.x + GAP) || near(f.x + f.width, mon.x + mon.width - GAP)) &&
        (near(f.y, box.y + box.height + GAP) || near(f.y + f.height, mon.y + mon.height - GAP));
};
const surfaces = window => {
    const found = [];
    const walk = actor => {
        if (actor.constructor.$gtype.name.includes('SurfaceActor'))
            found.push(actor);
        actor.get_children().forEach(walk);
    };
    walk(window.get_compositor_private());
    return found;
};

async function hideOverview() {
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible && Main.modalCount === 0, 'the overview to hide');
    await settle();
}

async function testGhost(M, P) {
    P.move_frame(true, mon.x + 480, mon.y + 260);
    await settle();
    const at = middle(P);
    await moveTo(...at);
    await settle();
    check(await click() === 'pip' && opacityOf(P) === SOLID, 'Stay: the click goes to it');

    await moveTo(mon.x + 250, mon.y + 600);
    settings.set_string('hover-action', 'ghost');
    await settle();
    check(opacityOf(P) === SOLID, 'Ghost: solid with the pointer elsewhere');
    GLib.file_set_contents(log, '');
    await moveTo(...at);
    await waitFor(() => opacityOf(P) < 100, 'it to turn see-through');
    await settle(200);
    check(clicks() === '', `its app never heard of the pointer (${clicks()})`);
    await screenshot('ghost');
    let got = await click();
    check(got === 'main' && display.focus_window === M, `the click goes through it (${got})`);
    check(isIn(P, at), 'it stayed where it was');

    // Browsers' videos: mutter makes such surfaces reactive again.
    const [surface] = surfaces(P);
    surface.reactive = true;
    check(!surface.reactive, 'a surface updated by its app stays out of the way');

    // Super, the pointer still.
    GLib.file_set_contents(log, '');
    superKey(true);
    await waitFor(() => opacityOf(P) === SOLID, 'Super to make it solid');
    await waitFor(() => clicks() === 'hover', 'its app to hear of the pointer with Super');
    let grabbed = false;
    const id = display.connect('grab-op-begin', () => (grabbed = true));
    got = await click();
    check(got === 'pip' && !grabbed, `with Super the click goes to it, and doesn't move it (${got}, ${grabbed})`);
    superKey(false);
    await settle(300);
    check(!Main.overview.visible, 'letting go of Super after a click opens nothing');
    check(opacityOf(P) === SOLID && await click() === 'pip',
        'used, it is left alone until the pointer leaves');
    display.disconnect(id);

    await moveTo(mon.x + 250, mon.y + 600);
    await settle();
    await moveTo(...at);
    await waitFor(() => opacityOf(P) < 100, 'it to turn see-through again');

    // Clicked right after Super, before a poll or a frame: it still means the
    // PiP, not the window underneath.
    let moved = null;
    const begin = display.connect('grab-op-begin', (_d, window) => (moved = window));
    GLib.file_set_contents(log, '');
    superKey(true);
    got = await click();
    check(got.endsWith('pip') && !moved, `a click right after Super goes to it (${got}, ${moved?.get_title()} moved)`);
    superKey(false);
    await moveTo(mon.x + 250, mon.y + 600);
    await settle(300);

    // Resized by its app: the focused window keeps its size.
    M.focus(global.get_current_time());
    await settle();
    const size = rectStr(M.get_frame_rect());
    let f = P.get_frame_rect();
    const {width} = f;
    await moveTo(f.x + 15, f.y + f.height / 2 + 20);
    superKey(true);
    await Scripting.sleep(100);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await waitFor(() => moved === P, 'its app to resize it');
    await moveTo(f.x - 45, f.y + f.height / 2 + 20, 200);
    await waitFor(() => P.get_frame_rect().width > width + 40, 'it to grow');
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await settle(300);
    superKey(false);
    await settle(300);
    f = P.get_frame_rect();
    await moveTo(mon.x + 250, mon.y + 600);
    await waitFor(() => display.focus_window === M, 'the focus to return as the pointer leaves');
    check(rectStr(M.get_frame_rect()) === size,
        `resized with Super held, only it changed (${rectStr(f)}; ${size} -> ${rectStr(M.get_frame_rect())})`);
    display.disconnect(begin);
    P.move_resize_frame(true, mon.x + 480, mon.y + 260, width, f.height);
    await moveTo(mon.x + 250, mon.y + 600);
    await settle(300);
    await moveTo(...at);
    await waitFor(() => opacityOf(P) < 100, 'it to turn see-through once more');

    // Super held without a click, then a tap.
    superKey(true);
    await Scripting.sleep(500);
    check(opacityOf(P) === SOLID, 'held, it is solid');
    superKey(false);
    await settle(400);
    check(!Main.overview.visible && opacityOf(P) < 100,
        `let go of, it is see-through again, with no overview (${opacityOf(P)})`);

    // Its copy in the overview starts as it is on the desktop.
    let copyOpacity = null;
    const shown = Main.overview.connect('showing', () =>
        (copyOpacity = pip.overviewLayer.cloneOf(P)?.opacity));
    Main.overview.show();
    await waitFor(() => Main.overview.visible && copyOpacity !== null, 'the overview to open');
    Main.overview.disconnect(shown);
    await settle(500);
    check(copyOpacity < 100 && pip.overviewLayer.cloneOf(P).opacity === SOLID,
        `its copy in the overview starts see-through, and ends solid in the corner (${copyOpacity})`);
    await hideOverview();
    await waitFor(() => opacityOf(P) < 100, 'it to be see-through after the overview');

    superKey(true);
    await Scripting.sleep(60);
    superKey(false);
    await waitFor(() => Main.overview.visible, 'a tap of Super to open the overview');
    await settle(500);
    await hideOverview();

    // Leaving it.
    await moveTo(mon.x + 250, mon.y + 600);
    await waitFor(() => opacityOf(P) === SOLID, 'it to turn solid as the pointer leaves');
    check(surfaces(P).every(s => !s.reactive), 'and it still lets the pointer through');

    // Turned off under the pointer.
    await moveTo(...at);
    await waitFor(() => opacityOf(P) < 100, 'it to turn see-through');
    settings.set_string('hover-action', 'stay');
    await settle();
    check(surfaces(P).some(s => s.reactive) && opacityOf(P) === SOLID && !pip.hover, 'Stay again: solid, and there for the pointer');
    got = await click();
    check(got === 'pip', `and as it was, clicks go to it (${got}, pointer ${global.get_pointer().slice(0, 2)}, ${rectStr(P.get_frame_rect())})`);
}

async function landed(P, message) {
    await waitFor(() => !pip.snap.describe(P)?.gliding, message);
    await settle();
}

// Has the pointer come to P, and watches it dodge: the window moves once,
// while its actor is off its monitor.
async function dodge(P, message) {
    const at = middle(P);
    const from = P.get_frame_rect();
    const actor = P.get_compositor_private();
    const jumps = [];
    const id = P.connect('position-changed', () =>
        jumps.push(Math.abs(actor.translation_x || actor.translation_y)));
    GLib.file_set_contents(log, '');
    await moveTo(...at);
    await waitFor(() => !isIn(P, at), `it to get out of the way (${message})`);
    await landed(P, `it to rest (${message})`);
    P.disconnect(id);
    const to = P.get_frame_rect();
    check(!isIn(P, at) && jumps.length === 1 && jumps[0] >= 200 &&
        actor.translation_x === 0 && actor.translation_y === 0 && !actor.has_clip,
    `${message}: slid out of sight and in again (${rectStr(from)} -> ${rectStr(to)}, moved while ${jumps} px away)`);
    check(clicks() === '', `${message}: its app never heard of the pointer (${clicks()})`);
    return to;
}

async function testDodge(P) {
    // Without snapping: it stays where it is put until the pointer comes.
    await moveTo(mon.x + 250, mon.y + 600);
    settings.set_string('hover-action', 'dodge');
    P.move_frame(true, mon.x + 880, mon.y + 260);
    await settle(300);
    check(P.get_frame_rect().x === mon.x + 880, `not snapping, it stays where it is put (${rectStr(P.get_frame_rect())})`);

    const {width} = P.get_frame_rect();
    const [left, right] = [mon.x + GAP, mon.x + mon.width - GAP - width];
    let f = await dodge(P, 'near the right edge');
    check(f.x === left && f.y === mon.y + 260, 'to the left edge, as high up');
    f = await dodge(P, 'at the left edge');
    check(f.x === right && f.y === mon.y + 260, 'and back to the right edge');
    settings.set_string('snap-to', 'corners');
    await landed(P, 'it to snap');
    check(inCorner(P), `in a corner (${rectStr(P.get_frame_rect())})`);
    const {v} = pip.snap.describe(P);
    f = await dodge(P, 'in a corner');
    check(inCorner(P) && f.x === left && pip.snap.describe(P).v === v, 'to the corner across');

    // Half way out: a picture to look at, and Super brings it back.
    const corner = rectStr(P.get_frame_rect());
    const actor = P.get_compositor_private();
    pointer.notify_absolute_motion(now(), ...middle(P));
    await waitFor(() => actor.translation_x < -40, 'it to be on its way out');
    superKey(true);
    await landed(P, 'it to come back');
    check(rectStr(P.get_frame_rect()) === corner && actor.translation_x === 0,
        'Super on its way out brings it back');
    superKey(false);
    await waitFor(() => rectStr(P.get_frame_rect()) !== corner, 'it to go once Super is let go of');
    await landed(P, 'it to rest');
    await settle(300);
    if (Main.overview.visible)
        await hideOverview();

    // Edge Gap off.
    settings.set_boolean('snap-gap', false);
    await landed(P, 'it to close the gap');
    f = P.get_frame_rect();
    const box = Main.layoutManager.panelBox;
    check(f.x === mon.x + mon.width - width &&
        (f.y === box.y + box.height || f.y + f.height === mon.y + mon.height),
    `without the gap it is right at the edges (${rectStr(f)})`);
    await screenshot('no-gap');
    f = await dodge(P, 'without the gap');
    check(f.x === mon.x, 'right at the other edge');
    settings.reset('snap-gap');
    await landed(P, 'it to leave the gap');
    check(inCorner(P), 'and the gap is back');
    settings.set_string('snap-to', 'off');
    await settle();

    // Held by Super before the pointer comes.
    superKey(true);
    let at = middle(P);
    const still = rectStr(P.get_frame_rect());
    await moveTo(...at);
    await Scripting.sleep(400);
    check(rectStr(P.get_frame_rect()) === still, 'with Super held it stays');
    check(await click() === 'pip', 'and takes clicks');

    // Moved by its titlebar, Super held.
    f = P.get_frame_rect();
    await moveTo(f.x + 60, f.y + 20);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(80);
    await moveTo(mon.x + 560, mon.y + 300, 300);
    await Scripting.sleep(150);
    superKey(false);
    await Scripting.sleep(150);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await settle(400);
    at = global.get_pointer().slice(0, 2);
    check(isIn(P, at) && !inCorner(P) && !pip.snap.describe(P),
        `moved, it stays there with Super let go of (${rectStr(P.get_frame_rect())})`);
    await moveTo(mon.x + 250, mon.y + 600);
    await settle();
    await moveTo(...middle(P));
    await waitFor(() => pip.snap.isDodging(P), 'it to dodge once the pointer comes back');
    await landed(P, 'it to rest');

    // Two of them, and snapping.
    settings.set_string('snap-to', 'corners');
    await landed(P, 'it to snap');
    const Q = await openWindow('Picture-in-Picture', 'second');
    for (const w of [P, Q, P]) {
        // eslint-disable-next-line no-await-in-loop
        await moveTo(...middle(w));
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
        // eslint-disable-next-line no-await-in-loop
        await landed(w, 'it to rest');
        check(inCorner(w) && !P.get_frame_rect().overlap(Q.get_frame_rect()),
            `two of them dodge to free corners (${rectStr(P.get_frame_rect())}; ${rectStr(Q.get_frame_rect())})`);
    }

    // Closed with its own button.
    superKey(true);
    const q = Q.get_frame_rect();
    let gone = false;
    Q.connect('unmanaged', () => (gone = true));
    await moveTo(q.x + q.width - 24, q.y + 20);
    await Scripting.sleep(150);
    await click();
    superKey(false);
    await waitFor(() => gone, 'Super and its close button to close it');
    await settle();
    check(!Main.overview.visible, 'closed, and no overview');
}

export async function run() {
    await waitFor(() => !Main.layoutManager._startingUp, 'startup', 20000);
    await Scripting.disableHelperAutoExit();
    pip = Main.pip;
    check(pip && Main.virtualWorkspaces, 'workspaces and PiP handling are on');
    settings = pip.settings;
    mon = Main.layoutManager.primaryMonitor;

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    pointer.notify_absolute_motion(now(), mon.x + 200, mon.y + 400);

    const dir = GLib.dir_make_tmp('turtle-pip-hover-XXXXXX');
    log = `${dir}/clicks`;
    GLib.file_set_contents(log, '');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    const process = Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`, log], Gio.SubprocessFlags.NONE);
    try {
        await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [APP_ID]),
            null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack()[0], 'test client', 10000);
        const M = await openWindow('PipHoverTest-Main', 'main');
        await hideOverview();
        M.move_frame(true, mon.x + 190, mon.y + 100);
        const P = await openWindow('Picture-in-Picture', 'pip');
        await settle();
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        check(wm.get_string('mouse-button-modifier') === '<Super>', 'Super+drag moves windows, as usual');

        await testGhost(M, P);
        await testDodge(P);
        console.log('pip hover test: all checks passed');
    } finally {
        superKey(false);
        settings.reset('snap-to');
        settings.reset('snap-gap');
        settings.reset('hover-action');
        process.force_exit();
        await settle();
    }
}
