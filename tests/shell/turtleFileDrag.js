/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: files dragged out of apps, with real GTK4 drags driven by a
// virtual pointer on two monitors:
// - held over the workspace indicator or a pill, the workspace strip drops
//   (not the overview); held over a thumbnail, the monitor switches to that
//   workspace, and the file drops on a window there (windowDrop.js,
//   workspaceStrip.js);
// - held over a dock icon, the app's window picker opens without a grab;
//   held over a preview, that window comes up and takes the drop
//   (dockDragHover.js); dropped on the icon, the app still opens it;
// - resting at an outer left or right screen edge, the monitor's workspace
//   switches, but not at an edge shared by two monitors;
// - resting at the top edge over a fullscreen window, the strip drops;
// - held over a thumbnail in the overview, the workspace switches and the
//   overview stays.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as DockDrop from 'resource:///org/gnome/shell/ui/turtle/dockDrop.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter as center, createTestHelpers, now, trackUnredirect} from './turtleHelpers.js';

export var METRICS = {};

const TEST_FILE = '/tmp/turtle-file-drag-test.txt';
const TARGET_ID = 'org.turtle.FileDragTarget';

// ARGV: app id, then window titles. Drags TEST_FILE from anywhere in a
// window, and prints the drags and the drops.
const CLIENT = `
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
const [id, ...titles] = ARGV;
const app = new Gtk.Application({application_id: id});
app.connect('activate', () => {
    for (const title of titles) {
        const win = new Gtk.ApplicationWindow({application: app, title,
            default_width: 420, default_height: 300});
        const label = new Gtk.Label({label: title, hexpand: true, vexpand: true});
        win.set_child(label);
        const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
        source.connect('prepare', () => {
            const value = new GObject.Value();
            value.init(Gio.File.$gtype);
            value.set_object(Gio.File.new_for_path('${TEST_FILE}'));
            return Gdk.ContentProvider.new_for_value(value);
        });
        source.connect('drag-begin', () => print('drag-begin ' + title));
        source.connect('drag-end', () => print('drag-end ' + title));
        label.add_controller(source);
        const target = Gtk.DropTarget.new(Gio.File.$gtype, Gdk.DragAction.COPY);
        target.connect('drop', () => {
            print('drop ' + title);
            return true;
        });
        win.add_controller(target);
        win.present();
    }
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('file drag test', {
    shotPrefix: 'filedrag',
});

const lines = [];
let pointer, keyboard;
let at = [0, 0];

async function moveTo(x, y, steps = 12) {
    const [fx, fy] = at;
    for (let i = 1; i <= steps; i++) {
        pointer.notify_absolute_motion(now(), fx + (x - fx) * i / steps, fy + (y - fy) * i / steps);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(12);
    }
    at = [x, y];
    await Scripting.sleep(30);
}

async function button(pressed) {
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
        pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    await Scripting.sleep(100);
}

function spawn(script, ...args) {
    const proc = Gio.Subprocess.new(['gjs', '-m', script, ...args],
        Gio.SubprocessFlags.STDOUT_PIPE);
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const read = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line = null;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch {}
        if (line === null)
            return;
        console.log(`file drag client: ${line}`);
        lines.push(line);
        read();
    });
    read();
    return proc;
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
    Scripting.disableHelperAutoExit();

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const m0 = Main.layoutManager.primaryMonitor;
    at = [m0.x + m0.width / 2, m0.y + m0.height / 2];
    await moveTo(...at, 2);
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await waitFor(() => global.display.get_n_monitors() === 2 && Main.workspacePills.pills.length === 1,
        'the second monitor and its pill');
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to close');
    }
    await settle(300);

    const {dock, virtualWorkspaces: vws, windowDrop: drop} = Main;
    const primary = Main.layoutManager.primaryIndex;
    const mon = Main.layoutManager.monitors[primary];
    const other = 1 - primary;

    // The app dropped on can open files (its desktop file says so).
    GLib.file_set_contents(TEST_FILE, 'turtle file drag test\n');
    const appsDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(appsDir, 0o755);
    GLib.file_set_contents(`${appsDir}/${TARGET_ID}.desktop`,
        `[Desktop Entry]\nType=Application\nName=Target\nExec=true %U\nIcon=text-x-generic\nStartupWMClass=${TARGET_ID}\n`);
    await waitFor(() => Shell.AppSystem.get_default().lookup_app(`${TARGET_ID}.desktop`),
        'the target app to be installed', 20000);

    const dir = GLib.dir_make_tmp('turtle-file-drag-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    const procs = [
        spawn(`${dir}/client.js`, 'org.turtle.FileDragSource', 'Source'),
        spawn(`${dir}/client.js`, TARGET_ID, 'Here', 'There'),
    ];
    let dockDrop = null;
    try {
        const find = title => global.display.list_all_windows().find(w => w.get_title() === title);
        await waitFor(() => ['Source', 'Here', 'There'].every(t =>
            find(t)?.get_compositor_private()?.visible && vws.getWorkspaceOf(find(t)) !== undefined),
        'the test windows', 20000);
        const [source, here, there] = ['Source', 'Here', 'There'].map(find);
        for (const w of [source, here, there])
            w.move_to_monitor(primary);
        await settle(300);
        // There is low on the screen, under the picker.
        source.move_frame(false, mon.x + 40, mon.y + 200);
        here.move_frame(false, mon.x + mon.width - 460, mon.y + 60);
        there.move_resize_frame(false, mon.x + 40, mon.y + 150, mon.width - 80, mon.height - 170);
        vws.moveWindowTo(there, primary, 1);
        await waitFor(() => vws.getWorkspaceOf(there) === 1 && vws.getCount(primary) === 3,
            'There on the second workspace');
        await settle(400);

        // The dock's drop target, as in the turtle mode.
        Main.sessionMode.dockFileDrop = true;
        dockDrop = new DockDrop.DockDrop(dock);
        const opened = [];
        dockDrop._launchApp = (app, uris) => opened.push([app.id, ...uris]);
        await waitFor(() => dockDrop.ready && dockDrop._shownOnce && !dockDrop.mapped,
            'the drop helper', 15000);

        const indicator = Main.panel.statusArea.workspaceIndicator;
        const targetIcon = () => {
            const {rect} = dock.getAppItems().find(i => i.app.id === `${TARGET_ID}.desktop`);
            return [rect.x + rect.width / 2, rect.y + rect.height / 2];
        };
        const middle = w => {
            const f = w.get_frame_rect();
            return [f.x + f.width / 2, f.y + f.height / 2];
        };
        const thumb = (strip, i) => center(strip._thumbnails[i]);
        const active = () => vws.getActive(primary);
        const picker = () => dock.apps.picker;
        const preview = w => center(picker().items.find(i => i.metaWindow === w));

        // Starts a file drag from Source, on the first workspace.
        let mark = 0;
        const startDrag = async () => {
            if (active() !== 0)
                vws.switchMonitor(primary, 0, {animate: false});
            await settle(300);
            source.activate(global.display.get_last_user_time());
            await settle(200);
            mark = lines.length;
            const [x, y] = middle(source);
            await moveTo(x, y);
            await button(true);
            await moveTo(x + 30, y + 20, 6);
            await waitFor(() => lines.slice(mark).includes('drag-begin Source') && drop.draggingFile,
                'the file drag to start');
        };
        const ended = async () => {
            await waitFor(() => lines.slice(mark).includes('drag-end Source'), 'the drag to end');
            await waitFor(() => !drop.dragging && drop.stripMonitor === -1 && !picker(),
                'the strip and the picker to go');
            await settle(1000); // (the drop helper unmaps)
        };
        const escape = async () => {
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
            await Scripting.sleep(100);
            await button(false);
            await ended();
        };
        const dropsOn = async title => {
            await button(false);
            await waitFor(() => lines.slice(mark).includes(`drop ${title}`), `the drop on ${title}`);
            await ended();
        };

        // 1. The indicator's strip.
        await startDrag();
        await moveTo(...center(indicator));
        await waitFor(() => drop.stripMonitor === primary, 'the strip to drop', 2000);
        await Scripting.sleep(500);
        check(!Main.overview.visible, 'a file held over the indicator doesn\'t open the overview');
        check(!drop.ghost, 'no window shrinks to the pointer');
        await moveTo(...thumb(drop.strip, 1));
        await waitFor(() => drop.strip.dropRing, 'the ring around the second workspace');
        await screenshot('strip-ring');
        check(active() === 0, 'no switch at once');
        await waitFor(() => active() === 1, 'the switch to the second workspace', 3000);
        await settle(400);
        check(drop.stripMonitor === primary && !drop.strip.dropRing,
            'the strip stays, without a ring on the current workspace');
        await screenshot('strip-switched');
        await Scripting.sleep(600);
        check(active() === 1, 'it stays there');
        await moveTo(...middle(there));
        await waitFor(() => drop.stripMonitor === -1, 'the strip to go');
        await dropsOn('There');
        check(global.display.focus_window === there, 'There has the focus');

        // 2. The picker: a window on another workspace. Released without
        // moving off the preview, the file drops on it.
        await startDrag();
        await moveTo(...targetIcon());
        await waitFor(() => picker(), 'the picker to open', 2000);
        await settle(400);
        check(Main.modalCount === 0, 'the picker takes no grab');
        check(picker().items.length === 2 && picker().app.id === `${TARGET_ID}.desktop`,
            'it shows the app\'s two windows');
        check(dock.getAppItems().every(i => !i.item.label.visible), 'no icon label over it');
        await moveTo(...preview(there));
        await Scripting.sleep(100);
        check(picker()?.items.find(i => i.metaWindow === there).has_style_pseudo_class('hover'),
            'the preview is highlighted');
        await screenshot('picker');
        await waitFor(() => active() === 1 && !picker(), 'There to come up', 3000);
        await waitFor(() => global.display.focus_window === there, 'There to get the focus');
        await settle(500);
        await screenshot('picked');
        await dropsOn('There');

        // 3. A minimized window comes back.
        here.minimize();
        await settle(500);
        await startDrag();
        await moveTo(...targetIcon());
        await waitFor(() => picker(), 'the picker to open', 2000);
        await settle(400);
        await moveTo(...preview(here));
        await waitFor(() => !here.minimized && !picker(), 'Here to unminimize', 3000);
        check(active() === 0, 'on its own workspace');
        await settle(500);
        await moveTo(...middle(here));
        await dropsOn('Here');

        // 4. Leaving closes it; Escape too.
        await startDrag();
        await moveTo(...targetIcon());
        await waitFor(() => picker(), 'the picker to open', 2000);
        await moveTo(mon.x + mon.width / 2, mon.y + 120);
        await waitFor(() => !picker(), 'the picker to close', 2000);
        check(drop.draggingFile, 'the drag goes on');
        await moveTo(...targetIcon());
        await waitFor(() => picker(), 'the picker to open again', 2000);
        await escape();
        check(active() === 0, 'nothing came up');

        // 5. Dropped on the icon, with the picker open: the app opens it.
        await startDrag();
        await moveTo(...targetIcon());
        await waitFor(() => picker(), 'the picker to open', 2000);
        await settle(300);
        await button(false);
        await waitFor(() => opened.length === 1, 'the drop on the icon');
        check(opened[0][0] === `${TARGET_ID}.desktop` && opened[0].length === 2,
            'the app opens the file');
        await ended();

        // 6. The other monitor's pill.
        there.move_to_monitor(other);
        await settle(400);
        await waitFor(() => vws.getCount(other) >= 2, 'workspaces on the other monitor');
        const from = vws.getActive(other);
        const to = from === 0 ? 1 : 0;
        await startDrag();
        await moveTo(...center(Main.workspacePills.getPill(other).button), 25);
        await waitFor(() => drop.stripMonitor === other, 'the pill\'s strip to drop', 2000);
        await settle(300);
        await moveTo(...thumb(drop.strip, to));
        await waitFor(() => vws.getActive(other) === to, 'the other monitor to switch', 3000);
        check(active() === 0, 'the first monitor stays');
        await screenshot('pill');
        await escape();

        // 7. The screen's side edges. (The other monitor is on the right.)
        const mon2 = Main.layoutManager.monitors[other];
        check(mon2.x === mon.x + mon.width, 'the monitors are side by side');
        // (Here keeps the other monitor's first workspace from going away.)
        here.move_to_monitor(other);
        await settle(300);
        vws.moveWindowTo(here, other, 0);
        vws.moveWindowTo(there, other, 1);
        await settle(300);
        vws.switchMonitor(other, 0, {animate: false});
        await waitFor(() => vws.getWorkspaceOf(here) === 0 && vws.getWorkspaceOf(there) === 1 &&
            vws.getActive(other) === 0, 'both windows on the other monitor');
        await startDrag();
        await moveTo(mon.x + mon.width - 1, mon.y + 300);
        await Scripting.sleep(900);
        await moveTo(mon2.x, mon2.y + 300, 2);
        await Scripting.sleep(900);
        check(active() === 0 && vws.getActive(other) === 0, 'the edge between two monitors does nothing');
        await moveTo(mon2.x + mon2.width - 1, mon2.y + 300);
        await Scripting.sleep(250);
        check(vws.getActive(other) === 0, 'no switch at once at the right edge');
        await waitFor(() => vws.getActive(other) === 1, 'the right edge to switch', 3000);
        check(active() === 0, 'only that monitor');
        await screenshot('side-edge');
        await Scripting.sleep(1500);
        check(vws.getActive(other) === 1, 'it doesn\'t go on to the empty workspace');
        await moveTo(...middle(there), 25);
        await dropsOn('There');

        there.move_to_monitor(primary);
        here.move_to_monitor(primary);
        await settle(300);
        vws.moveWindowTo(here, primary, 0);
        vws.moveWindowTo(there, primary, 1);
        await settle(300);
        await startDrag();
        await moveTo(...center(indicator));
        await waitFor(() => drop.stripMonitor === primary, 'the strip to drop', 2000);
        await moveTo(...thumb(drop.strip, 1));
        await waitFor(() => active() === 1, 'the switch to the second workspace', 3000);
        // Along the edge isn't resting at it.
        await moveTo(mon.x, mon.y + 100);
        for (let i = 1; i <= 8; i++)
            await moveTo(mon.x, mon.y + 100 + i * 40, 8);
        check(active() === 1, 'moving along the edge doesn\'t switch');
        await waitFor(() => active() === 0, 'the left edge to switch back', 3000);
        await Scripting.sleep(1300);
        check(active() === 0, 'it stops at the first workspace');
        await escape();

        // 8. Out of a fullscreen window: the top edge drops the strip.
        const unredirect = trackUnredirect();
        for (const [w, m] of [[source, primary], [source, other]]) {
            w.move_to_monitor(m);
            await settle(300);
            w.make_fullscreen();
            await waitFor(() => w.is_fullscreen() && Main.layoutManager.monitors[m].inFullscreen,
                'the window to go fullscreen');
            await settle(500);
            await startDrag();
            const area = Main.layoutManager.monitors[m];
            await moveTo(area.x + 200, area.y + 100);
            await moveTo(area.x + 200, area.y);
            await Scripting.sleep(200);
            check(drop.stripMonitor === -1, 'no strip at once at the top edge');
            const held = unredirect.depth;
            await waitFor(() => drop.stripMonitor === m, 'the strip to drop from the top edge', 3000);
            check(unredirect.depth > held, 'mutter keeps drawing the shell over the window');
            await settle(300);
            await screenshot(`fullscreen-m${m}`);
            const to2 = vws.getActive(m) === 0 ? 1 : 0;
            await moveTo(...thumb(drop.strip, to2), 25);
            await waitFor(() => vws.getActive(m) === to2, 'the switch from the fullscreen window', 3000);
            await settle(300);
            await screenshot(`fullscreen-switched-m${m}`);
            await moveTo(area.x + area.width / 2, area.y + area.height / 2);
            await waitFor(() => drop.stripMonitor === -1, 'the strip to go');
            await escape();
            vws.switchMonitor(m, 0, {animate: false});
            await settle(300);
            w.unmake_fullscreen();
            await waitFor(() => !w.is_fullscreen(), 'the window to leave fullscreen');
            await settle(500);
        }
        unredirect.stop();
        source.move_to_monitor(primary);
        await settle(300);
        vws.moveWindowTo(source, primary, 0);
        await settle(300);

        // 9. The overview's strip.
        there.move_to_monitor(primary);
        await settle(300);
        vws.moveWindowTo(there, primary, 1);
        await settle(300);
        await startDrag();
        Main.overview.show();
        await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
        await settle(300);
        const strips = [];
        const collect = actor => {
            if (actor.constructor.name === 'WorkspaceStrip' && actor.monitorIndex === primary && actor.mapped)
                strips.push(actor);
            actor.get_children().forEach(collect);
        };
        collect(Main.layoutManager.overviewGroup);
        check(strips.length === 1, 'the overview has the monitor\'s strip');
        await moveTo(...thumb(strips[0], 1));
        await waitFor(() => active() === 1, 'the overview to switch', 3000);
        await Scripting.sleep(1000);
        check(Main.overview.visible && active() === 1, 'the overview stays, on that workspace');
        await screenshot('overview');
        await escape();
        await waitFor(() => !Main.overview.visible, 'the overview to close');
        console.log('file drag test: all checks passed');
    } finally {
        dockDrop?.destroy();
        procs.forEach(p => p.force_exit());
        await settle(300);
    }
}
