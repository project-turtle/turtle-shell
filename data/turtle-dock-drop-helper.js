// turtle-shell: invisible GTK4 drop target for files dragged onto the dock.
//
// gnome-shell (js/ui/dockDrop.js) starts this through Meta.WaylandClient,
// adopts its window into the chrome above the dock and keeps it over the
// dock's icons, mapped only while a drag is in progress. GTK does the real
// Wayland drag and drop; this process only relays it.
//
// Protocol: one JSON object per line.
//   shell -> helper (stdin):
//     {"targets": [[x, y, width, height], ...]}  window-relative rects that
//                                                 accept drops (copy only)
//   helper -> shell (stdout):
//     {"event": "ready"}
//     {"event": "enter" | "motion", "x": X, "y": Y}
//     {"event": "leave"}
//     {"event": "drop", "x": X, "y": Y, "uris": [...]}
// The helper exits when stdin closes (the shell went away).

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

let GioUnix = null;
try {
    GioUnix = (await import('gi://GioUnix')).default;
} catch {}
const UnixInputStream = GioUnix?.InputStream ?? Gio.UnixInputStream;
const UnixOutputStream = GioUnix?.OutputStream ?? Gio.UnixOutputStream;

Gtk.init();

const loop = new GLib.MainLoop(null, false);
const stdout = new UnixOutputStream({fd: 1, close_fd: false});
const stdin = new Gio.DataInputStream({
    base_stream: new UnixInputStream({fd: 0, close_fd: false}),
});

let targets = [];

function send(message) {
    try {
        stdout.write_all(`${JSON.stringify(message)}\n`, null);
        stdout.flush(null);
    } catch {
        loop.quit();
    }
}

function accepts(x, y) {
    return targets.some(([tx, ty, tw, th]) =>
        x >= tx && x < tx + tw && y >= ty && y < ty + th);
}

function readLine() {
    stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
        let line;
        try {
            [line] = stream.read_line_finish_utf8(res);
        } catch {
            line = null;
        }
        if (line === null) {
            loop.quit();
            return;
        }
        try {
            const message = JSON.parse(line);
            if (Array.isArray(message.targets))
                targets = message.targets;
        } catch (e) {
            printerr(`turtle-dock-drop-helper: bad message: ${e.message}`);
        }
        readLine();
    });
}

// Nearly transparent: a window that draws nothing never commits a buffer and
// so never maps. The shell also paints it at opacity 0.
const css = new Gtk.CssProvider();
css.load_from_string(
    'window, window.background { background: rgba(0, 0, 0, 0.01); box-shadow: none; }');
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

const window = new Gtk.Window({
    title: 'turtle-dock-drop',
    decorated: false,
    default_width: 1,
    default_height: 1,
});
const area = new Gtk.Box({hexpand: true, vexpand: true});

// Gdk.FileList covers text/uri-list and the file transfer portal. Copy only:
// a file dropped on an app must never be deleted by its source.
const dropTarget = Gtk.DropTarget.new(Gdk.FileList.$gtype, Gdk.DragAction.COPY);
dropTarget.connect('enter', (_t, x, y) => {
    send({event: 'enter', x, y});
    return accepts(x, y) ? Gdk.DragAction.COPY : 0;
});
dropTarget.connect('motion', (_t, x, y) => {
    send({event: 'motion', x, y});
    return accepts(x, y) ? Gdk.DragAction.COPY : 0;
});
dropTarget.connect('leave', () => send({event: 'leave'}));
dropTarget.connect('drop', (_t, value, x, y) => {
    if (!accepts(x, y)) {
        send({event: 'leave'});
        return false;
    }
    const uris = (value?.get_files() ?? []).map(f => f.get_uri());
    send({event: 'drop', x, y, uris});
    return uris.length > 0;
});
area.add_controller(dropTarget);
window.set_child(area);
window.connect('close-request', () => true); // only the shell ends us

readLine();
window.present();
send({event: 'ready'});
loop.run();
