// turtle-shell: checks Turtle's Bluetooth devices (js/ui/turtle/bluetooth/)
// headless, with a fake Bluetooth client (no adapter in the VMs) and a fake
// BudsLink service on the session bus:
//  - the device list in the Bluetooth quick settings menu (joined buttons:
//    connect / disconnect, the card opening, one card at a time), the
//    toggle's subtitle with the battery,
//  - devices hidden in Settings: not in that menu or its subtitle, still in
//    Connected Devices,
//  - Customize: a Turtle-only name and icon, saved by address,
//  - the BudsLink tip while it isn't installed, closable,
//  - BudsLink: each earbud's and the case's battery, its buttons (Noise
//    Control…) and slider, actions sent back, the service held while
//    earbuds are connected and let go after,
//  - the Noise Control control (a click goes to the next mode) and the
//    Connected Devices control in the top bar (a slim bar per device, low battery;
//    its headset in Edit Mode when nothing is connected).
// Run with TURTLE_CONTROLS=1 TURTLE_PANEL=1 TURTLE_BLUETOOTH=1
// (tests/meson.build). Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {BudsLinkClient} from 'resource:///org/gnome/shell/ui/turtle/bluetooth/budsLink.js';
import {DeviceItem} from 'resource:///org/gnome/shell/ui/turtle/bluetooth/deviceMenu.js';
import {getStore} from 'resource:///org/gnome/shell/ui/turtle/bluetooth/store.js';
import {BtSound} from 'resource:///org/gnome/shell/ui/turtle/bluetooth/sound.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {actorCenter as center, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('bluetooth test', {
    shotPrefix: 'bluetooth',
    pollMs: 10,
});

const HEADPHONES = 64;
const MOUSE = 512;
const KEYBOARD = 256;
const PERCENTAGE = 1;

const BUDS = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_01';
const MOUSE_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_02';
const KEYBOARD_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_03';

// --- Fake Bluetooth client (the stock BtClient's surface) ---

const FakeDevice = GObject.registerClass({
    Properties: {
        'alias': GObject.ParamSpec.string('alias', null, null, GObject.ParamFlags.READWRITE, ''),
        'name': GObject.ParamSpec.string('name', null, null, GObject.ParamFlags.READWRITE, ''),
        'address': GObject.ParamSpec.string('address', null, null, GObject.ParamFlags.READWRITE, ''),
        'icon': GObject.ParamSpec.string('icon', null, null, GObject.ParamFlags.READWRITE, ''),
        'type': GObject.ParamSpec.uint('type', null, null, GObject.ParamFlags.READWRITE, 0, 0xffffffff, 0),
        'connected': GObject.ParamSpec.boolean('connected', null, null, GObject.ParamFlags.READWRITE, false),
        'connectable': GObject.ParamSpec.boolean('connectable', null, null, GObject.ParamFlags.READWRITE, true),
        'paired': GObject.ParamSpec.boolean('paired', null, null, GObject.ParamFlags.READWRITE, true),
        'trusted': GObject.ParamSpec.boolean('trusted', null, null, GObject.ParamFlags.READWRITE, true),
        'battery-type': GObject.ParamSpec.uint('battery-type', null, null, GObject.ParamFlags.READWRITE, 0, 2, 0),
        'battery-percentage': GObject.ParamSpec.double('battery-percentage', null, null,
            GObject.ParamFlags.READWRITE, 0, 100, 0),
    },
}, class FakeDevice extends GObject.Object {
    constructor(path, props) {
        super(props);
        this._path = path;
    }

    get_object_path() {
        return this._path;
    }
});

const FakeClient = GObject.registerClass({
    Properties: {
        'active': GObject.ParamSpec.boolean('active', null, null, GObject.ParamFlags.READWRITE, true),
    },
    Signals: {
        'devices-changed': {},
        'device-removed': {param_types: [GObject.TYPE_STRING]},
    },
}, class FakeClient extends GObject.Object {
    constructor(devices) {
        super();
        this.devices = devices;
        this.toggled = [];
        this.delay = 50;
    }

    *getDevices() {
        yield* this.devices;
    }

    async toggleDevice(device) {
        this.toggled.push(device.get_object_path());
        await Scripting.sleep(this.delay);
        device.connected = !device.connected;
        this.emit('devices-changed');
    }
});

// --- Fake BudsLink service ---

const BUS_NAME = 'io.github.maniacx.BudsLink';
const MANAGER_XML = `<node>
  <interface name="io.github.maniacx.BudsLink.DeviceManager">
    <method name="HoldService"><arg name="clientId" type="s" direction="in"/></method>
    <method name="ReleaseService"><arg name="clientId" type="s" direction="in"/></method>
    <method name="ServiceVersion"><arg name="version" type="s" direction="out"/></method>
    <method name="ListDevices"><arg name="devices" type="ao" direction="out"/></method>
    <signal name="DeviceAdded"><arg name="device_path" type="o"/></signal>
    <signal name="DeviceRemoved"><arg name="device_path" type="o"/></signal>
  </interface>
</node>`;
const DEVICE_XML = `<node>
  <interface name="io.github.maniacx.BudsLink.Device">
    <property name="Alias" type="s" access="read"/>
    <property name="Config" type="s" access="read"/>
    <property name="State" type="s" access="read"/>
    <method name="UiAction">
      <arg name="actionName" type="s" direction="in"/>
      <arg name="value" type="i" direction="in"/>
    </method>
  </interface>
</node>`;

