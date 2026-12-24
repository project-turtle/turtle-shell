// turtle-shell: checks how Turtle Settings takes input: scrolling a page over
// a slider scrolls the page, Background Opacity works without Live Blur,
// picture cards are picked with the keyboard,
// links into a window that is already open go to their page (once), and a
// Flatpak override file that can't be read is left alone. Settings built in
// the VM ($TURTLE_SETTINGS_PREFIX, TURTLE_SETTINGS_APP=1) runs in the
// headless shell, sharing its settings (GSETTINGS_BACKEND=keyfile).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-settings-input-test';
const OVERRIDE = `${ROOT}/flatpak/overrides/global`;

Gio._promisify(Gio.Subprocess.prototype, 'wait_async');

const {check, waitFor, screenshot} = createTestHelpers('settingsInput test', {
    shotPrefix: 'sinput',
    pollMs: 50,
});

function startSettings(args) {
    const prefix = GLib.getenv('TURTLE_SETTINGS_PREFIX');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDERR_MERGE,
    });
    // (Settings' own warnings mustn't abort it)
    launcher.unsetenv('G_DEBUG');
    launcher.setenv('XDG_DATA_DIRS',
        `${prefix}/share:${GLib.getenv('XDG_DATA_DIRS') ?? '/usr/share'}`, true);
    launcher.setenv('GSETTINGS_SCHEMA_DIR',
        `${prefix}/share/glib-2.0/schemas:${GLib.getenv('GSETTINGS_SCHEMA_DIR') ?? ''}`, true);
    launcher.setenv('XDG_CURRENT_DESKTOP', 'GNOME', true);
    launcher.setenv('GTK_IM_MODULE', 'simple', true);
    launcher.setenv('FLATPAK_USER_DIR', `${ROOT}/flatpak`, true);
    return launcher.spawnv([`${prefix}/bin/gnome-control-center`, ...args]);
}

const settingsWindow = () => global.display.list_all_windows()
    .find(w => w.get_gtk_application_id() === 'org.gnome.Settings');

// With a window open, a second Settings hands its arguments over and exits.
async function followLink(args) {
    await startSettings(args).wait_async(null);
    await Scripting.sleep(1000);
}

async function openSettings(args) {
    const proc = startSettings(args);
    await waitFor(() => settingsWindow(), `Settings to open (${args.join(' ')})`, 20000);
    settingsWindow().maximize();
    await Scripting.sleep(2500);
    return proc;
}

async function stopSettings(proc) {
    proc.force_exit();
    await waitFor(() => !settingsWindow(), 'Settings to close');
    await Scripting.sleep(300);
}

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
        await Scripting.sleep(400);
    }

    async moveTo(x, y) {
        // A few moves first, or the first scrolls are lost.
        for (let i = 3; i >= 0; i--) {
            this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x - i, y);
            await Scripting.sleep(40); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(200);
    }

    async click() {
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
            this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
            await Scripting.sleep(60); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(300);
    }

    async scroll(direction, steps) {
        for (let i = 0; i < steps; i++) {
            this.pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
                direction, Clutter.ScrollSource.WHEEL);
            await Scripting.sleep(40); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(500);
    }
}

// Icon Size is the first row of the Dock page.
async function testSliderScroll(input, turtle) {
    const proc = await openSettings(['turtle', 'dock']);
    const frame = settingsWindow().get_frame_rect();
    const x = frame.x + 940;
    const before = turtle.get_int('dock-icon-size');
    let y = frame.y + 90;
    // Down from the header, until a click changes the size: on the slider.
    for (; turtle.get_int('dock-icon-size') === before && y < frame.y + 200; y += 10) {
        await input.moveTo(x, y); // eslint-disable-line no-await-in-loop
        await input.click(); // eslint-disable-line no-await-in-loop
    }
    y -= 10;
    const clicked = turtle.get_int('dock-icon-size');
    check(clicked !== before, `a click on the slider changes the icon size (${before} -> ${clicked})`);
    await input.scroll(Clutter.ScrollDirection.UP, 3);
    await Scripting.sleep(700);
    check(turtle.get_int('dock-icon-size') === clicked, 'scrolling over it doesn\'t');
    await screenshot('slider-scrolled');
    turtle.reset('dock-icon-size');
    await stopSettings(proc);
}

