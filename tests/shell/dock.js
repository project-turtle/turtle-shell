/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks the native dock (js/ui/turtle/dock.js) in a headless
// shell and saves screenshots to $TURTLE_SCREENSHOT_DIR (if set).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {
    actorCenter, createTestHelpers, now, screenRect, trackMinScreenScale, trackUnredirect,
} from './turtleHelpers.js';
import {appWindows} from 'resource:///org/gnome/shell/ui/turtle/dockApps.js';

export var METRICS = {};

const {check, waitFor, screenshot} = createTestHelpers('dock test', {waitLeisureBeforeShot: true});

let pointer = null;
let pointerAt = [0, 0];
let turtleSettings = null;

async function moveTo(x, y, steps = 10) {
    const [fx, fy] = pointerAt;
    for (let i = 1; i <= steps; i++) {
        pointer.notify_absolute_motion(now(), fx + (x - fx) * i / steps, fy + (y - fy) * i / steps);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(16);
    }
    pointerAt = [x, y];
    await Scripting.sleep(40);
}

function button(pressed) {
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
        pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
}

// A click with the virtual pointer (fresh event times, like a real one).
async function clickAt([x, y]) {
    await moveTo(x, y, 8);
    await Scripting.sleep(120);
    button(true);
    await Scripting.sleep(60);
    button(false);
    await Scripting.sleep(150);
}

// Drags from one stage point to another with the virtual pointer.
async function dragTo(from, to) {
    await moveTo(...from, 5);
    await Scripting.sleep(60);
    button(true);
    await Scripting.sleep(60);
    await moveTo(from[0] + 20, from[1] - 20, 5);
    await moveTo(...to, 14);
    await Scripting.sleep(150);
    button(false);
    await Scripting.sleep(250);
}

function waitForSignal(object, signal, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
        const timeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
            object.disconnect(id);
            reject(new Error(`dock test failed: timed out waiting for '${signal}'`));
        });
        const id = object.connect(signal, () => {
            GLib.source_remove(timeoutId);
            object.disconnect(id);
            resolve();
        });
    });
}

async function showOverview() {
    const shown = waitForSignal(Main.overview, 'shown');
    Main.overview.show();
    await shown;
    await Scripting.waitLeisure();
}

async function hideOverview() {
    if (!Main.overview.visible)
        return;
    const hidden = waitForSignal(Main.overview, 'hidden');
    Main.overview.hide();
    await hidden;
    await Scripting.waitLeisure();
}

function clickShowApps() {
    // Same sequence as a real click on a toggle-mode St.Button.
    const button = Main.dock.dash.showAppsButton;
    button.checked = !button.checked;
    button.emit('clicked', 1);
}

function isShown() {
    return Main.dock._shown && Main.dock.translation_y === 0;
}

function isHidden() {
    return !Main.dock._shown && Main.dock.translation_y === Main.dock.height;
}

// The dash's app items (DashItemContainers), including ones animating out.
function appItems() {
    return Main.dock.dash._box.get_children().filter(item => item.child?._delegate?.app);
}

function itemFor(app) {
    return appItems().find(item => item.child._delegate.app === app) ?? null;
}

// Calls sample() every few ms until the returned function is called, which
// returns the samples.
function startSampling(sample) {
    const samples = [];
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
        samples.push(sample());
        return GLib.SOURCE_CONTINUE;
    });
    return () => {
        GLib.source_remove(id);
        return samples;
    };
}

// What an add or remove animation of item looks like over time.
function sampleItem(findItem) {
    const dash = Main.dock.dash;
    return () => {
        const item = findItem();
        return {
            present: item !== null,
            scale: item?.scale_x ?? 0,
            opacity: item?.opacity ?? 0,
            width: dash._background.width,
        };
    };
}

function checkAnimated(samples, what, fromWidth, toWidth) {
    const shown = samples.filter(s => s.present);
    const frames = samples.map(s => `${s.scale.toFixed(2)}/${s.opacity}/${s.width}`)
        .filter((f, i, all) => f !== all[i - 1]);
    console.log(`dock test: ${what} (scale/opacity/width): ${frames.join(' ')}`);
    check(shown.some(s => s.scale > 0.05 && s.scale < 0.95),
        `${what}: the icon scales part-way (mid-animation)`);
    check(shown.some(s => s.opacity > 10 && s.opacity < 245),
        `${what}: the icon fades part-way (mid-animation)`);
    const [lo, hi] = [Math.min(fromWidth, toWidth), Math.max(fromWidth, toWidth)];
    check(samples.some(s => s.width > lo + 2 && s.width < hi - 2),
        `${what}: the dock background passes widths between ${fromWidth} and ${toWidth}`);
}

// The opacities of an app's running dots (dockApps.js), first to last;
// empty when it shows none.
function dotOpacities(app) {
    const dots = itemFor(app)?.child._delegate._turtleDots;
    if (!dots?.visible)
        return [];
    return dots.get_children().map(dot => dot.opacity);
}

// Its first dot (the only one with one window).
function dotOf(app) {
    return itemFor(app)?.child._delegate._turtleDots?.get_child_at_index(0) ?? null;
}

// All its dots dimmed (no window on screen).
function dotDimmed(app) {
    const dots = dotOpacities(app);
    return dots.length > 0 && dots.every(o => o < 255);
}

// Its first dot opaque (a window on screen).
function dotOpaque(app) {
    const dots = dotOpacities(app);
    return dots.length > 0 && dots[0] === 255;
}

