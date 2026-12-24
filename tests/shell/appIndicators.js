// turtle-shell: checks app indicators (js/ui/turtle/appIndicators.js)
// headless. A separate gjs process plays a tray app: it exports a
// StatusNotifierItem with a com.canonical.dbusmenu menu and registers it with
// the shell's org.kde.StatusNotifierWatcher. The test checks that its icon
// shows in the right side of the top bar before the system menu, that a
// right click opens its menu and clicking an item reaches the app, that a
// double click activates the app, that a Passive status hides the icon, that
// the icons are hidden on the lock screen, and that the icon goes away with
// the app. A second tray app sends its icon as raw pixels only (IconPixmap,
// like Sunshine or Trayscale); both icons get the clear bar's round shadow
// (js/ui/turtle/trayIconShadow.js) instead of St's icon-shadow. Run with TURTLE_APP_INDICATORS=1 TURTLE_PANEL=1
// (tests/meson.build). Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter as center, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ITEM_ID = 'turtle-indicator-test';
const ITEM_TITLE = 'Turtle Indicator Test';
const PIXMAP_TITLE = 'Turtle Pixmap Indicator Test';

// The tray app: commands on stdin ("passive", "active", "quit"), what the
// shell asks of it on stdout ("activate", "clicked:<id>", ...).
const CLIENT = `
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import System from 'system';

const SNI_XML = \`<node><interface name="org.kde.StatusNotifierItem">
  <property name="Category" type="s" access="read"/>
  <property name="Id" type="s" access="read"/>
  <property name="Title" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="IconName" type="s" access="read"/>
  <property name="IconPixmap" type="a(iiay)" access="read"/>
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

// "pixmap": an item with only an IconPixmap (a white ring), no IconName.
// "broken": some sizes of its icon have fewer pixels than they say, and its menu holds
// itself (twice: directly, and through another submenu).
const broken = System.programArgs[0] === 'broken';
const pixmapOnly = broken || System.programArgs[0] === 'pixmap';
function ring(size) {
    const data = new Uint8Array(size * size * 4); // ARGB, network byte order
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
            if (r <= size / 2 - 1 && r >= size / 2 - 4)
                data.set([255, 255, 255, 255], (y * size + x) * 4);
        }
    }
    return [size, size, data];
}

let status = 'Active';
const say = text => print(text);
const loop = new GLib.MainLoop(null, false);

const item = {
    Category: 'ApplicationStatus',
    Id: pixmapOnly ? '${ITEM_ID}-pixmap' : '${ITEM_ID}',
    Title: pixmapOnly ? '${PIXMAP_TITLE}' : '${ITEM_TITLE}',
    get Status() { return status; },
    IconName: pixmapOnly ? '' : 'dialog-information-symbolic',
    get IconPixmap() {
        if (broken)
            return [ring(8), [4096, 4096, new Uint8Array(16)], [-32, -32, new Uint8Array(4096)]];
        return pixmapOnly ? [ring(16), ring(32)] : [];
    },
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
        const v = n => new GLib.Variant('(ia{sv}av)', n);
        const root = [0, props(0), [1, 2, 3].map(id => v(node(id)))];
        if (broken) {
            const sub = (id, children) => v([id, props(0), children]);
            root[2].push(sub(0, []), sub(5, [sub(5, []), sub(6, [])]), sub(6, [sub(5, [])]));
        }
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
    constructor(dir, ...args) {
        GLib.file_set_contents(`${dir}/indicator-client.js`, CLIENT);
        this.lines = [];
        this.proc = Gio.Subprocess.new(['gjs', '-m', `${dir}/indicator-client.js`, ...args],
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

const boxCenter = actor => {
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return [x + w / 2, y + h / 2];
};

// The round shadow behind a tray icon: there, the size the theme gives it,
// centered on the icon, taking no room, and the icon's own icon-shadow off.
function checkShadow(icon, what) {
    const iconActor = icon.icon;
    const wrapper = iconActor.get_parent();
    check(wrapper?.has_style_class_name('turtle-tray-icon'),
        `${what}: the icon is wrapped for its shadow`);
    const shadow = wrapper.get_children().find(
        c => c.has_style_class_name('turtle-tray-icon-shadow'));
    check(shadow && visible(shadow), `${what}: its shadow shows`);
    check(wrapper.get_child_at_index(0) === shadow, `${what}: the shadow is below the icon`);

    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
    const [w, h] = shadow.get_size();
    check(Math.abs(w - 28 * scaleFactor) < 1 && Math.abs(h - 28 * scaleFactor) < 1,
        `${what}: the shadow is 28px (${w}×${h})`);
    check(w > iconActor.width, `${what}: the shadow is wider than the icon (${w} > ${iconActor.width})`);
    const [sx, sy] = boxCenter(shadow);
    const [ix, iy] = boxCenter(iconActor);
    check(Math.abs(sx - ix) <= 1 && Math.abs(sy - iy) <= 1,
        `${what}: the shadow is centered on the icon (${sx},${sy} vs ${ix},${iy})`);
    check(Math.abs(wrapper.width - iconActor.width) < 1,
        `${what}: the shadow takes no room (${wrapper.width} vs ${iconActor.width})`);

    const clear = Main.panel.has_style_class_name('turtle-clear');
    check(clear, 'the top bar is clear');
    const [type] = shadow.get_theme_node().get_background_gradient();
    check(type === St.GradientType.RADIAL, `${what}: the shadow is a radial gradient (${type})`);
    check(!iconActor.get_theme_node().get_shadow('icon-shadow'),
        `${what}: the icon has no icon-shadow of its own`);
}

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
    const pixmapClient = new Client(dir, 'pixmap');
    let brokenClient = null;
    try {
        await waitFor(() => client.said('registered') && pixmapClient.said('registered'),
            'the apps to register their items', 10000);
        await waitFor(() => indicators.icons.length === 2 && indicators.icons.every(i => i.visible),
            'their icons to show', 10000);
        const named = i => i.accessible_name || i.accessibleName;
        const icon = indicators.icons.find(i => named(i) === ITEM_TITLE);
        const pixmapIcon = indicators.icons.find(i => named(i) === PIXMAP_TITLE);
        check(icon && pixmapIcon, `the icons are named after their items (${indicators.icons.map(named)})`);
        await waitFor(() => [icon, pixmapIcon].every(i => i.mapped && i.width > 0),
            'the icons to be laid out');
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
        // The raw pixels are drawn as the icon's own content (no gicon).
        await waitFor(() => pixmapIcon.icon?.content, 'the pixmap icon to load its image');
        check(!pixmapIcon.icon.gicon, 'the pixmap icon has no gicon');
        await settle(300);
        checkShadow(icon, 'named icon');
        checkShadow(pixmapIcon, 'pixmap icon');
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
        await waitFor(() => indicators.icons.length === 1, 'the icon to go away with the app', 10000);
        let shadowGone = false;
        pixmapIcon.icon.get_parent().connect('destroy', () => (shadowGone = true));
        pixmapClient.send('quit');
        await waitFor(() => indicators.icons.length === 0, 'the pixmap icon to go away with its app', 10000);
        await waitFor(() => shadowGone, 'its shadow to go with it');
        await screenshot('gone');

        // A broken app can't hang or crash the shell.
        brokenClient = new Client(dir, 'broken');
        await waitFor(() => brokenClient.said('registered'), 'the broken app to register', 10000);
        await waitFor(() => indicators.icons.length === 1, 'the broken app\'s icon', 10000);
        await settle(1000);
        const [brokenIcon] = indicators.icons;
        check(brokenIcon.is_mapped(), 'an icon size without all its pixels is passed over');
        brokenIcon.menu.open();
        await waitFor(() => brokenIcon.menu.isOpen, 'its menu to open');
        const count = menu => menu._getMenuItems().reduce((n, i) => n + 1 + (i.menu ? count(i.menu) : 0), 0);
        check(count(brokenIcon.menu) < 12, `a menu that holds itself ends (${count(brokenIcon.menu)} items)`);
        await screenshot('broken-app');
        brokenIcon.menu.close();
        brokenClient.send('quit');
        await waitFor(() => indicators.icons.length === 0, 'the broken app to go', 10000);
    } finally {
        brokenClient?.proc.force_exit();
        client.proc.force_exit();
        pixmapClient.proc.force_exit();
        GLib.unlink(`${dir}/indicator-client.js`);
        GLib.rmdir(dir);
    }
    console.log('app indicators test: all checks passed');
}
