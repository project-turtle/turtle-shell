// turtle-shell: reads and presses Settings' widgets for the settingsBluetooth
// test, over the accessibility bus (as a screen reader does, so names and
// roles get checked too). A process of its own: the shell can't wait for
// Settings, which waits for the shell to draw it.
//   org.turtle.TestUi /org/turtle/TestUi Do(json [command, ...args]) → json
//
// Run: gjs -m settingsBluetoothUi.js

import Atspi from 'gi://Atspi?version=2.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Atspi.init();

function* walk(node, depth = 0) {
    let n = 0;
    try {
        // (nothing under what isn't on screen)
        if (depth > 0 && !node.get_state_set().contains(Atspi.StateType.SHOWING))
            return;
        yield [node, depth];
        // (nor in the sidebar)
        if (node.get_name() === 'Settings categories')
            return;
        n = node.get_child_count();
    } catch {
        return;
    }
    for (let i = 0; i < n; i++) {
        let child = null;
        try {
            child = node.get_child_at_index(i);
        } catch {}
        if (child)
            yield* walk(child, depth + 1);
    }
}

function settings() {
    const desktop = Atspi.get_desktop(0);
    desktop.clear_cache();
    for (let i = 0; i < desktop.get_child_count(); i++) {
        const app = desktop.get_child_at_index(i);
        if (/settings|control-center/i.test(app?.get_name() ?? ''))
            return app;
    }
    return null;
}

function* showing() {
    const app = settings();
    if (!app)
        return;
    for (let i = 0; i < app.get_child_count(); i++)
        yield* walk(app.get_child_at_index(i), 1);
}

function textOf(node) {
    try {
        const text = node.get_text_iface();
        return text ? Atspi.Text.get_text(text, 0, Atspi.Text.get_character_count(text)) : '';
    } catch {
        return '';
    }
}

function describe(node, depth) {
    const states = node.get_state_set();
    const has = state => states.contains(Atspi.StateType[state]);
    const line = {depth, role: node.get_role_name(), name: node.get_name() ?? '', text: textOf(node)};
    if (has('CHECKED') || has('PRESSED'))
        line.on = true;
    if (!has('SENSITIVE'))
        line.off = true;
    if (has('FOCUSED'))
        line.focused = true;
    return line;
}

function find(role, name) {
    for (const [node] of showing()) {
        if ((role === null || node.get_role_name() === role) && node.get_name() === name)
            return node;
    }
    return null;
}

const COMMANDS = {
    // Everything on screen, in order.
    dump: () => [...showing()].map(([node, depth]) => describe(node, depth))
        .filter(l => l.name || l.text || l.on !== undefined || l.focused),
    apps: () => {
        const desktop = Atspi.get_desktop(0);
        desktop.clear_cache();
        return Array.from({length: desktop.get_child_count()}, (_, i) => desktop.get_child_at_index(i)?.get_name());
    },
    find: (role, name) => !!find(role, name),
    // Its middle, from the window's corner.
    where: (role, name) => {
        const node = find(role, name);
        if (!node)
            return null;
        const {x, y, width, height} = node.get_component_iface().get_extents(Atspi.CoordType.WINDOW);
        return [x + width / 2, y + height / 2, width, height];
    },
    focus: (role, name) => {
        const node = find(role, name);
        return !!node && node.get_component_iface().grab_focus();
    },
};

const control = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.turtle.TestUi">
    <method name="Do"><arg type="s" direction="in"/><arg type="s" direction="out"/></method>
  </interface></node>`, {
    Do: json => {
        const [command, ...args] = JSON.parse(json);
        for (let tries = 0; ; tries++) {
            try {
                return JSON.stringify(COMMANDS[command](...args) ?? null);
            } catch (e) {
                // (something went away meanwhile)
                if (tries === 4)
                    throw e;
            }
        }
    },
});
control.export(Gio.DBus.session, '/org/turtle/TestUi');
Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.turtle.TestUi', Gio.BusNameOwnerFlags.NONE, null, null);

await new GLib.MainLoop(null, false).runAsync();
