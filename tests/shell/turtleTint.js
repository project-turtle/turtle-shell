/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: Material 3 / Material You wallpaper-based shell tinting
// (js/ui/turtle/materialColor.js, dynamicColors.js, blur.js):
//  - extracts Material You seed swatches from the active wallpaper into
//    org.gnome.shell.turtle.tint (extracted-seeds);
//  - tints the dock, overview scrim, popovers (quick settings), borders, and
//    popup controls live when the wallpaper changes (warm vs cool);
//  - Android 17 intensities (neutral < soft < bright < bold) and GNOME preset source
//    progressively increase chromaticity;
//  - switching seed-index on a multi-color wallpaper switches the tint hue live;
//  - custom hue slider (color-source='custom', custom-hue) overrides wallpaper
//    hue live and switching back to 'wallpaper' restores wallpaper hue;
//  - separate dev tone sliders (dock-tone, popup-tone, overview-tone) adjust
//    dock, popups, and overview independently;
//  - toggling enabled=false restores manual blur colors.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Blur from 'resource:///org/gnome/shell/ui/turtle/blur.js';
import * as DynamicColors from 'resource:///org/gnome/shell/ui/turtle/dynamicColors.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleTint', {
    shotPrefix: 'ttint',
    pollMs: 20,
});

function chromaSpread(c) {
    return Math.max(c.red, c.green, c.blue) - Math.min(c.red, c.green, c.blue);
}

function colorStr(c) {
    return `rgba(${c.red},${c.green},${c.blue},${c.alpha})`;
}

// Writes a solid or split-color PNG wallpaper to /tmp and returns its path.
function writeWallpaper(name, bands) {
    const w = 320;
    const h = 180;
    const surface = new Cairo.ImageSurface(Cairo.Format.RGB24, w, h);
    const cr = new Cairo.Context(surface);
    let x = 0;
    for (const {rgb, frac} of bands) {
        const bw = Math.round(w * frac);
        cr.setSourceRGB(rgb[0], rgb[1], rgb[2]);
        cr.rectangle(x, 0, bw + 1, h);
        cr.fill();
        x += bw;
    }
    cr.$dispose();
    const path = GLib.build_filenamev([GLib.get_tmp_dir(), `turtle-tint-${name}.png`]);
    surface.writeToPNG(path);
    return path;
}

function setWallpaper(bgSettings, path) {
    // Allow GSettings wallpaper to take effect over the test runner's
    // SHELL_BACKGROUND_IMAGE override.
    for (const bgm of Main.layoutManager._bgManagers)
        bgm._backgroundSource._overrideImage = null;
    for (const key of ['picture-uri', 'picture-uri-dark'])
        bgSettings.set_string(key, `file://${path}`);
    bgSettings.set_string('picture-options', 'stretched');
}

function getOverviewTintColor() {
    const overviewBg = Main.layoutManager.overviewGroup.get_children()
        .find(a => a.name === 'turtleOverviewBackground');
    if (!overviewBg)
        return null;
    // The tint widget is the top child of turtleOverviewBackground.
    const children = overviewBg.get_children();
    const tint = children[children.length - 1];
    return tint?.background_color ?? null;
}

