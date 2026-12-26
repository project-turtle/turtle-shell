/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks the dock's pinned folders and their popups
// (js/ui/turtle/dockFolders.js) in a headless shell, with the real GTK popup of the
// dock helper and real GTK drags driven by virtual input devices:
//  - the folder section after Show Apps, from the dock-folders setting;
//  - the popup: placement, newest first, opening a file, Escape, clicking
//    the icon again, another icon, a window, the desktop; focus handling;
//  - dragging a file out of the popup onto another folder (move);
//  - dragging files from an app onto a folder (move, Ctrl: copy), and
//    into an open popup;
//  - holding a file over a folder icon opens its popup without the focus, to
//    drop it on a folder in it; dragging a popup's file onto a folder in it,
//    or onto an app icon (the popup makes room for the window picker);
//  - pinning a folder dragged from an app, reordering, "Remove from Dock";
//  - each folder's options (sort, limit, view) from its menu: the order and
//    count of what the popup shows, the list view (newest at the bottom,
//    scrolled there), an open popup following a change, options forgotten
//    on unpinning;
//  - the popup is shown only once the helper drew the requested folder at
//    the requested size (no stale frame when switching from a wide popup to
//    a narrow one), and doesn't scroll when all its rows fit.
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as DockDrop from 'resource:///org/gnome/shell/ui/turtle/dockDrop.js';
import * as DockFolders from 'resource:///org/gnome/shell/ui/turtle/dockFolders.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const SOURCE_SCRIPT = GLib.filename_from_uri(
    GLib.Uri.resolve_relative(import.meta.url, 'dockDropSource.js', GLib.UriFlags.NONE))[0];
// The tree's own helper rather than the build's copy (made at configure
// time): a negative test's copied build would still run the original.
const HELPER_SCRIPT = GLib.filename_from_uri(GLib.Uri.resolve_relative(import.meta.url,
    '../../data/turtle-dock-drop-helper.js', GLib.UriFlags.NONE))[0];
const APP_ID = 'turtle-folders-app.desktop';
const ROOT = '/tmp/turtle-dock-folders-test';
const DIR_A = `${ROOT}/Alpha`;
const DIR_B = `${ROOT}/Beta`;
const DIR_PIN = `${ROOT}/Pinned`;
const DIR_MANY = `${ROOT}/Many`;
// Created in this order (the last is the newest): the five newest aren't
// in alphabetical order.
const MANY = [
    'mango', 'fig', 'banana', 'orange', 'cherry', 'lemon', 'grape', 'elder',
    'honeydew', 'lime', 'nectarine', 'papaya', 'quince', 'raspberry',
    'strawberry', 'tangerine', 'ugli', 'vanilla', 'watermelon',
    'pear', 'apple', 'zucchini', 'kiwi', 'date',
].map(n => `${n}.txt`);
const LOOSE = `${ROOT}/loose.txt`;
const UNLOAD_DELAY = 2000; // ms; see FolderPopup.unloadDelay
const uriOf = path => Gio.File.new_for_path(path).get_uri();


const {check, waitFor, screenshot} = createTestHelpers('dockFolders test', {
    shotPrefix: 'folders',
    pollMs: 50,
});

const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

function writeFile(path, text) {
    GLib.file_set_contents(path, text);
}

