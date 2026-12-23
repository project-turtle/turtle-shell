// turtle-shell: checks dragging windows onto the workspace indicators
// (windowDrop.js), the workspace pills on other monitors (workspacePills.js),
// the desktop (out of the dock's window picker) and the dock, headless with
// two monitors and a real GTK4 client window moved by its titlebar with a
// virtual pointer. Run with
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

import {
    actorCenter as center,
    actorRect as rect,
    createTestHelpers,
    now,
} from './turtleHelpers.js';

export var METRICS = {};

const TITLE = 'DropTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'org.turtle.DropTest'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: '${TITLE}',
        default_width: 480, default_height: 320}).present();
});
app.run([]);
`;

const display = global.display;
let vws, drop, pointer, keyboard;

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

const colorStr = c => `rgb(${c.red}, ${c.green}, ${c.blue})`;

const {check, waitFor, settle, screenshot} = createTestHelpers('drop test', {
    shotPrefix: 'drop',
    pollMs: 10,
});

let pointerAt = [0, 0];

async function moveTo(x, y, steps = 10) {
    const [fx, fy] = pointerAt;
    for (let i = 1; i <= steps; i++) {
        pointer.notify_absolute_motion(now(), fx + (x - fx) * i / steps, fy + (y - fy) * i / steps);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(8);
    }
    pointerAt = [x, y];
    await Scripting.sleep(25);
}

function button(state) {
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
}

async function key(keyval) {
    keyboard.notify_keyval(now(), keyval, Clutter.KeyState.PRESSED);
    await Scripting.sleep(15);
    keyboard.notify_keyval(now(), keyval, Clutter.KeyState.RELEASED);
    await Scripting.sleep(50);
}

// Starts moving the window by its titlebar (GTK asks mutter for the move).
async function startDrag(window) {
    const f = window.get_frame_rect();
    const [x, y] = [f.x + f.width / 2, f.y + 16];
    await moveTo(x, y, 1);
    await Scripting.sleep(60);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(50);
    await moveTo(x, y + 30, 5);
    await waitFor(() => drop.dragging, 'mutter to start moving the window', 3000);
}

function clientWindows() {
    return display.list_all_windows().filter(w => w.get_title() === TITLE);
}

async function startClient(dir) {
    const before = clientWindows();
    Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    const fresh = () => clientWindows().find(w => !before.includes(w));
    await waitFor(() => fresh() && vws.getWorkspaceOf(fresh()) !== undefined,
        'the test window', 10000);
    const window = fresh();
    window.move_to_monitor(Main.layoutManager.primaryIndex);
    await settle(300);
    return window;
}

function thumbnailCenter(index) {
    return center(drop.strip._thumbnails[index]);
}

function near(a, b, slack = 2) {
    return Math.abs(a - b) <= slack;
}

// The ring is around thumbnail index, just outside it.
function ringOn(strip, index) {
    const ring = strip.dropRing;
    if (!ring?.mapped)
        return false;
    const [r, t] = [rect(ring), rect(strip._thumbnails[index])];
    const near = (a, b) => Math.abs(a - b) <= 2;
    return near(r.x, t.x - 3) && near(r.y, t.y - 3) &&
        near(r.w, t.w + 6) && near(r.h, t.h + 6);
}

// The slot open before thumbnail index is as far from its neighbours as
// thumbnails are from each other.
function checkSlotSpacing(strip, index) {
    const slot = rect(strip.slot);
    const thumbs = strip._thumbnails.map(t => rect(t));
    const spacing = strip.get_theme_node().get_length('spacing');
    const after = thumbs[index].x - slot.x - slot.w;
    const before = index > 0
        ? slot.x - thumbs[index - 1].x - thumbs[index - 1].w : spacing;
    check(Math.abs(before - spacing) <= 1.5 && Math.abs(after - spacing) <= 1.5,
        `the slot has even spacing (${before} and ${after} px, ${spacing} between thumbnails)`);
}

function isTarget(strip, index, gap = false) {
    const target = strip.dropTarget;
    return target?.index === index && target.gap === gap;
}

// Thumbnails draw only windows: the empty workspace at the end has no "+".
function plainThumbnails(strip) {
    return strip._thumbnails.every(t => t.get_children().every(c => !(c instanceof St.Icon)));
}

// Frames painted with the window showing although it is parked on another
// workspace, until stop() is called.
function watchFlashes(window) {
    const actor = window.get_compositor_private();
    let flashes = 0;
    const id = global.stage.connect('before-paint', () => {
        if (actor.visible && actor.opacity > 0 && !vws.isWindowShown(window))
            flashes++;
    });
    return {
        stop() {
            global.stage.disconnect(id);
            return flashes;
        },
    };
}

async function testIndicatorDrop(window) {
    const primary = Main.layoutManager.primaryIndex;
    const indicator = Main.panel.statusArea.workspaceIndicator;
    const panelBottom = rect(Main.layoutManager.panelBox).y + rect(Main.layoutManager.panelBox).h;
    const before = window.get_frame_rect();
    check(vws.getCount(primary) === 2 && vws.getWorkspaceOf(window) === 0,
        'the window is on the first of two workspaces');

    // Onto the indicator: the strip drops below the bar.
    await startDrag(window);
    await moveTo(...center(indicator), 20);
    await waitFor(() => drop.stripMonitor === primary, 'the strip to drop', 2000);
    await settle(300);
    const strip = drop.strip;
    const box = rect(strip.get_parent());
    check(box.y >= panelBottom, `the strip is below the bar (${box.y} >= ${panelBottom})`);
    check(near(box.x + box.w / 2, center(indicator)[0], 3),
        'the strip is centered under the indicator');
    check(strip._thumbnails.length === 2 && strip._thumbnails[1].empty && plainThumbnails(strip),
        'a thumbnail per workspace, the last one empty and without a "+"');
    const actor = window.get_compositor_private();
    check(strip.heldWindow === window && strip._thumbnails[0].empty &&
        strip._thumbnails[0]._windows.get_children().every(c => c.source !== actor),
    'the held window is left out of its workspace\'s thumbnail');
    const ghost = drop.ghost;
    const uiChildren = Main.layoutManager.uiGroup.get_children();
    check(ghost && actor.opacity === 0,
        'the window is hidden behind a copy of it');
    check(uiChildren.indexOf(ghost) > uiChildren.indexOf(strip.get_parent().get_parent()),
        'the copy is above the strip');
    const [gx, gy] = ghost.get_transformed_position();
    const [gw, gh] = ghost.get_transformed_size();
    const [px, py] = global.get_pointer();
    check(Math.max(gw, gh) <= 260 && ghost.opacity < 255,
        `it shrank and turned translucent (${Math.round(gw)}x${Math.round(gh)}, opacity ${ghost.opacity})`);
    check(px >= gx && px <= gx + gw && py >= gy - 1 && py <= gy + gh,
        'it hangs at the pointer');
    await screenshot('strip-down');

    // Onto the empty workspace: the drop moves the window there, never
    // showing it on the current workspace.
    await moveTo(...thumbnailCenter(1), 15);
    await waitFor(() => isTarget(strip, 1), 'the empty workspace to be the drop target');
    await Scripting.sleep(200);
    check(ringOn(strip, 1) && !strip.slot, 'a ring shows around it, no slot opens');
    check(strip._thumbnails[0]._windows.get_children().every(c => c.source !== actor),
        'the held window stays out of its workspace\'s thumbnail');
    await screenshot('over-empty');
    const dropped = new Promise(resolve => {
        const id = drop.connect('dropped', () => {
            drop.disconnect(id);
            resolve();
        });
    });
    const flashes = watchFlashes(window);
    button(Clutter.ButtonState.RELEASED);
    await dropped;
    await settle(300);
    const flashed = flashes.stop();
    check(flashed === 0, `the window never shows on the current workspace (${flashed} frames)`);
    check(drop.stripMonitor === -1, 'the strip goes away after the drop');
    check(!drop.ghost && actor.opacity === 255,
        'the copy is gone and the window (now parked) is no longer hidden');
    check(vws.getWorkspaceOf(window) === 1 && !vws.isWindowShown(window),
        'dropped on the empty workspace: the window moved to a new workspace');
    check(vws.getActive(primary) === 0, 'the monitor stays on its workspace');
    check(vws.getCount(primary) === 3, 'another empty workspace at the end');
    const after = window.get_frame_rect();
    check(near(after.x, before.x) && near(after.y, before.y),
        `it is back where it was before the drag (${after.x},${after.y} vs ${before.x},${before.y})`);
    await screenshot('dropped');

    // Follow it there (the empty first workspace goes away).
    vws.switchMonitor(primary, 1, {animate: false});
    await settle(300);
    await waitFor(() => vws.isWindowShown(window) && vws.getCount(primary) === 2,
        'the window\'s workspace, two in all');
    window.activate(global.get_current_time());
    await settle(300);

    // Released in the bar: mutter still maximizes it, and nothing moves.
    const ws = vws.getWorkspaceOf(window);
    const free = window.get_frame_rect();
    await startDrag(window);
    await moveTo(...center(indicator), 20);
    await waitFor(() => drop.stripMonitor === primary, 'the strip to drop again', 2000);
    await Scripting.sleep(300);
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => window.maximized_horizontally && window.maximized_vertically,
        'the window to maximize', 3000);
    await settle(300);
    check(drop.stripMonitor === -1 && vws.getWorkspaceOf(window) === ws,
        'released in the bar: maximized, on the same workspace');

    // mutter maximizes by where the last pointer motion was, so a quick
    // release on the strip can maximize too: a drop undoes it.
    drop._drop({window, rect: free, maximized: false, tiled: false}, primary, ws);
    await waitFor(() => !window.maximized_horizontally && !window.maximized_vertically,
        'the drop to unmaximize it', 3000);
    await settle(500);
    const restored = window.get_frame_rect();
    check(near(restored.x, free.x) && near(restored.y, free.y) && near(restored.width, free.width),
        `a drop undoes a maximize mutter did at the release (${restored.x},${restored.y})`);

    // Esc over the empty workspace: cancelled, nothing moves.
    await startDrag(window);
    await moveTo(...center(indicator), 20);
    await waitFor(() => drop.stripMonitor === primary, 'the strip to drop again', 2000);
    await settle(300);
    await moveTo(...thumbnailCenter(drop.strip._thumbnails.length - 1), 15);
    await key(Clutter.KEY_Escape);
    await settle(300);
    check(!drop.dragging && drop.stripMonitor === -1, 'Esc ends the move and the strip goes');
    button(Clutter.ButtonState.RELEASED);
    await settle(300);
    check(vws.getWorkspaceOf(window) === ws && vws.isWindowShown(window),
        'Esc over the empty workspace: the window stays');

    // Leaving the strip puts it away, mid-drag; the window is back in the
    // strip's thumbnail as it goes.
    await startDrag(window);
    await moveTo(...center(indicator), 20);
    await waitFor(() => drop.stripMonitor === primary, 'the strip to drop again', 2000);
    const leaving = drop.strip;
    check(leaving.heldWindow === window, 'held again');
    let heldAtHide;
    const hiddenId = drop.connect('strip-hidden', () => (heldAtHide = leaving.heldWindow));
    const m = Main.layoutManager.primaryMonitor;
    await moveTo(m.x + m.width / 2, m.y + m.height * 0.7, 15);
    await waitFor(() => drop.stripMonitor === -1, 'the strip to go away', 2000);
    check(drop.dragging, 'leaving the strip puts it away while the drag goes on');
    drop.disconnect(hiddenId);
    check(heldAtHide === null, 'the window is no longer held out of the strip');
    await waitFor(() => !drop.ghost, 'the copy to grow back into the window', 2000);
    check(window.get_compositor_private().opacity === 255, 'the window shows again');
    button(Clutter.ButtonState.RELEASED);
    await settle(300);
    check(vws.getWorkspaceOf(window) === ws, 'released outside: the window stays');

    // Passing over the indicator quickly doesn't drop it.
    let shown = false;
    const id = drop.connect('strip-shown', () => (shown = true));
    await startDrag(window);
    const [ix, iy] = center(indicator);
    await moveTo(ix - 150, iy + 40, 10);
    await moveTo(ix + 150, iy + 40, 4);
    pointer.notify_absolute_motion(now(), ix, iy);
    await Scripting.sleep(40);
    await moveTo(ix + 150, m.y + m.height / 2, 4);
    button(Clutter.ButtonState.RELEASED);
    await settle(300);
    drop.disconnect(id);
    check(!shown, 'a drag passing over the indicator doesn\'t drop the strip');
}

async function testPill(window) {
    const pills = Main.workspacePills;
    const m1i = Main.layoutManager.monitors.findIndex((_m, i) => i !== Main.layoutManager.primaryIndex);
    const m1 = Main.layoutManager.monitors[m1i];
    check(pills.pills.length === 1, 'one pill, for the other monitor');
    const pill = pills.getPill(m1i);
    check(pill && pill.button.mapped && pill.isShown, 'the pill is shown');
    const r = rect(pill.button);
    check(near(r.x + r.w / 2, m1.x + m1.width / 2, 1) && r.y >= m1.y && r.y - m1.y < 12,
        `it floats at the top center of its monitor (${r.x},${r.y})`);
    const dots = pill.button.child._groups;
    check(dots.length === 1 && dots[0].monitor === m1i &&
        dots[0].indicators._getActiveIndicators().length === vws.getCount(m1i),
        'it shows a dot per workspace of its monitor');
    check(!Main.panel.statusArea.workspaceIndicator._workspaceIndicators._groups
        .some(g => g.monitor === m1i), 'the top bar shows only the primary monitor');
    await screenshot('pill');

    // A click enters the overview; the pill gives way to the strips there.
    pointerAt = center(pill.button);
    await moveTo(...pointerAt, 1);
    await Scripting.sleep(200);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(80);
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress,
        'the overview', 3000);
    await settle(400);
    check(!pill.button.visible, 'a click on the pill enters the overview, which hides it');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to close', 3000);
    await settle(400);
    check(pill.button.visible && pill.button.opacity === 255, 'back after the overview');

    // So does a click in the gap above it, up to the screen edge (like the
    // top bar's buttons), which also highlights it.
    const pr = rect(pill.button);
    check(pr.y > m1.y, `there is a gap above the pill (${pr.y - m1.y} px)`);
    pointerAt = [pr.x + pr.w / 2, m1.y];
    await moveTo(...pointerAt, 1);
    await Scripting.sleep(200);
    check(pill.hovered && pill.button.hover, 'the gap above the pill highlights it');
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(80);
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress,
        'the overview from a click above the pill', 3000);
    await settle(400);
    check(!pill.button.visible, 'a click above the pill enters the overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to close', 3000);
    await settle(400);
    check(pill.button.visible && pill.button.opacity === 255, 'back after the overview');

    // Scrolling on it switches its monitor's workspace (it has one window
    // there, so two workspaces).
    window.move_to_monitor(m1i);
    window.move_frame(true, m1.x + 100, m1.y + m1.height - 400);
    await settle(400);
    check(vws.getCount(m1i) === 2, 'the window gives the other monitor a second workspace');
    await moveTo(...center(pill.button), 1);
    await Scripting.sleep(200);
    pointer.notify_discrete_scroll(now(), Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
    await waitFor(() => vws.getActive(m1i) === 1, 'the scroll to switch', 3000);
    check(true, 'scrolling on the pill switches its monitor\'s workspace');
    pointer.notify_discrete_scroll(now(), Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL);
    await waitFor(() => vws.getActive(m1i) === 0, 'the scroll back', 3000);
    await settle(500);

    // A window under it: it slides away, and comes back for pressure at the
    // top edge and while hovered.
    const m = Main.layoutManager.primaryMonitor;
    await moveTo(m.x + m.width / 2, m.y + m.height / 2, 1);
    window.move_frame(true, m1.x + m1.width / 2 - 200, m1.y);
    await waitFor(() => !pill.isShown, 'the pill to slide away', 3000);
    await settle(400);
    check(pill.translation_y < -r.h, 'a window under the pill: it slides away');
    await screenshot('pill-away');
    pill._pressureBarrier.emit('trigger');
    await waitFor(() => pill.isShown, 'the pill to come back', 2000);
    check(true, 'pushing the top edge brings it back');
    await waitFor(() => !pill.isShown, 'it to slide away again', 4000);
    check(true, 'and it goes again when the pointer doesn\'t come');

    // Shown for the whole of a window drag; the drag drops its strip.
    window.move_frame(true, m1.x + 100, m1.y + m1.height - 400);
    await settle(300);
    await waitFor(() => pill.isShown, 'the pill to come back with the window gone', 2000);
    window.move_to_monitor(Main.layoutManager.primaryIndex);
    await settle(400);
    check(vws.getCount(m1i) === 1, 'the other monitor is empty again');
    window.move_frame(true, m.x + 200, m.y + 200);
    await settle(300);
    // Hide it under another window first: the drag must bring it back.
    const other = await startClient(globalThis.turtleDropDir);
    other.move_to_monitor(m1i);
    other.move_frame(true, m1.x + m1.width / 2 - 200, m1.y);
    await waitFor(() => !pill.isShown, 'the pill to slide away under the other window', 3000);
    await startDrag(window);
    await waitFor(() => pill.isShown, 'the pill to come back for the drag', 2000);
    check(true, 'a window drag brings the pill back');
    await settle(300);
    await moveTo(...center(pill.button), 25);
    await waitFor(() => drop.stripMonitor === m1i, 'the other monitor\'s strip', 2000);
    await settle(300);
    const stripBox = rect(drop.strip.get_parent());
    check(stripBox.y >= rect(pill.button).y + rect(pill.button).h,
        'the strip drops below the pill');
    const count = drop.strip._thumbnails.length;
    await moveTo(...thumbnailCenter(count - 1), 15);
    await waitFor(() => isTarget(drop.strip, count - 1),
        'the other monitor\'s empty workspace to be the drop target');
    await Scripting.sleep(200);
    check(ringOn(drop.strip, count - 1), 'a ring shows around it');
    check(plainThumbnails(drop.strip), 'no "+" on the pill\'s strip either');
    await screenshot('pill-strip');
    const pillFlashes = watchFlashes(window);
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => window.get_monitor() === m1i && vws.getWorkspaceOf(window) === count - 1,
        'the window to move to the other monitor\'s new workspace', 3000);
    await settle(300);
    const pillFlashed = pillFlashes.stop();
    check(pillFlashed === 0, `the window never shows meanwhile (${pillFlashed} frames)`);
    check(!vws.isWindowShown(window) && vws.getActive(m1i) === 0,
        `dropped on the pill's empty workspace: on the other monitor's workspace ${count - 1}, which isn't shown`);
    await settle(500);
    await screenshot('after-pill-drop');
    other.delete(display.get_current_time_roundtrip());
    await settle(300);
}

