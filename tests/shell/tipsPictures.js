// turtle-shell: the Tips pictures and their player (data/tips/). Runs
// tipsPicturesApp.js, a GTK app that checks the player, in the headless
// shell, takes the screenshots it asks for, and fails on anything GTK or its
// SVG player complains about.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, screenshot} = createTestHelpers('tipsPictures', {shotPrefix: 'tips'});

const readLine = stream => new Promise((resolve, reject) => {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (_stream, result) => {
        try {
            resolve(stream.read_line_finish_utf8(result)[0]);
        } catch (e) {
            reject(e);
        }
    });
});

const testWindow = () => global.display.list_all_windows().find(w => w.title === 'tips-pictures-test');

/** @returns {void} */
export async function run() {
    await Scripting.disableHelperAutoExit();
    await Scripting.waitLeisure();
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');
    Main.messageTray.bannerBlocked = true;

    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
    });
    // (its warnings are checked below, they needn't abort it)
    launcher.unsetenv('G_DEBUG');
    launcher.setenv('GTK_A11Y', 'none', true);
    const app = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('tipsPicturesApp.js');
    const proc = launcher.spawnv(['gjs', '-m', app.get_path()]);
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const failures = [];
    let done = false;
    try {
        /* eslint-disable no-await-in-loop */
        for (;;) {
            const line = await readLine(stdout);
            if (line === null)
                break;
            console.log(`tipsPictures app: ${line}`);
            if (line === 'done')
                done = true;
            else if (/^FAIL|WARNING|CRITICAL|Error/.test(line))
                failures.push(line);
            if (line.startsWith('shot ')) {
                const rect = testWindow()?.get_frame_rect();
                check(rect?.width > 0 && rect?.height > 0, 'the app has a window');
                await screenshot(line.slice(5));
                proc.get_stdin_pipe().write_all('\n', null);
            }
        }
        /* eslint-enable no-await-in-loop */
    } finally {
        proc.force_exit();
    }
    check(failures.length === 0, `the player works (${failures.join(' | ') || 'no complaints'})`);
    check(done, 'the app ran to the end');
}
