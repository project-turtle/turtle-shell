// turtle-shell: checks app indicators (js/ui/turtle/appIndicators.js)
// headless. A separate gjs process plays a tray app: it exports a
// StatusNotifierItem with a com.canonical.dbusmenu menu and registers it with
// the shell's org.kde.StatusNotifierWatcher. The test checks that its icon
// shows in the right side of the top bar before the system menu, that a
// right click opens its menu and clicking an item reaches the app, that a
// double click activates the app, that a Passive status hides the icon, that
// the icons are hidden on the lock screen, and that the icon goes away with
// the app. Run with TURTLE_APP_INDICATORS=1 TURTLE_PANEL=1
// (tests/meson.build). Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter as center, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ITEM_ID = 'turtle-indicator-test';
const ITEM_TITLE = 'Turtle Indicator Test';

// The tray app: commands on stdin ("passive", "active", "quit"), what the
// shell asks of it on stdout ("activate", "clicked:<id>", ...).
const CLIENT = `
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const SNI_XML = \`<node><interface name="org.kde.StatusNotifierItem">
  <property name="Category" type="s" access="read"/>
  <property name="Id" type="s" access="read"/>
  <property name="Title" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="IconName" type="s" access="read"/>
  <property name="Menu" type="o" access="read"/>
  <property name="ItemIsMenu" type="b" access="read"/>
  <method name="Activate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
  <method name="SecondaryActivate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
  <method name="ContextMenu"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
  <method name="Scroll"><arg name="delta" type="i" direction="in"/><arg name="orientation" type="s" direction="in"/></method>
  <signal name="NewStatus"><arg name="status" type="s"/></signal>
</interface></node>\`;

const MENU_XML = \`<node><interface name="com.canonical.dbusmenu">
  <property name="Version" type="u" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="TextDirection" type="s" access="read"/>
  <property name="IconThemePath" type="as" access="read"/>
  <method name="GetLayout">
    <arg type="i" name="parentId" direction="in"/>
    <arg type="i" name="recursionDepth" direction="in"/>
    <arg type="as" name="propertyNames" direction="in"/>
    <arg type="u" name="revision" direction="out"/>
    <arg type="(ia{sv}av)" name="layout" direction="out"/>
  </method>
  <method name="GetGroupProperties">
    <arg type="ai" name="ids" direction="in"/>
    <arg type="as" name="propertyNames" direction="in"/>
    <arg type="a(ia{sv})" name="properties" direction="out"/>
  </method>
  <method name="Event">
    <arg type="i" name="id" direction="in"/>
    <arg type="s" name="eventId" direction="in"/>
    <arg type="v" name="data" direction="in"/>
    <arg type="u" name="timestamp" direction="in"/>
  </method>
  <method name="AboutToShow">
    <arg type="i" name="id" direction="in"/>
    <arg type="b" name="needUpdate" direction="out"/>
  </method>
  <signal name="LayoutUpdated"><arg type="u" name="revision"/><arg type="i" name="parent"/></signal>
  <signal name="ItemsPropertiesUpdated">
    <arg type="a(ia{sv})" name="updatedProps"/>
    <arg type="a(ias)" name="removedProps"/>
  </signal>
</interface></node>\`;

const ITEMS = {
    0: {'children-display': 's:submenu'},
    1: {label: 's:Turtle Item', enabled: 'b:true', visible: 'b:true'},
    2: {type: 's:separator', visible: 'b:true'},
    3: {label: 's:Other Item', enabled: 'b:true', visible: 'b:true'},
};
const props = id => Object.fromEntries(Object.entries(ITEMS[id]).map(([k, v]) => {
    const [type, value] = [v.slice(0, 1), v.slice(2)];
    return [k, type === 'b' ? new GLib.Variant('b', value === 'true') : new GLib.Variant('s', value)];
}));
const node = id => [id, props(id), []];

let status = 'Active';
const say = text => print(text);
const loop = new GLib.MainLoop(null, false);

const item = {
    Category: 'ApplicationStatus',
    Id: '${ITEM_ID}',
    Title: '${ITEM_TITLE}',
    get Status() { return status; },
    IconName: 'dialog-information-symbolic',
    Menu: '/MenuBar',
    ItemIsMenu: false,
    Activate(x, y) { say('activate'); },
    SecondaryActivate(x, y) { say('secondary-activate'); },
    ContextMenu(x, y) { say('context-menu'); },
    Scroll(delta, orientation) { say('scroll'); },
};
const sni = Gio.DBusExportedObject.wrapJSObject(SNI_XML, item);

const menu = {
    Version: 3,
    Status: 'normal',
    TextDirection: 'ltr',
    IconThemePath: [],
    GetLayoutAsync(params, invocation) {
        const root = [0, props(0), [1, 2, 3].map(id =>
            new GLib.Variant('(ia{sv}av)', node(id)))];
        invocation.return_value(new GLib.Variant('(u(ia{sv}av))', [1, root]));
    },
    GetGroupPropertiesAsync([ids], invocation) {
        const all = ids.length ? ids : Object.keys(ITEMS).map(Number);
        invocation.return_value(new GLib.Variant('(a(ia{sv}))',
            [all.filter(id => id in ITEMS).map(id => [id, props(id)])]));
    },
    EventAsync([id, eventId], invocation) {
        say(eventId + ':' + id);
        invocation.return_value(null);
    },
    AboutToShowAsync(params, invocation) {
        invocation.return_value(new GLib.Variant('(b)', [false]));
    },
};
const dbusMenu = Gio.DBusExportedObject.wrapJSObject(MENU_XML, menu);

const bus = Gio.DBus.session;
sni.export(bus, '/StatusNotifierItem');
dbusMenu.export(bus, '/MenuBar');
bus.call('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher',
    'org.kde.StatusNotifierWatcher', 'RegisterStatusNotifierItem',
    new GLib.Variant('(s)', ['/StatusNotifierItem']), null,
    Gio.DBusCallFlags.NONE, -1, null, (_, res) => {
        try {
            bus.call_finish(res);
            say('registered');
        } catch (e) {
            say('register-failed ' + e.message);
            loop.quit();
        }
    });

const stdin = new Gio.DataInputStream({
    base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
});
function readCommand() {
    stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (_, res) => {
        const [line] = stdin.read_line_finish_utf8(res);
        if (line === null || line === 'quit') {
            loop.quit();
            return;
        }
        if (line === 'passive' || line === 'active') {
            status = line === 'passive' ? 'Passive' : 'Active';
            sni.emit_property_changed('Status', new GLib.Variant('s', status));
            sni.emit_signal('NewStatus', new GLib.Variant('(s)', [status]));
        }
        readCommand();
    });
}
readCommand();
loop.run();
`;

