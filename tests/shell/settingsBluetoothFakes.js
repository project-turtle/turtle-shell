// turtle-shell: the Bluetooth of the settingsBluetooth test, a process of its
// own (Settings asks some things synchronously): BlueZ on the test's system
// bus, and on its session bus gsd-rfkill, BudsLink and BlueZ's file transfers
// (obexd). The test drives it over D-Bus:
//   org.turtle.Test /org/turtle/Test Do(json [command, ...args]) → json
//
// Run: gjs -m settingsBluetoothFakes.js

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const ADAPTER = '/org/bluez/hci0';
const pathOf = address => `${ADAPTER}/dev_${address.replaceAll(':', '_')}`;
const calls = []; // what Settings asked for
const exports = []; // (the garbage collector would take them)

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

function toVariants(types, props) {
    return Object.fromEntries(Object.entries(props)
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => [name, new GLib.Variant(types[name], value)]));
}

function changed(bus, path, iface, variants, invalidated = []) {
    bus.emit_signal(null, path, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
        new GLib.Variant('(sa{sv}as)', [iface, variants, invalidated]));
}

function propertiesXml(types, access = 'read') {
    return Object.entries(types)
        .map(([name, type]) => `<property name="${name}" type="${type}" access="${access}"/>`).join('');
}

function own(bus, name) {
    return new Promise(resolve => {
        Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, () => resolve(), null);
    });
}

function returnError(invocation, name, message = name) {
    invocation.return_dbus_error(name, message);
}

// --- BlueZ ---

const ADAPTER_TYPES = {
    Address: 's', AddressType: 's', Name: 's', Alias: 's', Class: 'u', Powered: 'b', Discoverable: 'b',
    Pairable: 'b', Discovering: 'b', UUIDs: 'as', Modalias: 's',
};
const DEVICE_TYPES = {
    Address: 's', AddressType: 's', Name: 's', Alias: 's', Class: 'u', Icon: 's', Paired: 'b', Trusted: 'b',
    Connected: 'b', Blocked: 'b', LegacyPairing: 'b', UUIDs: 'as', Adapter: 'o',
};
const ALL_DEVICE_TYPES = {...DEVICE_TYPES, RSSI: 'n'};
const AUDIO = ['0000110b-0000-1000-8000-00805f9b34fb', '0000111e-0000-1000-8000-00805f9b34fb'];
const INPUT = ['00001124-0000-1000-8000-00805f9b34fb'];

class FakeBluez {
    constructor() {
        this.bus = Gio.DBus.system;
        this.devices = new Map(); // path → {props, battery, pairing, exported}
        this.found = [];          // what a search finds, one after another
        this.agent = null;
        this.search = 0;
        this.adapter = {
            Address: '00:11:22:33:44:55', AddressType: 'public', Name: 'fedora', Alias: 'fedora', Class: 0x10c,
            Powered: true, Discoverable: false, Pairable: true, Discovering: false, UUIDs: [], Modalias: '',
        };
    }

