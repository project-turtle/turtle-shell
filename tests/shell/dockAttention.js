/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: a window that asks for the focus and doesn't get it
// (windowAttentionHandler.js, dockApps.js):
//  1. after a key press: no "is ready" notification; its dock icon gets the
//     accent background and bounces once, into view although the dock is
//     slid away (a maximized window covers it);
//  2. focusing the window clears the mark;
//  3. right after a click it gets the focus instead;
//  4. a click, then typing, then moving the pointer: no focus, a mark;
//  5. a click too long ago: no focus, a mark.
// The request is the window's own activation with a timestamp older than
// the user's last input, which mutter refuses (like an app handing a
// request to its running instance, or a stale startup token).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers, now, rectStr} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('dockAttention test', {
    shotPrefix: 'attention',
    pollMs: 10,
});

const client = (appId, title) => `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${appId}'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: '${title}',
        default_width: 500, default_height: 360}).present();
});
app.run([]);
`;

let pointer, keyboard, vws;
const procs = [];

async function openWindow(title) {
    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), `turtle-attention-${title}.js`]);
    GLib.file_set_contents(scriptPath, client(`org.turtle.${title}Client`, title));
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const waylandClient = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    procs.push(waylandClient.get_subprocess());
    await waitFor(() => global.display.list_all_windows().some(w => w.get_title() === title &&
        vws.getWorkspaceOf(w) !== undefined), `${title} window maps`, 10000);
    await settle();
    return global.display.list_all_windows().find(w => w.get_title() === title);
}

async function moveTo(x, y) {
    pointer.notify_absolute_motion(now(), x, y);
    await Scripting.sleep(80);
}

async function click(x, y) {
    await moveTo(x, y);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(40);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await Scripting.sleep(40);
}

async function tapShift() {
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    await Scripting.sleep(30);
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    await Scripting.sleep(30);
}

function attentionSourceOf(window) {
    return Main.messageTray.getSources().find(s => s._window === window) ?? null;
}