function testWindows() {
    // The headless shell only has the windows this test creates.
    return global.get_window_actors().map(a => a.meta_window);
}

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    console.log(`dock test: start (overview visible: ${Main.overview.visible})`);
    // The icons there at startup don't animate in.
    check(appItems().every(item => !item.get_transition('scale-x')),
        'the startup icons don\'t animate in');
    // Let the startup animation (which ends in the overview) settle first.
    if (Main.layoutManager._startingUp)
        await waitForSignal(Main.layoutManager, 'startup-complete', 10000);
    await Scripting.waitLeisure();
    await hideOverview();

    const {dock} = Main;
    const monitor = Main.layoutManager.primaryMonitor;
    turtleSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    check(turtleSettings.get_string('dock-click-action') === 'show-previews',
        'dock-click-action defaults to show-previews');
    check(turtleSettings.get_boolean('dock-scroll-workspaces'),
        'dock-scroll-workspaces defaults to on');
    check(!turtleSettings.get_boolean('quick-workspace-scroll'),
        'quick-workspace-scroll defaults to off');
    check(dock !== null, 'Main.dock exists');
    check(dock.visible && dock.dash.visible, 'dock is visible on the desktop');

    const [dockX, dockY] = dock.get_transformed_position();
    check(dockX === monitor.x && dock.width === monitor.width,
        'dock spans the primary monitor width');
    check(Math.round(dockY + dock.height) === monitor.y + monitor.height,
        `dock is flush with the bottom edge (y=${dockY}, h=${dock.height})`);
    check(dock.height > 0, `dock has height ${dock.height}`);

    const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
    check(workArea.y + workArea.height === monitor.y + monitor.height,
        `dock reserves no strut (work area ends at ${workArea.y + workArea.height})`);
    check(dock.dash.iconSize > 0, `dock icon size is ${dock.dash.iconSize}`);
    check(isShown(), 'dock is shown on an empty desktop');
    await screenshot('01-desktop');

    // A small window away from the dock leaves it alone.
    await Scripting.createTestWindow({width: 400, height: 300});
    await Scripting.waitTestWindows();
    await waitFor(() => testWindows()[0]?.get_frame_rect().width > 0, 'small window to map');
    const small = testWindows()[0];
    small.move_frame(true, monitor.x, monitor.y + Main.panel.height);
    await Scripting.sleep(250);
    check(isShown(), 'dock stays shown when no window overlaps it');

    // Down on the bottom edge but in the corner, beside the dock's pill
    // rather than over it, it still leaves the dock alone.
    const pill = dock._getPillRect();
    check(pill.width < monitor.width - 2 * 400,
        `the dock's pill leaves room for a 400 px window beside it (${pill.width} px)`);
    small.move_frame(true, monitor.x, monitor.y + monitor.height - 300);
    await Scripting.sleep(250);
    const corner = small.get_frame_rect();
    check(corner.y + corner.height === monitor.y + monitor.height &&
        corner.x + corner.width < pill.x,
        `the window sits on the bottom edge, left of the pill (${corner.x},${corner.y} ${corner.width}x${corner.height})`);
    check(isShown(), 'dock stays shown with a window in the bottom corner beside it');
    await screenshot('01b-corner-window');
    small.move_frame(true, monitor.x, monitor.y + Main.panel.height);
    await Scripting.sleep(250);
    check(isShown(), 'dock stays shown when the corner window moves back up');

    // A maximized window uses the full height and the dock gets out of its way.
    await Scripting.createTestWindow({maximized: true});
    await Scripting.waitTestWindows();
    await waitFor(() => testWindows().some(w => w.is_maximized()) && isHidden(),
        'maximized window to map and hide the dock');

    const maximized = testWindows().find(w => w.is_maximized());
    check(maximized !== undefined, 'a maximized test window exists');
    const frame = maximized.get_frame_rect();
    check(frame.y + frame.height === monitor.y + monitor.height,
        `maximized window reaches the bottom edge (${frame.y + frame.height})`);
    check(isHidden(), `dock hides behind a maximized window (translation ${dock.translation_y})`);
    check(dock.dash._box.get_n_children() > 0,
        'dock shows app items (favorites and/or running apps)');
    await screenshot('02-maximized-window');

    // Pushing against the bottom edge reveals it; it hides again when the
    // pointer never arrives.
    dock._reveal();
    await waitFor(() => isShown(), 'edge pressure to reveal the dock');
    check(isShown(), 'edge pressure reveals the dock over the window');
    await screenshot('02b-revealed');
    await waitFor(() => isHidden(), 'revealed dock to hide without the pointer', 3000);
    check(isHidden(), 'revealed dock hides again without the pointer');
    await testSlideDuration();

    // Beside the pill the pointer neither keeps it up nor is caught by it.
    await testPointerBesidePill(maximized);

    // Minimizing the window brings the dock back.
    maximized.minimize();
    await waitFor(() => isShown(), 'dock to return when overlapping window is minimized');
    check(isShown(), 'dock returns when the overlapping window is minimized');
    maximized.unminimize();
    await waitFor(() => isHidden(), 'dock to hide again when window is restored');
    check(isHidden(), 'dock hides again when the window is restored');

    // 'dodge-active': only the focused window pushes it away.
    turtleSettings.set_string('dock-hide-mode', 'dodge-active');
    maximized.activate(global.display.get_current_time_roundtrip());
    await Scripting.sleep(300);
    check(isHidden(), 'dodge-active: the focused maximized window hides the dock');
    small.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => isShown(), 'dodge-active: the dock to show with the covering window unfocused');
    check(isShown(), 'dodge-active: a covering window that isn\'t focused leaves the dock shown');
    await screenshot('02c-dodge-active');
    maximized.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => isHidden(), 'dodge-active: the dock to hide once the window is focused again');
    turtleSettings.reset('dock-hide-mode');
    await Scripting.sleep(300);
    check(isHidden(), 'dodge-windows again: the dock stays hidden');

    // Overview: the dock shows, the overview dash is hidden, and the
    // workspaces stay clear of the dock.
    await showOverview();
    check(dock.visible && dock.dash.visible, 'dock is visible in the overview');
    check(isShown(), 'dock slides in for the overview');
    check(!Main.overview.dash.visible, 'the overview dash is hidden');
    const workspaces = Main.overview._overview._controls._workspacesDisplay;
    const [, wsY] = workspaces.get_transformed_position();
    check(Math.round(wsY + workspaces.height) <= Math.round(dockY),
        `overview workspaces end above the dock (${wsY + workspaces.height} <= ${dockY})`);
    await screenshot('03-overview');

    // Dock Show Apps button drives the overview's app grid.
    clickShowApps();
    await waitFor(() => Main.overview.dash.showAppsButton.checked,
        'Show Apps on the dock to open the app grid');
    check(Main.overview.dash.showAppsButton.checked,
        'Show Apps on the dock opens the app grid');
    await screenshot('04-app-grid');

    const hidden = waitForSignal(Main.overview, 'hidden');
    clickShowApps();
    await hidden;
    await Scripting.waitLeisure();
    check(!Main.overview.visible, 'Show Apps again closes the overview');
    check(!dock.dash.showAppsButton.checked, 'dock Show Apps button resets');

    // From the desktop, Show Apps opens the overview straight to the grid.
    const shown = waitForSignal(Main.overview, 'shown');
    clickShowApps();
    await shown;
    check(Main.overview.dash.showAppsButton.checked,
        'Show Apps from the desktop opens the app grid');
    await hideOverview();
    await waitFor(() => isHidden(), 'dock to hide again after leaving the overview');
    check(isHidden(), 'dock hides again after leaving the overview');

    // Fullscreen windows hide the dock; pushing the edge brings it back over
    // them, keeping mutter compositing (no direct scanout) only while it is
    // shown or sliding.
    const unredirect = trackUnredirect();
    // Even with the pointer resting on it (as after clicking an icon).
    dock.dash.hover = true;
    await waitFor(() => isShown(), 'hovered dock to stay over a maximized window');
    check(isShown(), 'a hovered dock stays over a maximized window');
    maximized.make_fullscreen();
    await waitFor(() => !dock.visible && unredirect.depth === 0,
        'fullscreen window to push the dock away');
    check(!dock.visible, 'a fullscreen window pushes the dock away, even hovered');
    dock.dash.hover = false;
    check(unredirect.depth === 0, 'the slid away dock leaves direct scanout alone');
    await screenshot('05-fullscreen');
    dock.setFileDrag(true);
    await Scripting.sleep(250);
    check(!dock.visible, 'a drag elsewhere doesn\'t bring the dock over a fullscreen window');
    dock.setFileDrag(false);
    dock._reveal();
    check(dock.visible && unredirect.depth > 0,
        `edge pressure shows the dock over the fullscreen window, compositing from its first frame (holds ${unredirect.depth})`);
    await waitFor(() => isShown(), 'revealed dock to finish sliding in');
    check(isShown() && unredirect.depth === 1,
        `the revealed dock keeps compositing at rest (holds ${unredirect.depth})`);
    dock.dash.hover = true;
    await Scripting.sleep(1600);
    check(isShown(), 'after a push, hovering keeps the dock over the fullscreen window');
    dock.dash.hover = false;
    dock._scheduleHide(0);
    await screenshot('05b-fullscreen-revealed');
    await waitFor(() => !dock.visible && unredirect.depth === 0,
        'dock to slide away again without the pointer', 3000);
    check(!dock.visible && unredirect.depth === 0,
        `it slides away again without the pointer and gives direct scanout back (holds ${unredirect.depth})`);
    unredirect.stop();
    maximized.unmake_fullscreen();
    await waitFor(() => dock.visible, 'dock actor to become visible after leaving fullscreen');
    check(dock.visible, 'dock actor is visible again after leaving fullscreen');

    // Lock screen: the shield must cover the dock, and the dock empties.
    const {uiGroup, screenShieldGroup} = Main.layoutManager;
    const children = uiGroup.get_children();
    check(children.indexOf(dock) < children.indexOf(screenShieldGroup),
        'dock is stacked below the screen shield');
    Main.sessionMode.pushMode('unlock-dialog');
    await waitFor(() => !dock.dash.visible, 'dock dash to hide in unlock-dialog');
    check(!dock.dash.visible, 'dock dash is hidden in the unlock-dialog session mode');
    Main.sessionMode.popMode('unlock-dialog');
    await waitFor(() => dock.dash.visible, 'dock dash to return after unlocking');
    check(dock.dash.visible, 'dock dash returns after unlocking');

    // Running apps: all listed, wherever their windows are; the dot is dimmed
    // while none of the app's windows is on screen. Icons grow in and shrink
    // out, and the dock's width follows.
    await Scripting.destroyTestWindows();
    await waitFor(() => isShown() && testWindows().length === 0, 'test windows to close and dock to show');
    await Scripting.sleep(250);
    const vws = Main.virtualWorkspaces;
    check(vws !== null, 'per-monitor workspaces are on');
    check(isShown(), 'dock is shown without windows');
    const tracker = Shell.WindowTracker.get_default();
    const oldApps = new Set(appItems().map(item => item.child._delegate.app));
    const emptyWidth = dock.dash._background.width;

    let stop = startSampling(sampleItem(() => appItems().find(
        item => !oldApps.has(item.child._delegate.app)) ?? null));
    await Scripting.createTestWindow({width: 400, height: 300});
    await Scripting.waitTestWindows();
    await Scripting.sleep(800);
    let samples = stop();
    const win = testWindows().find(w => tracker.get_window_app(w));
    const app = tracker.get_window_app(win);
    check(app && !oldApps.has(app), `the test window's app (${app?.get_id()}) is new to the dock`);
    check(itemFor(app)?.scale_x === 1 && itemFor(app)?.opacity === 255,
        'the new icon ends fully grown');
    const fullWidth = dock.dash._background.width;
    check(fullWidth > emptyWidth, `the dock grew (${emptyWidth} -> ${fullWidth})`);
    checkAnimated(samples, 'opening an app', emptyWidth, fullWidth);
    check(dotOpaque(app), 'an app with a window on screen has an opaque dot');
    await screenshot('06-app-opened');

    const primary = Main.layoutManager.primaryIndex;
    check(vws.moveWindowTo(win, primary, 1), 'the window moves to workspace 2');
    await waitFor(() => win.is_hidden() && dotDimmed(app), 'window hidden and dot dimmed');
    check(vws.getActive(primary) === 0 && win.is_hidden(), 'the window is hidden on workspace 2');
    check(itemFor(app) !== null && !itemFor(app).animatingOut,
        'an unpinned app with windows only on another workspace stays in the dock');
    check(dotDimmed(app), 'its running dot is dimmed');
    await screenshot('07-app-elsewhere');

    // (Workspace 1, now empty, goes away: the window's is workspace 1 again.)
    vws.switchMonitor(primary, 1, {animate: false});
    await waitFor(() => !win.is_hidden() && dotOpaque(app), 'window shown and dot opaque');
    check(!win.is_hidden(), 'switching to workspace 2 shows the window');
    check(dotOpaque(app), 'the dot is opaque once its window is on screen');
    await screenshot('08-app-here');

    await testMinimizeIntoIcon(win, app);
    await testOverviewFromIcon(win, app);
    await waitFor(() => dotDimmed(app), 'minimizing to dim the dot');
    check(dotDimmed(app), 'minimizing its only window dims the dot');
    win.unminimize();
    await waitFor(() => dotOpaque(app), 'unminimizing to make the dot opaque');
    check(dotOpaque(app), 'unminimizing it makes the dot opaque again');

    // Switching away dims the dot along with the switch (1:1).
    const home = vws.getWorkspaceOf(win);
    const settings = St.Settings.get();
    settings.slow_down_factor = 4;
    vws.switchMonitor(primary, home + 1);
    const start = Date.now();
    while (!(vws.isSwitching(primary) && vws.getProgress(primary) - home > 0.3) &&
        Date.now() - start < 3000)
        await Scripting.sleep(10);
    const part = vws.getProgress(primary) - home;
    const midOpacity = dotOf(app)?.opacity ?? -1;
    const expected = 90 + (255 - 90) * (1 - part);
    check(vws.isSwitching(primary) && Math.abs(midOpacity - expected) < 15,
        `mid-switch the dot dims with the switch (${midOpacity} at ${part.toFixed(2)}, ~${Math.round(expected)})`);
    settings.slow_down_factor = 1;
    await waitFor(() => !vws.isSwitching(primary), 'workspace switch to end', 6000);
    await Scripting.sleep(100);
    check(vws.getActive(primary) === home + 1 && win.is_hidden(),
        'switching to the empty workspace hides the window');
    check(dotDimmed(app), 'switching away dims the dot again');
    check(itemFor(app) !== null, 'and the app is still in the dock');

    // Clicking it brings its window back (activation reveals its workspace).
    // As DashIcon.activate() (app.activate()), with a fresh timestamp like a
    // real click's: a stale one loses to the last user time.
    app.activate_full(-1, global.display.get_current_time_roundtrip());
    await waitFor(() => !win.is_hidden() && vws.getActive(primary) === home && dotOpaque(app),
        'clicking the dimmed app to show its window');
    check(!win.is_hidden() && vws.getActive(primary) === home,
        'clicking the dimmed app shows its window');
    check(dotOpaque(app), 'and its dot is opaque');

    await testSingleWindowClick(app, win);
    await testSeveralWindows(app, win);

    // Closing it shrinks the icon out.
    stop = startSampling(sampleItem(() => itemFor(app)));
    await Scripting.destroyTestWindows();
    await waitFor(() => itemFor(app) === null && dock.dash._background.width === emptyWidth,
        'closed app to leave the dock');
    samples = stop();
    check(itemFor(app) === null, 'the closed app left the dock');
    const closedWidth = dock.dash._background.width;
    check(closedWidth === emptyWidth, `the dock shrank back (${closedWidth})`);
    checkAnimated(samples, 'closing an app', fullWidth, emptyWidth);
    vws.switchMonitor(primary, 0, {animate: false});
    await Scripting.waitLeisure();
    console.log('dock test: all checks passed');
}

