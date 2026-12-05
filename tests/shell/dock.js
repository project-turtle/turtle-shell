/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks the native dock (js/ui/dock.js) in a headless shell
// and saves screenshots to $TURTLE_SCREENSHOT_DIR (if set).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

export var METRICS = {};

const screenshotDir = GLib.getenv('TURTLE_SCREENSHOT_DIR');

function check(condition, message) {
    if (!condition)
        throw new Error(`dock test failed: ${message}`);
    console.log(`dock test ok: ${message}`);
}

async function screenshot(name) {
    if (!screenshotDir)
        return;

    await Scripting.waitLeisure();
    const file = Gio.File.new_for_path(`${screenshotDir}/${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Shell.Screenshot().screenshot(false, stream);
    stream.close(null);
    console.log(`dock test: saved ${file.get_path()}`);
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

function testWindows() {
    // The headless shell only has the windows this test creates.
    return global.get_window_actors().map(a => a.meta_window);
}

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    console.log(`dock test: start (overview visible: ${Main.overview.visible})`);
    // Let the startup animation (which ends in the overview) settle first.
    if (Main.layoutManager._startingUp)
        await waitForSignal(Main.layoutManager, 'startup-complete', 10000);
    await Scripting.sleep(1000);
    await hideOverview();

    const {dock} = Main;
    const monitor = Main.layoutManager.primaryMonitor;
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
    await Scripting.sleep(800);
    const small = testWindows()[0];
    small.move_frame(true, monitor.x, monitor.y + Main.panel.height);
    await Scripting.sleep(800);
    check(isShown(), 'dock stays shown when no window overlaps it');

    // A maximized window uses the full height and the dock gets out of its way.
    await Scripting.createTestWindow({maximized: true});
    await Scripting.waitTestWindows();
    await Scripting.sleep(800);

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
    await Scripting.sleep(500);
    check(isShown(), 'edge pressure reveals the dock over the window');
    await screenshot('02b-revealed');
    await Scripting.sleep(2000);
    check(isHidden(), 'revealed dock hides again without the pointer');

    // Minimizing the window brings the dock back.
    maximized.minimize();
    await Scripting.sleep(800);
    check(isShown(), 'dock returns when the overlapping window is minimized');
    maximized.unminimize();
    await Scripting.sleep(800);
    check(isHidden(), 'dock hides again when the window is restored');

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
    await Scripting.sleep(800);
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
    await Scripting.sleep(500);
    check(isHidden(), 'dock hides again after leaving the overview');

    // Fullscreen windows hide the dock.
    maximized.make_fullscreen();
    await Scripting.sleep(800);
    check(!dock.visible, 'dock hides for a fullscreen window');
    await screenshot('05-fullscreen');
    maximized.unmake_fullscreen();
    await Scripting.sleep(800);
    check(dock.visible, 'dock actor is visible again after leaving fullscreen');

    // Lock screen: the shield must cover the dock, and the dock empties.
    const {uiGroup, screenShieldGroup} = Main.layoutManager;
    const children = uiGroup.get_children();
    check(children.indexOf(dock) < children.indexOf(screenShieldGroup),
        'dock is stacked below the screen shield');
    Main.sessionMode.pushMode('unlock-dialog');
    await Scripting.sleep(300);
    check(!dock.dash.visible, 'dock dash is hidden in the unlock-dialog session mode');
    Main.sessionMode.popMode('unlock-dialog');
    await Scripting.sleep(300);
    check(dock.dash.visible, 'dock dash returns after unlocking');

    await Scripting.destroyTestWindows();
    await Scripting.sleep(500);
    console.log('dock test: all checks passed');
}
