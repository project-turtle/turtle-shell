// media: wallpaper=f45-01-day.png
// media: slow=4
// Mac-style windows: Bring Forward with Dim Background Windows, and Drag
// From Background.
//  - Text Editor is in front; Files waits behind it, dimmed.
//  - A click on Files (on a file) only brings it forward and clears its dim:
//    the file isn't selected or opened. Text Editor dims in turn, and a click
//    on it brings it back.
//  - A file dragged straight out of Files, still behind, drops on Text
//    Editor, which opens it: Files never jumps in front of the drop target.
//
// TURTLE_MEDIA_PROBE=1 records the starting layout only, to measure
// positions.
import GLib from 'gi://GLib';

import {openEditor, openFiles, prepare, settings, waitFor, windowsOf} from '../common.js';

const FILES = [60, 80, 640, 440];
const EDITOR = [580, 170, 640, 430];
// In the Files window (frame-relative, measured from a probe): a file to
// click (Budget 2027.csv) and the one to drag (Meeting Notes.txt).
const CLICK_FILE = [91, 118];
const DRAG_FILE = [395, 118];

export async function record({R, Main, Scripting}) {
    const probe = GLib.getenv('TURTLE_MEDIA_PROBE') === '1';
    const turtle = settings('org.gnome.shell.turtle');
    turtle.set_string('background-click', 'bring-forward');
    turtle.set_boolean('dim-background-windows', true);
    turtle.set_double('dim-darkness', 0.3); // reads at card size
    turtle.set_boolean('drag-without-bringing-forward', true);
    // Its hover delay runs on wall-clock time: slowed down x6, the file
    // would rest "long enough" on Files itself on the way out and lift it.
    turtle.set_boolean('bring-forward-while-dragging', false);
    await prepare();
    await Scripting.sleep(300);
    console.log(`media: bring forward ${Main.backgroundClick?.constructor.name}, ` +
        `hook ${(await import('gi://Shell')).default.util_get_background_click_hook_state()}`);

    const files = await openFiles('Documents', FILES);
    const editor = await openEditor('Documents/Trip Notes.md', EDITOR);
    editor.activate(global.get_current_time());
    await waitFor(() => global.display.focus_window === editor, 'Text Editor in front');
    await R.glide(300, 590, 10);
    await R.wait(800);

    await R.start();
    await R.wait(probe ? 200 : 700);
    if (probe)
        return;

    const f = files.get_frame_rect();
    const inFiles = ([x, y]) => [f.x + x, f.y + y];
    const order = () => global.display.sort_windows_by_stacking([files, editor])
        .map(w => w.get_wm_class().split('.').pop()).join(' < ');

    // Bring Forward: the click only raises Files.
    R.mark('bring-forward');
    await R.click(...inFiles(CLICK_FILE), {glideMs: 750});
    await waitFor(() => global.display.focus_window === files, 'Files to come forward', 4000)
        .catch(e => console.log(e.message));
    console.log(`media: after the click on Files: ${order()}, selected ${
        files.get_title()}`);
    await R.wait(1100);

    // And back: a click on Text Editor's text.
    const e = editor.get_frame_rect();
    await R.click(e.x + e.width - 160, e.y + e.height - 120, {glideMs: 650});
    await waitFor(() => global.display.focus_window === editor, 'Text Editor to come forward', 4000)
        .catch(err => console.log(err.message));
    await R.wait(900);

    // Drag From Background: Meeting Notes.txt out of Files (behind) onto
    // Text Editor.
    const [dx, dy] = inFiles(DRAG_FILE);
    await R.glide(dx, dy, 700);
    await R.wait(200);
    R.mark('drag');
    await R.press();
    await R.wait(120);
    await R.glide(dx + 12, dy + 8, 150);
    await R.glide(dx + 60, dy + 30, 250);
    console.log(`media: drag started: ${order()}, focus ${global.display.focus_window?.get_wm_class()}`);
    await R.glide(e.x + e.width / 2 + 40, e.y + e.height / 2 + 20, 900);
    await R.wait(400);
    console.log(`media: over Text Editor: ${order()}`);
    const titles = () => windowsOf('org.gnome.TextEditor').map(w => w.get_title()).join(', ');
    const before = titles();
    await R.release();
    await waitFor(() => titles() !== before, 'Text Editor to open the dropped file', 8000)
        .catch(err => console.log(err.message));
    console.log(`media: after the drop: ${order()}, editor ${titles()}`);
    await R.wait(1400);
    await R.glide(300, 590, 700);
    await R.wait(300);
}
