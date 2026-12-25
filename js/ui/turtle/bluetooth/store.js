// turtle-shell: Turtle's view of the Bluetooth devices: one BtDevice per
// paired device, merging
//  - the stock Bluetooth client (js/ui/status/bluetooth.js BtClient: the
//    devices, connected or not, and the single battery level UPower reports
//    for most headsets, mice and keyboards),
//  - BudsLink when it's installed (budsLink.js: each earbud's and the case's
//    battery, noise control and the other buttons of supported earbuds and
//    headphones),
//  - the name and icon the user gave the device in Turtle
//    (org.gnome.shell.turtle.bluetooth device-customizations, by address;
//    they change nothing on the device, in BlueZ or in other apps),
//  - whether the user hid it in quick settings (hidden-devices, by address;
//    Settings → Bluetooth),
//  - when Turtle last saw it connect (device-last-connected: BlueZ doesn't
//    say), for the order of the lists: connected first, then the most
//    recently connected,
//  - whether the sound plays on it and its mic is in use (sound.js).
//
// The stock Bluetooth indicator hands its client over (attachClient()) in
// sessions with "turtleBluetooth" (turtle.json) or TURTLE_BLUETOOTH=1; tests
// attach a fake one. Everything that shows devices (deviceMenu.js, the
// Noise Control and Connected Devices controls) reads this store and
// follows its 'changed' signal.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Main from '../../main.js';
import * as Signals from '../../../misc/signals.js';

import {BudsLinkClient} from './budsLink.js';
import {BtSound, Direction, GvcSoundBackend} from './sound.js';
import {getMixerControl} from '../../status/volume.js';

export {Direction as SoundDirection};

export const SCHEMA_ID = 'org.gnome.shell.turtle.bluetooth';

// GnomeBluetooth.Type flags of earbuds and headphones.
const AUDIO_TYPES = 32 | 64 | 128; // HEADSET | HEADPHONES | OTHER_AUDIO
// GnomeBluetooth.BatteryType.PERCENTAGE
const BATTERY_PERCENTAGE = 1;

// A battery at or below this shows as low (amber).
export const LOW_LEVEL = 20;

/**
 * Icons the user can pick for a device (data/icons/scalable/status/): what a
 * device is, then the shapes of particular ones. Turtle Settings has the same
 * (cc-bluetooth-device-page.c).
 */
export const PICKABLE_ICONS = [
    'bbm-audio-headphones-symbolic',
    'bbm-audio-headset-symbolic',
    'bbm-earbuds-symbolic',
    'bbm-audio-speakers2-symbolic',
    'bbm-input-microphone-symbolic',
    'bbm-input-keyboard-symbolic',
    'bbm-input-mouse-symbolic',
    'bbm-input-gaming-symbolic',
    'bbm-input-tablet-symbolic',
    'bbm-phone-symbolic',
    'bbm-wearable-symbolic',
    'bbm-computer-symbolic',
    'bbm-video-display-symbolic',
    'bbm-multimedia-player-symbolic',
    'bbm-camera-photo-symbolic',
    'bbm-camera-video-symbolic',
    'bbm-printer-symbolic',
    'bbm-scanner-symbolic',
    'bbm-headphone1-symbolic',
    'bbm-earbuds-neckband-symbolic',
    'bbm-earbuds-wingtip-symbolic',
    'bbm-earbuds-wingtip2-symbolic',
    'bbm-earbuds-stem-symbolic',
    'bbm-earbuds-stem2-symbolic',
    'bbm-earbuds-stem3-symbolic',
    'bbm-earbuds-flatstem-symbolic',
    'bbm-earbuds-bean-symbolic',
    'bbm-audio-speakers3-symbolic',
    'bbm-speakers-symbolic',
    'bbm-audio-speakers-symbolic',
    'bbm-input-keyboard2-symbolic',
    'bbm-input-split-keyboard-symbolic',
    'bbm-input-gaming2-symbolic',
    'bbm-input-gaming3-symbolic',
    'bbm-wearable2-symbolic',
    'bbm-phone-apple-iphone-symbolic',
    'bbm-phone-google-nexus-one-symbolic',
    'bbm-phone-samsung-galaxy-s-symbolic',
];

