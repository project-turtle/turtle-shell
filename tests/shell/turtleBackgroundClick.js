/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: Bring Forward: clicking a background window only brings it
// to the front (js/ui/turtle/backgroundClick.js, src/shell-background-click.c).
//
// A GTK4 client with two windows prints every button, scroll, motion and
// crossing event it gets. With the virtual pointer the test checks, for each
// `background-click` mode, that a left click on the unfocused window only
// activates it (the app sees nothing) or goes in, and that scrolling, right
// clicks and press-and-drag always reach the app. It also checks which
// windows Dim Background Windows darkens, and how (dim-style 'darken' with
// dim-darkness, 'tint' with dim-tone and dim-opacity, dim-blur); that the
// dim fades with the overview's progress;
// that windows on another workspace slide in already dimmed; and that a
// companion window (companion-apps, such as the Files preview) leaves the
// window it was opened from undimmed and clickable.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import * as DynamicColors from 'resource:///org/gnome/shell/ui/turtle/dynamicColors.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

const colorStr = c => `rgb(${c.red}, ${c.green}, ${c.blue})`;

const TITLES = ['BgClick-A', 'BgClick-B'];
const COMPANION = 'BgClick-Companion';
const PIP = 'Picture-in-Picture';
const COMPANION_APP = 'org.gnome.NautilusPreviewer';
const WIDTH = 400;
const HEIGHT = 300;

