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
//  - moving (the dock sliding, a popover growing in), a surface keeps the
//    blur it had instead of blurring what is behind it each frame, and is
//    blurred again once still;
//  - the dock's icons have no tile behind them;
//  - settings apply live (blur off, background color);
//  - the overview's background is the blurred wallpaper (a striped one is
//    mixed with blur, sharp without), drawn whole on every monitor, and the
//    workspace strip's thumbnails have no wallpaper;
//  - popovers (quick settings, the calendar), notification banners and
//    Spotlight are blurred and look like the dock (background, border,
//    hollow shadow), and the controls in them are translucent (Blur my
//    Shell's styles);
//  - highlights (the app switcher's highlighted app, window picker
//    windows), plain buttons in menus, close buttons and tooltips are
//    translucent or have the popups' background;
//  - the screenshot UI's panel is blurred like the popups, its window
//    picker sits on the overview's blurred wallpaper, and windows kept out
//    of the window list (the dock's drop helper, folder popups) are not
//    window choices.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Blur from 'resource:///org/gnome/shell/ui/turtle/blur.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const APP_ID = 'org.turtle.BlurTestClient';
// Width of the test wallpaper's stripes (logical px).
const STRIPE = 48;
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

// Runs action, and returns for each frame in which actor was painted
// whether its blur moved its last blur with it (ShellBlurEffect:frozen)
// instead of blurring what is behind it.
async function recordFrozen(actor, action) {
    const probe = new PaintProbe();
    actor.add_effect_with_name('turtle-blur-test-frozen', probe);
    const frames = [];
    const id = global.stage.connect('after-paint', () => {
        if (probe.paints.length === 0)
            return;
        probe.paints = [];
        frames.push(!!actor.get_effect('turtle-blur')?.frozen);
    });
    try {
        await action();
    } finally {
        global.stage.disconnect(id);
        actor.remove_effect(probe);
    }
    return frames;
}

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

    // No tile behind the icons (it would show on a translucent dock).
    const tiles = [];
    findActor(dock.dash, a => {
        if (a.has_style_class_name?.('overview-icon') && a.mapped && !a.hover)
            tiles.push(a);
        return false;
    });
    check(tiles.length > 0 && tiles.every(t => t.get_theme_node().get_background_color().alpha === 0),
        `no tile behind the dock's icons (${tiles.length} icons)`);

    await checkLabelShape(dock.dash._showAppsIcon);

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

        // Sliding, the dock keeps the blur it had (not blurred again each
        // frame), and is blurred again once still: what changed under it
        // meanwhile shows.
        red.raise();
        await settle(200);
        const slide = await recordFrozen(bg, async () => {
            dock.ease({
                translation_y: 12,
                duration: 400,
                mode: Clutter.AnimationMode.LINEAR,
            });
            await Scripting.sleep(150);
            blue.raise();
            await waitFor(() => !dock.get_transition('translation-y'), 'dock slid');
            await settle(150);
        });
        console.log(`turtleBlur: dock slide paints ${slide.map(f => (f ? 'F' : 'L')).join('')}`);
        check(slide.filter(f => f).length >= 3, 'sliding, the dock keeps its blur');
        check(slide.length > 0 && !slide.at(-1), 'and is blurred again once still');
        const afterSlide = await pickColor(sampleX, sampleY + 12);
        check(afterSlide.blue > afterSlide.red + 20,
            `once still, the dock shows the window now behind it (${colorStr(afterSlide)})`);
        dock.translation_y = 0;
        await settle(200);

        // Sliding further than half the blur radius past where its blur was
        // taken (up: down, it goes off the screen), it is blurred again on
        // the way (lining up with the last blur), and keeps that one.
        const far = await recordFrozen(bg, async () => {
            dock.ease({
                translation_y: -60,
                duration: 400,
                mode: Clutter.AnimationMode.LINEAR,
            });
            await waitFor(() => !dock.get_transition('translation-y'), 'dock slid');
            await settle(150);
        });
        console.log(`turtleBlur: far dock slide paints ${far.map(f => (f ? 'F' : 'L')).join('')}`);
        const farLive = far.slice(1, -1).filter(f => !f).length;
        check(farLive >= 2 && far.filter(f => f).length > far.length / 2,
            `sliding far, the dock is blurred again on the way (${farLive} times)`);
        dock.translation_y = 0;
        await settle(200);

        // Settings apply live.
        const tintSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
        tintSettings.set_boolean('enabled', false);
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
        tintSettings.reset('enabled');
        await settle(200);

        for (const w of [red, blue])
            w.minimize();
    } finally {
        proc.force_exit();
    }
    dock.hold('turtleBlur-test', false);
    await settle(300);

    // --- Overview ------------------------------------------------------------
    // Red and blue stripes: blurred, the overview's background beside the
    // workspace mixes them.
    const backgroundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    // The test runner's SHELL_BACKGROUND_IMAGE overrides the settings.
    Main.layoutManager._bgManagers[0]._backgroundSource._overrideImage = null;
    const wallpaper = writeStripedWallpaper(mon);
    for (const key of ['picture-uri', 'picture-uri-dark'])
        backgroundSettings.set_string(key, `file://${wallpaper}`);
    backgroundSettings.set_string('picture-options', 'stretched');
    await settle(1500);

    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'overview shown');
    await settle(500);
    const overviewBg = Main.layoutManager.overviewGroup.get_child_at_index(0);
    check(overviewBg?.name === 'turtleOverviewBackground', 'the overview has the blurred wallpaper under it');
    const overviewWallpaper = findActor(overviewBg, a => a instanceof Meta.BackgroundGroup);
    const overviewBlur = overviewWallpaper?.get_effect('turtle-blur');
    check(overviewBlur?.enabled && overviewBlur.mode === Shell.BlurMode.ACTOR,
        'the overview wallpaper is blurred');
    // MetaBackgroundContent draws only the stage's redraw clip when its actor
    // sits where the stage is (content box == transformed rect); the blur
    // would then keep a partly drawn wallpaper whenever only part of the
    // monitor is repainted (not seen headless: the stage is always redrawn
    // whole here).
    for (const bgWidget of Main.layoutManager.overviewGroup.get_children()
        .filter(a => a.name === 'turtleOverviewBackground')) {
        const actor = findActor(bgWidget, a => a instanceof Meta.BackgroundActor);
        const [tx, ty] = actor.get_transformed_position();
        const [tw, th] = actor.get_transformed_size();
        const box = actor.get_content_box();
        const untransformed = Math.floor(tx) === Math.trunc(box.x1) &&
            Math.floor(ty) === Math.trunc(box.y1) &&
            Math.ceil(tw) === Math.trunc(box.x2 - box.x1) &&
            Math.ceil(th) === Math.trunc(box.y2 - box.y1);
        check(!untransformed,
            `the overview wallpaper at ${tx},${ty} is drawn whole, not only the redraw clip`);
    }
    await screenshot('overview-blurred');
    // Middle of a red stripe and of the blue one beside it, left of the
    // workspace.
    const stripeY = mon.y + mon.height / 2;
    const stripeX = mon.x + STRIPE * 2.5;
    const blurredRed = await pickColor(stripeX, stripeY);
    const blurredBlue = await pickColor(stripeX + STRIPE, stripeY);
    overviewBlur.enabled = false;
    await settle(300);
    await screenshot('overview-sharp');
    const sharpRed = await pickColor(stripeX, stripeY);
    const sharpBlue = await pickColor(stripeX + STRIPE, stripeY);
    overviewBlur.enabled = true;
    await settle(300);
    console.log(`turtleBlur: overview stripes blurred ${colorStr(blurredRed)} ${colorStr(blurredBlue)}, ` +
        `sharp ${colorStr(sharpRed)} ${colorStr(sharpBlue)}`);
    check(sharpRed.red > sharpRed.blue + 60 && sharpBlue.blue > sharpBlue.red + 60,
        'without blur the overview shows the stripes sharp');
    check(Math.abs(blurredRed.red - blurredBlue.red) < 40 &&
        Math.abs(blurredRed.blue - blurredBlue.blue) < 40,
        'with blur the overview mixes the stripes');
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
    const qsBox = quickSettings.menu.box;
    // Growing in, the popover keeps its first blur (then blurs again).
    const opening = await recordFrozen(qsBox, async () => {
        quickSettings.menu.open();
        await waitFor(() => quickSettings.menu.isOpen, 'quick settings open');
        await settle(300);
    });
    console.log(`turtleBlur: quick settings opening paints ${
        opening.map(f => (f ? 'F' : 'L')).join('')}`);
    if (St.Settings.get().enable_animations) {
        check(opening.some(f => f), 'opening, quick settings keep their first blur');
        check(opening.length > 0 && !opening.at(-1), 'and are blurred again once open');
    }
    const qsEffect = qsBox.get_effect('turtle-blur');
    check(qsEffect?.enabled && qsEffect.corner_radius > 0, 'quick settings are blurred, rounded');
    check(qsEffect.radius === effect.radius, 'with the blur radius of the dock');
    check(!(quickSettings.menu.actor.offscreen_redirect & Clutter.OffscreenRedirect.ALWAYS),
        'the popover is not painted offscreen all the time');
    checkLikeDock(qsBox, 'quick settings');
    checkTranslucent(qsBox, a => a.has_style_class_name('quick-toggle') && !a.checked,
        'quick settings toggles');
    await screenshot('quick-settings');
    quickSettings.menu.close();
    await settle(300);

    const dateMenu = Main.panel.statusArea.dateMenu;
    dateMenu.menu.open();
    await waitFor(() => dateMenu.menu.isOpen, 'calendar open');
    await settle(300);
    checkLikeDock(dateMenu.menu.box, 'the calendar');
    checkTranslucent(dateMenu.menu.box,
        a => ['datemenu-today-button', 'events-button', 'calendar-day']
            .some(c => a.has_style_class_name(c)) && !a.has_style_class_name('calendar-today'),
        'the calendar\'s buttons');
    await screenshot('calendar');
    dateMenu.menu.close();
    await settle(300);

    Main.notify('Turtle blur', 'A notification banner');
    await waitFor(() => Main.messageTray._banner?.mapped, 'banner shown', 5000);
    await settle(400);
    check(Main.messageTray._banner.get_effect('turtle-blur')?.enabled, 'banners are blurred');
    await screenshot('banner');

    await checkNotificationStack(dateMenu);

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

    checkHighlightsAndCloseButtons();
    await checkScreenshotUI();
}