// Releasing between two thumbnails (here before the first) makes a new
// workspace there; the strip opens a slot for it.
async function testGapDrop(window) {
    const primary = Main.layoutManager.primaryIndex;
    const m = Main.layoutManager.primaryMonitor;
    const indicator = Main.panel.statusArea.workspaceIndicator;
    check(vws.moveWindowTo(window, primary, vws.getActive(primary)),
        'the window comes back to the primary monitor\'s current workspace');
    window.move_frame(true, m.x + 300, m.y + 250);
    await settle(300);
    const other = await startClient(globalThis.turtleDropDir);
    other.move_frame(true, m.x + 700, m.y + 300);
    await settle(300);
    const active = vws.getActive(primary);
    const count = vws.getCount(primary);
    check(vws.getWorkspaceOf(window) === active && vws.getWorkspaceOf(other) === active &&
        vws.isWindowShown(window) && vws.isWindowShown(other),
    'two windows on the shown workspace');
    window.activate(global.get_current_time());
    await settle(300);

    await startDrag(window);
    await moveTo(...center(indicator), 20);
    await waitFor(() => drop.stripMonitor === primary, 'the strip to drop', 2000);
    await settle(300);
    const strip = drop.strip;
    const first = rect(strip._thumbnails[0]);
    await moveTo(first.x - 6, first.y + first.h / 2, 15);
    await waitFor(() => isTarget(strip, 0, true),
        'the gap before the first workspace to be the drop target', 2000);
    await settle(400);
    const slot = strip.slot;
    const moved = rect(strip._thumbnails[0]);
    check(slot?.mapped && Math.abs(rect(slot).w - first.w / 2) <= 2 && rect(slot).x < moved.x,
        `a slot opens there (${slot ? Math.round(rect(slot).w) : 0} px wide)`);
    check(moved.x - first.x > first.w / 4,
        `the thumbnails part for it (${Math.round(moved.x - first.x)} px)`);
    check(!strip.dropRing, 'no ring around a thumbnail');
    checkSlotSpacing(strip, 0);
    await screenshot('gap-hover');

    // Between two thumbnails. (Over another thumbnail first: the open slot
    // closes, which moves the gaps.)
    const last = strip._thumbnails.length - 1;
    await moveTo(...thumbnailCenter(last), 15);
    await settle(400);
    check(!strip.slot && ringOn(strip, last), 'over a thumbnail, the slot closes and the ring shows');
    const [a, b] = [rect(strip._thumbnails[active]), rect(strip._thumbnails[active + 1])];
    await moveTo((a.x + a.w + b.x) / 2, a.y + a.h / 2, 15);
    await waitFor(() => isTarget(strip, active + 1, true),
        'the gap after the current workspace to be the drop target', 2000);
    await settle(400);
    checkSlotSpacing(strip, active + 1);
    await screenshot('gap-between');

    // And back before the first.
    await moveTo(...thumbnailCenter(last), 15);
    await settle(400);
    const start = rect(strip._thumbnails[0]);
    await moveTo(start.x - 6, start.y + start.h / 2, 15);
    await waitFor(() => isTarget(strip, 0, true),
        'the gap before the first workspace to be the drop target again', 2000);
    await settle(400);

    const dropped = new Promise(resolve => {
        const id = drop.connect('dropped', () => {
            drop.disconnect(id);
            resolve();
        });
    });
    const flashes = watchFlashes(window);
    button(Clutter.ButtonState.RELEASED);
    await dropped;
    await settle(300);
    const flashed = flashes.stop();
    check(flashed === 0, `the window never shows on the current workspace (${flashed} frames)`);
    check(vws.getWorkspaceOf(window) === 0 && vws.getWorkspaceOf(other) === active + 1 &&
        vws.getCount(primary) === count + 1,
    'released before the first workspace: the window is on a new first workspace');
    check(vws.getActive(primary) === active + 1 && !vws.isWindowShown(window) &&
        vws.isWindowShown(other), 'the monitor still shows the other window (no switch)');
    await screenshot('gap-dropped');
    other.delete(display.get_current_time_roundtrip());
    await settle(300);
}

