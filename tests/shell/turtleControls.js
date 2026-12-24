// turtle-shell: checks Turtle controls (js/ui/turtle/controls/) headless:
// the registry with the stock adapters and Turtle's own controls, the
// 4-column quick settings grid (a 1×1 tile doesn't widen it), controls in
// the top bar (zones, the centered workspace indicator, status icon
// de-duplication), the top bar dropdown borrowing the quick settings menu
// (header switch, inline slider, items closing it, closeQuickSettings(),
// gliding between dropdowns),
// click actions, the context menu, the layouts of 2×1 tiles, the sound
// device named above the volume slider, Edit Mode (palette drags, removal, the
// held bar, Escape, drags showing their drop as they go without flipping
// back and forth), Super+drag reordering, the lock screen, Caffeine's
// and Touchpad's logic, which items the Power Off menu shows, and the
// options of Battery, the clock and quick settings (areaSettings.js). Run with TURTLE_CONTROLS=1 TURTLE_PANEL=1
// TURTLE_PER_MONITOR_WORKSPACES=1 TURTLE_FAKE_TOUCHPAD=1 (tests/meson.build).
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as AnimationUtils from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {shortDeviceName} from 'resource:///org/gnome/shell/ui/turtle/controls/sliderDevice.js';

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
        this.touchscreen = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    }

    async touchDown(finger, [x, y]) {
        this.touchscreen.notify_touch_down(GLib.get_monotonic_time(), finger, x, y);
        await Scripting.sleep(60);
    }

    async touchMove(finger, from, to, steps = 12) {
        for (let i = 1; i <= steps; i++) {
            this.touchscreen.notify_touch_motion(GLib.get_monotonic_time(), finger,
                from[0] + (to[0] - from[0]) * i / steps,
                from[1] + (to[1] - from[1]) * i / steps);
            await Scripting.sleep(25); // eslint-disable-line no-await-in-loop
        }
    }

    async touchUp(finger) {
        this.touchscreen.notify_touch_up(GLib.get_monotonic_time(), finger);
        await Scripting.sleep(200);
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

// The width of a widget's contents (inside its padding and border).
function contentWidth(widget) {
    const box = widget.get_theme_node().get_content_box(widget.get_allocation_box());
    return box.get_width();
}

// How wide a control menu's contents are in quick settings (testQuickSettings).
let qsMenuWidth = 0;

// Moves the pointer from one point to another in steps.
async function glide(from, to, steps = 8) {
    for (let i = 1; i <= steps; i++) {
        // eslint-disable-next-line no-await-in-loop
        await input.move([
            from[0] + (to[0] - from[0]) * i / steps,
            from[1] + (to[1] - from[1]) * i / steps,
        ], 30);
    }
}

// Drags actor (a control's view) over points, then cancels with Escape.
// Each step lays the drop out. A drop it changes to must still be the drop
// under the pointer once laid out, and the pointer staying put must keep it
// (a layout that flips back and forth would do neither).
async function sweep(actor, points, what) {
    const editor = controls.editMode;
    await input.move(center(actor), 200);
    await input.button(Clutter.BUTTON_PRIMARY, true);
    check(editor.dragging, `${what}: dragging`);
    let changes = 0;
    let last = JSON.stringify(editor._drag.target);
    const unstable = [];
    for (const point of points) {
        await input.move(point, 40); // eslint-disable-line no-await-in-loop
        const drag = editor._drag;
        const shown = JSON.stringify(drag.target);
        const changed = shown !== last;
        if (changed)
            changes++;
        last = shown;
        if (changed && JSON.stringify(editor.dropTarget(drag, ...point)) !== shown)
            unstable.push(`${point.map(Math.round)}: ${shown} isn't the drop there once laid out`);
        drag._move(...point); // the pointer again, where it is
        if (JSON.stringify(drag.target) !== shown)
            unstable.push(`${point.map(Math.round)}: ${shown} → ${JSON.stringify(drag.target)} under a still pointer`);
        last = JSON.stringify(drag.target);
    }
    await input.tap(Clutter.KEY_Escape);
    await input.button(Clutter.BUTTON_PRIMARY, false);
    await settle(200);
    check(!editor.dragging, `${what}: Escape ends the drag`);
    check(changes > 3, `${what}: the drop follows the pointer (${changes} changes)`);
    check(unstable.length === 0,
        `${what}: the layout holds still (${unstable.length}: ${unstable.slice(0, 3).join('; ')})`);
}

function spanOf(actor) {
    const grid = qs().menu._grid;
    return grid.layout_manager.get_child_meta(grid, actor).column_span;
}

async function testRegistry() {
    const ids = registry.controls.map(c => c.id);
    for (const id of ['turtle.caffeine', 'turtle.touchpad', 'turtle.version', 'gnome.volume-output',
        'gnome.dark-mode', 'gnome.night-light', 'gnome.screenshot', 'gnome.power'])
        check(ids.includes(id), `${id} is registered`);
    check(qs().menu._grid.layout_manager.n_columns === 4, 'the grid has 4 columns');

    // The default grid leaves out Dark Style, Airplane Mode and Touchpad
    // (still in the palette); the rest of this test places two of them.
    const defaults = registry.zoneIds('qs-grid');
    for (const id of ['gnome.dark-mode', 'gnome.airplane', 'turtle.touchpad'])
        check(!defaults.includes(id), `${id} isn't in quick settings by default`);
    registry.place('turtle.touchpad', 'qs-grid');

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
    // With no status icon shown, the system menu button shows a placeholder.
    const indicators = qs()._indicators;
    const placeholder = controls.qsLayout._emptyIcon;
    const others = () => indicators.get_children().filter(c => c !== placeholder);
    check(placeholder.get_parent() === indicators && indicators.get_last_child() === placeholder,
        'the placeholder is last in the system menu button');
    check(placeholder.visible === !others().some(c => c.visible), 'it shows only without status icons');
    const wasVisible = others().map(c => [c, c.visible]);
    others().forEach(c => (c.visible = false));
    await settle(100);
    check(placeholder.visible && placeholder.mapped && qs().width > 0,
        'with no status icon, the system menu button shows the placeholder');
    await screenshot('qs-placeholder');
    wasVisible.forEach(([c, visible]) => (c.visible = visible));
    await settle(100);
    check(placeholder.visible === !others().some(c => c.visible), 'and hides with status icons back');

    await openQs();
    // Power Mode's menu header has no switch (its profiles aren't on/off).
    const powerMode = registry.get('gnome.power-mode');
    if (powerMode)
        check(powerMode._headerSwitch && !powerMode._headerSwitch.visible, 'no header switch for Power Mode');
    check(registry.get('turtle.caffeine')._headerSwitch?.visible, 'Caffeine keeps its header switch');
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
    qsMenuWidth = contentWidth(volume.qsMenu.box);
    check(qsMenuWidth > 0, `the menu has a width in quick settings (${qsMenuWidth})`);
    await screenshot('qs-small-slider-menu');
    volume.qsMenu.close({animate: false});
    await settle(300);
    registry.setPref(volume, 'qsView', 'slider');
    await settle(300);
    check(controls.qsLayout.viewFor('gnome.volume-output') === volume.sliderTile,
        'Slider brings the slider row back');
    await closeQs();
}

async function testVersion() {
    const version = registry.get('turtle.version');
    check(version, 'Version control is registered');
    check(registry.placement('turtle.version').panel === 'left',
        'Version control is placed in the left top bar zone by default');
    const btn = button('turtle.version');
    check(btn && btn.visible && btn.mapped, 'Version control button is visible in the top bar');
    const clock = Main.panel.statusArea.dateMenu.container;
    check(Main.panel._leftBox.get_child_at_index(0) === clock, 'clock stays first');
    check(rect(btn).x >= rect(clock).x + rect(clock).width - 1,
        'Version control sits to the right of the clock');
    const prefs = registry.prefs(version);
    check(prefs.showIcon && prefs.showText, 'Version control shows both icon and text by default');
    check(btn._icon.visible && btn._label.visible, 'both icon and label actors are visible');
    check(btn._label.text === version.shortText && btn._label.text.length > 0,
        `Version control label shows version text (${btn._label.text})`);
    const iconNames = version.icon?.get_names?.() ?? [];
    const expectedIcon = version.buildInfo.channel === 'nightly' ? 'moon-symbolic' : 'cat-symbolic';
    check(iconNames.includes(expectedIcon),
        `Version control icon is ${expectedIcon} (got ${iconNames})`);
    await input.click(center(btn));
    await waitFor(() => btn.menu.isOpen, 'clicking Version control to open its menu');
    await settle(250);
    await screenshot('version-menu');
    btn.menu.close({animate: false});
    await settle(200);
}

async function testPanel() {
    const caffeine = registry.get('turtle.caffeine');
    // Its icon ships with the shell (a missing one draws image-missing).
    const iconName = caffeine.icon?.get_names?.()[0];
    let iconShipped = false;
    try {
        iconShipped = !!Gio.resources_lookup_data(
            `/org/gnome/shell/icons/scalable/status/${iconName}.svg`, 0);
    } catch {}
    check(iconName === 'coffee-mug-symbolic' && iconShipped,
        `Caffeine's icon (${iconName}) is in the shell's icon resources`);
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
    // Every dropdown gets the width a menu has in quick settings, whatever
    // it shows.
    check(Math.abs(contentWidth(menu.box) - qsMenuWidth) <= 1,
        `the dropdown is as wide as the menu in quick settings (${contentWidth(menu.box)} vs ${qsMenuWidth})`);
    const dropdownWidth = caffeineButton.menu._boxPointer.width;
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
    check(Math.abs(contentWidth(volume.qsMenu.box) - qsMenuWidth) <= 1,
        `the volume dropdown is as wide too (${contentWidth(volume.qsMenu.box)} vs ${qsMenuWidth})`);
    check(Math.abs(volumeButton.menu._boxPointer.width - dropdownWidth) <= 1,
        `dropdowns are all the same width (${volumeButton.menu._boxPointer.width} vs ${dropdownWidth})`);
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

const menuLabels = menu => menu._getMenuItems().map(i => i.label?.text).filter(t => t);

// What's wrong with the top bar dropdowns, if anything: an open one must be
// shown with its content, a closed one hidden, and no grab left behind.
function dropdownProblems(buttons) {
    const problems = [];
    const open = buttons.filter(b => b.menu.isOpen);
    if (open.length > 1)
        problems.push(`${open.length} dropdowns open`);
    for (const b of buttons) {
        const {menu} = b;
        const id = b.control.id;
        if (menu.isOpen && !menu._boxPointer.visible)
            problems.push(`${id} is open but not shown`);
        if (menu.isOpen && menu.box.get_n_children() === 0)
            problems.push(`${id} is open but empty`);
        if (!menu.isOpen && menu._boxPointer.visible)
            problems.push(`${id} is closed but shown`);
        const hosted = b.control.qsMenu;
        if (hosted && menu.isOpen !== (hosted.box.get_parent() === menu.box))
            problems.push(`${id} ${menu.isOpen ? 'lost' : 'kept'} its menu`);
    }
    return problems;
}

// Gliding over the top bar with a dropdown open switches dropdowns; going
// back and forth faster than their animations never leaves an empty one or
// a grab behind. Like a laptop's bar: battery, Wi-Fi, two brightness
// sliders, volume, plus a tray icon, the clock and the system menu.
async function testHoverSwitch() {
    const ids = ['gnome.battery', 'gnome.wifi', 'gnome.brightness',
        'gnome.keyboard-backlight', 'gnome.volume-output', 'turtle.caffeine'];
    const forced = [];
    for (const id of ids) {
        const control = registry.get(id);
        check(control, `${id} is registered`);
        if (!control.visible && control.item) {
            control.item.visible = true;
            forced.push(control);
        }
    }
    for (const id of ids)
        registry.place(id, 'right');
    const tray = new PanelMenu.Button(0.5, 'Fake Tray Icon', false);
    tray.add_child(new St.Icon({icon_name: 'face-smile-symbolic', style_class: 'system-status-icon'}));
    tray.menu.addAction('Tray Item', () => {});
    Main.panel.addToStatusArea('appindicator-turtle-hover', tray, 1, 'right');
    Main.panel.turtleTray.adopt(tray);
    await settle(400);
    const buttons = ids.map(button);
    check(buttons.every(b => b?.visible), `every control has a shown button (${ids})`);
    const targets = [...buttons, tray, qs(), Main.panel.statusArea.dateMenu];
    const points = targets.map(t => center(t));
    const panelMenus = () => [...targets.map(t => t.menu)];

    const problems = () => {
        const found = dropdownProblems(buttons);
        const open = panelMenus().filter(m => m.isOpen);
        if (open.length > 1)
            found.push(`${open.length} menus open`);
        for (const m of [tray.menu, qs().menu, Main.panel.statusArea.dateMenu.menu]) {
            if (m.isOpen && !m.actor.visible)
                found.push('a stock menu is open but not shown');
        }
        if (open.length === 0 && (Main.modalCount !== 0 || global.stage.get_grab_actor()))
            found.push(`no menu open but a grab is left (${Main.modalCount})`);
        return found;
    };

    // A fixed pseudo-random walk (the same every run).
    let seed = 7;
    const random = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
    const delays = [0, 5, 15, 30, 60, 120, 200];
    const failures = [];
    await input.click(points[2]);
    await waitFor(() => buttons[2].menu.isOpen, 'the brightness dropdown to open');
    await settle(400);
    for (let round = 0; round < 40 && failures.length < 10; round++) {
        const steps = 2 + Math.floor(random() * 6);
        const walk = [];
        for (let i = 0; i < steps; i++) {
            const target = Math.floor(random() * targets.length);
            const delay = delays[Math.floor(random() * delays.length)];
            const click = random() < 0.15;
            walk.push(`${click ? 'click ' : ''}${target}/${delay}`);
            // eslint-disable-next-line no-await-in-loop
            await input.move(points[target], delay);
            if (click) {
                // eslint-disable-next-line no-await-in-loop
                await input.button(Clutter.BUTTON_PRIMARY, true);
                // eslint-disable-next-line no-await-in-loop
                await input.button(Clutter.BUTTON_PRIMARY, false);
            }
        }
        // eslint-disable-next-line no-await-in-loop
        await settle(500);
        const found = problems();
        if (found.length) {
            failures.push(`round ${round} [${walk}]: ${found.join(', ')}`);
            // eslint-disable-next-line no-await-in-loop
            await screenshot(`hover-switch-${round}`);
        }
        if (!panelMenus().some(m => m.isOpen)) {
            // eslint-disable-next-line no-await-in-loop
            await input.click(points[Math.floor(random() * 5) + 1]);
        }
    }
    console.log(`controls test: targets ${targets.map(t => t.control?.id ?? t.constructor.name)}`);
    check(failures.length === 0, `switching dropdowns by hovering stays consistent:\n${failures.join('\n')}`);

    for (const m of panelMenus())
        m.close({animate: false});
    await settle(500);

    // From the system menu to Volume: quick settings doesn't take the
    // borrowed menu for its own open submenu, so closing doesn't close the
    // dropdown that's opening.
    await input.click(center(qs()));
    await waitFor(() => qs().menu.isOpen, 'the system menu to open');
    await settle(400);
    const volume = registry.get('gnome.volume-output');
    await input.move(center(button('gnome.volume-output')), 0);
    await waitFor(() => !qs().menu.isOpen, 'gliding to Volume to close the system menu');
    await settle(500);
    check(button('gnome.volume-output').menu.isOpen &&
        volume.qsMenu.box.get_parent() === button('gnome.volume-output').menu.box,
    'and open the Volume dropdown with its menu');
    check(qs().menu._activeMenu !== volume.qsMenu, 'quick settings has no open submenu');
    button('gnome.volume-output').menu.close({animate: false});
    await settle(400);
    check(Main.modalCount === 0 && !global.stage.get_grab_actor(),
        `no grab is left (${Main.modalCount}, ${global.stage.get_grab_actor()})`);
    tray.destroy();
    for (const id of ids)
        registry.remove(id, 'panel');
    for (const control of forced)
        control.item.visible = false;
    await settle(300);
}

async function testContextMenu() {
    registry.place('turtle.caffeine', 'right');
    await settle(300);
    const caffeine = registry.get('turtle.caffeine');
    let caffeineButton = button('turtle.caffeine');
    await input.click(center(caffeineButton), Clutter.BUTTON_SECONDARY);
    const menus = controls.contextMenus;
    await waitFor(() => menus.menu?.isOpen, 'a right click to open the context menu');
    check(!caffeineButton.menu.isOpen, 'not the dropdown');
    await settle(300);
    // Outside Edit Mode: its settings, but nothing that changes the layout.
    let labels = menuLabels(menus.menu);
    check(labels[1] === 'Show Menu',
        `a control whose click toggles offers Show Menu first (${labels})`);
    for (const label of ['Show Text', 'Open Menu', 'Toggle', 'Default Duration'])
        check(labels.includes(label), `outside Edit Mode the context menu has ${label}`);
    check(!labels.includes('Remove from Top Bar'), 'but not Remove');
    check(!labels.includes('Show Icon'), 'nor Show Icon while the icon is all it shows (it stays on)');
    check(labels.at(-1) === 'Edit Layout…', 'and ends with Edit Layout…');
    await screenshot('context-menu');
    const showMenu = menus.menu._getMenuItems().find(i => i.label?.text === 'Show Menu');
    await input.click(center(showMenu));
    await waitFor(() => caffeineButton.menu.isOpen, 'Show Menu to open the dropdown');
    check(!caffeine.active, 'without toggling Caffeine');
    caffeineButton.menu.close({animate: false});
    await waitFor(() => !menus.menu, 'the menu to close');
    await settle(200);

    // In quick settings: no Style or Remove outside Edit Mode.
    await openQs();
    await input.click(center(caffeine.largeTile), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on a quick settings tile');
    await settle(300);
    labels = menuLabels(menus.menu);
    check(labels.includes('Edit Layout…') &&
        !labels.includes('Style') && !labels.includes('Remove from Quick Settings'),
    `a quick settings tile's menu has its settings but no Style or Remove (${labels})`);
    check(!labels.includes('Top Bar Status Icon'),
        `no Top Bar Status Icon while it's in the top bar (${labels})`);
    menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');
    registry.remove('turtle.caffeine', 'panel');
    await settle(300);
    await input.click(center(caffeine.largeTile), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on the tile, out of the top bar');
    await settle(300);
    labels = menuLabels(menus.menu);
    check(labels.includes('Top Bar Status Icon'), `out of the top bar, Top Bar Status Icon is back (${labels})`);
    menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');
    await closeQs();
    registry.place('turtle.caffeine', 'right');
    await settle(300);
    caffeineButton = button('turtle.caffeine'); // (a new one)

    // A control without text in the top bar: no Show Icon (it can't go).
    registry.place('gnome.settings', 'right');
    await settle(300);
    await input.click(center(button('gnome.settings')), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on Settings in the top bar');
    await settle(300);
    labels = menuLabels(menus.menu);
    check(!labels.includes('Show Icon') && !labels.includes('Show Text'),
        `Settings in the top bar offers no Show Icon or Show Text (${labels})`);
    menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');
    registry.remove('gnome.settings', 'panel');
    await settle(200);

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
    const items = menuLabels(menus.menu);
    check(items.length === 1 && items[0] === 'Edit Layout…', `the empty bar only offers Edit Layout… (${items})`);
    menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');
}

// In Edit Mode, a finger drags like the mouse does.
async function testTouchDrag() {
    const editor = controls.editMode;
    const {settings} = registry;
    const savedGrid = settings.get_strv('qs-grid');
    const savedPanel = settings.get_string('panel-layout');
    const barRect = rect(Main.panel);
    const offBar = [barRect.x + 40, barRect.y + barRect.height + 120];

    // Off the bar: removed from it.
    const from = center(button('turtle.touchpad').container);
    await input.touchDown(0, from);
    check(editor.dragging, 'a finger on a control drags it');
    await input.touchMove(0, from, offBar);
    check(registry.placement('turtle.touchpad').panel === null, 'it follows the finger');
    // Another finger and the mouse neither move nor drop it.
    const elsewhere = center(button('turtle.caffeine').container);
    await input.touchDown(1, elsewhere);
    await input.touchMove(1, elsewhere, from, 4);
    await input.touchUp(1);
    await input.click(from);
    check(editor.dragging && registry.placement('turtle.touchpad').panel === null,
        'another finger or the mouse doesn\'t take the drag over');
    await screenshot('edit-mode-touch');
    await input.touchUp(0);
    check(!editor.dragging && registry.placement('turtle.touchpad').panel === null,
        'lifting the finger drops it');

    // From the palette, back onto the bar.
    const item = editor.palette.items.find(i => i.itemId === 'turtle.touchpad');
    const itemAt = center(item);
    await input.touchDown(0, itemAt);
    check(editor.dragging, 'a finger drags a palette item');
    await input.touchMove(0, itemAt, from);
    await input.touchUp(0);
    check(!editor.dragging && registry.placement('turtle.touchpad').panel !== null,
        'dropped on the top bar, it\'s added');

    // In quick settings, and Escape puts it back.
    const [first, second] = controls.qsLayout.views('qs-grid').filter(v => spanOf(v.actor) === 2);
    const tileAt = center(first.actor);
    await input.touchDown(0, tileAt);
    await input.touchMove(0, tileAt, center(second.actor));
    check(registry.zoneIds('qs-grid').join() !== savedGrid.join(), 'a finger moves a tile');
    await input.tap(Clutter.KEY_Escape);
    await input.touchUp(0);
    check(!editor.dragging && editor.active && settings.get_strv('qs-grid').join() === savedGrid.join(),
        'Escape puts it back');

    settings.set_string('panel-layout', savedPanel);
    await settle(300);
}

async function testEditMode() {
    // Hidden controls stay hidden through Edit Mode (moving a hidden stock
    // tile to the stash and back mustn't show it: show-on-set-parent).
    const hiddenBefore = registry.controls.filter(c => !c.visible).map(c => c.id);
    const stillHidden = when => {
        for (const id of hiddenBefore)
            check(!registry.get(id).visible, `${id} stays hidden ${when}`);
    };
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
        if (control)
            check(!!control.icon, `the palette shows an icon for ${item.itemId} (visible: ${control.visible})`);
        check(!item.has_style_pseudo_class('insensitive'), `${item.itemId} isn't greyed out in the palette`);
    }
    check(!editor.palette.items.some(i => i.get_children().length > 2),
        'palette items have no "where it\'s placed" subtitle');
    // Sections, in order, each control once; an even grid.
    const sections = editor.palette.sectionTitles;
    const order = ['Connectivity', 'Sound & Display', 'System & Hardware', 'Utilities', 'Fun', 'Other'];
    check(sections.length >= 3 && sections.every((t, i) => i === 0 ||
        order.indexOf(sections[i - 1]) < order.indexOf(t)),
    `the palette is in sections, in order (${sections})`);
    const ids = editor.palette.items.map(i => i.itemId);
    check(ids[0] === 'gnome.wifi' || !registry.get('gnome.wifi'), `Wi-Fi comes first (${ids[0]})`);
    const sectionOf = id => editor.palette.items.find(i => i.itemId === id)
        ?.get_parent().get_parent().get_first_child().text;
    check(sectionOf('turtle-tray') === 'Other' && sectionOf('turtle.version') === 'Other',
        `App Indicators and Version are under Other (${sectionOf('turtle-tray')}, ${sectionOf('turtle.version')})`);
    check(sectionOf('turtle.caffeine') === 'Utilities', `Caffeine is under Utilities (${sectionOf('turtle.caffeine')})`);
    check(ids.length === registry.controls.length + 1 && new Set(ids).size === ids.length,
        `every control is listed once (${ids.length} for ${registry.controls.length} + App Indicators)`);
    const monitor = Main.layoutManager.primaryMonitor;
    check(rect(editor.palette).y >= monitor.y && rect(editor.palette).y + rect(editor.palette).height <=
        monitor.y + monitor.height, 'the palette fits on the screen (it scrolls)');
    const sizes = new Set(editor.palette.items.map(i => `${i.width}×${i.height}`));
    check(sizes.size === 1, `palette items are all the same size (${[...sizes]})`);
    const lines = Math.max(...editor.palette.items.map(i =>
        i.get_last_child().clutter_text.get_layout().get_line_count()));
    check(lines === 2, `long names take two lines, no more (${lines})`);
    check(editor.palette.items.every(i => !i.get_theme_node().get_background_color().alpha),
        'palette items have no background');
    // Its buttons are filled like quick settings' (both follow the tint).
    const toggleFill = registry.get('gnome.dark-mode').largeTile.get_theme_node().get_background_color();
    const resetFill = editor.palette.resetButton.get_theme_node().get_background_color();
    check(resetFill.equal(toggleFill),
        `the palette's buttons are filled like quick settings' (${resetFill.to_string()} vs ${toggleFill.to_string()})`);
    check(Main.panel.turtleTray.box.track_hover, 'the App Indicators box is hovered as a whole');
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

    // Hovering a top bar control or a top row button shows its name; a 2×1
    // tile (its name is on it) and a drag show none.
    const tooltipText = () => Main.uiGroup.get_children().find(c =>
        c.has_style_class_name?.('turtle-control-tooltip') && c.visible)?.text ?? null;
    // Right away: no waiting for it.
    const hover = async actor => {
        await input.move(center(actor), 150);
        return tooltipText();
    };
    let tip = await hover(caffeineButton);
    check(tip === 'Caffeine', `hovering a top bar control shows its name (${tip})`);
    await screenshot('edit-mode-tooltip');
    tip = await hover(controls.qsLayout.viewFor('gnome.screenshot'));
    check(tip === 'Take Screenshot', `hovering a stock top row button shows its name (${tip})`);
    const volume = controls.qsLayout.viewFor('gnome.volume-output');
    if (volume?.mapped) {
        tip = await hover(volume);
        check(tip === 'Volume', `hovering a slider row shows its name (${tip})`);
    }
    const largeTile = registry.controls.map(c => controls.qsLayout.viewFor(c.id))
        .find(v => v?.mapped && v.get_parent() === qs().menu._grid && spanOf(v) === 2);
    if (largeTile) {
        tip = await hover(largeTile);
        check(tip === null, `a 2×1 tile shows no tooltip (${tip})`);
    }
    tip = await hover(caffeineButton);
    await input.button(Clutter.BUTTON_PRIMARY, true);
    const [cx, cy] = center(caffeineButton);
    await glide([cx, cy], [cx + 30, cy + 40], 4);
    await settle(700);
    check(tip === 'Caffeine' && editor.dragging && tooltipText() === null,
        `a drag hides the tooltip (${tip}, ${editor.dragging}, ${tooltipText()})`);
    await glide([cx + 30, cy + 40], [cx, cy], 4);
    await input.button(Clutter.BUTTON_PRIMARY, false);
    await settle(300);

    // Every view asks for symbolic icons: the Settings app's icon is the
    // same symbolic gear in the top bar, the palette and quick settings.
    registry.place('gnome.settings', 'right');
    await settle(300);
    const settingsIcon = button('gnome.settings')?._icon;
    const paletteIcon = editor.palette.items.find(i => i.itemId === 'gnome.settings')?.get_first_child();
    for (const [where, icon] of [['top bar', settingsIcon], ['palette', paletteIcon]]) {
        const style = icon?.get_theme_node().get_icon_style();
        check(style === St.IconStyle.SYMBOLIC, `the ${where} asks for the symbolic Settings icon (${style})`);
        if (registry.get('gnome.settings').visible)
            check(icon.is_symbolic, `the ${where} draws a symbolic Settings icon`);
    }
    registry.remove('gnome.settings', 'panel');
    await settle(200);

    // Hidden controls placed in quick settings show greyed out there (and
    // their hidden stock tiles stay hidden).
    stillHidden('in Edit Mode');
    const hidden = registry.controls.find(c => !c.visible && registry.placement(c.id).qs);
    if (hidden) {
        const ghost = controls.qsLayout.viewFor(hidden.id);
        check(ghost?.constructor.name.includes('GhostTile') && ghost.mapped && ghost.opacity < 255,
            `hidden ${hidden.id} shows greyed out in quick settings (${ghost?.constructor.name})`);
    }
    // A hidden slider (Microphone with nothing recording) still looks like
    // a slider row.
    const hiddenSlider = registry.controls.find(c => !c.visible && c.sliderTile &&
        controls.qsLayout.viewFor(c.id)?.shape === 'slider');
    if (hiddenSlider) {
        const ghost = controls.qsLayout.viewFor(hiddenSlider.id);
        const parts = ghost.get_child()?.get_children() ?? [];
        check(ghost.has_style_class_name('quick-slider') &&
            parts.some(p => p.child?.constructor.name === 'Slider'),
        `hidden ${hiddenSlider.id} shows as a slider, not a button`);
        const rowHeight = registry.get('gnome.volume-output').sliderTile.height;
        check(Math.abs(ghost.height - rowHeight) <= 1,
            `it's as tall as a slider row (${ghost.height} vs ${rowHeight})`);
        check(spanOf(ghost) === 4, 'and spans the whole row');
    } else {
        console.log('controls test: no hidden slider here, skipping the ghost slider check');
    }
    if (hidden) {
        // And in the top bar.
        registry.place(hidden.id, 'right');
        await settle(300);
        const hiddenButton = button(hidden.id);
        check(hiddenButton?.visible && hiddenButton.mapped && hiddenButton.opacity < 255,
            `and in the top bar (${hiddenButton?.visible} ${hiddenButton?.opacity})`);
        await screenshot('edit-mode-hidden');
        registry.remove(hidden.id, 'panel');
        await settle(200);
    } else {
        console.log('controls test: no hidden control here, skipping the greyed-out check');
    }

    // The App Indicators box is dragged as a whole, and can't go in quick
    // settings (the cursor and a tooltip say so).
    const trayFrom = center(tray.container);
    const clockRect = rect(Main.panel.statusArea.dateMenu.container);
    await input.drag(trayFrom, [clockRect.x + clockRect.width + 4, clockRect.y + clockRect.height / 2]);
    await waitFor(() => registry.placement('turtle-tray').panel === 'left',
        'dragging the App Indicators box after the clock');
    await settle(300);
    const gridRect = rect(qs().menu._grid);
    await input.move(center(tray.container), 200);
    await input.button(Clutter.BUTTON_PRIMARY, true);
    const gridPoint = [gridRect.x + gridRect.width / 2, gridRect.y + gridRect.height / 2];
    await glide(center(tray.container), gridPoint);
    await settle(100);
    const reason = editor._drag?.reason ?? null;
    check(reason === 'Can’t be placed in Quick Settings', `over quick settings, a tooltip says why (${reason})`);
    await screenshot('edit-mode-invalid-drop');
    await input.button(Clutter.BUTTON_PRIMARY, false);
    await settle(200);
    check(!registry.placement('turtle-tray').qs && registry.placement('turtle-tray').panel === 'left',
        'dropping it there does nothing');
    registry.place('turtle-tray', 'right');
    await settle(200);

    // The top row: with its left side empty, a control can go there again.
    registry.remove('gnome.battery', 'qs');
    await settle(300);
    const screenshotView = controls.qsLayout.viewFor('gnome.screenshot');
    const rowRect = rect(controls.qsLayout.topRowActor);
    await input.drag(center(screenshotView), [rowRect.x + 6, rowRect.y + rowRect.height / 2]);
    await waitFor(() => {
        const row = registry.zoneIds('qs-top-row');
        return row.indexOf('gnome.screenshot') < row.indexOf('spacer');
    }, 'dragging Take Screenshot to the empty left side of the top row');
    await settle(300);
    await screenshot('edit-mode-top-row-left');
    registry.settings.reset('qs-top-row');
    await settle(200);

    // In Edit Mode, a control's context menu has its options.
    await input.click(center(caffeineButton), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click in Edit Mode to open the context menu');
    await settle(300);
    const labels = menus.menu._getMenuItems().map(i => i.label?.text).filter(t => t);
    for (const label of ['Show Text', 'Open Menu', 'Toggle', 'Remove from Top Bar',
        'Default Duration'])
        check(labels.includes(label), `the Edit Mode context menu has ${label}`);
    check(!labels.includes('Edit Layout…') && !labels.includes('Show Menu'), 'but not Edit Layout… or Show Menu');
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
    // (The palette scrolls when it's taller than the screen allows.)
    AnimationUtils.ensureActorVisibleInScrollView(editor.palette._scroll, touchpadItem);
    await settle(400);
    const target = [rect(caffeineButton).x + rect(caffeineButton).width + 2,
        rect(Main.panel).y + rect(Main.panel).height / 2];
    await input.drag(center(touchpadItem), target);
    await waitFor(() => registry.placement('turtle.touchpad').panel === 'right',
        'a palette drop on the bar to add Touchpad there');
    check(registry.placement('turtle.touchpad').qs === 'qs-grid', 'it stays in quick settings too');
    await settle(300);
    await screenshot('edit-mode-added');

    // A drag shows its drop as it goes: the layout changes under it, but
    // nothing is saved until it drops, and Escape puts it back.
    const savedGrid = registry.settings.get_strv('qs-grid');
    const largeTiles = controls.qsLayout.views('qs-grid')
        .filter(v => v.actor === registry.get(v.id)?.largeTile);
    const [first, second] = largeTiles;
    check(first && second, `two large tiles to reorder (${largeTiles.map(v => v.id)})`);
    const secondTile = second.actor;
    const firstRect = rect(first.actor);
    const onFirst = [firstRect.x + 8, firstRect.y + firstRect.height / 2];
    await input.move(center(secondTile), 200);
    await input.button(Clutter.BUTTON_PRIMARY, true);
    await glide(center(secondTile), onFirst);
    await settle(100);
    const draftGrid = registry.zoneIds('qs-grid');
    check(draftGrid.indexOf(second.id) < draftGrid.indexOf(first.id),
        `mid-drag, quick settings show ${second.id} before ${first.id}`);
    const [sr, fr] = [rect(secondTile), rect(first.actor)];
    check(sr.y < fr.y || (sr.y === fr.y && sr.x < fr.x), 'its tile is laid out there');
    check(secondTile.opacity < 255, 'dimmed');
    check(registry.settings.get_strv('qs-grid').join() === savedGrid.join(), 'but nothing is saved yet');
    await screenshot('edit-mode-live-drag');
    await input.tap(Clutter.KEY_Escape);
    await input.button(Clutter.BUTTON_PRIMARY, false);
    await settle(200);
    check(registry.zoneIds('qs-grid').join() === savedGrid.join() && secondTile.opacity === 255,
        'Escape puts it back');
    await input.drag(center(secondTile), onFirst);
    await waitFor(() => {
        const ids = registry.settings.get_strv('qs-grid');
        return ids.indexOf(second.id) < ids.indexOf(first.id);
    }, 'dropping it there saves it');
    check(secondTile.opacity === 255, 'not dimmed once dropped');
    registry.settings.set_strv('qs-grid', savedGrid);
    await settle(300);

    // In the grid a tile takes the place of the tile under the pointer, so
    // over each of the half-row tiles after it and back again, it's laid
    // out right under the pointer.
    const gridViews = controls.qsLayout.views('qs-grid');
    const runIds = [first.id];
    for (const v of gridViews.slice(gridViews.findIndex(g => g.id === first.id) + 1)) {
        if (spanOf(v.actor) !== 2)
            break;
        runIds.push(v.id);
    }
    check(runIds.length >= 4, `half-row tiles in a run to drag over (${runIds})`);
    // (Left of their middles: inserting before the item past the pointer
    // would put it a place too early there.)
    const slots = runIds.map(id => {
        const r = rect(controls.qsLayout.viewFor(id));
        return [r.x + r.width / 3, r.y + r.height / 2];
    });
    const underPointer = ([px, py]) => {
        const r = rect(first.actor);
        return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
    };
    const missed = [];
    await input.move(slots[0], 200);
    await input.button(Clutter.BUTTON_PRIMARY, true);
    let from = slots[0];
    for (const to of [...slots.slice(1), ...slots.slice(0, -1).reverse()]) {
        await glide(from, to); // eslint-disable-line no-await-in-loop
        await settle(100); // eslint-disable-line no-await-in-loop
        if (!underPointer(to))
            missed.push(`${to.map(Math.round)}: ${registry.zoneIds('qs-grid')}`);
        from = to;
    }
    await input.tap(Clutter.KEY_Escape);
    await input.button(Clutter.BUTTON_PRIMARY, false);
    await settle(200);
    check(missed.length === 0,
        `a tile dragged over the others lands under the pointer (${missed.slice(0, 2).join('; ')})`);
    check(registry.zoneIds('qs-grid').join() === savedGrid.join(), 'and Escape puts it back');

    // Dragged off the bar, a control leaves it as it goes; its button waits
    // (the drag draws it) and comes back with it.
    const savedPanel = registry.settings.get_string('panel-layout');
    const touchpadButton = button('turtle.touchpad');
    const touchpadAt = center(touchpadButton.container);
    const barRect = rect(Main.panel);
    const offBar = [barRect.x + 40, barRect.y + barRect.height + 120];
    await input.move(touchpadAt, 200);
    await input.button(Clutter.BUTTON_PRIMARY, true);
    await glide(touchpadAt, offBar);
    await settle(100);
    check(registry.placement('turtle.touchpad').panel === null, 'off the bar, Touchpad leaves it mid-drag');
    check(button('turtle.touchpad') === touchpadButton && !touchpadButton.container.mapped,
        'its button waits, hidden');
    await glide(offBar, touchpadAt);
    await settle(100);
    check(registry.placement('turtle.touchpad').panel === 'right' && touchpadButton.container.mapped,
        'back on its place, it comes back');
    await input.button(Clutter.BUTTON_PRIMARY, false);
    await settle(200);
    check(registry.settings.get_string('panel-layout') === savedPanel, 'dropped where it was, nothing changes');

    // No flipping back and forth: across the bar, and all over the grid
    // with a large tile and a slider row.
    const barY = barRect.y + barRect.height / 2;
    const barPoints = [];
    for (let x = barRect.x + 4; x < barRect.x + barRect.width - 4; x += 8)
        barPoints.push([x, barY]);
    await sweep(button('turtle.caffeine').container, barPoints, 'the top bar');
    const gridArea = rect(qs().menu._grid);
    const gridPoints = [];
    for (let y = gridArea.y + 6; y < gridArea.y + gridArea.height; y += 22) {
        for (let x = gridArea.x + 6; x < gridArea.x + gridArea.width; x += 22)
            gridPoints.push([x, y]);
    }
    await sweep(first.actor, gridPoints, 'a large tile');
    const slider = controls.qsLayout.views('qs-grid')
        .find(v => v.actor === registry.get(v.id)?.sliderTile);
    if (slider)
        await sweep(slider.actor, gridPoints, 'a slider row');
    check(registry.settings.get_strv('qs-grid').join() === savedGrid.join() &&
        registry.settings.get_string('panel-layout') === savedPanel,
    'cancelled drags save nothing');

    await testTouchDrag();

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
    await settle(300);
    const grid = qs().menu._grid;
    check(!grid.get_children().some(c => c.constructor.name.includes('GhostTile')),
        'hidden controls hide again');
    stillHidden('after Edit Mode');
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
    check(!touchpad.hasMenu && !(touchpad.largeTile instanceof QuickMenuToggle),
        'Touchpad is a plain toggle, no menu');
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

    check(touchpad.getContextSettings().length === 0, 'and no settings of its own in the right-click menu');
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

// The layouts of a 2×1 tile that toggles and has a menu (tileLayout.js),
// on Caffeine's tile: Click Action × Split Button.
async function testTileLayouts() {
    const caffeine = registry.get('turtle.caffeine');
    const tile = caffeine.largeTile;
    const menus = controls.contextMenus;
    for (const [id, largeClick] of [['gnome.bluetooth', 'menu'], ['gnome.wifi', 'menu'],
        ['gnome.wired', 'menu'], ['gnome.power-mode', 'menu'], ['gnome.vpn', 'toggle'],
        ['gnome.keyboard-backlight', 'toggle']]) {
        const control = registry.get(id);
        if (!control)
            continue;
        const prefs = registry.prefs(control);
        check(prefs.largeClick === largeClick && prefs.largeSplit,
            `${id}: a click on its tile defaults to ${largeClick}, split`);
    }
    const keyboard = registry.get('gnome.keyboard-backlight');
    if (keyboard) {
        check(keyboard.largeTile.iconName === 'keyboard-brightness-symbolic',
            'Keyboard has the keyboard brightness icon');
    }
    const wired = registry.get('gnome.wired');
    if (wired) {
        console.log(`controls test: Wired tile: "${wired.title}" / "${wired.subtitle}" ` +
            `(visible: ${wired.visible})`);
    }
    const prefs = registry.prefs(caffeine);
    check(prefs.largeClick === 'toggle' && prefs.largeSplit, 'tiles toggle and are split by default');

    await openQs();
    const stockChild = tile.child;
    const width = tile.width;
    const height = tile.height;
    check(tile._menuButton.mapped, 'the default layout is the stock one, with its arrow');
    const sameSize = what => check(Math.abs(tile.width - width) <= 1 && Math.abs(tile.height - height) <= 1,
        `${what}: the tile keeps its size (${width}×${height} → ${tile.width}×${tile.height})`);
    const closeMenu = async () => {
        caffeine.qsMenu.close({animate: false});
        await waitFor(() => !caffeine.qsMenu.isOpen, 'the menu to close');
        await settle(300);
    };
    const tileRect = () => rect(tile);
    // A point on the body, clear of the badge.
    const bodyPoint = () => {
        const r = tileRect();
        return [r.x + r.width * 0.75, r.y + r.height / 2];
    };

    // Open Menu, split: the badge toggles, the rest opens the menu.
    registry.setPref(caffeine, 'largeClick', 'menu');
    await settle(300);
    const layout = tile._turtleLayout;
    check(layout && tile.child !== stockChild && !tile._menuButton.mapped,
        'Open Menu swaps in a layout without the arrow');
    check(layout._badge.mapped && !layout._icon.visible && !layout._chevron.visible,
        `split: the icon is a badge, no chevron (badge ${layout._badge.visible}/${layout._badge.mapped}, ` +
        `icon ${layout._icon.visible}, chevron ${layout._chevron.visible})`);
    sameSize('Open Menu, split');
    await screenshot('tile-menu-split-off');
    const badgeRect = rect(layout._badge);
    const r = tileRect();
    check(badgeRect.x >= r.x && badgeRect.x + badgeRect.width < r.x + r.width / 3,
        `the badge is at the start of the tile (${JSON.stringify(badgeRect)} in ${JSON.stringify(r)})`);
    await input.click(center(layout._badge));
    await waitFor(() => caffeine.active, 'a click on the badge to turn Caffeine on');
    check(!caffeine.qsMenu.isOpen, 'without opening the menu');
    check(layout._badge.checked && !layout._body.checked, 'only the badge is lit');
    await screenshot('tile-menu-split');
    await input.click(bodyPoint());
    await waitFor(() => caffeine.qsMenu.isOpen, 'a click on the rest to open the menu');
    check(caffeine.qsMenu.sourceActor === tile && caffeine.active, 'below the tile, still on');
    await settle(300);
    await screenshot('tile-menu-split-open');
    await closeMenu();
    await input.click(bodyPoint(), Clutter.BUTTON_MIDDLE);
    await waitFor(() => !caffeine.active, 'a middle click on the body to toggle');
    check(!caffeine.qsMenu.isOpen, 'without opening the menu');

    // Open Menu, not split: the whole tile opens the menu, with a chevron.
    registry.setPref(caffeine, 'largeSplit', false);
    await settle(300);
    check(!layout._badge.visible && layout._icon.mapped && layout._chevron.mapped,
        'not split: the icon on the tile and a chevron at its end');
    sameSize('Open Menu');
    await input.click(center(layout._icon));
    await waitFor(() => caffeine.qsMenu.isOpen, 'a click on the icon to open the menu too');
    check(!caffeine.active, 'without toggling');
    await closeMenu();
    caffeine.turnOn(0);
    await settle(200);
    check(layout._body.checked, 'when on, the whole tile is lit');
    await screenshot('tile-menu');
    caffeine.turnOff();

    // Toggle, not split: the whole tile toggles; Show Menu in its menu.
    registry.setPref(caffeine, 'largeClick', 'toggle');
    await settle(300);
    check(tile.child === layout._body.get_parent() && !layout._chevron.visible && !tile._menuButton.mapped,
        'Toggle, not split: no arrow, no chevron');
    sameSize('Toggle');
    await input.click(bodyPoint());
    await waitFor(() => caffeine.active, 'a click on the tile to toggle');
    check(!caffeine.qsMenu.isOpen, 'without opening the menu');
    await screenshot('tile-toggle');
    await input.click(bodyPoint(), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on the tile');
    await settle(300);
    const labels = menuLabels(menus.menu);
    check(labels[1] === 'Show Menu', `the whole tile toggles: Show Menu first (${labels})`);
    check(labels.includes('Click Action') && labels.includes('Split Button') &&
        labels.indexOf('Split Button') === labels.indexOf('Toggle') + 1,
    `Click Action, then Split Button (${labels})`);
    await screenshot('tile-context-menu');
    const showMenu = menus.menu._getMenuItems().find(i => i.label?.text === 'Show Menu');
    await input.click(center(showMenu));
    await waitFor(() => caffeine.qsMenu.isOpen, 'Show Menu to open the menu');
    await closeMenu();
    caffeine.turnOff();

    // The split switch from the right-click menu brings the stock one back.
    await input.click(bodyPoint(), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on the tile again');
    await settle(300);
    const split = menus.menu._getMenuItems().find(i => i.label?.text === 'Split Button');
    check(split && !split.state, 'Split Button shows off');
    await input.click(center(split));
    await waitFor(() => registry.prefs(caffeine).largeSplit, 'Split Button to turn on');
    await settle(300);
    check(tile.child === stockChild && tile._menuButton.mapped, 'Toggle, split is the stock tile again');
    sameSize('back to stock');
    await waitFor(() => !menus.menu, 'the menu to close');
    await closeQs();
}

// The header line of the stock slider rows, and the sound device named on
// its right (sliderLabel.js, sliderDevice.js).
async function testSliderDevice() {
    // Short names.
    const speakers = {description: 'Speakers', origin: 'Built-in Audio'};
    const buds = {description: 'Headphones', origin: 'OpenFit Air 2 by Shokz'};
    check(shortDeviceName(speakers) === 'Speakers', 'a device is named by its port');
    check(shortDeviceName(speakers, {others: [speakers, {description: 'Speakers', origin: 'USB Audio'}]}) ===
        'Speakers – Built-in Audio', 'with its card when another device has the same port name');
    check(shortDeviceName(buds, {bluetooth: true}) === 'OpenFit Air 2 by Shokz',
        'a Bluetooth device by its own name');
    check(shortDeviceName(buds, {bluetooth: true, bt: {name: 'OpenFit Air 2'}}) === 'OpenFit Air 2',
        'or the one the user gave it in Turtle');

    const volume = registry.get('gnome.volume-output');
    const item = volume.sliderTile;
    const name = item._turtleDeviceName;
    check(name, 'the volume row names its device');
    check(registry.get('gnome.volume-input').sliderTile._turtleDeviceName,
        'so does the microphone row');
    const brightness = registry.get('gnome.brightness')?.sliderTile;
    check(!brightness || (brightness._turtleHeader && !brightness._turtleDeviceName),
        'brightness has a header line, without a device');

    // Headless there's no sound card, so no stream and no icon: stand in both.
    const lookup = item._lookupDevice;
    const iconName = item.iconName;
    item._lookupDevice = () => speakers;
    item.iconName = 'audio-volume-medium-symbolic';
    const enabled = item.menuEnabled;
    item.menuEnabled = false;
    item._control.emit('active-output-update', 1);
    await openQs();
    const label = name.child.get_first_child();
    const title = item._iconButton.get_parent().get_child_at_index(1);
    check(title.text === 'Sound', `the row's title (${title.text})`);
    check(name.mapped && label.text === 'Speakers', `the device's short name shows (${label.text})`);
    check(!name.reactive && !name.child.get_last_child().visible, 'with one device: a label, no arrow');

    // The icon, the title and the name sit on a line over the slider; the
    // icon starts where the track starts and the name ends where it ends.
    const sliderBin = item.slider.get_parent();
    const binNode = sliderBin.get_theme_node();
    const track = {
        left: rect(sliderBin).x + binNode.get_padding(St.Side.LEFT),
        right: rect(sliderBin).x + rect(sliderBin).width - binNode.get_padding(St.Side.RIGHT),
    };
    const icon = rect(item._icon);
    const line = rect(name.child);
    check(rect(name).y + rect(name).height <= rect(sliderBin).y + 1 &&
        rect(item._iconButton).y + rect(item._iconButton).height <= rect(sliderBin).y + 1,
        'the header is above the slider');
    check(rect(item._iconButton).x < rect(title).x && rect(title).x + rect(title).width <= rect(name).x + 1,
        'icon, title, then the name');
    check(Math.abs(icon.x - track.left) <= 1, `the icon starts where the track does (${icon.x} vs ${track.left})`);
    check(Math.abs(line.x + line.width - track.right) <= 1,
        `the name ends where the track does (${line.x + line.width} vs ${track.right})`);
    await screenshot('slider-device');

    // A long name is cut short instead of widening quick settings.
    const qsBox = Main.panel.statusArea.quickSettings.menu.box;
    const qsWidth = qsBox.width;
    item._lookupDevice = () => ({
        description: 'Line Out Of The Starship/Matisse HD Audio Controller With A Much Longer Name',
        origin: 'Built-in Audio',
    });
    item._control.emit('active-output-update', 1);
    await settle(200);
    check(qsBox.width === qsWidth, `a long name doesn't widen quick settings (${qsWidth} → ${qsBox.width})`);
    check(rect(name).x + rect(name).width <= rect(item).x + rect(item).width + 1 &&
        label.clutter_text.get_layout().is_ellipsized(), 'it is cut short with "…" inside its row');

    item.menuEnabled = true;
    await settle(200);
    check(name.reactive && name.child.get_last_child().visible && !item._menuButton.mapped,
        'with several: a button with an arrow, in place of the row\'s arrow');
    const arrowLine = rect(name.child);
    check(Math.abs(arrowLine.x + arrowLine.width - track.right) <= 1,
        'the arrow ends where the track does');
    await screenshot('slider-device-long');
    await input.click(center(name));
    await waitFor(() => volume.qsMenu.isOpen, 'the name to open the device list');
    check(volume.qsMenu.sourceActor === item, 'below the row');
    await settle(300);
    await screenshot('slider-device-menu');
    volume.qsMenu.close({animate: false});
    await settle(300);
    await closeQs();

    item._lookupDevice = lookup;
    item.iconName = iconName;
    item.menuEnabled = enabled;
    item._control.emit('active-output-update', 0);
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

// Power Off's right-click Menu Items: which items its menu shows
// (powerMenu.js). Which actions exist depends on the machine (polkit,
// logind), so the checks go by what's available here; Log Out always is.
async function testPowerMenu() {
    const power = registry.get('gnome.power');
    const shutdown = power.item;
    const powerMenu = power._powerMenu;
    const settings = registry.settings;
    const itemFor = id => powerMenu._entries.get(id).item;
    // Headless there's no logind or gnome-session (only Log Out is
    // available): stand in for them.
    const stock = new Map();
    for (const id of ['suspend', 'restart', 'power-off']) {
        const entry = powerMenu._entries.get(id);
        if (!entry.available()) {
            stock.set(id, entry.available);
            entry.available = () => true;
        }
    }
    powerMenu._sync();
    const available = [...powerMenu._entries].filter(([, e]) => e.available()).map(([id]) => id);
    console.log(`controls test: Power Off actions available (${[...stock.keys()]} faked): ${available}`);

    check(settings.get_strv('power-menu-hidden').join() === 'hibernate', 'Hibernate is hidden by default');
    check(!itemFor('hibernate').visible, 'so is its item');
    check(available.includes('logout') && itemFor('logout').visible,
        'Log Out shows even with a single user');
    const items = shutdown.menu._getMenuItems();
    check(items.indexOf(itemFor('hibernate')) === items.indexOf(itemFor('suspend')) + 1,
        'Hibernate sits after Suspend');

    // Right-click → Menu Items → Log Out.
    await openQs();
    const menus = controls.contextMenus;
    await input.click(center(shutdown), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on Power Off');
    await settle(300);
    const sub = menus.menu._getMenuItems().find(i => i.label?.text === 'Menu Items');
    check(sub, `Power Off's right-click menu has Menu Items (${menuLabels(menus.menu)})`);
    await input.click(center(sub));
    await waitFor(() => sub.menu.isOpen, 'Menu Items to expand');
    await settle(300);
    const labels = menuLabels(sub.menu);
    check(labels.includes('Log Out'), `Menu Items lists Log Out (${labels})`);
    check(labels.includes('Hibernate') === powerMenu._canHibernate,
        'and Hibernate only where it can hibernate');
    await screenshot('power-menu-items');
    const logOut = sub.menu._getMenuItems().find(i => i.label?.text === 'Log Out');
    await input.click(center(logOut));
    await waitFor(() => settings.get_strv('power-menu-hidden').includes('logout'),
        'turning Log Out off to save it');
    await settle();
    check(!itemFor('logout').visible, 'turning Log Out off hides it');
    if (menus.menu)
        menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');

    shutdown.menu.open();
    await waitFor(() => shutdown.menu.isOpen, 'the Power Off menu to open');
    await settle(300);
    await screenshot('power-menu-without-log-out');
    shutdown.menu.close();
    await closeQs();

    // Every other available item turned off: the last one stays.
    settings.set_strv('power-menu-hidden', available.filter(id => id !== 'logout'));
    await settle();
    const entries = power.getContextSettings()[0]?.entries ?? [];
    const logOutEntry = entries.find(e => e.label === 'Log Out');
    check(logOutEntry?.value && logOutEntry.sensitive === false,
        'the last shown item can\'t be turned off');
    check(entries.filter(e => e.label !== 'Log Out').every(e => !e.value && e.sensitive !== false),
        'the others can be turned back on');
    check(shutdown.visible && itemFor('logout').visible, 'the button shows with one item');

    // Hidden everywhere (e.g. set elsewhere): the stock button hides.
    settings.set_strv('power-menu-hidden', available);
    await settle();
    check(!shutdown.visible, 'with no item the Power Off button hides, as stock');

    settings.reset('power-menu-hidden');
    await settle();
    check(shutdown.visible && itemFor('logout').visible && !itemFor('hibernate').visible,
        'resetting brings the defaults back');
    for (const [id, available] of stock)
        powerMenu._entries.get(id).available = available;
    powerMenu._sync();
}

// Battery's Show Percentage, the clock's right-click options and calendar
// sections, and the Background Apps switch of quick settings
// (areaSettings.js).
async function testAreaSettings() {
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const settings = registry.settings;
    const menus = controls.contextMenus;

    // Battery: Show Percentage, except in the top bar (Show Text there).
    const battery = registry.get('gnome.battery');
    const percent = battery.getContextSettings({zone: 'qs-top-row'})
        .find(e => e.label === 'Show Percentage');
    check(percent, 'Battery offers Show Percentage');
    const before = iface.get_boolean('show-battery-percentage');
    percent.onChange(!before);
    check(iface.get_boolean('show-battery-percentage') === !before, 'which sets the stock key');
    iface.reset('show-battery-percentage');
    check(battery.getContextSettings({zone: 'panel'}).length === 0,
        'but not in the top bar, where Show Text does it');

    // The clock.
    const clock = Main.panel.statusArea.dateMenu;
    await input.click(center(clock.container), Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on the clock');
    await settle(300);
    let labels = menuLabels(menus.menu);
    for (const label of ['Show Date', 'Show Weekday', 'Show Seconds', '24-Hour Time', 'Edit Layout…'])
        check(labels.includes(label), `the clock's right-click menu has ${label} (${labels})`);
    check(!clock.menu.isOpen, 'and its calendar stays closed');
    await screenshot('clock-menu');
    const weekday = menus.menu._getMenuItems().find(i => i.label?.text === 'Show Weekday');
    const hadWeekday = iface.get_boolean('clock-show-weekday');
    await input.click(center(weekday));
    await waitFor(() => iface.get_boolean('clock-show-weekday') !== hadWeekday, 'Show Weekday to switch');
    await waitFor(() => !menus.menu, 'the menu to close');
    await settle(300);
    await screenshot('clock-weekday');
    iface.reset('clock-show-weekday');

    // Calendar sections hide even where stock shows them. (Headless there
    // are no calendars: a stand-in has one.)
    const eventSource = clock._eventSource;
    Object.defineProperty(eventSource, 'hasCalendars', {value: true, configurable: true});
    clock._eventsItem._sync();
    check(clock._eventsItem.visible, 'Events shows with a calendar');
    const sections = {events: clock._eventsItem, 'world-clocks': clock._clocksItem, weather: clock._weatherItem};
    const stockShown = Object.fromEntries(Object.entries(sections).map(([id, s]) => [id, s.visible]));
    console.log(`controls test: calendar sections shown here: ${JSON.stringify(stockShown)}`);
    settings.set_strv('calendar-hidden', Object.keys(sections));
    await settle();
    check(Object.values(sections).every(s => !s.visible), 'hidden calendar sections hide');
    settings.reset('calendar-hidden');
    await settle();
    check(Object.entries(sections).every(([id, s]) => s.visible === stockShown[id]),
        'and come back as stock had them');
    const menuItems = controls.areaSettings.clockSettings().find(e => e.label === 'Menu Items');
    const offered = (menuItems?.entries ?? []).map(e => e.label);
    check(offered.join() === 'Events', `Menu Items lists the sections that would show (${offered})`);
    menuItems.entries[0].onChange(false);
    await settle();
    check(!clock._eventsItem.visible && settings.get_strv('calendar-hidden').join() === 'events',
        'turning Events off hides it');
    settings.reset('calendar-hidden');
    delete eventSource.hasCalendars;
    clock._eventsItem._sync();

    // Background Apps: a stand-in app keeps the row shown.
    const bgApps = controls.areaSettings.backgroundAppsItems[0];
    const proxy = bgApps._proxy;
    bgApps._proxy = {BackgroundApps: [{}]};
    bgApps._syncVisibility();
    check(bgApps.visible, 'the Background Apps row shows with a background app');
    await openQs();
    const box = rect(qs().menu.box);
    const spot = [box.x + 3, box.y + box.height / 2];
    await input.click(spot, Clutter.BUTTON_SECONDARY);
    await waitFor(() => menus.menu?.isOpen, 'a right click on an empty spot of quick settings');
    await settle(300);
    labels = menuLabels(menus.menu);
    check(labels.includes('Background Apps') && labels.at(-1) === 'Edit Layout…',
        `an empty spot offers Background Apps and Edit Layout… (${labels})`);
    await screenshot('qs-area-menu');
    const item = menus.menu._getMenuItems().find(i => i.label?.text === 'Background Apps');
    await input.click(center(item));
    await waitFor(() => !settings.get_boolean('show-background-apps'), 'Background Apps to switch off');
    await settle();
    check(!bgApps.visible, 'turning it off hides the row');
    if (menus.menu)
        menus.close();
    await waitFor(() => !menus.menu, 'the menu to close');
    await settle(300);
    await screenshot('qs-without-background-apps');
    await closeQs();
    settings.reset('show-background-apps');
    await settle();
    check(bgApps.visible, 'turning it back on shows it');
    bgApps._proxy = proxy;
    bgApps._syncVisibility();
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
    await testVersion();
    await testQuickSettings();
    await testPanel();
    await testTray();
    await testHoverSwitch();
    await testContextMenu();
    await testTileLayouts();
    await testSliderDevice();
    await testEditMode();
    await testSuperDrag();
    await testLockScreen();
    await testTouchpad();
    await testCaffeine();
    await testPowerMenu();
    await testAreaSettings();

    registry.reset();
    await settle(300);
    check(!button('turtle.caffeine') && !button('turtle.touchpad'), 'Reset removes added controls from the top bar');
    check(!!button('turtle.version') && registry.placement('turtle.version').panel === 'left',
        'Reset restores Version control in the left zone');
    await screenshot('reset');
    console.log('controls test: all checks passed');
}
