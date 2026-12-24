/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks the dock's size scaling, its menu and resizing it
// by its separators (js/ui/turtle/dockMenu.js, dock.js) in a headless
// shell:
//  - the dock's padding, corners and spacing follow dock-icon-size (from
//    the stock look at 64 px, the spacing from 48 px); borders don't;
//  - right-clicking Show Apps opens the dock menu; it sets the dock's
//    visibility, and its Apps Button switch hides Show Apps (the menu is
//    then on the separators), and shows it again; its Trash Icon switch
//    hides and shows the trash;
//  - dragging a separator up or down resizes the dock.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as DockFolders from 'resource:///org/gnome/shell/ui/turtle/dockFolders.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {actorCenter, createTestHelpers, now} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('dockMenu test', {
    shotPrefix: 'dockmenu',
    waitLeisureBeforeShot: true,
});

let pointer = null;
let pointerAt = [0, 0];

async function moveTo(x, y, steps = 8) {
    const [fx, fy] = pointerAt;
    for (let i = 1; i <= steps; i++) {
        pointer.notify_absolute_motion(now(), fx + (x - fx) * i / steps, fy + (y - fy) * i / steps);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(16);
    }
    pointerAt = [x, y];
    await Scripting.sleep(40);
}

function button(which, pressed) {
    pointer.notify_button(now(), which,
        pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
}

async function clickAt([x, y], which = Clutter.BUTTON_PRIMARY) {
    await moveTo(x, y);
    await Scripting.sleep(100);
    button(which, true);
    await Scripting.sleep(60);
    button(which, false);
    await Scripting.sleep(200);
}

// The dock's look at its current size, in logical px.
function measure() {
    const dash = Main.dock.dash;
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const bg = dash._background.get_theme_node();
    const tile = dash.showAppsButton.get_theme_node();
    return {
        padding: bg.get_padding(St.Side.TOP) / scale,
        radius: bg.get_border_radius(St.Corner.TOPLEFT) / scale,
        border: bg.get_border_width(St.Side.TOP) / scale,
        spacing: tile.get_margin(St.Side.LEFT) / scale,
    };
}

async function setIconSize(size) {
    const dock = Main.dock;
    Main.dock.menu._settings.set_int('dock-icon-size', size);
    await waitFor(() => dock.sizeClass === `turtle-dock-size-${size}` &&
        dock.dash.iconSize === size, `the dock to resize to ${size}`);
    await settle(400);
}

async function testScaling() {
    const sizes = {};
    for (const size of [64, 48, 24]) {
        await setIconSize(size);
        sizes[size] = measure();
        const {padding, radius, border, spacing} = sizes[size];
        console.log(`dockMenu test: at ${size}: padding ${padding}, radius ${radius}, ` +
            `border ${border}, spacing ${spacing}`);
        await screenshot(`size-${size}`);
    }
    const [big, mid, small] = [sizes[64], sizes[48], sizes[24]];
    // Whole pixels: padding 12 * size/64, corners 28 * size/64, spacing
    // (each side of an icon) 2 * size/48.
    check(big.padding === 12 && big.radius === 28,
        `at 64 px the dock keeps the stock padding and corners (${big.padding}, ${big.radius})`);
    check(mid.spacing === 2, `at 48 px the stock spacing (${mid.spacing})`);
    check(mid.padding === 9 && mid.radius === 21,
        `at 48 px padding and corners scale by 48/64 (${mid.padding}, ${mid.radius})`);
    check(small.padding === 5 && small.radius === 11,
        `at 24 px padding and corners scale by 24/64 (${small.padding}, ${small.radius})`);
    check(small.spacing === 1 && big.spacing === 3,
        `spacing scales by size/48 (${small.spacing} at 24, ${big.spacing} at 64)`);
    check(big.border === small.border, `the border stays the same (${big.border}, ${small.border})`);
}

function menuItem(menu, label) {
    return menu._getMenuItems().find(item => item.label?.text === label) ?? null;
}

async function testMenu(settings) {
    const dock = Main.dock;
    const menu = dock.menu.menu;
    const showApps = dock.dash.showAppsButton;

    await clickAt(actorCenter(showApps), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menu.isOpen && menu.actor.visible, 'right-clicking Show Apps to open the dock menu');
    check(!Main.spotlight?.isOpen && !Main.overview.visible,
        'right-clicking Show Apps doesn\'t open the app grid');
    const labels = menu._getMenuItems().map(item => item.label?.text ?? '-');
    console.log(`dockMenu test: menu: ${labels.join(' | ')}`);
    for (const label of ['Dock', 'Dodge Windows', 'Dodge Active Window', 'Always Hide', 'Overview Only', 'Apps Button', 'Trash Icon', 'Dock Settings…'])
        check(menuItem(menu, label), `the menu has ${label}`);
    check(menuItem(menu, 'Dodge Windows')._ornament === PopupMenu.Ornament.DOT,
        'the current visibility is marked');
    const [, menuY] = menu.actor.get_transformed_position();
    const [, dockY] = dock.dash._background.get_transformed_position();
    check(menuY + menu.actor.height <= dockY + 2, 'the menu opens above the dock');
    check(dock.isShown, 'the dock stays up under its menu');
    await screenshot('menu');

    await clickAt(actorCenter(menuItem(menu, 'Always Hide')));
    await waitFor(() => settings.get_string('dock-hide-mode') === 'always-hide',
        'Always Hide to set the dock visibility');
    check(!menu.isOpen, 'choosing a visibility closes the menu');
    settings.reset('dock-hide-mode');
    await settle(300);

    // The Apps Button switch hides Show Apps.
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    const height = dock.dash._background.height;
    await clickAt(actorCenter(showApps), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menu.isOpen, 'the dock menu to open again');
    await clickAt(actorCenter(menuItem(menu, 'Apps Button')));
    await waitFor(() => !settings.get_boolean('dock-show-apps-button') &&
        !dock.dash._showAppsIcon.visible, 'the Apps Button switch to hide Show Apps');
    menu.close();
    await settle(400);
    check(dock.dash._background.height === height,
        `the dock keeps its height without Show Apps (${dock.dash._background.height})`);
    await screenshot('no-apps-button');

    // Without it, the separators still have the menu; it shows it again.
    const separator = dock.folders._separator;
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await clickAt(actorCenter(separator), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menu.isOpen, 'right-clicking a separator to open the dock menu');
    check(!menuItem(menu, 'Apps Button')._switch.state, 'the switch shows the button is off');
    await clickAt(actorCenter(menuItem(menu, 'Apps Button')));
    await waitFor(() => settings.get_boolean('dock-show-apps-button') &&
        dock.dash._showAppsIcon.visible, 'the switch to show Show Apps again');
    menu.close();
    await settle(300);

    // The Trash Icon switch.
    const {places} = dock.folders;
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await clickAt(actorCenter(showApps), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menu.isOpen, 'the dock menu to open for the trash');
    check(menuItem(menu, 'Trash Icon')._switch.state, 'the Trash Icon switch is on');
    await clickAt(actorCenter(menuItem(menu, 'Trash Icon')));
    await waitFor(() => !settings.get_boolean('dock-show-trash') && !places.trashShown &&
        !places.trash.get_parent().visible, 'the Trash Icon switch to hide the trash');
    menu.close();
    await settle(300);
    await screenshot('no-trash');
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await clickAt(actorCenter(showApps), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menu.isOpen, 'the dock menu to open again for the trash');
    check(!menuItem(menu, 'Trash Icon')._switch.state, 'the switch shows the trash is hidden');
    await clickAt(actorCenter(menuItem(menu, 'Trash Icon')));
    await waitFor(() => settings.get_boolean('dock-show-trash') && places.trashShown &&
        places.trash.get_parent().visible, 'the switch to show the trash again');
    menu.close();
    await settle(300);
}

async function dragSeparator(separator, dy) {
    const [x, y] = actorCenter(separator);
    await moveTo(x, y);
    await Scripting.sleep(100);
    button(Clutter.BUTTON_PRIMARY, true);
    await Scripting.sleep(60);
    const steps = Math.max(4, Math.abs(dy) / 3);
    for (let i = 1; i <= steps; i++) {
        pointer.notify_absolute_motion(now(), x, y + dy * i / steps);
        await Scripting.sleep(16);
    }
    pointerAt = [x, y + dy];
    await Scripting.sleep(150);
    const during = Main.dock.menu.resizing;
    button(Clutter.BUTTON_PRIMARY, false);
    await Scripting.sleep(150);
    return during;
}

async function testResize(settings) {
    const dock = Main.dock;
    await setIconSize(48);
    for (const [name, separator] of [['the apps', dock.dash._separator?.child],
        ['the folders', dock.folders._separator]]) {
        check(separator?.reactive && separator.cursor_type === Clutter.CursorType.NS_RESIZE,
            `${name} separator is grabbable, with the resize cursor`);
    }
    const stageCursor = global.stage.cursor_type;

    const apps = dock.dash._separator.child;
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    const during = await dragSeparator(apps, -10);
    check(during, 'dragging the separator resizes the dock');
    await waitFor(() => settings.get_int('dock-icon-size') === 58 && dock.dash.iconSize === 58,
        'dragging the apps separator up 10 px to grow the dock to 58');
    check(!dock.menu.resizing && global.stage.cursor_type === stageCursor,
        'the drag ends on release, the cursor back as it was');
    await settle(300);
    await screenshot('dragged-bigger');

    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await dragSeparator(dock.folders._separator, 40);
    await waitFor(() => settings.get_int('dock-icon-size') === 24 && dock.dash.iconSize === 24,
        'dragging the folders separator down 40 px to shrink the dock to its smallest, 24');
    check(dock.sizeClass === 'turtle-dock-size-24', 'the dock scales with it');
    await settle(300);
    await screenshot('dragged-smaller');
}

// An app that quits with its icon's menu open takes the menu along (an
// auto-hiding dock would wait for it forever).
async function testAppMenu(settings) {
    const dock = Main.dock;
    settings.reset('dock-icon-size');
    dock.revealForDrag();
    await waitFor(() => dock.isShown, 'the dock to show');
    await settle(300);
    const iconOf = () => dock.dash._box.get_children().map(c => c.child?._delegate)
        .find(i => i?.app?.get_n_windows() > 0);
    const icon = iconOf();
    check(icon, 'the running app has an icon');
    icon.popupMenu();
    await settle(400);
    const menu = icon._menu;
    check(menu?.isOpen && Main.modalCount > 0, 'its menu opens');
    let gone = false;
    icon.connect('destroy', () => (gone = true));
    await Scripting.destroyTestWindows();
    await waitFor(() => gone, 'the icon to go');
    await waitFor(() => !menu.isOpen && Main.modalCount === 0, 'the menu to close with it');
    // (Quitting the shell right away trips over the menu's old labels.)
    await settle(1000);
    check(true, "an icon's menu closes when its app quits");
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
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const m = Main.layoutManager.primaryMonitor;
    // Down first, clear of the hot corner.
    pointer.notify_absolute_motion(now(), m.x + 200, m.y + 300);
    pointerAt = [m.x + 200, m.y + 300];
    await moveTo(m.x + m.width / 2, m.y + m.height / 3);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible && !Main.overview.animationInProgress,
            'the overview to hide', 10000);
    }

    const dock = Main.dock;
    check(dock?.menu, 'the dock has its menu');
    if (!dock.folders)
        dock.useFolders(new DockFolders.FolderSection(dock));
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    check(settings.get_boolean('dock-show-apps-button'), 'dock-show-apps-button defaults to on');
    check(dock.sizeClass === `turtle-dock-size-${settings.get_int('dock-icon-size')}`,
        `the dock's size class follows dock-icon-size (${dock.sizeClass})`);

    // A running app that isn't pinned: the separator between them.
    await Scripting.createTestWindow({width: 400, height: 300});
    await Scripting.waitTestWindows();
    await waitFor(() => dock.dash._separator, 'the separator between pinned and running apps');
    global.get_window_actors()[0]?.meta_window.move_frame(true, m.x, m.y + 40);
    await settle(500);

    try {
        await testScaling();
        await testMenu(settings);
        await testResize(settings);
        await testAppMenu(settings);
    } finally {
        for (const key of ['dock-icon-size', 'dock-hide-mode', 'dock-show-apps-button', 'dock-show-trash'])
            settings.reset(key);
        await Scripting.destroyTestWindows();
    }
    console.log('dockMenu test: all checks passed');
}
