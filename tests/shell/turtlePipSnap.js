/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks picture-in-picture windows that snap to the screen's
// edges (js/ui/turtle/pipSnap.js) headless, with real GTK4 client windows
// moved by their titlebar with a virtual pointer: thrown and dropped at
// edges and corners, edge tiling refused, and the top bar pushing them 1:1
// as it slides away and back for a fullscreen window, by itself, with
// workspace switches and with the overview. Run with TURTLE_PIP=1
// TURTLE_PANEL=1 TURTLE_PER_MONITOR_WORKSPACES=1 (set by tests/meson.build).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {pickSpot} from 'resource:///org/gnome/shell/ui/turtle/pipSnap.js';

import {createTestHelpers, rectStr} from './turtleHelpers.js';

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

export var METRICS = {};

const APP_ID = 'org.turtle.PipSnapTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {});
const windows = new Map();
const action = (name, fn) => {
    const a = new Gio.SimpleAction({name, parameter_type: new GLib.VariantType('s')});
    a.connect('activate', (_a, p) => fn(p.unpack()));
    app.add_action(a);
};
app.connect('startup', () => {
    app.hold();
    // 'title|key'
    action('open', arg => {
        const [title, key] = arg.split('|');
        const pip = title === 'Picture-in-Picture';
        const w = new Gtk.ApplicationWindow({application: app, title,
            default_width: pip ? 320 : 500, default_height: pip ? 200 : 360});
        windows.set(key, w);
        w.present();
    });
    action('grow', key => windows.get(key).set_default_size(400, 260));
    action('close', key => windows.get(key).close());
    action('fullscreen', key => windows.get(key).fullscreen());
    action('unfullscreen', key => windows.get(key).unfullscreen());
});
app.run([]);
`;

const GAP = 12;
// Where the titlebar is held: right of the title, left of its button.
const GRAB_X = 240;
const display = global.display;
const now = () => GLib.get_monotonic_time();
let vws, pip, settings, pointer, mon;

const {check, waitFor, settle, screenshot} = createTestHelpers('pip snap test', {
    shotPrefix: 'pip-snap',
    pollMs: 10,
});

function client(name, arg) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(APP_ID, `/${APP_ID.replaceAll('.', '/')}`,
            'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', [name, [new GLib.Variant('s', arg)], {}]),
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

async function openWindow(title, key) {
    const before = new Set(display.list_all_windows());
    const find = () => display.list_all_windows().find(w =>
        !before.has(w) && w.get_title() === title);
    await client('open', `${title}|${key}`);
    await waitFor(() => find()?.get_compositor_private() && !find().is_hidden() &&
        find().get_frame_rect().width > 0, `window ${key} to show`, 10000);
    const window = find();
    await settle(400);
    return window;
}

const barBottom = () => {
    const box = Main.layoutManager.panelBox;
    return box.visible ? box.y + box.height + box.translation_y : mon.y;
};

// Where a window at these edges belongs now.
function atEdges(window, {h, v}) {
    const f = window.get_frame_rect();
    const near = (a, b) => Math.abs(a - b) <= 1;
    return (h === 'left' ? near(f.x, mon.x + GAP)
        : h === 'right' ? near(f.x + f.width, mon.x + mon.width - GAP) : true) &&
        (v === 'top' ? near(f.y, Math.max(mon.y, barBottom()) + GAP)
            : v === 'bottom' ? near(f.y + f.height, mon.y + mon.height - GAP) : true);
}

const place = window => {
    const d = pip.snap?.describe(window);
    return `${rectStr(window.get_frame_rect())} at ${d?.h}/${d?.v}, bar ${barBottom()}`;
};

async function landed(window, edges, message) {
    await waitFor(() => !pip.snap.describe(window)?.gliding, `${message}: to land`);
    const d = pip.snap.describe(window);
    check(d.h === edges.h && d.v === edges.v && atEdges(window, edges),
        `${message} (${place(window)})`);
}

// Drags the window by its titlebar by (dx, dy) in the given time; held: rests
// there before letting go. Returns its frame right after.
async function drag(window, dx, dy, {ms = 150, held = false} = {}) {
    const f = window.get_frame_rect();
    const [x, y] = [f.x + GRAB_X, f.y + 20];
    pointer.notify_absolute_motion(now(), x, y);
    await Scripting.sleep(150);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(80);
    const start = now();
    for (;;) {
        const t = Math.min(1, (now() - start) / 1000 / ms);
        pointer.notify_absolute_motion(now(), x + dx * t, y + dy * t);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(8);
        if (t === 1)
            break;
    }
    if (held)
        await Scripting.sleep(400);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await Scripting.sleep(40);
    return window.get_frame_rect();
}

// Puts the window in the middle of the screen, held still, and lets the test
// throw it from there.
async function throwFromMiddle(window, dx, dy, {mode = 'edges', ...options} = {}) {
    settings.set_string('snap-to', 'off');
    const f = window.get_frame_rect();
    window.move_frame(true, mon.x + Math.round((mon.width - f.width) / 2),
        mon.y + Math.round((mon.height - f.height) / 2));
    await settle();
    // (On again it glides to the nearest edge at once: caught before that.)
    settings.set_string('snap-to', mode);
    pip.snap._states.get(window).flight = null;
    pip.snap._states.get(window).spot = null;
    window.move_frame(true, mon.x + Math.round((mon.width - f.width) / 2),
        mon.y + Math.round((mon.height - f.height) / 2));
    await settle();
    return drag(window, dx, dy, options);
}

// The widest gap seen between the window's top and where the bar puts it,
// on every frame until stop(); and how many places it was seen at.
function watchPush(window, topOf = () => window.get_frame_rect().y) {
    let worst = 0;
    const tops = new Set();
    const id = global.stage.connect('after-paint', () => {
        const top = topOf();
        if (top === null)
            return;
        tops.add(Math.round(top));
        worst = Math.max(worst, Math.abs(top - (Math.max(mon.y, barBottom()) + GAP)));
    });
    return () => {
        global.stage.disconnect(id);
        return {worst, steps: tops.size};
    };
}

function testPickSpot() {
    const bounds = {x1: 0, y1: 0, x2: 1000, y2: 600};
    const spot = (x, y, vx = 0, vy = 0) => {
        const s = pickSpot({x, y}, {x: vx, y: vy}, bounds, 100);
        return `${s.h}/${s.v}`;
    };
    check(spot(200, 300) === 'left/null', 'let go of: the nearest edge');
    check(spot(500, 200) === 'null/top', 'let go of nearer the top: the top edge');
    check(spot(80, 90) === 'left/top', 'near two edges: the corner');
    check(spot(500, 300, 900, 0) === 'right/null', 'thrown right: the right edge');
    check(spot(500, 300, 0, -900) === 'null/top', 'thrown up: the top edge');
    check(spot(500, 300, 3000, 1800) === 'right/bottom', 'thrown at a corner: the corner');
    check(spot(1000, 150, -20, 600) === 'right/null', 'thrown along its edge: stays at it');

    const corner = (x, y, vx = 0, vy = 0) => {
        const s = pickSpot({x, y}, {x: vx, y: vy}, bounds, 100, true);
        return `${s.h}/${s.v} ${s.x},${s.y}`;
    };
    check(corner(400, 250) === 'left/top 0,0', 'only corners, let go of: the nearest');
    check(corner(900, 580, -700, 0) === 'left/bottom 0,600', 'thrown left: across, along the bottom');
    check(corner(900, 580, -100, -700) === 'right/top 1000,0', 'thrown up: straight up');
    check(corner(900, 580, -2000, -1500) === 'left/top 0,0', 'thrown at the far corner: there');
    check(corner(900, 580, -3000, -600) === 'left/bottom 0,600', 'thrown left, slightly up: left');
}

async function testCorners(P) {
    await throwFromMiddle(P, 200, 0, {mode: 'corners'});
    let d = pip.snap.describe(P);
    await landed(P, {h: 'right', v: d.v}, 'only corners: thrown right it settles in a corner');
    check(d.v, `not at the edge (${d.h}/${d.v})`);

    // An edge it rests at is given up for the corners.
    await throwFromMiddle(P, 200, 0);
    await landed(P, {h: 'right', v: null}, 'at the right edge');
    settings.set_string('snap-to', 'corners');
    d = pip.snap.describe(P);
    check(d.h === 'right' && d.v && d.gliding, `it glides on to the corner (${d.h}/${d.v})`);
    await landed(P, {h: 'right', v: d.v}, 'and rests there');
    settings.set_string('snap-to', 'edges');
    await settle();
}

async function testThrows(P) {
    // (Edge tiling is off by default in tests, on in sessions.)
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    mutter.set_boolean('edge-tiling', true);
    const size = P.get_frame_rect();

    let at = await throwFromMiddle(P, 200, 0);
    check(pip.snap.describe(P)?.gliding && !atEdges(P, {h: 'right', v: null}),
        `let go of, it glides on (${rectStr(at)})`);
    await landed(P, {h: 'right', v: null}, 'thrown right it settles at the right edge');
    await screenshot('right');

    await throwFromMiddle(P, -240, -150);
    await landed(P, {h: 'left', v: 'top'}, 'thrown up and left it settles in the corner, below the bar');
    await screenshot('top-left');

    await throwFromMiddle(P, 0, -110);
    await landed(P, {h: null, v: 'top'}, 'thrown up it settles below the bar');

    // Held at the side of the screen, where mutter tiles it.
    at = P.get_frame_rect();
    let tiled = 0;
    const tiledId = P.connect('notify::maximized-vertically',
        () => (tiled += P.maximized_vertically ? 1 : 0));
    await drag(P, mon.x + mon.width - 5 - (at.x + GRAB_X), 180, {ms: 400, held: true});
    check(!Main.wm._tilePreview?.visible, 'no tile preview at the side of the screen');
    check(tiled === 1, `mutter did tile it as it was let go of (${tiled})`);
    await waitFor(() => !P.maximized_vertically, 'the tiling to be undone');
    await landed(P, {h: 'right', v: null}, 'dropped at the side it snaps instead of tiling');
    const f = P.get_frame_rect();
    check(f.width === size.width && f.height === size.height && P.is_above() &&
        P.is_on_all_workspaces(), `it kept its size, on top and tagging along (${rectStr(f)})`);
    // And at the top, where mutter maximizes it.
    await drag(P, -400, mon.y + 2 - (f.y + 20), {ms: 400, held: true});
    P.disconnect(tiledId);
    check(tiled === 2, `mutter did maximize it as it was let go of (${tiled})`);
    await landed(P, {h: null, v: 'top'}, 'dropped at the top it snaps instead of maximizing');
    check(P.get_frame_rect().width === size.width && !P.is_maximized(), 'it kept its size');

    // Pressed as it glides, it stops there; let go of, it goes on.
    await throwFromMiddle(P, 120, 0, {ms: 120});
    const g = P.get_frame_rect();
    pointer.notify_absolute_motion(now(), g.x + g.width / 2 + 30, g.y + g.height / 2);
    await Scripting.sleep(20);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(60);
    const caught = P.get_frame_rect();
    await Scripting.sleep(300);
    const still = P.get_frame_rect();
    check(caught.x === still.x && !atEdges(P, {h: 'right', v: null}),
        `pressed, it stops (${caught.x} ${still.x})`);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await landed(P, {h: 'right', v: null}, 'let go of, it goes on to its edge');
    mutter.reset('edge-tiling');
}

async function testResize(P) {
    await throwFromMiddle(P, 240, 150);
    await landed(P, {h: 'right', v: 'bottom'}, 'thrown down and right it settles in the corner');
    const {width} = P.get_frame_rect();
    await client('grow', 'pip');
    await waitFor(() => P.get_frame_rect().width > width, 'the PiP to grow');
    await settle();
    await landed(P, {h: 'right', v: 'bottom'}, 'grown by its app it stays in the corner');
}

// Past the side of the screen: only a part of it shows, which brings it back.
async function testTuck(P) {
    const PEEK = 24;
    const handle = () => pip.snap._states.get(P).handle;
    const tuckedLeft = () => {
        const f = P.get_frame_rect();
        const h = handle();
        return pip.snap.describe(P).tucked && f.x + f.width === mon.x + PEEK &&
            h?.visible && h.x === mon.x && h.width === PEEK && h.y === f.y && h.height === f.height;
    };
    const rested = async message => {
        await waitFor(() => !pip.snap.describe(P)?.gliding, `${message}: to rest`);
        await settle();
    };
    // Dragged until the pointer is at the side.
    const tuck = async options => {
        await throwFromMiddle(P, mon.x + 5 - (mon.x + (mon.width - P.get_frame_rect().width) / 2 + GRAB_X),
            0, {ms: 400, held: true, ...options});
        await rested('tucked away');
    };
    // Presses what shows of it, and moves by (dx, dy) before letting go.
    const pull = async (dx, dy) => {
        const f = P.get_frame_rect();
        const [x, y] = [mon.x + 10, f.y + f.height / 2];
        pointer.notify_absolute_motion(now(), x, y);
        await Scripting.sleep(150);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        let ahead = 0;
        for (let i = 1; i <= 20 && (dx || dy); i++) {
            pointer.notify_absolute_motion(now(), x + dx * i / 20, y + dy * i / 20);
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(20);
            ahead = Math.max(ahead, P.get_frame_rect().x - f.x - dx * i / 20);
        }
        if (dx || dy)
            await Scripting.sleep(400);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(40);
        await rested('let go of');
        return ahead;
    };

    await tuck();
    check(tuckedLeft(), `let go of past the side, only a part of it shows (${place(P)})`);
    const size = P.get_frame_rect();
    check(P.get_monitor() === mon.index, 'it is still on its monitor');
    check(display.focus_window !== P, 'without the focus');
    await screenshot('tucked');

    await pull(0, 0);
    check(!pip.snap.describe(P).tucked && atEdges(P, {h: 'left', v: null}) && !handle().visible,
        `clicked, it comes back to its edge (${place(P)})`);

    await tuck();
    const {y} = P.get_frame_rect();
    await pull(0, 90);
    check(tuckedLeft() && P.get_frame_rect().y === y + 90,
        `dragged along the side it stays tucked away (${place(P)})`);
    let ahead;
    await pull(20, 0);
    check(tuckedLeft(), `pulled only a little, it goes back (${place(P)})`);
    ahead = await pull(45, 0);
    check(!pip.snap.describe(P).tucked && atEdges(P, {h: 'left', v: null}),
        `pulled out some more, it comes out (${place(P)})`);
    check(ahead <= 2, `it followed the pointer (ahead by ${ahead})`);
    await tuck();
    ahead = await pull(150, 0);
    check(!pip.snap.describe(P).tucked && atEdges(P, {h: 'left', v: null}),
        `pulled out, it stays out (${place(P)})`);
    check(ahead <= 2, `it followed the pointer out (ahead by ${ahead})`);

    // Through the overview, and resized.
    await tuck();
    Main.overview.show();
    await waitFor(() => Main.overview._shown && !Main.overview.animationInProgress, 'the overview');
    check(!handle().visible, 'nothing covers the overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');
    await settle();
    check(tuckedLeft() && P.get_frame_rect().width === size.width, 'after the overview it is still tucked away');

    // Not where the other monitor would show it.
    settings.set_string('snap-to', 'off');
    P.move_frame(true, mon.x + mon.width - Math.round(size.width * 0.6), size.y);
    await settle();
    settings.set_string('snap-to', 'edges');
    await landed(P, {h: 'right', v: null}, 'next to another monitor it stays in full');
    check(!pip.snap.describe(P).tucked, 'and isn\'t tucked away');

    // Snapping turned off brings it back.
    await tuck();
    settings.set_string('snap-to', 'off');
    await settle();
    check(P.get_frame_rect().x >= mon.x, `with Snap To off it is back (${rectStr(P.get_frame_rect())})`);
    settings.set_string('snap-to', 'edges');
    await rested('snapping again');
}

async function testTopBar(M, P) {
    const {panelLook} = Main;
    await throwFromMiddle(P, 240, -150);
    await landed(P, {h: 'right', v: 'top'}, 'thrown up and right it settles in the corner');
    check(barBottom() > mon.y, `the bar is there (${barBottom()})`);
    const top = P.get_frame_rect().y;

    // The bar slides away for a fullscreen window.
    let stop = watchPush(P);
    M.make_fullscreen();
    await waitFor(() => panelLook.slidAway && barBottom() <= mon.y, 'the bar to slide away');
    await settle(300);
    let seen = stop();
    check(atEdges(P, {h: 'right', v: 'top'}) && P.get_frame_rect().y === mon.y + GAP,
        `the bar gone, it is pulled up to the edge (${top} -> ${P.get_frame_rect().y})`);
    check(seen.worst <= 1 && seen.steps > 4,
        `with the bar, frame by frame (off by ${seen.worst}, ${seen.steps} steps)`);
    await screenshot('bar-away');

    // The overview brings the bar, and its copy goes to the corner.
    stop = watchPush(P);
    Main.overview.show();
    await waitFor(() => Main.overview._shown && !Main.overview.animationInProgress, 'the overview');
    await settle();
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');
    await settle();
    seen = stop();
    check(seen.worst <= 1 && P.get_frame_rect().y === mon.y + GAP,
        `it follows the bar through the overview (off by ${seen.worst})`);

    // A switch to a workspace with the bar, and back: what shows then is a
    // copy, above the sliding workspaces.
    const actor = P.get_compositor_private();
    const copyTop = () => {
        const overlay = Main.layoutManager.uiGroup.get_children()
            .find(a => a.name === 'turtle-vws-switch');
        const copy = overlay?.get_children().find(c => c.source === actor);
        if (!copy)
            return null;
        return copy.get_transformed_position()[1] + P.get_frame_rect().y - actor.y;
    };
    for (const [ws, what] of [[1, 'pushed down'], [0, 'pulled up']]) {
        stop = watchPush(P, copyTop);
        vws.switchMonitor(mon.index, ws, {animate: true});
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(700);
        // eslint-disable-next-line no-await-in-loop
        await settle();
        seen = stop();
        check(seen.worst <= 1 && seen.steps > 4 && atEdges(P, {h: 'right', v: 'top'}),
            `${what} 1:1 by a switch to workspace ${ws + 1} (off by ${seen.worst}, ${seen.steps} steps, ${place(P)})`);
    }

    // At the right edge, only as far as the bar reaches it.
    stop = watchPush(P);
    M.unmake_fullscreen();
    await waitFor(() => !panelLook.slidAway && barBottom() > mon.y, 'the bar to slide back');
    await settle(300);
    seen = stop();
    check(seen.worst <= 1 && seen.steps > 4 && P.get_frame_rect().y === top,
        `the bar back, it pushes it down again (off by ${seen.worst}, ${seen.steps} steps)`);
    await screenshot('bar-back');
}

async function testOthers(P) {
    const Q = await openWindow('Picture-in-Picture', 'second');
    const d = pip.snap.describe(Q);
    check(d.h && d.v && atEdges(Q, d) && !P.get_frame_rect().overlap(Q.get_frame_rect()),
        `another one opens in a free corner (${place(Q)}; ${place(P)})`);
    await screenshot('two');
    await client('close', 'second');
    await settle();

    // To another monitor: the same edges there.
    const other = Main.layoutManager.monitors.find(m => m.index !== mon.index);
    P.move_to_monitor(other.index);
    await waitFor(() => P.get_monitor() === other.index, 'the PiP on the other monitor');
    await settle(300);
    const was = mon;
    const edges = pip.snap.describe(P);
    mon = other;
    const f = P.get_frame_rect();
    check(edges.v === 'top' && f.y === other.y + GAP && f.x + f.width === other.x + other.width - GAP,
        `moved to another monitor, it takes the same edges there (${rectStr(f)})`);
    mon = was;
    P.move_to_monitor(mon.index);
    await waitFor(() => P.get_monitor() === mon.index, 'the PiP back');
    await settle(300);
    await landed(P, {h: 'right', v: 'top'}, 'and back');

    // Dodging, it slides off at the edge the other monitor is at, without
    // showing up there.
    const actor = P.get_compositor_private();
    let entered = 0;
    const id = global.display.connect('window-entered-monitor', () => entered++);
    const r = P.get_frame_rect();
    check(pip.snap.dodge(P, r.x + r.width / 2, r.y + r.height / 2), 'it dodges');
    await waitFor(() => actor.translation_x > 100, 'it to be half way out');
    const {timeline} = pip.snap._states.get(P).slide;
    timeline.pause();
    const clip = actor.get_clip();
    check(actor.x + actor.translation_x + clip[0] === mon.x && clip[2] === mon.width,
        `drawn on its own monitor only (${clip})`);
    await screenshot('dodge-out');
    const colorAt = async (x, y) => {
        const [color] = await new Shell.Screenshot().pick_color(x, y);
        return color.to_string();
    };
    const [beside, away] = [await colorAt(other.x + 40, r.y + r.height / 2),
        await colorAt(other.x + 900, r.y + r.height / 2)];
    check(beside === away, `the other monitor shows its wallpaper there (${beside}, ${away})`);
    timeline.start();
    await landed(P, {h: 'left', v: 'top'}, 'it dodged to the other side');
    global.display.disconnect(id);
    check(actor.opacity === 255 && !actor.has_clip, 'and is as it was');
    check(entered === 0, 'never on the other monitor');

    settings.set_string('snap-to', 'off');
    P.move_frame(true, mon.x + 300, mon.y + 250);
    await settle();
    check(!pip.snap && P.get_frame_rect().x === mon.x + 300, 'off, it stays where it is put');
}

// The browser's fullscreen button and back: the size and corner are the same.
async function testFullscreen(P) {
    settings.set_string('snap-to', 'corners');
    await landed(P, {h: 'right', v: 'bottom'}, 'before fullscreen');
    const before = P.get_frame_rect();
    await client('fullscreen', 'pip');
    await waitFor(() => P.is_fullscreen() && P.get_frame_rect().width === mon.width, 'fullscreen');
    await settle(500);
    await client('unfullscreen', 'pip');
    await waitFor(() => !P.is_fullscreen(), 'fullscreen to end');
    await Scripting.sleep(1200);
    const after = P.get_frame_rect();
    check(after.width === before.width && after.height === before.height,
        `fullscreen and back keeps the size (${rectStr(before)} -> ${rectStr(after)})`);
    await landed(P, {h: 'right', v: 'bottom'}, 'and the corner');
}

export async function run() {
    await waitFor(() => !Main.layoutManager._startingUp, 'startup', 20000);
    await Scripting.disableHelperAutoExit();
    vws = Main.virtualWorkspaces;
    pip = Main.pip;
    check(vws && pip && Main.panelLook, 'workspaces, PiP handling and the turtle panel are on');
    settings = pip.settings;
    mon = Main.layoutManager.primaryMonitor;
    testPickSpot();

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    pointer.notify_absolute_motion(now(), mon.x + 200, mon.y + 400);
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await waitFor(() => Main.layoutManager.monitors.length === 2, 'two monitors');
    mon = Main.layoutManager.primaryMonitor;

    const dir = GLib.dir_make_tmp('turtle-pip-snap-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    const process = Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    try {
        await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [APP_ID]),
            null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack()[0], 'test client', 10000);
        const M = await openWindow('PipSnapTest-Main', 'main');
        M.move_to_monitor(mon.index);
        await settle();
        settings.set_string('snap-to', 'edges');
        const P = await openWindow('Picture-in-Picture', 'pip');
        if (P.get_monitor() !== mon.index) {
            P.move_to_monitor(mon.index);
            await settle(300);
        }
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible && Main.modalCount === 0, 'the overview to hide');
        await settle();
        await landed(P, {h: 'right', v: 'bottom'}, 'a new one opens in the bottom right corner');

        await testFullscreen(P);
        settings.set_string('snap-to', 'edges');
        await testThrows(P);
        await testCorners(P);
        await testTuck(P);
        await testResize(P);
        await testTopBar(M, P);
        await testOthers(P);
        console.log('pip snap test: all checks passed');
    } finally {
        settings.reset('snap-to');
        process.force_exit();
        await settle();
    }
}