const {check, waitFor, settle, screenshot} = createTestHelpers('app indicators test', {
    shotPrefix: 'indicators',
    waitLeisureBeforeShot: true,
});

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async move([x, y], delay = 60) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(delay);
    }

    async press(button, pause = 40) {
        this.pointer.notify_button(GLib.get_monotonic_time(), button,
            Clutter.ButtonState.PRESSED);
        await Scripting.sleep(pause);
        this.pointer.notify_button(GLib.get_monotonic_time(), button,
            Clutter.ButtonState.RELEASED);
    }

    async click(pos, button = Clutter.BUTTON_PRIMARY) {
        await this.move(pos);
        await this.press(button);
        await Scripting.sleep(200);
    }

    async doubleClick(pos) {
        await this.move(pos);
        await this.press(Clutter.BUTTON_PRIMARY);
        await Scripting.sleep(60);
        await this.press(Clutter.BUTTON_PRIMARY);
        await Scripting.sleep(200);
    }
}

class Client {
    constructor(dir) {
        GLib.file_set_contents(`${dir}/indicator-client.js`, CLIENT);
        this.lines = [];
        this.proc = Gio.Subprocess.new(['gjs', '-m', `${dir}/indicator-client.js`],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        this._stdin = this.proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({base_stream: this.proc.get_stdout_pipe()});
        this._read();
    }

    _read() {
        this._stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (_, res) => {
            try {
                const [line] = this._stdout.read_line_finish_utf8(res);
                if (line === null)
                    return;
                console.log(`app indicators test: client says ${line}`);
                this.lines.push(line);
                this._read();
            } catch (e) {
                logError(e, 'app indicators test: reading the client');
            }
        });
    }

