// turtle-shell: looks at Turtle Settings' reorganized pages (Appearance and
// its Shell Appearance → Advanced hub, Desktop & Dock, Windows, Workspaces,
// Spotlight, Extensions, Mouse & Touchpad; .agents/skills/turtle-design/
// guides/settings.md). Settings built in the VM ($TURTLE_SETTINGS_PREFIX,
// TURTLE_SETTINGS_APP=1) runs in the headless shell, sharing its settings
// (GSETTINGS_BACKEND=keyfile). Each page is opened from the command line
// (the Windows and Workspaces pages' Advanced links open
// "background shell-advanced dimming|seam" the same way), its expanders
// opened with their mnemonics, scrolled, and photographed. Settings must
// print no GTK, Adwaita or GLib warnings, and settings changed in the shell
// must show up (rows hidden and shown).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-settings-pages-test';

const {check, waitFor, screenshot} = createTestHelpers('settingsPages test', {
    shotPrefix: 'spages',
    pollMs: 50,
});

const logs = [];

function startSettings(args, name) {
    const prefix = GLib.getenv('TURTLE_SETTINGS_PREFIX');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDERR_MERGE,
    });
    GLib.mkdir_with_parents(ROOT, 0o755);
    // (Settings' own warnings mustn't abort it; they are checked below)
    launcher.unsetenv('G_DEBUG');
    launcher.setenv('XDG_DATA_DIRS',
        `${prefix}/share:${GLib.getenv('XDG_DATA_DIRS') ?? '/usr/share'}`, true);
    launcher.setenv('GSETTINGS_SCHEMA_DIR',
        `${prefix}/share/glib-2.0/schemas:${GLib.getenv('GSETTINGS_SCHEMA_DIR') ?? ''}`, true);
    launcher.setenv('XDG_CURRENT_DESKTOP', 'GNOME', true);
    launcher.setenv('GTK_IM_MODULE', 'simple', true);
    launcher.setenv('FLATPAK_USER_DIR', `${ROOT}/flatpak`, true);
    const log = `${ROOT}/settings-${name ?? args.join('-')}.log`;
    try {
        Gio.File.new_for_path(log).delete(null);
    } catch {}
    logs.push(log);
    launcher.set_stdout_file_path(log);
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
        await Scripting.sleep(300);
    }

    async moveTo(x, y) {
        // A few moves first, or the first scrolls are lost.
        for (let i = 0; i < 4; i++) {
            this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + i, y + i);
            await Scripting.sleep(60); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(300);
    }

    async scroll(steps) {
        for (let i = 0; i < steps; i++) {
            this.pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
                Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
            await Scripting.sleep(40); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(500);
    }
}

async function stopSettings(proc) {
    proc.force_exit();
    await waitFor(() => !settingsWindow(), 'Settings to close');
    await Scripting.sleep(300);
}

/**
 * Opens a page, presses `mnemonics` (Alt+key, to open expanders) and takes
 * screenshots, scrolling down `scrolls` times between them.
 *
 * @param {Input} input
 * @param {string[]} args
 * @param {string} name
 * @param {object} [options]
 * @param {number[]} [options.mnemonics] keyvals pressed with Alt
 * @param {number} [options.scrolls] screenshots after the first
 * @param {Function} [options.before] run before the first screenshot
 */