// A window dragged out of the dock's window picker (dockApps.js) drops the
// strip from the indicator the same way, and released on a thumbnail moves
// there without a switch.
async function testPickerDrop(window) {
    const primary = Main.layoutManager.primaryIndex;
    const indicator = Main.panel.statusArea.workspaceIndicator;
    const dock = Main.dock;
    vws.moveWindowTo(window, primary, vws.getActive(primary));
    await settle(500);
    const active = vws.getActive(primary);
    check(vws.isWindowShown(window) && vws.getCount(primary) === active + 2,
        `the window is on the shown workspace, an empty one after it (${active}/${vws.getCount(primary)})`);

    const app = Shell.WindowTracker.get_default().get_window_app(window);
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await settle(300);
    const icon = dock.getAppItems().find(i => i.app === app)?.icon;
    check(icon, 'the test app is in the dock');
    const picker = dock.apps.openPicker(icon);
    await waitFor(() => picker.actor.visible && picker.items.length > 0, 'the window picker');
    await settle(400);
    const item = picker.items.find(i => i.metaWindow === window);
    check(item, 'the window is in the picker');
    await screenshot('picker');

    const [x, y] = center(item._clone);
    await moveTo(x, y, 6);
    await Scripting.sleep(150);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(100);
    await moveTo(x + 20, y - 20, 6);
    await waitFor(() => drop.dragging && !picker.isOpen, 'the picker drag to start', 2000);
    await moveTo(...center(indicator), 25);
    await waitFor(() => drop.stripMonitor === primary, 'the strip to drop for the picker drag', 2000);
    await settle(300);
    const strip = drop.strip;
    check(strip.heldWindow === window, 'the strip leaves the dragged window out');
    const last = strip._thumbnails.length - 1;
    await moveTo(...thumbnailCenter(last), 15);
    await settle(300);
    await screenshot('picker-drag-strip');
    button(Clutter.ButtonState.RELEASED);
    await settle(800);
    check(vws.getWorkspaceOf(window) === last && !vws.isWindowShown(window) &&
        vws.getActive(primary) === active,
    'released on the empty workspace\'s thumbnail, the window moves there (no switch)');
    check(drop.stripMonitor === -1 && !drop.dragging && !dock.apps._picker,
        'the strip and the picker are gone');
    await screenshot('picker-dropped');
}