// Several windows of one app: a dot per window (up to 4), opaque ones (on
// screen) first; the focused app is tinted; clicking it again opens the
// window picker with all its windows in opening order; clicking a window
// there slides to its workspace; dragging one onto the desktop brings it
// here.
// Minimizing the window shrinks it into its app's dock icon (not the
// monitor's top-left corner); it ends minimized.
// The overview's preview of a window, or null.
function overviewPreview(win) {
    const find = actor => {
        if (actor.metaWindow === win && actor.constructor.name.includes('WindowPreview'))
            return actor;
        for (const child of actor.get_children()) {
            const found = find(child);
            if (found)
                return found;
        }
        return null;
    };
    return find(Main.layoutManager.overviewGroup);
}

// Entering the overview, the minimized window grows out of its dock icon
// into its place; leaving it, it shrinks back into the icon.
// After an edge push, the pointer moving up beside the pill (not over it)
// doesn't keep the dock up, and the window below gets it; over the pill it
// does keep it up.
async function testSlideDuration() {
    const {dock} = Main;
    const {menu} = Main.panel.statusArea.quickSettings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const hideAgain = () => waitFor(() => isHidden(), 'the dock to hide again', 4000);

    check(turtleSettings.get_int('dock-slide-duration') === 200,
        'the dock slides for 200 ms by default');
    turtleSettings.set_int('dock-slide-duration', 800);
    dock._reveal();
    check(dock.get_transition('translation-y')?.duration === 800,
        `dock-slide-duration sets how long it slides (${dock.get_transition('translation-y')?.duration})`);
    await waitFor(() => isShown(), 'the slow dock to show');
    await hideAgain();

    turtleSettings.set_int('dock-slide-duration', 0);
    dock._reveal();
    check(isShown() && !dock.get_transition('translation-y'), 'at 0 it shows at once');
    await hideAgain();
    turtleSettings.reset('dock-slide-duration');

    // Animations off (Settings → Appearance): no slide, and popups come and
    // go without a fade or scale.
    iface.set_boolean('enable-animations', false);
    await waitFor(() => !St.Settings.get().enable_animations, 'animations to turn off');
    dock._reveal();
    check(isShown() && !dock.get_transition('translation-y'),
        'with animations off the dock shows at once');
    menu.open(BoxPointer.PopupAnimation.FULL);
    const box = menu._boxPointer;
    const moving = () => ['opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y']
        .filter(name => box.get_transition(name));
    check(box.visible && box.opacity === 255 && moving().length === 0,
        `and a popup opens without a fade or scale (opacity ${box.opacity}, ${moving()})`);
    menu.close(BoxPointer.PopupAnimation.FULL);
    check(!box.visible && moving().length === 0, 'and closes without one');
    iface.reset('enable-animations');
    await waitFor(() => St.Settings.get().enable_animations, 'animations to turn on');
    await hideAgain();
}