function writeDesktopFile(id, exec) {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    writeFile(GLib.build_filenamev([dir, id]), [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${id.replace('.desktop', '')}`,
        `Exec=${exec}`,
        'Icon=text-x-generic',
        '',
    ].join('\n'));
}

function center(rect) {
    return [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)];
}

function inside(rect, [x, y]) {
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

// Starts a dockDropSource.js client that drags `path`.
async function spawnSource(path) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.setenv('GSK_RENDERER', 'cairo', true);
    launcher.setenv('GTK_A11Y', 'none', true);
    const client = Meta.WaylandClient.new_subprocess(global.context, launcher,
        ['gjs', '-m', SOURCE_SCRIPT, path]);
    // It keeps the client's end of the connection open otherwise, and with it
    // the window of a client that exited, until it is garbage collected.
    launcher.close();
    const proc = client.get_subprocess();

    const source = {proc, lines: [], window: null};
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const read = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line = null;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch {}
        if (line === null)
            return;
        console.log(`dockFolders test: source ${line}`);
        source.lines.push(line);
        read();
    });
    read();

    const id = global.display.connect('window-created', (_d, window) => {
        if (window.get_client_type() === Meta.WindowClientType.WAYLAND &&
            client.owns_window(window))
            source.window = window;
    });
    try {
        await waitFor(() => source.window && source.lines.includes('SRC ready'),
            'the drag source', 15000);
    } finally {
        global.display.disconnect(id);
    }
    await Scripting.sleep(500);
    return source;
}

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this.keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.x = 0;
        this.y = 0;
    }

    async move(x, y, delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        this.x = x;
        this.y = y;
        await Scripting.sleep(delay);
    }

    async button(pressed, button = Clutter.BUTTON_PRIMARY) {
        this.pointer.notify_button(GLib.get_monotonic_time(), button,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await Scripting.sleep(150);
    }

    async click(x, y, button = Clutter.BUTTON_PRIMARY) {
        await this.move(x, y, 200);
        await this.button(true, button);
        await this.button(false, button);
    }

    async key(keyval, pressed) {
        this.keyboard.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(50);
    }

    async tap(keyval) {
        await this.key(keyval, true);
        await this.key(keyval, false);
        await Scripting.sleep(200);
    }

    // Drags from (sx, sy) to target(). `atTarget` runs just before the
    // release.
    async drag([sx, sy], target, {atTarget, steps = 25} = {}) {
        await this.move(sx - 4, sy, 80);
        await this.move(sx, sy, 150);
        await this.button(true);
        for (let i = 1; i <= 5; i++)
            await this.move(sx + i * 4, sy - i * 4); // eslint-disable-line no-await-in-loop
        const [x0, y0] = [this.x, this.y];
        for (let i = 1; i <= steps; i++) {
            const [tx, ty] = target();
            // eslint-disable-next-line no-await-in-loop
            await this.move(x0 + (tx - x0) * i / steps, y0 + (ty - y0) * i / steps);
        }
        await this.move(...target(), 400);
        await atTarget?.();
        await this.button(false);
        await Scripting.sleep(600);
    }
}

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    console.log('dockFolders test: start');
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();
    await Scripting.sleep(1000);

    const input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    for (let i = 0; i < 3; i++)
        await input.move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2, 150);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.animationInProgress && !Main.overview.visible,
            'the overview to hide');
    }

    // Gated by the session mode.
    check(Main.dockFolders === null && !Main.sessionMode.dockFolders &&
        Main.dock.folders === undefined,
    `no dock folders in the '${Main.sessionMode.currentMode}' session mode`);
    check(DockFolders.isAvailable(), 'the org.gnome.shell.turtle schema is installed');

    // Test folders. Files are created in order, so their change times order
    // them (newest first: new, mid, old).
    GLib.spawn_command_line_sync(`rm -rf ${ROOT}`);
    for (const dir of [DIR_A, DIR_B, DIR_PIN, DIR_MANY])
        GLib.mkdir_with_parents(dir, 0o755);
    for (const name of ['old.txt', 'mid.txt', 'new.txt']) {
        writeFile(`${DIR_A}/${name}`, `${name}\n`);
        await Scripting.sleep(30);
    }
    for (const name of MANY) {
        writeFile(`${DIR_MANY}/${name}`, `${name}\n`);
        await Scripting.sleep(15);
    }
    writeFile(LOOSE, 'loose\n');

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const defaults = settings.get_default_value('dock-folders').deepUnpack();
    const downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
    // Test homes have no user-dirs.dirs: then it resolves to nothing.
    check(JSON.stringify(defaults) === '["xdg:DOWNLOAD"]' &&
        DockFolders.resolveEntry('xdg:DOWNLOAD') === (downloads ? uriOf(downloads) : null),
    `the default is the Downloads folder (${downloads})`);
    settings.set_strv('dock-folders', [uriOf(DIR_A), uriOf(DIR_B)]);

    writeDesktopFile(APP_ID, 'true %U');
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(APP_ID), 'the test app', 20000);
    global.settings.set_strv('favorite-apps', [APP_ID]);

    // Turn it on as the turtle mode would (main.js).
    const {dock} = Main;
    Main.sessionMode.dockFileDrop = true;
    const dockDrop = new DockDrop.DockDrop(dock, {helperPath: HELPER_SCRIPT});
    const section = new DockFolders.FolderSection(dock);
    dock.useFolders(section);
    const popup = new DockFolders.FolderPopup(dock, section, dockDrop);
    // Closed for UNLOAD_DELAY, the popup lets go of its folder's files.
    popup.unloadDelay = UNLOAD_DELAY;
    section.setPopup(popup);

    const onMessage = dockDrop._onMessage.bind(dockDrop);
    dockDrop._onMessage = message => {
        if (message.event !== 'motion')
            console.log(`dockFolders test: helper says ${JSON.stringify(message)}`);
        onMessage(message);
    };
    const messages = [];
    dockDrop.connect('helper-message', (_d, message) => messages.push(message));
    const lastSize = () => messages.filter(m => m.event === 'popup-size').at(-1);
    const lastPainted = () => messages.filter(m => m.event === 'popup-painted').at(-1);
    const launched = [];
    const launchTimes = [];
    popup._launchUri = (uri, time) => {
        launched.push(uri);
        launchTimes.push(time);
    };

    await waitFor(() => dockDrop.window && dockDrop.ready && popup.available,
        'the helper and its popup window', 15000);
    const popupWindow = popup.window;
    const popupActor = popupWindow.get_compositor_private();
    await waitFor(() => !popupActor.visible, 'the popup window to hide');

    // How the popup looks the first time it becomes visible after opening
    // (or switching folders): it must already be the helper's frame of the
    // requested folder, at its size.
    const firstShown = [];
    let wasInvisible = true;
    // Whether the helper had drawn the request when the popup started
    // showing (it then grows in from opacity 0).
    const shows = [];
    const show = popup._show.bind(popup);
    popup._show = () => {
        if (popup.openIcon && !popup._shown)
            shows.push(popup.lastPainted?.serial === popup._serial);
        show();
    };
    popupActor.connect('notify::opacity', () => {
        const visible = popupActor.visible && popupActor.opacity > 0 && !!popup.openIcon;
        if (visible && wasInvisible) {
            const frame = popupWindow.get_frame_rect();
            firstShown.push({
                uri: popup.openIcon.uri,
                painted: popup.lastPainted?.serial === popup._serial,
                actor: [popupActor.width, popupActor.height],
                frame: [frame.width, frame.height],
                size: [lastSize()?.width, lastSize()?.height],
            });
        }
        wasInvisible = !visible;
    });
    const checkFirstShown = what => {
        const shown = firstShown.at(-1);
        check(shows.at(-1) === true, `${what}: shown only once the helper drew it`);
        check(shown && shown.painted && shown.actor.join() === shown.frame.join() &&
            shown.frame.join() === shown.size.join(),
        `${what}: first shown once the helper drew it, at its size (${JSON.stringify(shown)})`);
    };
    // No scrolling when every row fits; scrolled to the end when asked.
    const checkScroll = (what, at = 'top') => {
        const {scroll} = lastPainted();
        const fits = scroll.upper <= scroll.pageSize;
        const ok = at === 'top' ? scroll.value === 0 : Math.abs(scroll.value + scroll.pageSize - scroll.upper) < 1 && scroll.value > 0;
        check(ok, `${what}: scrolled to the ${at} (${JSON.stringify(scroll)})`);
        return fits;
    };

    // 1. The section.
    const items = () => section.getFolderItems();
    const iconOf = path => items().find(i => i.child.uri === uriOf(path))?.child;
    const iconAt = path => center(dock.itemRect(iconOf(path).get_parent()));
    await waitFor(() => items().length === 2 && dock.isShown && dock.translation_y === 0 &&
        items().every(i => i.scale_x === 1), 'the folders in the dock');
    const container = dock.dash._dashContainer.get_children();
    check(container.at(-1) === section && container.at(-2) === dock.dash._showAppsIcon,
        'the folders come after Show Apps');
    check(items().map(i => i.child.name).join() === 'Alpha,Beta',
        'one icon per pinned folder, in order');
    check(items().every(i => i.child.icon.iconSize === dock.dash.iconSize),
        `folder icons have the app icon size (${dock.dash.iconSize})`);
    const targets = dock.getDropTargets();
    check(targets.filter(t => t.kind === 'folder').map(t => t.uri).join() ===
        [uriOf(DIR_A), uriOf(DIR_B)].join() && targets.some(t => t.kind === 'app'),
    'apps and folders are drop targets');
    check(popupWindow.skip_taskbar && popupWindow.get_window_type() === Meta.WindowType.UTILITY &&
        !popupWindow.has_focus() && popupActor.get_parent() === popup._holder,
    'the popup window is adopted, unlisted and unfocused');
    await screenshot('dock');

    // A window that has the focus before the popup opens.
    const source = await spawnSource(LOOSE);
    source.window.move_frame(true, monitor.x + 60, monitor.y + 80);
    source.window.activate(global.get_current_time());
    await waitFor(() => source.window.has_focus(), 'the source window to get the focus');

    const openA = async () => {
        await input.click(...iconAt(DIR_A));
        await waitFor(() => popup._shown && popupWindow.has_focus() &&
            popupActor.opacity === 255, 'the popup to open');
        await Scripting.sleep(200);
    };
    const waitClosed = what => waitFor(() => !popup.isOpen && !popupActor.visible,
        `the popup to close (${what})`);

    // The popup grows out of its icon (and later shrinks back into it):
    // samples its drawn width and how far its center is from the icon's.
    const sampleGrowth = () => {
        const samples = [];
        const [ix, iy] = iconAt(DIR_A);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
            if (popupActor.visible && popupActor.opacity > 0) {
                const [x, y] = popupActor.get_transformed_position();
                const [width, height] = popupActor.get_transformed_size();
                samples.push({
                    width,
                    distance: Math.hypot(x + width / 2 - ix, y + height / 2 - iy),
                    opacity: popupActor.opacity,
                });
            }
            return GLib.SOURCE_CONTINUE;
        });
        return () => {
            GLib.source_remove(id);
            console.log(`dock folders test: popup (width@distance/opacity): ${samples.map(
                v => `${Math.round(v.width)}@${Math.round(v.distance)}/${v.opacity}`).join(' ')}`);
            return samples;
        };
    };

    // 2. Click: the popup opens above the icon, newest first.
    const stopOpening = sampleGrowth();
    await openA();
    const opening = stopOpening();
    let frame = popupWindow.get_frame_rect();
    const iconSize = dock.dash.iconSize;
    const openDistance = opening[opening.length - 1]?.distance ?? 0;
    check(opening.length > 2 && opening[0].width < frame.width / 2 &&
        opening[0].distance < openDistance / 2 + iconSize / 2,
    `the popup grows out of its icon (first ${Math.round(opening[0]?.width)} wide, ` +
        `${Math.round(opening[0]?.distance)}px from it; ${frame.width} wide open)`);
    check(opening.every((v, i) => i === 0 || v.width >= opening[i - 1].width - 1),
        'and only grows while opening');
    check(opening[0].opacity < 200 && opening.some(v => v.opacity > 0 && v.opacity < 255),
        `it fades in (first opacity ${opening[0]?.opacity})`);
    const dash = dock.dashRect;
    const [ax] = iconAt(DIR_A);
    check(frame.y + frame.height <= dash.y && dash.y - (frame.y + frame.height) <= 12 &&
        ax >= frame.x && ax < frame.x + frame.width,
    `the popup sits above the icon (${JSON.stringify(frame)}, dash y ${dash.y})`);
    const metrics = lastSize().metrics;
    console.log(`dockFolders test: popup metrics ${JSON.stringify(metrics)}`);
    check(frame.width === 3 * metrics.cellWidth + 2 * metrics.padding &&
        frame.height === metrics.header + metrics.cellHeight + 2 * metrics.padding,
    `3 files: one row of 3 (${frame.width}x${frame.height})`);
    check(checkScroll('one row') && lastPainted().view === 'grid',
        'one row of a grid doesn\'t scroll (the popup is exactly as tall as it)');
    checkFirstShown('opening');
    check(lastSize().names.join() === 'new.txt,mid.txt,old.txt',
        `newest first (${lastSize().names.join()})`);
    check(dock.isShown, 'the dock is shown while the popup is open');
    await screenshot('popup');

    // 3. Clicking a file opens it and closes the popup.
    const cell = (column, row) => {
        const f = popupWindow.get_frame_rect();
        const {padding, header, cellWidth, cellHeight} = lastSize().metrics;
        return [
            f.x + padding + column * cellWidth + cellWidth / 2,
            f.y + padding + header + row * cellHeight + cellHeight / 2,
        ];
    };
    await input.click(...cell(0, 0));
    await waitFor(() => launched.length === 1, 'a file to open');
    check(launched[0] === uriOf(`${DIR_A}/new.txt`), `a click opens the file (${launched[0]})`);
    // The launch carries the click's time, not 0 (older than any click:
    // mutter would refuse the app's activation, "is ready").
    check(launchTimes[0] > 0 && launchTimes[0] === global.display.get_last_user_time(),
        `the launch has the click's time (${launchTimes[0]}, last user time ` +
        `${global.display.get_last_user_time()})`);
    await waitClosed('file opened');
    check(source.window.has_focus(), 'the focus goes back to the window that had it');

    // 4. Escape closes it.
    await openA();
    const stopClosing = sampleGrowth();
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('Escape');
    const closing = stopClosing();
    const lastClosing = closing[closing.length - 1];
    check(closing.length > 2 && lastClosing.width < frame.width / 2 &&
        lastClosing.distance < iconSize * 2,
    `closing, it shrinks back into its icon (last ${Math.round(lastClosing?.width)} wide, ` +
        `${Math.round(lastClosing?.distance)}px from it)`);
    check(lastClosing.opacity < 160, `and fades out (last opacity ${lastClosing?.opacity})`);
    check(source.window.has_focus(), 'Escape closes the popup and gives the focus back');

    // 5. A click on the icon again closes it (and doesn't reopen it).
    await openA();
    await input.click(...iconAt(DIR_A));
    await waitClosed('icon clicked again');
    await Scripting.sleep(500);
    check(!popup.isOpen, 'clicking the icon again closes the popup');

    // 6. Another folder's icon switches the popup; an empty folder says so.
    await openA();
    await input.click(...iconAt(DIR_B));
    await waitFor(() => popup._shown && popup.openIcon === iconOf(DIR_B) &&
        lastSize()?.uri === uriOf(DIR_B), 'the popup of the other folder');
    await Scripting.sleep(300);
    frame = popupWindow.get_frame_rect();
    check(lastSize().names.length === 0 &&
        frame.height === metrics.header + metrics.cellHeight + 2 * metrics.padding,
    'another icon switches the popup to its (empty) folder');
    checkFirstShown('switching folders');
    await screenshot('popup-empty');

    // A file whose name isn't UTF-8 shows, and so does one that arrives while
    // another file in the folder never stops changing.
    const shownInB = () => lastSize()?.uri === uriOf(DIR_B) ? lastSize().names : [];
    const sh = script => GLib.spawn_command_line_async(`bash -c ${GLib.shell_quote(script)}`);
    sh(`touch "$(printf '%s/caf\\351.txt' ${GLib.shell_quote(DIR_B)})"`);
    await waitFor(() => shownInB().length === 1, 'the file with an odd name', 5000);
    sh(`cd ${GLib.shell_quote(DIR_B)} && for i in $(seq 160); do echo $i >> busy.log; sleep 0.05; done`);
    await waitFor(() => shownInB().length === 2, 'the busy file', 5000);
    writeFile(`${DIR_B}/during.txt`, 'x');
    await waitFor(() => shownInB().length === 3,
        'a file added while another keeps changing', 4000);
    check(popup.isOpen, 'odd names and busy folders show');
    await waitFor(() => GLib.file_get_contents(`${DIR_B}/busy.log`)[1].length >= 531, 'the writer to end', 15000);
    for (const name of ['busy.log', 'during.txt'])
        GLib.unlink(`${DIR_B}/${name}`);
    await waitFor(() => shownInB().length === 1, 'the files to go');

    // 7. A click on a window closes it (that window keeps the focus).
    const [wx, wy] = center(source.window.get_frame_rect());
    await input.click(wx, wy);
    await waitClosed('click on a window');
    check(source.window.has_focus(), 'a click on a window closes the popup');

    // 8. A click on the desktop closes it.
    await openA();
    await input.click(monitor.x + monitor.width - 80, monitor.y + monitor.height / 2);
    await waitClosed('click on the desktop');
    check(true, 'a click on the desktop closes the popup');

    // 9. A file dragged out of the popup onto another folder is moved there.
    await openA();
    await input.drag(cell(0, 0), () => iconAt(DIR_B));
    await waitFor(() => exists(`${DIR_B}/new.txt`) && !exists(`${DIR_A}/new.txt`),
        'new.txt to move into Beta');
    check(true, 'a file dragged from a popup onto a folder icon moves there');
    check(popup.isOpen, 'the popup stays open after a drag out of it');
    const liveNames = () => {
        const size = lastSize();
        return size?.live && size.serial === popup._serial ? size.names.join() : null;
    };
    await waitFor(() => liveNames() === 'mid.txt,old.txt', 'the popup to drop the moved file');
    check(true, `the open popup drops a file moved out of it (${lastSize().names.join()})`);

    // 9b. The open popup follows changes made elsewhere, even after a file
    // that came and went at once (a download's temporary file: it stalled
    // Gtk.DirectoryList's monitoring for good).
    writeFile(`${DIR_A}/download.part`, 'part\n');
    GLib.unlink(`${DIR_A}/download.part`);
    await Scripting.sleep(300);
    writeFile(`${DIR_A}/fresh.txt`, 'fresh\n');
    await waitFor(() => liveNames() === 'fresh.txt,mid.txt,old.txt',
        'the popup to show a file added elsewhere');
    const paintedLive = () => lastPainted()?.serial === popup._serial &&
        popupWindow.get_frame_rect().height === lastSize().height;
    await waitFor(paintedLive, 'the popup to redraw');
    check(true, 'a file added while it is open shows up (after one that came and went)');
    Gio.File.new_for_path(`${DIR_A}/fresh.txt`).set_display_name('renamed.txt', null);
    await waitFor(() => liveNames()?.split(',').sort().join() === 'mid.txt,old.txt,renamed.txt',
        'the popup to show the renamed file');
    check(true, `a renamed file shows its new name (${lastSize().names.join()})`);
    // More files than a row: the open popup grows.
    for (const name of ['four.txt', 'five.txt'])
        writeFile(`${DIR_A}/${name}`, `${name}\n`);
    await waitFor(() => lastSize()?.live && lastSize().count === 5, 'five files in the popup');
    await waitFor(paintedLive, 'the popup to redraw at five files');
    frame = popupWindow.get_frame_rect();
    check(frame.width === 3 * metrics.cellWidth + 2 * metrics.padding &&
        frame.height === metrics.header + 2 * metrics.cellHeight + 2 * metrics.padding,
    `the open popup grows to two rows for its new files (${frame.width}x${frame.height})`);
    await screenshot('popup-live');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('after the live changes');

    // Changed while closed: it opens showing the change.
    for (const name of ['renamed.txt', 'four.txt', 'five.txt'])
        GLib.unlink(`${DIR_A}/${name}`);
    writeFile(`${DIR_A}/closed.txt`, 'closed\n');
    await openA();
    check(lastSize().names.join() === 'closed.txt,mid.txt,old.txt',
        `a change while closed shows when reopened (${lastSize().names.join()})`);
    checkFirstShown('reopened after a change');

    // Closed for a while, it lets go of the files; it reads them again.
    const unloadsBefore = messages.filter(m => m.event === 'popup-unloaded').length;
    const closedAt = GLib.get_monotonic_time();
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('before unloading');
    await waitFor(() => messages.filter(m => m.event === 'popup-unloaded').length > unloadsBefore,
        'the closed popup to let go of its files', UNLOAD_DELAY + 5000);
    const unloadedAfter = (GLib.get_monotonic_time() - closedAt) / 1000;
    check(messages.at(-1).uri === uriOf(DIR_A) && unloadedAfter >= UNLOAD_DELAY - 100,
        `closed for ${Math.round(unloadedAfter)} ms, it lets go of Alpha's files`);
    GLib.unlink(`${DIR_A}/closed.txt`);
    await openA();
    check(lastSize().names.join() === 'mid.txt,old.txt',
        `after letting go, it reads the folder again (${lastSize().names.join()})`);
    checkFirstShown('reopened after letting go');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('after reopening');
    // Reopened before the delay: it keeps the files (no unload meanwhile).
    const unloads = messages.filter(m => m.event === 'popup-unloaded').length;
    await openA();
    await Scripting.sleep(UNLOAD_DELAY + 500);
    check(messages.filter(m => m.event === 'popup-unloaded').length === unloads,
        'an open popup keeps its files');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('after keeping its files');

    // 10. Files from an app: Ctrl copies onto a folder, a plain drop moves.
    await input.drag(center(source.window.get_frame_rect()), () => iconAt(DIR_A), {
        atTarget: () => input.key(Clutter.KEY_Control_L, true),
    });
    await input.key(Clutter.KEY_Control_L, false);
    await waitFor(() => exists(`${DIR_A}/loose.txt`), 'the copy into Alpha');
    check(exists(LOOSE), 'Ctrl+drop on a folder copies the file');

    // 11. ...and into an open popup, from another window.
    GLib.unlink(`${DIR_A}/loose.txt`);
    await openA();
    const popupFrame = popupWindow.get_frame_rect();
    await input.drag(center(source.window.get_frame_rect()), () => center(popupFrame), {
        atTarget: () => input.key(Clutter.KEY_Control_L, true),
    });
    await input.key(Clutter.KEY_Control_L, false);
    await waitFor(() => exists(`${DIR_A}/loose.txt`), 'the copy into the popup');
    check(exists(LOOSE) && messages.some(m => m.event === 'popup-drop'),
        'files dragged from a window into an open popup are copied there');
    await waitFor(() => popupWindow.has_focus(), 'the popup to get the focus back');
    check(popup.isOpen, 'the popup stays open after a drop into it');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('after the drop into it');

    // 11b. Held over the icon, a file opens the popup, and drops on a folder
    // in it.
    const SUB = `${DIR_A}/Sub`;
    GLib.mkdir_with_parents(SUB, 0o755);
    GLib.unlink(`${DIR_A}/loose.txt`);
    // (The newest is first.)
    const atSub = () => cell(lastSize().names.indexOf('Sub'), 0);
    const openHeld = async () => {
        await waitFor(() => popup.isOpenForDrag && popup.rect && popupActor.opacity === 255 &&
            lastSize().names.includes('Sub'), 'the popup to open under a held file', 3000);
        await Scripting.sleep(200);
    };
    await input.drag(center(source.window.get_frame_rect()), () => iconAt(DIR_A), {
        atTarget: async () => {
            await openHeld();
            check(!popupWindow.has_focus(), 'a file held over a folder opens its popup, unfocused');
            check(!iconOf(DIR_A).get_parent().label.visible, 'without the icon\'s label over it');
            await input.move(...atSub(), 100);
            await input.move(atSub()[0] + 4, atSub()[1], 500);
            await screenshot('held-subfolder');
            check(popup.isOpenForDrag, 'it stays open under the file');
        },
    });
    await waitFor(() => exists(`${SUB}/loose.txt`) && !exists(LOOSE), 'loose.txt to move into Sub');
    check(messages.filter(m => m.event === 'popup-drop').at(-1).dest === uriOf(SUB),
        'a file dropped on a folder in the popup goes into it');
    await waitClosed('after a drop from a held file');
    check(source.window.has_focus(), 'the focus stays where it was');
    writeFile(LOOSE, 'loose\n');

    // Leaving it closes it, and the drag goes on.
    await input.drag(center(source.window.get_frame_rect()), () => iconAt(DIR_A), {
        atTarget: async () => {
            await openHeld();
            await input.move(monitor.x + monitor.width - 60, monitor.y + 200, 100);
            await waitClosed('a held file left it');
            check(dockDrop._dragActive, 'the popup closes when a held file leaves it');
        },
    });
    await waitFor(() => !dockDrop._dragActive, 'the drag to be over');
    check(exists(LOOSE), 'nothing moved');

    // A file of the popup onto a folder in it, and out through an app's
    // window picker.
    await openA();
    const names = lastSize().names;
    await input.drag(cell(names.indexOf('mid.txt'), 0), atSub);
    await waitFor(() => exists(`${SUB}/mid.txt`) && !exists(`${DIR_A}/mid.txt`),
        'mid.txt to move into Sub');
    check(popup.isOpen, 'a popup\'s file dropped on a folder in it goes there');
    await waitFor(() => liveNames() && !liveNames().includes('mid.txt'), 'the popup to drop mid.txt');
    await Scripting.sleep(300);
    const sourceIcon = () => center(dock.getAppItems()
        .find(({app}) => app.get_windows().includes(source.window)).rect);
    await input.drag(cell(lastSize().names.indexOf('old.txt'), 0), sourceIcon, {
        atTarget: async () => {
            await waitFor(() => dock.apps.picker?.isOpen, 'the picker to open', 3000);
            await waitClosed('a popup\'s file held over an app');
            check(dockDrop._dragActive, 'the popup makes room for the picker, and the drag goes on');
            await input.tap(Clutter.KEY_Escape);
        },
    });
    await waitFor(() => !dock.apps.picker && !dockDrop._dragActive, 'the drag to be over');
    check(exists(`${DIR_A}/old.txt`), 'nothing moved');
    // (as it was)
    GLib.spawn_command_line_sync(`mv ${SUB}/mid.txt ${DIR_A}/mid.txt`);
    GLib.spawn_command_line_sync(`rm -rf ${SUB}`);
    await Scripting.sleep(500);

    await input.drag(center(source.window.get_frame_rect()), () => iconAt(DIR_B));
    await waitFor(() => exists(`${DIR_B}/loose.txt`) && !exists(LOOSE),
        'loose.txt to move into Beta');
    check(true, 'a plain drop on a folder on the same disk moves the file');
    source.proc.force_exit();

    // 12. A folder dragged onto the dock shows the pin slot; dropping it there
    // pins it.
    const folderSource = await spawnSource(DIR_PIN);
    folderSource.window.move_frame(true, monitor.x + 60, monitor.y + 80);
    let slotSeen = false;
    const slotTarget = () => {
        const slot = section._pinSlot;
        if (slot && slot.scale_x === 1) {
            slotSeen = true;
            return center(dock.itemRect(slot));
        }
        // Over the last folder until the slot is there.
        return iconAt(DIR_B);
    };
    await input.drag(center(folderSource.window.get_frame_rect()), slotTarget, {
        atTarget: async () => {
            await waitFor(() => section._pinSlot?.scale_x === 1, 'the pin slot', 3000);
            await input.move(...slotTarget(), 300);
            await screenshot('pin-slot');
        },
    });
    await waitFor(() => settings.get_strv('dock-folders').includes(uriOf(DIR_PIN)),
        'the folder to be pinned');
    check(slotSeen && settings.get_strv('dock-folders').at(-1) === uriOf(DIR_PIN),
        'a folder dropped on the pin slot is pinned at the end');
    await waitFor(() => items().length === 3 && !section._pinSlot, 'the new icon');
    check(exists(DIR_PIN), 'pinning leaves the folder where it is');
    const sourceItem = dock.getAppItems()
        .find(({app}) => app.get_windows().includes(folderSource.window))?.item;
    check(!!sourceItem, 'the source has an icon in the dock');
    folderSource.proc.force_exit();

    // 13. Dragging an icon reorders the folders. (Once the source's icon has
    // left the dock: that moves the folders.)
    await waitFor(() => !dock.dash._box.get_children().includes(sourceItem),
        'the source to leave the dock');
    await Scripting.sleep(500);
    const [frontX, frontY] = iconAt(DIR_A);
    await input.drag(iconAt(DIR_PIN), () => [frontX - 10, frontY], {steps: 15});
    await waitFor(() => settings.get_strv('dock-folders')[0] === uriOf(DIR_PIN),
        'the new order');
    check(settings.get_strv('dock-folders').join() ===
        [uriOf(DIR_PIN), uriOf(DIR_A), uriOf(DIR_B)].join(),
    'dragging the last folder to the front reorders them');
    await screenshot('reordered');

    // 14. Right click: "Remove from Dock".
    await Scripting.sleep(500);
    await input.click(...iconAt(DIR_B), Clutter.BUTTON_SECONDARY);
    const menu = iconOf(DIR_B)._menu;
    await waitFor(() => menu?.isOpen, 'the menu');
    await screenshot('menu');
    const remove = menu._getMenuItems().find(i => i.label?.text === 'Remove from Dock');
    const [rx, ry] = remove.get_transformed_position();
    const [rw, rh] = remove.get_transformed_size();
    await input.click(Math.round(rx + rw / 2), Math.round(ry + rh / 2));
    await waitFor(() => !settings.get_strv('dock-folders').includes(uriOf(DIR_B)),
        'Beta to be unpinned');
    await waitFor(() => items().length === 2, 'the icon to go');
    check(exists(DIR_B), '"Remove from Dock" unpins the folder (and keeps it)');

    // 15. A missing folder stays, dimmed; its popup says so.
    const gone = `${ROOT}/Gone`;
    settings.set_strv('dock-folders', [...settings.get_strv('dock-folders'), uriOf(gone)]);
    await waitFor(() => iconOf(gone)?.missing === true, 'the missing folder');
    check(iconOf(gone).opacity < 255, 'a missing folder is shown dimmed');
    await input.click(...iconAt(gone));
    await waitFor(() => popup._shown && lastSize()?.uri === uriOf(gone), 'its popup');
    check(lastSize().names.length === 0, 'the popup of a missing folder opens (empty)');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed('missing folder');

    // 16. Each folder's options.
    const manyEntry = uriOf(DIR_MANY);
    settings.set_strv('dock-folders', [...settings.get_strv('dock-folders'), manyEntry]);
    await waitFor(() => iconOf(DIR_MANY)?.get_parent().scale_x === 1, 'the Many folder');
    await Scripting.sleep(300);
    const manyIcon = iconOf(DIR_MANY);
    const newest = [...MANY].reverse();
    const painted = () => popup._shown && popupActor.opacity === 255 &&
        lastPainted()?.serial === popup._serial;
    const openMany = async what => {
        await input.click(...iconAt(DIR_MANY));
        await waitFor(painted, `its popup (${what})`);
        await Scripting.sleep(200);
    };
    const closePopup = async what => {
        await input.tap(Clutter.KEY_Escape);
        await waitClosed(what);
    };
    const chrome = () => lastSize().metrics.header + 2 * lastSize().metrics.padding;

    await openMany('defaults');
    check(lastSize().count === MANY.length && lastSize().view === 'grid' &&
        lastSize().names.join() === newest.slice(0, 12).join(),
    `by default all the files (up to 50), newest first, in a grid (${lastSize().names.join()})`);
    frame = popupWindow.get_frame_rect();
    check(frame.width === 6 * metrics.cellWidth + 2 * metrics.padding &&
        frame.height === chrome() + 4 * metrics.cellHeight,
    `24 files: 4 rows of 6 (${frame.width}x${frame.height})`);
    check(checkScroll('a full grid'), 'four rows don\'t scroll either');
    checkFirstShown('the Many popup');
    await screenshot('popup-grid');

    // From this wide popup to a narrow one: never a frame of the wide one.
    await input.click(...iconAt(DIR_A));
    await waitFor(() => painted() && popup.openIcon === iconOf(DIR_A), 'Alpha after Many');
    checkFirstShown('from a wide popup to a narrow one');
    await closePopup('after the narrow one');

    // The menu: Sort By, View As, Show (a submenu of limits).
    const menuItem = (menu, label) =>
        menu._getMenuItems().find(i => i.label?.text === label);
    const clickItem = async item => {
        const [x, y] = item.get_transformed_position();
        const [w, h] = item.get_transformed_size();
        await input.click(Math.round(x + w / 2), Math.round(y + h / 2));
    };
    const openMenu = async () => {
        await input.click(...iconAt(DIR_MANY), Clutter.BUTTON_SECONDARY);
        await waitFor(() => manyIcon._menu?.isOpen, 'the folder menu');
        await Scripting.sleep(300);
        return manyIcon._menu;
    };
    let folderMenu = await openMenu();
    const labels = folderMenu._getMenuItems().map(i => i.label?.text ?? '?');
    check(labels.join('|') ===
        'Open in Files|Sort By|Newest|Alphabetical|View As|Grid|List||Show 50 Newest||Remove from Dock',
    `the folder menu (${labels.join('|')})`);
    const dotted = folderMenu._getMenuItems().filter(i => i._ornament === 1).map(i => i.label.text);
    check(dotted.join() === 'Newest,Grid', `the current options are dotted (${dotted.join()})`);
    await screenshot('folder-menu');
    await clickItem(menuItem(folderMenu, 'Alphabetical'));
    await waitFor(() => section.folderOptions(manyEntry).sort === 'alphabetical',
        'Alphabetical to be set');
    check(!folderMenu.isOpen, 'choosing an option closes the menu');

    folderMenu = await openMenu();
    const limitItem = menuItem(folderMenu, 'Show 50 Newest');
    await clickItem(limitItem);
    await waitFor(() => limitItem.menu.isOpen, 'the Show submenu');
    await Scripting.sleep(400);
    const limits = limitItem.menu._getMenuItems().map(i => i.label.text);
    check(limits.join() === '5 Items,10 Items,20 Items,50 Items,200 Items,Unlimited' &&
        limitItem.menu._getMenuItems().filter(i => i._ornament === 1)
            .map(i => i.label.text).join() === '50 Items',
    `the Show submenu (${limits.join()}), 50 dotted`);
    await screenshot('folder-menu-limit');
    await clickItem(menuItem(limitItem.menu, '5 Items'));
    await waitFor(() => section.folderOptions(manyEntry).limit === 5, 'the limit to be set');
    check(JSON.stringify(section.folderOptions(manyEntry)) ===
        '{"sort":"alphabetical","limit":5,"view":"grid"}',
    `the options are saved for the folder (${JSON.stringify(settings.get_value('dock-folder-options').recursiveUnpack())})`);

    // The limit takes the newest files, then they are sorted.
    const five = ['pear', 'apple', 'zucchini', 'kiwi', 'date'].map(n => `${n}.txt`);
    await openMany('alphabetical, 5');
    check(lastSize().count === 5 && lastSize().names.join() === [...five].sort().join(),
        `5 newest, by name (${lastSize().names.join()})`);

    // Changing the options of an open popup updates it.
    const serial = popup._serial;
    section.setFolderOption(manyEntry, 'view', 'list');
    await waitFor(() => painted() && popup._serial > serial && lastSize().view === 'list',
        'the open popup to become a list');
    frame = popupWindow.get_frame_rect();
    check(popup.isOpen && frame.height === chrome() + 5 * lastSize().metrics.rowHeight &&
        lastSize().names.join() === [...five].sort().join(),
    `the open popup follows: a list of 5 rows, A to Z (${frame.width}x${frame.height})`);
    check(checkScroll('a list of 5'), 'five rows don\'t scroll');
    section.setFolderOption(manyEntry, 'sort', 'newest');
    await waitFor(() => painted() && lastSize().names[0] === five[0], 'newest first in the list');
    check(lastSize().names.join() === five.join(),
        `a newest list has the newest at the bottom (${lastSize().names.join()})`);
    await screenshot('popup-list-5');
    await closePopup('the list of 5');

    // A long list opens scrolled to the bottom, at the newest.
    section.setFolderOption(manyEntry, 'limit', 0);
    await openMany('newest list, unlimited');
    const rowHeight = lastSize().metrics.rowHeight;
    frame = popupWindow.get_frame_rect();
    const rows = (frame.height - chrome()) / rowHeight;
    check(lastSize().count === MANY.length && Number.isInteger(rows) && rows < MANY.length,
        `all 24 files, ${rows} rows of them at a time`);
    checkScroll('a long newest list', 'bottom');
    checkFirstShown('a long list');
    await screenshot('popup-list');
    const lastRow = [
        frame.x + frame.width / 2,
        frame.y + frame.height - lastSize().metrics.padding - rowHeight / 2,
    ];
    await input.click(...lastRow);
    await waitFor(() => launched.at(-1) === uriOf(`${DIR_MANY}/date.txt`),
        'the bottom row to open');
    check(true, 'the bottom row is the newest file, and a click opens it');
    await waitClosed('a file opened from the list');

    section.setFolderOption(manyEntry, 'sort', 'alphabetical');
    await openMany('alphabetical list');
    checkScroll('an alphabetical list', 'top');
    check(lastSize().names[0] === 'apple.txt', 'an alphabetical list starts at the top, A');
    await closePopup('the alphabetical list');

    // Unpinning forgets its options.
    section.unpin(manyIcon);
    await waitFor(() => !iconOf(DIR_MANY), 'Many to be unpinned');
    check(!(manyEntry in settings.get_value('dock-folder-options').recursiveUnpack()),
        'unpinning a folder forgets its options');

    // 17. Clean up: the windows go back to the window group.
    section.destroy();
    check(popupActor.get_parent() === global.window_group,
        'destroying the section hands the popup window back');
    dockDrop.destroy();
    GLib.spawn_command_line_sync(`rm -rf ${ROOT}`);
    await Scripting.sleep(500);
    console.log('dockFolders test: all checks passed');
}
