// turtle-shell: checks that the shell keeps paired Bluetooth devices with
// Connect Automatically off (BlueZ's Trusted) away when BlueZ comes with them,
// as at login (BtClient._keepAway() in js/ui/status/bluetooth.js), and leaves
// all others alone. BlueZ is faked (settingsBluetoothFakes.js). The switch
// itself is in settingsBluetooth.js.
// Run with TURTLE_BLUETOOTH=1 (tests/meson.build).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {fakes} from './settingsBluetoothHelpers.js';
import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check} = createTestHelpers('bluetooth auto-connect test', {shotPrefix: 'bluetooth-auto-connect'});

const address = n => `AA:BB:CC:DD:EE:0${n}`;
const path = n => `/org/bluez/hci0/dev_AA_BB_CC_DD_EE_0${n}`;

async function until(predicate, message) {
    for (let i = 0; i < 80; i++) {
        // eslint-disable-next-line no-await-in-loop
        if (await predicate().catch(() => false)) {
            check(true, message);
            return;
        }
        await Scripting.sleep(100); // eslint-disable-line no-await-in-loop
    }
    throw new Error(`timed out waiting for ${message}`);
}

const disconnected = async () => (await fakes('calls')).filter(c => c[0] === 'Disconnect').map(c => c[1]);

/** @returns {void} */
export async function run() {
    const script = GLib.filename_from_uri(
        GLib.Uri.resolve_relative(import.meta.url, 'settingsBluetoothFakes.js', GLib.UriFlags.NONE))[0];
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    // (its own warnings mustn't abort it)
    launcher.unsetenv('G_DEBUG');
    const process = launcher.spawnv(['gjs', '-m', script]);
    try {
        await until(() => fakes('calls').then(() => true), 'the fake BlueZ runs');

        // The last one tells when the shell has seen them all.
        await fakes('add', {address: address(1), Name: 'Trusted Mouse', Paired: true, Trusted: true});
        await fakes('add', {address: address(2), Name: 'Connected Mouse', Paired: true, Connected: true});
        await fakes('add', {address: address(3), Name: 'Mouse Nearby'});
        await fakes('add', {address: address(4), Name: 'Mouse', Paired: true});
        await until(async () => (await disconnected()).includes(path(4)),
            'a paired device that isn’t trusted is kept away');

        // One that pairs is trusted only a moment later.
        await fakes('set', path(3), {Paired: true});
        await Scripting.sleep(1000);
        const paths = await disconnected();
        check(paths.length === 1, `and only that one (${paths.join(', ')})`);
        check((await fakes('device', path(2))).Connected, 'a connected device stays connected');
    } finally {
        process.force_exit();
    }
}