async function testPointerBesidePill(window) {
    const dock = Main.dock;
    const m = Main.layoutManager.primaryMonitor;
    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    pointerAt = [m.x + m.width / 2, m.y + m.height / 3];
    await moveTo(...pointerAt, 1);

    dock._reveal();
    await waitFor(() => isShown(), 'the edge push to reveal the dock');
    const pill = dock._getPillRect();
    const beside = [Math.max(m.x + 20, pill.x - 150), pill.y + pill.height / 2];
    check(beside[0] < pill.x, `a point left of the pill (${beside[0]} < ${pill.x})`);
    await moveTo(...beside, 8);
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...beside);
    check(!dock.contains(picked),
        `the dock doesn't catch the pointer beside its pill (${picked})`);
    const windowActor = window.get_compositor_private();
    check(picked !== null && windowActor.contains(picked),
        `the window below gets the pointer beside the pill (${picked})`);
    check(!dock.dash.hover, 'beside the pill doesn\'t count as hovering the dock');
    await screenshot('02b2-pointer-beside-pill');
    await waitFor(() => isHidden(), 'the dock to hide with the pointer beside it', 3000);
    check(isHidden(), 'the dock hides with the pointer resting beside its pill');

    // Over the pill it stays up past the reveal timeout, then hides once
    // the pointer leaves.
    dock._reveal();
    await waitFor(() => isShown(), 'the edge push to reveal the dock again');
    await moveTo(pill.x + pill.width / 2, pill.y + pill.height - 2, 6);
    check(dock.dash.hover, 'the pill\'s bottom edge counts as hovering the dock');
    await Scripting.sleep(2000);
    check(isShown(), 'the dock stays up while the pointer is over its pill');
    await moveTo(m.x + m.width / 2, m.y + m.height / 3, 6);
    await waitFor(() => isHidden(), 'the dock to hide once the pointer leaves', 3000);
    check(isHidden(), 'the dock hides once the pointer leaves its pill');
}

async function testOverviewFromIcon(win, app) {
    const icon = Main.dock.itemRect(itemFor(app).child._delegate.icon.icon);
    const iconCenter = [icon.x + icon.width / 2, icon.y + icon.height / 2];
    const sample = () => {
        const preview = overviewPreview(win);
        if (!preview?.mapped)
            return null;
        const [x, y] = preview.get_transformed_position();
        const [width, height] = preview.get_transformed_size();
        // (Before its first allocation it has no size.)
        if (!Number.isFinite(width + x + y) || width <= 0)
            return null;
        return {
            width,
            distance: Math.hypot(x + width / 2 - iconCenter[0], y + height / 2 - iconCenter[1]),
        };
    };
    const describe = samples => samples.map(s =>
        `${Math.round(s.width)}@${Math.round(s.distance)}`).join(' ');

    const settings = St.Settings.get();
    settings.slow_down_factor = 4;
    let stop = startSampling(sample);
    await showOverview();
    let samples = stop().filter(Boolean);
    const end = sample();
    console.log(`dock test: overview in (width@distance): ${describe(samples)}`);
    check(end !== null && end.width > icon.width * 2,
        `in the overview the minimized window has its place (width ${Math.round(end?.width ?? 0)})`);
    check(samples.length > 2 && samples[0].width <= icon.width + 2 && samples[0].distance < icon.width,
        `entering the overview it starts at the dock icon (${describe(samples.slice(0, 1))})`);
    check(samples.every((s, i) => i === 0 || s.distance >= samples[i - 1].distance - 1),
        'it moves steadily away from the icon');

    stop = startSampling(sample);
    await hideOverview();
    samples = stop().filter(Boolean);
    settings.slow_down_factor = 1;
    console.log(`dock test: overview out (width@distance): ${describe(samples)}`);
    const last = samples[samples.length - 1];
    check(samples.length > 2 && last.width < icon.width * 2 && last.distance < icon.width,
        `leaving the overview it shrinks back into the dock icon (${describe([last ?? {width: 0, distance: 0}])})`);
    check(win.minimized, 'the window stays minimized');
}