// Three notifications from one app stack up in the calendar's list.
async function checkNotificationStack(dateMenu) {
    const source = new MessageTray.Source({title: 'Stack Test', iconName: 'mail-unread-symbolic'});
    Main.messageTray.add(source);
    for (let i = 1; i <= 3; i++) {
        source.addNotification(new MessageTray.Notification({
            source,
            title: `Stacked notification ${i}`,
            body: 'A notification in a stack of three',
        }));
    }
    await settle(600);
    dateMenu.menu.open();
    await waitFor(() => dateMenu.menu.isOpen, 'calendar open with the stack');
    await settle(600);
    await screenshot('notification-stack');
    const group = findActor(dateMenu.menu.box,
        a => a.has_style_class_name?.('message-notification-group') && a.source === source);
    check(!!group, 'the three notifications are one stack');
    // The translucent cards behind the top one show only below the card
    // above them, not through it.
    const items = () => group.get_children().filter(c => c.child?.has_style_class_name?.('message'));
    const [top, ...behind] = items();
    check(!top.has_clip && behind.length === 2 && behind.every((item, i) => {
        const above = i ? behind[i - 1] : top;
        const [, y] = item.get_clip();
        return item.has_clip &&
            Math.abs(item.allocation.y1 + y - (above.allocation.y1 + above.child.allocation.y2)) < 0.5;
    }), 'stacked notifications are cut off under the one above them');
    group.emit('expand-toggle-requested');
    await waitFor(() => group.expanded, 'stack expanded');
    await settle(600);
    check(items().every(item => !item.has_clip), 'an expanded stack cuts off nothing');
    await screenshot('notification-stack-expanded');
    group.emit('expand-toggle-requested');
    await waitFor(() => !group.expanded, 'stack collapsed');
    await settle(600);
    dateMenu.menu.close();
    await settle(300);
    source.destroy();
    await settle(300);
}

