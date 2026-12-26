/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks the dock's drives and trash (js/ui/turtle/dockPlaces.js) and
// what came with them, in a headless shell with the real dock helper and
// real drags driven by virtual input devices:
//  - the order: pinned folders, drives, then the trash;
//  - labels show right away; pinning and unpinning apps notifies nothing;
//  - clicks raise a Files window showing the place, or open one; middle
//    click on a folder opens a new window;
//  - dragging a pinned app or folder onto the trash unpins it, a drive
//    ejects it (the trash turns into an eject icon meanwhile), each with a
//    label saying so;
//  - files dragged from an app onto the trash are trashed, onto a drive
//    moved or copied there;
//  - a drive's menu: Eject, Remove from Dock (until mounted again);
//  - the trash's menu: Trash Settings… opens Settings' File History &
//    Trash, Hide Trash Icon hides it (dock-show-trash: out of the dock and
//    its drop targets); with nothing left after it, the separator before
//    the folders section hides too.
// Drives are fake Gio.Mount objects. Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as DockDrop from 'resource:///org/gnome/shell/ui/turtle/dockDrop.js';
import * as DockFolders from 'resource:///org/gnome/shell/ui/turtle/dockFolders.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const SOURCE_SCRIPT = GLib.filename_from_uri(
    GLib.Uri.resolve_relative(import.meta.url, 'dockDropSource.js', GLib.UriFlags.NONE))[0];
const APP_ID = 'turtle-places-app.desktop';
// On the home file system, so files can go to the user's trash.
const ROOT = `${GLib.get_user_data_dir()}/turtle-dock-places-test`;
const DIR_A = `${ROOT}/Alpha`;
const DIR_B = `${ROOT}/Beta`;
const DRIVE = `${ROOT}/Drive`;
const DRIVE_2 = `${ROOT}/Drive2`;
const TO_DRIVE = `${ROOT}/to-drive.txt`;
const TO_TRASH = `${ROOT}/to-trash.txt`;
const uriOf = path => Gio.File.new_for_path(path).get_uri();

const {check, waitFor, settle, screenshot} = createTestHelpers('dockPlaces test', {
    shotPrefix: 'places',
    pollMs: 20,
});

const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