async function testMinimizeIntoIcon(win, app) {
    const actor = win.get_compositor_private();
    const iconActor = itemFor(app)?.child._delegate.icon.icon;
    check(iconActor !== null && iconActor !== undefined, 'the app\'s dock icon exists');
    const icon = Main.dock.itemRect(iconActor);
    const iconCenter = [icon.x + icon.width / 2, icon.y + icon.height / 2];
    const startCenter = [actor.x + actor.width / 2, actor.y + actor.height / 2];
    const distance = ([x, y]) => Math.hypot(x - iconCenter[0], y - iconCenter[1]);

    // Where it is drawn, whether it scales or bends (turtle/genie.js).
    const stop = startSampling(() => {
        const r = screenRect(actor);
        return {scale: r.w / actor.width, center: [r.x + r.w / 2, r.y + r.h / 2]};
    });
    win.minimize();
    const [ok, geom] = win.get_icon_geometry();
    check(ok, 'the minimizing window has an icon geometry');
    check(ok && Math.abs(geom.x - icon.x) <= 1 && Math.abs(geom.y - icon.y) <= 1 &&
        Math.abs(geom.width - icon.width) <= 1 && Math.abs(geom.height - icon.height) <= 1,
        `its icon geometry is the dock icon (${geom.x},${geom.y} ${geom.width}x${geom.height} ` +
        `vs ${Math.round(icon.x)},${Math.round(icon.y)} ${Math.round(icon.width)}x${Math.round(icon.height)})`);
    // Mutter runs the effect on its next showing pass.
    await waitFor(() => Main.wm._minimizing.has(actor), 'the minimize animation to start');
    await waitFor(() => !Main.wm._minimizing.has(actor), 'the minimize animation to end');
    const samples = stop();
    const mid = samples.filter(s => s.scale > 0.05 && s.scale < 0.95);
    console.log(`dock test: minimize (scale@distance): ${mid.map(s =>
        `${s.scale.toFixed(2)}@${Math.round(distance(s.center))}`).join(' ')}`);
    check(mid.length > 0, 'the window shrinks part-way while minimizing');
    check(mid.length > 0 && mid.every(s => distance(s.center) < distance(startCenter)),
        'mid-animation, the window is closer to the dock icon than where it started');
    const last = mid[mid.length - 1];
    check(last && distance(last.center) < distance(startCenter) / 2,
        `it ends up near the icon (${Math.round(distance(last?.center ?? startCenter))}px ` +
        `of ${Math.round(distance(startCenter))}px)`);
    check(win.minimized, 'the window is minimized');

    // A window that fills the screen (as maximized windows do on a single
    // monitor with the turtle panel) still shrinks into its icon; stock
    // only fades it.
    win.unminimize();
    await waitFor(() => !Main.wm._unminimizing.has(actor) && actor.visible &&
        actor.scale_x === 1 && !actor.transform_set, 'the window to unminimize');
    win.is_monitor_sized = () => true;
    let track = trackMinScreenScale(actor);
    win.minimize();
    await waitFor(() => !actor.visible, 'the screen-sized window to minimize');
    let minScale = track();
    delete win.is_monitor_sized;
    check(minScale < 0.5, `a screen-sized window shrinks into the icon too (to ${minScale.toFixed(2)})`);

    // A fullscreen window too, and it grows back out of the icon.
    win.unminimize();
    await waitFor(() => !Main.wm._unminimizing.has(actor) && actor.visible &&
        actor.scale_x === 1 && !actor.transform_set, 'the window to unminimize');
    win.make_fullscreen();
    await waitFor(() => win.is_fullscreen(), 'the window to go fullscreen');
    await Scripting.sleep(300);
    track = trackMinScreenScale(actor);
    win.minimize();
    await waitFor(() => win.minimized && !actor.visible, 'the fullscreen window to minimize');
    minScale = track();
    check(minScale < 0.5, `a fullscreen window shrinks into its icon (to ${minScale.toFixed(2)})`);
    track = trackMinScreenScale(actor);
    win.unminimize();
    await waitFor(() => Main.wm._unminimizing.has(actor), 'the unminimize animation to start');
    await waitFor(() => !Main.wm._unminimizing.has(actor), 'the unminimize animation to end');
    minScale = track();
    check(minScale < 0.5, `and grows back out of it (from ${minScale.toFixed(2)})`);
    win.unmake_fullscreen();
    await waitFor(() => !win.is_fullscreen(), 'the window to leave fullscreen');
    await Scripting.sleep(300);
    // Minimized, as the next test expects.
    win.minimize();
    await waitFor(() => win.minimized && !actor.visible, 'the window to minimize again');
}

// Show Previews (the default): clicking an app with only one window just
// focuses it, no picker.
async function testSingleWindowClick(app, win) {
    const dock = Main.dock;
    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const m = Main.layoutManager.primaryMonitor;
    pointerAt = [m.x + m.width / 2, m.y + m.height / 3];
    await moveTo(...pointerAt, 1);
    check(appWindows(app).length === 1, 'the app has one window');
    global.display.unset_input_focus(global.display.get_current_time_roundtrip());
    await Scripting.sleep(200);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await clickAt(actorCenter(itemFor(app).child._delegate));
    await waitFor(() => global.display.focus_window === win,
        'clicking an app with one window to focus it');
    await Scripting.sleep(300);
    check(!dock.apps.picker && global.display.focus_window === win,
        'Show Previews: an app with one window is focused, no picker');
    await moveTo(m.x + m.width / 2, m.y + m.height / 3, 4);
}

// Scrolling the wheel over the dock switches the primary monitor's
// workspace (dock-scroll-workspaces), and does nothing while it is off.
async function testScrollWorkspaces(icon) {
    const dock = Main.dock;
    const vws = Main.virtualWorkspaces;
    const primary = Main.layoutManager.primaryIndex;
    const scroll = direction => pointer.notify_discrete_scroll(now(), direction,
        Clutter.ScrollSource.WHEEL);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await moveTo(...actorCenter(icon()), 8);
    await Scripting.sleep(200);
    const before = vws.getActive(primary);
    const back = before > 0;
    const target = before + (back ? -1 : 1);
    check(target < vws.getCount(primary), `a workspace to scroll to (${before} -> ${target})`);
    scroll(back ? Clutter.ScrollDirection.UP : Clutter.ScrollDirection.DOWN);
    await waitFor(() => vws.getActive(primary) === target, 'scrolling over the dock to switch workspaces');
    check(vws.getActive(primary) === target,
        `scrolling over the dock switches the workspace (${before} -> ${vws.getActive(primary)})`);
    await waitFor(() => !vws.isSwitching(primary), 'the switch to end', 5000);
    await Scripting.sleep(300);

    turtleSettings.set_boolean('dock-scroll-workspaces', false);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await moveTo(...actorCenter(icon()), 4);
    await Scripting.sleep(200);
    scroll(back ? Clutter.ScrollDirection.DOWN : Clutter.ScrollDirection.UP);
    await Scripting.sleep(600);
    check(vws.getActive(primary) === target && !vws.isSwitching(primary),
        'with dock-scroll-workspaces off, scrolling over the dock does nothing');
    turtleSettings.reset('dock-scroll-workspaces');
    await Scripting.sleep(200);
}