// Samples an actor's stage size, distance from a point and opacity every few
// ms until the returned function is called, which returns the samples.
// getActor() returns null once the actor is gone.
function sampleActor(getActor, [px, py], label) {
    const samples = [];
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
        const actor = getActor();
        if (actor?.visible && actor.opacity > 0) {
            const [x, y] = actor.get_transformed_position();
            const [width, height] = actor.get_transformed_size();
            samples.push({
                width,
                distance: Math.hypot(x + width / 2 - px, y + height / 2 - py),
                opacity: actor.opacity,
            });
        }
        return GLib.SOURCE_CONTINUE;
    });
    return () => {
        GLib.source_remove(id);
        console.log(`drop test: ${label} (width@distance/opacity): ${samples.map(
            v => `${Math.round(v.width)}@${Math.round(v.distance)}/${v.opacity}`).join(' ')}`);
        return samples;
    };
}

// The window picker grows out of its icon and shrinks back into it; a
// window dragged out of it and let go still shrunken stays put; dragged
// onto the desktop it grows into the window, shrinks again back over the
// dock, and is placed where it was dropped.
async function testPickerDesktopDrop(window) {
    const primary = Main.layoutManager.primaryIndex;
    const m0 = Main.layoutManager.primaryMonitor;
    const dock = Main.dock;
    const settings = St.Settings.get();
    const actor = window.get_compositor_private();
    const active = vws.getActive(primary);
    check(!vws.isWindowShown(window), 'the window is on another workspace');

    const app = Shell.WindowTracker.get_default().get_window_app(window);
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await settle(300);
    const icon = dock.getAppItems().find(i => i.app === app)?.icon;
    const iconCenter = center(icon);

    // Opening: grows out of the icon, fading in.
    settings.slow_down_factor = 4;
    let picker = dock.apps.openPicker(icon);
    // (destroyed once closed)
    const pickerActor = () => picker._destroyed ? null : picker.actor;
    const stopOpening = sampleActor(pickerActor, iconCenter, 'picker opening');
    await waitFor(() => picker.actor.visible && picker.actor.opacity === 255 &&
        picker.actor.scale_x === 1, 'the picker to open', 4000);
    const opening = stopOpening();
    const [openWidth] = picker.actor.get_transformed_size();
    check(opening.length > 2 && opening[0].width < openWidth / 2 && opening[0].opacity < 200,
        `the picker grows out of its icon, fading in (first ${Math.round(opening[0]?.width)} wide, ` +
        `opacity ${opening[0]?.opacity}; ${Math.round(openWidth)} open)`);
    check(opening.every((v, i) => i === 0 || v.width >= opening[i - 1].width - 1),
        'and only grows while opening');

    // Closing: shrinks back into it, fading out.
    const stopClosing = sampleActor(pickerActor, iconCenter, 'picker closing');
    picker.close();
    await waitFor(() => !pickerActor()?.visible, 'the picker to close', 4000);
    const closing = stopClosing();
    const lastClosing = closing[closing.length - 1];
    check(closing.length > 2 && lastClosing.width < openWidth / 2 && lastClosing.opacity < 160,
        `closing, it shrinks back into the icon and fades (last ${Math.round(lastClosing?.width)} wide, ` +
        `${Math.round(lastClosing?.distance)}px away, opacity ${lastClosing?.opacity})`);
    settings.slow_down_factor = 1;
    await settle(300);

    // Its window dragged a little way out of the picker.
    const dragOut = async () => {
        dock.revealForDrag();
        await waitFor(() => dock.isShown, 'the dock to show');
        picker = dock.apps.openPicker(icon);
        await waitFor(() => picker.actor.visible && picker.actor.opacity === 255, 'the picker');
        await settle(300);
        const dragged = picker.items.find(i => i.metaWindow === window);
        const [x, y] = center(dragged._clone);
        await moveTo(x, y, 6);
        await Scripting.sleep(150);
        button(Clutter.ButtonState.PRESSED);
        await Scripting.sleep(100);
        await moveTo(x + 10, y - 20, 6);
        await waitFor(() => drop.dragging && !picker.isOpen, 'the picker drag to start', 2000);
        await settle(300);
        return dragged;
    };

    // Let go while still shrunken, where the picker was: the drag is
    // cancelled, the window stays in its place on its workspace.
    const placeBefore = window.get_frame_rect();
    const wsBefore = vws.getWorkspaceOf(window);
    let item = await dragOut();
    check(!item.grown, 'where the picker was, the copy is shrunken');
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => !drop.dragging && !dock.apps._picker, 'the let-go drag to end', 3000);
    await settle(500);
    const placeAfter = window.get_frame_rect();
    check(vws.getWorkspaceOf(window) === wsBefore && !vws.isWindowShown(window) &&
        vws.getActive(primary) === active && placeAfter.equal(placeBefore) && !window.minimized,
    `let go shrunken, the drag is cancelled: the window stays on ws ${wsBefore} ` +
        `(on ${vws.getWorkspaceOf(window)}, shown ${vws.isWindowShown(window)}), in its place ` +
        `(${placeAfter.x},${placeAfter.y} vs ${placeBefore.x},${placeBefore.y})`);

    // Dragged out onto the desktop: the copy grows into the window.
    item = await dragOut();
    const copy = () => item._drag?.clone;
    const copySize = () => copy()?.get_transformed_size() ?? [0, 0];
    check(item._drag && !item._drag.grown && Math.max(...copySize()) <= 260,
        `over the picker's place it stays shrunken (${copySize().map(Math.round)})`);
    const target = [m0.x + m0.width / 2 + 80, m0.y + m0.height / 2 - 40];
    await moveTo(...target, 20);
    await waitFor(() => item._drag?.grown, 'the copy to grow over the desktop', 2000);
    await settle(400);
    let [cw, ch] = copySize();
    check(near(cw, actor.width, 2) && near(ch, actor.height, 2) && copy().opacity === 255,
        `over the desktop it grows into the window (${Math.round(cw)}x${Math.round(ch)} ` +
        `vs ${actor.width}x${actor.height}, opacity ${copy()?.opacity})`);
    const [cx, cy] = copy().get_transformed_position();
    check(target[0] >= cx && target[0] <= cx + cw && target[1] >= cy && target[1] <= cy + ch,
        'under the pointer');
    await screenshot('picker-drag-grown');

    // Back over the dock it shrinks again.
    const dash = dock.dashRect;
    await moveTo(dash.x + dash.width / 2, dash.y + dash.height / 2, 15);
    await waitFor(() => item._drag && !item._drag.grown, 'the copy to shrink over the dock', 2000);
    await settle(400);
    [cw, ch] = copySize();
    check(Math.max(cw, ch) <= 260 && copy().opacity < 255,
        `back over the dock it shrinks (${Math.round(cw)}x${Math.round(ch)}, opacity ${copy()?.opacity})`);

    // Held high, with the window's top above the bar, the bar stops the
    // copy as it stops a window moved by its titlebar.
    const area = Main.layoutManager.getWorkAreaForMonitor(primary);
    const high = [target[0], area.y + 60];
    await moveTo(...high, 20);
    await waitFor(() => item._drag?.grown, 'the copy to grow again', 2000);
    await settle(400);
    const copyTop = () => {
        const w = window.get_frame_rect(), b = window.get_buffer_rect();
        return copy().get_transformed_position()[1] + w.y - b.y;
    };
    check(item._drag.grabbed.y > 60 + 20 && near(copyTop(), area.y, 2),
        `held high, the copy stops at the bar (its top at ${Math.round(copyTop())}, ` +
        `the bar's bottom ${area.y}; held ${Math.round(item._drag.grabbed.y)}px down)`);
    await screenshot('picker-drag-high');

    // Dropped there: placed where the copy shows it, below the bar.
    const expected = item.windowDrag.grownFrame();
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => vws.isWindowShown(window), 'the dropped window to show', 3000);
    await settle(500);
    const frame = window.get_frame_rect();
    check(expected && near(frame.x, expected.x, 2) && near(frame.y, expected.y, 2) &&
        frame.y >= area.y,
    `dropped on the desktop, the window is placed where its copy was, below the bar ` +
        `(${frame.x},${frame.y} vs ${expected?.x},${expected?.y}; bar bottom ${area.y})`);
    check(vws.getWorkspaceOf(window) === active && vws.getActive(primary) === active &&
        display.focus_window === window,
    'on the current workspace (no switch), focused');
    check(actor.opacity === 255 && !drop.dragging && !dock.apps._picker,
        'the window shows again, the drag and the picker are gone');
    await screenshot('picker-dropped-desktop');
}