function writeDesktopFile(id, exec) {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(GLib.build_filenamev([dir, id]), [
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

// A removable drive mounted at path (the parts of Gio.Mount the dock uses).
function fakeMount(name, path) {
    const mount = {
        ejected: 0,
        get_name: () => name,
        get_icon: () => new Gio.ThemedIcon({name: 'drive-removable-media'}),
        get_default_location: () => Gio.File.new_for_path(path),
        get_volume: () => ({get_identifier: () => null}),
        get_drive: () => null,
        is_shadowed: () => false,
        can_eject: () => true,
        can_unmount: () => true,
        eject_with_operation: (_flags, _op, _cancellable, callback) => {
            mount.ejected++;
            callback(mount, null);
        },
        eject_with_operation_finish: () => true,
    };
    return mount;
}

// Starts a dockDropSource.js client that drags `path`.
async function spawnSource(path) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.setenv('GSK_RENDERER', 'cairo', true);
    launcher.setenv('GTK_A11Y', 'none', true);
    const client = Meta.WaylandClient.new_subprocess(global.context, launcher,
        ['gjs', '-m', SOURCE_SCRIPT, path]);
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
        console.log(`dockPlaces test: source ${line}`);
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

    // Drags from (sx, sy) to target(), holding still first (app icons start
    // a drag only after 200 ms). `midway` runs halfway, `atTarget` just
    // before the release.
    async drag([sx, sy], target, {midway, atTarget, steps = 20} = {}) {
        await this.move(sx, sy, 150);
        await this.button(true);
        await Scripting.sleep(250);
        for (let i = 1; i <= 5; i++)
            await this.move(sx + i * 4, sy - i * 4); // eslint-disable-line no-await-in-loop
        const [x0, y0] = [this.x, this.y];
        for (let i = 1; i <= steps; i++) {
            const [tx, ty] = target();
            // eslint-disable-next-line no-await-in-loop
            await this.move(x0 + (tx - x0) * i / steps, y0 + (ty - y0) * i / steps);
            if (i === steps / 2)
                await midway?.(); // eslint-disable-line no-await-in-loop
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
    console.log('dockPlaces test: start');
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
    const away = [monitor.x + monitor.width / 2, monitor.y + monitor.height / 3];
    for (let i = 0; i < 3; i++)
        await input.move(...away, 150);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.animationInProgress && !Main.overview.visible,
            'the overview to hide', 10000);
    }

    GLib.spawn_command_line_sync(`rm -rf ${ROOT}`);
    for (const dir of [DIR_A, DIR_B, DRIVE, DRIVE_2])
        GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(TO_DRIVE, 'to the drive\n');
    GLib.file_set_contents(TO_TRASH, 'to the trash\n');

    // Notifications from the system source (pin/unpin used to post one).
    const notifications = [];
    MessageTray.getSystemSource().connect('notification-added',
        (_s, n) => notifications.push(n.title));

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    settings.set_strv('dock-folders', [uriOf(DIR_A), uriOf(DIR_B)]);
    writeDesktopFile(APP_ID, 'true %U');
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(APP_ID), 'the test app', 20000);
    global.settings.set_strv('favorite-apps', []);
    const favorites = AppFavorites.getAppFavorites();
    favorites.addFavorite(APP_ID);
    check(favorites.isFavorite(APP_ID), 'the test app is pinned');

    // Turn it on as the turtle mode would (main.js).
    const {dock} = Main;
    Main.sessionMode.dockFileDrop = true;
    const dockDrop = new DockDrop.DockDrop(dock);
    const section = new DockFolders.FolderSection(dock);
    dock.useFolders(section);
    const popup = new DockFolders.FolderPopup(dock, section, dockDrop);
    section.setPopup(popup);
    const {places} = section;
    const {trash} = places;

    // Clicks are recorded, not opened.
    const opened = [];
    const raised = [];
    let filesWindows = [];
    places._findFilesWindows = () => Promise.resolve(filesWindows);
    const times = [];
    places._openFolder = (uri, time) => {
        opened.push(uri);
        times.push(time);
    };
    places._activateWindow = (window, time) => {
        raised.push(window);
        times.push(time);
    };
    const newWindows = [];
    section._openFolder = uri => newWindows.push(uri);

    await waitFor(() => dockDrop.window && dockDrop.ready && popup.available,
        'the dock helper', 15000);

    const drive = fakeMount('Turtle USB', DRIVE);
    places.addMount(drive);

    // 1. Order: folders, drives, trash, at the end of the dock.
    const trashItem = trash.get_parent();
    const folderItem = path => section.getFolderItems().find(i => i.child.uri === uriOf(path));
    const driveItem = mount => places.getIconItems().find(i => i.child.mount === mount);
    const at = item => center(dock.itemRect(item));
    await waitFor(() => dock.isShown && dock.translation_y === 0 &&
        section.getIconItems().length === 4 &&
        section.getIconItems().every(i => i.scale_x === 1), 'the dock with places');
    const names = section.getIconItems().map(i => i.child.name);
    check(names.join() === 'Alpha,Beta,Turtle USB,Trash',
        `folders, then drives, then the trash (${names.join()})`);
    check(section.get_children().at(-1) === places && places.get_children().at(-1) === trashItem,
        'the trash is the last item of the dock');
    check([trash, driveItem(drive).child].every(i => i.icon.iconSize === dock.dash.iconSize),
        `places have the app icon size (${dock.dash.iconSize})`);
    const kinds = dock.getDropTargets().map(t => `${t.kind}${t.uri === uriOf(DRIVE) ? ':drive' : ''}`);
    check(kinds.slice(-2).join() === 'folder:drive,trash',
        `the drive and the trash are drop targets (${kinds.join()})`);
    await screenshot('dock');

    // 2. Labels show and hide right away, with an arrow pointing at the icon.
    const arrowOffset = item => {
        const [x] = item.label.get_transformed_position();
        return Math.abs(x + item.label.arrowX - at(item)[0]);
    };
    const appItem = () => dock.getAppItems().find(i => i.app.get_id() === APP_ID)?.item;
    await input.move(...at(appItem()), 10);
    await Scripting.sleep(60);
    check(appItem().label.visible && appItem().label.opacity === 255 &&
        appItem().label.text === 'turtle-places-app',
    `the app's label shows right away (${appItem().label.text}, opacity ${appItem().label.opacity})`);
    check(arrowOffset(appItem()) <= 1,
        `its arrow points at the icon (${arrowOffset(appItem())} px off)`);
    await screenshot('app-label');
    await input.move(...at(trashItem), 10);
    await Scripting.sleep(60);
    check(!appItem().label.visible, 'the app\'s label hides right away');
    check(arrowOffset(trashItem) <= 1,
        `the trash label's arrow points at the icon (${arrowOffset(trashItem)} px off)`);
    check(trashItem.label.visible && trashItem.label.opacity === 255 &&
        trashItem.label.text === 'Trash', 'the trash label shows right away');
    await screenshot('trash-label');
    await input.move(...away, 300);

    // 3. Clicks: no Files window showing it -> one opens; one -> raised.
    await input.click(...at(trashItem));
    await waitFor(() => opened.length === 1, 'the trash to open');
    check(opened[0] === 'trash:///', `a click on the trash opens it in Files (${opened[0]})`);
    await input.click(...at(driveItem(drive)));
    await waitFor(() => opened.length === 2, 'the drive to open');
    check(opened[1] === uriOf(DRIVE), `a click on a drive opens it in Files (${opened[1]})`);
    const source = await spawnSource(TO_DRIVE);
    source.window.move_frame(true, monitor.x + 60, monitor.y + 80);
    filesWindows = [source.window];
    await input.click(...at(trashItem));
    await waitFor(() => raised.length === 1, 'a window to be raised');
    check(raised[0] === source.window && opened.length === 2 && !popup.isOpen,
        'a click raises the Files window showing the place (no popup)');
    // Opened or raised after a D-Bus round trip, with the click's time
    // (with 0, an app still starting would post "is ready").
    check(times.length === 3 && times.every(t => t > 0),
        `they open and raise with the click's time (${times.join()})`);
    filesWindows = [];

    // 4. Middle click on a folder: a new Files window, no popup.
    await input.click(...at(folderItem(DIR_A)), Clutter.BUTTON_MIDDLE);
    await waitFor(() => newWindows.length === 1, 'the middle click');
    await Scripting.sleep(300);
    check(newWindows[0] === uriOf(DIR_A) && !popup.isOpen,
        'a middle click on a folder opens it in a new Files window');

    // 5. Files from an app: onto a drive (moved there, same disk here), onto
    // the trash (trashed), each saying what it does.
    // Held there, the drive's popup opens too; the icon still takes the drop.
    await input.drag(center(source.window.get_frame_rect()), () => at(driveItem(drive)), {
        atTarget: async () => {
            await waitFor(() => popup.isOpenForDrag && popup.rect &&
                popup.openIcon === driveItem(drive).child, 'the drive\'s popup to open', 3000);
            await Scripting.sleep(300);
            await screenshot('file-over-drive');
        },
    });
    await waitFor(() => !popup.isOpen, 'the drive\'s popup to close');
    await waitFor(() => exists(`${DRIVE}/to-drive.txt`) && !exists(TO_DRIVE),
        'the file to move onto the drive');
    check(true, 'a file dropped on a drive goes there');
    source.proc.force_exit();

    const trashSource = await spawnSource(TO_TRASH);
    trashSource.window.move_frame(true, monitor.x + 60, monitor.y + 80);
    let fileLabel = null;
    await input.drag(center(trashSource.window.get_frame_rect()), () => at(trashItem), {
        atTarget: async () => {
            await waitFor(() => trashItem.label.visible && trashItem.label.opacity === 255,
                'the label over the trash', 3000);
            fileLabel = trashItem.label.text;
            await screenshot('file-over-trash');
        },
    });
    check(fileLabel === 'Move to Trash', `over the trash, files say "${fileLabel}"`);
    await waitFor(() => !exists(TO_TRASH), 'the file to go to the trash', 10000);
    check(true, 'a file dropped on the trash is trashed');
    // Without gvfs when the shell started (the headless test bus), there is
    // no trash:/// to watch; turtleSession checks the full trash icon.
    if (Gio.Vfs.get_default().get_supported_uri_schemes().includes('trash')) {
        await waitFor(() => trash.itemCount > 0, 'the trash to fill', 10000);
        check(trash._gicon.get_names()[0] === 'user-trash-full', 'the trash shows it is full');
    } else {
        console.log('dockPlaces test: no gvfs, not checking the full trash icon');
    }
    await waitFor(() => !trashItem.label.visible || trashItem.label.text === 'Trash',
        'the label to go back');
    let sourceGone = false;
    trashSource.window.connect('unmanaged', () => (sourceGone = true));
    trashSource.proc.force_exit();
    // Its running icon shrinks out of the dock, moving the trash: wait, or
    // the next drag's target slides away from under the pointer.
    await waitFor(() => sourceGone, 'the source window to close');
    await settle(300);
    await waitFor(() => dock.dash._box.get_children().every(c => !c.animatingOut &&
        c.scale_x === 1), 'the dock to settle');

    // 6. A pinned app dragged onto the trash is unpinned (no notification).
    let appLabel = null;
    await input.drag(at(appItem()), () => at(trashItem), {
        atTarget: async () => {
            await waitFor(() => trashItem.label.visible && trashItem.label.opacity === 255,
                'the label over the trash', 3000);
            appLabel = trashItem.label.text;
            check(trash.hover, 'the trash lights up under a dragged app');
            await screenshot('app-over-trash');
        },
    });
    await waitFor(() => !favorites.isFavorite(APP_ID), 'the app to be unpinned');
    check(appLabel === 'Remove from Dock', `over the trash, apps say "${appLabel}"`);
    await waitFor(() => !appItem(), 'the app icon to go');
    favorites.addFavorite(APP_ID);
    await waitFor(() => appItem()?.scale_x === 1, 'the app icon to come back');
    await Scripting.sleep(500);
    check(notifications.length === 0,
        `pinning and unpinning apps posts no notifications (${notifications.join()})`);

    // 7. A pinned folder dragged onto the trash is unpinned (and kept).
    let folderLabel = null;
    await input.drag(at(folderItem(DIR_B)), () => at(trashItem), {
        atTarget: async () => {
            await waitFor(() => trashItem.label.visible && trashItem.label.opacity === 255,
                'the label over the trash', 3000);
            folderLabel = trashItem.label.text;
        },
    });
    await waitFor(() => !settings.get_strv('dock-folders').includes(uriOf(DIR_B)),
        'the folder to be unpinned');
    check(folderLabel === 'Remove from Dock' && exists(DIR_B),
        `a folder dropped on the trash is unpinned (label "${folderLabel}")`);
    await waitFor(() => !folderItem(DIR_B), 'the folder icon to go');

    // 8. A drive dragged onto the trash is ejected; meanwhile the trash is an
    // eject icon.
    let driveLabel = null, ejectIcon = false, ejectBefore = false;
    await input.drag(at(driveItem(drive)), () => at(trashItem), {
        midway: async () => {
            ejectBefore = trash.isEject;
            await screenshot('drive-dragged');
        },
        atTarget: async () => {
            await waitFor(() => trashItem.label.visible && trashItem.label.opacity === 255,
                'the label over the trash', 3000);
            driveLabel = trashItem.label.text;
            ejectIcon = trash.isEject;
            await screenshot('drive-over-trash');
        },
    });
    await waitFor(() => drive.ejected === 1, 'the drive to be ejected');
    check(ejectBefore && driveLabel === 'Eject' && ejectIcon,
        `while a drive is dragged the trash is an eject icon, saying "${driveLabel}" under it`);
    check(!trash.isEject, 'the trash is back after the drop');
    places.removeMount(drive); // as the volume monitor would
    await waitFor(() => !driveItem(drive), 'the ejected drive to go');

    // 9. A drive's menu: Eject, and Remove from Dock until mounted again.
    const drive2 = fakeMount('Second Drive', DRIVE_2);
    places.addMount(drive2);
    await waitFor(() => driveItem(drive2)?.scale_x === 1, 'the second drive');
    await input.click(...at(driveItem(drive2)), Clutter.BUTTON_SECONDARY);
    const menu = driveItem(drive2).child._menu;
    await waitFor(() => menu?.isOpen, 'the drive menu');
    const labels = menu._getMenuItems().map(i => i.label?.text);
    check(labels.join() === 'Open in Files,Eject,Remove from Dock',
        `the drive menu (${labels.join()})`);
    await screenshot('drive-menu');
    const remove = menu._getMenuItems().find(i => i.label?.text === 'Remove from Dock');
    await input.click(...center({
        x: remove.get_transformed_position()[0], y: remove.get_transformed_position()[1],
        width: remove.get_transformed_size()[0], height: remove.get_transformed_size()[1],
    }));
    await waitFor(() => !driveItem(drive2), 'the drive to be removed from the dock');
    places.addMount(drive2);
    check(!driveItem(drive2) && drive2.ejected === 0,
        '"Remove from Dock" hides the drive (without ejecting it)');
    places.removeMount(drive2);
    const drive2Again = fakeMount('Second Drive', DRIVE_2);
    places.addMount(drive2Again);
    await waitFor(() => driveItem(drive2Again), 'the drive mounted again');
    check(true, 'a removed drive comes back when mounted again');

    // 10. The trash's menu: Trash Settings…, Hide Trash Icon.
    places.removeMount(drive2Again);
    await waitFor(() => !driveItem(drive2Again), 'the drive to go');
    const settingsPages = [];
    places._openSettingsPage = (page, args) => settingsPages.push([page, ...args].join(' '));
    const clickItem = async item => {
        const [x, y] = item.get_transformed_position();
        const [w, h] = item.get_transformed_size();
        await input.click(Math.round(x + w / 2), Math.round(y + h / 2));
    };
    const openTrashMenu = async () => {
        await input.click(...at(trashItem), Clutter.BUTTON_SECONDARY);
        await waitFor(() => trash._menu?.isOpen, 'the trash menu');
        await Scripting.sleep(300);
        return trash._menu;
    };
    let trashMenu = await openTrashMenu();
    const trashLabels = trashMenu._getMenuItems()
        .filter(i => !(i instanceof PopupMenu.PopupSeparatorMenuItem))
        .map(i => i.label?.text);
    check(trashLabels.join() === 'Open in Files,Empty Trash…,Trash Settings…,Hide Trash Icon',
        `the trash menu (${trashLabels.join()})`);
    await screenshot('trash-menu');
    await clickItem(trashMenu._getMenuItems().find(i => i.label?.text === 'Trash Settings…'));
    await waitFor(() => settingsPages.length === 1, 'Trash Settings… to open Settings');
    check(settingsPages[0] === 'privacy usage',
        `Trash Settings… opens Privacy → File History & Trash (${settingsPages[0]})`);

    check(settings.get_boolean('dock-show-trash'), 'dock-show-trash defaults to on');
    trashMenu = await openTrashMenu();
    await clickItem(trashMenu._getMenuItems().find(i => i.label?.text === 'Hide Trash Icon'));
    await waitFor(() => !settings.get_boolean('dock-show-trash'), 'Hide Trash Icon');
    await waitFor(() => !trashItem.visible, 'the trash to go');
    await settle();
    const iconNames = section.getIconItems().map(i => i.child.name);
    const dropKinds = dock.getDropTargets().map(t => t.kind);
    check(!places.trashShown && !iconNames.includes('Trash') && !dropKinds.includes('trash'),
        `Hide Trash Icon hides the trash, a drop target no more (${iconNames.join()}; ${dropKinds.join()})`);
    check(section.visible && section._separator.visible,
        'the folders keep their separator');
    await screenshot('no-trash');

    // Nothing after the separator: it goes too; the trash brings it back.
    const folders = settings.get_strv('dock-folders');
    settings.set_strv('dock-folders', []);
    await waitFor(() => !section.visible, 'the empty section to hide');
    check(!dock.getDropTargets().some(t => t.kind !== 'app'),
        'with no folders, drives or trash the section and its separator hide');
    await screenshot('no-places');
    settings.set_boolean('dock-show-trash', true);
    await waitFor(() => section.visible && trashItem.visible && trashItem.scale_x === 1,
        'the trash to come back');
    check(places.trashShown && dock.getDropTargets().some(t => t.kind === 'trash'),
        'showing the trash again brings it and the separator back');
    settings.set_strv('dock-folders', folders);
    settings.reset('dock-show-trash');

    // 11. Clean up.
    section.destroy();
    dockDrop.destroy();
    GLib.spawn_command_line_sync(`rm -rf ${ROOT}`);
    await Scripting.sleep(500);
    console.log('dockPlaces test: all checks passed');
}
