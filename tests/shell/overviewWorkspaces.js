/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks the one-state overview with a workspace strip and a
// workspace view per monitor (js/ui/workspaceStrip.js, workspacesView.js),
// headless, with two monitors and real GTK4 client windows. Run with
// TURTLE_PER_MONITOR_WORKSPACES=1 and TURTLE_SPOTLIGHT=1 (tests/meson.build).
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

import {actorRect as rect, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.turtle.OverviewTest';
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
        const w = new Gtk.ApplicationWindow({application: app, title: 'OvTest-' + p.unpack(),
            default_width: 500, default_height: 360});
        w.present();
    });
    app.add_action(a);
});
app.run([]);
`;

const display = global.display;
let vws, controls, input;

const {check, waitFor, settle, screenshot} = createTestHelpers('overview test', {
    shotPrefix: 'overview',
    pollMs: 30,
});

function find(name) {
    return display.list_all_windows().find(w => w.get_title() === `OvTest-${name}`);
}

function openWindow(name) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(APP_ID, `/${APP_ID.replaceAll('.', '/')}`,
            'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', ['open', [new GLib.Variant('s', name)], {}]),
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

async function placeWindow(name, monitor) {
    await openWindow(name);
    await waitFor(() => find(name) && !find(name).is_hidden() &&
        vws.getWorkspaceOf(find(name)) !== undefined, `window ${name}`);
    find(name).move_to_monitor(monitor);
    await settle();
    return find(name);
}

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async move(x, y, delay = 12) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        this.x = x;
        this.y = y;
        await Scripting.sleep(delay);
    }

    async button(pressed) {
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await Scripting.sleep(60);
    }

    async click([x, y]) {
        await this.move(x, y, 80);
        await this.button(true);
        await this.button(false);
        await Scripting.sleep(80);
    }

    async drag([sx, sy], target, {atTarget, steps = 15} = {}) {
        await this.move(sx - 4, sy, 40);
        await this.move(sx, sy, 60);
        await this.button(true);
        for (let i = 1; i <= 5; i++)
            await this.move(sx + i * 4, sy - i * 4); // eslint-disable-line no-await-in-loop
        const [x0, y0] = [this.x, this.y];
        for (let i = 1; i <= steps; i++) {
            const [tx, ty] = target();
            // eslint-disable-next-line no-await-in-loop
            await this.move(x0 + (tx - x0) * i / steps, y0 + (ty - y0) * i / steps);
        }
        await this.move(...target(), 400);
        await atTarget?.();
        await this.button(false);
        await Scripting.sleep(250);
    }
}

function center(actor) {
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return [x + w / 2, y + h / 2];
}

function monitorCenter(monitor) {
    const m = Main.layoutManager.monitors[monitor];
    return [m.x + m.width / 2, m.y + m.height / 2];
}

function views() {
    return controls._workspacesDisplay._workspacesViews;
}

function stripOf(monitor) {
    if (monitor === Main.layoutManager.primaryIndex)
        return controls._thumbnailsBox;
    return views()[monitor]._thumbnails;
}

function viewOf(monitor) {
    const view = views()[monitor];
    return monitor === Main.layoutManager.primaryIndex ? view : view.workspacesView;
}

function previewOf(window) {
    const monitor = window.get_monitor();
    for (const workspace of viewOf(monitor)._workspaces) {
        const preview = workspace._windows.find(p => p.metaWindow === window);
        if (preview)
            return preview;
    }
    return null;
}

function clones(monitor) {
    return stripOf(monitor)._thumbnails.map(t => t._windows.get_n_children());
}

// A window's copy in its monitor's strip.
function stripWindowOf(window) {
    const thumbnail = stripOf(window.get_monitor())._thumbnails[vws.getWorkspaceOf(window)];
    return thumbnail?._windows.get_children().find(c => c.metaWindow === window) ?? null;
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

function isTarget(monitor, index, gap = false) {
    const target = stripOf(monitor).dropTarget;
    return target?.index === index && target.gap === gap;
}

// Where a drop goes between two thumbnails of a strip: before thumbnail i.
function gapCenter(monitor, i) {
    const thumbnails = stripOf(monitor)._thumbnails;
    const [x, y] = thumbnails[i].get_transformed_position();
    const [, h] = thumbnails[i].get_transformed_size();
    if (i === 0)
        return [x - 6, y + h / 2];
    const [px] = thumbnails[i - 1].get_transformed_position();
    const [pw] = thumbnails[i - 1].get_transformed_size();
    return [(px + pw + x) / 2, y + h / 2];
}

// Thumbnails draw only windows: the empty workspace at the end has no "+".
function plainThumbnails(monitor) {
    return stripOf(monitor)._thumbnails.every(
        t => t.get_children().every(c => !(c instanceof St.Icon)));
}

function state(tag) {
    const parts = ['A', 'B', 'C'].map(n => {
        const w = find(n);
        return w ? `${n}[m${w.get_monitor()} ws=${vws.getWorkspaceOf(w)} hid=${w.is_hidden() ? 1 : 0}]` : '';
    });
    console.log(`overview test state ${tag}: active=[${vws.getActive(0)},${vws.getActive(1)}] ` +
        `count=[${vws.getCount(0)},${vws.getCount(1)}] ${parts.join(' ')}`);
}

async function showOverview(state = ControlsState.WINDOW_PICKER) {
    if (!Main.overview.visible) {
        const shown = new Promise(resolve => {
            const id = Main.overview.connect('shown', () => {
                Main.overview.disconnect(id);
                resolve();
            });
        });
        Main.overview.show(state);
        await shown;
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

// A 3-finger swipe through a tracker's touchpad gesture: steps of 20 px
// over a 400 px distance (0.05 each), then resting fingers.
async function swipe(tracker, [x, y], steps, {atMiddle} = {}) {
    const gesture = tracker._touchpadGesture;
    let time = Math.round(GLib.get_monotonic_time() / 1000);
    gesture.emit('begin', time, x, y);
    for (let i = 0; i < Math.abs(steps); i++) {
        time += 16;
        gesture.emit('update', time, Math.sign(steps) * 20, 400);
        await Scripting.sleep(16); // eslint-disable-line no-await-in-loop
    }
    for (let i = 0; i < 6; i++) {
        time += 16;
        gesture.emit('update', time, 0, 400);
        await Scripting.sleep(16); // eslint-disable-line no-await-in-loop
    }
    await atMiddle?.();
    time += 16;
    gesture.emit('end', time, 400);
}

async function testOneState() {
    const adjustment = controls._stateAdjustment;
    check(adjustment.upper === ControlsState.WINDOW_PICKER, 'the overview has one state');

    await showOverview(ControlsState.APP_GRID);
    check(adjustment.value === ControlsState.WINDOW_PICKER && !controls._appDisplay.visible,
        'asking for the app grid shows the windows');

    await input.move(...monitorCenter(0), 200);
    await swipe(Main.overview._swipeTracker, monitorCenter(0), 30);
    await Scripting.sleep(600);
    check(Main.overview.visible && adjustment.value === ControlsState.WINDOW_PICKER &&
        !controls._appDisplay.visible, 'a second swipe up does nothing');

    Main.overview.showApps();
    await settle();
    check(Main.spotlight.isOpen && adjustment.value === ControlsState.WINDOW_PICKER,
        'showing the apps opens Spotlight');
    Main.spotlight.close(false);
    await settle();
}

// Hovering a window in the overview shows its title below it; the dock
// never covers it: the layout leaves room for it above the dock.
async function testTitleAboveDock() {
    const a = find('A');
    a.maximize();
    await settle();
    await showOverview();
    const preview = viewOf(0)._workspaces[vws.getActive(0)]._windows
        .find(p => p.metaWindow === a);
    check(!!preview, 'A has a preview in the overview');
    preview.showOverlay(false);
    const title = preview._title;
    await waitFor(() => title.has_allocation(), 'the title to be laid out');
    const [, titleY] = title.get_transformed_position();
    const [, titleHeight] = title.get_transformed_size();
    const [, dockTop] = Main.dock.get_transformed_position();
    await screenshot('title-above-dock');
    check(title.visible && titleY + titleHeight <= dockTop,
        `the hovered window's title is above the dock (title bottom ${
            Math.round(titleY + titleHeight)}, dock top ${Math.round(dockTop)})`);
    preview.hideOverlay(false);
    await hideOverview();
    a.unmaximize();
    await settle();
}

async function testStrips() {
    const [A, B, C] = ['A', 'B', 'C'].map(find);
    await showOverview();
    state('strips');
    const primary = Main.layoutManager.primaryIndex;
    check(primary === 0, 'monitor 0 is the primary');
    const tops = [];
    for (const monitor of [0, 1]) {
        const strip = stripOf(monitor);
        const geometry = Main.layoutManager.monitors[monitor];
        const [x, y] = strip.get_transformed_position();
        const [, height] = strip.get_transformed_size();
        check(strip.mapped && strip.constructor.name.includes('WorkspaceStrip') && height > 20 &&
            x >= geometry.x && x < geometry.x + geometry.width &&
            y >= geometry.y && y < geometry.y + geometry.height / 4,
        `monitor ${monitor} has a strip at its top (y=${y - geometry.y}, height ${height})`);
        // Below the top bar on the primary, at the very top elsewhere.
        tops.push(y - Main.layoutManager.getWorkAreaForMonitor(monitor).y);
    }
    check(tops.every(top => top >= 0 && top <= 16),
        `no empty space above the strips (${tops.join(', ')} px)`);
    check(JSON.stringify(clones(0)) === '[1,1,0]' && plainThumbnails(0),
        `monitor 0 shows A, B and an empty workspace without a "+" (${JSON.stringify(clones(0))})`);
    check(JSON.stringify(clones(1)) === '[1,0]' && plainThumbnails(1),
        `monitor 1 shows C and an empty workspace without a "+" (${JSON.stringify(clones(1))})`);

    const view0 = viewOf(0);
    const view1 = viewOf(1);
    check(view0._workspaces.length === 3 && view0._workspaces[0].containsMetaWindow(A) &&
        view0._workspaces[1].containsMetaWindow(B) && !view0._workspaces[0].containsMetaWindow(B),
    'monitor 0 views its own workspaces side by side');
    check(view1._workspaces.length === 2 && view1._workspaces[0].containsMetaWindow(C) &&
        !view1._workspaces[0].containsMetaWindow(A),
    'monitor 1 views its own workspaces');
    check(previewOf(A)?.mapped && previewOf(C)?.mapped, 'the current windows are in the overview');
    await screenshot('strips');
}

async function testClick() {
    const B = find('B');
    const strip = stripOf(0);
    await input.click(center(strip._thumbnails[1]));
    await waitFor(() => vws.getActive(0) === 1, 'monitor 0 to switch');
    check(vws.getActive(1) === 0 && Main.overview.visible && !B.is_hidden(),
        'clicking a thumbnail switches only its monitor and stays in the overview');
    await waitFor(() => viewOf(0).progress === 1 && strip._position.value === 1,
        'the view and the frame to move');
    check(previewOf(B)?.mapped, 'the view slides to the new workspace');
    await screenshot('clicked');

    await input.click(center(strip._thumbnails[1]));
    await waitFor(() => !Main.overview.visible, 'the overview to close');
    check(vws.getActive(0) === 1, 'clicking the current workspace leaves the overview');
}

async function testSwipe() {
    await showOverview();
    const view = viewOf(0);
    const strip = stripOf(0);
    check(view.progress === 1, 'the view opens on the current workspace');
    await input.move(...monitorCenter(0), 200);
    const mid = {};
    await swipe(vws._swipeTracker, monitorCenter(0), -12, {
        atMiddle: () => {
            mid.view = view.progress;
            mid.strip = strip._position.value;
            mid.panel = vws.getProgress(0);
            mid.active = vws.getActive(0);
            mid.visible = view._workspaces.map(w => w.visible);
        },
    });
    console.log(`overview test: mid-swipe ${JSON.stringify(mid)}`);
    check(mid.view > 0.3 && mid.view < 0.7 && Math.abs(mid.strip - mid.view) < 0.01 &&
        Math.abs(mid.panel - mid.view) < 0.01 && mid.active === 1,
    `the view, the frame and the panel follow the fingers 1:1 (${mid.view.toFixed(2)})`);
    check(mid.visible[0] && mid.visible[1], 'both workspaces show during the swipe');
    await waitFor(() => vws.getActive(0) === 0 && view.progress === 0 && strip._position.value === 0,
        'the swipe to finish');
    check(vws.getActive(1) === 0 && Main.overview.visible, 'the swipe switches only monitor 0');

    // A short swipe snaps back.
    await swipe(vws._swipeTracker, monitorCenter(0), 2);
    await Scripting.sleep(500);
    check(vws.getActive(0) === 0 && view.progress === 0, 'a short swipe snaps back');
}

async function testDrop() {
    const [A, B, C] = ['A', 'B', 'C'].map(find);
    await showOverview();
    // Monitor 0 shows A (workspace 0). Drag A onto monitor 1's empty
    // workspace.
    A.activate(display.get_current_time_roundtrip());
    await waitFor(() => display.focus_window === A, 'A to have the focus');
    const target = () => center(stripOf(1)._thumbnails[1]);
    await input.drag(center(previewOf(A)), target, {
        atTarget: async () => {
            check(isTarget(1, 1), 'the window would drop on the thumbnail under it');
            check(ringOn(stripOf(1), 1) && !stripOf(1).slot, 'a ring shows around it, no slot opens');
            await screenshot('drop-hover');
        },
    });
    await settle();
    state('dropped A on m1 +');
    check(A.get_monitor() === 1 && vws.getWorkspaceOf(A) === 1 && A.is_hidden(),
        'a window dropped on another monitor\'s thumbnail moves there');
    check(vws.getActive(1) === 0 && vws.getActive(0) === 0 && Main.overview.visible,
        'no monitor switches for a drop');
    check(display.focus_window !== A, 'the hidden window loses the focus');
    check(JSON.stringify(clones(1)) === '[1,1,0]', `monitor 1's strip shows it (${JSON.stringify(clones(1))})`);
    check(JSON.stringify(clones(0)) === '[0,1,0]' && viewOf(0)._workspaces.length === 3,
        'monitor 0 keeps its emptied workspace while it shows it');
    check(stripOf(1).dropTarget === null && !stripOf(1).dropRing, 'the drop target is cleared');
    await screenshot('dropped');

    // Drag C from monitor 1's view onto monitor 0's view.
    await input.drag(center(previewOf(C)), () => monitorCenter(0));
    await settle();
    state('dropped C on m0 view');
    check(C.get_monitor() === 0 && vws.getWorkspaceOf(C) === 0 && !C.is_hidden() &&
        previewOf(C) && viewOf(0)._workspaces[0].containsMetaWindow(C),
    'a window dropped on another monitor\'s view joins its current workspace');

    // Switch monitor 0 to B, leaving workspace 0 with only C; move C to the
    // empty workspace of its own strip: workspace 0 empties in the middle.
    await input.click(center(stripOf(0)._thumbnails[1]));
    await waitFor(() => vws.getActive(0) === 1, 'monitor 0 to show B');
    check(vws.moveWindowTo(C, 0, 2), 'moves C to monitor 0\'s last workspace');
    await settle();
    state('emptied in the overview');
    check(vws.getWorkspaceOf(B) === 0 && vws.getWorkspaceOf(C) === 1 && vws.getActive(0) === 0 &&
        JSON.stringify(clones(0)) === '[1,1,0]',
    `an emptied workspace goes away in the overview (${JSON.stringify(clones(0))})`);
    check(viewOf(0)._workspaces.length === 3 && viewOf(0).progress === 0 &&
        viewOf(0).getActiveWorkspace().containsMetaWindow(B) && stripOf(0)._position.value === 0,
    'the view and the frame stay on the workspace shown');
    await hideOverview();
    state('after overview');
    check(vws.getWorkspaceOf(B) === 0 && vws.getWorkspaceOf(C) === 1 && vws.getActive(0) === 0 &&
        vws.getCount(0) === 3, 'and it stays gone after the overview');
}

