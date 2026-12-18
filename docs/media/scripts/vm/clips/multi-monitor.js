// media: wallpaper=f45-01-night.png
// media: slow=8
// Multi-monitor: two monitors side by side. The left one switches
// workspaces on its own while the right one (with its workspace pill) stays
// put; the overview shows each monitor's own strip; a window is dragged
// from the left monitor into a gap of the right monitor's strip, which
// makes a new workspace there. Back on the desktop, a window dragged by its
// titlebar up to the top bar's workspace indicator drops the strip below
// it, and goes to the other workspace there.
import Meta from 'gi://Meta';

import {center, openEditor, openFiles, prepare, waitFor} from '../common.js';

export const TWO_MONITORS = true;

function previewOf(Main, win) {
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

export async function record({R, H, Main, Scripting}) {
    await H.applyLayout('side-by-side');
    await prepare();
    const vws = Main.virtualWorkspaces;
    const controls = Main.overview._overview.controls;
    const stripOf = m => m === Main.layoutManager.primaryIndex
        ? controls._thumbnailsBox : controls._workspacesDisplay._workspacesViews[m]._thumbnails;
    const [m0, m1] = Main.layoutManager.monitors;

    // Left monitor: Files + Text Editor on its first workspace, Files on
    // its second. Right monitor: Text Editor, and Files on a second one.
    const pictures = await openFiles('Pictures', [m0.x + 90, 90, 640, 420]);
    const notes = await openEditor('Documents/Trip Notes.md', [m0.x + 620, 170, 560, 400]);
    const docs = await openFiles('Documents', [m0.x + 200, 110, 820, 480]);
    vws.moveWindowTo(docs, 0, 1, {animate: false});
    const readme = await openEditor('Projects/turtle-shell/README.md', [m1.x + 160, 80, 900, 520]);
    readme.move_to_monitor?.(1);
    await Scripting.sleep(300);
    const music = await openFiles('Music', [m1.x + 300, 140, 640, 420]);
    music.move_to_monitor?.(1);
    await Scripting.sleep(300);
    vws.moveWindowTo(music, 1, 1, {animate: false});
    await Scripting.sleep(500);
    pictures.activate(global.get_current_time());
    notes.raise?.();
    await R.glide(m0.x + 640, 560, 10);
    await R.wait(500);
    console.log(`media: counts m0=${vws.getCount(0)} m1=${vws.getCount(1)} active=${vws.getActive(0)},${vws.getActive(1)}`);

    await R.start();
    await R.wait(400);
    R.mark('switch');
    vws.switchMonitor(0, 1);
    await waitFor(() => !vws.isSwitching(0), 'the left monitor to switch');
    await R.wait(700);
    vws.switchMonitor(0, 0);
    await waitFor(() => !vws.isSwitching(0), 'the left monitor to switch back');
    await R.wait(500);

    R.mark('overview');
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview', 15000);
    await R.wait(500);

    // Drag Trip Notes into the gap between the right monitor's thumbnails.
    const preview = previewOf(Main, notes);
    const [px, py] = center(preview);
    await R.glide(px, py, 600);
    R.mark('drag');
    await R.press();
    await R.wait(150);
    await R.glide(px + 30, py - 30, 200);
    const strip = stripOf(1);
    const gap = () => {
        const [a, b] = strip._thumbnails;
        const [ax, ay] = a.get_transformed_position();
        const [aw, ah] = a.get_transformed_size();
        const [bx] = b.get_transformed_position();
        return [Math.round((ax + aw + bx) / 2), Math.round(ay + ah / 2)];
    };
    await R.glide(...gap(), 900);
    await waitFor(() => strip.slot?.mapped, 'the slot to open', 3000).catch(() => {});
    await R.wait(500);
    await R.glide(...gap(), 100);
    await R.release();
    await R.wait(900);
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide', 15000);
    await R.wait(500);
    console.log(`media: notes on m${notes.get_monitor()} ws ${vws.getWorkspaceOf(notes)}`);

    // Drag Pictures by its titlebar up to the top bar's workspace indicator:
    // the strip drops below it; release on the second workspace.
    const fr = pictures.get_frame_rect();
    const [hx, hy] = [fr.x + 110, fr.y + 20];
    await R.glide(hx, hy, 600);
    R.mark('titlebar-drag');
    await R.press();
    await R.wait(120);
    await R.glide(hx + 8, hy + 6, 120);
    await R.glide(hx + 20, hy + 14, 120);
    if (!Main.windowDrop.dragging) {
        console.log('media: no move grab from the titlebar press; starting one');
        const backend = global.stage.get_context().get_backend();
        pictures.begin_grab_op(Meta.GrabOp.MOVING, backend.get_pointer_sprite(global.stage),
            global.display.get_current_time_roundtrip(), null);
    }
    const indicator = Main.panel.statusArea.workspaceIndicator;
    const [ix, iy] = center(indicator);
    await R.glide(ix - 40, iy + 70, 650);
    await R.glide(ix, iy, 350);
    await waitFor(() => Main.windowDrop.strip, 'the workspace strip to drop', 4000)
        .catch(e => console.log(e.message));
    await R.wait(450);
    const thumb = Main.windowDrop.strip?._thumbnails?.[1];
    if (thumb) {
        const [tx, ty] = center(thumb);
        await R.glide(tx, ty, 600);
        await R.wait(350);
    }
    await R.release();
    await R.wait(1100);
    console.log(`media: pictures on m${pictures.get_monitor()} ws ${vws.getWorkspaceOf(pictures)}`);
    await R.glide(m0.x + 640, 560, 600);
    await R.wait(300);
}