// Highlights, plain buttons in menus, close buttons and tooltips that the
// theme draws opaque follow the popups' translucent, tinted look.
function checkHighlightsAndCloseButtons() {
    const dockBg = Main.dock.dash._background.get_theme_node().get_background_color();
    const root = new St.Widget({layout_manager: new Clutter.BinLayout(), opacity: 0});
    Main.uiGroup.add_child(root);
    // (A widget that isn't reactive is :insensitive.)
    const add = (parent, styleClass, pseudoClass = null) => {
        const actor = new St.Widget({style_class: styleClass, reactive: pseudoClass !== 'insensitive'});
        if (pseudoClass)
            actor.add_style_pseudo_class(pseudoClass);
        parent.add_child(actor);
        return actor;
    };
    const alpha = a => a.get_theme_node().get_background_color().alpha;
    try {
        const switcher = add(root, 'switcher-list');
        const highlighted = add(switcher, 'item-box', 'highlighted');
        check(alpha(highlighted) < 128,
            `the app switcher's highlighted app (Super+\`) is translucent (${alpha(highlighted)})`);
        const pickerItem = add(root, 'turtle-window-picker-item', 'hover');
        check(alpha(pickerItem) < 128,
            `a hovered window picker window is translucent (${alpha(pickerItem)})`);
        const menu = add(root, 'popup-menu-content');
        const buttonAlphas = [];
        for (const pseudo of [null, 'insensitive']) {
            const button = add(menu, 'button flat', pseudo);
            buttonAlphas.push(alpha(button));
            check(alpha(button) < 128,
                `a plain ${pseudo ?? 'normal'} button in a menu is translucent (${alpha(button)})`);
        }
        check(buttonAlphas[1] < buttonAlphas[0], 'and an insensitive one is fainter');
        for (const styleClass of ['window-close', 'screenshot-ui-close-button', 'window-caption']) {
            const c = add(root, styleClass).get_theme_node().get_background_color();
            check(c.red === dockBg.red && c.green === dockBg.green && c.blue === dockBg.blue &&
                Math.abs(c.alpha - dockBg.alpha) <= 1,
            `${styleClass} has the popups' background (${colorStr(c)}, alpha ${c.alpha})`);
        }
    } finally {
        root.destroy();
    }
}

