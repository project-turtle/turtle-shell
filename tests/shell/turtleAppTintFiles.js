/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: app tinting reaches an open Files (Nautilus) window live
// (js/ui/turtle/appTint.js). Files ignores the portal reduced-motion pulse:
// its portal-backend helper library (libgxdp) ties GTK's reduced-motion to
// the saved GNOME setting on Wayland. So while Files runs, Turtle also flips
// the saved setting and back.
//  - Files opens with the tinted sidebar and view colors;
//  - a new hue reaches the open window live;
//  - turning app tinting off brings it back to stock, live;
//  - the user's reduced-motion setting is the same afterwards and no restore
//    file is left behind.
// Files runs with XDG_SESSION_TYPE=wayland, as in a session (libgxdp only
// binds the setting on Wayland), and the test needs GSETTINGS_BACKEND=keyfile
// so Files sees the shell's settings changes. VM only (needs Nautilus).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as AppTint from 'resource:///org/gnome/shell/ui/turtle/appTint.js';
import * as DynamicColors from 'resource:///org/gnome/shell/ui/turtle/dynamicColors.js';
import {
    buildAppPalette,
    hexFromArgb,
} from 'resource:///org/gnome/shell/ui/turtle/materialColor.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const FILES = 'org.gnome.Nautilus';
// libadwaita 1.10's stock light colors.
const STOCK_VIEW = '#ffffff';

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleAppTintFiles', {
    shotPrefix: 'tapptintfiles',
});

const hex = c => `#${[c.red, c.green, c.blue].map(v => v.toString(16).padStart(2, '0')).join('')}`;

function close(color, wanted, tolerance = 3) {
    const n = parseInt(wanted.slice(1), 16);
    return Math.abs(color.red - ((n >> 16) & 0xff)) <= tolerance &&
        Math.abs(color.green - ((n >> 8) & 0xff)) <= tolerance &&
        Math.abs(color.blue - (n & 0xff)) <= tolerance;
}

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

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

    const tint = AppTint.getManager();
    const colors = DynamicColors.getManager();
    check(!!tint && tint.active, 'app tinting runs');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const palette = () => buildAppPalette(colors.activeSeed, {intensity: settings.get_string('intensity')});
    const savedMotion = a11y.get_string('reduced-motion');

    let proc = null;
    try {
        settings.set_string('color-source', 'custom');
        settings.set_int('custom-hue', 30);
        await tint.flush();

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('XDG_SESSION_TYPE', 'wayland', true);
        launcher.setenv('GTK_A11Y', 'none', true);
        // Files' warnings must not kill it under the test's fatal warnings.
        launcher.setenv('G_DEBUG', '', true);
        proc = launcher.spawnv(['nautilus', '--new-window', '/']);

        const files = () => global.display.list_all_windows()
            .find(w => w.get_gtk_application_id() === FILES && w.get_compositor_private()?.visible);
        await waitFor(() => files(), 'Files opens', 20000);
        await waitFor(() => tint._filesRunning, 'app tinting sees Files running');
        if (Main.overview.visible) {
            Main.overview.hide();
            await waitFor(() => !Main.overview.visible, 'overview hides');
        }
        await settle(1500);

        const sample = async () => {
            const r = files().get_frame_rect();
            return {
                sidebar: await pickColor(r.x + 30, r.y + r.height - 40),
                view: await pickColor(r.x + r.width - 30, r.y + r.height - 40),
            };
        };
        const shows = (c, p) => close(c.sidebar, hexFromArgb(p.light['sidebar-bg-color'])) &&
            close(c.view, hexFromArgb(p.light['view-bg-color']));
        const str = c => `sidebar ${hex(c.sidebar)}, view ${hex(c.view)}`;

        let p = palette();
        let c = await sample();
        await screenshot('hue30');
        check(shows(c, p), `Files opens tinted: sidebar ${hexFromArgb(p.light['sidebar-bg-color'])}, ` +
            `view ${hexFromArgb(p.light['view-bg-color'])} (${str(c)})`);

        // A new hue reaches the open window.
        settings.set_int('custom-hue', 200);
        await tint.flush();
        p = palette();
        const t0 = GLib.get_monotonic_time();
        let ok = false;
        for (let i = 0; i < 20 && !ok; i++) {
            await settle(100); // eslint-disable-line no-await-in-loop
            c = await sample(); // eslint-disable-line no-await-in-loop
            ok = shows(c, p);
        }
        console.log(`turtleAppTintFiles: live update seen ${((GLib.get_monotonic_time() - t0) / 1000).toFixed(0)} ms after the flip`);
        await screenshot('hue200');
        check(ok, `open Files updates live: sidebar ${hexFromArgb(p.light['sidebar-bg-color'])}, ` +
            `view ${hexFromArgb(p.light['view-bg-color'])} (${str(c)})`);

        // Off: back to stock, live.
        settings.set_boolean('apps', false);
        await tint.flush();
        ok = false;
        for (let i = 0; i < 20 && !ok; i++) {
            await settle(100); // eslint-disable-line no-await-in-loop
            c = await sample(); // eslint-disable-line no-await-in-loop
            ok = close(c.view, STOCK_VIEW);
        }
        await screenshot('off');
        check(ok, `off: open Files back to stock (${str(c)})`);

        check(a11y.get_string('reduced-motion') === savedMotion,
            `the user's reduced-motion setting is unchanged (${a11y.get_string('reduced-motion')})`);
        check(!GLib.file_test(AppTint.reducedMotionRestorePath(), GLib.FileTest.EXISTS),
            'no restore file left behind');
    } finally {
        proc?.force_exit();
        for (const key of ['apps', 'color-source', 'custom-hue'])
            settings.reset(key);
        await tint.flush();
    }
}