async function testSeveralWindows(app, first) {
    const dock = Main.dock;
    const vws = Main.virtualWorkspaces;
    const tracker = Shell.WindowTracker.get_default();
    const primary = Main.layoutManager.primaryIndex;
    const settings = St.Settings.get();
    const icon = () => itemFor(app)?.child._delegate;
    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const m = Main.layoutManager.primaryMonitor;
    pointerAt = [m.x + m.width / 2, m.y + m.height / 3];
    await moveTo(...pointerAt, 1);

    // The picker checks below are for Focus First (focus, then the picker);
    // the other click actions are checked at the end.
    turtleSettings.set_string('dock-click-action', 'focus-first');
    first.activate(global.display.get_current_time_roundtrip());
    await Scripting.sleep(300);
    check(tracker.focus_app === app && icon().has_style_class_name('turtle-focused'),
        'the focused app\'s icon is tinted');
    check(appItems().filter(i => i.child._delegate.has_style_class_name('turtle-focused')).length === 1,
        'only the focused app is tinted');
    global.display.unset_input_focus(global.display.get_current_time_roundtrip());
    await Scripting.sleep(300);
    check(!icon().has_style_class_name('turtle-focused'), 'no tint without a focused app');

    for (let i = 0; i < 4; i++)
        await Scripting.createTestWindow({width: 360, height: 240});
    await Scripting.waitTestWindows();
    await Scripting.sleep(800);
    const windows = appWindows(app);
    check(windows.length === 5 && windows[0] === first,
        `five windows of the app, the first opened first (${windows.length})`);
    check(windows.every((w, i) => i === 0 || w.get_stable_sequence() > windows[i - 1].get_stable_sequence()),
        'appWindows() lists them in opening order');
    let dots = dotOpacities(app);
    check(dots.length === 4 && dots.every(o => o === 255),
        `five windows on screen: four opaque dots (${dots})`);

    const home = vws.getActive(primary);
    check(vws.moveWindowTo(windows[1], primary, home + 1), 'one window moves to the next workspace');
    windows[2].minimize();
    await Scripting.sleep(400);
    dots = dotOpacities(app);
    check(dots.length === 4 && dots.slice(0, 3).every(o => o === 255) && dots[3] < 255,
        `three on screen, two not: three opaque dots, then a dimmed one (${dots})`);
    await screenshot('09-several-windows');

    // First click on an unfocused app: stock (its most recent window).
    windows[3].activate(global.display.get_current_time_roundtrip());
    await Scripting.sleep(200);
    global.display.unset_input_focus(global.display.get_current_time_roundtrip());
    await Scripting.sleep(200);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await clickAt(actorCenter(icon()));
    await waitFor(() => global.display.focus_window === windows[3],
        'clicking the unfocused app to focus its most recent window');
    check(!dock.apps.picker && global.display.focus_window === windows[3],
        'clicking the unfocused app focuses its most recent window, no picker');
    // Clicking it again: the picker.
    await clickAt(actorCenter(icon()));
    await waitFor(() => dock.apps.picker?.actor.visible, 'the window picker to open');
    await Scripting.sleep(400);
    const picker = dock.apps.picker;
    const items = picker.items;
    // Grouped by workspace (this one's first, here), in opening order in
    // each: 0, 2 (minimized), 3, 4 | 1.
    const order = [0, 2, 3, 4, 1];
    check(items.length === 5 && items.every((item, i) => item.metaWindow === windows[order[i]]),
        `the picker lists all five windows by workspace, in opening order in each (${
            items.map(item => windows.indexOf(item.metaWindow))})`);
    const separators = picker._list.get_children()
        .filter(c => c.has_style_class_name('turtle-window-picker-separator'));
    check(separators.length === 1 && picker._list.get_child_at_index(4) === separators[0],
        'a line parts the two workspaces\' windows');
    const minimized = items.map(item => item.has_style_class_name('turtle-minimized'));
    check(minimized.join() === 'false,true,false,false,false',
        `only the minimized window's title is dimmed (${minimized})`);
    const previewOpacity = items.map(item => item._frameClip.opacity);
    check(previewOpacity[1] < 128 && previewOpacity.every((o, i) => i === 1 || o === 255),
        `only the minimized window's preview is translucent (${previewOpacity})`);
    const current = items.map(item => item.has_style_class_name('turtle-current'));
    check(current.join() === 'true,false,true,true,false',
        `the titles of this workspace's open windows are bold, not the minimized one's (${current})`);
    check(!picker.scrollView.hscrollbar_visible,
        'five windows fit: no scrollbar');
    check(dock.isShown, 'the dock stays shown under the picker');
    const [, iconY] = icon().get_transformed_position();
    const [, pickerY] = picker.actor.get_transformed_position();
    check(pickerY + picker.actor.height <= iconY + 4, 'the picker opens above the icon');
    await screenshot('10-window-picker');

    // Clicking a window on another workspace slides there.
    settings.slow_down_factor = 4;
    await moveTo(...actorCenter(items[order.indexOf(1)]), 6);
    await Scripting.sleep(60);
    button(true);
    await Scripting.sleep(40);
    button(false);
    await Scripting.sleep(80);
    check(vws.getActive(primary) === vws.getWorkspaceOf(windows[1]) && vws.isSwitching(primary),
        'clicking a window on another workspace switches there with a slide');
    settings.slow_down_factor = 1;
    await waitFor(() => !vws.isSwitching(primary), 'the slide to end', 5000);
    await Scripting.sleep(100);
    check(!dock.apps.picker && vws.isWindowShown(windows[1]) &&
        global.display.focus_window === windows[1],
    'the picker closed and the window is shown and focused');

    // Dragging a window from the picker onto the desktop brings it to this
    // workspace (here: one on the workspace left behind).
    const target = windows[0];
    check(!vws.isWindowShown(target), 'the first window is on the other workspace now');
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await clickAt(actorCenter(icon()));
    await waitFor(() => dock.apps.picker?.actor.visible, 'the picker to open again');
    await Scripting.sleep(150);
    const item = dock.apps.picker.items[0];
    await dragTo(actorCenter(item._clone), [m.x + m.width / 2, m.y + m.height / 3]);
    await waitFor(() => vws.getWorkspaceOf(target) === vws.getActive(primary) && vws.isWindowShown(target),
        'dropped window to arrive on current workspace');
    check(vws.getWorkspaceOf(target) === vws.getActive(primary) && vws.isWindowShown(target),
        'dropped on the desktop, the window comes to the current workspace');
    check(global.display.focus_window === target, 'and is focused');
    check(!dock.apps._picker, 'the picker is gone after the drag');
    await screenshot('11-dropped-on-desktop');

    // Show Previews: the first click on an unfocused app opens the picker.
    turtleSettings.set_string('dock-click-action', 'show-previews');
    global.display.unset_input_focus(global.display.get_current_time_roundtrip());
    await Scripting.sleep(200);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await clickAt(actorCenter(icon()));
    await waitFor(() => dock.apps.picker?.actor.visible,
        'Show Previews: clicking an unfocused app with several windows to open the picker');
    check(dock.apps.picker?.items.length === 5 && tracker.focus_app !== app,
        'Show Previews: the picker opens on the first click, nothing focused');
    await screenshot('12-show-previews');
    dock.apps.picker.close();
    await waitFor(() => !dock.apps.picker, 'the picker to close');
    await Scripting.sleep(300);

    // Show Previews: a double click focuses the most recently used window
    // (the picker the first click opened closes).
    const recent = app.get_windows().find(w => windows.includes(w));
    global.display.unset_input_focus(global.display.get_current_time_roundtrip());
    await Scripting.sleep(200);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await moveTo(...actorCenter(icon()), 8);
    await Scripting.sleep(120);
    for (let i = 0; i < 2; i++) {
        button(true);
        await Scripting.sleep(50);
        button(false);
        await Scripting.sleep(90);
    }
    await waitFor(() => global.display.focus_window === recent && !dock.apps.picker,
        'Show Previews: a double click to focus the most recent window');
    check(global.display.focus_window === recent && !dock.apps.picker,
        `Show Previews: a double click focuses the most recent window (${recent.get_title()}), no picker`);
    await Scripting.sleep(300);
    check(!dock.apps.picker, 'the release of the double click doesn\'t open the picker again');

    // Focus Only: never a picker, even on the focused app.
    turtleSettings.set_string('dock-click-action', 'focus-only');
    target.activate(global.display.get_current_time_roundtrip());
    await Scripting.sleep(200);
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    for (let i = 0; i < 2; i++)
        await clickAt(actorCenter(icon()));
    await Scripting.sleep(400);
    check(!dock.apps._picker && tracker.focus_app === app,
        'Focus Only: clicking the focused app keeps it focused, no picker');
    turtleSettings.reset('dock-click-action');

    await testAppMenu(app, icon);
    await testScrollWorkspaces(icon);

    windows[2].unminimize();
    await Scripting.waitLeisure();
    await testDotCounts(app, windows, icon);
    await testPickerScroll(app, windows, icon);
}

