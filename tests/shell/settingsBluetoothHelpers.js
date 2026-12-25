// turtle-shell: what the settingsBluetooth and settingsBluetoothPairing tests
// share: Turtle Settings ($TURTLE_SETTINGS_PREFIX) at its Bluetooth page, with
// fake Bluetooth (settingsBluetoothFakes.js), fake batteries (the test bus's
// UPower mock), real PipeWire with made-up outputs and microphones, and its
// widgets read and pressed over the accessibility bus
// (settingsBluetoothUi.js).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers} from './turtleHelpers.js';

const ROOT = `${GLib.get_user_runtime_dir()}/settings-bluetooth`;
const UPOWER = 'org.freedesktop.UPower';

export const BUDS = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_01';
export const MOUSE = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_02';
export const KEYBOARD = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_03';

export const HEADSET_CLASS = 0x240404;
export const KEYBOARD_CLASS = 0x540;
export const MOUSE_CLASS = 0x580;
export const PHONE_CLASS = 0x20c;
export const SPEAKER_CLASS = 0x240414;

const scriptPath = name => GLib.filename_from_uri(
    GLib.Uri.resolve_relative(import.meta.url, name, GLib.UriFlags.NONE))[0];

function busCall(bus, name, path, iface, method, args, reply = null) {
    return new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, args, reply ? new GLib.VariantType(reply) : null,
            Gio.DBusCallFlags.NONE, 20000, null, (_bus, res) => {
                try {
                    resolve(bus.call_finish(res).deepUnpack());
                } catch (e) {
                    reject(e);
                }
            });
    });
}

async function doCommand(name, path, command) {
    const [reply] = await busCall(Gio.DBus.session, name, path, name, 'Do',
        new GLib.Variant('(s)', [JSON.stringify(command)]), '(s)');
    return JSON.parse(reply);
}

export const fakes = (...command) => doCommand('org.turtle.Test', '/org/turtle/Test', command);
export const ui = (...command) => doCommand('org.turtle.TestUi', '/org/turtle/TestUi', command);

// PipeWire's config: outputs and microphones named as Bluetooth ones are.
const SOUND = [
    ['Audio/Sink', 'alsa_output.laptop', 'Laptop Speakers', 2000],
    ['Audio/Sink', 'bluez_output.AA_BB_CC_DD_EE_01.1', 'Galaxy Buds', 100],
    ['Audio/Source/Virtual', 'alsa_input.laptop', 'Laptop Microphone', 2000],
    ['Audio/Source/Virtual', 'bluez_input.AA:BB:CC:DD:EE:01', 'Galaxy Buds', 100],
];

export class BluetoothTest {
    constructor(label, shotPrefix) {
        Object.assign(this, createTestHelpers(`${label} test`, {shotPrefix, pollMs: 50}));
        const seat = global.stage.context.get_backend().get_default_seat();
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    }