async function checkScreenshotUI() {
    const ui = Main.screenshotUI;
    const mon = Main.layoutManager.primaryMonitor;
    const {red, blue, proc} = await openClientWindows();
    try {
        red.move_resize_frame(false, mon.x + 100, mon.y + 100, 400, 300);
        blue.move_resize_frame(false, mon.x + 600, mon.y + 150, 400, 300);
        // Like the drop helper and the folder popups.
        blue.hide_from_window_list();
        await waitFor(() => red.get_frame_rect().x === mon.x + 100 &&
            blue.get_frame_rect().x === mon.x + 600 && blue.skip_taskbar,
        'screenshot test windows placed');
        await settle(300);

        await ui.open();
        await waitFor(() => ui.visible && ui._windowButton.reactive, 'screenshot UI open');
        ui._windowButton.checked = true;
        await settle(500);

        const panel = ui._panel;
        check(panel.has_style_class_name('turtle-blur-popups') &&
            panel.get_effect('turtle-blur')?.enabled, 'the screenshot panel is blurred');
        checkLikeDock(panel, 'the screenshot panel');
        const types = [];
        findActor(panel, a => {
            if (a.has_style_class_name?.('screenshot-ui-type-button'))
                types.push(a);
            return false;
        });
        const opaque = types.filter(a => a.get_theme_node().get_background_color().alpha === 255);
        check(types.length > 0 && opaque.length === 0,
            `the screenshot panel's buttons are translucent (${types.length}, opaque: ${opaque.length})`);

        const selector = ui._windowSelectors[Main.layoutManager.primaryIndex];
        const wallpaper = selector.get_first_child();
        check(selector.has_style_class_name('turtle-blur-wallpaper') &&
            selector.get_theme_node().get_background_color().alpha === 0 &&
            wallpaper?.name === 'turtleBlurredWallpaper' &&
            !!findActor(wallpaper, a => a.get_effect?.('turtle-blur')?.enabled),
        'the window picker is on the blurred wallpaper');

        const boxes = selector.windows().map(w => w.boundingBox);
        const has = w => boxes.some(b => b.x === w.get_frame_rect().x && b.y === w.get_frame_rect().y);
        console.log(`turtleBlur: screenshot window choices ${boxes.map(b => `${b.x},${b.y}`).join(' ')}`);
        check(has(red), 'a normal window is a screenshot window choice');
        check(!has(blue), 'a window kept out of the window list is not a screenshot window choice');
        await screenshot('screenshot-ui-window');

        ui._selectionButton.checked = true;
        await settle(400);
        await screenshot('screenshot-ui-panel');
        ui.close(true);
        await waitFor(() => !ui.visible, 'screenshot UI closed');
    } finally {
        if (ui.visible)
            ui.close(true);
        proc.force_exit();
    }
    await settle(300);
}