// Windows dragged out of the strips' thumbnails, like stock thumbnails.
async function testDragOut() {
    const [A, B, C] = ['A', 'B', 'C'].map(find);
    await showOverview();
    state('drag out');

    // From a hidden workspace's thumbnail onto another monitor's empty
    // workspace.
    const fromWs = vws.getWorkspaceOf(C);
    check(C.get_monitor() === 0 && fromWs !== vws.getActive(0) && stripWindowOf(C)?.reactive,
        'C is in a thumbnail of a workspace monitor 0 doesn\'t show');
    let last = stripOf(1)._thumbnails.length - 1;
    let target = () => center(stripOf(1)._thumbnails[last]);
    await input.drag(center(stripWindowOf(C)), target, {
        atTarget: () => {
            check(Main.overview._inWindowDrag && stripWindowOf(C)?.opacity === 0,
                'dragging a window out of a thumbnail is a window drag in the overview');
            check(isTarget(1, last) && ringOn(stripOf(1), last),
                'it would drop on the thumbnail under it, which has a ring');
        },
    });
    await settle();
    state('C to m1 empty');
    check(C.get_monitor() === 1 && vws.getWorkspaceOf(C) === last && C.is_hidden() &&
        vws.getActive(0) === 0 && vws.getActive(1) === 0,
    'a window dragged out of a thumbnail onto another strip moves there, no monitor switches');
    check(!Main.overview._inWindowDrag && Main.overview.visible, 'the drag is over');
    check(clones(0)[fromWs] === 0 && clones(1)[last] === 1 && stripWindowOf(C)?.opacity === 255,
        `both strips show the move (${JSON.stringify(clones(0))} ${JSON.stringify(clones(1))})`);
    await screenshot('dragged-out');

    // From a thumbnail onto a monitor's workspace in the overview: it joins
    // the workspace that monitor shows.
    await input.drag(center(stripWindowOf(C)), () => monitorCenter(0));
    await settle();
    state('C to m0 view');
    check(C.get_monitor() === 0 && vws.getWorkspaceOf(C) === vws.getActive(0) && !C.is_hidden() &&
        viewOf(0).getActiveWorkspace().containsMetaWindow(C),
    'a window dragged out of a thumbnail onto another monitor\'s view joins its workspace');

    // From the current workspace's thumbnail to an empty one of the same
    // strip.
    const ws = vws.getWorkspaceOf(B);
    check(B.get_monitor() === 0 && ws === vws.getActive(0), 'B is on monitor 0\'s current workspace');
    last = stripOf(0)._thumbnails.length - 1;
    target = () => center(stripOf(0)._thumbnails[last]);
    await input.drag(center(stripWindowOf(B)), target);
    await settle();
    state('B to m0 empty');
    check(vws.getWorkspaceOf(B) === last && B.is_hidden() && vws.getActive(0) === ws,
        'a window dragged to another thumbnail of its strip moves there');

    // Dropped back on its own thumbnail: nothing moves, its copy returns.
    const where = vws.getWorkspaceOf(B);
    await input.drag(center(stripWindowOf(B)), () => center(stripOf(0)._thumbnails[where]));
    await Scripting.sleep(400);
    check(vws.getWorkspaceOf(B) === where && B.get_monitor() === 0 &&
        stripWindowOf(B)?.opacity === 255 && !Main.overview._inWindowDrag,
    'dropped on its own workspace, it stays');
    check(A.get_monitor() === 1, 'A didn\'t move');
    await hideOverview();
}