    _spawn(argv, name, env = {}) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_MERGE});
        // (their own warnings mustn't abort them)
        launcher.unsetenv('G_DEBUG');
        // (the test buses turn accessibility off)
        launcher.unsetenv('GTK_A11Y');
        launcher.unsetenv('NO_AT_BRIDGE');
        // (they have a PipeWire of their own, for screen casts)
        launcher.setenv('PIPEWIRE_RUNTIME_DIR', ROOT, true);
        launcher.setenv('PULSE_RUNTIME_PATH', `${ROOT}/pulse`, true);
        launcher.setenv('PULSE_SERVER', `unix:${ROOT}/pulse/native`, true);
        for (const [key, value] of Object.entries(env))
            launcher.setenv(key, value, true);
        launcher.set_stdout_file_path(`${ROOT}/${name}.log`);
        return launcher.spawnv(argv);
    }

    _log(name) {
        return new TextDecoder().decode(GLib.file_get_contents(`${ROOT}/${name}.log`)[1]);
    }

    async until(predicate, message, timeoutMs = 8000) {
        const end = GLib.get_monotonic_time() + timeoutMs * 1000;
        let value;
        /* eslint-disable no-await-in-loop */
        while (!(value = await predicate())) {
            if (GLib.get_monotonic_time() > end) {
                await this.screenshot('timeout');
                console.log(`apps: ${JSON.stringify(await ui('apps'))}`);
                console.log(`on screen: ${(await this.lines()).join(' | ')}`);
                console.log(`calls: ${JSON.stringify(await fakes('calls'))}`);
                for (const name of ['settings', 'ui', 'fakes', 'registry', 'a11y'])
                    console.log(`${name}: ${this._log(name).slice(-1500)}`);
                throw new Error(`timed out waiting for ${message}`);
            }
            await Scripting.sleep(100);
        }
        /* eslint-enable no-await-in-loop */
        this.check(true, message);
        return value;
    }

    async start({sound = false} = {}) {
        if (Main.layoutManager._startingUp) {
            await new Promise(resolve => {
                const id = Main.layoutManager.connect('startup-complete', () => {
                    Main.layoutManager.disconnect(id);
                    resolve();
                });
            });
        }
        await Scripting.disableHelperAutoExit();
        this.check(GLib.getenv('TURTLE_SETTINGS_PREFIX'), 'Turtle Settings is built');
        // (no banners over the page)
        Main.messageTray.bannerBlocked = true;
        Main.overview.hide();
        await this.waitFor(() => !Main.overview.visible, 'the overview to hide');
        GLib.mkdir_with_parents(ROOT, 0o755);
        if (sound)
            this._startSound();

        this._spawn(['/usr/libexec/at-spi-bus-launcher', '--launch-immediately'], 'a11y');
        let address = null;
        /* eslint-disable no-await-in-loop */
        for (let i = 0; i < 50 && !address; i++) {
            await Scripting.sleep(100);
            [address] = await busCall(Gio.DBus.session, 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus',
                'GetAddress', null, '(s)').catch(() => [null]);
        }
        this.check(address, 'the accessibility bus runs');
        // (the test bus may not start its registry itself)
        this._spawn(['/usr/libexec/at-spi2-registryd'], 'registry', {AT_SPI_BUS_ADDRESS: address});
        await Scripting.sleep(300);
        this._spawn(['gjs', '-m', scriptPath('settingsBluetoothFakes.js')], 'fakes');
        this._spawn(['gjs', '-m', scriptPath('settingsBluetoothUi.js')], 'ui', {AT_SPI_BUS_ADDRESS: address});
        for (const [name, ask] of [['fakes', () => fakes('calls')], ['ui', () => ui('find', 'x', 'x')]]) {
            let ready = false;
            for (let i = 0; i < 80 && !ready; i++) {
                await Scripting.sleep(100);
                ready = await ask().then(() => true, () => false);
            }
            this.check(ready, `the test's ${name} run`);
        }
        /* eslint-enable no-await-in-loop */
        this._a11y = address;

        await fakes('add', {
            address: 'AA:BB:CC:DD:EE:01', Name: 'Galaxy Buds', Class: HEADSET_CLASS, Icon: 'audio-headset',
            Paired: true, Trusted: true, Connected: true, audio: true,
        });
        await fakes('add', {
            address: 'AA:BB:CC:DD:EE:02', Name: 'MX Master 3', Class: MOUSE_CLASS, Icon: 'input-mouse',
            Paired: true, Trusted: true, Connected: true,
        });
        await fakes('add', {
            address: 'AA:BB:CC:DD:EE:03', Name: 'Keychron K2', Class: KEYBOARD_CLASS, Icon: 'input-keyboard',
            Paired: true, Trusted: true,
        });
    }

    _startSound() {
        const nodes = SOUND.map(([kind, name, description, priority]) => `
          { factory = adapter args = {
              factory.name = support.null-audio-sink
              node.name = "${name}" node.description = "${description}"
              media.class = "${kind}" audio.position = [ FL FR ]
              priority.session = ${priority} priority.driver = ${priority} } }`).join('');
        const config = GLib.get_user_config_dir();
        for (const [dir, contents] of [
            [`${config}/pipewire/pipewire.conf.d`, `context.objects = [${nodes}\n]\n`],
            [`${config}/pipewire/pipewire-pulse.conf.d`,
                `pulse.properties = { server.address = [ "unix:${ROOT}/pulse/native" ] }\n`],
            [`${config}/wireplumber/wireplumber.conf.d`, `wireplumber.profiles = { main = {
                monitor.bluez = disabled monitor.bluez-midi = disabled monitor.alsa = disabled
                monitor.v4l2 = disabled monitor.libcamera = disabled } }\n`],
        ]) {
            GLib.mkdir_with_parents(dir, 0o755);
            GLib.file_set_contents(`${dir}/test.conf`, contents);
        }
        GLib.mkdir_with_parents(`${ROOT}/pulse`, 0o700);
        for (const name of ['pipewire', 'wireplumber', 'pipewire-pulse'])
            this._spawn([name], name);
    }

    /** Where the sound starts: WirePlumber's own pick isn't always the same. */
    async useSound(...names) {
        for (const name of names) {
            /* eslint-disable no-await-in-loop */
            await this.until(async () => {
                await this._run(['wpctl', 'status', '--name'], 'wpctl');
                const id = this._log('wpctl').match(new RegExp(`(\\d+)\\. ${name.replaceAll('.', '\\.')}\\s`))?.[1];
                return id && await this._run(['wpctl', 'set-default', id], 'wpctl-set');
            }, `the sound to use ${name}`);
            /* eslint-enable no-await-in-loop */
        }
    }

    _run(argv, name) {
        const process = this._spawn(argv, name);
        return new Promise(resolve => process.wait_async(null, (_p, res) => {
            process.wait_finish(res);
            resolve(process.get_successful());
        }));
    }

    /** Opens Settings again, in dark mode. */
    async reopenDark() {
        this.settings.force_exit();
        await this.waitFor(() => !this.window, 'Settings to close');
        await this.openSettings({ADW_DEBUG_COLOR_SCHEME: 'prefer-dark'});
    }

    /** The battery `address` tells UPower about. */
    async addBattery(address, percentage) {
        const [path] = await busCall(Gio.DBus.system, UPOWER, '/org/freedesktop/UPower',
            'org.freedesktop.DBus.Mock', 'AddDischargingBattery',
            new GLib.Variant('(ssdx)', [`bt_${address.replaceAll(':', '_')}`, address, percentage, 3600]), '(s)');
        await busCall(Gio.DBus.system, UPOWER, path, 'org.freedesktop.DBus.Mock', 'AddProperties',
            new GLib.Variant('(sa{sv})', ['org.freedesktop.UPower.Device', {
                Serial: new GLib.Variant('s', address), BatteryLevel: new GLib.Variant('u', 1),
            }]));
        return path;
    }

    /** With BudsLink installed, its banner is gone. */
    installBudsLink() {
        const dir = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(`${dir}/io.github.maniacx.BudsLink.desktop`,
            '[Desktop Entry]\nType=Application\nName=BudsLink\nExec=true\nIcon=audio-headset\n');
    }

    get window() {
        return global.display.list_all_windows().find(w => w.get_gtk_application_id() === 'org.gnome.Settings');
    }

    async openSettings(env = {}) {
        const prefix = GLib.getenv('TURTLE_SETTINGS_PREFIX');
        this.settings = this._spawn([`${prefix}/bin/gnome-control-center`, 'bluetooth'], 'settings', {
            XDG_DATA_DIRS: `${prefix}/share:${GLib.getenv('XDG_DATA_DIRS') ?? '/usr/share'}`,
            GSETTINGS_SCHEMA_DIR: `${prefix}/share/glib-2.0/schemas:${GLib.getenv('GSETTINGS_SCHEMA_DIR') ?? ''}`,
            XDG_CURRENT_DESKTOP: 'GNOME',
            GTK_IM_MODULE: 'simple',
            AT_SPI_BUS_ADDRESS: this._a11y,
            ...env,
        });
        await this.waitFor(() => this.window, 'Settings to open', 20000);
        await this.sees('Galaxy Buds', 'the page shows the devices');
        await Scripting.sleep(500);
    }

    /** @returns {Promise<string[]>} the names and texts on screen */
    async lines() {
        return (await ui('dump')).map(l => l.name || l.text);
    }

    async has(text) {
        return (await this.lines()).some(l => l === text);
    }

    sees(text, message = `“${text}” to show`) {
        return this.until(() => this.has(text), message);
    }

    seesNo(text, message = `“${text}” to go`) {
        return this.until(async () => !await this.has(text), message);
    }

    /** Clicks a widget: scrolled into view by focusing it, if it's below. */
    async press(role, name, message = `click “${name}”`) {
        await this.until(() => ui('find', role, name), message);
        await ui('focus', role, name).catch(() => {});
        await Scripting.sleep(300);
        const frame = this.window.get_frame_rect();
        let [x, y] = await ui('where', role, name);
        // (some can't be focused: those are scrolled to, from the margin; the
        // header bar's buttons don't move)
        for (let i = 0, still = 0; i < 40 && still < 5 && (y > frame.height - 30 || y < 60); i++) {
            /* eslint-disable no-await-in-loop */
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), frame.x + 290 + i % 2, frame.y + 400);
            this._pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
                y < 60 ? Clutter.ScrollDirection.UP : Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
            await Scripting.sleep(250);
            const [newX, newY] = await ui('where', role, name);
            still = newY === y ? still + 1 : 0;
            [x, y] = [newX, newY];
            /* eslint-enable no-await-in-loop */
        }
        // (a window that opens still moves)
        for (let i = 0; i < 20; i++) {
            /* eslint-disable no-await-in-loop */
            await Scripting.sleep(150);
            const [newX, newY] = await ui('where', role, name);
            const still = newX === x && newY === y;
            [x, y] = [newX, newY];
            if (still)
                break;
            /* eslint-enable no-await-in-loop */
        }
        for (let i = 2; i >= 0; i--) {
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), frame.x + x - i, frame.y + y);
            await Scripting.sleep(30); // eslint-disable-line no-await-in-loop
        }
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
            this._pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
            await Scripting.sleep(50); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(350);
    }

    async key(keyval) {
        for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
            this._keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, state);
            await Scripting.sleep(30); // eslint-disable-line no-await-in-loop
        }
        await Scripting.sleep(250);
    }

    /** Replaces the focused entry's text, and Enter. */
    async type(text) {
        this._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        await this.key(Clutter.KEY_a);
        this._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        for (const c of text)
            await this.key(Clutter.unicode_to_keysym(c.codePointAt(0))); // eslint-disable-line no-await-in-loop
        await this.key(Clutter.KEY_Return);
    }

    async called(message, ...expected) {
        await this.until(async () => (await fakes('calls'))
            .some(c => expected.every((e, i) => c[i] === e)), message);
    }

    async countCalls(name) {
        return (await fakes('calls')).filter(c => c[0] === name).length;
    }

    finish() {
        this.check(this.window, 'Settings still runs');
        const bad = /(WARNING|CRITICAL|ERROR) \*\*|-(WARNING|CRITICAL)/;
        const lines = this._log('settings').split('\n').filter(l => bad.test(l));
        this.check(lines.length === 0, `Settings printed no warnings (${lines.slice(0, 5).join(' | ') || 'none'})`);
    }
}
