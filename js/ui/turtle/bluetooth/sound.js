// turtle-shell: which Bluetooth device the sound plays on and which one's
// microphone is in use, and switching to them (or back), for the speaker
// button on a device's row and the Output and Microphone buttons in its
// card (deviceMenu.js).
//
// The sound outputs and inputs come from the same mixer as the Volume menu
// (js/ui/status/volume.js getMixerControl()), through GvcSoundBackend; tests
// give BtSound a fake backend. A Bluetooth output or input is matched to its
// device by address: PipeWire and PulseAudio name a Bluetooth card's streams
// after it ("bluez_output.AA_BB_CC_DD_EE_FF.1", "bluez_sink.…").
//
// Switching back: the button of the output (or input) in use sends the sound
// back to the last output that wasn't Bluetooth (the laptop's speakers,
// usually), or the first one there is.
//
// The microphone: Bluetooth earbuds drop to call quality (both ways) while
// their mic is in use. Letting go of it moves the earbuds back to their best
// profile; picking an output never takes the mic.

import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';

import * as Signals from '../../../misc/signals.js';

export const Direction = {
    OUTPUT: 'output',
    INPUT: 'input',
};

const DIRECTIONS = [Direction.OUTPUT, Direction.INPUT];

const BLUEZ_STREAM = /^bluez_(?:output|input|sink|source)\.([0-9a-f]{2}(?:[_:][0-9a-f]{2}){5})/i;

/**
 * @param {string|null} streamName - a sink's or a source's name
 * @returns {string|null} the Bluetooth address it belongs to, like
 *   "AA:BB:CC:DD:EE:FF"
 */
export function addressOfStream(streamName) {
    const match = BLUEZ_STREAM.exec(streamName ?? '');
    return match ? match[1].replaceAll('_', ':').toUpperCase() : null;
}

// Devices seen before Turtle started following the mixer: its devices are
// numbered from 1 for the whole shell, and only added ones are announced.
const PROBED_IDS = 512;

/**
 * The sound outputs and inputs of the mixer (Gvc), for BtSound:
 * devices(direction) → [{id, name, address}], activeId(direction),
 * activate(direction, id), restoreQuality(address) and 'changed'.
 */
export class GvcSoundBackend extends Signals.EventEmitter {
    constructor(control) {
        super();
        this._control = control;
        this._ids = {output: new Set(), input: new Set()};
        this._btStreamIds = new Set();
        this._changedId = 0;
        control.connectObject(
            'state-changed', () => this._onStateChanged(),
            'output-added', (_c, id) => this._add(Direction.OUTPUT, id),
            'output-removed', (_c, id) => this._remove(Direction.OUTPUT, id),
            'input-added', (_c, id) => this._add(Direction.INPUT, id),
            'input-removed', (_c, id) => this._remove(Direction.INPUT, id),
            'active-output-update', () => this._queueChanged(),
            'active-input-update', () => this._queueChanged(),
            'card-added', () => this._queueChanged(),
            'card-removed', () => this._queueChanged(),
            'stream-added', (_c, id) => this._onStreamAdded(id),
            'stream-removed', (_c, id) => this._onStreamRemoved(id),
            this);
        this._onStateChanged();
    }

    get ready() {
        return this._control.get_state() === Gvc.MixerControlState.READY;
    }

    _onStateChanged() {
        if (this.ready) {
            this._btStreamIds.clear();
            for (const stream of this._control.get_streams()) {
                if (addressOfStream(stream.get_name()))
                    this._btStreamIds.add(stream.get_id());
            }
            for (let id = 1; id <= PROBED_IDS; id++) {
                if (this._control.lookup_output_id(id))
                    this._ids.output.add(id);
                if (this._control.lookup_input_id(id))
                    this._ids.input.add(id);
            }
        }
        this._queueChanged();
    }

    _onStreamAdded(id) {
        const stream = this._control.lookup_stream_id(id);
        if (stream && addressOfStream(stream.get_name())) {
            this._btStreamIds.add(id);
            this._queueChanged();
        }
    }

    _onStreamRemoved(id) {
        if (this._btStreamIds.delete(id))
            this._queueChanged();
    }

    _add(direction, id) {
        this._ids[direction].add(id);
        this._queueChanged();
    }

    _remove(direction, id) {
        this._ids[direction].delete(id);
        this._queueChanged();
    }