// The dock's app menu (turtle/appMenu.js): open windows, Pin to Dock /
// Unpin, an App Details submenu, "Quit N Windows".
async function testAppMenu(app, icon) {
    const dock = Main.dock;
    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    await moveTo(...actorCenter(icon()), 8);
    await Scripting.sleep(120);
    pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(60);
    pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
    const menu = () => icon()._menu;
    await waitFor(() => menu()?.isOpen, 'the app menu to open');
    const labels = menu()._getMenuItems()
        .filter(item => item.visible && item.label)
        .map(item => item.label.text);
    const n = appWindows(app).length;
    check(menu().actor.has_style_class_name('turtle-dock-app-menu'), 'the dock uses Turtle\'s app menu');
    check(labels.includes(`Quit ${n} Windows`), `Quit says how many windows (${labels})`);
    check(!labels.includes('Pin to Dash') && !labels.includes('App Details…'),
        `no stock Pin to Dash or App Details item (${labels})`);
    // (The test windows' app may have no .desktop file, nor the VM Software.)
    const submenu = menu()._detailsSubmenu.menu._getMenuItems()
        .filter(i => i.visible).map(i => i.label.text);
    const desktop = !!app.app_info?.get_filename();
    check(submenu.includes('Show Desktop File') === desktop,
        `Show Desktop File in App Details only with a .desktop file (${desktop}: ${submenu})`);
    check(labels.includes('App Details') === submenu.length > 0,
        `the App Details submenu shows when it has items (${submenu})`);
    menu()._detailsSubmenu.setSubmenuShown(true);
    await Scripting.sleep(300);
    await screenshot('12b-app-menu');
    menu().close();
    await waitFor(() => !menu().isOpen, 'the app menu to close');
    await Scripting.sleep(300);
}

// Wait until the app's dots are these opacities (255 or dimmed).
async function waitDots(app, expected, what) {
    const shape = dots => dots.map(o => o === 255 ? 'on' : o < 255 ? 'off' : '?').join();
    await waitFor(() => shape(dotOpacities(app)) === expected.join(), what);
    check(shape(dotOpacities(app)) === expected.join(),
        `${what} (${dotOpacities(app)})`);
}

// Dots stand for counts (dockApps.js): a switch between workspaces with as
// many of the app's windows changes nothing; with windows elsewhere the
// last dot stays dimmed. And quick-workspace-scroll.
async function testDotCounts(app, windows, icon) {
    const dock = Main.dock;
    const vws = Main.virtualWorkspaces;
    const primary = Main.layoutManager.primaryIndex;
    const settings = St.Settings.get();
    const [w0, w1, w2, w3, w4] = windows;
    // (one at a time: emptied workspaces go away, renumbering the others)
    const place = (w, delta) => vws.moveWindowTo(w, primary, vws.getActive(primary) + delta);
    [[w0, 0], [w1, 0], [w2, 1], [w3, 1], [w4, 2]].forEach(([w, d]) => place(w, d));
    await Scripting.sleep(300);
    const c = vws.getActive(primary);
    check([w0, w1, w2, w3, w4].map(w => vws.getWorkspaceOf(w) - c).join() === '0,0,1,1,2',
        'two windows here, two on the next workspace, one past it');
    await waitDots(app, ['on', 'on', 'off', 'off'], 'two of five on screen: two opaque dots');

    // 2 -> 2: the dots hold still through the switch.
    settings.slow_down_factor = 4;
    vws.switchMonitor(primary, c + 1);
    const seen = new Set();
    const start = Date.now();
    while (Date.now() - start < 3000) {
        if (vws.isSwitching(primary))
            seen.add(dotOpacities(app).join());
        else if (seen.size > 0)
            break;
        await Scripting.sleep(10);
    }
    settings.slow_down_factor = 1;
    await waitFor(() => !vws.isSwitching(primary), 'the switch to end', 5000);
    check(seen.size === 1 && [...seen][0] === '255,255,90,90',
        `switching between two workspaces with two windows each, the dots stay (${[...seen].join(' | ')})`);

    // Four on screen, one elsewhere: the last dot stays dimmed.
    const here = vws.getActive(primary);
    vws.moveWindowTo(w0, primary, here);
    vws.moveWindowTo(w1, primary, here);
    await waitDots(app, ['on', 'on', 'on', 'off'],
        'four of five on screen: three opaque dots and a dimmed one for the other');
    vws.moveWindowTo(w4, primary, vws.getActive(primary));
    await waitDots(app, ['on', 'on', 'on', 'on'], 'all five on screen: four opaque dots');

    // Wheel switching over the dock: two steps 40 ms apart take one
    // workspace by default (the second waits for the first), two with
    // quick-workspace-scroll (the slide turns toward the second).
    [[w1, 1], [w2, 2], [w3, 3]].forEach(([w, d]) => place(w, d));
    await Scripting.sleep(300);
    const base = vws.getActive(primary);
    check(vws.getCount(primary) >= base + 3, `workspaces to scroll through (${base} of ${vws.getCount(primary)})`);
    const scrollTwice = async () => {
        dock.revealForDrag();
        await waitFor(() => isShown(), 'the dock to show');
        await moveTo(...actorCenter(icon()), 4);
        await Scripting.sleep(200);
        for (let i = 0; i < 2; i++) {
            pointer.notify_discrete_scroll(now(), Clutter.ScrollDirection.DOWN,
                Clutter.ScrollSource.WHEEL);
            await Scripting.sleep(40);
        }
    };
    settings.slow_down_factor = 3;
    await scrollTwice();
    await waitFor(() => !vws.isSwitching(primary), 'the switch to end', 5000);
    check(vws.getActive(primary) === base + 1,
        `default: two quick wheel steps switch one workspace (${base} -> ${vws.getActive(primary)})`);
    vws.switchMonitor(primary, base, {animate: false});
    await Scripting.sleep(300);

    turtleSettings.set_boolean('quick-workspace-scroll', true);
    await scrollTwice();
    check(vws.isSwitching(primary) && vws.getActive(primary) === base,
        'quick: the slide is still running after both steps (no commit in between)');
    await waitFor(() => !vws.isSwitching(primary), 'the switch to end', 5000);
    check(vws.getActive(primary) === base + 2,
        `quick: two quick wheel steps switch two workspaces (${base} -> ${vws.getActive(primary)})`);
    settings.slow_down_factor = 1;
    turtleSettings.reset('quick-workspace-scroll');
    vws.switchMonitor(primary, base, {animate: false});
    await Scripting.sleep(300);
}