/**
 * @returns {boolean} whether this session has Turtle's Bluetooth features
 */
export function isEnabled() {
    return !!Main.sessionMode.turtleBluetooth ||
        GLib.getenv('TURTLE_BLUETOOTH') === '1';
}

/**
 * @returns {boolean} whether the settings schema is installed
 */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA_ID, true);
}

/**
 * @param {string} iconName - BlueZ's icon ("audio-headphones")
 * @returns {string} a symbolic icon for it
 */
function symbolicIcon(iconName) {
    if (!iconName)
        return 'bluetooth-active-symbolic';
    return iconName.endsWith('-symbolic') ? iconName : `${iconName}-symbolic`;
}

/**
 * One paired device. Signals: 'changed'.
 */
export class BtDevice extends Signals.EventEmitter {
    constructor(store, device) {
        super();
        this._store = store;
        this.device = device;
        this.path = device.get_object_path();
        device.connectObject('notify', () => store._deviceChanged(this), this);
    }

    /** @returns {string} what identifies it for its customization */
    get key() {
        return this.device.address || this.path;
    }

    /** @returns {string} the device's own name */
    get originalName() {
        return this.device.alias || this.device.name || this.device.address || _('Unknown Device');
    }

    /** @returns {object} {name, icon, caseIcon} the user gave it in Turtle */
    get customization() {
        return this._store.customization(this.key);
    }

    /** @returns {boolean} whether quick settings leaves it out */
    get hidden() {
        return this._store.isHidden(this.key);
    }

    /** @returns {string} the name Turtle shows */
    get name() {
        return this.customization.name || this.originalName;
    }

    /** @returns {string} the icon Turtle shows unless the user picked one */
    get autoIconName() {
        return this.budsLink?.iconName ?? symbolicIcon(this.device.icon);
    }

    /** @returns {string} the icon Turtle shows */
    get iconName() {
        return this.customization.icon || this.autoIconName;
    }

    get connected() {
        return !!this.device.connected;
    }

    get connectable() {
        return this.device.connectable ?? true;
    }

    /** @returns {boolean} earbuds, headphones or a headset */
    get isAudio() {
        return (this.device.type & AUDIO_TYPES) !== 0 || !!this.budsLink;
    }

    /**
     * @param {string} direction - SoundDirection.OUTPUT or INPUT
     * @returns {boolean} whether it's connected and has a sound output (or
     *   a mic)
     */
    hasSound(direction) {
        return this.connected && !!this._store.sound?.has(direction, this.device.address);
    }

    /**
     * @param {string} direction
     * @returns {boolean} whether the sound plays on it (or its mic records)
     */
    soundActive(direction) {
        return this.connected && !!this._store.sound?.isActive(direction, this.device.address);
    }

    /**
     * Plays (records) on it, or back where it was before when it already
     * does.
     *
     * @param {string} direction
     */
    toggleSound(direction) {
        if (this.connected)
            this._store.sound?.toggle(direction, this.device.address);
    }

    /** @returns {BudsLinkDevice|null} what BudsLink knows about it */
    get budsLink() {
        if (!this.connected)
            return null;
        return this._store.budsLink?.getDevice(this.path) ?? null;
    }

    /**
     * @returns {object[]} its batteries: {kind ('left', 'right', 'case' or
     *   'single'), icon, level (0..100), charging}
     */
    get batteries() {
        if (!this.connected)
            return [];
        const fromBudsLink = this.budsLink?.batteries ?? [];
        if (fromBudsLink.length > 0)
            return this._customizeBatteries(fromBudsLink);
        if (this.device.battery_type === BATTERY_PERCENTAGE && this.device.battery_percentage > 0) {
            return [{
                kind: 'single',
                icon: this.iconName,
                level: Math.min(100, Math.round(this.device.battery_percentage)),
                charging: false,
            }];
        }
        return [];
    }

