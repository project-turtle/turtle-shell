// turtle-shell: checks Turtle controls (js/ui/turtle/controls/) headless:
// the registry with the stock adapters and Turtle's own controls, the
// 4-column quick settings grid (a 1×1 tile doesn't widen it), controls in
// the top bar (zones, the centered workspace indicator, status icon
// de-duplication), the top bar dropdown borrowing the quick settings menu
// (header switch, inline slider, items closing it, closeQuickSettings()),
// click actions, the context menu, Edit Mode (palette drags, removal, the
// held bar, Escape), Super+drag reordering, the lock screen, and Caffeine's
// and Touchpad's logic. Run with TURTLE_CONTROLS=1 TURTLE_PANEL=1
// TURTLE_PER_MONITOR_WORKSPACES=1 TURTLE_FAKE_TOUCHPAD=1 (tests/meson.build).
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter as center, actorRect, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('controls test', {
    shotPrefix: 'controls',
    pollMs: 10,
});

let controls, registry, input;

const rect = actor => {
    const r = actorRect(actor);
    return {...r, width: r.w, height: r.h};
};

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this.keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    }

    async move([x, y], delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(delay);
    }

    async button(button, pressed) {
        this.pointer.notify_button(GLib.get_monotonic_time(), button,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await Scripting.sleep(60);
    }

    async click(point, button = Clutter.BUTTON_PRIMARY) {
        await this.move(point, 200);
        await this.button(button, true);
        await this.button(button, false);
        await Scripting.sleep(150);
    }

    async key(keyval, pressed) {
        this.keyboard.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(40);
    }

    async tap(keyval) {
        await this.key(keyval, true);
        await this.key(keyval, false);
        await Scripting.sleep(100);
    }

    // Press at from, move to to in steps, release.
    async drag(from, to, {superKey = false} = {}) {
        await this.move(from, 200);
        if (superKey)
            await this.key(Clutter.KEY_Super_L, true);
        await this.button(Clutter.BUTTON_PRIMARY, true);
        const steps = 12;
        for (let i = 1; i <= steps; i++) {
            // eslint-disable-next-line no-await-in-loop
            await this.move([
                from[0] + (to[0] - from[0]) * i / steps,
                from[1] + (to[1] - from[1]) * i / steps,
            ], 25);
        }
        await Scripting.sleep(100);
        await this.button(Clutter.BUTTON_PRIMARY, false);
        if (superKey)
            await this.key(Clutter.KEY_Super_L, false);
        await Scripting.sleep(200);
    }
}

const qs = () => Main.panel.statusArea.quickSettings;
const button = id => Main.panel.statusArea[`turtle-control-${id}`] ?? null;
const shown = actor => {
    for (let a = actor; a; a = a.get_parent()) {
        if (!a.visible)
            return false;
        if (a === global.stage)
            return true;
    }
    return false;
};

async function openQs() {
    if (!qs().menu.isOpen)
        Main.panel.toggleQuickSettings();
    await waitFor(() => qs().menu.isOpen && qs().menu._grid.mapped, 'quick settings to open');
    await settle(400);
}

async function closeQs() {
    if (qs().menu.isOpen)
        qs().menu.close({animate: false});
    await waitFor(() => !qs().menu.isOpen, 'quick settings to close');
    await settle(200);
}

function spanOf(actor) {
    const grid = qs().menu._grid;
    return grid.layout_manager.get_child_meta(grid, actor).column_span;
}

async function testRegistry() {
    const ids = registry.controls.map(c => c.id);
    for (const id of ['turtle.caffeine', 'turtle.touchpad', 'gnome.volume-output',
        'gnome.dark-mode', 'gnome.night-light', 'gnome.screenshot', 'gnome.power'])
        check(ids.includes(id), `${id} is registered`);
    check(qs().menu._grid.layout_manager.n_columns === 4, 'the grid has 4 columns');

    // An unknown id in a saved list is kept when placing others.
    const grid = registry.zoneIds('qs-grid');
    registry.settings.set_strv('qs-grid', [...grid, 'phase2.unknown']);
    await settle();
    registry.place('gnome.dark-mode', 'qs-grid', 'gnome.night-light');
    check(registry.zoneIds('qs-grid').includes('phase2.unknown'),
        'ids of unregistered controls survive placement changes');
    const after = registry.zoneIds('qs-grid');
    check(after.indexOf('gnome.dark-mode') === after.indexOf('gnome.night-light') - 1,
        `place() puts a control before another (${after})`);
}

