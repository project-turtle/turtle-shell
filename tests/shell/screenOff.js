// turtle-shell: Screen Off (js/ui/turtle/screenOff.js) headless, with a
// virtual keyboard and pointer, checking Mutter's own PowerSaveMode: the
// shortcut turns the monitors off and letting go of it doesn't wake them; a
// key, a click or a real pointer move does, without reaching what's below;
// nudging the mouse doesn't. It hands over to a lock screen or dialog, and
// ends when something else turns the monitors on. Then the Power Off menu's
// item (controls/powerMenu.js): hidden until turned on, also with a saved
// list of hidden items. TURTLE_SCREEN_OFF=1.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter, createTestHelpers, now} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('screenOff', {
    shotPrefix: 'screenoff',
});

const ON = 0;
const OFF = 3;
const SHORTCUT = [Clutter.KEY_Control_L, Clutter.KEY_Super_L, Clutter.KEY_l];
// Longer than screenOff.js SETTLE_MS.
const SETTLED_MS = 1200;

const DISPLAY_CONFIG = 'org.gnome.Mutter.DisplayConfig';

let keyboard, pointer;
let pointerAt = [0, 0];

function callProperties(method, params) {
    return Gio.DBus.session.call(DISPLAY_CONFIG, '/org/gnome/Mutter/DisplayConfig',
        'org.freedesktop.DBus.Properties', method, params, null,
        Gio.DBusCallFlags.NONE, -1, null);
}

async function powerMode() {
    const reply = await callProperties('Get',
        new GLib.Variant('(ss)', [DISPLAY_CONFIG, 'PowerSaveMode']));
    return reply.recursiveUnpack()[0];
}

async function checkMode(expected, message) {
    const mode = await powerMode();
    check(mode === expected, `${message} (PowerSaveMode ${mode})`);
}

function key(keyval, pressed) {
    keyboard.notify_keyval(now(), keyval,
        pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
}

function moveTo(x, y) {
    pointer.notify_absolute_motion(now(), x, y);
    pointerAt = [x, y];
}

async function moveBy(dx, steps = 10) {
    const [x, y] = pointerAt;
    for (let i = 1; i <= steps; i++) {
        moveTo(x + dx * i / steps, y);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(10);
    }
}

async function click() {
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(30);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
}

async function pressShortcut() {
    for (const k of SHORTCUT)
        key(k, true);
    await waitFor(() => Main.screenOff.active && Main.screenOff._isOff,
        'the shortcut to turn the screen off');
    for (const k of [...SHORTCUT].reverse())
        key(k, false);
    await Scripting.sleep(200);
}

async function checkAwake(message) {
    await waitFor(() => !Main.screenOff.active, message);
    await checkMode(ON, message);
    check(Main.modalCount === 0 && !Main.screenOff._actor, 'and the input is free again');
}

async function testKeyboard() {
    await checkMode(ON, 'the screen starts on');
    await pressShortcut();
    await checkMode(OFF, 'Ctrl+Super+L turns the screen off, and letting go keeps it off');
    check(!Main.sessionMode.isLocked && !Main.screenShield?.locked, 'without locking');

    key(Clutter.KEY_a, true);
    key(Clutter.KEY_a, false);
    await checkAwake('a key turns it on');
}

async function testPointer() {
    const button = new St.Button({x: 300, y: 300, width: 200, height: 200, reactive: true});
    let clicks = 0;
    button.connect('clicked', () => clicks++);
    Main.layoutManager.addTopChrome(button);
    moveTo(400, 400);
    await settle();
    await click();
    await waitFor(() => clicks === 1, 'a click to reach the button');

    await pressShortcut();
    await moveBy(80);
    await checkMode(OFF, 'the hand leaving the mouse right after keeps it off');
    await Scripting.sleep(SETTLED_MS);
    await moveBy(8);
    await checkMode(OFF, 'so does a nudge later');
    await Scripting.sleep(600);
    await moveBy(-60);
    await checkAwake('a real move turns it on');

    moveTo(400, 400);
    await pressShortcut();
    await click();
    await checkAwake('a click turns it on');
    await settle();
    check(clicks === 1, 'the waking click doesn\'t reach what\'s below');
    await click();
    await waitFor(() => clicks === 2, 'the next click to reach it');
    button.destroy();
}

async function testHandover() {
    // Like the lock screen after the idle delay.
    await pressShortcut();
    const other = new St.Widget({reactive: true, width: 100, height: 100});
    Main.uiGroup.add_child(other);
    const grab = Main.pushModal(other);
    await settle();
    check(Main.screenOff.active && Main.modalCount === 1,
        'another grab takes over the input');
    await checkMode(OFF, 'with the screen still off');
    await moveBy(5, 2);
    await waitFor(() => !Main.screenOff.active, 'any activity to turn it on');
    await checkMode(ON, 'any activity then turns it on');
    check(Main.modalCount === 1, 'leaving the other grab alone');
    Main.popModal(grab);
    other.destroy();

    // Like gsd-power after a suspend.
    await pressShortcut();
    await callProperties('Set', new GLib.Variant('(ssv)',
        [DISPLAY_CONFIG, 'PowerSaveMode', new GLib.Variant('i', ON)]));
    await checkAwake('something else turning the screen on ends it');
}

async function testMenu() {
    const {registry} = Main.turtleControls;
    const {settings} = registry;
    const power = registry.get('gnome.power');
    const shutdown = power.item;
    const {item} = power._powerMenu._entries.get('turn-off-screen');
    const entry = () => power.getContextSettings()[0].entries
        .find(e => e.label === 'Screen Off');

    check(!item.visible && entry().value === false, 'the menu item is hidden by default');
    settings.set_strv('power-menu-hidden', ['switch-user']);
    await settle();
    check(!item.visible, 'also with a saved list of hidden items');
    settings.reset('power-menu-hidden');

    entry().onChange(true);
    await settle();
    check(item.visible && settings.get_strv('power-menu-shown').join() === 'turn-off-screen' &&
        settings.get_strv('power-menu-hidden').join() === 'hibernate',
    'Menu Items turns it on');

    Main.panel.statusArea.quickSettings.menu.open();
    await settle(400);
    shutdown.menu.open();
    await settle(500);
    await screenshot('power-menu');
    moveTo(...actorCenter(item));
    await settle();
    await click();
    await waitFor(() => Main.screenOff._isOff, 'the menu item to turn the screen off');
    await moveBy(60);
    await Scripting.sleep(600);
    await checkMode(OFF, 'clicking it turns the screen off, and it stays off');
    check(Main.screenOff._grab, 'keeping the input once the menu has closed');
    key(Clutter.KEY_Shift_L, true);
    key(Clutter.KEY_Shift_L, false);
    await checkAwake('a key turns it on');
    await screenshot('awake');

    entry().onChange(false);
    await settle();
    check(!item.visible && settings.get_strv('power-menu-shown').length === 0,
        'Menu Items turns it off again');
}

/** @returns {void} */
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
    const seat = global.stage.context.get_backend().get_default_seat();
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    moveTo(600, 400);
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible && Main.modalCount === 0, 'the desktop');
    await settle();

    check(Main.screenOff, 'Screen Off is on');
    await testKeyboard();
    await testPointer();
    await testHandover();
    await testMenu();
}