// Outside the overview, dragging the app's dock icon pops its (only) window
// out of it: the icon over the dock, the window itself over the desktop;
// dropped there, it comes over from its workspace. A window already on this
// workspace doesn't pop out, and in the overview the icon drags as stock.
async function testIconDesktopDrop(window) {
    const primary = Main.layoutManager.primaryIndex;
    const m0 = Main.layoutManager.primaryMonitor;
    const dock = Main.dock;
    const actor = window.get_compositor_private();
    const active = vws.getActive(primary);
    vws.moveWindowTo(window, primary, vws.getCount(primary) - 1);
    await settle(500);
    const app = Shell.WindowTracker.get_default().get_window_app(window);
    check(!vws.isWindowShown(window) && vws.getActive(primary) === active &&
        app.get_windows().filter(w => w.get_title() === TITLE).length === 1,
    'the app\'s one window is on another workspace');

    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await settle(300);
    const icon = dock.getAppItems().find(i => i.app === app)?.icon;
    check(icon, 'the test app is in the dock');

    // Picked up: still the icon, over the dock.
    const [x, y] = center(icon);
    await moveTo(x, y, 6);
    await Scripting.sleep(150);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(300);
    await moveTo(x + 24, y - 4, 8);
    await waitFor(() => dock.apps._iconDrag, 'the icon drag to start', 2000);
    await settle(300);
    const copy = dock.apps._iconDrag.copy;
    check(copy.window === window && icon.metaWindow === window && !copy.grown &&
        copy.clone.opacity === 0 && copy.box.get_child_at_index(0).opacity === 255,
    `over the dock it is still the icon (copy opacity ${copy.clone.opacity})`);
    await screenshot('icon-drag-dock');

    // Onto the desktop: the window grows out of it under the pointer.
    const target = [m0.x + m0.width / 2 - 60, m0.y + m0.height / 2 - 60];
    await moveTo(...target, 20);
    await waitFor(() => copy.grown, 'the window to pop out over the desktop', 2000);
    await settle(400);
    let [cw, ch] = copy.clone.get_transformed_size();
    check(near(cw, actor.width, 2) && near(ch, actor.height, 2) && copy.clone.opacity === 255 &&
        actor.opacity === 0,
    `over the desktop the window pops out at full size (${Math.round(cw)}x${Math.round(ch)} ` +
        `vs ${actor.width}x${actor.height}), the real one hidden`);
    const [cx, cy] = copy.clone.get_transformed_position();
    const f = window.get_frame_rect(), b = window.get_buffer_rect();
    check(near(target[0], cx + f.x - b.x + f.width / 2, 3) && target[1] > cy + f.y - b.y &&
        target[1] < cy + f.y - b.y + 40,
    'held by the middle of its top edge');
    await screenshot('icon-drag-grown');

    // Back over the dock: the icon again.
    const dash = dock.dashRect;
    await moveTo(dash.x + dash.width / 2, dash.y + dash.height / 2, 15);
    await waitFor(() => !copy.grown, 'the window to go back into the icon', 2000);
    await settle(400);
    check(copy.clone.opacity === 0 && actor.opacity === 255,
        'back over the dock it is the icon again, the real window not hidden');

    // Out again, then straight up into the top bar (away from the
    // indicator): still the window, stopped below the bar.
    await moveTo(...target, 20);
    await waitFor(() => copy.grown, 'the window to pop out again', 2000);
    await settle(300);
    const area = Main.layoutManager.getWorkAreaForMonitor(primary);
    const indicator = rect(Main.panel.statusArea.workspaceIndicator);
    const bar = rect(Main.layoutManager.panelBox);
    const inBar = [indicator.x - 150, bar.y + bar.h / 2];
    await moveTo(...inBar, 15);
    await settle(400);
    const copyTop = () => copy.clone.get_transformed_position()[1] + f.y - b.y;
    check(copy.grown && drop.stripMonitor === -1 && near(copyTop(), area.y, 2),
        `over the top bar it is still the window, stopped at the bar (top at ` +
        `${Math.round(copyTop())}, the bar's bottom ${area.y}; grown ${copy.grown})`);
    await screenshot('icon-drag-bar');

    // Dropped there: the window comes over, placed where it shows.
    const expected = copy.grownFrame();
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => vws.isWindowShown(window), 'the dropped window to show', 3000);
    await settle(500);
    const frame = window.get_frame_rect();
    check(expected && near(frame.x, expected.x, 2) && near(frame.y, expected.y, 2) &&
        frame.y >= area.y,
    `dropped over the top bar, the window is where it showed, below the bar ` +
        `(${frame.x},${frame.y} vs ${expected?.x},${expected?.y})`);
    check(vws.getWorkspaceOf(window) === active && vws.getActive(primary) === active &&
        display.focus_window === window && actor.opacity === 255,
    'it came over to the current workspace (no switch), focused and shown');
    check(!dock.apps._iconDrag && !drop.dragging && !('metaWindow' in icon) &&
        !('windowDrag' in icon), 'the icon drag is cleaned up');
    await screenshot('icon-dropped-desktop');

    // Its window is shown on this workspace now: nothing pops out (the
    // stock drag).
    check(dock.apps._iconDragActor(icon, () => null) === null && !dock.apps._iconDrag,
        'with its window shown on this workspace, nothing pops out');

    // Minimized on this workspace, it pops out, and dropped it unminimizes
    // where it shows.
    window.minimize();
    await waitFor(() => window.minimized && !actor.visible, 'the window to minimize', 3000);
    await settle(300);
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await settle(300);
    const [ix, iy] = center(icon);
    await moveTo(ix, iy, 6);
    await Scripting.sleep(150);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(300);
    await moveTo(ix + 24, iy - 4, 8);
    await waitFor(() => dock.apps._iconDrag, 'the minimized window\'s drag to start', 2000);
    const minCopy = dock.apps._iconDrag.copy;
    check(minCopy.window === window, 'minimized on this workspace, it pops out');
    await moveTo(...target, 20);
    await waitFor(() => minCopy.grown, 'the minimized window to pop out', 2000);
    await settle(400);
    [cw, ch] = minCopy.clone.get_transformed_size();
    check(near(cw, actor.width, 2) && near(ch, actor.height, 2),
        `over the desktop it is the whole window (${Math.round(cw)}x${Math.round(ch)})`);
    await screenshot('icon-drag-minimized');
    const minExpected = minCopy.grownFrame();
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => !window.minimized && vws.isWindowShown(window), 'the window to unminimize', 3000);
    await settle(500);
    const minFrame = window.get_frame_rect();
    check(near(minFrame.x, minExpected.x, 2) && near(minFrame.y, minExpected.y, 2) &&
        display.focus_window === window && actor.opacity === 255 && !dock.apps._iconDrag,
    `dropped, it unminimizes where it showed (${minFrame.x},${minFrame.y} vs ` +
        `${minExpected.x},${minExpected.y}), focused`);

    // In the overview the icon drags as stock (a new window where dropped).
    Main.overview.show();
    await waitFor(() => Main.overview.visible, 'the overview to open');
    check(dock.apps._iconDragActor(icon, () => null) === null && !dock.apps._iconDrag,
        'in the overview the icon drag is stock');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to close');
    await settle(300);
}