    // The icons the user gave the device, for BudsLink's batteries too.
    _customizeBatteries(batteries) {
        const {icon, caseIcon} = this.customization;
        // Every kind of earbuds has a left and a right one, but a neckband.
        const [, pair] = icon.match(/^(bbm-earbuds(?!-neckband).*)-symbolic$/) ?? [];
        const icons = {
            case: caseIcon,
            single: icon,
            left: pair && `${pair}-left-symbolic`,
            right: pair && `${pair}-right-symbolic`,
        };
        return batteries.map(b => ({...b, icon: icons[b.kind] || b.icon}));
    }

    /**
     * @returns {number} the level to sum it up with (the lowest of what's
     *   worn, not the case), or -1
     */
    get level() {
        const batteries = this.batteries;
        const worn = batteries.filter(b => b.kind !== 'case');
        const levels = (worn.length ? worn : batteries).map(b => b.level);
        return levels.length ? Math.min(...levels) : -1;
    }

    /** @returns {string} "80%", "L 80% · R 76%", or '' */
    get batteryText() {
        const batteries = this.batteries.filter(b => b.kind !== 'case');
        if (batteries.length === 0)
            return '';
        const short = {left: _('L'), right: _('R')};
        return batteries.map(b => {
            const prefix = short[b.kind];
            /* Translators: a battery level, e.g. "L 80%" (left earbud) */
            return prefix ? _('%s %d%%').format(prefix, b.level) : _('%d%%').format(b.level);
        }).join(' · ');
    }

    /** @returns {boolean} whether BudsLink could add something here */
    get showsBudsLinkTip() {
        return this._store.showsBudsLinkTip(this);
    }

    /** Connects or disconnects it. */
    async toggleConnected() {
        await this._store.toggleDevice(this);
    }

    setCustomization(changes) {
        this._store.setCustomization(this.key, changes);
    }

    destroy() {
        this.device.disconnectObject(this);
        this.disconnectAll();
    }
}

/**
 * Signals: 'changed' (a device came, went or changed; debounced),
 * 'devices-changed' (devices came or went, or (dis)connected).
 */
export class BtDeviceStore extends Signals.EventEmitter {
    /**
     * @param {object} [params]
     * @param {BudsLinkClient} [params.budsLink] - for tests
     * @param {BtSound} [params.sound] - for tests
     */
    constructor(params = {}) {
        super();
        this._client = null;
        this._devices = new Map(); // path → BtDevice
        this._changedId = 0;
        this._listChanged = false;
        this.settings = new Gio.Settings({schema_id: SCHEMA_ID});
        this._customizations = {};
        this._hidden = new Set(); // addresses
        this._lastConnected = {}; // address → seconds since the epoch
        this._connectedKeys = new Set(); // to notice devices connecting
        this.settings.connectObject(
            'changed::device-customizations', () => this._loadCustomizations(),
            'changed::hidden-devices', () => this._loadHidden(),
            'changed::device-last-connected', () => this._loadLastConnected(),
            'changed::use-budslink', () => this._syncBudsLink(),
            'changed::budslink-tip-dismissed', () => this._queueChanged(),
            this);
        this._loadCustomizations();
        this._loadHidden();
        this._loadLastConnected();
        this._budsLink = null;
        this.setBudsLink(params.budsLink ?? null);
        this._sound = null;
        this.setSound(params.sound ?? null);
    }

    /**
     * Follows where the sound plays: the mixer's (null), or a fake one's in
     * tests.
     *
     * @param {BtSound|null} sound
     */
    setSound(sound) {
        this._sound?.disconnectObject(this);
        if (this._ownsSound) {
            const backend = this._sound?.backend;
            this._sound?.destroy();
            backend?.destroy();
        }
        this._ownsSound = !sound;
        this._sound = sound ?? new BtSound(new GvcSoundBackend(getMixerControl()));
        this._sound.connectObject('changed', () => this._queueChanged(), this);
        this._queueChanged();
    }

