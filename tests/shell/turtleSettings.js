/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: verifies org.gnome.shell.turtle settings end-to-end in a
// headless shell: dock hiding, dock pressure sensitivity, dock icon size,
// top bar hiding (fullscreen / tiled / maximized + strut release), top bar
// always-solid, Spotlight 3-finger swipe toggle, and what Super alone opens.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Blur from 'resource:///org/gnome/shell/ui/turtle/blur.js';

import {createTestHelpers, trackUnredirect} from './turtleHelpers.js';

export var METRICS = {};

const client = (appId, title) => `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${appId}'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: '${title}',
        default_width: 500, default_height: 360}).present();
});
app.run([]);
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleSettings', {
    shotPrefix: 'tsettings',
    pollMs: 10,
});

async function openTestWindow(title = 'SettingsTest') {
    const scriptPath = GLib.build_filenamev([GLib.get_tmp_dir(), `turtle-settings-${title}.js`]);
    GLib.file_set_contents(scriptPath, client(`org.turtle.${title}Client`, title));
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.NONE,
    });
    const waylandClient = Meta.WaylandClient.new_subprocess(
        global.context, launcher, ['gjs', '-m', scriptPath]);
    const proc = waylandClient.get_subprocess();

    await waitFor(
        () => global.display.list_all_windows().some(
            w => w.get_title() === title &&
                 Main.virtualWorkspaces.getWorkspaceOf(w) !== undefined),
        `${title} window maps`, 10000);
    const win = global.display.list_all_windows().find(w => w.get_title() === title);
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

    settings.set_string('dock-hide-mode', 'overview-only');
    await waitFor(() => !dock.isShown && dock.translation_y === dock.height,
        'dock hides on empty desktop in overview-only');
    dock._reveal();
    await settle();
    check(!dock.isShown, 'overview-only ignores edge reveal on desktop');
    Main.overview.show();
    await waitFor(() => Main.overview.visible && dock.isShown && dock.translation_y === 0,
        'dock still shows in overview in overview-only');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'overview hides');
    await waitFor(() => !dock.isShown && dock.translation_y === dock.height,
        'dock hides again after leaving overview in overview-only');

    settings.set_string('dock-hide-mode', 'dodge-windows');
    await waitFor(() => dock.isShown && dock.translation_y === 0,
        'dock returns when switching back to dodge-windows');

    // --- 2. Dock reveal sensitivity (including instant touch mode) ----------
    check(dock.pressureThreshold === 100, `standard pressure is 100 (got ${dock.pressureThreshold})`);
    settings.set_string('dock-pressure-sensitivity', 'sensitive');
    check(dock.pressureThreshold === 40, `sensitive pressure is 40 (got ${dock.pressureThreshold})`);
    settings.set_string('dock-pressure-sensitivity', 'extra');
    check(dock.pressureThreshold === 180, `extra pressure is 180 (got ${dock.pressureThreshold})`);
    settings.set_string('dock-pressure-sensitivity', 'instant');
    check(dock.pressureThreshold === 0, `instant pressure is 0 (got ${dock.pressureThreshold})`);
    check(dock._edgeTriggers.length > 0, 'instant mode creates bottom-edge trigger actor');
    settings.set_string('dock-pressure-sensitivity', 'standard');
    check(dock.pressureThreshold === 100, `restored pressure is 100 (got ${dock.pressureThreshold})`);
    check(dock._edgeTriggers.length === 0, 'standard mode removes bottom-edge trigger actor');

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

    // The shadow style: clear plus a black-to-clear gradient, still clear
    // underneath (no black backdrop) on the desktop.
    check(settings.get_string('panel-style') === 'transparent',
        'panel-style defaults to transparent');
    check(look.shadowOpacity === 0, 'no top bar shadow by default');
    settings.set_string('panel-style', 'shadow');
    await waitFor(() => look.style === 'shadow' && look.shadowOpacity === 1,
        `top bar shadow shows with panel-style=shadow (got ${look.shadowOpacity})`);
    check(!look.solid && look.backdropOpacity === 0,
        'the shadow style is still clear underneath');
    await settle();
    const shadowActor = Main.panel.turtleShadow;
    check(shadowActor?.height === Main.panel.height &&
        shadowActor?.width === Main.panel.width,
    `the gradient fills the bar (${shadowActor?.width}x${shadowActor?.height} vs ` +
        `${Main.panel.width}x${Main.panel.height})`);
    await screenshot('03b-panel-shadow');

    settings.set_string('panel-style', 'solid');
    await waitFor(() => look.solid && look.backdropOpacity === 1,
        'panel turns solid black with panel-style=solid');
    check(look.shadowOpacity === 0, 'no shadow with panel-style=solid');
    settings.set_string('panel-style', 'transparent');
    await waitFor(() => !look.solid && look.backdropOpacity === 0 &&
        look.shadowOpacity === 0, 'panel turns clear with panel-style=transparent');

    // --- 4b. Transparent UI toggle (independent of top bar) -----------------
    const blurMgr = Blur.getManager();
    if (blurMgr) {
        check(settings.get_boolean('transparent-ui') === true, 'transparent-ui defaults to true');
        check(blurMgr.style().blur === true && blurMgr.style().opacity < 1,
            'blur & translucency enabled when transparent-ui=true');
        settings.set_boolean('transparent-ui', false);
        await settle();
        const opaqueStyle = blurMgr.style();
        check(opaqueStyle.blur === false && opaqueStyle.overviewBlur === false,
            'transparent-ui=false disables surface and overview blur');
        check(opaqueStyle.opacity === 1.0 && opaqueStyle.overviewTint.alpha === 255,
            'transparent-ui=false makes surfaces and overview opaque');
        check(look.transparent === true && !look.solid,
            'transparent-ui=false keeps top bar transparency independent');
        settings.set_boolean('transparent-ui', true);
        await settle();
        check(blurMgr.style().blur === true && blurMgr.style().opacity < 1,
            'transparent-ui=true restores blur and translucency');
    }

    // --- 5. Top bar hiding mode (fullscreen / maximized / tiled) ------------
    const {win, proc} = await openTestWindow();
    const unredirect = trackUnredirect();
    try {
        const panelHeight = Main.layoutManager.panelBox.height;
        const primary = Main.layoutManager.primaryIndex;
        check(panelHeight > 0, `panel has height ${panelHeight}`);
        check(look.edgeReveal === false, 'panel-edge-reveal defaults to false');

        // Default 'fullscreen': maximized keeps bar visible + solid + strut.
        win.maximize();
        await waitFor(() => win.maximized_horizontally && win.maximized_vertically,
            'window maximizes');
        await settle();
        check(!look.slidAway, 'bar stays visible for maximized window in fullscreen mode');
        check(look.solid, 'bar is solid behind maximized window');

        // 'fullscreen-maximized' with edge-reveal OFF (default):
        // bar slides away, stays clear (never turns black), cannot be revealed
        // with cursor push, still returns in overview, while top strut remains
        // active and maximized window expands to full monitor via constraint.
        settings.set_string('panel-hide-mode', 'fullscreen-maximized');
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible,
            'bar slides away for maximized window in fullscreen-maximized mode');
        await waitFor(() => !look.solid && look.backdropOpacity === 0,
            'bar stays clear when hidden for maximized window with edge-reveal off');
        await waitFor(() => {
            const f = win.get_frame_rect();
            return f.y === mon.y && f.height === mon.height;
        }, 'maximized window expands to full monitor height');
        check(Main.layoutManager.getWorkAreaForMonitor(primary).y >= mon.y + panelHeight,
            'the shell\'s work area still leaves the hidden bar out in fullscreen-maximized mode');
        await waitFor(() => Main.layoutManager.panelStrutDropped &&
            global.workspace_manager.get_workspace_by_index(0)
                .get_work_area_for_monitor(primary).y === mon.y,
        'mutter\'s work area takes in the hidden bar\'s space');
        await waitFor(() => !dock.isShown && dock.translation_y === dock.height,
            'dock hides behind maximized window');
        await settle();
        await screenshot('04-panel-hidden-maximized');

        // With edge-reveal OFF, top-edge push cannot summon the hidden bar...
        look._reveal();
        await settle();
        check(look.slidAway && !Main.layoutManager.panelBox.visible,
            'top bar does not reveal on edge push when panel-edge-reveal=false');

        // ...but opening the overview still brings it back (and clear).
        Main.overview.show();
        await waitFor(() => Main.overview.visible && !look.slidAway &&
            Main.layoutManager.panelBox.visible &&
            Main.layoutManager.panelBox.translation_y === 0,
            'overview brings back hidden top bar when panel-edge-reveal=false');
        check(!look.solid, 'top bar stays clear in overview');
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible,
            'top bar hides again after leaving overview');
        await settle();

        // Direct scanout is allowed when both bar and dock are hidden, and
        // inhibited (including at rest) whenever dock or bar reveals.
        await waitFor(() => unredirect.depth === 0,
            `direct scanout allowed while bar and dock are hidden (depth=${unredirect.depth})`);
        dock._reveal();
        await waitFor(() => dock.isShown && dock.translation_y === 0,
            'dock reveals over full-monitor maximized window');
        await settle();
        check(unredirect.depth > 0,
            `revealed dock over maximized window holds disable_unredirect at rest (depth=${unredirect.depth})`);
        dock._scheduleHide(0);
        await waitFor(() => !dock.isShown && dock.translation_y === dock.height && unredirect.depth === 0,
            `hidden dock releases disable_unredirect (depth=${unredirect.depth})`);

        // Turning panel-edge-reveal ON enables top-edge reveal and solid backdrop.
        settings.set_boolean('panel-edge-reveal', true);
        await waitFor(() => look.edgeReveal && look.solid && look.backdropOpacity === 1,
            'bar turns solid when panel-edge-reveal=true over maximized window');
        look._reveal();
        await waitFor(() => !look.slidAway && Main.layoutManager.panelBox.visible &&
            Main.layoutManager.panelBox.translation_y === 0,
            'top bar reveals over maximized window when panel-edge-reveal=true');
        await settle();
        check(unredirect.depth > 0,
            `revealed top bar over maximized window holds disable_unredirect at rest (depth=${unredirect.depth})`);
        look._scheduleHide(0);
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible && unredirect.depth === 0,
            `hidden top bar releases disable_unredirect (depth=${unredirect.depth})`);
        settings.set_boolean('panel-edge-reveal', false);
        await waitFor(() => !look.edgeReveal && !look.solid && look.backdropOpacity === 0,
            'turning panel-edge-reveal off clears backdrop again');

        // Workspace switches with a maximized window must neither crop the
        // window mid-swipe nor shift it down by panelHeight while parked.
        const vws = Main.virtualWorkspaces;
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
        // (One group per workspace: its wallpaper, then its windows.)
        const cloneToMax = anim.strip.get_children().flatMap(g => g.get_children())
            .find(c => c.source === winActor);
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

        // Vertically tiled window stays below visible bar AND makes it solid
        // black in 'fullscreen-maximized' (even with just 1 tiled window).
        win.set_unmaximize_flags(Meta.MaximizeFlags.HORIZONTAL);
        await waitFor(() => win.maximized_vertically && !win.maximized_horizontally,
            'window is vertically tiled');
        await waitFor(() => !look.slidAway && Main.layoutManager.panelBox.visible,
            'bar returns for tiled window in fullscreen-maximized mode');
        await waitFor(() => look.solid && look.backdropOpacity === 1,
            'bar turns solid black for single tiled window in fullscreen-maximized mode');
        await waitFor(() => win.get_frame_rect().y >= mon.y + panelHeight,
            'tiled window sits below top bar in fullscreen-maximized mode');

        // 'fullscreen-maximized-tiled': tiled window ALSO hides bar + expands
        // to full monitor height, and stays clear while edge-reveal is off.
        settings.set_string('panel-hide-mode', 'fullscreen-maximized-tiled');
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible,
            'bar slides away for tiled window in fullscreen-maximized-tiled mode');
        await waitFor(() => !look.solid && look.backdropOpacity === 0,
            'bar stays clear for tiled window in fullscreen-maximized-tiled with edge-reveal off');
        await waitFor(() => {
            const f = win.get_frame_rect();
            return f.y === mon.y && f.height === mon.height;
        }, 'tiled window expands to full monitor height in fullscreen-maximized-tiled mode');
        await screenshot('05-panel-hidden-tiled');

        // Floating windows are STILL stopped by the top bar in both
        // 'fullscreen-maximized-tiled' and 'fullscreen-maximized'.
        win.unmaximize();
        await waitFor(() => !win.maximized_vertically && !look.slidAway &&
            Main.layoutManager.panelBox.visible,
            'bar returns when window unmaximizes');
        for (const mode of ['fullscreen-maximized-tiled', 'fullscreen-maximized']) {
            settings.set_string('panel-hide-mode', mode);
            await settle(); // eslint-disable-line no-await-in-loop
            // Non-user constrained move must stop below the top bar strut.
            win.move_frame(false, mon.x + 100, mon.y);
            await settle(); // eslint-disable-line no-await-in-loop
            const f = win.get_frame_rect();
            check(f.y >= mon.y + panelHeight,
                `floating window stopped by top bar in ${mode} (y=${f.y}, min=${mon.y + panelHeight})`);
        }

        // While a maximized window hides the bar, floating windows of that
        // workspace may use the bar's space, also after the workspace was
        // parked; once the bar is back they are pushed below it.
        settings.set_string('panel-hide-mode', 'fullscreen-maximized');
        const other = await openTestWindow('SettingsFloat');
        const float = other.win;
        let floatGone = false;
        float.connect('unmanaged', () => (floatGone = true));
        try {
            if (float.get_monitor() !== primary)
                float.move_to_monitor(primary);
            const ws = vws.getWorkspaceOf(win);
            if (vws.getWorkspaceOf(float) !== ws)
                vws.moveWindow(float, ws);
            await settle();
            win.maximize();
            await waitFor(() => look.slidAway && Main.layoutManager.panelStrutDropped,
                'maximized window hides the bar and drops its strut');
            float.activate(global.get_current_time());
            float.move_frame(false, mon.x + 100, mon.y);
            await waitFor(() => float.get_frame_rect().y === mon.y,
                `floating window moves into the hidden bar's space (y=${float.get_frame_rect().y})`);
            await waitFor(() => look.slidAway && !look.solid,
                'bar stays hidden and clear with a window in its space');
            await settle(500);
            await screenshot('06-floating-in-bar-space');

            const empty = vws.getCount(primary) - 1;
            vws.switchMonitor(primary, empty, {animate: false});
            await waitFor(() => vws.getActive(primary) === empty && !look.slidAway &&
                !Main.layoutManager.panelStrutDropped,
            'an empty workspace brings the bar and its strut back');
            await settle();
            check(!vws.isWindowShown(float) && float.get_frame_rect().y === mon.y,
                `parked floating window stays in the bar's space (y=${float.get_frame_rect().y})`);
            vws.switchMonitor(primary, ws, {animate: false});
            await waitFor(() => vws.getActive(primary) === ws && look.slidAway &&
                Main.layoutManager.panelStrutDropped,
            'back on the workspace with the maximized window');
            await settle();
            check(float.get_frame_rect().y === mon.y,
                `floating window is still in the bar's space when shown again (y=${float.get_frame_rect().y})`);

            win.unmaximize();
            await waitFor(() => !look.slidAway && !Main.layoutManager.panelStrutDropped,
                'restoring the maximized window brings the bar and its strut back');
            await waitFor(() => float.get_frame_rect().y >= mon.y + panelHeight,
                `floating window is pushed below the bar (y=${float.get_frame_rect().y})`);
            await settle(500);
            await screenshot('07-floating-pushed-down');
        } finally {
            float.delete(global.display.get_current_time_roundtrip());
        }
        await waitFor(() => floatGone, 'floating test window closes');
        other.proc.force_exit();
        await settle();

        // Returning to 'fullscreen' restores normal maximized geometry below bar.
        settings.set_string('panel-hide-mode', 'fullscreen');
        await waitFor(() => Main.layoutManager.getWorkAreaForMonitor(primary).y >= mon.y + panelHeight,
            'workarea strut active in fullscreen mode');

        // A fullscreen window drops the bar's strut too (in the default
        // 'fullscreen' mode): floating windows may use the bar's space, while
        // a maximized window behind it keeps its size.
        {
            const behind = await openTestWindow('SettingsBehind');
            const back = behind.win;
            let backGone = false;
            back.connect('unmanaged', () => (backGone = true));
            try {
                if (back.get_monitor() !== primary)
                    back.move_to_monitor(primary);
                const ws = vws.getWorkspaceOf(win);
                if (vws.getWorkspaceOf(back) !== ws)
                    vws.moveWindow(back, ws);
                back.maximize();
                await waitFor(() => back.maximized_vertically &&
                    back.get_frame_rect().y >= mon.y + panelHeight,
                'maximized window below the bar');
                await settle();
                const maxRect = back.get_frame_rect();
                win.activate(global.get_current_time());
                win.make_fullscreen();
                await waitFor(() => win.is_fullscreen() && look.slidAway &&
                    Main.layoutManager.panelStrutDropped &&
                    global.workspace_manager.get_workspace_by_index(0)
                        .get_work_area_for_monitor(primary).y === mon.y,
                'a fullscreen window hides the bar and drops its strut');
                await settle();
                check(back.get_frame_rect().equal(maxRect),
                    `the maximized window behind it keeps its size (y=${back.get_frame_rect().y})`);
                back.unmaximize();
                await waitFor(() => !back.maximized_vertically, 'the window behind restores');
                back.move_frame(false, mon.x + 100, mon.y);
                await waitFor(() => back.get_frame_rect().y === mon.y,
                    `floating window moves into the bar's space over fullscreen (y=${back.get_frame_rect().y})`);
                check(look.slidAway, 'the bar stays hidden');
                win.unmake_fullscreen();
                await waitFor(() => !look.slidAway && !Main.layoutManager.panelStrutDropped,
                    'leaving fullscreen brings the bar and its strut back');
                await waitFor(() => back.get_frame_rect().y >= mon.y + panelHeight,
                    `floating window is pushed below the bar (y=${back.get_frame_rect().y})`);
            } finally {
                back.delete(global.display.get_current_time_roundtrip());
            }
            await waitFor(() => backGone, 'the window behind closes');
            behind.proc.force_exit();
            await settle();
        }

        // Fullscreen top-edge reveal: allowed in 'always', blocked in 'windowed'/'never'.
        win.make_fullscreen();
        await waitFor(() => win.is_fullscreen() && look.slidAway && !Main.layoutManager.panelBox.visible,
            'fullscreen window hides top bar');
        settings.set_string('panel-edge-reveal-mode', 'windowed');
        await settle();
        look._reveal();
        await settle();
        check(look.slidAway && !Main.layoutManager.panelBox.visible,
            'top bar does not reveal in fullscreen when panel-edge-reveal-mode=windowed');
        settings.set_string('panel-edge-reveal-mode', 'always');
        await settle();
        look._reveal();
        await waitFor(() => !look.slidAway && Main.layoutManager.panelBox.visible && look.solid,
            'top bar reveals solid over fullscreen window when panel-edge-reveal-mode=always');
        look._scheduleHide(0);
        await waitFor(() => look.slidAway && !Main.layoutManager.panelBox.visible,
            'top bar hides again over fullscreen window');
        settings.set_string('panel-edge-reveal-mode', 'never');
        win.unmake_fullscreen();
        await waitFor(() => !win.is_fullscreen() && !look.slidAway && Main.layoutManager.panelBox.visible,
            'unfullscreen restores top bar');

        // --- 5b. Launcher shortcut attention promotion ----------------------
        // Move win to ws 1, switch to ws 0 (parked/obscured). A launcher
        // accelerator followed by window-demands-attention should activate &
        // reveal the window instead of popping up an "is ready" notification.
        vws.moveWindow(win, 1);
        vws.switchMonitor(primary, 0, {animate: false});
        await waitFor(() => vws.getActive(primary) === 0 && !win.has_focus(),
            'parked window on ws 1');
        await settle();

        const sourcesBefore = Main.messageTray.getSources().length;
        // Only the shortcut here, not the pointer moves (the click rule,
        // dockAttention.js).
        const attention = Main.windowAttentionHandler;
        const clickWindow = attention.clickActivationWindow;
        attention.clickActivationWindow = 0;
        Main.windowAttentionHandler.noteAcceleratorActivated('<Super>e');
        Main.windowAttentionHandler._onWindowDemandsAttention(global.display, win);
        await waitFor(() => win.has_focus(),
            'launcher shortcut promotes demands-attention to focus + reveal');
        await settle();
        check(Main.messageTray.getSources().length === sourcesBefore,
            'no "is ready" notification spawned on launcher shortcut activation');

        // Media keys (e.g. volume) must NOT promote unrelated demands-attention.
        // Compaction moved win back to ws 0; switch to trailing empty ws 1 so win is parked.
        const winWs = vws.getWorkspaceOf(win);
        const emptyWs = winWs === 0 ? 1 : 0;
        vws.switchMonitor(primary, emptyWs, {animate: false});
        await waitFor(() => vws.getActive(primary) === emptyWs && !win.has_focus(),
            'switched away from win to empty workspace');
        await settle();
        Main.windowAttentionHandler.noteAcceleratorActivated('XF86AudioRaiseVolume');
        Main.windowAttentionHandler._onWindowDemandsAttention(global.display, win);
        const winApp = Shell.WindowTracker.get_default().get_window_app(win);
        await waitFor(() => Main.dock.apps.hasAttention(winApp),
            'non-launcher media key: the window\'s dock icon is marked');
        check(Main.messageTray.getSources().length === sourcesBefore,
            'and no "is ready" notification is posted');
        check(vws.getActive(primary) === emptyWs && !win.has_focus(),
            'unrelated demands-attention does not steal focus');
        attention.clickActivationWindow = clickWindow;
        vws.switchMonitor(primary, winWs, {animate: false});
        await settle();
    } finally {
        unredirect.stop();
        proc.force_exit();
    }

    // --- 6. Spotlight 3-finger swipe action ---------------------------------
    check(spotlight.swipeEnabled === true && spotlight.swipeAction === 'apps',
        'spotlight swipe defaults to apps');
    settings.set_string('spotlight-swipe-action', 'none');
    check(spotlight.swipeEnabled === false, 'spotlight swipe disables via spotlight-swipe-action=none');
    settings.set_string('spotlight-swipe-action', 'search');
    check(spotlight.swipeEnabled === true && spotlight.swipeAction === 'search',
        'spotlight swipe switches to search');
    spotlight.gestureProgress(0.5);
    check(spotlight.mode === 'search', `swipe in search mode opens search (got ${spotlight.mode})`);
    spotlight.close(false);
    settings.set_string('spotlight-swipe-action', 'apps');
    spotlight.gestureProgress(0.5);
    check(spotlight.mode === 'apps', `swipe in apps mode opens apps (got ${spotlight.mode})`);
    spotlight.close(false);
    // Legacy boolean key still works for backward compatibility.
    settings.set_boolean('spotlight-swipe-enabled', false);
    check(spotlight.swipeEnabled === false, 'spotlight swipe disables via legacy spotlight-swipe-enabled');
    settings.set_boolean('spotlight-swipe-enabled', true);
    check(spotlight.swipeEnabled === true, 'spotlight swipe re-enables via legacy spotlight-swipe-enabled');

    // --- 7. What Super alone opens (super-key-action) -----------------------
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const tapSuper = async () => {
        for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, state);
            await Scripting.sleep(30); // eslint-disable-line no-await-in-loop
        }
    };
    check(settings.get_string('super-key-action') === 'overview', 'Super opens the overview by default');
    await tapSuper();
    await waitFor(() => Main.overview.visible && !spotlight.isOpen, 'Super opens the overview');
    await tapSuper();
    await waitFor(() => !Main.overview.visible, 'Super again closes the overview');
    await settle();
    for (const action of ['search', 'apps']) {
        settings.set_string('super-key-action', action);
        await tapSuper(); // eslint-disable-line no-await-in-loop
        await waitFor(() => spotlight.isOpen && spotlight.mode === action, // eslint-disable-line no-await-in-loop
            `super-key-action=${action}: Super opens Spotlight ${action}`);
        check(!Main.overview.visible, `super-key-action=${action}: and not the overview`);
        await tapSuper(); // eslint-disable-line no-await-in-loop
        await waitFor(() => !spotlight.isOpen, // eslint-disable-line no-await-in-loop
            `super-key-action=${action}: Super again closes Spotlight`);
        await settle(); // eslint-disable-line no-await-in-loop
    }
    settings.reset('super-key-action');

    console.log('turtleSettings: ALL CHECKS PASSED');
}