// Dim Background Windows: the picker shows a dimmed window undimmed (the
// window itself stays dimmed); a window dragged out of the picker isn't
// dimmed while dragged (its copy paints its effects), and is again once the
// drag is cancelled.
async function testDragUndimmed(window) {
    const dock = Main.dock;
    const m0 = Main.layoutManager.primaryMonitor;
    const bc = Main.backgroundClick;
    check(bc, 'background clicks are on');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    settings.set_string('background-click', 'bring-forward');
    settings.set_boolean('dim-background-windows', true);
    const other = await startClient(globalThis.turtleDropDir);
    other.move_frame(true, m0.x + 500, m0.y + 120);
    Main.activateWindow(other);
    await settle(600);
    const dimmed = () => bc.dimmedWindows().includes(window);
    check(vws.isWindowShown(window) && dimmed() && bc.dimLevel(window) > 0.9,
        'the other window focused, the window is dimmed');

    const app = Shell.WindowTracker.get_default().get_window_app(window);
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await settle(300);
    const icon = dock.getAppItems().find(i => i.app === app)?.icon;
    const picker = dock.apps.openPicker(icon);
    await waitFor(() => picker.actor.visible && picker.actor.opacity === 255, 'the picker');
    await settle(300);
    const item = picker.items.find(i => i.metaWindow === window);
    const [x, y] = center(item._clone);

    // The preview looks the same with the dim on as with it off.
    check(dimmed() && bc.dimLevel(window) > 0.9, 'with the picker open, the window is dimmed');
    const dimmedPreview = await pickColor(x, y);
    await screenshot('picker-undimmed-preview');
    settings.set_boolean('dim-background-windows', false);
    await waitFor(() => !dimmed() && bc.dimLevel(window) === 0, 'the dim to turn off');
    await settle(400);
    const plainPreview = await pickColor(x, y);
    const brightness = c => c.red + c.green + c.blue;
    check(brightness(plainPreview) > 300 &&
        Math.abs(brightness(dimmedPreview) - brightness(plainPreview)) <= 9,
    `the preview isn't darkened by the dim (${colorStr(dimmedPreview)} dimmed, ` +
        `${colorStr(plainPreview)} not)`);
    settings.set_boolean('dim-background-windows', true);
    await waitFor(() => dimmed() && bc.dimLevel(window) > 0.9, 'the window to be dimmed again');
    await settle(300);
    check(picker.isOpen, 'the picker is still open');

    await moveTo(x, y, 6);
    await Scripting.sleep(150);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(100);
    await moveTo(x + 10, y - 20, 6);
    await waitFor(() => drop.dragging && !picker.isOpen, 'the picker drag to start', 2000);
    await moveTo(m0.x + m0.width / 2, m0.y + m0.height / 2, 20);
    await waitFor(() => item.grown, 'the copy to grow', 2000);
    await settle(500);
    check(!dimmed() && bc.dimLevel(window) === 0,
        `dragged, the window isn't dimmed (level ${bc.dimLevel(window)})`);
    await screenshot('drag-undimmed');

    await key(Clutter.KEY_Escape);
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => !drop.dragging && !dock.apps._picker, 'the drag to be cancelled', 3000);
    await settle(600);
    check(dimmed(), 'the drag cancelled, it is dimmed again');

    other.delete(display.get_current_time_roundtrip());
    settings.reset('background-click');
    settings.reset('dim-background-windows');
    await waitFor(() => !clientWindows().includes(other), 'the other window to close', 5000);
    await settle(500);
}