    get sound() {
        return this._sound;
    }

    /**
     * Uses a BudsLink client (tests give a fake service's), or the default
     * one (null).
     *
     * @param {BudsLinkClient|null} client
     */
    setBudsLink(client) {
        this._budsLink?.disconnectObject(this);
        if (this._ownsBudsLink)
            this._budsLink?.destroy();
        this._ownsBudsLink = !client;
        this._budsLink = client ?? new BudsLinkClient();
        this._budsLink.connectObject(
            'installed-changed', () => this._queueChanged(true),
            'devices-changed', () => this._queueChanged(true),
            'device-changed', (_c, path) => {
                const device = this._devices.get(path);
                if (device)
                    this._deviceChanged(device);
            },
            this);
        this._syncBudsLink();
        this._queueChanged(true);
    }

    get budsLink() {
        return this._budsLink;
    }

    /**
     * Follows a Bluetooth client: the stock BtClient (getDevices(),
     * toggleDevice(), 'devices-changed', 'device-removed', 'active') or a
     * fake one in tests.
     *
     * @param {object|null} client
     */
    attachClient(client) {
        if (client === this._client)
            return;
        this._client?.disconnectObject(this);
        this._client = client;
        this._client?.connectObject(
            'devices-changed', () => this._syncDevices(),
            'device-removed', () => this._syncDevices(),
            'notify::active', () => this._syncDevices(),
            this);
        this._syncDevices();
    }

    get client() {
        return this._client;
    }

    /**
     * @returns {BtDevice[]} the paired devices: connected ones first, then
     *   the most recently connected, then by name
     */
    get devices() {
        const last = device => this._lastConnected[device.key] ?? 0;
        return [...this._devices.values()].sort((a, b) => {
            if (a.connected !== b.connected)
                return b.connected - a.connected;
            return last(b) - last(a) || a.name.localeCompare(b.name);
        });
    }

    get connectedDevices() {
        return this.devices.filter(d => d.connected);
    }

    /**
     * @param {string} path
     * @returns {BtDevice|null}
     */
    getDevice(path) {
        return this._devices.get(path) ?? null;
    }

    _syncDevices() {
        const seen = new Set();
        for (const device of this._client?.getDevices() ?? []) {
            const path = device.get_object_path();
            seen.add(path);
            const known = this._devices.get(path);
            if (known?.device === device)
                continue;
            known?.destroy();
            this._devices.set(path, new BtDevice(this, device));
        }
        for (const [path, device] of this._devices) {
            if (seen.has(path))
                continue;
            device.destroy();
            this._devices.delete(path);
        }
        this._noteConnections();
        this._syncBudsLink();
        this._queueChanged(true);
    }

    _deviceChanged(_device) {
        // A device (dis)connecting changes the lists' order and members.
        const listChanged = this._noteConnections();
        this._syncBudsLink();
        this._queueChanged(listChanged);
    }

    // --- When devices last connected ---

    _loadLastConnected() {
        try {
            const value = JSON.parse(this.settings.get_string('device-last-connected'));
            this._lastConnected = value && typeof value === 'object' && !Array.isArray(value)
                ? value : {};
        } catch {
            this._lastConnected = {};
        }
        this._queueChanged(true);
    }