// Dropping on the thumbnail of the workspace a monitor shows (under the
// frame around it) moves the window there, like dropping on the view.
async function testCurrentThumbnailDrop() {
    const A = find('A');
    await showOverview();
    state('current thumbnail');
    const active = vws.getActive(0);
    check(A.get_monitor() === 1 && A.is_hidden() && stripWindowOf(A),
        'A is in a thumbnail of monitor 1');
    const target = () => center(stripOf(0)._thumbnails[active]);
    await input.drag(center(stripWindowOf(A)), target, {
        atTarget: async () => {
            check(isTarget(0, active) && ringOn(stripOf(0), active),
                'over the current workspace\'s thumbnail, it would drop there (ring)');
            await screenshot('drop-hover-current');
        },
    });
    await settle();
    state('A on the current thumbnail');
    check(A.get_monitor() === 0 && vws.getWorkspaceOf(A) === active && !A.is_hidden() &&
        vws.getActive(0) === active && viewOf(0).getActiveWorkspace().containsMetaWindow(A),
    'a window dropped on the current workspace\'s thumbnail moves there and shows');
    check(Main.overview.visible && !Main.overview._inWindowDrag, 'still in the overview');
}

// Dropping between two thumbnails (here before the first) makes a new
// workspace there; the thumbnails part to show where.
async function testGapDrop() {
    const [A, B, C] = ['A', 'B', 'C'].map(find);
    await showOverview();
    state('gap drop');
    const strip = stripOf(0);
    const active = vws.getActive(0);
    const count = vws.getCount(0);
    check(vws.getWorkspaceOf(A) === active && vws.getWorkspaceOf(C) === active &&
        vws.getWorkspaceOf(B) === active + 1 && count === active + 3,
    'A and C share monitor 0\'s current workspace, B is on the next one');
    const restX = strip._thumbnails[0].get_transformed_position()[0];
    const [thumbWidth] = strip._thumbnails[0].get_transformed_size();
    await input.drag(center(previewOf(A)), () => gapCenter(0, 0), {
        atTarget: async () => {
            // (drag() rested 400 ms at the gap: past the slot's 300 ms delay,)
            // then the slot eases open.
            await Scripting.sleep(300);
            check(isTarget(0, 0, true), 'before the first thumbnail, it would make a new workspace');
            const slot = strip.slot;
            const [slotWidth] = slot?.get_transformed_size() ?? [0];
            const parted = strip._thumbnails[0].get_transformed_position()[0] - restX;
            check(slot?.mapped && Math.abs(slotWidth - thumbWidth / 2) <= 2 &&
                slot.get_transformed_position()[0] < restX + parted,
            `a slot opens there (${Math.round(slotWidth)} px wide)`);
            check(parted > thumbWidth / 4, `the thumbnails part for it (${Math.round(parted)} px)`);
            check(!strip.dropRing, 'no ring around a thumbnail');
            checkSlotSpacing(strip, 0);
            await screenshot('gap-hover');
        },
    });
    await settle();
    state('A in a new first workspace');
    check(vws.getWorkspaceOf(A) === 0 && vws.getWorkspaceOf(C) === active + 1 &&
        vws.getWorkspaceOf(B) === active + 2 && vws.getCount(0) === count + 1,
    'dropped before the first workspace: A is on a new first workspace, the others move up one');
    check(vws.getActive(0) === active + 1 && A.is_hidden() && !C.is_hidden(),
        'the monitor still shows C (no switch)');
    check(viewOf(0).progress === active + 1 && viewOf(0).getActiveWorkspace().containsMetaWindow(C) &&
        strip._position.value === active + 1, 'the view and the frame stay on it');
    check(strip._thumbnails.length === count + 1 && clones(0)[0] === 1 && !strip.slot &&
        strip._items.length === strip._thumbnails.length,
    `the slot became the new workspace's thumbnail (${JSON.stringify(clones(0))})`);
    await screenshot('gap-dropped');
}