async function testQuickSettings() {
    await openQs();
    await screenshot('qs-default');
    const dark = registry.get('gnome.dark-mode');
    const stockTile = dark.largeTile;
    check(stockTile.get_parent() === qs().menu._grid, 'the stock Dark Style tile is in the grid');
    check(spanOf(stockTile) === 2, 'a 2×1 tile spans 2 of 4 columns');
    const volume = registry.get('gnome.volume-output');
    check(spanOf(volume.sliderTile) === 4, 'a slider spans the whole row');
    const width = qs().menu._boxPointer.width;

    // Small: a 1×1 tile instead, no wider menu.
    registry.setPref(dark, 'qsView', 'small');
    await settle(300);
    const small = controls.qsLayout.viewFor('gnome.dark-mode');
    check(small && small !== stockTile && small.get_parent() === qs().menu._grid,
        'Small shows a 1×1 tile in the grid');
    check(stockTile.get_parent() !== qs().menu._grid, 'the stock tile left the grid');
    check(spanOf(small) === 1, 'the 1×1 tile spans one column');
    const dndTile = registry.get('gnome.dnd').largeTile;
    check(Math.abs(small.height - dndTile.height) <= 1,
        `the 1×1 tile is as tall as a 2×1 tile (${small.height} vs ${dndTile.height})`);
    check(Math.abs(qs().menu._boxPointer.width - width) <= 1,
        `quick settings keep their width (${width} → ${qs().menu._boxPointer.width})`);
    const widthBefore = width;
    check(small.width * 2 < widthBefore / 2, `the 1×1 tile is narrow (${small.width})`);
    await screenshot('qs-small-tile');

    // A click toggles Dark Style through the stock toggle.
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const before = settings.get_string('color-scheme');
    await input.click(center(small));
    await waitFor(() => settings.get_string('color-scheme') !== before, 'the 1×1 tile to toggle Dark Style');
    check(small.checked === (settings.get_string('color-scheme') === 'prefer-dark'), 'the tile follows the state');
    await input.click(center(small));
    await waitFor(() => settings.get_string('color-scheme') === before, 'a second click to toggle it back');
    registry.setPref(dark, 'qsView', 'large');
    await settle(300);
    check(controls.qsLayout.viewFor('gnome.dark-mode') === stockTile, 'Large brings the stock tile back');

    // A slider as a 1×1 tile opens its menu with the slider under the header.
    registry.setPref(volume, 'qsView', 'small');
    await settle(300);
    const volumeTile = controls.qsLayout.viewFor('gnome.volume-output');
    check(spanOf(volumeTile) === 1, 'the volume slider can be a 1×1 tile');
    await input.click(center(volumeTile));
    await waitFor(() => volume.qsMenu.isOpen, 'the 1×1 volume tile to open its menu');
    await settle(400);
    check(volume.qsMenu.sourceActor === volumeTile, 'the menu opens below the 1×1 tile');
    check(volume._inlineSlider?.get_parent() === volume.qsMenu.box, 'the menu has the slider');
    await screenshot('qs-small-slider-menu');
    volume.qsMenu.close({animate: false});
    await settle(300);
    registry.setPref(volume, 'qsView', 'slider');
    await settle(300);
    check(controls.qsLayout.viewFor('gnome.volume-output') === volume.sliderTile,
        'Slider brings the slider row back');
    await closeQs();
}

