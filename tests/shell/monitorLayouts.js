// turtle-shell: checks the top bar, dock and workspace pills with two
// monitors stacked vertically (headless, a real GTK4 client), in both
// orders:
//  - primary below: a fullscreen window fills its monitor (the bar's strut
//    stays on the primary monitor while the bar is slid away), the bar
//    doesn't slide onto the monitor above, a window moved up stops once at
//    the bar and then moves into the monitor above (not again at the
//    monitors' shared edge), and a window released with its top behind the
//    bar moves below it.
//  - primary above: no barrier along the shared edge (the pointer crosses
//    both ways), and the hidden dock doesn't show on the monitor below.
//  - the pill over a maximized window: clear (white dots with a shadow)
//    with nothing under it, black once the window is under it; pushed in,
//    it stays while the pointer rests against the edge above it, keeps
//    mutter compositing (no direct scanout of the window under it), and
//    goes once the pointer leaves. Its black follows a switch of its
//    monitor's workspace and the overview 1:1, and fades back to clear
//    once the window is gone. With the transparent top bar turned off it is
//    always black, like the bar.
// Also checks that the wallpaper slides with a workspace switch. Run with
// TURTLE_PANEL=1 and TURTLE_PER_MONITOR_WORKSPACES=1 (tests/meson.build).
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers, now, rectStr} from './turtleHelpers.js';

export var METRICS = {};

Gio._promisify(Gio.DBusConnection.prototype, 'call');