// Workspaces emptied in the overview go away there, their thumbnails
// collapsing; not while a drag is over the strip.
async function testRemoveInOverview() {
    const [A, B, C] = ['A', 'B', 'C'].map(find);
    await showOverview();
    state('remove in overview');
    const strip = stripOf(0);
    const count = vws.getCount(0);
    check(vws.getWorkspaceOf(A) === 0 && vws.getActive(0) === 1 && A.get_monitor() === 0,
        'A is alone on monitor 0\'s first workspace, which isn\'t shown');
    let collapsing = null;
    const id = vws.connect('renumbered', (_vws, monitor, map) => {
        if (monitor === 0) {
            collapsing = map[0] === -1 &&
                strip._items.some(item => item.leaving && item.size.value > 0);
        }
    });
    // Out of its thumbnail onto monitor 1's view.
    await input.drag(center(stripWindowOf(A)), () => monitorCenter(1));
    await settle();
    vws.disconnect(id);
    state('A dragged off');
    check(A.get_monitor() === 1 && vws.getCount(0) === count - 1 && vws.getActive(0) === 0 &&
        vws.getWorkspaceOf(C) === 0 && Main.overview.visible,
    'dragging the last window off a workspace removes it right away');
    check(collapsing === true, 'its thumbnail collapses');
    check(strip._thumbnails.length === count - 1 && strip._items.length === count - 1 &&
        viewOf(0)._workspaces.length === count - 1 && viewOf(0).progress === 0 &&
        viewOf(0).getActiveWorkspace().containsMetaWindow(C),
    'and is gone, the view staying on the workspace shown');
    await screenshot('removed');

    // A drag over the strip holds empty workspaces off until it ends.
    check(vws.getWorkspaceOf(B) === 1 && vws.getCount(0) === 3, 'monitor 0: C (shown), B, empty');
    let held = false;
    await input.drag(center(previewOf(A)), () => center(strip._thumbnails[2]), {
        atTarget: async () => {
            // The first workspace empties: shows B, and C goes to the end.
            vws.switchMonitor(0, 1, {animate: false});
            check(vws.moveWindowTo(C, 0, 2), 'C leaves monitor 0\'s first workspace meanwhile');
            await settle(300);
            // Another empty workspace at the end moved the thumbnails.
            await input.move(...center(strip._thumbnails[2]), 300);
            held = vws.getWorkspaceOf(B) === 1 && vws.getWorkspaceOf(C) === 2 &&
                strip._thumbnails[0].empty && isTarget(0, 2);
        },
    });
    await settle();
    state('after held drag');
    check(held, 'an emptied workspace stays while a drag is over its strip');
    check(vws.getWorkspaceOf(B) === 0 && vws.getWorkspaceOf(A) === 1 && vws.getWorkspaceOf(C) === 1 &&
        vws.getActive(0) === 0 && A.get_monitor() === 0 && strip._thumbnails.length === 3,
    'and goes once the drag ends');
    await hideOverview();
}