// A window moved by its titlebar onto the dock minimizes into its icon, and
// unminimizes where it was before the drag.
async function testDockDrop(window) {
    const dock = Main.dock;
    const m0 = Main.layoutManager.primaryMonitor;
    const actor = window.get_compositor_private();
    window.move_frame(true, m0.x + 200, m0.y + 150);
    await settle(400);
    const before = window.get_frame_rect();
    const icon = dock.apps.itemFor(window)?.icon;
    check(icon && vws.isWindowShown(window) && !window.minimized,
        'the window is shown, its app in the dock');
    const dashCenter = () => {
        const dash = dock.dashRect;
        return [dash.x + dash.width / 2, dash.y + dash.height / 2];
    };

    // Onto the dock and away again: nothing happens.
    await startDrag(window);
    await moveTo(...dashCenter(), 20);
    await waitFor(() => drop._dockDrop, 'the dock to take the window', 2000);
    await settle(300);
    let ghost = drop.ghost;
    const [px, py] = global.get_pointer();
    const ghostBox = () => {
        const [gx, gy] = ghost.get_transformed_position();
        const [gw, gh] = ghost.get_transformed_size();
        return {gx, gy, gw, gh};
    };
    let {gx, gy, gw, gh} = ghost ? ghostBox() : {};
    check(ghost && actor.opacity === 0 && Math.max(gw, gh) <= 260 && ghost.opacity < 255 &&
        px >= gx && px <= gx + gw && py >= gy && py <= gy + gh,
    `over the dock the window shrinks into a translucent copy at the pointer ` +
        `(${Math.round(gw)}x${Math.round(gh)}, opacity ${ghost?.opacity})`);
    check(dock.isShown && icon.checked, 'the dock shows and the app\'s icon is highlighted');
    await screenshot('over-dock');
    await moveTo(m0.x + m0.width / 2, m0.y + m0.height / 2, 15);
    await waitFor(() => !drop._dockDrop, 'the dock to let go', 2000);
    await waitFor(() => !drop.ghost && actor.opacity === 255, 'the copy to grow back into the window', 2000);
    button(Clutter.ButtonState.RELEASED);
    await settle(500);
    check(!window.minimized && actor.opacity === 255 && !icon.checked,
        'moved away and released elsewhere, it stays (opaque, the icon not highlighted)');

    // Released on the dock: minimized into the icon, back in its place.
    window.move_frame(true, before.x, before.y);
    await settle(300);
    await startDrag(window);
    await moveTo(...dashCenter(), 20);
    await waitFor(() => drop._dockDrop, 'the dock to take the window', 2000);
    await settle(300);
    ghost = drop.ghost;
    check(ghost !== null, 'the copy is at the pointer');
    const [rx, ry] = global.get_pointer();
    // The copy shrinks into the icon: its last frame, before it goes.
    let gone = false;
    let last = null;
    ghost?.connect('destroy', () => (gone = true));
    const sampler = global.stage.connect('after-paint', () => {
        if (!gone && ghost)
            last = ghostBox();
    });
    button(Clutter.ButtonState.RELEASED);
    await waitFor(() => gone, 'the copy to finish', 3000);
    global.stage.disconnect(sampler);
    const iconCenter = center(icon.icon?.icon ?? icon);
    if (last) {
        const [cx, cy] = [last.gx + last.gw / 2, last.gy + last.gh / 2];
        check(Math.hypot(cx - iconCenter[0], cy - iconCenter[1]) <
            Math.hypot(rx - iconCenter[0], ry - iconCenter[1]) / 2 && last.gw < 120,
        `released, the copy shrinks into the icon (last ${Math.round(last.gw)}px wide at ` +
            `${Math.round(cx)},${Math.round(cy)}; icon at ${iconCenter.map(Math.round)}; ` +
            `released at ${Math.round(rx)},${Math.round(ry)})`);
    } else {
        check(false, 'released, the copy shrinks into the icon (no frame seen)');
    }
    await waitFor(() => window.minimized, 'the window to minimize', 2000);
    await settle(700);
    let frame = window.get_frame_rect();
    check(frame.equal(before),
        `released on the dock, it minimizes and goes back where it was ` +
        `(${frame.x},${frame.y} ${frame.width}x${frame.height} vs ${before.x},${before.y})`);
    check(actor.opacity === 255 && !icon.checked && !drop.dragging,
        'the window is no longer hidden behind the effect, the icon not highlighted');
    await screenshot('dropped-on-dock');
    window.unminimize();
    await waitFor(() => vws.isWindowShown(window), 'the window to unminimize');
    await settle(600);
    frame = window.get_frame_rect();
    check(frame.equal(before), `it unminimizes where it was (${frame.x},${frame.y})`);

    // The bottom edge, away from the dock, takes it too.
    const dash = dock.dashRect;
    const edgeX = dash.x > m0.x + 60 ? m0.x + 30 : m0.x + m0.width - 30;
    const below = Main.layoutManager.monitors.some(m => m.y === m0.y + m0.height &&
        m.x < m0.x + m0.width && m.x + m.width > m0.x);
    if (!below) {
        await startDrag(window);
        await moveTo(edgeX, m0.y + m0.height - 1, 20);
        await waitFor(() => drop._dockDrop, 'the bottom edge to take the window', 2000);
        button(Clutter.ButtonState.RELEASED);
        await waitFor(() => window.minimized, 'the window to minimize at the edge', 2000);
        await settle(700);
        frame = window.get_frame_rect();
        check(frame.equal(before), 'released at the bottom edge, it minimizes too, back in its place');
        window.unminimize();
        await waitFor(() => vws.isWindowShown(window), 'the window to unminimize');
        await settle(400);
    }

    // With dock-drop-minimize off, the dock doesn't take it.
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    settings.set_boolean('dock-drop-minimize', false);
    await startDrag(window);
    await moveTo(...dashCenter(), 20);
    await settle(500);
    check(!drop._dockDrop && !drop.ghost && actor.opacity === 255,
        'with dock-drop-minimize off, the window stays itself over the dock');
    button(Clutter.ButtonState.RELEASED);
    await settle(500);
    check(!window.minimized, 'and released there it isn\'t minimized');
    settings.reset('dock-drop-minimize');
    window.move_frame(true, before.x, before.y);
    await settle(300);
}

