// Entry point run by vm-run-test.sh inside a throwaway Turtle VM:
// imports clips/<TURTLE_CLIP>.js and records it with recorder.js.
// Started by docs/media/scripts/capture.sh; never run it on a real machine.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

const HERE = GLib.path_get_dirname(import.meta.url.replace('file://', ''));

export var METRICS = {};

export async function run() {
    const clip = GLib.getenv('TURTLE_CLIP');
    const outDir = GLib.getenv('TURTLE_CLIP_OUT') || `${GLib.path_get_dirname(HERE)}/out/${clip}`;
    const slow = parseFloat(GLib.getenv('TURTLE_CLIP_SLOW') || '6');
    const {createHarness} = await import(`file://${GLib.getenv('TURTLE_HARNESS') || '/home/dev/turtle-tools/scenarios/lib/harness.js'}`);
    const {createRecorder} = await import(`file://${HERE}/recorder.js`);
    const mod = await import(`file://${HERE}/clips/${clip}.js`);

    const H = createHarness(`media-${clip}`);
    await H.init({
        disableAutoExit: true,
        edgeTiling: true,
        twoMonitors: !!mod.TWO_MONITORS,
        park: true,
    });
    const R = createRecorder(H, {outDir, slow});
    const cleanups = [];
    try {
        await mod.record({H, R, Main, Scripting, Clutter, Meta, Gio, GLib, cleanups, HERE});
    } finally {
        await R.stop({
            monitors: Main.layoutManager.monitors.map(m => ({x: m.x, y: m.y, width: m.width, height: m.height})),
        });
        for (const c of cleanups.reverse()) {
            try {
                // eslint-disable-next-line no-await-in-loop
                await c();
            } catch (e) {
                console.log(`media: cleanup failed: ${e.message}`);
            }
        }
        await Scripting.sleep(200);
    }
}
