// turtle-shell: the client side of BudsLink, a separate app (Flathub:
// io.github.maniacx.BudsLink, by the author of Bluetooth Battery Meter) that
// speaks the earbuds' and headphones' own protocols (AirPods, Galaxy Buds,
// Sony, Nothing, Bose, Pixel Buds…). Turtle never ships or installs it; when
// it's there, this shows what it knows.
//
// BudsLink's session D-Bus service (io.github.maniacx.BudsLink, D-Bus
// activatable from its Flatpak) has a DeviceManager at
// /io/github/maniacx/BudsLink (HoldService/ReleaseService, ListDevices,
// DeviceAdded/DeviceRemoved) and one Device object per earbud it talks to,
// at /io/github/maniacx/BudsLink/Devices/<adapter>/<dev_…>, mirroring the
// BlueZ path. A Device has Alias, Config and State (JSON strings, see
// createConfig()/createProperties() in BudsLink's src/lib/dataHandler.js) and
// UiAction(name, value) to change a setting. A client holds the service
// while it wants it and holds it again every 2 minutes (the service lets a
// client go after 135 s without one), as Bluetooth Battery Meter does.
//
// Config describes BudsLink's own small menu: up to three batteries
// (battery1..3Icon, an icon name per battery), two sets of up to four buttons
// (toggle1/2: "Noise Control", "Conversation Awareness"…) and one extra box
// (a slider, check buttons or radio buttons) of four, picked by State's
// optionsBoxVisible. The rest of a device's settings (equalizer, press
// controls…) are in BudsLink's own window ("settingsButtonClicked").

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import * as Signals from '../../../misc/signals.js';

Gio._promisify(Gio.DBusProxy.prototype, 'call');

export const BUS_NAME = 'io.github.maniacx.BudsLink';
export const APP_ID = 'io.github.maniacx.BudsLink';
const OBJECT_PATH = '/io/github/maniacx/BudsLink';
const MANAGER_IFACE = 'io.github.maniacx.BudsLink.DeviceManager';
const DEVICE_IFACE = 'io.github.maniacx.BudsLink.Device';
const DEVICES_PREFIX = '/io/github/maniacx/BudsLink/Devices/';
// The service's API versions this client understands.
const SUPPORTED_VERSIONS = ['0.0.1'];
const CLIENT_ID = 'org.gnome.Shell.Turtle';
const HEARTBEAT_SECONDS = 120;

export const STORE_URI = `appstream://${APP_ID}`;
export const WEB_URI = `https://flathub.org/apps/${APP_ID}`;

/**
 * @param {string} path - a BudsLink Device object path
 * @returns {string|null} the BlueZ device it stands for
 */
export function bluezPathOf(path) {
    return path.startsWith(DEVICES_PREFIX)
        ? `/org/bluez/${path.slice(DEVICES_PREFIX.length)}` : null;
}

/**
 * @param {string|null} name - an icon name from BudsLink ("earbuds-left")
 * @returns {string|null} the themed icon (data/icons/scalable/status/bbm-*)
 */
export function iconNameOf(name) {
    if (!name || typeof name !== 'string')
        return null;
    if (name.endsWith('-symbolic'))
        return name;
    return `bbm-${name}-symbolic`;
}

/**
 * Which part a battery is, from its BudsLink icon.
 *
 * @param {string} icon
 * @returns {string} 'left', 'right', 'case' or 'single'
 */
function batteryKind(icon) {
    if (/(^|-)left$|-l$/.test(icon))
        return 'left';
    if (/(^|-)right$|-r$/.test(icon))
        return 'right';
    if (icon.startsWith('case'))
        return 'case';
    return 'single';
}