/** @returns {void} */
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
    await hideOverview();
    vws = Main.virtualWorkspaces;
    controls = Main.overview._overview.controls;
    check(vws && Main.spotlight, 'per-monitor workspaces and Spotlight are on');

    // A new virtual pointer can start in the hot corner.
    input = new Input();
    await input.move(...monitorCenter(0), 300);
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

    const dir = GLib.dir_make_tmp('turtle-overview-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [APP_ID]),
        null, Gio.DBusCallFlags.NONE, -1, null).deepUnpack()[0], 'test client');

    // A on monitor 0 workspace 0, B on monitor 0 workspace 1, C on monitor 1.
    await placeWindow('A', 0);
    vws.switchMonitor(0, 1, {animate: false});
    await settle();
    await placeWindow('B', 0);
    vws.switchMonitor(0, 0, {animate: false});
    await placeWindow('C', 1);
    await settle();
    state('setup');
    check(vws.getWorkspaceOf(find('A')) === 0 && vws.getWorkspaceOf(find('B')) === 1 &&
        vws.getWorkspaceOf(find('C')) === 0 && find('C').get_monitor() === 1, 'windows placed');

    await testOneState();
    await testTitleAboveDock();
    await testStrips();
    await testClick();
    await testSwipe();
    await testDrop();
    await testDragOut();
    await testCurrentThumbnailDrop();
    await testGapDrop();
    await testRemoveInOverview();

    for (const w of display.list_all_windows()) {
        if (w.get_title()?.startsWith('OvTest-'))
            w.delete(display.get_current_time_roundtrip());
    }
    await settle();
    console.log('overview test: all checks passed');
}
