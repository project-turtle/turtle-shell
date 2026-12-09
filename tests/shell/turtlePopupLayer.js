/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: app popups above the dock (js/ui/turtle/popupLayer.js).
// A Wayland app's popover (an xdg_popup, a DROPDOWN_MENU window) that opens
// over the dock is drawn above it, like an X11 menu, and the dock stays
// where it is.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const APP_ID = 'org.turtle.PopupLayerTestClient';
const TITLE = 'PopupLayer-test';
// A blue window with a button at its bottom; the button's popover (red,
// POPUP_HEIGHT tall) opens below it, over the dock.
const POPUP_HEIGHT = 60;
const CLIENT = `
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import Gtk from 'gi://Gtk?version=4.0';
const css = new Gtk.CssProvider();
css.load_from_string(
    'window.blue { background: #0000ff; }' +
    'popover.red > contents { background: #ff0000; padding: 0; border-radius: 0; ' +
    '  box-shadow: none; border: none; }');
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.END});
    const button = new Gtk.Button({label: 'Open'});
    box.append(button);
    const popover = new Gtk.Popover({
        autohide: false, has_arrow: false, position: Gtk.PositionType.BOTTOM,
        css_classes: ['red'],
        child: new Gtk.Box({width_request: 240, height_request: ${POPUP_HEIGHT}}),
    });
    popover.set_parent(button);
    const win = new Gtk.ApplicationWindow({application: app, title: '${TITLE}',
        default_width: 300, default_height: 160, decorated: false,
        css_classes: ['blue'], child: box});
    win.present();
    // Opened by the test once the window is in place.
    const stdin = new Gio.DataInputStream({
        base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
    });
    stdin.read_line_async(0, null, () => popover.popup());
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtlePopupLayer', {
    shotPrefix: 'tpopup',
});

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

const colorStr = c => `rgb(${c.red}, ${c.green}, ${c.blue})`;
const isRed = c => c.red > 200 && c.green < 60 && c.blue < 60;

export async function run() {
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

    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    await Scripting.sleep(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        mon.x + mon.width / 2, mon.y + mon.height / 3);
    await settle();

    const dock = Main.dock;
    check(!!dock, 'the dock runs');
    dock.hold('turtlePopupLayer-test', true);
    await waitFor(() => dock.visible && dock.translation_y === 0, 'dock shown');
    const bg = dock.dash._background;
    const [bx, by] = bg.get_transformed_position();
    const [bw, bh] = bg.get_transformed_size();
    check(bh > POPUP_HEIGHT / 2, `the dock is tall enough to test (${bh})`);

    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-popup-layer-client.js']);
    GLib.file_set_contents(scriptPath, CLIENT);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDIN_PIPE});
    const client = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    const proc = client.get_subprocess();
    try {
        const find = pred => global.display.list_all_windows().find(pred);
        await waitFor(() => find(w => w.get_title() === TITLE)?.get_compositor_private()?.visible,
            'test window maps', 10000);
        const win = find(w => w.get_title() === TITLE);

        // Its bottom edge at the dock's top, over the dock's middle.
        const frame = win.get_frame_rect();
        const x = Math.round(bx + bw / 2 - frame.width / 2);
        const y = Math.round(by - frame.height);
        win.move_frame(false, x, y);
        await waitFor(() => win.get_frame_rect().y === y, 'test window above the dock');
        if (Main.overview.visible) {
            Main.overview.hide();
            await waitFor(() => !Main.overview.visible, 'overview hides');
        }
        dock.hold('turtlePopupLayer-test', true);
        await settle(300);
        check(!Main.overview.visible, 'on the desktop');
        check(dock.translation_y === 0, 'the dock is shown');

        proc.get_stdin_pipe().write_bytes(new GLib.Bytes('open\n'), null);
        await waitFor(() => find(w => w.get_transient_for() === win &&
            w.get_compositor_private()?.visible), 'the popover maps');
        const popup = find(w => w.get_transient_for() === win);
        await settle(300);
        await screenshot('popover-over-dock');

        check(popup.get_window_type() === Meta.WindowType.DROPDOWN_MENU,
            'the popover is a DROPDOWN_MENU window');
        const actor = popup.get_compositor_private();
        check(actor.get_parent() === global.top_window_group,
            'its actor is in the top window group');

        const rect = popup.get_frame_rect();
        const overlapTop = Math.max(rect.y, by);
        const overlapBottom = Math.min(rect.y + rect.height, by + bh);
        check(overlapBottom - overlapTop > 10,
            `the popover overlaps the dock (popover ${rect.y}..${rect.y + rect.height}, ` +
            `dock ${Math.round(by)}..${Math.round(by + bh)})`);
        check(dock.translation_y === 0, 'the dock stays where it is');
        const sample = await pickColor(rect.x + rect.width / 2, (overlapTop + overlapBottom) / 2);
        check(isRed(sample),
            `the popover is drawn above the dock (${colorStr(sample)} where they overlap)`);

        // Another restack keeps it there.
        win.raise();
        await settle(200);
        check(actor.get_parent() === global.top_window_group,
            'a restack keeps it in the top window group');
        check(isRed(await pickColor(rect.x + rect.width / 2, (overlapTop + overlapBottom) / 2)),
            'still drawn above the dock after a restack');
    } finally {
        dock.hold('turtlePopupLayer-test', false);
        proc.force_exit();
    }
}