const BUDS_CONFIG = {
    commonIcon: 'earbuds-stem',
    battery1Icon: 'earbuds-stem-left',
    battery2Icon: 'earbuds-stem-right',
    battery3Icon: 'case-normal',
    toggle1Title: 'Noise Control',
    toggle1Button1Icon: 'bbm-anc-off-symbolic',
    toggle1Button1Name: 'Off',
    toggle1Button2Icon: 'bbm-transperancy-symbolic',
    toggle1Button2Name: 'Transparency',
    toggle1Button3Icon: 'bbm-adaptive-symbolic',
    toggle1Button3Name: 'Adaptive',
    toggle1Button4Icon: 'bbm-anc-on-symbolic',
    toggle1Button4Name: 'Noise Cancellation',
    toggle2Title: 'Conversation Awareness',
    toggle2Button1Icon: 'bbm-ca-on-symbolic',
    toggle2Button1Name: 'On',
    toggle2Button2Icon: 'bbm-ca-off-symbolic',
    toggle2Button2Name: 'Off',
    optionsBox1: ['slider'],
    box1SliderTitle: 'Noise Cancellation Level',
    showSettingsButton: true,
};
const BUDS_STATE = {
    computedBatteryLevel: 76,
    battery1Level: 80,
    battery1Status: 'discharging',
    battery2Level: 76,
    battery2Status: 'discharging',
    battery3Level: 41,
    battery3Status: 'charging',
    toggle1Visible: true,
    toggle1State: 3,
    toggle2Visible: true,
    toggle2State: 1,
    optionsBoxVisible: 1,
    box1SliderValue: 50,
};

class FakeBudsLink {
    constructor() {
        this.calls = [];
        this.devices = new Map(); // object path → {exported, state}
        this._ownId = 0;
        this.manager = Gio.DBusExportedObject.wrapJSObject(MANAGER_XML, this);
        this.manager.export(Gio.DBus.session, '/io/github/maniacx/BudsLink');
    }

    own() {
        return new Promise(resolve => {
            this._ownId = Gio.bus_own_name_on_connection(Gio.DBus.session, BUS_NAME,
                Gio.BusNameOwnerFlags.NONE, () => resolve(), null);
        });
    }

    HoldService(id) {
        this.calls.push(['HoldService', id]);
    }

    ReleaseService(id) {
        this.calls.push(['ReleaseService', id]);
    }

    ServiceVersion() {
        return '0.0.1';
    }

    ListDevices() {
        return [...this.devices.keys()];
    }

    addDevice(bluezPath, config, state) {
        const path = bluezPath.replace('/org/bluez/', '/io/github/maniacx/BudsLink/Devices/');
        const entry = {config, state: {...state}};
        const impl = {
            get Alias() {
                return 'Galaxy Buds';
            },
            get Config() {
                return JSON.stringify(entry.config);
            },
            get State() {
                return JSON.stringify(entry.state);
            },
            UiAction: (name, value) => {
                this.calls.push(['UiAction', name, value]);
                // Like BudsLink: the device takes the change.
                const match = /^toggle(\d)State$/.exec(name);
                if (match)
                    this.setState(bluezPath, {[name]: value});
            },
        };
        entry.exported = Gio.DBusExportedObject.wrapJSObject(DEVICE_XML, impl);
        entry.exported.export(Gio.DBus.session, path);
        this.devices.set(path, entry);
        this.manager.emit_signal('DeviceAdded', new GLib.Variant('(o)', [path]));
    }

    setState(bluezPath, changes) {
        const path = bluezPath.replace('/org/bluez/', '/io/github/maniacx/BudsLink/Devices/');
        const entry = this.devices.get(path);
        Object.assign(entry.state, changes);
        entry.exported.emit_property_changed('State',
            new GLib.Variant('s', JSON.stringify(entry.state)));
    }

    callsOf(name) {
        return this.calls.filter(c => c[0] === name);
    }

    stop() {
        if (this._ownId)
            Gio.bus_unown_name(this._ownId);
        this._ownId = 0;
        for (const {exported} of this.devices.values())
            exported.unexport();
        this.devices.clear();
        this.manager.unexport();
    }
}

// A mixer: the laptop's speakers and mic, the earbuds' headphones (music)
// and headset (calls) outputs and their mic.
const BUDS_ADDRESS = 'AA:BB:CC:DD:EE:01';
class FakeSound extends Signals.EventEmitter {
    constructor() {
        super();
        this.lists = {
            output: [
                {id: 1, name: 'Speakers', port: 'analog-output-speaker', address: null},
                {id: 3, name: 'Headset', port: 'headset-output', address: BUDS_ADDRESS},
                {id: 2, name: 'Headphones', port: 'headphone-output', address: BUDS_ADDRESS},
            ],
            input: [
                {id: 11, name: 'Internal Microphone', port: 'analog-input-mic', address: null},
                {id: 12, name: 'Headset Microphone', port: 'headset-input', address: BUDS_ADDRESS},
            ],
        };
        this.active = {output: 1, input: 11};
        this.calls = [];
    }

    devices(direction) {
        return this.lists[direction];
    }

    activeId(direction) {
        return this.active[direction];
    }

    activate(direction, id) {
        this.calls.push(['activate', direction, id]);
        this.set(direction, id);
    }

    set(direction, id) {
        this.active[direction] = id;
        this.emit('changed');
    }

    restoreQuality(address) {
        this.calls.push(['restore', address]);
    }
}

// --- Helpers ---

let input, store, client, buds, mouse, keyboard, budsLink, fakeInstalled = false;

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async move([x, y], delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(delay);
    }

    async press(actor) {
        await this.move(center(actor), 200);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.PRESSED);
        await Scripting.sleep(100);
    }

    async release() {
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.RELEASED);
        await Scripting.sleep(150);
    }

    async click(actor) {
        await this.move(center(actor), 200);
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
            this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(60);
        }
        await Scripting.sleep(150);
    }
}

const qs = () => Main.panel.statusArea.quickSettings;
const btToggle = () => qs()._bluetooth.quickSettingsItems[0];
const panelButton = id => Main.panel.statusArea[`turtle-control-${id}`] ?? null;

// Every actor under actor with the style class, depth first.
function findAll(actor, styleClass) {
    const found = [];
    for (const child of actor.get_children()) {
        if (child.has_style_class_name?.(styleClass))
            found.push(child);
        found.push(...findAll(child, styleClass));
    }
    return found;
}

async function sync() {
    store.flush();
    await settle(100);
}

function items() {
    return btToggle()._deviceSection.items;
}

function item(path) {
    return items().find(i => i.path === path);
}

/** @returns {string[]} the Bluetooth menu's devices, top to bottom */
function order() {
    return btToggle()._deviceSection._getMenuItems()
        .filter(i => i instanceof DeviceItem).map(i => i.path);
}

