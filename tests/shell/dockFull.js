/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks a dock too full for its size (js/ui/dash.js
// _fitIconSize() and _fitStyle(), js/ui/turtle/dock.js) in a headless
// shell:
//  - nothing in it is cut off: its icons fit with the separators, the
//    pill's padding, the folders section and the trash, also with a
//    running app's separator and while an app is dragged over it;
//  - full, it looks the same whatever dock-icon-size is: styled like a
//    dock made for the size its icons shrink to;
//  - not full, it keeps the style of its size;
//  - dragging a separator of a full dock resizes it from the size shown.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as DockFolders from 'resource:///org/gnome/shell/ui/turtle/dockFolders.js';
import * as DockMenu from 'resource:///org/gnome/shell/ui/turtle/dockMenu.js';

import {actorRect, createTestHelpers, now} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('dockFull test', {
    shotPrefix: 'dockfull',
    waitLeisureBeforeShot: true,
});

// (More pinned at once than about 45 trips the hidden app grid,
// iconGrid.js moveItem(), in a headless shell.)
const N_APPS = 45;
const ICONS = [
    'text-x-generic', 'folder', 'user-trash', 'applications-system',
    'preferences-system', 'utilities-terminal', 'accessories-calculator',
    'help-browser', 'image-x-generic', 'audio-x-generic', 'video-x-generic',
];
const appId = i => `turtle-full-${String(i).padStart(2, '0')}.desktop`;

function writeDesktopFiles() {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    for (let i = 0; i < N_APPS; i++) {
        GLib.file_set_contents(GLib.build_filenamev([dir, appId(i)]), [
            '[Desktop Entry]',
            'Type=Application',
            `Name=Full ${i}`,
            'Exec=true',
            `Icon=${ICONS[i % ICONS.length]}`,
            '',
        ].join('\n'));
    }
}

// How the dock looks, and whether anything in it is cut off.
function look() {
    const dash = Main.dock.dash;
    const box = dash._box;
    const [, natural] = box.get_preferred_width(-1);
    const boxRect = actorRect(box);
    const items = box.get_children().filter(c => c.visible && !c.animatingOut);
    const last = items.length ? actorRect(items[items.length - 1]) : boxRect;
    const pill = actorRect(dash._background);
    const m = Main.layoutManager.primaryMonitor;
    return {
        sizeClass: Main.dock.sizeClass,
        iconSize: dash.iconSize,
        pillWidth: Math.round(pill.w),
        pillHeight: Math.round(pill.h),
        // The icons' box clips what doesn't fit in it.
        overflow: Math.round(natural - box.width),
        lastCut: Math.round(last.x + last.w - (boxRect.x + boxRect.w)),
        inMonitor: pill.x >= m.x && pill.x + pill.w <= m.x + m.width,
    };
}

function describe(l) {
    return `${l.sizeClass}, icons ${l.iconSize}, pill ${l.pillWidth}x${l.pillHeight}, ` +
        `overflow ${l.overflow}, last cut ${l.lastCut}`;
}

function checkNothingCut(l, what) {
    check(l.overflow <= 0 && l.lastCut <= 0 && l.inMonitor,
        `${what}: nothing cut off (${describe(l)})`);
}

async function setDock(settings, size, nApps) {
    settings.set_int('dock-icon-size', size);
    global.settings.set_strv('favorite-apps',
        Array.from({length: nApps}, (_, i) => appId(i)));
    const dock = Main.dock;
    await waitFor(() => dock.getAppItems().length >= nApps,
        `${nApps} apps in the dock`, 10000);
    await settle(700);
    return look();
}

async function testNotFull(settings) {
    for (const size of [64, 32]) {
        const l = await setDock(settings, size, 5);
        console.log(`dockFull test: 5 apps at ${size}: ${describe(l)}`);
        checkNothingCut(l, `5 apps at ${size}`);
        check(l.sizeClass === `turtle-dock-size-${size}` && l.iconSize === size,
            `not full, the dock keeps its size and style at ${size} (${describe(l)})`);
    }
}

async function testFull(settings) {
    const looks = {};
    for (const size of [64, 48, 32, 24]) {
        const l = await setDock(settings, size, 45);
        looks[size] = l;
        console.log(`dockFull test: 45 apps at ${size}: ${describe(l)}`);
        await screenshot(`full-${size}`);
        checkNothingCut(l, `45 apps at ${size}`);
        check(l.iconSize < size, `45 apps don't fit at ${size}: the icons shrink (${l.iconSize})`);
    }
    const same = Object.values(looks).every(l =>
        l.sizeClass === looks[64].sizeClass && l.iconSize === looks[64].iconSize &&
        l.pillWidth === looks[64].pillWidth && l.pillHeight === looks[64].pillHeight);
    check(same, 'full, the dock looks the same at every size setting');
    const styled = Number(looks[64].sizeClass.split('-').pop());
    check(styled <= looks[64].iconSize && looks[64].iconSize < styled + 2,
        `it is styled for the size its icons shrink to (${looks[64].sizeClass}, ${looks[64].iconSize})`);
}

async function testRunningApp(settings) {
    const dock = Main.dock;
    await setDock(settings, 48, 45);
    await Scripting.createTestWindow({width: 400, height: 300});
    await Scripting.waitTestWindows();
    await waitFor(() => dock.dash._separator, 'the separator for a running app');
    global.get_window_actors()[0]?.meta_window.move_frame(true, 0, 40);
    await settle(700);
    const l = look();
    console.log(`dockFull test: with a running app: ${describe(l)}`);
    await screenshot('running-app');
    checkNothingCut(l, 'with a running app and its separator');
}

async function testDrag() {
    const dash = Main.dock.dash;
    const before = look();
    // An app dragged out of Spotlight (turtle/spotlight.js).
    const app = Shell.AppSystem.get_default().lookup_app(appId(N_APPS - 1));
    const source = {isTurtleAppSource: true, app};
    Main.overview.beginItemDrag(source);
    try {
        await settle(300);
        dash.handleDragOver(source, dash._box, Math.round(dash._box.width / 3), 10, 0);
        await waitFor(() => dash._dragPlaceholder, 'the drag placeholder');
        await settle(700);
        const l = look();
        console.log(`dockFull test: dragging an app over it: ${describe(l)}`);
        await screenshot('drag-placeholder');
        checkNothingCut(l, 'with a drag placeholder');
        check(l.iconSize <= before.iconSize, `the icons make room for it (${before.iconSize} → ${l.iconSize})`);
    } finally {
        Main.overview.cancelledItemDrag(source);
        Main.overview.endItemDrag(source);
    }
    await settle(700);
    const after = look();
    check(after.iconSize === before.iconSize,
        `the room goes after the drag (${after.iconSize}, was ${before.iconSize})`);
}

async function testResize(settings) {
    const dock = Main.dock;
    // (Shrunk to between the smallest and largest dock-icon-size.)
    await setDock(settings, 64, 30);
    const shown = dock.dash.iconSize;
    check(shown > DockMenu.MIN_ICON_SIZE + 4 && shown < 64, `30 apps shrink the icons to ${shown}`);
    const separator = dock.dash._separator.child;
    const start = DockMenu.resizedIconSize(Math.floor(shown / 2) * 2, 0);
    dock.menu._beginResize(separator);
    try {
        dock.menu._updateResize(4);
    } finally {
        dock.menu._endResize();
    }
    check(settings.get_int('dock-icon-size') === start - 4,
        `dragging a full dock's separator 4 px down goes from the size shown (${shown} → ` +
        `${settings.get_int('dock-icon-size')})`);
    await settle(700);
    check(dock.dash.iconSize < shown, `and the dock gets smaller (${dock.dash.iconSize})`);
}

export async function run() {
    /* eslint-disable no-await-in-loop */
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    Scripting.disableHelperAutoExit();
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const m = Main.layoutManager.primaryMonitor;
    // Clear of the hot corner and the dock.
    pointer.notify_absolute_motion(now(), m.x + m.width / 2, m.y + m.height / 3);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible && !Main.overview.animationInProgress,
            'the overview to hide', 10000);
    }

    const dock = Main.dock;
    check(dock, 'there is a dock');
    // The folders section, with the trash and its separator.
    if (!dock.folders)
        dock.useFolders(new DockFolders.FolderSection(dock));

    writeDesktopFiles();
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(appId(N_APPS - 1)), 'the test apps', 20000);

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    const favorites = global.settings.get_strv('favorite-apps');
    try {
        await testNotFull(settings);
        await testFull(settings);
        await testRunningApp(settings);
        await testDrag();
        await testResize(settings);
    } finally {
        settings.reset('dock-icon-size');
        global.settings.set_strv('favorite-apps', favorites);
        await Scripting.destroyTestWindows();
    }
    console.log('dockFull test: all checks passed');
}