    said(line) {
        return this.lines.includes(line);
    }

    send(command) {
        this._stdin.write_all(new TextEncoder().encode(`${command}\n`), null);
        this._stdin.flush(null);
    }
}

const visible = actor => actor.visible && actor.mapped && actor.opacity > 0;

export async function run() {
    /* eslint-disable no-await-in-loop */
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();

    const input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    await input.move([monitor.x + monitor.width / 2, monitor.y + monitor.height / 2], 300);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    const indicators = Main.appIndicators;
    check(indicators, 'app indicators are enabled');
    check(indicators.icons.length === 0, 'no icons before an app registers one');

    const dir = GLib.dir_make_tmp('turtle-indicators-XXXXXX');
    const client = new Client(dir);
    try {
        await waitFor(() => client.said('registered'), 'the app to register its item', 10000);
        await waitFor(() => indicators.icons.length === 1 && indicators.icons[0].visible,
            'its icon to show', 10000);
        const [icon] = indicators.icons;
        await waitFor(() => icon.mapped && icon.width > 0, 'the icon to be laid out');
        await settle(300);

        // In the right side of the top bar, before the system menu.
        const rightBox = Main.panel._rightBox;
        check(icon.container.get_parent() === rightBox, 'the icon is in the right of the top bar');
        const system = Main.panel.statusArea.quickSettings;
        const [iconX] = icon.get_transformed_position();
        const [systemX] = system.get_transformed_position();
        check(iconX + icon.width <= systemX + 1, `the icon is left of the system menu (${iconX} < ${systemX})`);
        check(icon.accessible_name === ITEM_TITLE || icon.accessibleName === ITEM_TITLE,
            `it is named after the item (${icon.accessible_name})`);
        const iconActor = icon.icon;
        await waitFor(() => iconActor?.gicon || iconActor?.icon_name,
            'the icon to load its image');
        await screenshot('icon');

        // A right click opens its menu; clicking an item reaches the app.
        await input.click(center(icon), Clutter.BUTTON_SECONDARY);
        await waitFor(() => icon.menu.isOpen, 'a right click to open the menu');
        const items = icon.menu._getMenuItems().filter(i => i.label?.text);
        const labels = items.map(i => i.label.text);
        check(labels.includes('Turtle Item') && labels.includes('Other Item'),
            `the menu has the app's items (${labels})`);
        await settle(300);
        await screenshot('menu');
        const turtleItem = items.find(i => i.label.text === 'Turtle Item');
        await input.click(center(turtleItem));
        await waitFor(() => client.said('clicked:1'), 'the item click to reach the app');
        await waitFor(() => !icon.menu.isOpen, 'the menu to close');

        // A double click activates the app (a single one opens the menu).
        await input.doubleClick(center(icon));
        await waitFor(() => client.said('activate'), 'a double click to activate the app');
        await Scripting.sleep(600);
        check(!icon.menu.isOpen, 'the double click does not open the menu');

        // Passive items hide.
        client.send('passive');
        await waitFor(() => !icon.visible, 'a passive item to hide');
        client.send('active');
        await waitFor(() => icon.visible, 'an active item to show again');

        // Hidden on the lock screen, with the menu closed.
        icon.menu.open();
        await waitFor(() => icon.menu.isOpen, 'the menu to open');
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            await settle(300);
            check(!visible(icon.container) && !icon.container.visible,
                'the icon is hidden on the lock screen');
            check(!icon.menu.isOpen, 'its menu closes on the lock screen');
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
        }
        await settle(300);
        check(icon.container.visible && icon.visible, 'the icon is back after unlocking');

        // The icon goes away with the app.
        client.send('quit');
        await waitFor(() => indicators.icons.length === 0, 'the icon to go away with the app', 10000);
        await screenshot('gone');
    } finally {
        client.proc.force_exit();
        GLib.unlink(`${dir}/indicator-client.js`);
        GLib.rmdir(dir);
    }
    console.log('app indicators test: all checks passed');
}