const CLIENT = `
import Gdk from 'gi://Gdk?version=4.0';
import 'gi://GdkWayland?version=4.0'; // for set_application_id()
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
const css = new Gtk.CssProvider();
css.load_from_string('window.a { background: #3060c0; } window.b { background: #30a050; } ' +
    'window.companion { background: #d08030; } ' +
    '.mark { background: #ffffff; }');
const out = s => print(s);
const app = new Gtk.Application({application_id: 'org.turtle.BackgroundClickTestClient'});
app.connect('activate', () => {
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    const windows = {};
    const watch = (win, title) => {
        const legacy = new Gtk.EventControllerLegacy();
        legacy.connect('event', (_c, event) => {
            const type = event.get_event_type();
            const [, x, y] = event.get_position();
            const pos = Math.round(x) + ' ' + Math.round(y);
            if (type === Gdk.EventType.BUTTON_PRESS)
                out('press ' + title + ' ' + event.get_button() + ' ' + pos);
            else if (type === Gdk.EventType.BUTTON_RELEASE)
                out('release ' + title + ' ' + event.get_button() + ' ' + pos);
            else if (type === Gdk.EventType.SCROLL)
                out('scroll ' + title);
            else if (type === Gdk.EventType.MOTION_NOTIFY)
                out('motion ' + title + ' ' + pos);
            else if (type === Gdk.EventType.ENTER_NOTIFY)
                out('enter ' + title);
            else if (type === Gdk.EventType.LEAVE_NOTIFY)
                out('leave ' + title);
            return false;
        });
        win.add_controller(legacy);
    };
    // Commands: 'companion' opens a window like the Files preview (its app ID,
    // a child of A), 'orphan' takes its parent away, 'close' closes it.
    const commands = {
        companion() {
            const win = new Gtk.Window({title: '${COMPANION}', transient_for: windows.a,
                default_width: 200, default_height: 150, decorated: false,
                resizable: false, css_classes: ['companion']});
            watch(win, '${COMPANION}');
            win.connect_after('map', () =>
                win.get_surface().set_application_id('${COMPANION_APP}'));
            win.present();
            windows.companion = win;
        },
        orphan: () => windows.companion.set_transient_for(null),
        // 'pip' opens a picture-in-picture window, 'closepip' closes it.
        pip() {
            const win = new Gtk.Window({title: '${PIP}', decorated: false, resizable: false,
                default_width: 160, default_height: 100, css_classes: ['companion']});
            watch(win, '${PIP}');
            win.present();
            windows.pip = win;
        },
        closepip: () => windows.pip.close(),
        close: () => windows.companion.close(),
    };
    const stdin = new Gio.DataInputStream({
        base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    const read = () => stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        const [line] = s.read_line_finish_utf8(res);
        if (line === null)
            return;
        try {
            commands[line]();
        } catch (e) {
            out('error ' + line + ': ' + e.message);
        }
        read();
    });
    read();
    for (const [title, cls] of [['${TITLES[0]}', 'a'], ['${TITLES[1]}', 'b']]) {
        const win = new Gtk.ApplicationWindow({application: app, title,
            default_width: ${WIDTH}, default_height: ${HEIGHT}, decorated: false,
            resizable: false, css_classes: [cls]});
        // A white square near A's top left corner, for seeing blur.
        if (cls === 'a') {
            win.set_child(new Gtk.Box({css_classes: ['mark'], width_request: 40, height_request: 40,
                halign: Gtk.Align.START, valign: Gtk.Align.START, margin_start: 40, margin_top: 40}));
        }
        watch(win, title);
        windows[cls] = win;
        win.present();
    }
    out('ready');
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleBackgroundClick', {
    shotPrefix: 'tbgclick',
});

const now = () => GLib.get_monotonic_time();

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

    check(Shell.util_get_background_click_hook_state() === 'active',
        `the hook wraps Mutter's event filter (${Shell.util_get_background_click_hook_state()})`);
    check(!!Main.backgroundClick, 'the feature runs');

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const KEYS = ['background-click', 'dim-background-windows', 'dim-darkness',
        'dim-style', 'dim-tone', 'dim-opacity', 'dim-blur', 'drag-without-bringing-forward',
        'companion-apps'];
    const bc = () => Main.backgroundClick;
    const setMode = async mode => {
        settings.set_string(KEYS[0], mode);
        await waitFor(() => bc().mode === mode, `mode ${mode}`);
    };
    const setDim = async on => {
        settings.set_boolean(KEYS[1], on);
        await waitFor(() => bc().dimming === on, `dim ${on ? 'on' : 'off'}`);
    };
    check(settings.get_string(KEYS[0]) === 'click-through' && !settings.get_boolean(KEYS[1]),
        'Click Through, no dimming by default');
    check(settings.get_double(KEYS[2]) === 0.15, 'dimming: 15 % darker by default');
    check(settings.get_string('dim-style') === 'darken' && settings.get_int('dim-tone') === 14 &&
        Math.abs(settings.get_double('dim-opacity') - 0.25) < 1e-9 && !settings.get_boolean('dim-blur'),
    'dimming: Darken style (tint tone 14 at 25 %) and no blur by default');
    const schema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.shell.turtle', true);
    check(!schema.has_key('dim-transparency') && !schema.has_key('dim-background-blur') &&
        !schema.has_key('dim-tint') && !schema.has_key('dim-tint-color'),
    'dimming: no transparency, blur behind, or old tint settings');

    // This test checks a press that focuses at once; Drag Without Bringing
    // Forward (on by default, covered by turtleBackgroundDrag) defers that.
    settings.set_boolean('drag-without-bringing-forward', false);
    await waitFor(() => !bc().dragWithoutBringingForward, 'Drag Without Bringing Forward is off');

    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    await Scripting.sleep(50);
    const moveTo = (x, y) => pointer.notify_absolute_motion(now(), x, y);
    moveTo(mon.x + mon.width / 2, mon.y + mon.height / 2);
    await settle();

    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-background-click-client.js']);
    GLib.file_set_contents(scriptPath, CLIENT);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('GSK_RENDERER', 'cairo', true);
    launcher.setenv('GTK_A11Y', 'none', true);
    const client = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    const proc = client.get_subprocess();

    const command = line => proc.get_stdin_pipe().write_all(`${line}\n`, null);

    const lines = [];
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const read = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line = null;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch {}
        if (line === null)
            return;
        console.log(`turtleBackgroundClick client: ${line}`);
        lines.push(line);
        read();
    });
    read();

    try {
        const find = title => global.display.list_all_windows().find(w => w.get_title() === title);
        await waitFor(() => lines.includes('ready') &&
            TITLES.every(t => find(t)?.get_compositor_private()?.visible),
        'both test windows map', 15000);
        const [a, b] = TITLES.map(find);
        const name = w => w.get_title();

        // Side by side, not touching.
        const top = mon.y + Math.round((mon.height - HEIGHT) / 2);
        const left = mon.x + Math.round((mon.width - 2 * WIDTH - 40) / 2);
        const place = async (w, x, y) => {
            w.move_frame(false, x, y);
            await waitFor(() => w.get_frame_rect().x === x && w.get_frame_rect().y === y,
                `${name(w)} moves to ${x},${y}`);
        };
        await place(a, left, top);
        await place(b, left + WIDTH + 40, top);
        // The overview comes back when the first windows map (user mode).
        if (Main.overview.visible) {
            Main.overview.hide();
            await waitFor(() => !Main.overview.visible, 'overview hides');
        }
        await waitFor(() => Main.modalCount === 0, 'no shell grab');

        const center = w => {
            const r = w.get_frame_rect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        };
        const eventsSince = mark => lines.slice(mark);
        const pressesSince = (mark, w, button = 1) => eventsSince(mark)
            .filter(l => l.startsWith(`press ${name(w)} ${button} `));
        const releasesSince = (mark, w, button = 1) => eventsSince(mark)
            .filter(l => l.startsWith(`release ${name(w)} ${button} `));

        // Clicks a window at (x, y) (default: its center); returns the line
        // mark before the click.
        const click = async (w, {button = Clutter.BUTTON_PRIMARY, at = null} = {}) => {
            const [x, y] = at ?? center(w);
            moveTo(x, y);
            await settle(80);
            const mark = lines.length;
            pointer.notify_button(now(), button, Clutter.ButtonState.PRESSED);
            await Scripting.sleep(30);
            pointer.notify_button(now(), button, Clutter.ButtonState.RELEASED);
            await settle(250);
            return mark;
        };
        const focus = async w => {
            w.activate(global.display.get_last_user_time());
            await waitFor(() => global.display.focus_window === w, `${name(w)} has the focus`);
            await settle(100);
        };
        const isAbove = (upper, lower) =>
            global.display.sort_windows_by_stacking([upper, lower])[1] === upper;
        const DIM = 'turtle-background-dim';
        const dimmed = w => bc().dimmedWindows().includes(w);
        const hasDimEffect = w => !!w.get_compositor_private().get_effect(DIM);
        const dimState = () => `dimmed: ${bc().dimmedWindows().map(name).join(', ') || 'none'}`;

        // 1. Default: the click goes in.
        await focus(a);
        let mark = await click(b);
        await waitFor(() => pressesSince(mark, b).length === 1, 'click-through: B gets the click');
        check(global.display.focus_window === b, 'click-through: B has the focus');
        check(releasesSince(mark, b).length === 1, 'click-through: B gets the release');

        // Dim Until Clicked does nothing while the feature is off.
        await setDim(false);
        settings.set_boolean(KEYS[1], true);
        await settle(150);
        check(!bc().dimming && bc().dimmedWindows().length === 0,
            `dim: nothing is dimmed while the feature is off (${dimState()})`);

        // 2. Bring Forward, on every background window.
        await setMode('bring-forward');
        await focus(a);
        check(isAbove(a, b), 'A is above B');
        await waitFor(() => dimmed(b) && !dimmed(a), `dim: B (unfocused) is dimmed, A isn't (${dimState()})`);
        check(hasDimEffect(b) && !hasDimEffect(a), 'dim: only B carries the dim effect');
        await settle(300);
        await screenshot('dim-b');
        mark = await click(b);
        check(global.display.focus_window === b, 'bring-forward: the click focuses B');
        check(isAbove(b, a), 'bring-forward: the click raises B');
        check(pressesSince(mark, b).length === 0 && releasesSince(mark, b).length === 0,
            `bring-forward: B gets neither press nor release (${eventsSince(mark).join('; ')})`);
        await waitFor(() => dimmed(a) && !dimmed(b), `dim: now A is dimmed, B isn't (${dimState()})`);
        await waitFor(() => !hasDimEffect(b), 'dim: the effect leaves B once it fades out');
        await screenshot('bring-forward-raised');

        // The overview never shows dimmed windows: the dim fades out 1:1
        // as it opens, and back in as it closes.
        await settle(300);
        check(bc().dimLevel(a) === 1, `dim: A is fully dimmed (${bc().dimLevel(a)})`);
        const overviewLevels = [];
        const sampleLevels = () => {
            const adjustment = Main.overview._overview.controls._stateAdjustment;
            const id = adjustment.connect('notify::value', () =>
                overviewLevels.push([Math.clamp(adjustment.value, 0, 1), bc().dimLevel(a)]));
            return () => adjustment.disconnect(id);
        };
        const followsOverview = what => {
            const inBetween = overviewLevels.filter(([p]) => p > 0.1 && p < 0.9);
            const off = overviewLevels.filter(([p, level]) => Math.abs(level - (1 - p)) > 0.02);
            check(inBetween.length > 0 && off.length === 0,
                `dim: A's dim follows the overview 1:1 as it ${what} (${inBetween.length} steps in ` +
                `between; off: ${off.slice(0, 3).map(([p, l]) => `${p.toFixed(2)}->${l.toFixed(2)}`).join(' ')})`);
            overviewLevels.length = 0;
        };
        let stopSampling = sampleLevels();
        Main.overview.show();
        await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress,
            'overview shows');
        stopSampling();
        followsOverview('opens');
        check(bc().dimLevel(a) === 0 && !a.get_compositor_private().get_effect(DIM).enabled,
            `dim: nothing shows dimmed in the overview (A ${bc().dimLevel(a)})`);
        stopSampling = sampleLevels();
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
        stopSampling();
        followsOverview('closes');
        await waitFor(() => Main.modalCount === 0, 'no shell grab after the overview');
        await waitFor(() => dimmed(a) && !dimmed(b) && bc().dimLevel(a) === 1,
            `dim: A is dimmed again after the overview (${dimState()})`);

        // Another workspace: A and B are parked, B keeps its dim, so the
        // switch back slides it in dimmed; A gets the focus back.
        const vws = Main.virtualWorkspaces;
        if (vws) {
            const monitor = a.get_monitor();
            const home = vws.getActive(monitor);
            vws.switchMonitor(monitor, home + 1, {animate: false});
            await waitFor(() => !vws.isWindowShown(a) && !vws.isWindowShown(b),
                'switch away: A and B are parked');
            await settle(100);
            check(dimmed(a) && !dimmed(b) && bc().dimLevel(a) === 1,
                `switch away: parked A keeps its dim, B (the one focused there) stays clear (${dimState()})`);
            const parkedLevels = [];
            const onProgress = () => parkedLevels.push([bc().dimLevel(a), bc().dimLevel(b)]);
            vws.connectObject('progress', onProgress, sampleLevels);
            vws.switchMonitor(monitor, home);
            await waitFor(() => !vws.isSwitching(monitor) && vws.isWindowShown(a),
                'switch back: A and B are shown');
            vws.disconnectObject(sampleLevels);
            check(parkedLevels.length > 0 && parkedLevels.every(([la, lb]) => la === 1 && lb === 0),
                `switch back: A slides in dimmed, B clear, all the way (${parkedLevels.length} steps; ` +
                `${parkedLevels.slice(0, 3).map(l => l.join('/')).join(' ')})`);
            await waitFor(() => global.display.focus_window === b, 'switch back: B has the focus');
            check(dimmed(a) && !dimmed(b) && bc().dimLevel(a) === 1,
                `switch back: A is still dimmed, never faded in (${dimState()})`);
        }

        // Turning dimming off clears it.
        await setDim(false);
        await waitFor(() => bc().dimmedWindows().length === 0 && !hasDimEffect(a),
            `dim off: nothing is dimmed (${dimState()})`);
        const [acx, acy] = center(a);
        const undimmedColor = await pickColor(acx, acy);
        await setDim(true);
        await waitFor(() => dimmed(a), `dim on again: A is dimmed (${dimState()})`);

        // How it looks: darker by dim-darkness.
        const ratio = (c, base) => (c.red + c.green + c.blue) / Math.max(1, base.red + base.green + base.blue);
        await settle(400);
        let color = await pickColor(acx, acy);
        check(Math.abs(ratio(color, undimmedColor) - 0.85) < 0.04,
            `dim look: A is 15 % darker (${colorStr(color)} vs ${colorStr(undimmedColor)})`);
        settings.set_double('dim-darkness', 0.5);
        await settle(150);
        color = await pickColor(acx, acy);
        check(Math.abs(ratio(color, undimmedColor) - 0.5) < 0.04,
            `dim look: dim-darkness 0.5 makes it half as bright (${colorStr(color)})`);
        settings.set_double('dim-darkness', 0);

        // Wallpaper Tint: blended toward the wallpaper palette's color at
        // dim-tone by dim-opacity; dim-darkness no longer counts. Works with
        // shell tinting off too.
        const tintSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
        tintSettings.set_boolean('enabled', false);
        settings.set_double('dim-darkness', 0.5);
        settings.set_string('dim-style', 'tint');
        settings.set_double('dim-opacity', 1);
        await settle(150);
        const toneRgb = tone => {
            const argb = DynamicColors.enable().toneColor(tone);
            return {red: (argb >> 16) & 0xff, green: (argb >> 8) & 0xff, blue: argb & 0xff};
        };
        const near = (c, want, tolerance = 4) => ['red', 'green', 'blue'].every(k =>
            Math.abs(c[k] - want[k]) <= tolerance);
        let want = toneRgb(14);
        color = await pickColor(acx, acy);
        check(near(color, want),
            `dim look: Wallpaper Tint at 100 % turns A the wallpaper color at tone 14, ` +
            `dim-darkness ignored, shell tinting off (${colorStr(color)} vs ${colorStr(want)})`);
        settings.set_int('dim-tone', 30);
        await settle(150);
        want = toneRgb(30);
        color = await pickColor(acx, acy);
        check(near(color, want) && colorStr(want) !== colorStr(toneRgb(14)),
            `dim look: dim-tone 30 is lighter, live (${colorStr(color)} vs ${colorStr(want)})`);
        settings.set_double('dim-opacity', 0.5);
        await settle(150);
        color = await pickColor(acx, acy);
        const half = Object.fromEntries(['red', 'green', 'blue'].map(k =>
            [k, (undimmedColor[k] + want[k]) / 2]));
        check(near(color, half),
            `dim look: dim-opacity 0.5 mixes half of it in (${colorStr(color)} vs ${colorStr(half)})`);
        await screenshot('dim-tinted');
        // Back to Darken: the tint is gone, dim-darkness counts again.
        settings.set_string('dim-style', 'darken');
        await settle(150);
        color = await pickColor(acx, acy);
        check(Math.abs(ratio(color, undimmedColor) - 0.5) < 0.04,
            `dim look: Darken again uses dim-darkness only (${colorStr(color)})`);
        settings.set_double('dim-darkness', 0);
        settings.reset('dim-style');
        settings.reset('dim-tone');
        settings.reset('dim-opacity');
        tintSettings.reset('enabled');

        // Blur: the white square in A spreads over what is just beside it
        // (a blurred window stays inside its own bounds).
        const BLUR = 'turtle-background-dim-blur';
        const frame = a.get_frame_rect();
        const edge = [frame.x + 81, frame.y + 60];
        const distance = c => ['red', 'green', 'blue'].reduce((sum, k) =>
            sum + Math.abs(c[k] - undimmedColor[k]), 0);
        await settle(150);
        const sharp = await pickColor(...edge);
        check(!a.get_compositor_private().get_effect(BLUR), 'dim look: no blur effect without dim-blur');
        settings.set_boolean('dim-blur', true);
        await settle(150);
        const blurEffect = a.get_compositor_private().get_effect(BLUR);
        check(blurEffect?.radius === 4 * St.ThemeContext.get_for_stage(global.stage).scale_factor,
            `dim look: dim-blur adds a 4 px blur effect (${blurEffect?.radius})`);
        const blurred = await pickColor(...edge);
        color = await pickColor(acx, acy);
        check(distance(sharp) <= 6 && distance(blurred) > 20,
            `dim look: dim-blur blurs A (beside its white square ${colorStr(sharp)} -> ` +
            `${colorStr(blurred)}, A ${colorStr(undimmedColor)})`);
        check(distance(color) <= 6, `dim look: A's middle stays its color under blur (${colorStr(color)})`);
        await screenshot('dim-blurred');
        settings.reset('dim-blur');
        await settle(150);
        check(!a.get_compositor_private().get_effect(BLUR), 'dim look: dim-blur off removes the blur effect');

        // A screenshot of just this window shows it undimmed, and leaves it
        // dimmed.
        {
            const {captureUndimmed} = await import('resource:///org/gnome/shell/ui/turtle/backgroundClick.js');
            const actor = a.get_compositor_private();
            const dim = actor.get_effects().filter(e => e.name?.startsWith('turtle-background-dim'));
            check(dim.length > 0 && dim.every(e => e.enabled), 'screenshot: A has its dimming');
            let during = null;
            const paint = actor.paint_to_content;
            actor.paint_to_content = rect => {
                during = dim.map(e => e.enabled);
                return paint.call(actor, rect);
            };
            const content = captureUndimmed(actor);
            delete actor.paint_to_content;
            check(content && during.every(e => !e), 'screenshot: A is captured undimmed');
            check(dim.every(e => e.enabled), 'screenshot: A is dimmed again after');
        }

        settings.reset('dim-darkness');
        await settle(150);

        mark = await click(b);
        await waitFor(() => pressesSince(mark, b).length === 1,
            'bring-forward: the second click goes into B');
        check(releasesSince(mark, b).length === 1, 'bring-forward: B gets the second release');

        // Scrolling an unfocused window still reaches it.
        await focus(a);
        moveTo(...center(b));
        await settle(80);
        mark = lines.length;
        pointer.notify_discrete_scroll(now(), Clutter.ScrollDirection.DOWN,
            Clutter.ScrollSource.WHEEL);
        await waitFor(() => eventsSince(mark).includes(`scroll ${name(b)}`),
            'bring-forward: B gets the scroll while unfocused');
        check(global.display.focus_window === a, 'bring-forward: scrolling leaves the focus alone');

        // A right click goes in (and focuses, as usual).
        mark = await click(b, {button: Clutter.BUTTON_SECONDARY});
        await waitFor(() => pressesSince(mark, b, 3).length === 1,
            'bring-forward: B gets a right click while unfocused');
        check(global.display.focus_window === b, 'bring-forward: the right click focuses B');

        // Press-and-drag: the app gets the press where it happened, then the
        // drag.
        await focus(a);
        const [bx, by] = center(b);
        moveTo(bx, by);
        await settle(80);
        mark = lines.length;
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await settle(100);
        check(global.display.focus_window === b, 'drag: the press focuses B');
        check(pressesSince(mark, b).length === 0, 'drag: the press is held while still');
        moveTo(bx + 3, by);
        await settle(80);
        check(pressesSince(mark, b).length === 0, 'drag: still held within the drag threshold');
        for (let dx = 6; dx <= 60; dx += 6) {
            moveTo(bx + dx, by);
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(15);
        }
        await waitFor(() => pressesSince(mark, b).length === 1,
            'drag: B gets the press once the pointer moves on');
        const r = b.get_frame_rect();
        const [, , , px, py] = pressesSince(mark, b)[0].split(' ').map(Number);
        check(Math.abs(px - (bx - r.x)) <= 1 && Math.abs(py - (by - r.y)) <= 1,
            `drag: the press is where the button went down (${px},${py} vs ` +
            `${bx - r.x},${by - r.y})`);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await waitFor(() => releasesSince(mark, b).length === 1, 'drag: B gets the release');
        moveTo(bx, by);
        await settle();

        // A clicked picture-in-picture window has the focus until the pointer
        // leaves it: the window used before it stays as it is.
        await setDim(true);
        await focus(a);
        command('pip');
        await waitFor(() => Main.pip.isPip(find(PIP)), 'the PiP opens');
        const pip = find(PIP);
        await place(pip, left + 180, top + 100);
        await waitFor(() => dimmed(b) && !dimmed(a), `PiP: B is dimmed, A isn't (${dimState()})`);
        mark = await click(pip);
        await settle(300);
        check(pressesSince(mark, pip).length === 1 && global.display.focus_window === pip,
            'PiP: a click goes into it and focuses it');
        check(dimmed(b) && !dimmed(a), `PiP: A still isn't dimmed (${dimState()})`);
        mark = await click(a, {at: [left + 90, top + 200]});
        check(pressesSince(mark, a).length === 1 && global.display.focus_window === a,
            `PiP: the next click goes right into A (${eventsSince(mark).join('; ')})`);
        command('closepip');
        await waitFor(() => !find(PIP), 'the PiP closes');

        // 3. A companion over A, opened from it (the Files preview).
        await focus(a);
        command('companion');
        await waitFor(() => find(COMPANION)?.get_compositor_private()?.visible, 'the companion maps');
        const companion = find(COMPANION);
        await waitFor(() => companion.get_wm_class() === COMPANION_APP, 'the companion has its app ID');
        check(companion.get_transient_for() === a,
            `companion: a child of A with the Files preview's app ID ` +
            `(${companion.get_transient_for()?.get_title()})`);
        await place(companion, left + 180, top + 100);
        const besideCompanion = [left + 90, top + 200];
        await focus(companion);
        await waitFor(() => dimmed(b) && !dimmed(a) && !dimmed(companion),
            `companion: with the focus on it, A isn't dimmed, B still is (${dimState()})`);
        await settle(300);
        await screenshot('companion');
        mark = await click(a, {at: besideCompanion});
        check(pressesSince(mark, a).length === 1 && global.display.focus_window === a,
            `companion: a click goes right into A (${eventsSince(mark).join('; ')})`);
        check(isAbove(companion, a) && !dimmed(companion) && !dimmed(a),
            `companion: with the focus on A, the companion above it isn't dimmed (${dimState()})`);
        mark = await click(companion);
        check(pressesSince(mark, companion).length === 1 && global.display.focus_window === companion,
            `companion: a click goes right into the companion (${eventsSince(mark).join('; ')})`);
        await focus(b);
        await waitFor(() => dimmed(a) && dimmed(companion) && !dimmed(b),
            `companion: with the focus on B, both A and the companion are dimmed (${dimState()})`);
        mark = await click(a, {at: besideCompanion});
        check(pressesSince(mark, a).length === 0 && global.display.focus_window === a,
            `companion: then a click only brings A forward (${eventsSince(mark).join('; ')})`);

        // It covers nothing.
        await setMode('when-covered');
        await focus(companion);
        await settle(150);
        check(bc().dimmedWindows().length === 0,
            `companion: when-covered, A under it isn't dimmed (${dimState()})`);
        mark = await click(a, {at: besideCompanion});
        check(pressesSince(mark, a).length === 1, 'companion: when-covered, a click goes right into A');
        // Not a companion: an ordinary window over A.
        await focus(companion);
        settings.set_strv('companion-apps', []);
        await waitFor(() => dimmed(a), `companion-apps empty: A is covered and dimmed (${dimState()})`);
        await setMode('bring-forward');
        await waitFor(() => dimmed(a) && dimmed(b),
            `companion-apps empty: bring-forward dims A and B (${dimState()})`);
        settings.reset('companion-apps');
        await waitFor(() => !dimmed(a) && dimmed(b), `companion-apps back: A is clear (${dimState()})`);

        // Without a parent it goes by the last window used.
        command('orphan');
        await waitFor(() => !companion.get_transient_for(), 'the companion has no parent');
        await click(a, {at: besideCompanion});
        await click(b);
        check(global.display.focus_window === b, 'B was used last');
        await focus(companion);
        await waitFor(() => dimmed(a) && !dimmed(b) && !dimmed(companion),
            `companion without a parent: B, used last, isn't dimmed (${dimState()})`);
        command('close');
        await waitFor(() => !find(COMPANION), 'the companion closes');

        // 4. Only when covered.
        await setMode('when-covered');
        await focus(a);
        await settle(150);
        check(bc().dimmedWindows().length === 0,
            `if-covered dim: side by side, nothing is dimmed (${dimState()})`);
        mark = await click(b);
        await waitFor(() => pressesSince(mark, b).length === 1,
            'if-covered: side by side, the click goes into B');
        check(global.display.focus_window === b, 'if-covered: B has the focus');

        // A overlaps B by a few pixels.
        await place(b, left + WIDTH - 10, top + 40);
        await focus(a);
        check(isAbove(a, b), 'A is above B, overlapping it');
        await waitFor(() => dimmed(b) && !dimmed(a),
            `if-covered dim: the covered B is dimmed (${dimState()})`);
        await settle(300);
        await screenshot('dim-covered-b');
        mark = await click(b, {at: [left + WIDTH + 100, top + 40 + HEIGHT / 2]});
        check(global.display.focus_window === b, 'if-covered: the click focuses the covered B');
        check(isAbove(b, a), 'if-covered: the click raises B');
        check(pressesSince(mark, b).length === 0,
            `if-covered: the covered B doesn't get the click (${eventsSince(mark).join('; ')})`);
        await screenshot('if-covered-raised');

        // Now A is the covered one.
        mark = await click(a, {at: [left + 100, top + HEIGHT / 2]});
        check(global.display.focus_window === a, 'if-covered: the click focuses A');
        check(pressesSince(mark, a).length === 0, "if-covered: the covered A doesn't get the click");

        // 5. Back to the default: a covered window clicks through.
        await setMode('click-through');
        await waitFor(() => bc().dimmedWindows().length === 0,
            `feature off: nothing is dimmed (${dimState()})`);
        mark = await click(b, {at: [left + WIDTH + 100, top + 40 + HEIGHT / 2]});
        await waitFor(() => pressesSince(mark, b).length === 1,
            'click-through again: the covered B gets the click');
        check(global.display.focus_window === b, 'click-through again: B has the focus');
    } finally {
        KEYS.forEach(k => settings.reset(k));
        proc.force_exit();
    }
}