function parseJson(variant) {
    try {
        const value = JSON.parse(variant?.unpack() ?? 'null');
        return value && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
}

// A list of texts from its JSON ([] for anything else).
function listOf(value) {
    return Array.isArray(value) ? value.map(String) : [];
}

// A text from its JSON.
function textOf(value) {
    return typeof value === 'string' ? value : '';
}

export class BudsLinkDevice extends Signals.EventEmitter {
    /**
     * @param {string} path - its BudsLink object path
     * @param {Gio.DBusConnection} connection
     */
    constructor(path, connection) {
        super();
        this.path = path;
        this.bluezPath = bluezPathOf(path);
        this._connection = connection;
        this._proxy = null;
        this.alias = '';
        this.config = {};
        this.state = {};
    }

    async init() {
        this._proxy = await Gio.DBusProxy.new(this._connection,
            Gio.DBusProxyFlags.NONE, null, BUS_NAME, this.path, DEVICE_IFACE, null);
        this._proxy.connectObject('g-properties-changed', () => this._load(), this);
        this._load();
    }

    _load() {
        if (!this._proxy)
            return;
        this.alias = this._proxy.get_cached_property('Alias')?.unpack() ?? '';
        this.config = parseJson(this._proxy.get_cached_property('Config'));
        this.state = parseJson(this._proxy.get_cached_property('State'));
        this.emit('changed');
    }

    /** @returns {string|null} the device's icon ("bbm-earbuds-stem-symbolic") */
    get iconName() {
        return iconNameOf(this.config.commonIcon);
    }

    /**
     * @returns {object[]} its batteries: {kind, icon, level (0..100), charging}.
     *   Batteries that aren't reported right now (an earbud in a closed case)
     *   are left out.
     */
    get batteries() {
        const batteries = [];
        for (const n of [1, 2, 3]) {
            const icon = this.config[`battery${n}Icon`];
            if (!icon || typeof icon !== 'string')
                continue;
            const status = this.state[`battery${n}Status`];
            const level = Number(this.state[`battery${n}Level`]) || 0;
            if (status === 'disconnected' || status === 'not-reported' || level <= 0)
                continue;
            batteries.push({
                kind: batteryKind(icon),
                icon: iconNameOf(icon),
                level: Math.min(100, level),
                charging: status === 'charging',
            });
        }
        return batteries;
    }

    /** @returns {number} the level BudsLink sums the device up with, or -1 */
    get level() {
        const level = Number(this.state.computedBatteryLevel) || 0;
        return level > 0 ? Math.min(100, level) : -1;
    }

    /**
     * @returns {object[]} its button sets shown right now: {id (1 or 2),
     *   title, value (the active button's index, 0 for none), buttons:
     *   [{index (1..4), name, icon}]}
     */
    get toggles() {
        const toggles = [];
        for (const id of [1, 2]) {
            if (!this.state[`toggle${id}Visible`])
                continue;
            const buttons = [];
            for (const index of [1, 2, 3, 4]) {
                const icon = this.config[`toggle${id}Button${index}Icon`];
                if (!icon)
                    continue;
                buttons.push({
                    index,
                    name: textOf(this.config[`toggle${id}Button${index}Name`]),
                    icon: iconNameOf(icon),
                });
            }
            if (buttons.length < 2)
                continue;
            toggles.push({
                id,
                title: textOf(this.config[`toggle${id}Title`]),
                value: Number(this.state[`toggle${id}State`]) || 0,
                buttons,
            });
        }
        return toggles;
    }

    /**
     * @returns {object|null} the extra box shown right now: {id, type
     *   ('slider', 'check-button' or 'radio-button'), title, and value
     *   (slider, 0..100), checks ([{index, label, active}]) or options
     *   ([{index, label}]) with value (the active index)}
     */
    get optionsBox() {
        const id = Number(this.state.optionsBoxVisible) || 0;
        if (id < 1 || id > 4)
            return null;
        const [type] = listOf(this.config[`optionsBox${id}`]);
        switch (type) {
        case 'slider':
            return {
                id, type,
                title: textOf(this.config[`box${id}SliderTitle`]),
                value: Number(this.state[`box${id}SliderValue`]) || 0,
            };
        case 'check-button':
            return {
                id, type, title: '',
                checks: listOf(this.config[`box${id}CheckButton`]).slice(0, 2).map((label, i) => ({
                    index: i + 1,
                    label,
                    active: !!Number(this.state[`box${id}CheckButton${i + 1}State`]),
                })),
            };
        case 'radio-button':
            return {
                id, type,
                title: textOf(this.config[`box${id}RadioTitle`]),
                value: Number(this.state[`box${id}RadioButtonState`]) || 0,
                options: listOf(this.config[`box${id}RadioButton`]).slice(0, 4).map((label, i) => ({
                    index: i + 1,
                    label,
                })),
            };
        default:
            return null;
        }
    }

    // --- Actions ---

    _action(name, value) {
        this._proxy?.call('UiAction', new GLib.Variant('(si)', [name, Math.round(value)]),
            Gio.DBusCallFlags.NONE, -1, null, (proxy, result) => {
                try {
                    proxy.call_finish(result);
                } catch (e) {
                    console.log(`turtle-bluetooth: BudsLink ${name} failed: ${e.message}`);
                }
            });
    }

    /**
     * @param {number} id - the button set (1 or 2)
     * @param {number} index - its button (1..4)
     */
    setToggle(id, index) {
        this._action(`toggle${id}State`, index);
    }

    setSlider(id, value) {
        this._action(`box${id}SliderValue`, value);
    }

    setSliderDragging(id, dragging) {
        this._action(`box${id}SliderIsDragging`, dragging ? 1 : 0);
    }

    setCheck(id, index, active) {
        this._action(`box${id}CheckButton${index}State`, active ? 1 : 0);
    }

    setRadio(id, index) {
        this._action(`box${id}RadioButtonState`, index);
    }

    /** @returns {boolean} whether BudsLink opens this device's own settings */
    get hasSettingsButton() {
        return !!this.config.showSettingsButton;
    }

    openSettings() {
        this._action('settingsButtonClicked', 0);
    }

    destroy() {
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        this.disconnectAll();
    }
}

/**
 * Signals: 'installed-changed', 'devices-changed', 'device-changed'
 * (bluezPath).
 */
export class BudsLinkClient extends Signals.EventEmitter {
    /**
     * @param {object} [params]
     * @param {Gio.DBusConnection} [params.connection] - the session bus
     * @param {Function} [params.isInstalled] - for tests
     */
    constructor(params = {}) {
        super();
        this._connection = params.connection ?? Gio.DBus.session;
        this._isInstalledFn = params.isInstalled ?? null;
        this._devices = new Map(); // bluez path → BudsLinkDevice
        this._manager = null;
        this._wanted = false;
        this._held = false;
        this._heartbeatId = 0;
        this._serial = 0;
        this._destroyed = false;

        this._appSystem = Shell.AppSystem.get_default();
        this._appSystem.connectObject('installed-changed', () => this._syncInstalled(), this);
        this._installed = this._checkInstalled();

        this._watchId = Gio.bus_watch_name_on_connection(this._connection, BUS_NAME,
            Gio.BusNameWatcherFlags.NONE,
            () => this._serviceAppeared().catch(e => console.log(`turtle-bluetooth: BudsLink: ${e.message}`)),
            () => this._serviceVanished());
    }

    _checkInstalled() {
        if (this._isInstalledFn)
            return this._isInstalledFn();
        return !!this._appSystem.lookup_app(`${APP_ID}.desktop`);
    }

    _syncInstalled() {
        const installed = this._checkInstalled();
        if (installed === this._installed)
            return;
        this._installed = installed;
        this._syncHold();
        this.emit('installed-changed');
    }

    /** @returns {boolean} whether the BudsLink app is installed */
    get installed() {
        return this._installed;
    }

    /** @returns {boolean} whether its service runs and speaks our version */
    get running() {
        return !!this._manager;
    }

    /**
     * @param {string} bluezPath
     * @returns {BudsLinkDevice|null}
     */
    getDevice(bluezPath) {
        return this._devices.get(bluezPath) ?? null;
    }

    get devices() {
        return [...this._devices.values()];
    }

    /**
     * Whether the service should run (earbuds or headphones are connected):
     * starts it and keeps holding it, or lets it go.
     *
     * @param {boolean} wanted
     */
    setWanted(wanted) {
        if (this._wanted === wanted)
            return;
        this._wanted = wanted;
        this._syncHold();
    }

    _syncHold() {
        const hold = this._wanted && this._installed && !this._destroyed;
        if (hold === this._held)
            return;
        this._held = hold;
        if (hold) {
            this._hold();
            this._heartbeatId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
                HEARTBEAT_SECONDS, () => {
                    this._hold();
                    return GLib.SOURCE_CONTINUE;
                });
        } else {
            this._removeHeartbeat();
            this._callManager('ReleaseService', new GLib.Variant('(s)', [CLIENT_ID]), false);
        }
    }

    get held() {
        return this._held;
    }

    _hold() {
        // Starts the service (D-Bus activation) when it isn't running.
        this._callManager('HoldService', new GLib.Variant('(s)', [CLIENT_ID]), true);
    }

    _callManager(method, params, autoStart) {
        const flags = autoStart ? Gio.DBusCallFlags.NONE : Gio.DBusCallFlags.NO_AUTO_START;
        this._connection.call(BUS_NAME, OBJECT_PATH, MANAGER_IFACE, method, params,
            null, flags, -1, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (e) {
                    if (!e.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN) &&
                        !e.matches(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER))
                        console.log(`turtle-bluetooth: BudsLink ${method}: ${e.message}`);
                }
            });
    }

    _removeHeartbeat() {
        if (this._heartbeatId) {
            GLib.source_remove(this._heartbeatId);
            this._heartbeatId = 0;
        }
    }

    async _serviceAppeared() {
        const serial = ++this._serial;
        const manager = await Gio.DBusProxy.new(this._connection,
            Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES, null,
            BUS_NAME, OBJECT_PATH, MANAGER_IFACE, null);
        const [version] = (await manager.call('ServiceVersion', null,
            Gio.DBusCallFlags.NONE, -1, null)).deepUnpack();
        if (serial !== this._serial || this._destroyed)
            return;
        if (!SUPPORTED_VERSIONS.includes(version)) {
            console.log(`turtle-bluetooth: BudsLink service version ${version} isn't supported`);
            return;
        }
        this._manager = manager;
        manager.connectObject('g-signal', (_p, _sender, signal, params) => {
            const [path] = params.deepUnpack();
            if (signal === 'DeviceAdded')
                this._addDevice(path, serial).catch(e => console.log(`turtle-bluetooth: ${e.message}`));
            else if (signal === 'DeviceRemoved')
                this._removeDevice(bluezPathOf(path));
        }, this);
        const [paths] = (await manager.call('ListDevices', null,
            Gio.DBusCallFlags.NONE, -1, null)).deepUnpack();
        await Promise.all(paths.map(path => this._addDevice(path, serial)));
        // It may have been (re)started by someone else: hold it if we want it.
        if (this._held)
            this._hold();
    }

    async _addDevice(path, serial) {
        const bluezPath = bluezPathOf(path);
        if (!bluezPath || this._devices.has(bluezPath))
            return;
        const device = new BudsLinkDevice(path, this._connection);
        await device.init();
        if (serial !== this._serial || this._destroyed || this._devices.has(bluezPath)) {
            device.destroy();
            return;
        }
        this._devices.set(bluezPath, device);
        device.connect('changed', () => this.emit('device-changed', bluezPath));
        this.emit('devices-changed');
    }

    _removeDevice(bluezPath) {
        const device = this._devices.get(bluezPath);
        if (!device)
            return;
        this._devices.delete(bluezPath);
        device.destroy();
        this.emit('devices-changed');
    }

    _serviceVanished() {
        this._serial++;
        this._manager?.disconnectObject(this);
        this._manager = null;
        if (this._devices.size === 0)
            return;
        for (const device of this._devices.values())
            device.destroy();
        this._devices.clear();
        this.emit('devices-changed');
    }

    /** Opens BudsLink's window. */
    launchApp() {
        const app = this._appSystem.lookup_app(`${APP_ID}.desktop`);
        app?.activate();
    }

    /** Opens BudsLink's page in the software center (or on Flathub). */
    static openStorePage() {
        for (const uri of [STORE_URI, WEB_URI]) {
            try {
                if (Gio.AppInfo.launch_default_for_uri(uri,
                    global.create_app_launch_context(0, -1)))
                    return;
            } catch (e) {
                console.log(`turtle-bluetooth: can't open ${uri}: ${e.message}`);
            }
        }
    }

    destroy() {
        this._destroyed = true;
        this._syncHold();
        Gio.bus_unwatch_name(this._watchId);
        this._appSystem.disconnectObject(this);
        this._serviceVanished();
        this.disconnectAll();
    }
}
