// turtle-shell: looks at Turtle Settings' Displays page
// (turtle-settings/panels/display) with two monitors: the main page (Extend /
// Mirror, the arrangement, each display's summary, Main Display), a display's
// own page (Size, Rotation, Motion, Color, Advanced, About This Display) and
// its two dialogs (See the Difference, About This Display).
//
// The headless monitors have no EDID, so Settings gets a made-up one
// ($TURTLE_DISPLAY_EDID: a 27" wide-color HDR400 display), which also makes it
// offer every color mode. Settings built in the VM ($TURTLE_SETTINGS_PREFIX,
// TURTLE_SETTINGS_APP=1) runs in the headless shell.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import MetaTest from 'gi://MetaTest';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-settings-displays-test';


const {check, waitFor, screenshot} = createTestHelpers('settingsDisplays test', {
    shotPrefix: 'sdisplays',
    pollMs: 50,
});

// A 27" display covering Display P3, with HDR static metadata: PQ, 400 nits
// peak, about 350 nits full screen, 0.3 nits black.
function testEdid() {
    const edid = new Uint8Array(256);
    edid.set([0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00]);
    edid.set([0x10, 0xac], 8); // "DEL"
    edid[18] = 1;
    edid[19] = 4;
    edid[20] = 0xb5; // digital, 10 bits, DisplayPort
    edid[21] = 60; // cm
    edid[22] = 34;
    edid[23] = 120; // gamma 2.2
    const xy = [[0.680, 0.320], [0.265, 0.690], [0.150, 0.060], [0.3127, 0.3290]]
        .flat().map(v => Math.round(v * 1024));
    edid[25] = ((xy[0] & 3) << 6) | ((xy[1] & 3) << 4) | ((xy[2] & 3) << 2) | (xy[3] & 3);
    edid[26] = ((xy[4] & 3) << 6) | ((xy[5] & 3) << 4) | ((xy[6] & 3) << 2) | (xy[7] & 3);
    xy.forEach((v, i) => (edid[27 + i] = v >> 2));
    // Display name descriptor
    edid.set([0, 0, 0, 0xfc, 0], 54);
    edid.set([...'TURTLE TEST\n '].map(c => c.charCodeAt(0)), 59);
    edid[126] = 1;
    // CTA-861 extension with one data block: HDR static metadata
    const cta = 128;
    edid.set([0x02, 0x03, 4 + 7, 0x00], cta);
    edid.set([(7 << 5) | 6, 6, 0x05, 0x01, 96, 90, 70], cta + 4);
    for (const start of [0, cta]) {
        const sum = edid.slice(start, start + 127).reduce((a, b) => a + b, 0);
        edid[start + 127] = (256 - (sum % 256)) % 256;
    }
    GLib.mkdir_with_parents(ROOT, 0o755);
    const path = `${ROOT}/test.edid`;
    GLib.file_set_contents(path, edid);
    return path;
}

function startSettings(args) {
    const prefix = GLib.getenv('TURTLE_SETTINGS_PREFIX');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDERR_MERGE,
    });
    // (Settings' own warnings mustn't abort it)
    launcher.unsetenv('G_DEBUG');
    launcher.setenv('XDG_DATA_DIRS', `${prefix}/share:${GLib.getenv('XDG_DATA_DIRS') ?? '/usr/share'}`, true);
    launcher.setenv('GSETTINGS_SCHEMA_DIR',
        `${prefix}/share/glib-2.0/schemas:${GLib.getenv('GSETTINGS_SCHEMA_DIR') ?? ''}`, true);
    launcher.setenv('XDG_CURRENT_DESKTOP', 'GNOME', true);
    launcher.setenv('GTK_IM_MODULE', 'simple', true);
    launcher.setenv('TURTLE_DISPLAY_EDID', testEdid(), true);
    launcher.set_stdout_file_path(`${ROOT}/settings.log`);
    return launcher.spawnv([`${prefix}/bin/gnome-control-center`, ...args]);
}