/** @returns {St.Label|undefined} the tooltip showing now */
function tooltip() {
    return Main.layoutManager.uiGroup.get_children()
        .find(c => c.has_style_class_name?.('turtle-bt-tooltip'));
}

async function openBluetoothMenu() {
    if (!qs().menu.isOpen)
        Main.panel.toggleQuickSettings();
    await waitFor(() => qs().menu.isOpen && qs().menu._grid.mapped, 'quick settings to open');
    await settle(300);
    const toggle = btToggle();
    if (!toggle.menu.isOpen)
        toggle.menu.open(false);
    await waitFor(() => toggle.menu.isOpen && toggle._deviceSection.actor.mapped,
        'the Bluetooth menu to open');
    await settle(300);
}

async function closeQs() {
    if (qs().menu.isOpen)
        qs().menu.close(false);
    await waitFor(() => !qs().menu.isOpen, 'quick settings to close');
    await settle(200);
}

// --- Tests ---

async function testList() {
    await openBluetoothMenu();
    const list = items();
    check(list.length === 3, `three devices are listed (${list.length})`);
    check(order().join() === [BUDS, MOUSE_PATH, KEYBOARD_PATH].join(),
        'connected first (connected together: by name), the disconnected keyboard last');
    check(item(BUDS)._name.text === 'Galaxy Buds', 'the earbuds show their name');
    check(item(BUDS)._status.text === '68%', `the earbuds show their battery under the name (${item(BUDS)._status.text})`);
    check(item(MOUSE_PATH)._status.has_style_class_name('low'), 'a 20% mouse shows as low');
    check(!item(KEYBOARD_PATH)._status.visible, 'a disconnected device shows its name only');
    const rowHeights = items().map(i => Math.round(i._row.height));
    check(Math.max(...rowHeights) - Math.min(...rowHeights) <= 1, `rows are the same height (${rowHeights})`);
    check(rowHeights[0] <= 44, `compact rows (${rowHeights[0]} px)`);
    check(item(BUDS)._iconButton.has_style_class_name('connected') &&
        !item(KEYBOARD_PATH)._iconButton.has_style_class_name('connected'),
        'a connected device\'s icon is a blue button, a disconnected one\'s is flat');
    check(!item(BUDS)._side.can_focus && item(KEYBOARD_PATH)._side.can_focus,
        'no Edit on connected devices, Edit on disconnected ones');
    check(item(BUDS).arrowShown && item(MOUSE_PATH).arrowShown && !item(KEYBOARD_PATH).arrowShown,
        'an arrow on connected devices whose row opens a card, none on disconnected ones');
    const slotWidths = items().map(i => Math.round(i._sideSlot.width));
    check(slotWidths.every(w => w === slotWidths[0] && w >= 30),
        `the spot on the right is the same on every row (${slotWidths})`);
    check(btToggle().subtitle === '2 Connected', `the toggle says how many are connected (${btToggle().subtitle})`);
    await screenshot('01-list');

    // A connected device's row opens its card; one card at a time.
    await input.click(item(BUDS)._main);
    await sync();
    check(item(BUDS).expanded && item(BUDS)._card.mapped, 'a connected row opens its card');
    check(buds.connected, 'opening the card doesn\'t disconnect');
    check(findAll(item(BUDS)._card, 'turtle-bt-batteries').length === 0,
        'a single battery shows in the row only, no ring');
    check(item(BUDS)._frame.has_style_pseudo_class('expanded'), 'an open card joins its row');
    await settle(200);
    check(item(BUDS)._arrow.rotation_angle_z === 90 && item(MOUSE_PATH)._arrow.rotation_angle_z === 0,
        `the open card's arrow points down (${item(BUDS)._arrow.rotation_angle_z})`);

    // The arrow's spot and the row's edges act like the rest of the row.
    await input.click(item(BUDS)._arrow);
    await sync();
    check(!item(BUDS).expanded && buds.connected, 'clicking the arrow closes the card');
    await input.press(item(BUDS)._arrow);
    check(item(BUDS)._row.has_style_pseudo_class('active'), 'pressing the arrow lights the row');
    await input.release();
    await sync();
    check(item(BUDS).expanded, 'and opens it again');
    const [edgeX, edgeY] = item(BUDS)._row.get_transformed_position();
    await input.move([edgeX + item(BUDS)._row.width - 2, edgeY + 2], 200);
    for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
        input.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(60);
    }
    await sync();
    check(!item(BUDS).expanded, 'so does the row\'s very edge');
    await input.click(item(BUDS)._main);
    await sync();
    check(item(BUDS).expanded, 'the name opens it again');
    await screenshot('01a-open');

    // The mouse's card would only have Customize: its row opens that.
    await input.click(item(MOUSE_PATH)._main);
    await sync();
    check(item(MOUSE_PATH).expanded && item(MOUSE_PATH)._card.customizing && !item(BUDS).expanded,
        'a device with nothing else to show opens Edit (and closes the other card)');
    check(mouse.connected, 'opening Edit doesn\'t disconnect');
    await input.click(item(MOUSE_PATH)._main);
    await sync();
    check(!item(MOUSE_PATH).expanded && !item(MOUSE_PATH)._card.customizing,
        'clicking the row again closes Edit');
    await input.click(item(MOUSE_PATH)._main);
    await sync();
    const mouseDone = findAll(item(MOUSE_PATH)._card, 'turtle-bt-text-button').find(b => b.label === 'Done');
    await input.click(mouseDone);
    await sync();
    check(!item(MOUSE_PATH).expanded && mouse.connected, 'Done closes it too, still connected');

    // The blue icon disconnects, with a tooltip.
    await input.move(center(item(MOUSE_PATH)._iconButton));
    await waitFor(() => tooltip()?.opacity === 255, 'the icon\'s tooltip');
    check(tooltip().text === 'Disconnect', `the blue icon says Disconnect (${tooltip().text})`);
    await screenshot('01b-disconnect-tooltip');
    // Disconnecting: the spinner takes the arrow's spot; nothing moves
    // or grows meanwhile, and the tooltip goes.
    const m = item(MOUSE_PATH);
    const sizes = () => [qs().menu.box.width, btToggle().menu.box.width, m._row.width,
        m._main.width, m._sideSlot.width].map(Math.round).join();
    const sizesBefore = sizes();
    client.delay = 1500;
    await input.click(m._iconButton);
    await waitFor(() => m.busy, 'disconnecting to start');
    await settle(300);
    check(!tooltip(), 'the click answers the tooltip');
    check(m._spinner.visible && !m.arrowShown, 'the spinner replaces the arrow while disconnecting');
    check(sizes() === sizesBefore, `nothing moves or grows while disconnecting (${sizesBefore} → ${sizes()})`);
    const spinnerMid = m._spinner.x + m._spinner.width / 2;
    check(Math.abs(spinnerMid - m._sideSlot.width / 2) <= 1 &&
        Math.abs(m._sideSlot.y - (m._row.width - m._sideSlot.x - m._sideSlot.width)) <= 1,
        `the spinner sits in the middle of the spot, padded like Edit (${Math.round(spinnerMid)} of ${Math.round(m._sideSlot.width)})`);
    await screenshot('01b2-disconnecting');
    await waitFor(() => !mouse.connected && !m.busy, 'the mouse to disconnect', 5000);
    client.delay = 50;
    await settle(300);
    check(sizes() === sizesBefore, `nor after (${sizesBefore} → ${sizes()})`);
    await sync();
    check(client.toggled.includes(MOUSE_PATH), 'the blue icon disconnects');
    check(!item(MOUSE_PATH).expanded, 'disconnecting doesn\'t open the card');
    check(!item(MOUSE_PATH)._status.visible && !item(MOUSE_PATH)._iconButton.has_style_class_name('connected'),
        'the mouse shows as disconnected');
    check(order().join() === [BUDS, MOUSE_PATH, KEYBOARD_PATH].join(),
        'the open list doesn\'t reorder');
    check(btToggle().subtitle === 'Galaxy Buds · 68%',
        `one connected device: its name and battery (${btToggle().subtitle})`);

    // Hovered: Edit, under the row's highlight. Its gaps match.
    const keys = item(KEYBOARD_PATH);
    await input.move(center(keys._side));
    await settle(300);
    check(keys.sideShown && !item(MOUSE_PATH).sideShown, 'hovering a row shows only its Edit');
    check(keys._row.hover && keys._row.contains(keys._side), 'the row stays lit under Edit');
    const slot = keys._sideSlot;
    const topGap = Math.round(slot.y);
    const rightGap = Math.round(keys._row.width - slot.x - slot.width);
    check(Math.abs(topGap - rightGap) <= 1,
        `Edit is as far from the right edge as from the top (${topGap}, ${rightGap})`);
    await screenshot('01c-hover');

    // A disconnected row (its icon too) connects; the spinner takes Edit's
    // place meanwhile. The row lights up while pressed.
    client.delay = 1500;
    await input.press(item(MOUSE_PATH)._iconButton);
    check(item(MOUSE_PATH)._row.has_style_pseudo_class('active'), 'pressing the icon lights the whole row');
    await input.release();
    await waitFor(() => item(MOUSE_PATH).busy, 'connecting to start');
    check(item(MOUSE_PATH)._spinner.visible && !item(MOUSE_PATH).sideShown,
        'the spinner takes Edit\'s place while connecting');
    await screenshot('01d-connecting');
    await waitFor(() => mouse.connected && !item(MOUSE_PATH).busy, 'a disconnected row to connect', 5000);
    client.delay = 50;
    await sync();
    check(!item(MOUSE_PATH).expanded, 'connecting doesn\'t open the card');

    // Edit on a disconnected device: its name and icon, closed by Done, by
    // Edit again or by its row.
    await input.click(keys._side);
    await sync();
    check(keys.expanded && keys._card.customizing, 'Edit opens the name and icon');
    check(!keyboard.connected, 'Edit doesn\'t connect');
    check(keys._side.has_style_pseudo_class('expanded'), 'Edit stays lit while open');
    check(findAll(keys._card, 'turtle-bt-note').length === 0, 'no note under the name');
    await screenshot('01e-edit');
    await input.click(keys._side);
    await sync();
    check(!keys.expanded && !keys._card.customizing, 'Edit again closes it');
    await input.click(keys._side);
    await sync();
    await input.click(keys._main);
    await sync();
    check(!keys.expanded && !keyboard.connected, 'its row closes it without connecting');
    await input.click(keys._side);
    await sync();
    const done = findAll(keys._card, 'turtle-bt-text-button').find(b => b.label === 'Done');
    await input.click(done);
    await sync();
    check(!keys.expanded, 'Done closes a disconnected device\'s card');
    await input.move([400, 400]);
    await settle(300);
    check(items().every(i => !i.sideShown), 'Edit hides again');

    // Closed and opened again: the mouse connected last, so it comes first.
    await closeQs();
    await openBluetoothMenu();
    check(order().join() === [MOUSE_PATH, BUDS, KEYBOARD_PATH].join(),
        'reordered while closed: the most recently connected first');
}