    async start() {
        this._export('/', `<interface name="org.freedesktop.DBus.ObjectManager">
            <method name="GetManagedObjects">
              <arg name="objects" type="a{oa{sa{sv}}}" direction="out"/>
            </method>
            <signal name="InterfacesAdded"><arg type="o"/><arg type="a{sa{sv}}"/></signal>
            <signal name="InterfacesRemoved"><arg type="o"/><arg type="as"/></signal>
          </interface>`, {
            GetManagedObjects: () => new GLib.Variant('(a{oa{sa{sv}}})', [this._managedObjects()]),
        });
        this._export('/org/bluez', `<interface name="org.bluez.AgentManager1">
            <method name="RegisterAgent"><arg type="o" direction="in"/><arg type="s" direction="in"/></method>
            <method name="RequestDefaultAgent"><arg type="o" direction="in"/></method>
            <method name="UnregisterAgent"><arg type="o" direction="in"/></method>
          </interface>`, {
            RegisterAgentAsync: ([path], invocation) => {
                this.agent = {sender: invocation.get_sender(), path};
                calls.push(['RegisterAgent', path]);
                invocation.return_value(null);
            },
            RequestDefaultAgent: () => {},
            UnregisterAgent: () => {
                this.agent = null;
                calls.push(['UnregisterAgent']);
            },
        });

        const adapter = {
            StartDiscoveryAsync: (_args, invocation) => {
                calls.push(['StartDiscovery']);
                if (this.adapter.Discovering) {
                    returnError(invocation, 'org.bluez.Error.InProgress');
                    return;
                }
                invocation.return_value(null);
                this._discover();
            },
            StopDiscoveryAsync: (_args, invocation) => {
                calls.push(['StopDiscovery']);
                if (!this.adapter.Discovering) {
                    returnError(invocation, 'org.bluez.Error.Failed', 'No discovery started');
                    return;
                }
                invocation.return_value(null);
                this.endDiscovery();
            },
            SetDiscoveryFilter: () => {
                calls.push(['SetDiscoveryFilter']);
            },
            RemoveDevice: path => {
                calls.push(['RemoveDevice', path]);
                this.remove(path);
            },
        };
        for (const name of Object.keys(ADAPTER_TYPES)) {
            Object.defineProperty(adapter, name, {
                get: () => this.adapter[name],
                set: value => this.setAdapter({[name]: value}),
            });
        }
        this._export(ADAPTER, `<interface name="org.bluez.Adapter1">
            ${propertiesXml(ADAPTER_TYPES, 'readwrite')}
            <method name="StartDiscovery"/><method name="StopDiscovery"/>
            <method name="SetDiscoveryFilter"><arg type="a{sv}" direction="in"/></method>
            <method name="RemoveDevice"><arg type="o" direction="in"/></method>
          </interface>`, adapter);
        await own(this.bus, 'org.bluez');
    }

    _export(path, xml, impl) {
        const exported = Gio.DBusExportedObject.wrapJSObject(`<node>${xml}</node>`, impl);
        exported.export(this.bus, path);
        exports.push(exported);
        return exported;
    }

    _interfacesOf({props, battery}) {
        const interfaces = {'org.bluez.Device1': toVariants(ALL_DEVICE_TYPES, props)};
        if (battery !== undefined)
            interfaces['org.bluez.Battery1'] = {Percentage: new GLib.Variant('y', battery)};
        return interfaces;
    }

    _managedObjects() {
        const objects = {
            [ADAPTER]: {'org.bluez.Adapter1': toVariants(ADAPTER_TYPES, this.adapter)},
        };
        for (const [path, device] of this.devices)
            objects[path] = this._interfacesOf(device);
        return objects;
    }

    setAdapter(props) {
        Object.assign(this.adapter, props);
        changed(this.bus, ADAPTER, 'org.bluez.Adapter1', toVariants(ADAPTER_TYPES, props));
    }

    /**
     * @param {object} info
     * @param {string} info.address
     * @param {number} [info.battery]
     * @param {string} [info.pairing] how pairing goes: 'plain', 'confirm', 'fail', 'keyboard', 'pincode'
     */
    add({address, battery, pairing = 'plain', audio = false, ...props}) {
        const path = pathOf(address);
        const device = {
            props: {
                Address: address, AddressType: 'public', Alias: props.Name, Class: 0, Icon: '',
                Paired: false, Trusted: false, Connected: false, Blocked: false, LegacyPairing: false,
                UUIDs: audio ? AUDIO : INPUT, Adapter: ADAPTER, ...props,
            },
            battery, pairing,
        };
        const impl = {
            ConnectAsync: async (_args, invocation) => {
                calls.push(['Connect', path]);
                await sleep(600);
                if (device.pairing === 'gone') {
                    returnError(invocation, 'org.bluez.Error.Failed', 'br-connection-page-timeout');
                    return;
                }
                this.set(path, {Connected: true});
                invocation.return_value(null);
            },
            DisconnectAsync: async (_args, invocation) => {
                calls.push(['Disconnect', path]);
                await sleep(300);
                this.set(path, {Connected: false});
                invocation.return_value(null);
            },
            PairAsync: (_args, invocation) => this._pair(path, device, invocation),
            CancelPairing: () => {
                calls.push(['CancelPairing', path]);
                device.cancelled = true;
            },
        };
        for (const name of Object.keys(DEVICE_TYPES)) {
            Object.defineProperty(impl, name, {
                get: () => device.props[name],
                set: value => {
                    calls.push(['Set', path, name, value]);
                    this.set(path, {[name]: value});
                },
            });
        }
        device.exported = this._export(path, `<interface name="org.bluez.Device1">
            ${propertiesXml(DEVICE_TYPES, 'readwrite')}
            <method name="Connect"/><method name="Disconnect"/>
            <method name="Pair"/><method name="CancelPairing"/>
          </interface>`, impl);
        this.devices.set(path, device);
        this.bus.emit_signal(null, '/', 'org.freedesktop.DBus.ObjectManager', 'InterfacesAdded',
            new GLib.Variant('(oa{sa{sv}})', [path, this._interfacesOf(device)]));
    }