// Too many windows to fit: the picker stays on the monitor, its list
// scrolls (the wheel too) and opens scrolled to this workspace's windows.
async function testPickerScroll(app, windows, icon) {
    const dock = Main.dock;
    const vws = Main.virtualWorkspaces;
    const primary = Main.layoutManager.primaryIndex;
    const m = Main.layoutManager.primaryMonitor;
    const themeScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const room = m.width / themeScale - 96;
    // (more than fit at full size: a preview, its padding and the
    // spacing, see the stylesheet)
    const count = Math.ceil(room / (176 + 24)) + 3;
    for (let i = appWindows(app).length; i < count; i++)
        await Scripting.createTestWindow({width: 320, height: 200});
    await Scripting.waitTestWindows();
    await Scripting.sleep(800);
    const all = appWindows(app);
    check(all.length === count, `${count} windows of the app (${all.length})`);
    const ws = vws.getActive(primary);
    for (const w of all)
        vws.moveWindowTo(w, primary, ws);
    // The current workspace's windows: the last group.
    const mine = [all[0], all[1]];
    for (const w of mine)
        vws.moveWindowTo(w, primary, ws + 1);
    await Scripting.sleep(200);
    vws.switchMonitor(primary, ws + 1, {animate: false});
    await Scripting.sleep(500);

    dock.revealForDrag();
    await waitFor(() => isShown(), 'the dock to show');
    dock.apps.openPicker(icon());
    await waitFor(() => dock.apps.picker?.actor.visible, 'the crowded picker to open');
    await Scripting.sleep(500);
    const picker = dock.apps.picker;
    const items = picker.items;
    const adjustment = picker.scrollView.hadjustment;
    const [px] = picker.actor.get_transformed_position();
    const [pw] = picker.actor.get_transformed_size();
    check(px >= m.x && px + pw <= m.x + m.width,
        `the picker stays on the monitor (${Math.round(px)}..${Math.round(px + pw)} of ${m.width})`);
    const [itemWidth] = items[0].get_transformed_size();
    check(itemWidth >= 176 * themeScale,
        `the previews keep their size (an item ${Math.round(itemWidth)} wide)`);
    // The list reaches the popup's sides (its fade goes to the edges).
    const content = picker.box.get_allocation_box();
    const view = picker.scrollView.get_allocation_box();
    check(view.x1 <= 2 * themeScale && content.get_width() - view.x2 <= 2 * themeScale,
        `the list reaches the popup's sides (${view.x1.toFixed(1)}, ` +
        `${(content.get_width() - view.x2).toFixed(1)} px in)`);
    const hbar = picker.scrollView.get_children().find(c => c instanceof St.ScrollBar &&
        c.orientation === Clutter.Orientation.HORIZONTAL);
    check(hbar?.opacity === 0, `the scrollbar is hidden until it scrolls (${hbar?.opacity})`);
    const vbar = picker.scrollView.get_children().find(c => c instanceof St.ScrollBar &&
        c.orientation === Clutter.Orientation.VERTICAL);
    check(vbar && !vbar.visible, 'no vertical scrollbar');
    // (St counts it as shown, and keeps the right edge's fade its width
    // short of the edge, st_scroll_view_get_bar_offsets())
    check(vbar.get_width() === 0,
        `the hidden vertical scrollbar takes nothing off the right fade (${vbar.get_width()} wide)`);
    check(adjustment.upper > adjustment.page_size + 1 && picker.scrollView.hscrollbar_visible,
    `the list scrolls (${Math.round(adjustment.page_size)} of ${Math.round(adjustment.upper)})`);
    check(items.length === count && items.at(-2).metaWindow === mine[0] && items.at(-1).metaWindow === mine[1],
        'this workspace\'s windows come last here (the other workspace comes first)');
    check(items.slice(0, -2).every((item, i, list) => i === 0 ||
        item.metaWindow.get_stable_sequence() > list[i - 1].metaWindow.get_stable_sequence()),
    'the other workspace\'s windows are in opening order');
    const shown = item => {
        const box = item.get_allocation_box();
        return box.x1 >= adjustment.value - 1 &&
            box.x2 <= adjustment.value + adjustment.page_size + 1;
    };
    check(adjustment.value > 0 && shown(items.at(-1)) && shown(items.at(-2)),
        `it opens scrolled to this workspace's windows (at ${Math.round(adjustment.value)} ` +
        `of ${Math.round(adjustment.upper)}, page ${Math.round(adjustment.page_size)}; ` +
        `theirs ${[items.at(-2), items.at(-1)].map(i => {
            const b = i.get_allocation_box();
            return `${Math.round(b.x1)}..${Math.round(b.x2)}`;
        })})`);
    check(items.at(-1).has_style_class_name('turtle-current') &&
        !items[0].has_style_class_name('turtle-current'),
    'only this workspace\'s titles are bold');
    await screenshot('13-picker-scrolled');

    const before = adjustment.value;
    await moveTo(...actorCenter(items.at(-1)), 6);
    await Scripting.sleep(100);
    pointer.notify_discrete_scroll(now(), Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL);
    await Scripting.sleep(50);
    const midWheel = adjustment.value;
    await Scripting.sleep(300);
    check(adjustment.value < before && midWheel > adjustment.value,
        `the wheel glides the list sideways (${Math.round(before)} -> ` +
        `${Math.round(midWheel)} -> ${Math.round(adjustment.value)})`);
    check(hbar.opacity > 0, `the scrollbar shows while it scrolls (${hbar.opacity})`);
    // (both edges fade, right to the popup's sides)
    await screenshot('13b-picker-mid-scroll');
    await waitFor(() => hbar.opacity === 0, 'the scrollbar to hide again', 3000);

    // A two-finger touchpad flick, up or down, scrolls it sideways and
    // glides on after the fingers lift.
    adjustment.value = 0;
    await Scripting.sleep(100);
    for (let i = 0; i < 4; i++) {
        pointer.notify_scroll_continuous(now(), 0, 3, Clutter.ScrollSource.FINGER,
            Clutter.ScrollFinishFlags.NONE);
        await Scripting.sleep(16);
    }
    pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
        Clutter.ScrollFinishFlags.VERTICAL);
    await Scripting.sleep(30);
    const lifted = adjustment.value;
    const max = adjustment.upper - adjustment.page_size;
    check(lifted > 0 && lifted < max - 20,
        `the fingers scroll the list sideways (${Math.round(lifted)} of ${Math.round(max)})`);
    await waitFor(() => adjustment.value > lifted + 20 || adjustment.value >= max - 0.5,
        'the list to glide on after a flick');
    await Scripting.sleep(1200);
    const rest = adjustment.value;
    await Scripting.sleep(200);
    check(adjustment.value === rest && !adjustment.get_transition('value'),
        `then it slows to a stop (${Math.round(lifted)} -> ${Math.round(rest)})`);

    // Scrolling steadily, the scrollbar shows right away (not easing in
    // again on every step).
    await waitFor(() => hbar.opacity === 0, 'the scrollbar to hide after the glide', 3000);
    adjustment.value = 0;
    await Scripting.sleep(100);
    const fadeIn = [];
    for (let i = 0; i < 25; i++) {
        pointer.notify_scroll_continuous(now(), 0, 0.5, Clutter.ScrollSource.FINGER,
            Clutter.ScrollFinishFlags.NONE);
        await Scripting.sleep(8);
        fadeIn.push(hbar.opacity);
    }
    pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
        Clutter.ScrollFinishFlags.VERTICAL);
    check(fadeIn.at(-1) === 255 && fadeIn.slice(Math.floor(fadeIn.length / 2)).every(o => o === 255),
        `scrolling steadily, the scrollbar shows at once (opacity ${fadeIn.join(',')})`);
    picker.close();
    await waitFor(() => !dock.apps.picker, 'the picker to close');
    await Scripting.sleep(300);
}