// More than 8 devices: 6 and "Show N More" (never hiding a connected one).
async function testFold() {
    const extra = [];
    for (let i = 0; i < 8; i++) {
        const n = String(10 + i);
        extra.push(new FakeDevice(`/org/bluez/hci0/dev_AA_BB_CC_DD_EE_${n}`, {
            alias: `Mouse ${n}`, address: `AA:BB:CC:DD:EE:${n}`, icon: 'input-mouse',
            type: MOUSE, connected: false,
        }));
    }
    client.devices.push(...extra);
    client.emit('devices-changed');
    await sync();
    await closeQs();
    await openBluetoothMenu();
    const section = btToggle()._deviceSection;
    const showMore = section._showMore;
    check(items().length === 11, `eleven devices (${items().length})`);
    check(items().filter(i => i.visible).length === 6, 'six show');
    check(showMore.visible && showMore._label.text === 'Show 5 More', `"Show 5 More" (${showMore._label.text})`);
    await screenshot('01f-show-more');
    await input.click(showMore);
    await settle(200);
    check(items().every(i => i.visible) && !showMore.visible, 'Show More shows the rest');
    check(btToggle().menu.isOpen, 'the menu stays open');

    // Connected ones always show: 7 connected → 7 above the fold.
    for (const device of extra.slice(0, 5))
        device.connected = true;
    client.emit('devices-changed');
    await sync();
    await closeQs();
    await openBluetoothMenu();
    check(items().filter(i => i.visible).length === 7 && items().filter(i => i.visible).every(i => i.device.connected),
        `every connected device shows (${items().filter(i => i.visible).length})`);
    check(showMore._label.text === 'Show 4 More', `then "Show 4 More" (${showMore._label.text})`);

    // Back to three devices.
    client.devices.splice(3);
    client.emit('devices-changed');
    await sync();
    check(items().length === 3 && items().every(i => i.visible) && !showMore.visible,
        'a short list shows everything');
    await closeQs();
}