export async function run() {
    Scripting.disableHelperAutoExit();
    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    vws = Main.virtualWorkspaces;
    const primary = Main.layoutManager.primaryIndex;
    const mon = Main.layoutManager.primaryMonitor;
    // Away from the hot corner (down first, past its barrier) and the dock.
    await moveTo(mon.x, mon.y + mon.height / 2);
    await moveTo(mon.x + mon.width / 2, mon.y + mon.height / 2);
    // After the startup animation (it may show the overview).
    await waitFor(() => !Main.layoutManager._startingUp, 'startup to finish', 10000);
    await settle(500);
    Main.overview.connectObject('showing', () =>
        console.log(`dockAttention test: the overview shows\n${new Error().stack}`), pointer);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    const dock = Main.dock;
    const handler = Main.windowAttentionHandler;
    const tracker = Shell.WindowTracker.get_default();

    try {
        const front = await openWindow('AttnFront');
        const asker = await openWindow('AttnAsker');
        // (Looked up each time: the tracker may replace a window-backed
        // app while the window settles.)
        const app = () => tracker.get_window_app(asker);
        // The asker waits on workspace 2 (hidden: mutter flags it rather
        // than raising it); the front window fills workspace 1, so the dock
        // is slid away.
        vws.moveWindow(asker, 1);
        vws.switchMonitor(primary, 0, {animate: false});
        front.activate(global.display.get_current_time_roundtrip());
        // (A window that just mapped may still drop it: ask until it is.)
        await waitFor(() => {
            if (!front.is_maximized())
                front.maximize();
            return front.is_maximized() && front.get_frame_rect().height > mon.height / 2;
        }, 'the front window to maximize');
        await waitFor(() => front.has_focus() && !vws.isWindowShown(asker),
            'the asker hidden on workspace 2, the front window focused');
        await waitFor(() => !dock.isShown && dock.translation_y >= dock.height,
            'the dock slid away from the maximized window').catch(e => {
            console.log(`dockAttention test: dock shown=${dock.isShown} ty=${dock.translation_y} ` +
                `h=${dock.height} hover=${dock.dash.hover} revealed=${dock._revealed} ` +
                `holds=${[...dock._holds]} drag=${dock._dragging} menu=${dock._menuOpen} ` +
                `ext=${dock._externalDrag} file=${dock._fileDrag} mode=${dock._hideMode} ` +
                `overlap=${dock._windowOverlapsDash(primary, vws.getActive(primary))} ` +
                `dash=${JSON.stringify(dock.dashRect)} front=${rectStr(front.get_frame_rect())} ` +
                `showing=${front.showing_on_its_workspace()} ws=${vws.getWorkspaceOf(front)} ` +
                `active=${vws.getActive(primary)} overview=${Main.overview.visible}`);
            throw e;
        });
        await settle(300);
        const askerIcon = () => dock.getAppItems().find(i => i.app === app())?.icon;
        await waitFor(() => askerIcon(), 'the asker\'s app to get a dock icon');
        await settle(300);

        const frameCenter = w => {
            const r = w.get_frame_rect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        };
        // The app's own request, refused by mutter (older than the last
        // user time).
        const ask = () => asker.activate((global.display.get_last_user_time() - 1000) >>> 0);
        const backToFront = async () => {
            vws.switchMonitor(primary, 0, {animate: false});
            front.activate(global.display.get_current_time_roundtrip());
            await waitFor(() => front.has_focus() && !vws.isWindowShown(asker),
                'back to the front window');
            await settle(300);
        };
        const sourcesBefore = Main.messageTray.getSources().length;

        // 1. After a key press: marked, bouncing into view, no notification.
        await tapShift();
        await settle(200);
        ask();
        await waitFor(() => asker.demands_attention, 'mutter to refuse the asker');
        check(!asker.has_focus() && front.has_focus(), 'after a key press the asker doesn\'t get the focus');
        check(dock.apps.hasAttention(app()) && askerIcon().has_style_class_name('turtle-attention'),
            'its dock icon is marked (accent background)');
        check(!attentionSourceOf(asker) && Main.messageTray.getSources().length === sourcesBefore,
            'no "is ready" notification is posted');
        check(dock.apps.bouncingClone(app()), 'the icon bounces');
        const rest = dock.itemRect(askerIcon());
        let highest = Infinity;
        await waitFor(() => {
            // (Not placed yet on its first frame: NaN.)
            const top = dock.apps.bouncingClone(app())?.get_transformed_position()[1];
            if (Number.isFinite(top))
                highest = Math.min(highest, top);
            return highest < rest.y;
        }, `the bouncing icon to rise above where it rests (${rest.y})`);
        check(!dock.isShown && askerIcon().opacity === 0,
            `it bounces into view while the dock stays away (top ${Math.round(highest)} < rest ${Math.round(rest.y)})`);
        await screenshot('01-bounce-dock-hidden');
        await waitFor(() => !dock.apps.bouncingClone(app()), 'the bounce to end', 3000);
        check(askerIcon().opacity === 255, 'the icon is back after the bounce');
        // Once: asking again while marked doesn't bounce again.
        handler._onWindowDemandsAttention(global.display, asker);
        check(!dock.apps.bouncingClone(app()), 'it bounces only once');

        dock.revealForDrag();
        await waitFor(() => dock.isShown && dock.translation_y === 0, 'the dock to come up');
        await settle(300);
        await screenshot('02-marked-icon');

        // 2. Focusing it clears the mark.
        asker.activate(global.display.get_current_time_roundtrip());
        await waitFor(() => asker.has_focus() && vws.isWindowShown(asker), 'the asker focused');
        await settle(200);
        check(!dock.apps.hasAttention(app()) && !askerIcon().has_style_class_name('turtle-attention'),
            'focusing the window clears the mark');

        // 3. Right after a click: the focus.
        await backToFront();
        await click(...frameCenter(front));
        ask();
        await waitFor(() => asker.has_focus() && vws.isWindowShown(asker),
            'the asker to get the focus right after a click');
        await settle(200);
        check(!asker.demands_attention && !dock.apps.hasAttention(app()) && !attentionSourceOf(asker),
            'right after a click the window is raised (no mark, no notification)');
        await screenshot('03-raised-after-click');

        // 4. A click, then typing, then the pointer moves: no focus.
        await backToFront();
        await click(...frameCenter(front));
        await tapShift();
        await Scripting.sleep(200);
        await moveTo(mon.x + mon.width / 2 + 30, mon.y + mon.height / 2 + 30);
        await settle(100);
        ask();
        await waitFor(() => asker.demands_attention, 'mutter to refuse the asker');
        await settle(200);
        check(!asker.has_focus() && dock.apps.hasAttention(app()),
            'typing after the click: the pointer moving since doesn\'t count, the icon is marked');

        // 5. A click too long ago: no focus.
        asker.activate(global.display.get_current_time_roundtrip());
        await waitFor(() => asker.has_focus() && !dock.apps.hasAttention(app()), 'the asker focused');
        await backToFront();
        await click(...frameCenter(front));
        await Scripting.sleep(handler.clickActivationWindow + 500);
        ask();
        await waitFor(() => asker.demands_attention, 'mutter to refuse the asker');
        await settle(200);
        check(!asker.has_focus() && dock.apps.hasAttention(app()),
            'a click too long ago doesn\'t count, the icon is marked');

        // Closing the window clears the mark too.
        asker.delete(global.display.get_current_time_roundtrip());
        await waitFor(() => !dock.apps._attention.has(asker), 'closing the window clears the mark');
        check(true, 'closing the window clears the mark');
    } finally {
        for (const proc of procs)
            proc.force_exit();
    }
    await settle(300);
}
