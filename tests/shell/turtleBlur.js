/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: blur behind the shell's surfaces (js/ui/turtle/blur.js,
// src/shell-blur-effect.c):
//  - the dock is blurred live (what is behind it, windows too), with rounded
//    corners, its hollow shadow and the background from the settings, and
//    its dash is no longer painted offscreen all the time (the blur would
//    stand still);
//  - when only part of the dock is repainted (a window under part of it
//    changed), the whole dock is repainted on the next frame, so the blur of
//    what changed reaches all of it and its own last drawing is never
//    blurred into it;
//  - settings apply live (blur off, background color);
//  - the overview's background is the blurred wallpaper, and the workspace
//    strip's thumbnails have no wallpaper;
//  - popovers (quick settings), notification banners and Spotlight are
//    blurred.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Blur from 'resource:///org/gnome/shell/ui/turtle/blur.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const APP_ID = 'org.turtle.BlurTestClient';
const CLIENT = `
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
const css = new Gtk.CssProvider();
css.load_from_string(
    'window.red { background: #ff0000; } window.blue { background: #0000ff; }');
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {
    for (const color of ['red', 'blue']) {
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        new Gtk.ApplicationWindow({application: app, title: 'Blur-' + color,
            default_width: 400, default_height: 300, decorated: false,
            css_classes: [color]}).present();
    }
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleBlur', {
    shotPrefix: 'tblur',
    pollMs: 10,
});

// Records the redraw clip of every paint of an actor.
const PaintProbe = GObject.registerClass(
class PaintProbe extends Clutter.Effect {
    _init() {
        super._init();
        this.paints = [];
    }

    vfunc_paint_node(node, paintContext) {
        const actor = this.get_actor();
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        const rect = new Mtk.Rectangle({
            x: Math.ceil(x), y: Math.ceil(y),
            width: Math.floor(width) - 1, height: Math.floor(height) - 1,
        });
        const clip = paintContext.get_redraw_clip();
        let covers = true;
        if (clip) {
            const uncovered = Mtk.Region.create_rectangle(rect);
            uncovered.subtract(clip);
            covers = uncovered.is_empty();
        }
        this.paints.push({covers, onStage: true});
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});

async function openClientWindows() {
    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-blur-test-client.js']);
    GLib.file_set_contents(scriptPath, CLIENT);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const client = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    const find = title => global.display.list_all_windows().find(w => w.get_title() === title);
    await waitFor(() => find('Blur-red') && find('Blur-blue') &&
        find('Blur-red').get_compositor_private()?.visible &&
        find('Blur-blue').get_compositor_private()?.visible,
    'test windows map', 10000);
    return {red: find('Blur-red'), blue: find('Blur-blue'), proc: client.get_subprocess()};
}

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

const colorStr = c => `rgb(${c.red}, ${c.green}, ${c.blue})`;

export async function run() {
    Scripting.disableHelperAutoExit();

    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
    }

    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    await Scripting.sleep(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), mon.x, mon.y + mon.height / 2);
    await Scripting.sleep(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        mon.x + mon.width / 2, mon.y + mon.height / 3);
    await settle();

    const blur = Blur.getManager();
    check(!!blur, 'the blur manager runs');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.blur'});

    // --- The dock ------------------------------------------------------------
    const dock = Main.dock;
    dock.hold('turtleBlur-test', true);
    await waitFor(() => dock.visible && dock.translation_y === 0, 'dock shown');
    const bg = dock.dash._background;
    const effect = bg.get_effect('turtle-blur');
    check(effect instanceof Shell.BlurEffect, 'the dock background has a blur effect');
    check(effect.mode === Shell.BlurMode.BACKGROUND && effect.enabled && effect.radius > 0,
        `the dock blurs what is behind it (radius ${effect.radius})`);
    check(effect.corner_radius > 0, `rounded like the dock (${effect.corner_radius})`);
    check(bg.has_style_class_name('turtle-blur-dock'), 'the dock gets the blur style');
    check(!!bg.get_effect('turtle-blur-shadow'), 'the dock has its hollow shadow');
    const volume = bg.get_paint_volume();
    check(volume && volume.get_height() > bg.height + 8,
        `the shadow is in the dock's paint volume (${volume?.get_height()} > ${bg.height})`);
    check(!(dock.dash.offscreen_redirect & Clutter.OffscreenRedirect.ALWAYS),
        'the dash is not painted offscreen all the time');

    const node = bg.get_theme_node();
    const expected = settings.get_double('dock-background-opacity');
    check(Math.abs(node.get_background_color().alpha / 255 - expected) < 0.02,
        `the dock background has the opacity from the settings (${expected})`);
    check(node.get_box_shadow() === null, 'the dock has no St box-shadow (drawn hollow)');

    // Live: windows under the dock show through.
    const {red, blue, proc} = await openClientWindows();
    try {
        const [bx, by] = bg.get_transformed_position();
        const [bw, bh] = bg.get_transformed_size();
        // Under the left half of the dock only.
        const area = {x: Math.round(bx - 100), y: Math.round(by - 120),
            width: Math.round(bw / 2 + 100), height: Math.round(mon.y + mon.height - (by - 120))};
        for (const w of [red, blue])
            w.move_resize_frame(false, area.x, area.y, area.width, area.height);
        dock.hold('turtleBlur-test', true);
        await waitFor(() => [red, blue].every(w => {
            const r = w.get_frame_rect();
            return r.x === area.x && r.width === area.width;
        }), 'test windows under the dock');
        await settle(300);
        // In the dock's top padding (no icon), over the windows.
        const sampleX = bx + bw / 4;
        const sampleY = by + 4;

        red.raise();
        await settle(200);
        await screenshot('dock-over-red');
        const overRed = await pickColor(sampleX, sampleY);
        blue.raise();
        await settle(200);
        await screenshot('dock-over-blue');
        const overBlue = await pickColor(sampleX, sampleY);
        console.log(`turtleBlur: dock over red ${colorStr(overRed)}, over blue ${colorStr(overBlue)}`);
        check(overRed.red > overRed.blue + 20 && overBlue.blue > overBlue.red + 20,
            'the dock shows the window behind it through its blur');

        // Part of the dock repainted -> all of it on the next frame.
        const probe = new PaintProbe();
        bg.add_effect_with_name('turtle-blur-test-probe', probe);
        await settle(200);
        probe.paints = [];
        for (let i = 0; i < 6; i++) {
            (i % 2 ? blue : red).raise();
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(150);
        }
        bg.remove_effect(probe);
        const onStage = probe.paints.filter(p => p.onStage);
        const partial = onStage.filter(p => !p.covers).length;
        console.log(`turtleBlur: ${onStage.length} dock paints, ${partial} partial: ` +
            `${onStage.map(p => (p.covers ? 'W' : 'p')).join('')}`);
        check(onStage.length > 0, 'the dock repaints while windows under it change');
        if (partial === 0) {
            console.log('turtleBlur: no partial repaints here (full stage redraws); ' +
                'skipping the partial repaint check');
        } else {
            const followed = onStage.every((p, i) => p.covers ||
                onStage.slice(i + 1, i + 3).some(q => q.covers));
            check(followed, 'every partial repaint of the dock is followed by a whole one');
        }

        // Settings apply live.
        settings.set_boolean('dock-blur', false);
        await waitFor(() => !effect.enabled, 'turning the dock blur off disables it');
        settings.set_boolean('dock-blur', true);
        await waitFor(() => effect.enabled, 'and on again');
        settings.set_string('dock-background-color', '#00ff00');
        settings.set_double('dock-background-opacity', 1.0);
        await waitFor(() => {
            const c = bg.get_theme_node().get_background_color();
            return c.green === 255 && c.red === 0 && c.alpha === 255;
        }, 'the dock background color follows the settings');
        await settle(200);
        await screenshot('dock-green');
        settings.reset('dock-background-color');
        settings.reset('dock-background-opacity');
        await settle(200);

        for (const w of [red, blue])
            w.minimize();
    } finally {
        proc.force_exit();
    }
    dock.hold('turtleBlur-test', false);
    await settle(300);

    // --- Overview ------------------------------------------------------------
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'overview shown');
    await settle(300);
    const overviewBg = Main.layoutManager.overviewGroup.get_child_at_index(0);
    check(overviewBg?.name === 'turtleOverviewBackground', 'the overview has the blurred wallpaper under it');
    const overviewBlur = overviewBg.get_first_child().get_effect('turtle-blur');
    check(overviewBlur?.enabled && overviewBlur.mode === Shell.BlurMode.ACTOR,
        'the overview wallpaper is blurred');
    const strip = findActor(Main.layoutManager.overviewGroup,
        a => a.has_style_class_name?.('turtle-workspace-strip'));
    check(!!strip, 'the overview shows a workspace strip');
    check(!findActor(strip, a => a instanceof Meta.BackgroundGroup),
        'the strip thumbnails have no wallpaper');
    await screenshot('overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'overview hidden');
    await settle(300);

    // --- Popovers, banners, Spotlight ----------------------------------------
    const quickSettings = Main.panel.statusArea.quickSettings;
    quickSettings.menu.open();
    await waitFor(() => quickSettings.menu.isOpen, 'quick settings open');
    await settle(300);
    const qsEffect = quickSettings.menu.box.get_effect('turtle-blur');
    check(qsEffect?.enabled && qsEffect.corner_radius > 0, 'quick settings are blurred, rounded');
    check(!(quickSettings.menu.actor.offscreen_redirect & Clutter.OffscreenRedirect.ALWAYS),
        'the popover is not painted offscreen all the time');
    await screenshot('quick-settings');
    quickSettings.menu.close();
    await settle(300);

    Main.notify('Turtle blur', 'A notification banner');
    await waitFor(() => Main.messageTray._banner?.mapped, 'banner shown', 5000);
    await settle(400);
    check(Main.messageTray._banner.get_effect('turtle-blur')?.enabled, 'banners are blurred');
    await screenshot('banner');

    if (Main.spotlight) {
        Main.spotlight.open();
        await waitFor(() => Main.spotlight.visible, 'Spotlight open');
        await settle(400);
        const box = Main.spotlight._box;
        check(box.get_effect('turtle-blur')?.enabled, 'Spotlight is blurred');
        check(!!box.get_effect('turtle-blur-shadow'), 'Spotlight has its hollow shadow');
        await screenshot('spotlight');
        Main.spotlight.close();
        await settle(300);
    }
}

function findActor(root, predicate) {
    if (predicate(root))
        return root;
    for (const child of root.get_children()) {
        const found = findActor(child, predicate);
        if (found)
            return found;
    }
    return null;
}
