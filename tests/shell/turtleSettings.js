/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: verifies org.gnome.shell.turtle settings end-to-end in a
// headless shell: dock hiding, dock pressure sensitivity, dock icon size,
// top bar hiding (fullscreen / tiled / maximized + strut release), top bar
// always-solid, and Spotlight 3-finger swipe toggle.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers, trackUnredirect} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.turtle.SettingsTestClient';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: 'SettingsTest',
        default_width: 500, default_height: 360}).present();
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleSettings', {
    shotPrefix: 'tsettings',
    pollMs: 10,
});

async function openTestWindow() {
    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-settings-test-client.js']);
    GLib.file_set_contents(scriptPath, CLIENT);
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.NONE,
    });
    const client = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    const proc = client.get_subprocess();

    await waitFor(
        () => global.display.list_all_windows().some(
            w => w.get_title() === 'SettingsTest' &&
                 Main.virtualWorkspaces.getWorkspaceOf(w) !== undefined),
        'test window maps', 10000);
    const win = global.display.list_all_windows().find(w => w.get_title() === 'SettingsTest');
    await settle();
    return {win, proc};
}

export async function run() {
    Scripting.disableHelperAutoExit();

    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
    }
    await settle();

    // Park pointer away from corners/edges so hot corner, panel hover, and dock hover don't fire.
    // Move down first to clear the top-left hot corner's vertical barrier at (0, 0..8).
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    const parkX = mon.x + Math.round(mon.width / 2);
    const parkY = mon.y + Math.round(mon.height / 2);
    await Scripting.sleep(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), mon.x, parkY);
    await Scripting.sleep(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), parkX, parkY);
    await waitFor(() => {
        const [px, py] = global.get_pointer();
        return Math.abs(px - parkX) <= 2 && Math.abs(py - parkY) <= 2 && !Main.panel.hover;
    }, 'pointer parked in center of screen');
    await settle();

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const dock = Main.dock;
    const look = Main.panelLook;
    const spotlight = Main.spotlight;

    check(!!dock, 'dock exists');
    check(!!look, 'panel look exists');
    check(!!spotlight, 'spotlight exists');

    // --- 1. Dock hiding mode ------------------------------------------------
    check(settings.get_string('dock-hide-mode') === 'dodge-windows',
        'default dock-hide-mode is dodge-windows');
    await waitFor(() => dock.isShown && dock.translation_y === 0,
        'dock shown on empty desktop in dodge-windows');

    settings.set_string('dock-hide-mode', 'always-hide');
    await waitFor(() => !dock.isShown && dock.translation_y === dock.height,
        'dock hides on empty desktop in always-hide');

    // Overview still reveals the dock even in always-hide.
    Main.overview.show();
    await waitFor(() => Main.overview.visible && dock.isShown && dock.translation_y === 0,
        'dock shown in overview even in always-hide');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'overview hides');
    await waitFor(() => !dock.isShown && dock.translation_y === dock.height,
        'dock hides again after leaving overview in always-hide');

    settings.set_string('dock-hide-mode', 'dodge-windows');
    await waitFor(() => dock.isShown && dock.translation_y === 0,
        'dock returns when switching back to dodge-windows');

    // --- 2. Dock reveal pressure sensitivity --------------------------------
    check(dock.pressureThreshold === 100, `standard pressure is 100 (got ${dock.pressureThreshold})`);
    settings.set_string('dock-pressure-sensitivity', 'sensitive');
    check(dock.pressureThreshold === 40, `sensitive pressure is 40 (got ${dock.pressureThreshold})`);
    settings.set_string('dock-pressure-sensitivity', 'extra');
    check(dock.pressureThreshold === 180, `extra pressure is 180 (got ${dock.pressureThreshold})`);
    settings.set_string('dock-pressure-sensitivity', 'standard');
    check(dock.pressureThreshold === 100, `restored pressure is 100 (got ${dock.pressureThreshold})`);

    // --- 3. Dock icon size --------------------------------------------------
    await waitFor(() => dock.dash.iconSize === 48,
        `default dock icon size is 48 (got ${dock.dash.iconSize})`);
    settings.set_int('dock-icon-size', 32);
    await waitFor(() => dock.dash.iconSize === 32,
        `dock icon size updates to 32 (got ${dock.dash.iconSize})`);
    await settle();
    await screenshot('01-dock-32');

    settings.set_int('dock-icon-size', 64);
    await waitFor(() => dock.dash.iconSize === 64,
        `dock icon size updates to 64 (got ${dock.dash.iconSize})`);
    await settle();
    await screenshot('02-dock-64');

    settings.set_int('dock-icon-size', 48);
    await waitFor(() => dock.dash.iconSize === 48,
        `dock icon size restores to 48 (got ${dock.dash.iconSize})`);

    // --- 4. Top bar transparent toggle --------------------------------------
    check(look.transparent === true, 'panel-transparent defaults to true');
    check(!look.solid && look.backdropOpacity === 0,
        `panel starts clear (opacity=${look.backdropOpacity})`);
    settings.set_boolean('panel-transparent', false);
    await waitFor(() => look.solid && look.backdropOpacity === 1,
        'panel turns solid black when panel-transparent=false');
    await screenshot('03-panel-solid');

    settings.set_boolean('panel-transparent', true);
    await waitFor(() => !look.solid && look.backdropOpacity === 0,
        'panel turns clear again when panel-transparent=true');

    // --- 5. Top bar hiding mode (fullscreen / maximized / tiled) ------------
    const {win, proc} = await openTestWindow();
    const unredirect = trackUnredirect();
    try {
        const panelHeight = Main.layoutManager.panelBox.height;
        check(panelHeight > 0, `panel has height ${panelHeight}`);

        // Default 'fullscreen': maximized keeps bar visible + solid + strut.
        win.maximize();
        await waitFor(() => win.maximized_horizontally && win.maximized_vertically,
            'window maximizes');
        await settle();
        check(!look.slidAway, 'bar stays visible for maximized window in fullscreen mode');
        check(look.solid, 'bar is solid behind maximized window');

        // 'fullscreen-maximized': maximized hides bar + releases strut.
        settings.set_string('panel-hide-mode', 'fullscreen-maximized');
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible,
            'bar slides away for maximized window in fullscreen-maximized mode');
        await waitFor(() => Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex).y === mon.y,
            'workarea expands to top edge when bar hides for maximized window');
        await waitFor(() => {
            const f = win.get_frame_rect();
            return f.y === mon.y && f.height === mon.height;
        }, 'maximized window expands to full monitor height');
        await waitFor(() => !dock.isShown && dock.translation_y === dock.height,
            'dock hides behind maximized window');
        await settle();
        await screenshot('04-panel-hidden-maximized');

        // Bug A check: over a strutless full-monitor maximized window, direct
        // scanout is allowed when both bar and dock are hidden, and inhibited
        // (including at rest after ease finishes) whenever dock or bar reveals.
        await waitFor(() => unredirect.depth === 0,
            `direct scanout allowed while bar and dock are hidden (depth=${unredirect.depth})`);
        dock._reveal();
        await waitFor(() => dock.isShown && dock.translation_y === 0,
            'dock reveals over strutless maximized window');
        await settle();
        check(unredirect.depth > 0,
            `revealed dock over maximized window holds disable_unredirect at rest (depth=${unredirect.depth})`);
        dock._scheduleHide(0);
        await waitFor(() => !dock.isShown && dock.translation_y === dock.height && unredirect.depth === 0,
            `hidden dock releases disable_unredirect (depth=${unredirect.depth})`);

        look._reveal();
        await waitFor(() => !look.slidAway && Main.layoutManager.panelBox.visible &&
            Main.layoutManager.panelBox.translation_y === 0,
            'top bar reveals over strutless maximized window');
        await settle();
        check(unredirect.depth > 0,
            `revealed top bar over maximized window holds disable_unredirect at rest (depth=${unredirect.depth})`);
        look._scheduleHide(0);
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible && unredirect.depth === 0,
            `hidden top bar releases disable_unredirect (depth=${unredirect.depth})`);

        // Bug B check: workspace switches with a maximized window must neither
        // crop the window mid-swipe nor shift it down by panelHeight while parked.
        const vws = Main.virtualWorkspaces;
        const primary = Main.layoutManager.primaryIndex;
        vws.moveWindow(win, 1);
        vws.switchMonitor(primary, 0, {animate: false});
        await waitFor(() => vws.getActive(primary) === 0 && !look.slidAway &&
            Main.layoutManager.panelBox.visible,
            'empty ws 0 restores top bar');
        await settle();
        const parkedRect = win.get_frame_rect();
        check(parkedRect.y === mon.y && parkedRect.height === mon.height,
            `parked maximized window keeps full monitor geometry (${parkedRect.y}, ${parkedRect.height} vs ${mon.y}, ${mon.height})`);

        // Start a 1:1 swipe from ws 0 -> ws 1 (0.6 progress): clone must not be shifted down.
        let anim = vws._buildAnimation(primary);
        vws._switchAnimation = anim;
        vws._setProgress(anim, 0.6);
        await settle();
        const winActor = win.get_compositor_private();
        const cloneToMax = anim.strip.get_children().find(c => c.source === winActor);
        check(!!cloneToMax && cloneToMax.y === 0,
            `swipe clone of parked maximized window is at y=0 (got ${cloneToMax?.y})`);
        vws._cancelAnimation();

        // Switch to ws 1 (maximized), then swipe 0.6 toward ws 0: window must not shrink mid-swipe.
        vws.switchMonitor(primary, 1, {animate: false});
        await waitFor(() => vws.getActive(primary) === 1 && look.slidAway,
            'switched to ws 1 with maximized window');
        await settle();
        anim = vws._buildAnimation(primary);
        vws._switchAnimation = anim;
        vws._setProgress(anim, 0.4);
        await settle();
        const midSwipeRect = win.get_frame_rect();
        check(midSwipeRect.y === mon.y && midSwipeRect.height === mon.height,
            `maximized window keeps full height past halfway in 1:1 swipe (${midSwipeRect.y}, ${midSwipeRect.height})`);
        vws._cancelAnimation();
        vws.moveWindow(win, 0);
        vws.switchMonitor(primary, 0, {animate: false});
        await waitFor(() => vws.getActive(primary) === 0, 'back on ws 0');

        // Vertically tiled window stays below visible bar in 'fullscreen-maximized'.
        win.set_unmaximize_flags(Meta.MaximizeFlags.HORIZONTAL);
        await waitFor(() => win.maximized_vertically && !win.maximized_horizontally,
            'window is vertically tiled');
        await waitFor(() => !look.slidAway && Main.layoutManager.panelBox.visible,
            'bar returns for tiled window in fullscreen-maximized mode');
        await waitFor(() => Main.layoutManager.getWorkAreaForMonitor(primary).y >= mon.y + panelHeight,
            'workarea strut restored for tiled window in fullscreen-maximized mode');

        // 'fullscreen-maximized-tiled': tiled window ALSO hides bar + releases strut.
        settings.set_string('panel-hide-mode', 'fullscreen-maximized-tiled');
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible,
            'bar slides away for tiled window in fullscreen-maximized-tiled mode');
        await waitFor(() => Main.layoutManager.getWorkAreaForMonitor(primary).y === mon.y,
            'workarea expands to top edge when bar hides for tiled window');
        await screenshot('05-panel-hidden-tiled');

        // Unmaximize restores bar; returning to 'fullscreen' restores strut.
        win.unmaximize();
        await waitFor(() => !look.slidAway && Main.layoutManager.panelBox.visible,
            'bar returns when window unmaximizes');

        settings.set_string('panel-hide-mode', 'fullscreen');
        await waitFor(() => Main.layoutManager.getWorkAreaForMonitor(primary).y >= mon.y + panelHeight,
            'workarea strut restored in fullscreen mode');
    } finally {
        unredirect.stop();
        proc.force_exit();
    }

    // --- 6. Spotlight 3-finger swipe toggle ---------------------------------
    check(spotlight.swipeEnabled === true, 'spotlight swipe enabled by default');
    settings.set_boolean('spotlight-swipe-enabled', false);
    check(spotlight.swipeEnabled === false, 'spotlight swipe disables via GSettings');
    settings.set_boolean('spotlight-swipe-enabled', true);
    check(spotlight.swipeEnabled === true, 'spotlight swipe re-enables via GSettings');

    console.log('turtleSettings: ALL CHECKS PASSED');
}