// A dock label and its arrow are one shape: no line, shadow or change of color
// where they meet.
async function checkLabelShape(item) {
    const {label} = item;
    item.showLabel();
    await settle(200);
    const [x, y] = label.get_transformed_position();
    const bottom = y + label.height - label.get_theme_node().get_length('-arrow-rise');
    const colors = [];
    for (let row = -4; row <= 2; row++)
        // eslint-disable-next-line no-await-in-loop
        colors.push(await pickColor(x + label.arrowX, bottom + row));
    const beside = await pickColor(x + label.arrowX - 12, bottom - 1);
    await screenshot('dock-label');
    item.hideLabel();
    const spread = Math.max(...['red', 'green', 'blue'].map(c => {
        const values = colors.map(color => color[c]);
        return Math.max(...values) - Math.min(...values);
    }));
    check(spread <= 4,
        `a dock label and its arrow are one shape (${colors.map(colorStr).join(' ')})`);
    check(beside.red - colors[0].red > 10,
        `with the border around both (${colorStr(beside)})`);
    check(!label.visible, 'the label hides right away');
}

// A wallpaper of vertical red and blue stripes, STRIPE logical pixels wide
// when stretched over the monitor.
function writeStripedWallpaper(monitor) {
    const scale = monitor.geometry_scale;
    const width = Math.round(monitor.width * scale);
    const height = Math.round(monitor.height * scale);
    const surface = new Cairo.ImageSurface(Cairo.Format.RGB24, width, height);
    const cr = new Cairo.Context(surface);
    for (let x = 0, i = 0; x < width; x += STRIPE * scale, i++) {
        cr.setSourceRGB(i % 2 ? 0 : 1, 0, i % 2 ? 1 : 0);
        cr.rectangle(x, 0, STRIPE * scale, height);
        cr.fill();
    }
    cr.$dispose();
    const path = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-blur-stripes.png']);
    surface.writeToPNG(path);
    return path;
}

// A popup's background, border and shadow are the dock's.
function checkLikeDock(actor, what) {
    const dockNode = Main.dock.dash._background.get_theme_node();
    const node = actor.get_theme_node();
    const same = (a, b) => a.red === b.red && a.green === b.green &&
        a.blue === b.blue && Math.abs(a.alpha - b.alpha) <= 1;
    check(same(node.get_background_color(), dockNode.get_background_color()),
        `${what}: the dock's background`);
    check(node.get_border_width(St.Side.TOP) === dockNode.get_border_width(St.Side.TOP) &&
        same(node.get_border_color(St.Side.TOP), dockNode.get_border_color(St.Side.TOP)),
        `${what}: the dock's border`);
    check(!!actor.get_effect('turtle-blur-shadow') && node.get_box_shadow() === null,
        `${what}: the dock's shadow, drawn hollow`);
}

// The mapped actors matching under root have translucent backgrounds (the
// theme's are opaque, made for an opaque popup).
function checkTranslucent(root, predicate, what) {
    const found = [];
    findActor(root, a => {
        if (a instanceof St.Widget && a.mapped && !a.hover && predicate(a))
            found.push(a);
        return false;
    });
    const opaque = found.filter(a => a.get_theme_node().get_background_color().alpha === 255);
    check(found.length > 0 && opaque.length === 0,
        `${what} are translucent (${found.length}, opaque: ${opaque.map(a => a.style_class)})`);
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