    set(path, props) {
        Object.assign(this.devices.get(path).props, props);
        changed(this.bus, path, 'org.bluez.Device1', toVariants(ALL_DEVICE_TYPES, props));
    }

    remove(path) {
        const device = this.devices.get(path);
        if (!device)
            return;
        device.exported.unexport();
        this.devices.delete(path);
        this.bus.emit_signal(null, '/', 'org.freedesktop.DBus.ObjectManager', 'InterfacesRemoved',
            new GLib.Variant('(oas)', [path, ['org.bluez.Device1', 'org.bluez.Battery1']]));
    }

    async _discover() {
        const search = ++this.search;
        this.setAdapter({Discovering: true});
        // (time to see the page without any)
        await sleep(this.devices.size > 3 ? 0 : 2500);
        for (const info of this.found) {
            await sleep(500); // eslint-disable-line no-await-in-loop
            if (search !== this.search)
                return;
            const path = pathOf(info.address);
            if (!this.devices.has(path))
                this.add({...info, RSSI: -50});
            else if (!this.devices.get(path).props.Paired)
                this.set(path, {RSSI: -50});
        }
    }

    // The search ends: also without Settings asking, which is what used to
    // leave it with a stale list.
    endDiscovery() {
        this.search++;
        this.setAdapter({Discovering: false});
        for (const [path, {props}] of this.devices) {
            if (props.RSSI !== undefined) {
                props.RSSI = undefined;
                changed(this.bus, path, 'org.bluez.Device1', {}, ['RSSI']);
            }
        }
    }

    // Asks Settings' agent.
    async ask(method, signature, args) {
        if (!this.agent)
            throw new Error('no agent');
        return (await this.bus.call(this.agent.sender, this.agent.path, 'org.bluez.Agent1', method,
            signature ? new GLib.Variant(signature, args) : null, null, Gio.DBusCallFlags.NONE, 60000, null))
            .deepUnpack();
    }

    async _pair(path, device, invocation) {
        calls.push(['Pair', path]);
        device.cancelled = false;
        try {
            switch (device.pairing) {
            case 'confirm':
                await sleep(400);
                await this.ask('RequestConfirmation', '(ou)', [path, 42907]);
                break;
            case 'pincode':
                await sleep(400);
                calls.push(['PIN', ...await this.ask('RequestPinCode', '(o)', [path])]);
                break;
            case 'keyboard':
                await sleep(400);
                for (let entered = 0; entered <= 6 && !device.cancelled; entered++) {
                    // eslint-disable-next-line no-await-in-loop
                    await this.ask('DisplayPasskey', '(ouq)', [path, 170204, entered]);
                    await sleep(entered === 3 ? 2500 : 200); // eslint-disable-line no-await-in-loop
                }
                break;
            }
        } catch (e) {
            calls.push(['PairRefused', path, e.message]);
            returnError(invocation, 'org.bluez.Error.AuthenticationRejected', 'Authentication Rejected');
            return;
        }
        for (let i = 0; i < 20 && !device.cancelled; i++)
            await sleep(100); // eslint-disable-line no-await-in-loop
        if (device.cancelled) {
            returnError(invocation, 'org.bluez.Error.AuthenticationCanceled', 'Authentication Canceled');
        } else if (device.pairing === 'fail') {
            returnError(invocation, 'org.bluez.Error.AuthenticationFailed', 'Authentication Failed');
        } else {
            this.set(path, {Paired: true});
            invocation.return_value(null);
        }
    }
}

// --- gsd-rfkill ---

const RFKILL = 'org.gnome.SettingsDaemon.Rfkill';
const RFKILL_PATH = '/org/gnome/SettingsDaemon/Rfkill';