async function testPanel() {
    const caffeine = registry.get('turtle.caffeine');
    const volume = registry.get('gnome.volume-output');
    registry.place('turtle.caffeine', 'right');
    registry.place('gnome.volume-output', 'left');
    registry.place('gnome.dark-mode', 'centerAfter');
    await settle(300);

    const caffeineButton = button('turtle.caffeine');
    check(caffeineButton && caffeineButton.container.get_parent() === Main.panel._rightBox,
        'Caffeine is in the right of the top bar');
    const [cx] = caffeineButton.get_transformed_position();
    const [sx] = qs().get_transformed_position();
    check(cx < sx, 'before the system menu');
    const clock = Main.panel.statusArea.dateMenu.container;
    check(Main.panel._leftBox.get_child_at_index(0) === clock, 'the clock stays first');
    const volumeButton = button('gnome.volume-output');
    await screenshot('panel-placed');
    check(rect(volumeButton).x >= rect(clock).x + rect(clock).width - 1,
        `Volume comes after the clock (${JSON.stringify(rect(volumeButton))} ${JSON.stringify(rect(clock))} ` +
        `${volumeButton.container.get_parent()?.name} ${volumeButton.visible} ${volumeButton.mapped})`);
    const indicator = Main.panel.statusArea.workspaceIndicator;
    const mid = rect(indicator).x + rect(indicator).width / 2;
    const panelMid = rect(Main.panel).x + rect(Main.panel).width / 2;
    check(Math.abs(mid - panelMid) <= 2,
        `the workspace indicator stays centered with a control after it (${mid} vs ${panelMid})`);
    check(button('gnome.dark-mode').container.get_parent() === controls.panelLayout.center.after,
        'Dark Style is after the indicator');

    // The QS status icon of a control in the top bar hides.
    check(qs()._volumeOutput._turtleSuppressed && !qs()._volumeOutput.visible,
        'the volume status icon hides while Volume is in the top bar');
    await screenshot('panel-controls');

    // Click action Toggle (Caffeine's default): a click toggles.
    await input.click(center(caffeineButton));
    await waitFor(() => caffeine.active, 'a click to turn Caffeine on');
    check(!caffeineButton.menu.isOpen, 'without opening the dropdown');
    check(caffeine.shortText === '∞', 'its short text says until turned off');
    // The middle button opens the menu instead.
    await input.click(center(caffeineButton), Clutter.BUTTON_MIDDLE);
    await waitFor(() => caffeineButton.menu.isOpen, 'a middle click to open the dropdown');
    await settle(400);
    const menu = caffeine.qsMenu;
    check(menu.box.get_parent() === caffeineButton.menu.box, 'the dropdown shows the control menu');
    check(caffeine._headerSwitch?.mapped, 'the header has the toggle switch');
    check(menu.box.get_theme_node().get_background_color().alpha === 0,
        'the dropdown shows the menu without its quick settings card');
    await screenshot('panel-dropdown');
    await input.click(center(caffeine._headerSwitch));
    await waitFor(() => !caffeine.active, 'the header switch to turn Caffeine off');
    check(caffeineButton.menu.isOpen, 'the dropdown stays open');
    const fiveMinutes = menu._getMenuItems().find(i => i.label?.text === '5 Minutes');
    check(fiveMinutes, 'the menu has the durations');
    await input.click(center(fiveMinutes));
    await waitFor(() => caffeine.active && caffeine.shortText === '5m', 'a duration to turn it on for 5 minutes');
    await waitFor(() => !caffeineButton.menu.isOpen, 'a menu item to close the dropdown');
    await settle(400);
    check(menu.box.get_parent() === menu.actor, 'the menu went back to quick settings');
    check(caffeine.subtitle === '5m left', `the subtitle counts down (${caffeine.subtitle})`);

    // Open Menu: a click opens it; closeQuickSettings() closes it too.
    registry.setPref(caffeine, 'compactClick', 'menu');
    await input.click(center(caffeineButton));
    await waitFor(() => caffeineButton.menu.isOpen, 'Open Menu to open the dropdown');
    Main.panel.closeQuickSettings();
    await waitFor(() => !caffeineButton.menu.isOpen, 'closeQuickSettings() to close the dropdown');
    registry.setPref(caffeine, 'compactClick', 'toggle');

    // A slider control: header, then the slider.
    await input.click(center(volumeButton));
    await waitFor(() => volumeButton.menu.isOpen, 'the volume dropdown to open');
    await settle(400);
    check(volume._inlineSlider?.get_parent() === volume.qsMenu.box &&
        volume.qsMenu.box.get_child_at_index(1) === volume._inlineSlider,
    'the slider comes right after the header');
    await screenshot('panel-volume');
    volumeButton.menu.close({animate: false});
    await settle(300);

    // Caffeine's own status icon hides while it is in the top bar.
    const statusIcon = controls.qsLayout._statusIcons.get('turtle.caffeine');
    check(!statusIcon._indicator.visible, 'no Caffeine status icon while it is in the top bar');
    registry.remove('turtle.caffeine', 'panel');
    await settle();
    check(!button('turtle.caffeine'), 'Remove from Top Bar destroys its button');
    check(statusIcon._indicator.visible, 'the status icon shows while Caffeine is on');
    caffeine.turnOff();
    await settle();
    check(!statusIcon._indicator.visible, 'and hides when it is off');
    registry.remove('gnome.volume-output', 'panel');
    await settle();
    check(!qs()._volumeOutput._turtleSuppressed, 'the volume status icon comes back');
}

