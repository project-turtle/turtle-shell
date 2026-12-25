/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: Drag Without Bringing Forward (js/ui/turtle/backgroundClick.js,
// src/shell-background-click.c) and Bring Forward While Dragging
// (js/ui/turtle/dragHover.js).
//
// A GTK4 client with three windows (A and B side by side, F in front
// overlapping both) prints the presses and releases each window gets, the
// file drags each starts (from a "drag me" square in its top left corner)
// and the files dropped on it. With the virtual pointer and keyboard the
// test checks that:
// - a click on a background window still goes in, but the window comes
//   forward on the release, not the press;
// - press-and-drag that isn't a file drag brings the window forward once
//   that is clear, with the button still down;
// - dragging a file out of a background window leaves it behind, and the
//   file drops on the window in front;
// - resizing a background window by its edge brings it forward, and the window
//   that had the focus keeps its size;
// - holding a dragged file over a window lifts it, another window puts it
//   back, the top bar puts it back, the drop window comes forward with the
//   focus, Escape puts everything back, and nothing is lifted with the
//   setting off.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const TITLES = ['BgDrag-A', 'BgDrag-B', 'BgDrag-F'];
const WIDTH = 400;
const HEIGHT = 300;
const TEST_FILE = '/tmp/turtle-background-drag-test.txt';

const CLIENT = `
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
const css = new Gtk.CssProvider();
css.load_from_string('window.a { background: #3060c0; } window.b { background: #30a050; } ' +
    'window.f { background: #c06030; } .handle { background: #ffffff; }');
const out = s => print(s);
const app = new Gtk.Application({application_id: 'org.turtle.BackgroundDragTestClient'});
app.connect('activate', () => {
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    for (const [title, cls] of [['${TITLES[0]}', 'a'], ['${TITLES[1]}', 'b'], ['${TITLES[2]}', 'f']]) {
        const win = new Gtk.ApplicationWindow({application: app, title,
            default_width: ${WIDTH}, default_height: ${HEIGHT}, decorated: false,
            css_classes: [cls]});
        // The "drag me" square: 160x120 at (20, 20).
        const handle = new Gtk.Box({css_classes: ['handle'], width_request: 160, height_request: 120,
            halign: Gtk.Align.START, valign: Gtk.Align.START, margin_start: 20, margin_top: 20});
        const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
        source.connect('prepare', () => {
            const value = new GObject.Value();
            value.init(Gio.File.$gtype);
            value.set_object(Gio.File.new_for_path('${TEST_FILE}'));
            return Gdk.ContentProvider.new_for_value(value);
        });
        source.connect('drag-begin', () => out('drag-begin ' + title));
        source.connect('drag-cancel', () => {
            out('drag-cancel ' + title);
            return false;
        });
        source.connect('drag-end', () => out('drag-end ' + title));
        handle.add_controller(source);
        win.set_child(handle);

        const target = Gtk.DropTarget.new(Gio.File.$gtype, Gdk.DragAction.COPY);
        target.connect('drop', () => {
            out('drop ' + title);
            return true;
        });
        win.add_controller(target);

        const legacy = new Gtk.EventControllerLegacy({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        legacy.connect('event', (_c, event) => {
            const type = event.get_event_type();
            if (type === Gdk.EventType.BUTTON_PRESS) {
                out('press ' + title + ' ' + event.get_button());
                // Its left edge resizes it.
                const [, x, y] = event.get_position();
                if (x < 12) {
                    win.get_surface().begin_resize(Gdk.SurfaceEdge.WEST, event.get_device(),
                        event.get_button(), x, y, event.get_time());
                }
            }
            else if (type === Gdk.EventType.BUTTON_RELEASE)
                out('release ' + title + ' ' + event.get_button());
            return false;
        });
        win.add_controller(legacy);
        win.present();
    }
    out('ready');
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleBackgroundDrag', {
    shotPrefix: 'tbgdrag',
});

const now = () => GLib.get_monotonic_time();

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

    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
    }

    check(Shell.util_get_background_click_hook_state() === 'active',
        `the hook wraps Mutter's event filter (${Shell.util_get_background_click_hook_state()})`);
    check(!!Main.backgroundClick && !!Main.dragHover, 'both features run');

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const KEYS = ['drag-without-bringing-forward', 'bring-forward-while-dragging',
        'bring-forward-while-dragging-delay', 'background-click'];
    check(settings.get_boolean(KEYS[0]) && settings.get_boolean(KEYS[1]),
        'both are on by default');
    check(settings.get_int(KEYS[2]) === 600, 'the hover delay is 600 ms by default');
    const DELAY = 600;

    GLib.file_set_contents(TEST_FILE, 'turtle background drag test\n');

    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    await Scripting.sleep(50);
    let px = mon.x + mon.width / 2, py = mon.y + mon.height / 2;
    const moveTo = async (x, y, ms = 30) => {
        px = x;
        py = y;
        pointer.notify_absolute_motion(now(), x, y);
        await Scripting.sleep(ms);
    };
    // Moves in steps, like a hand (GTK starts a drag on a motion).
    const glide = async (x, y, steps = 8, ms = 30) => {
        const [x0, y0] = [px, py];
        for (let i = 1; i <= steps; i++)
            await moveTo(x0 + (x - x0) * i / steps, y0 + (y - y0) * i / steps, ms);
    };
    const button = async (pressed, ms = 100) => {
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await Scripting.sleep(ms);
    };
    await moveTo(px, py);
    await settle();

    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-background-drag-client.js']);
    GLib.file_set_contents(scriptPath, CLIENT);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('GSK_RENDERER', 'cairo', true);
    launcher.setenv('GTK_A11Y', 'none', true);
    const client = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    const proc = client.get_subprocess();

    const lines = [];
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const read = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line = null;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch {}
        if (line === null)
            return;
        console.log(`turtleBackgroundDrag client: ${line}`);
        lines.push(line);
        read();
    });
    read();

    try {
        const find = title => global.display.list_all_windows().find(w => w.get_title() === title);
        await waitFor(() => lines.includes('ready') &&
            TITLES.every(t => find(t)?.get_compositor_private()?.visible),
        'the test windows map', 15000);
        const [a, b, f] = TITLES.map(find);
        const name = w => w?.get_title() ?? 'none';

        // A and B side by side, F in front overlapping A's right part and
        // B's left part.
        const L = mon.x + Math.round((mon.width - 840) / 2);
        const T = mon.y + Math.round((mon.height - HEIGHT) / 2);
        const place = async (w, x, y) => {
            w.move_frame(false, x, y);
            await waitFor(() => w.get_frame_rect().x === x && w.get_frame_rect().y === y,
                `${name(w)} moves to ${x},${y}`);
        };
        await place(a, L, T);
        await place(b, L + 440, T);
        await place(f, L + 180, T + 30);
        if (Main.overview.visible) {
            Main.overview.hide();
            await waitFor(() => !Main.overview.visible, 'overview hides');
        }
        await waitFor(() => Main.modalCount === 0, 'no shell grab');

        // Points: A's and B's "drag me" squares and plain parts that F
        // doesn't cover; F's square; where B and F overlap.
        const A_HANDLE = [L + 90, T + 80];
        const A_PLAIN = [L + 90, T + 250];
        const A_SHOWN = [L + 90, T + 200];
        const B_SHOWN = [L + 700, T + 200];
        const F_HANDLE = [L + 180 + 90, T + 30 + 80];
        const B_UNDER_F = [L + 500, T + 200];
        const F_ONLY = [L + 420, T + 250];

        const eventsSince = mark => lines.slice(mark);
        const has = (mark, line) => eventsSince(mark).includes(line);
        const focus = async w => {
            w.activate(global.display.get_last_user_time());
            await waitFor(() => global.display.focus_window === w, `${name(w)} has the focus`);
            await settle(100);
        };
        const isAbove = (upper, lower) =>
            global.display.sort_windows_by_stacking([upper, lower])[1] === upper;
        const order = () => global.display.sort_windows_by_stacking([a, b, f]).map(name).join(' < ');
        const focused = () => name(global.display.focus_window);
        const state = () => `focus ${focused()}; ${order()}`;
        const setKey = async (key, value) => {
            settings.set_boolean(key, value);
            await settle(100);
        };

        // Starts a file drag from (x, y): press, then move until the app
        // starts the drag.
        const startDrag = async ([x, y], from) => {
            await moveTo(x, y, 150);
            const mark = lines.length;
            await button(true, 150);
            for (let i = 1; i <= 6; i++)
                await moveTo(x + i * 5, y + i * 3, 40);
            await waitFor(() => has(mark, `drag-begin ${name(from)}`),
                `a file drag starts from ${name(from)}`);
            await waitFor(() => Main.dragHover.dragging || !Main.dragHover.enabled,
                'the shell follows the drag');
            return mark;
        };

        // 1. Off (stock): a press on a background window raises it at once.
        // Both settings default to on, so turn them off first.
        await setKey(KEYS[0], false);
        await setKey(KEYS[1], false);
        await waitFor(() => !Main.backgroundClick.dragWithoutBringingForward, 'the settings are off');
        await focus(f);
        check(isAbove(f, a), `F is above A (${state()})`);
        await moveTo(...A_PLAIN, 150);
        let mark = lines.length;
        await button(true, 200);
        check(global.display.focus_window === a && isAbove(a, f),
            `off: the press focuses and raises A (${state()})`);
        await button(false, 200);
        check(has(mark, 'press BgDrag-A 1') && has(mark, 'release BgDrag-A 1'),
            'off: A gets the click');

        // 2. Drag Without Bringing Forward.
        await setKey(KEYS[0], true);
        await waitFor(() => Main.backgroundClick.dragWithoutBringingForward, 'the setting applies');

        // 2a. A click goes in, and A comes forward on the release.
        await focus(f);
        await moveTo(...A_PLAIN, 150);
        mark = lines.length;
        await button(true, 250);
        await waitFor(() => has(mark, 'press BgDrag-A 1'), 'on: A gets the press');
        check(global.display.focus_window === f && isAbove(f, a),
            `on: the press neither focuses nor raises A (${state()})`);
        await screenshot('press-held');
        await button(false, 250);
        await waitFor(() => global.display.focus_window === a,
            `on: the release focuses A (${state()})`);
        check(isAbove(a, f), `on: the release raises A (${state()})`);
        check(has(mark, 'release BgDrag-A 1'), 'on: A gets the release');

        // 2b. Press-and-drag that isn't a file drag: A comes forward once
        // that is clear, with the button still down.
        await focus(f);
        await moveTo(...A_PLAIN, 150);
        mark = lines.length;
        await button(true, 150);
        check(global.display.focus_window === f, `not a file drag: still F after the press (${state()})`);
        for (let i = 1; i <= 6; i++)
            await moveTo(A_PLAIN[0] + i * 5, A_PLAIN[1], 30);
        await waitFor(() => global.display.focus_window === a && isAbove(a, f),
            `not a file drag: A comes forward with the button down (${state()})`, 2000);
        check(!eventsSince(mark).some(l => l.startsWith('drag-begin')),
            'not a file drag: no file drag started');
        await button(false, 200);
        await moveTo(...A_PLAIN);

        // 2c. Dragging a file out of A leaves it behind F; it drops on F.
        await focus(f);
        mark = await startDrag(A_HANDLE, a);
        check(global.display.focus_window === f && isAbove(f, a),
            `file drag: A stays behind F, F keeps the focus (${state()})`);
        await glide(...F_ONLY);
        await Scripting.sleep(400);
        check(global.display.focus_window === f && isAbove(f, a),
            `file drag: A is still behind F over F (${state()})`);
        await screenshot('file-drag-over-f');
        await button(false, 300);
        await waitFor(() => has(mark, 'drop BgDrag-F'), 'file drag: the file drops on F');
        await settle(400);
        check(global.display.focus_window === f && isAbove(f, a),
            `file drag: after the drop A is still behind F (${state()})`);

        // 2d. Resizing A by its edge: it comes forward, and F, losing the
        // focus as that starts, keeps its size (not even briefly A's).
        const resize = async (w, width, height) => {
            const {x, y} = w.get_frame_rect();
            w.move_resize_frame(false, x, y, width, height);
            await waitFor(() => w.get_frame_rect().width === width &&
                w.get_frame_rect().height === height, `${name(w)} is ${width}x${height}`);
        };
        await resize(f, 360, 250);
        await focus(f);
        const sizes = [];
        const sizeId = f.connect('size-changed', () => {
            const {width, height} = f.get_frame_rect();
            sizes.push(`${width}x${height}`);
        });
        await moveTo(L + 5, T + 250, 150);
        await button(true, 150);
        await waitFor(() => global.display.focus_window === a && isAbove(a, f),
            `resize: A comes forward (${state()})`);
        await glide(L - 55, T + 250);
        await waitFor(() => a.get_frame_rect().width === WIDTH + 60, 'resize: A grows');
        await button(false, 400);
        const kept = f.get_frame_rect();
        check(sizes.length === 0 && kept.width === 360 && kept.height === 250,
            `resize: F keeps its size (${kept.width}x${kept.height}; changes: ${sizes.join(', ') || 'none'})`);
        f.disconnect(sizeId);
        await resize(a, WIDTH, HEIGHT);
        await place(a, L, T);
        await resize(f, WIDTH, HEIGHT);

        // 3. Bring Forward While Dragging.
        await setKey(KEYS[1], true);
        await waitFor(() => Main.dragHover.enabled, 'bring forward while dragging applies');
        await focus(f);
        const startOrder = order();
        check(isAbove(f, a) && isAbove(f, b), `F is in front of A and B (${startOrder})`);

        // 3a. Holding the file over A lifts it.
        mark = await startDrag(F_HANDLE, f);
        await glide(...A_SHOWN, 6);
        await Scripting.sleep(DELAY / 3);
        check(isAbove(f, a) && !Main.dragHover.liftedWindow,
            `hover: A isn't lifted before the delay (${state()})`);
        await waitFor(() => Main.dragHover.liftedWindow === a && isAbove(a, f),
            `hover: A comes forward (${state()})`, DELAY * 3);
        check(global.display.focus_window === f, `hover: the focus stays on F (${state()})`);
        await screenshot('a-lifted');

        // 3b. Over B: A goes back where it was and B comes forward.
        await glide(...B_SHOWN, 6);
        await waitFor(() => Main.dragHover.liftedWindow === b && isAbove(b, f),
            `hover: B comes forward (${state()})`, DELAY * 3);
        check(isAbove(f, a), `hover: A goes back behind F (${state()})`);
        await screenshot('b-lifted');

        // 3c. The top bar puts B back at once.
        await glide(mon.x + mon.width / 2, mon.y + Math.round(Main.panel.height / 2), 5);
        await waitFor(() => !Main.dragHover.liftedWindow && order() === startOrder,
            `top bar: everything is back (${state()})`, 1000);

        // 3d. Lift B again, move over where F covered it, drop: B gets the
        // file, comes forward and gets the focus; A stays where it was.
        await glide(...B_SHOWN, 5);
        await waitFor(() => Main.dragHover.liftedWindow === b,
            `hover: B comes forward again (${state()})`, DELAY * 3);
        await glide(...B_UNDER_F, 4);
        await screenshot('b-lifted-under-f');
        await button(false, 300);
        await waitFor(() => has(mark, 'drop BgDrag-B'), 'drop: the file drops on B');
        await waitFor(() => global.display.focus_window === b,
            `drop: B gets the focus (${state()})`);
        check(isAbove(b, f) && isAbove(f, a), `drop: B in front, A still behind F (${state()})`);
        await settle(200);
        check(!Main.dragHover.dragging, 'drop: the drag is over');

        // 3e. Escape puts the lifted window back; the focus stays.
        await focus(f);
        const escOrder = order();
        mark = await startDrag(F_HANDLE, f);
        await glide(...A_SHOWN, 6);
        await waitFor(() => Main.dragHover.liftedWindow === a,
            `escape: A comes forward (${state()})`, DELAY * 3);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        await waitFor(() => !Main.dragHover.dragging, 'escape: the drag ends');
        await settle(300);
        check(order() === escOrder && global.display.focus_window === f,
            `escape: everything is back, F keeps the focus (${state()})`);
        check(!has(mark, 'drop BgDrag-A'), 'escape: nothing is dropped');
        await button(false, 200);

        // 3f. Off again: nothing is lifted, and a drop doesn't move the focus.
        await setKey(KEYS[1], false);
        await waitFor(() => !Main.dragHover.enabled, 'bring forward while dragging is off');
        await focus(f);
        mark = await startDrag(F_HANDLE, f);
        await glide(...A_SHOWN, 6);
        await Scripting.sleep(DELAY * 2);
        check(isAbove(f, a) && !Main.dragHover.liftedWindow,
            `off: holding the file over A doesn't lift it (${state()})`);
        await button(false, 300);
        await waitFor(() => has(mark, 'drop BgDrag-A'), 'off: the file drops on A');
        await settle(300);
        check(global.display.focus_window === f, `off: the drop leaves the focus on F (${state()})`);
    } finally {
        KEYS.forEach(k => settings.reset(k));
        proc.force_exit();
    }
    /* eslint-enable no-await-in-loop */
}