class FakeRfkill {
    constructor(bluez) {
        this.bluez = bluez;
        this.props = {
            AirplaneMode: false, HardwareAirplaneMode: false, HasAirplaneMode: true, ShouldShowAirplaneMode: true,
            BluetoothAirplaneMode: false, BluetoothHardwareAirplaneMode: false, BluetoothHasAirplaneMode: true,
        };
    }

    async start() {
        const types = Object.fromEntries(Object.keys(this.props).map(name => [name, 'b']));
        const impl = {};
        for (const name of Object.keys(this.props)) {
            Object.defineProperty(impl, name, {
                get: () => this.props[name],
                set: value => {
                    calls.push(['Rfkill', name, value]);
                    this.set({[name]: value, ...name === 'AirplaneMode' ? {BluetoothAirplaneMode: value} : {}});
                },
            });
        }
        this.exported = Gio.DBusExportedObject.wrapJSObject(
            `<node><interface name="${RFKILL}">${propertiesXml(types, 'readwrite')}</interface></node>`, impl);
        this.exported.export(Gio.DBus.session, RFKILL_PATH);
        await own(Gio.DBus.session, RFKILL);
    }

    set(props) {
        Object.assign(this.props, props);
        changed(Gio.DBus.session, RFKILL_PATH, RFKILL, Object.fromEntries(
            Object.entries(props).map(([name, value]) => [name, new GLib.Variant('b', value)])));
        if (props.BluetoothAirplaneMode !== undefined) {
            sleep(400).then(() => {
                this.bluez.setAdapter({Powered: !this.props.BluetoothAirplaneMode});
                if (this.props.BluetoothAirplaneMode) {
                    for (const [path, device] of this.bluez.devices) {
                        if (device.props.Connected)
                            this.bluez.set(path, {Connected: false});
                    }
                }
            });
        }
    }
}

// --- BudsLink ---

class FakeBudsLink {
    constructor() {
        this.devices = new Map();
    }

    async start() {
        this.manager = Gio.DBusExportedObject.wrapJSObject(`<node>
          <interface name="io.github.maniacx.BudsLink.DeviceManager">
            <method name="HoldService"><arg type="s" direction="in"/></method>
            <method name="ReleaseService"><arg type="s" direction="in"/></method>
            <method name="ServiceVersion"><arg type="s" direction="out"/></method>
            <method name="ListDevices"><arg type="ao" direction="out"/></method>
            <signal name="DeviceAdded"><arg name="device_path" type="o"/></signal>
            <signal name="DeviceRemoved"><arg name="device_path" type="o"/></signal>
          </interface></node>`, {
            HoldService: id => {
                calls.push(['HoldService', id]);
            },
            ReleaseService: id => {
                calls.push(['ReleaseService', id]);
            },
            ServiceVersion: () => '0.0.1',
            ListDevices: () => [...this.devices.keys()],
        });
        this.manager.export(Gio.DBus.session, '/io/github/maniacx/BudsLink');
        await own(Gio.DBus.session, 'io.github.maniacx.BudsLink');
    }

    add(bluezPath, config, state) {
        const path = bluezPath.replace('/org/bluez/', '/io/github/maniacx/BudsLink/Devices/');
        const device = {config, state};
        device.exported = Gio.DBusExportedObject.wrapJSObject(`<node>
          <interface name="io.github.maniacx.BudsLink.Device">
            <property name="Alias" type="s" access="read"/>
            <property name="Config" type="s" access="read"/>
            <property name="State" type="s" access="read"/>
            <method name="UiAction"><arg type="s" direction="in"/><arg type="i" direction="in"/></method>
          </interface></node>`, {
            get Alias() {
                return 'Buds';
            },
            get Config() {
                return JSON.stringify(device.config);
            },
            get State() {
                return JSON.stringify(device.state);
            },
            UiAction: (name, value) => {
                calls.push(['UiAction', name, value]);
                if (name in device.state)
                    this.set(bluezPath, {[name]: value});
            },
        });
        device.exported.export(Gio.DBus.session, path);
        this.devices.set(path, device);
        this.manager.emit_signal('DeviceAdded', new GLib.Variant('(o)', [path]));
    }

    set(bluezPath, state) {
        const device = this.devices.get(bluezPath.replace('/org/bluez/', '/io/github/maniacx/BudsLink/Devices/'));
        Object.assign(device.state, state);
        device.exported.emit_property_changed('State', new GLib.Variant('s', JSON.stringify(device.state)));
        device.exported.flush();
    }
}