const TITLE = 'LayoutTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'org.turtle.LayoutTest'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: '${TITLE}',
        default_width: 480, default_height: 320}).present();
});
app.run([]);
`;

const display = global.display;
let pointer;

const {check, waitFor, settle, screenshot} = createTestHelpers('layout test', {
    shotPrefix: 'layout',
    pollMs: 10,
});

function monitorsChanged() {
    return new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
}

// Stacks the two monitors, the primary one (the first) above or below.
async function stack(primaryAbove) {
    const bus = Gio.DBus.session;
    const call = (method, params) => bus.call('org.gnome.Mutter.DisplayConfig',
        '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig',
        method, params, null, Gio.DBusCallFlags.NONE, -1, null);
    const [serial, monitors] = (await call('GetCurrentState', null)).deepUnpack();
    const [a, b] = monitors.map(([spec, modes]) => {
        const mode = modes.find(m => m[6]['is-current']?.deepUnpack()) ?? modes[0];
        return {connector: spec[0], mode: mode[0], height: mode[2]};
    });
    const logical = primaryAbove
        ? [[0, 0, 1.0, 0, true, [[a.connector, a.mode, {}]]],
            [0, a.height, 1.0, 0, false, [[b.connector, b.mode, {}]]]]
        : [[0, b.height, 1.0, 0, true, [[a.connector, a.mode, {}]]],
            [0, 0, 1.0, 0, false, [[b.connector, b.mode, {}]]]];
    const changed = monitorsChanged();
    await call('ApplyMonitorsConfig',
        new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1, logical, {}]));
    await changed;
    await settle(500);
    const {primaryMonitor: p, monitors: all} = Main.layoutManager;
    const other = all.find(m => m !== p);
    check(primaryAbove ? other.y === p.y + p.height : p.y === other.y + other.height,
        `the primary monitor is ${primaryAbove ? 'above' : 'below'} the other one`);
    return {p, other};
}

// Presses on the window's titlebar at (x, y) and moves the pointer a little
// so mutter moves the window. GTK sometimes misses a press right after the
// window changed (fullscreen, moved): then the move starts the way the
// window menu's Move does.
async function startMove(window, x, y, dy) {
    window.activate(display.get_current_time_roundtrip());
    await waitFor(() => display.focus_window === window, 'the window to have focus');
    pointer.notify_absolute_motion(now(), x, y);
    await Scripting.sleep(500);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(100);
    for (let i = 1; i <= 5; i++) {
        pointer.notify_absolute_motion(now(), x, y + dy * i);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(16);
    }
    await Scripting.sleep(200);
    if (!Main.windowDrop.dragging) {
        console.log('layout test: no move from the titlebar press; starting it directly');
        const backend = global.stage.get_context().get_backend();
        window.begin_grab_op(Meta.GrabOp.MOVING, backend.get_pointer_sprite(global.stage),
            display.get_current_time_roundtrip(), null);
    }
    await waitFor(() => Main.windowDrop.dragging, 'mutter to move the window', 2000);
    return y + dy * 5;
}

function clientWindow() {
    return display.list_all_windows().find(w => w.get_title() === TITLE);
}

function findDot(actor) {
    if (actor instanceof St.Widget && actor.has_style_class_name('workspace-dot'))
        return actor;
    for (const child of actor.get_children()) {
        const dot = findDot(child);
        if (dot)
            return dot;
    }
    return null;
}

// The hover highlight: solid black on a clear pill, the lighter one on its
// black backdrop (like the top bar's buttons).
function isHoverFill(bg, solid) {
    return solid
        ? bg.red === 255 && bg.alpha > 0 && bg.alpha < 255
        : bg.red === 0 && bg.green === 0 && bg.blue === 0 && bg.alpha === 255;
}

// Clear like the top bar's indicator: no background of its own (but its
// hover highlight while hovered, also from the gap above it), white dots
// with the bar's soft shadow; black (behind the dots) by backdrop (0..1).
function checkPillLook(pill, backdrop, what, {hovered = false} = {}) {
    const bg = pill.button.get_theme_node().get_background_color();
    const dot = findDot(pill.button);
    const dotNode = dot?.get_theme_node();
    const dotColor = dotNode?.get_background_color();
    const solid = backdrop >= 0.5;
    check((hovered ? isHoverFill(bg, solid) : bg.alpha === 0) &&
        dotNode?.get_box_shadow() &&
        dotColor.red === 255 && dotColor.green === 255 && dotColor.blue === 255,
    `${what}: white dots with a shadow, ${hovered ? 'the hover highlight' : 'no background of the pill\'s own'} (${bg.to_string()})`);
    if (!hovered) {
        pill.button.add_style_pseudo_class('hover');
        const fill = pill.button.get_theme_node().get_background_color();
        pill.button.remove_style_pseudo_class('hover');
        check(isHoverFill(fill, solid),
            `${what}: hovered, ${solid ? 'the lighter' : 'a solid black'} pill (${fill.to_string()})`);
    }
    check(pill.backdropOpacity === backdrop,
        `${what}: the black behind it is at ${backdrop} (${pill.backdropOpacity})`);
    const [bx, by] = pill._backdrop.get_transformed_position();
    const [px, py] = pill.button.get_transformed_position();
    check(bx === px && by === py && pill._backdrop.width === pill.button.width &&
        pill._backdrop.height === pill.button.height,
    `${what}: the black covers the pill (${pill._backdrop.width}x${pill._backdrop.height})`);
}

// A maximized window covers the whole monitor (no top bar there): the pill
// slides away; pushing the top edge brings it back, and it stays while the
// pointer rests against the edge (in the gap above the pill), like the
// dock at the bottom edge. Shown over the window it is black; clear
// without it.
async function pillOverMaximized(window, pill, p, other) {
    pointer.notify_absolute_motion(now(), other.x + other.width / 2, other.y + other.height / 2);
    window.move_to_monitor(other.index);
    await settle(300);
    window.move_frame(true, other.x + 100, other.y + other.height - 400);
    await waitFor(() => pill.isShown && !pill._backdrop?.get_transition('opacity') &&
        !pill.get_transition('translation-y'), 'the pill to show, clear');
    checkPillLook(pill, 0, 'nothing under the pill');
    await screenshot('pill-clear');
    window.maximize();
    await waitFor(() => {
        const f = window.get_frame_rect();
        return f.x === other.x && f.y === other.y && f.width === other.width &&
            f.height === other.height;
    }, 'the window to cover the monitor above');
    await waitFor(() => !pill.isShown && !pill.get_transition('translation-y'),
        'the pill to slide away');
    check(!pill._unredirectDisabled, 'slid away, the pill lets mutter scan the window out');
    const [cx] = pill.button.get_transformed_position();
    const x = Math.round(cx + pill.button.width / 2);
    pointer.notify_absolute_motion(now(), x, other.y + other.height / 2);
    await settle(100);
    // At the edge, as after a push (the barrier holds the pointer there).
    pointer.notify_absolute_motion(now(), x, other.y);
    pill._pressureBarrier.emit('trigger');
    await waitFor(() => pill.isShown && !pill.get_transition('translation-y'),
        'the pill to come back');
    check(pill._unredirectDisabled, 'shown over the window, the pill keeps mutter compositing');
    await Scripting.sleep(2200); // past the reveal timeout
    check(pill.isShown && pill.hovered && pill.translation_y === 0,
        `the pointer resting at the edge keeps the pill (shown ${pill.isShown}, hovered ${pill.hovered})`);
    checkPillLook(pill, 1, 'shown over the maximized window, hovered from the edge',
        {hovered: true});
    await screenshot('pill-over-maximized');
    pointer.notify_absolute_motion(now(), x, other.y + other.height / 2);
    await waitFor(() => !pill.isShown && !pill.get_transition('translation-y'),
        'the pill to go once the pointer leaves', 3000);
    check(!pill._unredirectDisabled, 'slid away again, mutter may scan the window out');
    check(pill.backdropOpacity === 1, 'slid away over the window, it stays black');

    // A switch to the monitor's empty workspace takes the black along 1:1,
    // and back.
    const vws = Main.virtualWorkspaces;
    const settings = St.Settings.get();
    settings.slow_down_factor = 4;
    vws.switchMonitor(other.index, 1);
    await waitFor(() => vws.getProgress(other.index) > 0.3, 'the switch to get going', 3000);
    const progress = vws.getProgress(other.index);
    const mid = pill.backdropOpacity;
    check(vws.isSwitching(other.index) && Math.abs(mid - (1 - progress)) < 0.05,
        `mid-switch the black follows the switch (${mid.toFixed(2)} at ${progress.toFixed(2)})`);
    const slid = -pill.translation_y / pill.height;
    check(Math.abs(slid - (1 - progress)) < 0.05,
        `mid-switch the pill slides in with the switch (${slid.toFixed(2)} away at ${progress.toFixed(2)})`);
    await screenshot('pill-mid-switch');
    settings.slow_down_factor = 1;
    await waitFor(() => !vws.isSwitching(other.index) && vws.getActive(other.index) === 1,
        'the switch to end', 5000);
    await settle(300);
    checkPillLook(pill, 0, 'on the empty workspace');
    vws.switchMonitor(other.index, 0);
    await waitFor(() => !vws.isSwitching(other.index) && vws.getActive(other.index) === 0,
        'the switch back', 5000);
    await settle(300);
    check(pill.backdropOpacity === 1, 'back on the window\'s workspace, black again');

    // The overview takes it out (it is clear there, like the bar).
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress,
        'the overview', 3000);
    check(pill.backdropOpacity === 0, 'no black in the overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to close', 3000);
    await settle(300);
    check(pill.backdropOpacity === 1, 'black again after the overview');

    // The window gone, it fades back to clear.
    window.unmaximize();
    window.move_to_monitor(p.index);
    await waitFor(() => pill.isShown && pill._backdrop?.get_transition('opacity'),
        'the pill to come back, fading to clear', 3000);
    await waitFor(() => !pill._backdrop?.get_transition('opacity') &&
        !pill.get_transition('translation-y'), 'the fade to end', 3000);
    checkPillLook(pill, 0, 'with the window gone');

    // With the transparent top bar off (always black), the pill is black
    // too, with nothing under it.
    const turtle = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    turtle.set_boolean('panel-transparent', false);
    await waitFor(() => pill.backdropOpacity === 1 &&
        !pill._backdrop.get_transition('opacity'),
    'the pill to turn black with the transparent top bar off', 3000);
    check(Main.panelLook.solid, 'the bar is black too');
    checkPillLook(pill, 1, 'the transparent top bar off');
    await screenshot('pill-solid-bar');
    turtle.set_boolean('panel-transparent', true);
    await waitFor(() => pill.backdropOpacity === 0 &&
        !pill._backdrop.get_transition('opacity'),
    'the pill to turn clear again with the transparent top bar back on', 3000);
    checkPillLook(pill, 0, 'the transparent top bar back on');
    await settle(500);
}

async function primaryBelow(window) {
    const {p, other} = await stack(false);
    const area = Main.layoutManager.getWorkAreaForMonitor(p.index);
    check(area.y > p.y, `the bar reserves its height on the primary monitor (${rectStr(area)})`);
    const otherArea = Main.layoutManager.getWorkAreaForMonitor(other.index);
    check(otherArea.y === other.y && otherArea.height === other.height,
        `the monitor above keeps all of its height (${rectStr(otherArea)})`);

    // Fullscreen: fills its monitor, while the bar is slid away.
    window.move_to_monitor(p.index);
    await settle(300);
    window.make_fullscreen();
    await waitFor(() => Main.panelLook.slidAway &&
        !Main.layoutManager.panelBox.get_transition('translation-y'), 'the bar to slide away');
    await settle(500);
    const f = window.get_frame_rect();
    check(f.x === p.x && f.y === p.y && f.width === p.width && f.height === p.height,
        `the fullscreen window fills its monitor (${rectStr(f)})`);
    const areaNow = Main.layoutManager.getWorkAreaForMonitor(p.index);
    check(areaNow.y === area.y && areaNow.height === area.height,
        `the bar keeps its strut on its own monitor (${rectStr(areaNow)})`);
    const box = Main.layoutManager.panelBox;
    check(box.has_clip && box.y + box.translation_y + box.get_clip()[1] >= p.y,
        'the slid-away bar is clipped to its monitor');
    await screenshot('below-fullscreen');
    window.unmake_fullscreen();
    await waitFor(() => !window.is_fullscreen() && !Main.panelLook.slidAway, 'fullscreen to end');
    await settle(500);

    // The pill on the monitor above has its barrier: its top is a screen edge.
    const pill = Main.workspacePills.getPill(other.index);
    check(pill._barriers.length === 1, 'the pill above keeps its barrier');
    await pillOverMaximized(window, pill, p, other);

    // Moved up: one stop at the bar's bottom edge, none at the monitors'
    // shared edge, then into the monitor above with the pointer. Pressed low
    // on the titlebar, so the pointer can be below the bar while the
    // window's top is behind it.
    window.move_frame(true, p.x + 300, p.y + 250);
    await waitFor(() => window.get_frame_rect().y === p.y + 250, 'the window to move');
    await settle(300);
    const r = window.get_frame_rect();
    const [x, y0] = [r.x + Math.round(r.width / 2), r.y + 36];
    const y = await startMove(window, x, y0, -4);
    await settle(100);
    const offset = y - window.get_frame_rect().y;
    const tops = [];
    let py;
    for (py = y; py >= p.y + offset - 26; py -= 4) {
        pointer.notify_absolute_motion(now(), x, py);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(20);
        tops.push(window.get_frame_rect().y);
    }
    await settle(200);
    const atBar = tops.filter(t => t === area.y).length;
    const atSeam = tops.filter(t => t === p.y).length;
    check(atBar >= 4, `the window stops at the bar's bottom edge (${atBar} motions)`);
    check(atSeam <= 1, `the window doesn't stop at the monitors' shared edge (${atSeam} motions)`);
    const above = window.get_frame_rect().y;
    check(above === py + 4 - offset && above < p.y,
        `then it follows the pointer into the monitor above (top ${above - p.y}, pointer ${py + 4 - p.y}, offset ${offset})`);
    await screenshot('below-crossing');

    // Back down and released with its top behind the bar: moved below it.
    for (py += 4; py <= p.y + offset + 10; py += 4) {
        pointer.notify_absolute_motion(now(), x, py);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(20);
    }
    await settle(200);
    const behind = window.get_frame_rect().y;
    check(behind > p.y && behind < area.y,
        `the window's top can be behind the bar while moving (${behind - p.y} below the monitor's top)`);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await waitFor(() => window.get_frame_rect().y === area.y, 'the window to move below the bar', 2000);
    check(true, 'released there, it moves below the bar');
    await screenshot('below-released');

    // On up into the monitor above: the window's bottom doesn't stop at the
    // bar's bottom edge, but does at the monitors' shared edge.
    window.move_frame(true, p.x + 300, area.y + 100);
    await waitFor(() => window.get_frame_rect().y === area.y + 100, 'the window to move');
    await settle(300);
    const s = window.get_frame_rect();
    const [sx, sy0] = [s.x + Math.round(s.width / 2), s.y + 16];
    const sy = await startMove(window, sx, sy0, -4);
    await settle(100);
    const sOffset = sy - window.get_frame_rect().y;
    const bottoms = [];
    for (py = sy; py >= p.y + sOffset - s.height - 40; py -= 4) {
        pointer.notify_absolute_motion(now(), sx, py);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(20);
        const f = window.get_frame_rect();
        bottoms.push(f.y + f.height);
    }
    await settle(200);
    const bottomAtBar = bottoms.filter(b => b === area.y).length;
    const bottomAtSeam = bottoms.filter(b => b === p.y).length;
    check(bottomAtBar <= 1, `the window's bottom doesn't stop at the bar's bottom edge (${bottomAtBar} motions)`);
    check(bottomAtSeam >= 4, `the window's bottom stops at the monitors' shared edge (${bottomAtSeam} motions)`);
    const last = window.get_frame_rect();
    check(last.y + last.height < p.y && last.y === py + 4 - sOffset,
        `then it follows the pointer (bottom ${last.y + last.height - p.y})`);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await waitFor(() => !Main.windowDrop.dragging, 'the move to end');
    await settle(200);
    check(window.get_monitor() === other.index, 'released, it is on the monitor above');
    await screenshot('below-moved-up');
}