    /**
     * Notes the time of devices that connected (or were connected when
     * Turtle started).
     *
     * @returns {boolean} whether a device connected or disconnected
     */
    _noteConnections() {
        const connected = new Set([...this._devices.values()]
            .filter(d => d.connected).map(d => d.key));
        const changed = connected.size !== this._connectedKeys.size ||
            [...connected].some(key => !this._connectedKeys.has(key));
        const now = Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC);
        const next = {...this._lastConnected};
        let save = false;
        for (const key of connected) {
            if (this._connectedKeys.has(key))
                continue;
            // Several at once (e.g. at login) keep their order by name.
            next[key] = now;
            save = true;
        }
        this._connectedKeys = connected;
        if (save) {
            this._lastConnected = next;
            this.settings.set_string('device-last-connected', JSON.stringify(next));
        }
        return changed;
    }

    // BudsLink runs while earbuds or headphones are connected.
    _syncBudsLink() {
        const wanted = this.settings.get_boolean('use-budslink') &&
            [...this._devices.values()].some(d => d.connected &&
                (d.device.type & AUDIO_TYPES) !== 0);
        this._budsLink?.setWanted(wanted);
    }

    _queueChanged(listChanged = false) {
        this._listChanged ||= listChanged;
        if (this._changedId)
            return;
        this._changedId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._changedId = 0;
            const list = this._listChanged;
            this._listChanged = false;
            if (list)
                this.emit('devices-changed');
            for (const device of this._devices.values())
                device.emit('changed');
            this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Emits 'changed' right away (tests). */
    flush() {
        if (!this._changedId)
            return;
        GLib.source_remove(this._changedId);
        this._changedId = 0;
        const list = this._listChanged;
        this._listChanged = false;
        if (list)
            this.emit('devices-changed');
        for (const device of this._devices.values())
            device.emit('changed');
        this.emit('changed');
    }

    async toggleDevice(device) {
        await this._client?.toggleDevice(device.device);
    }

    // --- Names and icons ---

    _loadCustomizations() {
        try {
            const value = JSON.parse(this.settings.get_string('device-customizations'));
            this._customizations = value && typeof value === 'object' && !Array.isArray(value)
                ? value : {};
        } catch {
            this._customizations = {};
        }
        this._queueChanged(true);
    }

    customization(key) {
        const entry = this._customizations[key];
        return {
            name: typeof entry?.name === 'string' ? entry.name.trim() : '',
            icon: typeof entry?.icon === 'string' ? entry.icon : '',
            caseIcon: typeof entry?.caseIcon === 'string' ? entry.caseIcon : '',
        };
    }

    /**
     * @param {string} key - the device's address
     * @param {object} changes - {name}, {icon} and/or {caseIcon}; '' or null
     *   resets one
     */
    setCustomization(key, changes) {
        const entry = {...this.customization(key), ...changes};
        const next = {...this._customizations};
        const clean = {};
        if (entry.name?.trim())
            clean.name = entry.name.trim();
        if (entry.icon)
            clean.icon = entry.icon;
        if (entry.caseIcon)
            clean.caseIcon = entry.caseIcon;
        if (Object.keys(clean).length)
            next[key] = clean;
        else
            delete next[key];
        this.settings.set_string('device-customizations', JSON.stringify(next));
    }

    // --- Hidden in quick settings ---

    _loadHidden() {
        this._hidden = new Set(this.settings.get_strv('hidden-devices'));
        this._queueChanged(true);
    }

    isHidden(key) {
        return this._hidden.has(key);
    }

    // --- BudsLink tip ---

    showsBudsLinkTip(device) {
        return device.connected && (device.device.type & AUDIO_TYPES) !== 0 &&
            !this._budsLink.installed &&
            !this.settings.get_boolean('budslink-tip-dismissed');
    }

    dismissBudsLinkTip() {
        this.settings.set_boolean('budslink-tip-dismissed', true);
    }

    destroy() {
        if (this._changedId)
            GLib.source_remove(this._changedId);
        this._changedId = 0;
        this.attachClient(null);
        this.settings.disconnectObject(this);
        this._budsLink?.disconnectObject(this);
        if (this._ownsBudsLink)
            this._budsLink?.destroy();
        this._budsLink = null;
        this._sound?.disconnectObject(this);
        if (this._ownsSound) {
            const backend = this._sound?.backend;
            this._sound?.destroy();
            backend?.destroy();
        }
        this._sound = null;
        this.disconnectAll();
    }
}

let store = null;

/**
 * @returns {BtDeviceStore} the session's store
 */
export function getStore() {
    store ??= new BtDeviceStore();
    return store;
}