// Background Opacity works with Live Blur off (the shell uses it then too).
async function testOpacityWithoutBlur(input) {
    const blur = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.blur'});
    blur.set_boolean('dock-blur', false);
    const proc = await openSettings(['background', 'shell-advanced', 'surfaces']);
    await screenshot('surfaces-no-blur');
    const frame = settingsWindow().get_frame_rect();
    const before = blur.get_double('dock-background-opacity');
    // Down from the header, until a click changes it: on the slider.
    for (let y = frame.y + 90; y < frame.y + 300 &&
        blur.get_double('dock-background-opacity') === before; y += 10) {
        await input.moveTo(frame.x + 900, y); // eslint-disable-line no-await-in-loop
        await input.click(); // eslint-disable-line no-await-in-loop
    }
    await screenshot('surfaces-no-blur-clicked');
    check(blur.get_double('dock-background-opacity') !== before && !blur.get_boolean('dock-blur'),
        'Background Opacity can be changed while Live Blur is off');
    ['dock-blur', 'dock-background-opacity'].forEach(k => blur.reset(k));
    await stopSettings(proc);
}

async function testLinksAndCards(input, turtle) {
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});

    // A link to a page of the panel that is open goes there.
    const proc = await openSettings(['windows']);
    await followLink(['windows', 'tiling']);
    await input.tap(Clutter.KEY_t, [Clutter.KEY_Alt_L]);
    await screenshot('link-tiling');
    check(mutter.get_user_value('edge-tiling') !== null, 'a link into the open window shows its page');
    mutter.reset('edge-tiling');

    // Another one leaves that page.
    await followLink(['windows', 'background-windows']);
    await input.tap(Clutter.KEY_b, [Clutter.KEY_Alt_L]);
    await screenshot('card-focused');
    check(turtle.get_string('background-click') === 'click-through', 'a focused card isn\'t picked yet');
    await input.tap(Clutter.KEY_space);
    await waitFor(() => turtle.get_string('background-click') === 'bring-forward', 'Space to pick it');
    await input.tap(Clutter.KEY_o, [Clutter.KEY_Alt_L]);
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => turtle.get_string('background-click') === 'when-covered', 'Enter to pick one');
    check(true, 'Space and Enter pick cards');
    await screenshot('card-picked');
    turtle.reset('background-click');

    // The same link twice opens its page once: one step back is Appearance.
    for (let i = 0; i < 2; i++)
        await followLink(['background', 'shell-advanced', 'surfaces']); // eslint-disable-line no-await-in-loop
    await screenshot('link-twice');
    const frame = settingsWindow().get_frame_rect();
    await input.moveTo(frame.x + 303, frame.y + 22);
    await input.click();
    await Scripting.sleep(500);
    await screenshot('link-twice-back');
    await stopSettings(proc);
}

async function testFlatpakFile(input, tint) {
    const broken = 'not a key file\n[Context\nfilesystems=home\n';
    GLib.mkdir_with_parents(GLib.path_get_dirname(OVERRIDE), 0o755);
    GLib.file_set_contents(OVERRIDE, broken);
    tint.set_boolean('enabled', true);
    tint.set_boolean('apps', true);
    const proc = await openSettings(['background']);
    // Enable
    await input.tap(Clutter.KEY_e, [Clutter.KEY_Alt_L]);
    await Scripting.sleep(500);
    await screenshot('flatpak-unreadable');
    const [, bytes] = GLib.file_get_contents(OVERRIDE);
    check(new TextDecoder().decode(bytes) === broken, 'an override file that can\'t be read is left alone');
    await stopSettings(proc);
    GLib.unlink(OVERRIDE);
    ['enabled', 'apps'].forEach(k => tint.reset(k));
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
    check(GLib.getenv('TURTLE_SETTINGS_PREFIX'), 'Turtle Settings is built');
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }
    // (no banners over the pages)
    Main.messageTray.bannerBlocked = true;

    const turtle = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const tint = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    const input = new Input();
    await testSliderScroll(input, turtle);
    await testOpacityWithoutBlur(input);
    await testLinksAndCards(input, turtle);
    await testFlatpakFile(input, tint);
    console.log('settingsInput test: all checks passed');
}