const settingsWindow = () => global.display.list_all_windows()
    .find(w => w.get_gtk_application_id() === 'org.gnome.Settings');

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async key(keyval, pressed) {
        this.keyboard.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(15);
    }

    async tap(keyval, modifiers = []) {
        for (const m of modifiers)
            await this.key(m, true); // eslint-disable-line no-await-in-loop
        await this.key(keyval, true);
        await this.key(keyval, false);
        for (const m of [...modifiers].reverse())
            await this.key(m, false); // eslint-disable-line no-await-in-loop
        await Scripting.sleep(250);
    }

    async move(x, y) {
        // (a new virtual pointer needs a few moves before GTK follows it)
        for (const dx of [-3, 3, 0]) {
            this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + dx, y);
            await Scripting.sleep(100); // eslint-disable-line no-await-in-loop
        }
    }

    async scroll(x, y, steps) {
        await this.move(x, y);
        for (let i = 0; i < steps; i++) {
            this.pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
                Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
            await Scripting.sleep(60); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(500);
    }

    async click(x, y) {
        await this.move(x, y);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(60);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(600);
    }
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
    await Scripting.disableHelperAutoExit();
    check(GLib.getenv('TURTLE_SETTINGS_PREFIX'), 'Turtle Settings is built');

    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await waitFor(() => global.display.get_n_monitors() === 2, 'a second monitor');

    const input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    await input.move(monitor.x + monitor.width - 10, monitor.y + monitor.height - 10);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    const proc = startSettings(['display']);
    try {
        await waitFor(() => settingsWindow(), 'Settings to open', 20000);
        const win = settingsWindow();
        win.maximize();
        await Scripting.sleep(2500);
        check(settingsWindow(), 'Settings shows the Displays page');
        await screenshot('main');

        // Where things are, in the maximized window on the 1280×720 primary
        // monitor (from the screenshots; GTK widgets can't be seen from here).
        const row = n => [781, 470 + 55 * n];

        // Display 2: not the main display.
        await input.click(...row(1));
        await screenshot('display-2');
        await input.tap(Clutter.KEY_Left, [Clutter.KEY_Alt_L]);
        await Scripting.sleep(800);

        // Display 1: the main display, every section.
        await input.click(...row(0));
        await screenshot('display-1-top');
        await input.scroll(781, 400, 18);
        await screenshot('display-1-bottom');

        await input.click(780, 590);
        await Scripting.sleep(800);
        await screenshot('see-the-difference');
        await input.tap(Clutter.KEY_Escape);
        await Scripting.sleep(800);

        await input.click(780, 668);
        await Scripting.sleep(800);
        await screenshot('about-top');
        await input.scroll(640, 400, 10);
        await screenshot('about-bottom');
        await input.tap(Clutter.KEY_Escape);
        await Scripting.sleep(800);

        // Picking HDR is a change to apply.
        await input.click(970, 430);
        await screenshot('hdr-picked');
        // Cancel
        await input.click(364, 54);
        await Scripting.sleep(800);
        await screenshot('cancelled');

        // One display: its settings move onto the main page.
        globalThis.turtleTestMonitor.destroy();
        globalThis.turtleTestMonitor = null;
        await waitFor(() => global.display.get_n_monitors() === 1, 'the second monitor to go');
        await Scripting.sleep(2000);
        // (the display's page stays open, empty, as upstream: go back)
        await input.tap(Clutter.KEY_Left, [Clutter.KEY_Alt_L]);
        await Scripting.sleep(800);
        await screenshot('one-display');

        check(settingsWindow(), 'Settings is still running');
        const [, log] = GLib.file_get_contents(`${ROOT}/settings.log`);
        const criticals = new TextDecoder().decode(log).split('\n').filter(l => /CRITICAL|cc-display|display-settings/.test(l));
        check(criticals.length === 0, `Settings logged no criticals or display warnings (${criticals.join(' | ')})`);
    } finally {
        proc.force_exit();
        await waitFor(() => !settingsWindow(), 'Settings to close');
        globalThis.turtleTestMonitor?.destroy();
        globalThis.turtleTestMonitor = null;
    }
}