    _queueChanged() {
        if (this._changedId)
            return;
        this._changedId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._changedId = 0;
            this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    _lookup(direction, id) {
        return direction === Direction.OUTPUT
            ? this._control.lookup_output_id(id)
            : this._control.lookup_input_id(id);
    }

    // card index → Bluetooth address, from the cards' streams
    _cardAddresses() {
        const addresses = new Map();
        for (const stream of this._control.get_streams()) {
            const address = addressOfStream(stream.get_name());
            if (address)
                addresses.set(stream.get_card_index(), address);
        }
        return addresses;
    }

    _addressOf(device, cardAddresses, cardsByName) {
        const stream = this._control.get_stream_from_device(device);
        if (stream) {
            const address = addressOfStream(stream.get_name()) ??
                cardAddresses.get(stream.get_card_index());
            if (address)
                return address;
        }
        // Not playing or recording now (a headset mic while the music plays
        // in high quality): its card, by name, has other streams.
        const card = device.origin ? cardsByName.get(device.origin) : null;
        return card ? cardAddresses.get(card.get_index()) ?? null : null;
    }

    devices(direction) {
        if (!this.ready)
            return [];
        const cardAddresses = this._cardAddresses();
        const cardsByName = new Map(this._control.get_cards().map(c => [c.get_name(), c]));
        const devices = [];
        for (const id of this._ids[direction]) {
            const device = this._lookup(direction, id);
            if (!device) {
                this._ids[direction].delete(id);
                continue;
            }
            devices.push({
                id,
                name: device.description || device.origin || '',
                port: device.port_name ?? '',
                address: this._addressOf(device, cardAddresses, cardsByName),
            });
        }
        return devices;
    }

    activeId(direction) {
        if (!this.ready)
            return null;
        const stream = direction === Direction.OUTPUT
            ? this._control.get_default_sink()
            : this._control.get_default_source();
        if (!stream)
            return null;
        return this._control.lookup_device_from_stream(stream)?.get_id() ?? null;
    }

    activate(direction, id) {
        const device = this._lookup(direction, id);
        if (!device)
            return;
        if (direction === Direction.OUTPUT)
            this._control.change_output(device);
        else
            this._control.change_input(device);
    }

    // Moves the earbuds back to their best (music) profile once their mic
    // is let go: Gvc keeps the call profile it switched to for the mic.
    restoreQuality(address) {
        const output = this.devices(Direction.OUTPUT).find(d => d.address === address);
        const device = output ? this._lookup(Direction.OUTPUT, output.id) : null;
        if (!device)
            return;
        try {
            const profiles = device.get_supported_profiles() ?? [];
            const best = profiles.map(p => p.profile).filter(Boolean)
                .find(name => /a2dp/i.test(name));
            if (best)
                this._control.change_profile_on_selected_device(device, best);
        } catch (e) {
            logError(e, 'Turtle: couldn’t bring the Bluetooth sound back to its best profile');
        }
    }

    destroy() {
        if (this._changedId)
            GLib.source_remove(this._changedId);
        this._changedId = 0;
        this._control.disconnectObject(this);
        this.disconnectAll();
    }
}

/**
 * Where the sound plays and records, by Bluetooth address, and switching.
 * Emits 'changed'.
 */
export class BtSound extends Signals.EventEmitter {
    /**
     * @param {object} backend - a GvcSoundBackend, or a fake one in tests
     */
    constructor(backend) {
        super();
        this._backend = backend;
        this._last = {output: null, input: null}; // the last non-Bluetooth ones
        this._state = {output: {devices: [], active: null}, input: {devices: [], active: null}};
        this._fingerprint = null;
        backend.connectObject('changed', () => this._sync(), this);
        this._sync();
    }

    get backend() {
        return this._backend;
    }

    _sync() {
        const summary = {};
        for (const direction of DIRECTIONS) {
            const devices = this._backend.devices(direction);
            const activeId = this._backend.activeId(direction);
            const active = devices.find(d => d.id === activeId) ?? null;
            if (active && !active.address)
                this._last[direction] = active.id;
            this._state[direction] = {devices, active};
            const fallback = this.fallback(direction);
            summary[direction] = {
                active: active?.address ?? null,
                fallback: fallback ? `${fallback.id}:${fallback.name}` : null,
                bt: devices
                    .filter(d => d.address)
                    .map(d => `${d.id}:${d.address}:${d.port}:${d.name}`),
            };
        }
        const fingerprint = JSON.stringify(summary);
        if (fingerprint === this._fingerprint)
            return;
        this._fingerprint = fingerprint;
        this.emit('changed');
    }

    // A Bluetooth device's output (or input); with several (headphones and
    // headset), the one that isn't for calls.
    _deviceFor(direction, address) {
        const candidates = this._state[direction].devices.filter(d => d.address === address);
        return candidates.find(d => !/head-?set|hands-?free|hfp|hsp/i.test(`${d.port} ${d.name}`)) ??
            candidates[0] ?? null;
    }

    /**
     * @param {string} direction - Direction.OUTPUT or INPUT
     * @param {string} address - a Bluetooth address
     * @returns {boolean} whether the device has one
     */
    has(direction, address) {
        return !!address && this._state[direction].devices.some(d => d.address === address);
    }

    /**
     * @param {string} direction
     * @param {string} address
     * @returns {boolean} whether the sound plays on it (or its mic records)
     */
    isActive(direction, address) {
        return !!address && this._state[direction].active?.address === address;
    }

    /**
     * @param {string} direction
     * @returns {object|null} {id, name} the button of the one in use goes
     *   back to: the last one that wasn't Bluetooth, or the first there is
     */
    fallback(direction) {
        const others = this._state[direction].devices.filter(d => !d.address);
        return others.find(d => d.id === this._last[direction]) ?? others[0] ?? null;
    }

    /**
     * Plays (or records) on the device, or back on the fallback when it
     * already does.
     *
     * @param {string} direction
     * @param {string} address
     */
    toggle(direction, address) {
        if (this.isActive(direction, address)) {
            const fallback = this.fallback(direction);
            if (!fallback)
                return;
            this._backend.activate(direction, fallback.id);
            if (direction === Direction.INPUT)
                this._backend.restoreQuality(address);
            return;
        }
        const device = this._deviceFor(direction, address);
        if (device)
            this._backend.activate(direction, device.id);
    }

    destroy() {
        this._backend.disconnectObject(this);
        this.disconnectAll();
    }
}