// Show in Quick Settings off (Settings → Bluetooth).
async function testHidden() {
    const hide = async (...addresses) => {
        store.settings.set_strv('hidden-devices', addresses);
        await sync();
    };
    await hide('AA:BB:CC:DD:EE:02', 'AA:BB:CC:DD:EE:03');
    await openBluetoothMenu();
    check(order().join() === BUDS, `hidden devices aren't listed, connected or not (${order()})`);
    check(btToggle().subtitle === 'Galaxy Buds · 68%', `nor counted (${btToggle().subtitle})`);
    check(Main.turtleControls.registry.get('turtle.bluetooth-devices').devices.some(d => d.path === MOUSE_PATH),
        'Connected Devices keeps a hidden one');
    await screenshot('01g-hidden');

    await hide('AA:BB:CC:DD:EE:01', 'AA:BB:CC:DD:EE:02', 'AA:BB:CC:DD:EE:03');
    check(items().length === 0 && btToggle()._placeholderItem.visible, 'all hidden: the menu says there are none');
    check(!btToggle().subtitle, 'and the toggle names none');
    await screenshot('01h-all-hidden');

    await closeQs();
    await hide();
    await openBluetoothMenu();
    check(order().join() === [MOUSE_PATH, BUDS, KEYBOARD_PATH].join(), 'shown again, they are back in their places');
    await closeQs();
}

async function testTipAndCustomize() {
    await openBluetoothMenu();
    const it = item(BUDS);
    it.setExpanded(true);
    await sync();
    const card = it._card;
    const find = cls => card.get_children().find(c => c.has_style_class_name?.(cls));
    check(!!find('turtle-bt-tip'), 'earbuds without BudsLink show the tip');
    check(card.get_children().some(c => c.get_children?.().some(b => b.label === 'Get BudsLink')),
        'the tip offers to get BudsLink');
    await screenshot('02-tip');

    // Customize.
    const footer = card.get_children().at(-1);
    const pencil = footer.get_children().at(-1);
    await input.click(pencil);
    await sync();
    const entry = card._entry;
    check(!!entry, 'Customize shows the name entry');
    check(entry.hint_text === 'Galaxy Buds', 'the entry hints the device\'s own name');
    entry.text = 'Ryly’s Buds';
    const [grid] = findAll(card, 'turtle-bt-icon-grid');
    const headphones = grid.get_children().find(b => b.child?.icon_name === 'bbm-headphone1-symbolic');
    await input.click(headphones);
    await sync();
    check(headphones.checked, 'the picked icon is checked');
    await screenshot('03-customize');
    entry.clutter_text.emit('activate');
    await sync();
    const saved = JSON.parse(store.settings.get_string('device-customizations'));
    check(saved['AA:BB:CC:DD:EE:01']?.name === 'Ryly’s Buds', 'the name is saved by address');
    check(saved['AA:BB:CC:DD:EE:01']?.icon === 'bbm-headphone1-symbolic', 'the icon is saved by address');
    check(it._name.text === 'Ryly’s Buds', 'the list shows the new name');
    check(it._icon.icon_name === 'bbm-headphone1-symbolic', 'the list shows the new icon');
    check(buds.alias === 'Galaxy Buds', 'the device itself keeps its name');
    check(!card._entry, 'Enter ends Customize');

    // The tip goes for good.
    const tip = card.get_children().find(c => c.has_style_class_name('turtle-bt-tip'));
    await input.click(tip.get_children().at(-1));
    await sync();
    check(store.settings.get_boolean('budslink-tip-dismissed'), 'closing the tip is remembered');
    check(!card.get_children().some(c => c.has_style_class_name('turtle-bt-tip')), 'the tip is gone');
    store.settings.reset('budslink-tip-dismissed');
    await sync();
}