async function primaryAbove(window) {
    const {p, other} = await stack(true);
    const dock = Main.dock;
    check(dock._barriers.length === 0, 'no dock barrier along the shared bottom edge');
    const pill = Main.workspacePills.getPill(other.index);
    check(pill._barriers.length === 0, 'no pill barrier along the shared top edge');

    // The pointer crosses both ways (it used to be stopped by the dock's
    // and the pill's barriers).
    const cx = p.x + p.width / 2;
    pointer.notify_absolute_motion(now(), cx, p.y + p.height - 100);
    await Scripting.sleep(100);
    for (let i = 0; i < 40; i++) {
        pointer.notify_relative_motion(now(), 0, 5);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(6);
    }
    await Scripting.sleep(60);
    let [, py] = global.get_pointer();
    check(py >= other.y + 50, `the pointer moves down onto the lower monitor (${py})`);
    for (let i = 0; i < 40; i++) {
        pointer.notify_relative_motion(now(), 0, -5);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(6);
    }
    await Scripting.sleep(60);
    [, py] = global.get_pointer();
    check(py <= p.y + p.height - 50, `and back up onto the primary one (${py})`);
    pointer.notify_absolute_motion(now(), cx, p.y + p.height / 3);
    await settle(300);

    // A window dragged down by its titlebar lands on the lower monitor as
    // it is (it used to get stuck at the edge, or maximize).
    window.move_to_monitor(p.index);
    await settle(300);
    window.move_frame(true, p.x + 300, p.y + 200);
    await waitFor(() => window.get_frame_rect().y === p.y + 200, 'the window to move');
    await settle(300);
    const r = window.get_frame_rect();
    const [x, y0] = [r.x + Math.round(r.width / 2), r.y + 16];
    const y = await startMove(window, x, y0, 4);
    for (let py = y; py <= other.y + 300; py += 6) {
        pointer.notify_absolute_motion(now(), x, py);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(6);
    }
    await Scripting.sleep(150);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await settle(500);
    const landed = window.get_frame_rect();
    check(window.get_monitor() === other.index && !window.maximized_vertically &&
        landed.width === r.width && landed.y > other.y,
    `a window dragged down lands on the lower monitor, unmaximized (${rectStr(landed)})`);
    await screenshot('above-dragged-down');

    // A window over the dock: it slides away, but not onto the lower monitor.
    window.move_to_monitor(p.index);
    await settle(300);
    window.move_resize_frame(true, p.x + 100, p.y + p.height - 300, 600, 300);
    await waitFor(() => !dock.isShown && !dock.get_transition('translation-y'), 'the dock to slide away');
    const [, clipY, , clipH] = dock.get_clip();
    const top = dock.y + dock.translation_y + clipY;
    check(dock.has_clip && top >= p.y && top + clipH <= p.y + p.height,
        'the hidden dock is clipped to its monitor');
    await screenshot('above-dock-away');
}