async function testTray() {
    // App indicators go in the tray box, placed like a control (right by
    // default), not at a fixed index of the right box.
    check(registry.zoneIds('right').includes('turtle-tray'), 'the tray is in the right zone by default');
    const icon = new PanelMenu.Button(0, 'Fake Tray Icon', true);
    Main.panel.addToStatusArea('appindicator-turtle-test', icon, 1, 'right');
    Main.panel.turtleTray.adopt(icon);
    const tray = Main.panel.turtleTray;
    check(icon.container.get_parent() === tray.box, 'an app indicator icon goes in the tray box');
    check(tray.container.get_parent() === Main.panel._rightBox, 'the tray is in the right box');
    await settle(200);
    check(Math.abs(icon.height - Main.panel.height) <= 1,
        `its icons are as tall as the bar, like other buttons (${icon.height} vs ${Main.panel.height})`);
    registry.place('turtle-tray', 'left');
    check(tray.container.get_parent() === Main.panel._leftBox && icon.container.get_parent() === tray.box,
        'moving the tray moves its icons');
    registry.place('turtle-tray', 'right');
    icon.destroy();
}

async function testContextMenu() {
    registry.place('turtle.caffeine', 'right');
    await settle(300);
    const caffeine = registry.get('turtle.caffeine');
    const caffeineButton = button('turtle.caffeine');
    await input.click(center(caffeineButton), Clutter.BUTTON_SECONDARY);
    const menus = controls.contextMenus;
    await waitFor(() => menus.menu?.isOpen, 'a right click to open the context menu');
    check(!caffeineButton.menu.isOpen, 'not the dropdown');
    await settle(300);
    const labels = menus.menu._getMenuItems().map(i => i.label?.text).filter(t => t);
    check(labels.length === 1 && labels[0] === 'Edit Layout…',
        `outside Edit Mode a control's context menu only offers Edit Layout… (${labels})`);
    await screenshot('context-menu');
    menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');

    // Only the text: the icon goes; turning the text off brings it back.
    registry.setPref(caffeine, 'showText', true);
    registry.setPref(caffeine, 'showIcon', false);
    caffeine.turnOn(0);
    await settle(300);
    check(caffeineButton._label.visible && !caffeineButton._icon.visible, 'text only');
    registry.setPref(caffeine, 'showText', false);
    await settle();
    check(registry.prefs(caffeine).showIcon && caffeineButton._icon.visible,
        'turning off the last element turns the other back on');
    caffeine.turnOff();

    // Empty top bar: Edit Layout… too.
    const panelRect = rect(Main.panel);
    const empty = [panelRect.x + panelRect.width * 0.3, panelRect.y + panelRect.height / 2];
    await input.click(empty, Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on the empty bar to open its menu');
    const items = menus.menu._getMenuItems().map(i => i.label?.text).filter(t => t);
    check(items.length === 1 && items[0] === 'Edit Layout…', `the empty bar only offers Edit Layout… (${items})`);
    menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');
}

async function testEditMode() {
    const editor = controls.editMode;
    const menus = controls.contextMenus;
    const caffeineButton = button('turtle.caffeine');
    await input.click(center(caffeineButton), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'the context menu');
    await settle(300);
    const edit = menus.menu._getMenuItems().find(i => i.label?.text === 'Edit Layout…');
    await input.click(center(edit));
    await waitFor(() => editor.active, 'Edit Layout… to start Edit Mode');
    await waitFor(() => editor.palette.mapped && qs().menu.isOpen, 'the palette and quick settings');
    await settle(500);
    check(!Main.panel.menuManager._menus.includes(qs().menu),
        'quick settings leave the panel menu manager (no grab of their own)');
    check(Main.panelLook._revealHolds.has('turtle-edit-mode'), 'the bar is held shown');
    check(Main.panel.has_style_class_name('turtle-solid'), 'the bar is black');
    check(caffeineButton.has_style_class_name('turtle-control-editing'), 'its controls are highlighted');
    const tray = Main.panel.turtleTray;
    check(tray.icons.length === 0 && tray.box.width > 0 &&
        controls.panelLayout.views('right').some(v => v.id === 'turtle-tray'),
    'the empty App Indicators box shows its placeholder (and can be dragged)');
    const dim = editor._dim;
    const uiChildren = Main.uiGroup.get_children();
    check(dim.visible && uiChildren.indexOf(dim) > uiChildren.indexOf(global.window_group) &&
        uiChildren.indexOf(Main.layoutManager.panelBox) > uiChildren.indexOf(dim) &&
        uiChildren.indexOf(qs().menu.actor) > uiChildren.indexOf(dim) &&
        uiChildren.indexOf(editor.palette) > uiChildren.indexOf(dim),
    'everything but the bar, quick settings and the palette is dimmed');
    const paletteLabels = editor.palette.get_children().flatMap(c => c instanceof St.Label ? [c.text] : []);
    check(!paletteLabels.some(t => t.startsWith('Drag controls')), 'no instructions under the search box');
    for (const item of editor.palette.items) {
        const control = registry.get(item.itemId);
        // (The volume row is forced visible here, with no stream to set
        // its icon.)
        if (control?.visible && item.itemId !== 'gnome.volume-output')
            check(!!control.icon, `the palette shows an icon for ${item.itemId}`);
    }
    await screenshot('edit-mode');

    // Search: typing filters the palette; Escape clears it first.
    check(global.stage.key_focus === editor.palette.searchEntry.clutter_text,
        'the search box has the keyboard focus');
    for (const key of [Clutter.KEY_c, Clutter.KEY_a, Clutter.KEY_f])
        await input.tap(key); // eslint-disable-line no-await-in-loop
    await settle(200);
    const found = editor.palette.items.map(i => i.itemId);
    check(found.length === 1 && found[0] === 'turtle.caffeine', `"caf" finds Caffeine (${found})`);
    await screenshot('edit-mode-search');
    await input.tap(Clutter.KEY_Escape);
    await settle(200);
    check(editor.active && editor.palette.searchEntry.text === '' &&
        editor.palette.items.length > 1, 'Escape clears the search first');

    // Controls this computer can't show are greyed out and can't be added.
    const unavailable = editor.palette.items.find(i => i.unavailable);
    if (unavailable) {
        check(unavailable.has_style_pseudo_class('insensitive'), `${unavailable.itemId} is greyed out`);
        const before = JSON.stringify(registry.placement(unavailable.itemId));
        await input.drag(center(unavailable), [rect(Main.panel).x + rect(Main.panel).width * 0.3,
            rect(Main.panel).y + rect(Main.panel).height / 2]);
        await settle(200);
        check(JSON.stringify(registry.placement(unavailable.itemId)) === before,
            'an unavailable control can\'t be dragged into place');
    } else {
        console.log('controls test: every control is available here, skipping the greyed-out check');
    }

    // In Edit Mode, a control's context menu has its options.
    await input.click(center(caffeineButton), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click in Edit Mode to open the context menu');
    await settle(300);
    const labels = menus.menu._getMenuItems().map(i => i.label?.text).filter(t => t);
    for (const label of ['Show Icon', 'Show Text', 'Open Menu', 'Toggle', 'Remove from Top Bar',
        'Default Duration'])
        check(labels.includes(label), `the Edit Mode context menu has ${label}`);
    check(!labels.includes('Edit Layout…'), 'but not Edit Layout…');
    await screenshot('edit-mode-context-menu');
    const showText = menus.menu._getMenuItems().find(i => i.label?.text === 'Show Text');
    await input.click(center(showText));
    await waitFor(() => registry.prefs(registry.get('turtle.caffeine')).showText, 'Show Text to turn on');
    await waitFor(() => !menus.menu, 'the context menu to go');
    check(editor.active, 'still in Edit Mode');
    registry.setPref(registry.get('turtle.caffeine'), 'showText', false);
    await settle(200);

    // A click on a control does nothing while editing.
    const dark = registry.get('gnome.dark-mode');
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = settings.get_string('color-scheme');
    await input.click(center(dark.largeTile));
    await settle(200);
    check(settings.get_string('color-scheme') === scheme, 'clicking a tile in Edit Mode toggles nothing');

    // Palette → top bar: added, keeping its quick settings place.
    const touchpadItem = editor.palette.items.find(i => i.itemId === 'turtle.touchpad');
    check(touchpadItem, 'the palette lists Touchpad');
    const target = [rect(caffeineButton).x + rect(caffeineButton).width + 2,
        rect(Main.panel).y + rect(Main.panel).height / 2];
    await input.drag(center(touchpadItem), target);
    await waitFor(() => registry.placement('turtle.touchpad').panel === 'right',
        'a palette drop on the bar to add Touchpad there');
    check(registry.placement('turtle.touchpad').qs === 'qs-grid', 'it stays in quick settings too');
    await settle(300);
    await screenshot('edit-mode-added');

    // Quick settings → palette: removed from quick settings.
    await input.drag(center(dark.largeTile), center(editor.palette));
    await waitFor(() => registry.placement('gnome.dark-mode').qs === null,
        'dropping Dark Style on the palette to remove it from quick settings');
    await settle(300);

    // Escape ends it.
    await input.tap(Clutter.KEY_Escape);
    await waitFor(() => !editor.active, 'Escape to end Edit Mode');
    await waitFor(() => !qs().menu.isOpen, 'quick settings to close');
    check(Main.panel.menuManager._menus.includes(qs().menu), 'quick settings are back in the menu manager');
    check(Main.modalCount === 0, `no grab left (${Main.modalCount})`);
    check(!Main.panelLook._revealHolds.size, 'the bar is released');
    check(!caffeineButton.has_style_class_name('turtle-control-editing'), 'the highlights go');
    await waitFor(() => tray.box.width === 0, 'the placeholder to go');
    await waitFor(() => !dim.visible, 'the dim to go');
    registry.place('gnome.dark-mode', 'qs-grid', 'gnome.dnd');
    await settle();
}

async function testSuperDrag() {
    const ids = registry.zoneIds('right');
    check(ids.indexOf('turtle.caffeine') < ids.indexOf('turtle.touchpad'), 'Caffeine before Touchpad');
    const caffeineButton = button('turtle.caffeine');
    const touchpadButton = button('turtle.touchpad');
    const to = [rect(caffeineButton).x + 2, rect(caffeineButton).y + rect(caffeineButton).height / 2];
    await input.drag(center(touchpadButton), to, {superKey: true});
    await waitFor(() => {
        const order = registry.zoneIds('right');
        return order.indexOf('turtle.touchpad') < order.indexOf('turtle.caffeine');
    }, 'Super+drag to move Touchpad before Caffeine');
    check(!touchpadButton.menu.isOpen && !Main.overview.visible, 'without opening anything');
    await settle(300);
    await screenshot('super-drag');
}

async function testLockScreen() {
    const caffeine = registry.get('turtle.caffeine');
    Main.sessionMode.pushMode('unlock-dialog');
    try {
        await settle(300);
        check(!shown(button('turtle.caffeine')), 'top bar controls hide on the lock screen');
        check(controls.qsLayout.viewFor('turtle.caffeine') === null,
            'Caffeine (hidden on the lock screen) leaves quick settings');
    } finally {
        Main.sessionMode.popMode('unlock-dialog');
    }
    await settle(300);
    check(shown(button('turtle.caffeine')), 'they come back after unlocking');
    check(Main.panel._leftBox.get_child_at_index(0) === Main.panel.statusArea.dateMenu.container,
        'the clock is still first after unlocking');
    check(controls.qsLayout.viewFor('turtle.caffeine') === caffeine.largeTile, 'Caffeine is back in quick settings');
}

async function testTouchpad() {
    const touchpad = registry.get('turtle.touchpad');
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'});
    check(touchpad.visible, 'Touchpad shows with a touchpad (TURTLE_FAKE_TOUCHPAD)');
    settings.set_boolean('disable-while-typing', true);
    settings.set_string('send-events', 'enabled');
    await settle();
    check(!touchpad.active && touchpad.subtitle === 'Off while typing', 'off while typing by default');
    touchpad.activate();
    await settle();
    check(!settings.get_boolean('disable-while-typing') && touchpad.active,
        'one click lets it work while typing');
    touchpad.activate();
    check(settings.get_boolean('disable-while-typing'), 'and back');

    const labels = touchpad.getContextSettings().map(e => e.label);
    check(!labels.some(l => /Enabled/.test(l ?? '')), 'it never offers turning the touchpad off');
    settings.set_string('send-events', 'disabled');
    await settle();
    check(touchpad.subtitle === 'Off' && !touchpad.active, 'a touchpad turned off elsewhere shows as Off');
    settings.set_string('send-events', 'enabled');
}

// Network._updateIcon() switches the top bar network icon by setting its
// GBindingGroup's source, which notifies with the group's mutex held. Reading
// the source back from that notification deadlocked the shell at login on
// the laptop (Wi-Fi became the primary connection).
async function testNetworkPrimary() {
    const network = qs()._network;
    const binding = network?._primaryIndicatorBinding;
    if (!binding) {
        console.log('controls test: no network indicator, skipping the primary indicator check');
        return;
    }
    const original = binding.source;
    const originalIcon = network._primaryIndicator.icon_name;
    const fake = new St.Icon({icon_name: 'turtle-test-network-symbolic'});
    binding.source = fake;
    check(network._primaryIndicator.icon_name === 'turtle-test-network-symbolic',
        'the network icon follows a new primary toggle (no deadlock)');
    await settle(100);
    binding.source = original;
    network._primaryIndicator.icon_name = originalIcon;
    fake.destroy();
    await settle(100);
    check(!controls.qsLayout._syncLaterId, 'the status icons synced before the next frame');
}

async function testCaffeine() {
    const caffeine = registry.get('turtle.caffeine');
    caffeine.turnOn(30);
    check(caffeine.active && caffeine.shortText === '30m', 'timed Caffeine shows its time left');
    caffeine.turnOn(120);
    check(caffeine.shortText === '2h', 'hours read as hours');
    caffeine.turnOff();
    check(!caffeine.active && caffeine.shortText === null && caffeine._tickId === 0,
        'turning it off clears the timer');
    registry.settings.set_int('caffeine-default-duration', 15);
    caffeine.activate();
    check(caffeine.shortText === '15m', 'a click uses the default duration');
    caffeine.activate();
    check(!caffeine.active, 'a second click turns it off');
    registry.settings.reset('caffeine-default-duration');
}

export async function run() {
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();

    input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    await input.move([monitor.x + monitor.width / 2, monitor.y + monitor.height / 2], 300);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    controls = Main.turtleControls;
    check(controls, 'Turtle controls are on');
    registry = controls.registry;
    await waitFor(() => controls.ready, 'the stock controls', 10000);
    await settle(300);
    // Headless, there is no audio stream: show the volume row anyway.
    const volume = registry.get('gnome.volume-output');
    if (!volume.visible) {
        console.log('controls test: no audio stream, showing the volume row');
        volume.item.visible = true;
    }
    check(volume.visible, 'the volume control follows its stock row');

    await testNetworkPrimary();
    await testRegistry();
    await testQuickSettings();
    await testPanel();
    await testTray();
    await testContextMenu();
    await testEditMode();
    await testSuperDrag();
    await testLockScreen();
    await testTouchpad();
    await testCaffeine();

    registry.reset();
    await settle(300);
    check(!button('turtle.caffeine') && !button('turtle.touchpad'), 'Reset empties the top bar');
    await screenshot('reset');
    console.log('controls test: all checks passed');
}