// A window moved with Super+drag stops at the top bar, as one moved by its
// titlebar does (mutter doesn't keep it there: windowDrop.js TopStop).
async function testSuperDrag(window) {
    const m0 = Main.layoutManager.primaryMonitor;
    const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    check(area.y > m0.y, `the top bar keeps windows below it (work area from ${area.y})`);
    window.move_frame(true, m0.x + 300, m0.y + 250);
    await settle(300);
    const start = window.get_frame_rect();
    // Held by its middle, well below its top.
    const [x, y] = [start.x + start.width / 2, start.y + start.height / 2];
    const held = y - start.y;
    let highest = Infinity;
    const paintId = global.stage.connect('after-paint', () => {
        if (display.is_grabbed())
            highest = Math.min(highest, window.get_frame_rect().y);
    });
    let op = null;
    const grabId = display.connect('grab-op-begin', (_d, _w, o) => (op = o));

    await moveTo(x, y, 1);
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await Scripting.sleep(60);
    button(Clutter.ButtonState.PRESSED);
    await Scripting.sleep(60);
    await moveTo(x, y - 40, 5);
    check(display.is_grabbed() && op === Meta.GrabOp.MOVING_UNCONSTRAINED,
        `Super+drag moves the window (unconstrained, op ${op})`);

    // Up until its top would be far above the bar: it stops there.
    await moveTo(x, area.y + 40, 20);
    await settle(200);
    let frame = window.get_frame_rect();
    check(near(frame.y, area.y, 1) && highest >= area.y,
        `moved up past the bar, it stops at the bar (top at ${frame.y}, the highest ` +
        `shown ${highest}, the bar's bottom ${area.y}; held ${held}px down)`);
    await screenshot('super-drag-stopped');

    // Sideways it still follows the pointer, held there.
    await moveTo(x - 100, area.y + 40, 10);
    await settle(200);
    frame = window.get_frame_rect();
    check(near(frame.x, start.x - 100, 2) && near(frame.y, area.y, 1),
        `sideways it follows, still at the bar (${frame.x},${frame.y})`);

    // Down again it follows the pointer from where it was held.
    await moveTo(x - 100, area.y + held + 120, 15);
    await settle(200);
    frame = window.get_frame_rect();
    check(near(frame.y, area.y + 120, 2), `down again it follows the pointer (top at ${frame.y})`);

    // Back up and released: it stays below the bar.
    await moveTo(x - 100, area.y + 20, 15);
    button(Clutter.ButtonState.RELEASED);
    await Scripting.sleep(30);
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await settle(400);
    global.stage.disconnect(paintId);
    display.disconnect(grabId);
    frame = window.get_frame_rect();
    check(!display.is_grabbed() && near(frame.y, area.y, 1) && highest >= area.y,
        `released, it stays at the bar (top at ${frame.y}, the highest shown ${highest})`);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to close');
    }
    if (window.maximized_horizontally || window.maximized_vertically)
        window.unmaximize();
    window.move_frame(true, start.x, start.y);
    await settle(300);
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
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to close');
    }
    // As in a real session (data/00_org.gnome.shell.gschema.override); the
    // tests' memory settings backend doesn't apply it.
    new Gio.Settings({schema_id: 'org.gnome.mutter'}).set_boolean('edge-tiling', true);
    vws = Main.virtualWorkspaces;
    drop = Main.windowDrop;
    check(vws && drop && Main.workspacePills && Main.sessionMode.usesTurtlePanel,
        'per-monitor workspaces, the turtle panel and window drops are on');

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const m0 = Main.layoutManager.primaryMonitor;
    pointerAt = [m0.x + m0.width / 2, m0.y + m0.height / 2];
    await moveTo(...pointerAt, 1);

    check(Main.workspacePills.pills.length === 0, 'no pills with one monitor');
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

    const dir = GLib.dir_make_tmp('turtle-drop-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    globalThis.turtleDropDir = dir;
    const window = await startClient(dir);
    window.move_frame(true, m0.x + 300, m0.y + 250);
    await settle(300);
    await waitFor(() => vws.getCount(Main.layoutManager.primaryIndex) === 2, 'two workspaces');
    await screenshot('desktop');

    await testSuperDrag(window);
    await testIndicatorDrop(window);
    await testPill(window);
    await testGapDrop(window);
    await testPickerDrop(window);
    await testPickerDesktopDrop(window);
    await testIconDesktopDrop(window);
    await testDragUndimmed(window);
    await testDockDrop(window);

    for (const w of clientWindows())
        w.delete(display.get_current_time_roundtrip());
    await settle();
    console.log('drop test: all checks passed');
}