// --- obexd ---

class FakeObex {
    async start() {
        this.agent = null;
        this.transfers = 0;
        const manager = Gio.DBusExportedObject.wrapJSObject(`<node>
          <interface name="org.bluez.obex.AgentManager1">
            <method name="RegisterAgent"><arg type="o" direction="in"/></method>
            <method name="UnregisterAgent"><arg type="o" direction="in"/></method>
          </interface></node>`, {
            RegisterAgentAsync: ([path], invocation) => {
                this.agent = {sender: invocation.get_sender(), path};
                calls.push(['ObexRegisterAgent']);
                invocation.return_value(null);
            },
            UnregisterAgent: () => {
                this.agent = null;
                calls.push(['ObexUnregisterAgent']);
            },
        });
        manager.export(Gio.DBus.session, '/org/bluez/obex');
        exports.push(manager);
        await own(Gio.DBus.session, 'org.bluez.obex');
    }

    // A device sends a file; resolves with the path it was written to.
    async send(address, name, contents) {
        const id = this.transfers++;
        const session = `/org/bluez/obex/server/session${id}`;
        const path = `${session}/transfer${id}`;
        const exports = [
            Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.bluez.obex.Session1">
                ${propertiesXml({Source: 's', Destination: 's'})}</interface></node>`,
            {Source: '00:11:22:33:44:55', Destination: address}),
            Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.bluez.obex.Transfer1">
                ${propertiesXml({Name: 's', Session: 'o', Status: 's'})}</interface></node>`,
            {Name: name, Session: session, Status: 'queued'}),
        ];
        exports[0].export(Gio.DBus.session, session);
        exports[1].export(Gio.DBus.session, path);
        try {
            const [file] = (await Gio.DBus.session.call(this.agent.sender, this.agent.path, 'org.bluez.obex.Agent1',
                'AuthorizePush', new GLib.Variant('(o)', [path]), null, Gio.DBusCallFlags.NONE, 60000, null))
                .deepUnpack();
            GLib.file_set_contents(file, contents);
            await sleep(200);
            changed(Gio.DBus.session, path, 'org.bluez.obex.Transfer1', {Status: new GLib.Variant('s', 'complete')});
            calls.push(['Sent', name, file]);
        } catch (e) {
            calls.push(['SendRefused', name, e.message]);
        }
    }
}

// --- what the test asks for ---

Gio._promisify(Gio.DBusConnection.prototype, 'call');

const bluez = new FakeBluez();
const rfkill = new FakeRfkill(bluez);
const budsLink = new FakeBudsLink();
const obex = new FakeObex();

const COMMANDS = {
    calls: () => calls,
    add: info => bluez.add(info),
    found: devices => {
        bluez.found = devices;
    },
    set: (path, props) => bluez.set(path, props),
    pairing: (path, pairing) => {
        bluez.devices.get(path).pairing = pairing;
    },
    remove: path => bluez.remove(path),
    device: path => bluez.devices.get(path)?.props ?? null,
    adapter: () => bluez.adapter,
    endDiscovery: () => bluez.endDiscovery(),
    // A device asks by itself; the answer is in the calls.
    ask: (method, signature, args) => {
        bluez.ask(method, signature, args).then(
            reply => calls.push(['Answer', method, reply]),
            e => calls.push(['Refusal', method, Gio.DBusError.get_remote_error(e)]));
    },
    rfkill: props => rfkill.set(props),
    budsLink: (path, config, state) => budsLink.add(path, config, state),
    budsLinkState: (path, state) => budsLink.set(path, state),
    send: (address, name, contents) => {
        obex.send(address, name, contents).catch(logError);
    },
};

await bluez.start();
await rfkill.start();
await budsLink.start();
await obex.start();

const control = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.turtle.Test">
    <method name="Do"><arg type="s" direction="in"/><arg type="s" direction="out"/></method>
  </interface></node>`, {
    Do: json => {
        const [command, ...args] = JSON.parse(json);
        return JSON.stringify(COMMANDS[command](...args) ?? null);
    },
});
control.export(Gio.DBus.session, '/org/turtle/Test');
await own(Gio.DBus.session, 'org.turtle.Test');

await new GLib.MainLoop(null, false).runAsync();
