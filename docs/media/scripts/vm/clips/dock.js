// media: wallpaper=amber-d.png
// media: slow=8
// Dock: an empty desktop. The pinned Documents folder opens its popup, and
// a text file dragged out of it onto Text Editor's icon opens there (real
// Wayland file drag and drop). Files has two windows, both on other
// workspaces: its icon opens the window picker, and a preview dragged out
// onto the desktop grows into the window and lands on this workspace.
//
// TURTLE_MEDIA_PROBE=1 records the popup and the picker, without the drags,
// to measure positions.
import GLib from 'gi://GLib';

import {center, openFiles, prepare, spawn, waitFor, windowsOf} from '../common.js';

// "Meeting Notes.txt" in the Documents popup, relative to the popup
// window's frame (measured from a probe).
const NOTES_IN_POPUP = [168, 94];

export async function record({R, Main, Scripting, cleanups}) {
    const probe = GLib.getenv('TURTLE_MEDIA_PROBE') === '1';
    await prepare({folders: ['Documents', 'Downloads']});
    const dock = Main.dock;
    const vws = Main.virtualWorkspaces;

    // The VM's private test bus can't D-Bus-activate apps, and Text Editor
    // is DBusActivatable: open the files dropped on its icon the way its
    // Exec line would.
    const dockDrop = Main.dockDrop;
    const launchApp = dockDrop._launchApp;
    dockDrop._launchApp = (app, uris) => {
        if (app.get_id() !== 'org.gnome.TextEditor.desktop')
            return launchApp.call(dockDrop, app, uris);
        return spawn(['gnome-text-editor', ...uris]);
    };
    cleanups.push(() => {
        dockDrop._launchApp = launchApp;
    });

    // Files has two windows, on the second and third workspaces.
    const pictures = await openFiles('Pictures', [190, 90, 640, 430]);
    vws.moveWindowTo(pictures, 0, 1, {animate: false});
    await Scripting.sleep(300);
    const downloads = await openFiles('Downloads', [330, 130, 720, 440]);
    vws.moveWindowTo(downloads, 0, 2, {animate: false});
    await Scripting.sleep(600);
    console.log(`media: workspaces ${vws.getCount(0)}, active ${vws.getActive(0)}, ` +
        `pictures on ${vws.getWorkspaceOf(pictures)}, downloads on ${vws.getWorkspaceOf(downloads)}`);
    await waitFor(() => dock.isShown, 'the dock to show on the empty desktop');
    await R.glide(900, 330, 10);
    await R.wait(500);

    await R.start();
    await R.wait(500);

    // The pinned Documents folder: its popup.
    const folder = dock.folders.getFolderItems()[0];
    const [fx, fy] = center(folder);
    R.mark('folder');
    await R.click(fx, fy, {glideMs: 700});
    const popup = Main.dockFolders;
    await waitFor(() => popup?.isOpen && popup.window?.get_compositor_private()?.visible,
        'the folder popup', 8000);
    await R.wait(700);
    const pf = popup.window.get_frame_rect();
    console.log(`media: popup frame ${pf.x},${pf.y} ${pf.width}x${pf.height}`);

    const editorIcon = dock.getAppItems().find(i => i.app.get_id() === 'org.gnome.TextEditor.desktop');
    const er = editorIcon.rect;
    const editorAt = [Math.round(er.x + er.width / 2), Math.round(er.y + er.height / 2)];
    if (probe) {
        await R.glide(pf.x + NOTES_IN_POPUP[0], pf.y + NOTES_IN_POPUP[1], 400);
        await R.wait(300);
        return;
    }

    // Drag Meeting Notes.txt onto Text Editor's icon.
    const [nx, ny] = [pf.x + NOTES_IN_POPUP[0], pf.y + NOTES_IN_POPUP[1]];
    await R.glide(nx, ny, 550);
    await R.wait(250);
    R.mark('file-drag');
    await R.press();
    await R.wait(120);
    await R.glide(nx + 12, ny + 10, 160);
    await R.glide(nx + 40, ny + 60, 250);
    await R.glide(editorAt[0], editorAt[1] - 6, 800);
    await R.glide(...editorAt, 200);
    await R.wait(450);
    const editorsBefore = windowsOf('org.gnome.TextEditor').length;
    await R.release();
    await waitFor(() => windowsOf('org.gnome.TextEditor').length > editorsBefore,
        'Text Editor to open the dropped file', 15000).catch(e => console.log(e.message));
    // On the right, out of the way of the Files window brought over later
    // (moved at once, while it's still fading in).
    const editor = windowsOf('org.gnome.TextEditor')[0];
    editor?.move_resize_frame(false, 700, 96, 540, 420);
    if (editor)
        await waitFor(() => editor.get_compositor_private()?.visible, 'Text Editor to show', 5000).catch(() => {});
    editor?.move_resize_frame(false, 700, 96, 540, 420);
    await R.wait(1300);
    const er2 = editor?.get_frame_rect();
    console.log(`media: editor ${editor?.get_title()} at ${er2?.x},${er2?.y} ${er2?.width}x${er2?.height}`);

    // Files: two windows elsewhere, so its icon opens the window picker.
    const files = dock.getAppItems().find(i => i.app.get_id() === 'org.gnome.Nautilus.desktop');
    const r = files.rect;
    R.mark('picker');
    await waitFor(() => dock.isShown, 'the dock', 4000).catch(() => {});
    await R.click(r.x + r.width / 2, r.y + r.height / 2, {glideMs: 650});
    await waitFor(() => dock.apps?.picker, 'the window picker', 5000);
    await R.wait(1100);

    // Drag the Pictures window's preview out onto the desktop.
    const picker = dock.apps.picker;
    const item = findItem(picker, pictures);
    if (!item)
        throw new Error('media: no picker preview for the Pictures window');
    const [ix, iy] = center(item);
    await R.glide(ix, iy - 10, 500);
    await R.wait(200);
    R.mark('picker-drag');
    await R.press();
    await R.wait(100);
    await R.glide(ix + 10, iy - 30, 200);
    await R.glide(ix + 40, iy - 200, 600);
    await R.glide(360, 320, 700);
    await R.wait(450);
    await R.release();
    await waitFor(() => vws.getWorkspaceOf(pictures) === vws.getActive(0), 'Pictures to land here', 5000)
        .catch(e => console.log(e.message));
    await R.wait(1400);
    console.log(`media: pictures on ${vws.getWorkspaceOf(pictures)} (active ${vws.getActive(0)}) at ` +
        `${JSON.stringify(pictures.get_frame_rect())}`);
    await R.glide(900, 330, 600);
    await R.wait(400);
}

function findItem(picker, window) {
    const walk = actor => {
        if (actor.metaWindow === window)
            return actor;
        for (const child of actor.get_children()) {
            const found = walk(child);
            if (found)
                return found;
        }
        return null;
    };
    return walk(picker.actor ?? picker._list);
}
