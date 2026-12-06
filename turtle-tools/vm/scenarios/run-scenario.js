// Configurable starting-condition scenario runner for turtle-shell VMs.
// Invoked via: ./turtle vm probe <scenario> [--eval <js>] [--bg striped]
//
// Supported scenarios (TURTLE_SCENARIO):
//   dual-side-by-side       2 monitors side-by-side, 2 GTK windows
//   stacked-primary-bottom  2 monitors stacked vertically (secondary above primary)
//   stacked-primary-top     2 monitors stacked vertically (primary above secondary)
//   scaled-2x               200% HiDPI scaling on primary monitor
//   overview-transition     maximized + normal window, opens overview & captures shots
//   fullscreen-dual         fullscreen window on primary, normal window on secondary
//   real-apps               turtle mode with pre-launched Nautilus + Text Editor

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createHarness} from './lib/harness.js';

export var METRICS = {};

export async function run() {
    const scenario = GLib.getenv('TURTLE_SCENARIO') || 'dual-side-by-side';
    const evalFile = GLib.getenv('TURTLE_EVAL_FILE') || '';
    const evalCode = GLib.getenv('TURTLE_EVAL_CODE') || '';

    const H = createHarness(`scenario-${scenario}`);
    const spawned = [];

    try {
        await H.init({
            disableAutoExit: true,
            edgeTiling: true,
            twoMonitors: scenario !== 'scaled-2x',
            park: true,
        });

        // Ensure 2 virtual monitors when needed via Scripting helper if only 1 exists.
        if (scenario !== 'scaled-2x' && Main.layoutManager.monitors.length < 2) {
            // Note: headless shell starts with 1 monitor unless a second is added by the driver;
            // log monitor count clearly so caller knows.
            console.log(`scenario: started with ${Main.layoutManager.monitors.length} monitor(s)`);
        }

        switch (scenario) {
        case 'dual-side-by-side': {
            await H.applyLayout('side-by-side');
            const a = await H.spawnGtkWindow('AppA', {appId: 'org.turtle.ScenarioA'});
            const b = await H.spawnGtkWindow('AppB', {appId: 'org.turtle.ScenarioB'});
            spawned.push(a, b);
            if (Main.layoutManager.monitors.length >= 2)
                b.window.move_to_monitor(1);
            await H.settle(300);
            await H.screenshot('ready');
            break;
        }
        case 'stacked-primary-bottom': {
            await H.applyLayout('stacked-primary-bottom');
            const a = await H.spawnGtkWindow('BottomApp', {appId: 'org.turtle.ScenarioBottom'});
            spawned.push(a);
            a.window.move_to_monitor(Main.layoutManager.primaryIndex);
            await H.settle(300);
            await H.screenshot('ready');
            break;
        }
        case 'stacked-primary-top': {
            await H.applyLayout('stacked-primary-top');
            const a = await H.spawnGtkWindow('TopApp', {appId: 'org.turtle.ScenarioTop'});
            spawned.push(a);
            a.window.move_to_monitor(Main.layoutManager.primaryIndex);
            await H.settle(300);
            await H.screenshot('ready');
            break;
        }
        case 'scaled-2x': {
            await H.applyLayout('scaled-2x');
            const a = await H.spawnGtkWindow('HiDPIApp', {appId: 'org.turtle.ScenarioHiDPI'});
            spawned.push(a);
            await H.settle(300);
            await H.screenshot('ready');
            break;
        }
        case 'overview-transition': {
            const a = await H.spawnGtkWindow('OverviewApp', {appId: 'org.turtle.ScenarioOverview'});
            spawned.push(a);
            await H.settle(300);
            await H.screenshot('desktop');
            Main.overview.show();
            await Scripting.sleep(100);
            await H.screenshot('overview-mid');
            await H.settle(400);
            await H.screenshot('overview-open');
            Main.overview.hide();
            await H.settle(400);
            break;
        }
        case 'fullscreen-dual': {
            await H.applyLayout('side-by-side');
            const a = await H.spawnGtkWindow('FullscreenApp', {appId: 'org.turtle.ScenarioFS'});
            const b = await H.spawnGtkWindow('SideApp', {appId: 'org.turtle.ScenarioSide'});
            spawned.push(a, b);
            a.window.move_to_monitor(Main.layoutManager.primaryIndex);
            a.window.make_fullscreen();
            if (Main.layoutManager.monitors.length >= 2)
                b.window.move_to_monitor(1 - Main.layoutManager.primaryIndex);
            await H.settle(400);
            await H.screenshot('fullscreen');
            break;
        }
        case 'real-apps': {
            await H.settle(500);
            await H.screenshot('ready');
            break;
        }
        default:
            throw new Error(`unknown scenario: ${scenario}`);
        }

        // Optional custom probe code (imported module or inline async body).
        if (evalFile) {
            const mod = await import(`file://${evalFile}`);
            if (typeof mod.probe === 'function')
                await mod.probe({H, Main, Scripting, Clutter, Meta, spawned});
            else if (typeof mod.default === 'function')
                await mod.default({H, Main, Scripting, Clutter, Meta, spawned});
        } else if (evalCode) {
            const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
            const fn = new AsyncFunction('H', 'Main', 'Scripting', 'Clutter', 'Meta', 'spawned', evalCode);
            await fn(H, Main, Scripting, Clutter, Meta, spawned);
        }

        H.dumpState('done');
        await H.screenshot('final');
    } finally {
        for (const s of spawned)
            s.close();
        await Scripting.sleep(150);
    }
}