async function testBudsLink() {
    // Installed now: the service is held while earbuds are connected.
    fakeInstalled = true;
    store.budsLink._syncInstalled();
    await waitFor(() => budsLink.callsOf('HoldService').length > 0, 'BudsLink to be held');
    check(budsLink.callsOf('HoldService')[0][1] === 'org.gnome.Shell.Turtle', 'Turtle holds BudsLink');

    budsLink.addDevice(BUDS, BUDS_CONFIG, BUDS_STATE);
    await waitFor(() => !!store.getDevice(BUDS)?.budsLink, 'BudsLink\'s device');
    await sync();
    const device = store.getDevice(BUDS);
    check(device.batteries.length === 3, `three batteries (${device.batteries.length})`);
    check(device.batteryText === 'L 80% · R 76%', `the list shows each earbud (${device.batteryText})`);
    check(device.level === 76, 'the lowest earbud sums it up');
    check(item(BUDS)._status.text === 'L 80% · R 76%', 'the row shows each earbud');

    const it = item(BUDS);
    it.setExpanded(true);
    await sync();
    const card = it._card;
    check(!card.get_children().some(c => c.has_style_class_name('turtle-bt-tip')),
        'no tip once BudsLink is installed');
    const rings = card.get_children().find(c => c.has_style_class_name('turtle-bt-batteries'));
    check(rings?.get_n_children() === 3, 'three battery rings');

    // Icons picked in Turtle (the case's in Turtle Settings) are the rings' too.
    const icons = () => device.batteries.map(b => `${b.kind} ${b.icon}`).sort().join(', ');
    const own = icons();
    device.setCustomization({icon: 'bbm-earbuds-flatstem-symbolic', caseIcon: 'bbm-case-pill-symbolic'});
    await sync();
    check(icons() === 'case bbm-case-pill-symbolic, left bbm-earbuds-flatstem-left-symbolic, ' +
        'right bbm-earbuds-flatstem-right-symbolic', `the picked icons are the batteries' too (${icons()})`);
    device.setCustomization({icon: 'bbm-headphone1-symbolic', caseIcon: ''});
    await sync();
    check(icons() === own, `an icon without a left and a right leaves them (${icons()})`);
    device.setCustomization({icon: ''});
    await sync();
    check(rings.get_children().every(c => c.get_n_children() === 2), 'no names under the rings');
    const ringNames = rings.get_children().map(c => c.accessible_name);
    check(ringNames.join() === 'Left Earbud 80%,Case · Charging 41%,Right Earbud 76%',
        `the case between the earbuds (${ringNames})`);
    const widths = rings.get_children().map(c => Math.round(c.width));
    check(Math.max(...widths) - Math.min(...widths) <= 1, `equal battery columns (${widths})`);
    const [rowX] = rings.get_transformed_position();
    const [cardX] = card.get_transformed_position();
    const leftGap = rowX - cardX;
    const rightGap = cardX + card.width - (rowX + rings.width);
    check(rings.width < card.width * 0.75 && Math.abs(leftGap - rightGap) <= 1,
        `the batteries sit close together in the middle (${Math.round(rings.width)} of ${Math.round(card.width)})`);

    // With blur, inactive menu items are dimmed by a stylesheet that wins
    // over the theme (blurPopupStyle.js): the card keeps its own color.
    const themeContext = St.ThemeContext.get_for_stage(global.stage);
    const dimmed = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-bt-dimmed.css']));
    dimmed.replace_contents(new TextEncoder().encode(
        '.popup-menu-item:insensitive, .popup-inactive-menu-item:insensitive { color: rgba(255, 255, 255, 0.5); }'),
    null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    themeContext.get_theme().load_stylesheet(dimmed);
    await settle(200);
    const colorOf = actor => {
        const c = actor.get_theme_node().get_foreground_color();
        return [c.red, c.green, c.blue, c.alpha].join();
    };
    const nameColor = colorOf(it._name);
    const leftCell = rings.get_child_at_index(0);
    const dimmedColors = [findAll(leftCell, 'turtle-bt-ring')[0], leftCell.get_child_at_index(1)]
        .map(colorOf).filter(color => color !== nameColor);
    themeContext.get_theme().unload_stylesheet(dimmed);
    dimmed.delete(null);
    await settle(200);
    check(dimmedColors.length === 0,
        `rings and levels keep the text color under the blur styles (${dimmedColors.join(' ')} vs ${nameColor})`);
    const caseCell = rings.get_child_at_index(1);
    check(caseCell.get_child_at_index(1).text === '41%', `the case's level alone (${caseCell.get_child_at_index(1).text})`);
    const ringOf = cell => findAll(cell, 'turtle-bt-ring')[0];
    check(ringOf(caseCell)?._charging && ringOf(caseCell).has_style_class_name('charging'),
        'the charging case: green, with a bolt');
    check(!ringOf(rings.get_child_at_index(0))?._charging, 'no bolt on an earbud that isn\'t charging');
    const segments = findAll(card, 'turtle-bt-segmented');
    check(segments.length === 2, 'Noise Control and Conversation Awareness');
    const [noise, awareness] = segments;
    check(noise.get_child_at_index(2).checked, 'Adaptive is on');
    const named = noise.get_children().filter(b => findAll(b, 'turtle-bt-segment-label')[0].visible);
    check(named.length === 1 && named[0] === noise.get_child_at_index(2),
        'only the chosen mode shows its name');
    const others = noise.get_children().filter(b => b !== named[0]).map(b => Math.round(b.width));
    check(Math.max(...others) - Math.min(...others) <= 1 && named[0].width > others[0] * 2,
        `the other modes are equal and the chosen one fills the row (${others}, ${Math.round(named[0].width)})`);
    check(awareness.get_children().every(b => findAll(b, 'turtle-bt-segment-label')[0].visible),
        'two choices keep both names');
    check(findAll(card, 'turtle-bt-slider').length === 1, 'the slider shows');
    await screenshot('04-budslink-card');

    // Which battery it is: a tooltip on the ring.
    await input.move(center(caseCell));
    await waitFor(() => tooltip()?.opacity === 255, 'the battery\'s tooltip');
    check(tooltip().text === 'Case · Charging', `the tooltip names it (${tooltip().text})`);
    const [tipX, tipY] = tooltip().get_transformed_position();
    const [cellX, cellY] = caseCell.get_transformed_position();
    check(tipY + tooltip().height <= cellY &&
        Math.abs(tipX + tooltip().width / 2 - (cellX + caseCell.width / 2)) <= 2,
        'the tooltip sits centered above the ring');
    await screenshot('04a-battery-tooltip');
    await input.move([400, 400]);
    await waitFor(() => !tooltip(), 'the tooltip to go');

    // A mode button sends the action; BudsLink's new state shows.
    await input.click(noise.get_child_at_index(3));
    await waitFor(() => budsLink.callsOf('UiAction').some(c => c[1] === 'toggle1State' && c[2] === 4),
        'the Noise Cancellation action');
    await waitFor(() => store.getDevice(BUDS).budsLink.toggles[0].value === 4, 'the new mode');
    await sync();
    const noiseNow = findAll(card, 'turtle-bt-segmented')[0];
    check(noiseNow.get_child_at_index(3).checked && !noiseNow.get_child_at_index(2).checked,
        'Noise Cancellation is on now');
    check(findAll(noiseNow.get_child_at_index(3), 'turtle-bt-segment-label')[0].visible &&
        !findAll(noiseNow.get_child_at_index(2), 'turtle-bt-segment-label')[0].visible,
        'the name moved to Noise Cancellation');
    await screenshot('04b-noise-cancellation');

    await closeQs();
}

async function testSound() {
    const fake = new FakeSound();
    store.setSound(new BtSound(fake));
    await input.move([400, 600]);
    await openBluetoothMenu();
    await sync();
    const it = item(BUDS);
    it.setExpanded(false);
    await sync();
    await settle(300);
    check(it._soundButton.visible && !it.arrowShown,
        'a sound device has the speaker button instead of the arrow');
    check(!item(MOUSE_PATH)._soundButton.visible, 'a mouse has none');
    check(!it.soundShown && it._soundButton.opacity === 0,
        'not playing there: the speaker shows only on hover');

    // Hovered: it shows; a click plays the sound there (on the music
    // output, not the headset one).
    await input.move(center(it._main));
    await waitFor(() => it._soundButton.opacity === 255, 'the speaker on hover');
    await input.move(center(it._soundButton));
    await waitFor(() => tooltip()?.opacity === 255, 'the speaker\'s tooltip');
    check(tooltip().text === 'Play Sound Here', `its tooltip (${tooltip().text})`);
    await input.click(it._soundButton);
    await sync();
    check(fake.active.output === 2, `the sound plays on the earbuds' headphones (${fake.active.output})`);
    check(fake.active.input === 11, 'picking the output leaves the mic alone');
    check(it._soundButton.checked && !it._expanded, 'the speaker lights up, the card stays closed');
    await input.move([400, 600]);
    await settle(400);
    check(it.soundShown && it._soundButton.opacity === 255, 'and stays shown while the sound plays there');
    await screenshot('08-sound-row');
    await input.move(center(it._soundButton));
    await waitFor(() => tooltip()?.opacity === 255, 'the lit speaker\'s tooltip');
    check(tooltip().text === 'Playing Sound Here', `it says the sound plays here (${tooltip().text})`);
    check(it._soundButton.accessible_name === 'Play on Speakers',
        `its accessible name offers the way back (${it._soundButton.accessible_name})`);
    await screenshot('08a-sound-row-tooltip');

    // The card has no Sound section (the row's speaker is enough).
    await input.click(it._main);
    await sync();
    check(it.expanded, 'the row still opens the card');
    check(findAll(it._card, 'turtle-bt-sound-button').length === 0, 'the card has no sound buttons');
    check(it._soundButton.opacity === 255 && !it.arrowShown, 'the speaker stays in the arrow\'s place');
    await input.click(it._soundButton);
    await sync();
    check(fake.active.output === 1 && !it._soundButton.checked && fake.active.input === 11,
        'the lit speaker goes back to the speakers');

    // Back goes to the last output that wasn't Bluetooth.
    fake.lists.output.push({id: 4, name: 'USB Speakers', port: '', address: null});
    fake.set('output', 4);
    await sync();
    await input.click(it._soundButton);
    await sync();
    check(fake.active.output === 2, 'the speaker plays on the earbuds again');
    await input.click(it._soundButton);
    await sync();
    check(fake.active.output === 4, `then goes back to the USB speakers used last (${fake.active.output})`);

    it.setExpanded(false);
    await closeQs();
    store.setSound(null);
}

async function testControls() {
    const registry = Main.turtleControls.registry;
    const noise = registry.get('turtle.noise-control');
    check(!!noise, 'the Noise Control control is registered');
    await waitFor(() => noise.visible, 'Noise Control to show');
    check(registry.placement('turtle.noise-control').qs === 'qs-grid', 'Noise Control is in quick settings');
    check(noise.subtitle === 'Noise Cancellation', `Noise Control shows the mode (${noise.subtitle})`);
    check(noise.active, 'Noise Cancellation counts as on');
    noise.activate();
    await waitFor(() => noise.subtitle === 'Off', 'the next mode (wrapping to Off)');
    check(!noise.active, 'Off counts as off');
    check(budsLink.callsOf('UiAction').at(-1)[2] === 1, 'a click asks for the next mode');
    check(registry.prefs(noise).compactClick === 'menu', 'a top bar click opens its menu by default');

    // Its menu: the card's buttons, the modes without a second title.
    await openBluetoothMenu();
    btToggle().menu.close(false);
    await settle(200);
    noise.qsMenu.open(false);
    await waitFor(() => noise.qsMenu.isOpen, 'the Noise Control menu to open');
    await settle(300);
    const menuBox = noise.qsMenu.box;
    const menuRows = findAll(menuBox, 'turtle-bt-segmented');
    check(menuRows.length === 2, `the modes and Conversation Awareness (${menuRows.length})`);
    check(menuRows[0].has_style_class_name('compact') && menuRows[0].get_child_at_index(0).checked,
        'the modes as in the card, Off chosen');
    const titles = findAll(menuBox, 'turtle-bt-section-label').map(l => l.text);
    check(!titles.includes('Noise Control') && titles.includes('Conversation Awareness'),
        `titles: the menu's own for the modes (${titles})`);
    check(findAll(menuBox, 'turtle-bt-slider').length === 1, 'BudsLink\'s slider too');
    await screenshot('04c-noise-menu');
    await input.click(menuRows[0].get_child_at_index(2));
    await waitFor(() => noise.subtitle === 'Adaptive', 'a mode picked in the menu');
    check(findAll(menuRows[0].get_child_at_index(2), 'turtle-bt-segment-label')[0].visible,
        'the menu follows the new mode');
    noise.qsMenu.close(false);
    await closeQs();

    const devices = registry.get('turtle.bluetooth-devices');
    check(devices?.visible, 'the Connected Devices control shows');
    const button = panelButton('turtle.bluetooth-devices');
    check(button?.mapped, 'Connected Devices is in the top bar');
    check(devices.name === 'Connected Devices' && devices.title === 'Connected Devices',
        `named Connected Devices (${devices.name}, ${devices.title})`);
    const indicator = button._custom;
    const cells = indicator.get_children().filter(c => c.visible);
    check(cells.length === 2, `two devices in the top bar (${cells.length})`);
    const bars = cells.map(c => findAll(c, 'turtle-bt-slim-bar')[0]);
    const levels = bars.map(b => b?.level);
    check(levels.includes(76) && levels.includes(20),
        `bars at the lower earbud and the mouse, not the case (${levels})`);
    check(bars.find(b => b.level === 20).has_style_class_name('low'), 'the low one shows as low');
    check(!bars.find(b => b.level === 76).has_style_class_name('low'), 'the other one doesn\'t');
    const labels = cells.map(c => findAll(c, 'turtle-bt-indicator-label')[0]);
    check(labels.every(l => !l.visible), 'no percentages by default');
    await screenshot('05-top-bar');
    store.settings.set_boolean('top-bar-show-percentage', true);
    await settle(100);
    check(labels.every(l => l.visible) && labels.some(l => l.text === '76%'),
        `percentages can be shown (${labels.map(l => l.text)})`);
    await screenshot('05b-top-bar-percentages');
    store.settings.reset('top-bar-show-percentage');

    // Its menu: the connected devices.
    button.menu.open(false);
    await waitFor(() => button.menu.isOpen, 'its menu to open');
    await settle(300);
    const section = devices.qsMenu._getMenuItems().find(i => i.items);
    check(section?.items.length === 2, 'its menu lists the connected devices');
    await screenshot('06-top-bar-menu');
    button.menu.close(false);
    await settle(200);

    check(section.items.every(i => !i.expanded), 'with two devices, the cards started closed');

    // One device: its card opens with the menu.
    const openMenu = async () => {
        button.menu.open(false);
        await waitFor(() => button.menu.isOpen, 'its menu to open');
        await settle(300);
        return section.items.filter(i => i.visible);
    };
    mouse.connected = false;
    client.emit('devices-changed');
    await sync();
    let shown = await openMenu();
    check(shown.length === 1 && shown[0].path === BUDS && shown[0].expanded,
        'a single device opens its card');
    await screenshot('06b-top-bar-menu-one-device');
    button.menu.close(false);
    await settle(200);
    mouse.connected = true;
    client.emit('devices-changed');
    await sync();

    // Earbuds gone: Noise Control hides, BudsLink is let go.
    buds.connected = false;
    client.emit('devices-changed');
    await sync();
    check(!noise.visible, 'Noise Control hides without earbuds');
    await waitFor(() => budsLink.callsOf('ReleaseService').length > 0, 'BudsLink to be let go');
    check(devices.visible, 'the mouse keeps Connected Devices shown');
    shown = await openMenu();
    check(shown.length === 1 && shown[0].path === MOUSE_PATH && !shown[0].expanded,
        'a single device with nothing but Edit stays closed');
    button.menu.close(false);
    await settle(200);
    mouse.connected = false;
    client.emit('devices-changed');
    await sync();
    check(!devices.visible, 'nothing with a battery: Connected Devices hides');
    check(!button.visible, 'and leaves the top bar');

    // In Edit Mode it shows its headset, so it can be seen and moved.
    const editMode = Main.turtleControls.editMode;
    editMode.enter();
    await waitFor(() => editMode.active, 'Edit Mode');
    await settle(300);
    const empty = findAll(indicator, 'turtle-bt-indicator-empty')[0];
    check(button.visible && button.mapped, 'Edit Mode shows it while hidden');
    check(empty?.visible && empty.icon_name === 'audio-headset-symbolic' && empty.width > 0,
        `with the headset icon (${empty?.visible} ${empty?.icon_name} ${empty?.width})`);
    check(button.width >= empty.width, `the button isn't empty (${button.width})`);
    await screenshot('07-edit-mode-no-devices');
    editMode.exit();
    await waitFor(() => !editMode.active, 'Edit Mode to end');
    await settle(200);
    check(!button.visible, 'hidden again after Edit Mode');

    // A device back: its icon replaces the headset.
    mouse.connected = true;
    client.emit('devices-changed');
    await sync();
    check(!empty.visible, 'the headset hides when a device shows');
    mouse.connected = false;
    client.emit('devices-changed');
    await sync();
}

export async function run() {
    Scripting.disableHelperAutoExit?.();
    input = new Input();
    await input.move([400, 400]);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }
    check(Main.turtleControls, 'Turtle controls are on');
    await waitFor(() => Main.turtleControls.ready, 'the stock controls', 10000);
    await waitFor(() => !!qs()._bluetooth, 'the Bluetooth indicator', 10000);

    store = getStore();
    for (const key of ['device-customizations', 'hidden-devices', 'device-last-connected', 'budslink-tip-dismissed', 'top-bar-show-percentage'])
        store.settings.reset(key);
    budsLink = new FakeBudsLink();
    await budsLink.own();
    store.setBudsLink(new BudsLinkClient({isInstalled: () => fakeInstalled}));

    buds = new FakeDevice(BUDS, {
        alias: 'Galaxy Buds', address: 'AA:BB:CC:DD:EE:01', icon: 'audio-headphones',
        type: HEADPHONES, connected: true, battery_type: PERCENTAGE, battery_percentage: 68,
    });
    mouse = new FakeDevice(MOUSE_PATH, {
        alias: 'MX Master', address: 'AA:BB:CC:DD:EE:02', icon: 'input-mouse',
        type: MOUSE, connected: true, battery_type: PERCENTAGE, battery_percentage: 20,
    });
    keyboard = new FakeDevice(KEYBOARD_PATH, {
        alias: 'MX Keys', address: 'AA:BB:CC:DD:EE:03', icon: 'input-keyboard',
        type: KEYBOARD, connected: false,
    });
    client = new FakeClient([buds, mouse, keyboard]);
    store.attachClient(client);
    // Headless, there is no adapter: show the stock toggle anyway.
    btToggle().visible = true;
    await sync();

    try {
        await testList();
        await testFold();
        await testHidden();
        await testTipAndCustomize();
        await testBudsLink();
        await testSound();
        await testControls();
    } finally {
        await closeQs().catch(() => {});
        store.setBudsLink(null);
        budsLink.stop();
        for (const key of ['device-customizations', 'hidden-devices', 'device-last-connected', 'budslink-tip-dismissed', 'top-bar-show-percentage'])
            store.settings.reset(key);
    }
    console.log('bluetooth test: all checks passed');
}