async function photograph(input, args, name, {mnemonics = [], scrolls = 1, before = null} = {}) {
    const proc = startSettings(args, name);
    await waitFor(() => settingsWindow(), `Settings to open (${args.join(' ')})`, 20000);
    const win = settingsWindow();
    win.maximize();
    await Scripting.sleep(2500);
    await before?.();
    for (const keyval of mnemonics) {
        await input.tap(keyval, [Clutter.KEY_Alt_L]); // eslint-disable-line no-await-in-loop
        await Scripting.sleep(300); // eslint-disable-line no-await-in-loop
    }
    check(settingsWindow(), `Settings stayed open (${args.join(' ')})`);
    await screenshot(name);
    if (scrolls > 0) {
        const rect = win.get_frame_rect();
        // Over the page's empty margin, right of the sidebar (over a row,
        // scrolling would move its slider).
        await input.moveTo(rect.x + 330, rect.y + rect.height * 0.6);
        for (let i = 1; i <= scrolls; i++) {
            await input.scroll(6); // eslint-disable-line no-await-in-loop
            await screenshot(`${name}-${i}`); // eslint-disable-line no-await-in-loop
        }
    }
    await stopSettings(proc);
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
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }
    // (no banners over the pages)
    Main.messageTray.bannerBlocked = true;

    const turtle = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const tint = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    const blur = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.blur'});
    check(blur.get_int('dock-blur-radius') === 30 && Math.abs(blur.get_double('dock-border-opacity') - 0.2) < 1e-9 &&
        tint.get_int('overview-tone') === 14 && tint.get_int('seam-tone') === 14,
    'new defaults: blur radius 30 px, border 20 %, overview tone 14, seam tone 14');

    const input = new Input();

    // Clean any leftover Flatpak override from an earlier run in this VM.
    try {
        Gio.File.new_for_path(`${ROOT}/flatpak/overrides/global`).delete(null);
    } catch {}

    // Appearance: unified Color group (Wallpaper | GNOME | Custom swatches in
    // one row, conditional Custom Hue, 3-step illustrated Apply Color To
    // cards, conditional Intensity slider, conditional Flatpak Enable button +
    // restart dialog) and Shell Appearance.
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    tint.set_strv('extracted-seeds', ['#7f9a12', '#9fb3cf', '#8c6964', '#5c7c7b']);
    tint.set_string('color-source', 'wallpaper');
    tint.set_boolean('enabled', true);
    tint.set_boolean('apps', true);
    await photograph(input, ['background'], 'appearance', {
        scrolls: 2,
    });
    // Dark mode preview of the 3-step illustrations + Flatpak prompt.
    iface.set_string('color-scheme', 'prefer-dark');
    await photograph(input, ['background'], 'appearance-dark', {
        scrolls: 1,
    });
    iface.reset('color-scheme');
    // Accent Only hides Intensity & Flatpak Apps rows.
    tint.set_boolean('enabled', false);
    await photograph(input, ['background'], 'appearance-accent-only', {
        scrolls: 1,
    });
    // Custom Hue + Shell & Apps + clicking Enable (Alt+E) shows Flatpak restart dialog.
    tint.set_string('color-source', 'custom');
    tint.set_boolean('enabled', true);
    tint.set_boolean('apps', true);
    await photograph(input, ['background'], 'appearance-custom', {
        scrolls: 1,
    });
    await photograph(input, ['background'], 'appearance-flatpak-dialog', {
        mnemonics: [Clutter.KEY_e],
        scrolls: 0,
    });
    // Verify the Flatpak override file was written by clicking Enable.
    check(GLib.file_test(`${ROOT}/flatpak/overrides/global`, GLib.FileTest.EXISTS),
        'clicking Enable writes Flatpak global override');
    // GNOME preset + Shell only.
    tint.set_string('color-source', 'gnome');
    tint.set_boolean('enabled', true);
    tint.set_boolean('apps', false);
    await photograph(input, ['background'], 'appearance-gnome', {
        scrolls: 1,
    });
    tint.reset('color-source');
    tint.reset('enabled');
    tint.reset('apps');
    tint.reset('extracted-seeds');

    // Shell Appearance → Advanced: 5-row hub, plus each subpage.
    await photograph(input, ['background', 'shell-advanced'], 'advanced', {scrolls: 0});
    await photograph(input, ['background', 'shell-advanced', 'surfaces'], 'advanced-surfaces', {
        mnemonics: [Clutter.KEY_l, Clutter.KEY_b, Clutter.KEY_d],
        scrolls: 2,
    });
    await photograph(input, ['background', 'shell-advanced', 'tones'], 'advanced-tones', {scrolls: 0});
    // The Windows and Workspaces pages' links: straight to their subpage.
    // Wallpaper Tint shows Tone and Opacity instead of Darkness.
    turtle.set_string('dim-style', 'tint');
    await photograph(input, ['background', 'shell-advanced', 'dimming'], 'advanced-dimming', {scrolls: 0});
    turtle.reset('dim-style');
    tint.set_boolean('seam-tint', true);
    await photograph(input, ['background', 'shell-advanced', 'seam'], 'advanced-seam', {scrolls: 0});
    await photograph(input, ['background', 'shell-advanced', 'compat'], 'advanced-compat', {scrolls: 0});

    // Desktop & Dock: 2-row hub + Dock and Top Bar subpages.
    await photograph(input, ['turtle'], 'desktop-dock', {scrolls: 0});
    // Animation Duration hides with animations off.
    await photograph(input, ['turtle', 'dock'], 'dock', {
        scrolls: 1,
        before: async () => {
            iface.set_boolean('enable-animations', false);
            await Scripting.sleep(1500);
            await screenshot('dock-no-animations');
            iface.reset('enable-animations');
            await Scripting.sleep(1500);
        },
    });
    await photograph(input, ['turtle', 'top-bar'], 'top-bar', {scrolls: 0});

    // Windows: 6-row hub + each subpage.
    await photograph(input, ['windows'], 'windows', {scrolls: 0});
    // Background Windows: with Bring Forward and dimming on, Dimming Style and
    // its Advanced link show; with Click Through all three hide.
    turtle.set_string('background-click', 'bring-forward');
    turtle.set_boolean('dim-background-windows', true);
    await photograph(input, ['windows', 'background-windows'], 'windows-background', {
        scrolls: 1,
        before: async () => {
            await screenshot('windows-bring-forward');
            turtle.set_string('background-click', 'click-through');
            await Scripting.sleep(1500);
            await screenshot('windows-click-through');
            turtle.set_string('background-click', 'bring-forward');
            await Scripting.sleep(1500);
        },
    });
    turtle.reset('background-click');
    turtle.reset('dim-background-windows');
    await photograph(input, ['windows', 'dragging-files'], 'windows-dragging-files', {scrolls: 1});
    // Title Bar Buttons and Actions (stock keys): buttons on the left with
    // maximize hidden, and other title bar actions (toggle-shade, which
    // Mutter ignores, shows as None).
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    wm.set_string('button-layout', 'close,minimize,appmenu:');
    wm.set_string('action-middle-click-titlebar', 'lower');
    wm.set_string('action-right-click-titlebar', 'toggle-shade');
    await photograph(input, ['windows', 'title-bar'], 'windows-title-bar', {scrolls: 1});
    ['button-layout', 'action-middle-click-titlebar', 'action-right-click-titlebar']
        .forEach(k => wm.reset(k));
    // Minimize: Genie | Scale cards + Timing + Genie Shape directly on subpage.
    await photograph(input, ['windows', 'minimize'], 'windows-minimize', {scrolls: 1});
    // Picture-in-Picture: Snap To (dropdown) and On Hover (three cards).
    const pip = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.pip'});
    pip.set_string('snap-to', 'corners');
    pip.set_string('hover-action', 'ghost');
    await photograph(input, ['windows', 'picture-in-picture'], 'windows-pip', {scrolls: 2});
    pip.reset('snap-to');
    pip.reset('hover-action');
    await photograph(input, ['windows', 'tiling'], 'windows-tiling', {scrolls: 0});

    // Workspaces: 2-row hub + Switching (Motion + Seam) and App Switcher.
    await photograph(input, ['workspaces'], 'workspaces', {scrolls: 0});
    // Slide Wallpaper only shows with the Slide style.
    await photograph(input, ['workspaces', 'switching'], 'workspaces-switching', {
        scrolls: 1,
        before: async () => {
            turtle.set_string('workspace-switch-style', 'wipe');
            await Scripting.sleep(1500);
            await screenshot('workspaces-switching-wipe');
            turtle.reset('workspace-switch-style');
            await Scripting.sleep(1500);
        },
    });
    await photograph(input, ['workspaces', 'app-switcher'], 'workspaces-app-switcher', {scrolls: 0});
    tint.reset('seam-tint');

    // Spotlight: Keyboard Shortcut + Features (Search, App Grid, Clipboard History).
    await photograph(input, ['spotlight'], 'spotlight', {mnemonics: [Clutter.KEY_c], scrolls: 0});
    await photograph(input, ['spotlight', 'clipboard'], 'spotlight-clipboard', {scrolls: 0});
    await photograph(input, ['spotlight', 'search'], 'spotlight-search', {scrolls: 0});
    await photograph(input, ['spotlight', 'app-grid'], 'spotlight-app-grid', {scrolls: 0});
    await photograph(input, ['extensions'], 'extensions', {scrolls: 1});
    // Mouse & Touchpad: inline Mouse above General in single-device VM, plus
    // Touchpad subpage directly.
    await photograph(input, ['mouse'], 'mouse', {scrolls: 1});
    await photograph(input, ['mouse', 'touchpad'], 'touchpad', {scrolls: 1});

    // No GTK, Adwaita, Blueprint or GLib warnings from Settings.
    const bad = /(Gtk|Adwaita|Adw|GLib|GLib-GObject|Gdk|GLib-GIO|cc-[a-z-]+)-(WARNING|CRITICAL)|Gtk-WARNING|CRITICAL/;
    for (const path of logs) {
        const [ok, bytes] = GLib.file_get_contents(path);
        const text = ok ? new TextDecoder().decode(bytes) : '';
        const lines = text.split('\n').filter(l => bad.test(l) &&
            // (the VM has no NetworkManager or ModemManager)
            !/NetworkManager|ModemManager|nm-|libnm|polkit|colord|cups|wwan|bluetooth/i.test(l));
        check(lines.length === 0,
            `${GLib.path_get_basename(path)}: no warnings (${lines.slice(0, 3).join(' | ') || 'none'})`);
    }
}
