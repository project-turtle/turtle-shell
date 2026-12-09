// Shared helper library for turtle-shell VM scenarios and probe scripts.
// Synced into ~/turtle-tools/scenarios/lib/harness.js inside every VM.
//
// Encodes the hard-won headless test invariants discovered while building turtle-shell:
//   - Call Scripting.disableHelperAutoExit() so runs >30s don't fail on PerfHelper shutdown.
//   - Park the virtual pointer away from (0, 0) immediately so it doesn't trigger the hot corner.
//   - Enable org.gnome.mutter edge-tiling (missing in memory GSettings backend).
//   - Check painted() (actor visibility + STAGE workspace), not only metaWindow.is_hidden().

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');
Gio._promisify(Gio.DBusConnection.prototype, 'call');

export const now = () => GLib.get_monotonic_time();

export function rectStr(r) {
    return `${r.x},${r.y} ${r.width}x${r.height}`;
}

export function createHarness(prefix = 'probe') {
    const display = global.display;
    const wm = global.workspace_manager;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    let shotIndex = 0;

    function check(condition, message) {
        if (!condition) {
            dumpState('failure');
            throw new Error(`${prefix} failed: ${message}`);
        }
        console.log(`${prefix} ok: ${message}`);
    }

    function painted(window) {
        const actor = window?.get_compositor_private();
        return !!actor && actor.visible && !window.is_hidden() &&
            window.get_workspace()?.index() === 0;
    }

    function notPainted(window) {
        const actor = window?.get_compositor_private();
        return !!actor && !actor.visible && window.is_hidden();
    }

    function dumpState(tag = 'state') {
        const vws = Main.virtualWorkspaces ?? null;
        const parts = display.list_all_windows().map(w => {
            const a = w.get_compositor_private();
            return `${w.get_wm_class()}:"${(w.get_title() ?? '').slice(0, 20)}"[m${w.get_monitor()} ` +
                `vws=${vws?.getWorkspaceOf?.(w)} ws=${w.get_workspace()?.index()} ` +
                `hid=${w.is_hidden() ? 1 : 0} actor=${a?.visible ? 1 : 0} ` +
                `rect=${rectStr(w.get_frame_rect())}]`;
        });
        console.log(`${prefix} ${tag}: monitors=${Main.layoutManager.monitors.length} ` +
            `realWs=${wm.get_active_workspace_index()} overview=${Main.overview.visible} ` +
            `focus=${display.focus_window?.get_wm_class()} ${parts.join(' ')}`);
    }

    async function waitFor(predicate, what, timeoutMs = 8000) {
        const end = now() + timeoutMs * 1000;
        while (!predicate()) {
            if (now() > end) {
                dumpState('timeout');
                throw new Error(`${prefix} failed: timed out waiting for ${what}`);
            }
            await Scripting.sleep(20);
        }
    }

    async function settle(ms = 200) {
        await Scripting.sleep(ms);
        await Scripting.waitLeisure();
    }

    async function screenshot(name) {
        const dir = GLib.getenv('TURTLE_SCREENSHOT_DIR');
        if (!dir)
            return null;
        shotIndex++;
        const path = `${dir}/${prefix}-${String(shotIndex).padStart(2, '0')}-${name}.png`;
        const file = Gio.File.new_for_path(path);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        await new Shell.Screenshot().screenshot(false, stream);
        stream.close(null);
        console.log(`${prefix} screenshot: ${path}`);
        return path;
    }

    async function parkPointer() {
        const p = Main.layoutManager.primaryMonitor;
        pointer.notify_absolute_motion(now(), p.x + Math.floor(p.width / 2), p.y + Math.floor(p.height / 2));
        await Scripting.sleep(80);
    }

    async function moveTo(x, y, pauseMs = 80) {
        pointer.notify_absolute_motion(now(), x, y);
        if (pauseMs > 0)
            await Scripting.sleep(pauseMs);
    }

    async function click(x, y) {
        await moveTo(x, y, 80);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(60);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(100);
    }

    async function key(...keyvals) {
        for (const k of keyvals) {
            keyboard.notify_keyval(now(), k, Clutter.KeyState.PRESSED);
            await Scripting.sleep(30);
        }
        for (const k of [...keyvals].reverse()) {
            keyboard.notify_keyval(now(), k, Clutter.KeyState.RELEASED);
            await Scripting.sleep(30);
        }
    }

    // Drives the same 3-finger swipe tracker via Super + continuous finger scroll.
    async function swipe(monitorIndex, dx, dy = 0, steps = 40) {
        const m = Main.layoutManager.monitors[monitorIndex];
        await moveTo(m.x + m.width / 2, m.y + m.height / 3, 120);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        await Scripting.sleep(50);
        for (let i = 0; i < steps; i++) {
            pointer.notify_scroll_continuous(now(), dx, dy,
                Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
            await Scripting.sleep(16);
        }
        pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
            Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
        // Tap Shift before releasing Super so Super alone does not toggle the overview.
        keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await Scripting.sleep(80);
    }

    function monitorsChanged() {
        return new Promise(resolve => {
            const id = Main.layoutManager.connect('monitors-changed', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }

    // Configures virtual monitors via Mutter DisplayConfig D-Bus.
    // Supported layouts: 'side-by-side', 'stacked-primary-bottom', 'stacked-primary-top', 'scaled-2x'.
    async function applyLayout(layout) {
        // The test tool's 1280x720 virtual monitor is too small for 2x
        // (mutter refuses a 640x360 logical monitor): add a 2560x1440 one,
        // made the scaled primary below.
        if (layout === 'scaled-2x' && !globalThis.turtleScenarioHiDpiMonitor) {
            const added = monitorsChanged();
            globalThis.turtleScenarioHiDpiMonitor =
                MetaTest.TestMonitor.new(global.context, 2560, 1440, 60.0);
            await added;
            await settle(300);
        }
        const bus = Gio.DBus.session;
        const call = (method, params) => bus.call(
            'org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig',
            method, params, null, Gio.DBusCallFlags.NONE, -1, null);
        const [serial, monitors] = (await call('GetCurrentState', null)).deepUnpack();
        const parsed = monitors.map(([spec, modes]) => {
            const mode = modes.find(m => m[6]['is-current']?.deepUnpack()) ?? modes[0];
            return {connector: spec[0], mode: mode[0], width: mode[1], height: mode[2]};
        });

        let logical;
        if (layout === 'scaled-2x') {
            // The largest monitor is the 2x primary; the others stay 1x to
            // its right.
            const sorted = [...parsed].sort((m, n) => n.width * n.height - m.width * m.height);
            const a = sorted[0];
            logical = [[0, 0, 2.0, 0, true, [[a.connector, a.mode, {}]]]];
            let x = Math.round(a.width / 2);
            for (const b of sorted.slice(1)) {
                logical.push([x, 0, 1.0, 0, false, [[b.connector, b.mode, {}]]]);
                x += b.width;
            }
        } else if (layout === 'stacked-primary-top' && parsed.length >= 2) {
            const [a, b] = parsed;
            logical = [
                [0, 0, 1.0, 0, true, [[a.connector, a.mode, {}]]],
                [0, a.height, 1.0, 0, false, [[b.connector, b.mode, {}]]],
            ];
        } else if (layout === 'stacked-primary-bottom' && parsed.length >= 2) {
            const [a, b] = parsed;
            logical = [
                [0, b.height, 1.0, 0, true, [[a.connector, a.mode, {}]]],
                [0, 0, 1.0, 0, false, [[b.connector, b.mode, {}]]],
            ];
        } else if (layout === 'side-by-side' && parsed.length >= 2) {
            const [a, b] = parsed;
            logical = [
                [0, 0, 1.0, 0, true, [[a.connector, a.mode, {}]]],
                [a.width, 0, 1.0, 0, false, [[b.connector, b.mode, {}]]],
            ];
        } else {
            return;
        }

        const changed = monitorsChanged();
        await call('ApplyMonitorsConfig',
            new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1, logical, {}]));
        await changed;
        await settle(400);
        await parkPointer();
    }

    // Spawns a lightweight real GTK4 client window for reliable drag/maximize/fullscreen probes.
    async function spawnGtkWindow(title = 'ProbeWindow', {
        appId = `org.turtle.Probe${Math.floor(Math.random() * 100000)}`,
        width = 520,
        height = 360,
    } = {}) {
        const script = `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${appId}'});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title: '${title}',
        default_width: ${width},
        default_height: ${height},
    });
    win.present();
});
app.run([]);
`;
        const path = `/tmp/${appId}.js`;
        GLib.file_set_contents(path, script);
        const proc = Gio.Subprocess.new(
            ['gjs', '-m', path],
            Gio.SubprocessFlags.NONE);
        await waitFor(
            () => {
                const w = display.list_all_windows().find(x => x.get_title() === title);
                return !!w && painted(w) && w.get_frame_rect().width > 0;
            },
            `GTK window "${title}" to be painted`, 10000);
        const win = display.list_all_windows().find(w => w.get_title() === title);
        await settle(250);
        return {
            window: win,
            close() {
                try { proc.force_exit(); } catch {}
                try { GLib.unlink(path); } catch {}
            },
        };
    }

    // Reliable titlebar drag with focus settle and begin_grab_op fallback.
    async function startMove(window, x, y, dy = -4) {
        window.activate(display.get_current_time_roundtrip());
        await waitFor(() => display.focus_window === window, 'window focus');
        await moveTo(x, y, 450);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(100);
        for (let i = 1; i <= 5; i++) {
            pointer.notify_absolute_motion(now(), x, y + dy * i);
            await Scripting.sleep(16);
        }
        await Scripting.sleep(200);
        if (Main.windowDrop && !Main.windowDrop.dragging) {
            const backend = global.stage.get_context().get_backend();
            window.begin_grab_op(Meta.GrabOp.MOVING, backend.get_pointer_sprite(global.stage),
                display.get_current_time_roundtrip(), null);
        }
        return y + dy * 5;
    }

    async function init({
        disableAutoExit = true,
        edgeTiling = true,
        twoMonitors = true,
        park = true,
    } = {}) {
        if (disableAutoExit)
            Scripting.disableHelperAutoExit();
        if (edgeTiling) {
            try {
                new Gio.Settings({schema_id: 'org.gnome.mutter'}).set_boolean('edge-tiling', true);
            } catch {}
        }
        if (twoMonitors && Main.layoutManager.monitors.length < 2) {
            const changed = monitorsChanged();
            // Keep a strong reference on globalThis so GC does not unplug the virtual monitor.
            globalThis.turtleScenarioMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
            await changed;
        }
        await settle(300);
        if (park)
            await parkPointer();
    }

    return {
        display, wm, pointer, keyboard,
        check, painted, notPainted, dumpState,
        waitFor, settle, screenshot, parkPointer,
        moveTo, click, key, swipe, applyLayout,
        spawnGtkWindow, startMove, init,
    };
}