export async function run() {
    Scripting.disableHelperAutoExit();

    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
    }

    // Park pointer away from (0, 0) hot corner.
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    await Scripting.sleep(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        mon.x + mon.width / 2, mon.y + mon.height / 3);
    await settle();

    const blur = Blur.getManager();
    const dyn = DynamicColors.getManager();
    check(!!blur, 'blur manager runs');
    check(!!dyn, 'dynamic colors manager runs');

    const tintSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.tint'});
    const blurSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.blur'});
    const bgSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});

    const dock = Main.dock;
    dock.hold('turtleTint-test', true);
    await waitFor(() => dock.visible && dock.translation_y === 0, 'dock shown');
    const dockBg = dock.dash._background;

    // --- 1. Warm orange wallpaper -> warm shell tint -------------------------
    const warmPath = writeWallpaper('warm', [{rgb: [0.92, 0.35, 0.08], frac: 1.0}]);
    setWallpaper(bgSettings, warmPath);
    try {
        await waitFor(() => {
            const seeds = tintSettings.get_strv('extracted-seeds');
            const c = dockBg.get_theme_node().get_background_color();
            return seeds.length >= 1 && c.red > c.blue + 2;
        }, 'warm wallpaper tints dock warm', 8000);
    } catch (e) {
        const c = dockBg.get_theme_node().get_background_color();
        const bg = Main.layoutManager._bgManagers?.[0]?.backgroundActor?.content?.background;
        console.log(`turtleTint debug: seeds=${JSON.stringify(tintSettings.get_strv('extracted-seeds'))} ` +
            `dock=${colorStr(c)} bgFile=${bg?._file?.get_uri()} ` +
            `lastKey=${dyn._lastWallpaperKey} palette=${JSON.stringify(dyn.palette)}`);
        throw e;
    }

    const warmSeeds = tintSettings.get_strv('extracted-seeds');
    check(warmSeeds.every(s => /^#[0-9a-f]{6}$/.test(s)),
        `extracted-seeds are valid hex (${warmSeeds.join(', ')})`);

    const warmSoft = dockBg.get_theme_node().get_background_color();
    console.log(`turtleTint: warm soft dock=${colorStr(warmSoft)}, seeds=${warmSeeds.join(',')}`);
    check(warmSoft.red > warmSoft.blue, 'warm soft dock has red > blue');
    await settle(200);
    await screenshot('warm-soft');

    // --- 2. GNOME preset color-source & intensities: neutral < soft < bright < bold
    const ifaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedGnomeAccent = ifaceSettings.get_string('accent-color');
    ifaceSettings.set_string('accent-color', 'blue');
    tintSettings.set_string('color-source', 'gnome');
    await waitFor(() => {
        const c = dockBg.get_theme_node().get_background_color();
        return c.blue > c.red + 4;
    }, 'color-source=gnome with blue accent tints dock cool over warm wallpaper', 5000);
    ifaceSettings.set_string('accent-color', savedGnomeAccent);

    const spreads = {};
    tintSettings.set_string('color-source', 'wallpaper');
    for (const intensity of ['neutral', 'soft', 'bright', 'bold']) {
        tintSettings.set_string('intensity', intensity);
        await settle(250);
        const c = dockBg.get_theme_node().get_background_color();
        spreads[intensity] = chromaSpread(c);
        console.log(`turtleTint: warm intensity=${intensity} dock=${colorStr(c)} spread=${spreads[intensity]}`);
    }
    check(spreads.soft > spreads.neutral,
        `soft (${spreads.soft}) is more tinted than neutral (${spreads.neutral})`);
    check(spreads.bright > spreads.soft,
        `bright (${spreads.bright}) is more tinted than soft (${spreads.soft})`);
    check(spreads.bold > spreads.bright,
        `bold (${spreads.bold}) is more tinted than bright (${spreads.bright})`);
    await screenshot('warm-bold');

    // Overview scrim & Quick Settings popover follow the warm bold tint.
    const warmOverview = getOverviewTintColor();
    check(warmOverview && warmOverview.red > warmOverview.blue + 8,
        `warm bold overview scrim is warm (${warmOverview ? colorStr(warmOverview) : 'null'})`);

    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'overview shown');
    await settle(300);
    await screenshot('warm-overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'overview hidden');
    await settle(200);

    const quickSettings = Main.panel.statusArea.quickSettings;
    quickSettings.menu.open();
    await waitFor(() => quickSettings.menu.isOpen, 'quick settings open');
    await settle(300);
    const qsWarm = quickSettings.menu.box.get_theme_node().get_background_color();
    check(qsWarm.red > qsWarm.blue + 8,
        `quick settings popover matches warm bold tint (${colorStr(qsWarm)})`);
    await screenshot('warm-quicksettings');
    quickSettings.menu.close();
    await settle(200);

    // --- 3. Cool blue wallpaper -> cool shell tint ---------------------------
    const coolPath = writeWallpaper('cool', [{rgb: [0.06, 0.38, 0.92], frac: 1.0}]);
    setWallpaper(bgSettings, coolPath);
    await waitFor(() => {
        const c = dockBg.get_theme_node().get_background_color();
        return c.blue > c.red + 10;
    }, 'cool wallpaper tints dock cool', 8000);

    const coolBold = dockBg.get_theme_node().get_background_color();
    const coolOverview = getOverviewTintColor();
    console.log(`turtleTint: cool bold dock=${colorStr(coolBold)}, overview=${colorStr(coolOverview)}`);
    check(coolBold.blue > coolBold.red + 10, 'cool bold dock has blue > red');
    check(coolOverview && coolOverview.blue > coolOverview.red + 8,
        `cool bold overview scrim is cool (${colorStr(coolOverview)})`);
    await settle(200);
    await screenshot('cool-bold');

    quickSettings.menu.open();
    await waitFor(() => quickSettings.menu.isOpen, 'quick settings open (cool)');
    await settle(300);
    await screenshot('cool-quicksettings');
    quickSettings.menu.close();
    await settle(200);

    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'overview shown (cool)');
    await settle(300);
    await screenshot('cool-overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'overview hidden (cool)');
    await settle(200);

    // --- 4. Multi-color wallpaper -> multiple swatches & seed-index switching
    const splitPath = writeWallpaper('split', [
        {rgb: [0.92, 0.30, 0.08], frac: 0.62}, // warm orange dominant
        {rgb: [0.05, 0.55, 0.88], frac: 0.38}, // cool cyan/blue secondary
    ]);
    setWallpaper(bgSettings, splitPath);
    await waitFor(() => {
        const seeds = tintSettings.get_strv('extracted-seeds');
        const c = dockBg.get_theme_node().get_background_color();
        return seeds.length >= 2 && c.red > c.blue + 8;
    }, 'split wallpaper yields >=2 seeds with warm primary', 8000);

    const splitSeeds = tintSettings.get_strv('extracted-seeds');
    console.log(`turtleTint: split wallpaper seeds=${splitSeeds.join(', ')}`);
    check(splitSeeds.length >= 2, `multi-color wallpaper extracted ${splitSeeds.length} swatches`);
    check(tintSettings.get_int('seed-index') === 0, 'wallpaper change resets seed-index to 0');

    // Pick second swatch -> dock switches from warm to cool live!
    tintSettings.set_int('seed-index', 1);
    await waitFor(() => {
        const c = dockBg.get_theme_node().get_background_color();
        return c.blue > c.red + 8;
    }, 'selecting seed-index 1 switches dock to secondary cool swatch', 5000);
    await settle(200);
    await screenshot('swatch-secondary');

    // --- 5. Custom global hue overrides wallpaper hue live -------------------
    tintSettings.set_string('color-source', 'custom');
    tintSettings.set_int('custom-hue', 150); // HCT green
    await waitFor(() => {
        const c = dockBg.get_theme_node().get_background_color();
        return c.green > c.red + 8 && c.green > c.blue + 5;
    }, 'custom-hue 150 tints dock green live', 5000);
    const customGreenDock = dockBg.get_theme_node().get_background_color();
    const customGreenOverview = getOverviewTintColor();
    console.log(`turtleTint: custom hue=150 dock=${colorStr(customGreenDock)}, overview=${colorStr(customGreenOverview)}`);
    check(customGreenOverview && customGreenOverview.green > customGreenOverview.red + 5,
        `custom-hue 150 tints overview scrim green (${colorStr(customGreenOverview)})`);
    await settle(200);
    await screenshot('custom-hue-green');

    // Switching back to wallpaper restores the selected cool swatch (seed-index=1).
    tintSettings.set_string('color-source', 'wallpaper');
    await waitFor(() => {
        const c = dockBg.get_theme_node().get_background_color();
        return c.blue > c.red + 8 && c.blue > c.green;
    }, 'switching color-source back to wallpaper restores cool swatch', 5000);

    // Dark Style with a wallpaper of its own is no new wallpaper: the color
    // picked stays, there and back.
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const seedIndex = tintSettings.get_int('seed-index');
    check(seedIndex !== 0, `a color other than the first is picked (${seedIndex})`);
    bgSettings.set_string('picture-uri-dark', `file://${writeWallpaper('dark-style', [
        {rgb: [0.8, 0.2, 0.2], frac: 0.5}, {rgb: [0.2, 0.6, 0.3], frac: 0.5}])}`);
    await settle(1500);
    check(tintSettings.get_int('seed-index') === seedIndex,
        'a new wallpaper for the other style keeps the picked color');
    const seedsOf = () => tintSettings.get_strv('extracted-seeds').join();
    const lightSeeds = seedsOf();
    iface.set_string('color-scheme', 'prefer-dark');
    await waitFor(() => seedsOf() !== lightSeeds, 'the dark wallpaper to be read', 8000);
    check(tintSettings.get_int('seed-index') === seedIndex, 'Dark Style keeps the picked color');
    iface.reset('color-scheme');
    await waitFor(() => seedsOf() === lightSeeds, 'the light wallpaper to be read again', 8000);
    check(tintSettings.get_int('seed-index') === seedIndex, 'and so does switching back');
    await settle(500);

    // --- 6. Separate dock-tone, popup-tone, and overview-tone sliders --------
    const baseDock = dockBg.get_theme_node().get_background_color();
    quickSettings.menu.open();
    await waitFor(() => quickSettings.menu.isOpen, 'quick settings open for tone check');
    await settle(200);
    const basePopup = quickSettings.menu.box.get_theme_node().get_background_color();

    // Raise popup-tone only -> popup brightens while dock stays unchanged.
    tintSettings.set_int('popup-tone', 28);
    await waitFor(() =>
        quickSettings.menu.box.get_theme_node().get_background_color().blue > basePopup.blue + 25,
    'popup-tone lightens popup surface live', 5000);
    const dockAfterPopupTone = dockBg.get_theme_node().get_background_color();
    check(Math.abs(dockAfterPopupTone.blue - baseDock.blue) <= 2,
        `popup-tone does not alter dock (${colorStr(dockAfterPopupTone)} vs ${colorStr(baseDock)})`);

    // Raise dock-tone -> dock brightens independently.
    tintSettings.set_int('dock-tone', 28);
    await waitFor(() =>
        dockBg.get_theme_node().get_background_color().blue > baseDock.blue + 25,
    'dock-tone lightens dock surface live', 5000);

    // Raise overview-tone -> overview scrim brightens independently.
    const baseOverview = getOverviewTintColor();
    tintSettings.set_int('overview-tone', 30);
    await waitFor(() => {
        const ov = getOverviewTintColor();
        return ov && ov.blue > baseOverview.blue + 25;
    }, 'overview-tone lightens overview scrim live', 5000);

    quickSettings.menu.close();
    await settle(200);

    // --- 7. Disabling tinting restores manual blur colors --------------------
    tintSettings.set_boolean('enabled', false);
    blurSettings.set_string('dock-background-color', '#123456');
    await waitFor(() => {
        const c = dockBg.get_theme_node().get_background_color();
        return c.red === 0x12 && c.green === 0x34 && c.blue === 0x56;
    }, 'disabling tinting restores manual dock-background-color', 5000);

    const neutralOverview = getOverviewTintColor();
    check(neutralOverview && neutralOverview.red === 0 &&
        neutralOverview.green === 0 && neutralOverview.blue === 0,
    `disabling tinting restores black overview scrim (${colorStr(neutralOverview)})`);

    // Reset settings cleanly.
    blurSettings.reset('dock-background-color');
    for (const k of ['enabled', 'color-source', 'seed-index', 'custom-hue',
        'intensity', 'dock-tone', 'popup-tone', 'overview-tone'])
        tintSettings.reset(k);
    dock.hold('turtleTint-test', false);
}