async function wallpaperSlides(window) {
    const vws = Main.virtualWorkspaces;
    const p = Main.layoutManager.primaryIndex;
    const turtleSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const isWallpaper = a => a instanceof Meta.BackgroundGroup;
    // wallpaper-slide off (default): one still wallpaper under the sliding
    // windows; on: each workspace slides in on its own wallpaper.
    for (const slide of [false, true]) {
        turtleSettings.set_boolean('wallpaper-slide', slide);
        window.move_to_monitor(p);
        await settle(300);
        vws.moveWindowTo(window, p, 1);
        await settle(300);
        check(vws.getActive(p) === 0 && !vws.isWindowShown(window), 'the window is on the next workspace');
        const settings = St.Settings.get();
        settings.slow_down_factor = 4;
        vws.switchMonitor(p, 1);
        await Scripting.sleep(250);
        const overlay = Main.layoutManager.uiGroup.get_children()
            .find(a => a.name === 'turtle-vws-switch');
        const children = overlay?.get_children() ?? [];
        const still = children.filter(isWallpaper);
        const strip = children.find(a => !isWallpaper(a));
        // (One group per workspace: its wallpaper if it slides, then its
        // windows.)
        const sliding = strip?.get_children().flatMap(g => g.get_children())
            .filter(isWallpaper) ?? [];
        if (slide) {
            check(still.length === 0 && sliding.length === vws.getCount(p) &&
                sliding.every(b => b.get_n_children() > 0),
            `each workspace slides in on its own wallpaper (${sliding.length})`);
        } else {
            check(still.length === 1 && still[0].get_n_children() > 0 && sliding.length === 0,
                `the wallpaper stays still under the sliding windows (${still.length}, ${sliding.length})`);
        }
        await screenshot(slide ? 'wallpaper-slide' : 'wallpaper-still');
        settings.slow_down_factor = 1;
        // (The empty first workspace then goes away.)
        await waitFor(() => vws.isWindowShown(window) &&
            !Main.layoutManager.uiGroup.get_children().some(a => a.name === 'turtle-vws-switch'),
        'the switch to end', 5000);
        await settle(300);
    }
    turtleSettings.reset('wallpaper-slide');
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
    await Scripting.disableHelperAutoExit();
    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const m0 = Main.layoutManager.primaryMonitor;
    pointer.notify_absolute_motion(now(), m0.x + m0.width / 2, m0.y + m0.height / 2);
    // A new virtual pointer can start in the hot corner.
    await Scripting.sleep(300);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to close');
    }
    check(Main.virtualWorkspaces && Main.windowDrop && Main.sessionMode.usesTurtlePanel,
        'per-monitor workspaces and the turtle panel are on');

    const dir = GLib.dir_make_tmp('turtle-layout-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    await waitFor(() => clientWindow() &&
        Main.virtualWorkspaces.getWorkspaceOf(clientWindow()) !== undefined, 'the test window', 10000);
    const window = clientWindow();
    await settle(500);

    await wallpaperSlides(window);

    const changed = monitorsChanged();
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await changed;
    await settle();
    check(display.get_n_monitors() === 2, 'two monitors');

    await primaryBelow(window);
    await primaryAbove(window);

    window.delete(display.get_current_time_roundtrip());
    await settle(300);
    console.log('layout test: all checks passed');
}
