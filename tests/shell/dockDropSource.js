// turtle-shell: GTK4 drag source for tests/shell/dockDrop.js. Run with
// GDK_BACKEND=wayland or x11. Drags ARGV[0] as a file (copy or move) and
// reports to stdout, one line per event.

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

Gtk.init();

const path = ARGV[0];
const say = message => {
    print(`SRC ${message}`);
};

const loop = new GLib.MainLoop(null, false);
const window = new Gtk.Window({
    title: 'turtle-dock-drop-source',
    default_width: 300,
    default_height: 200,
});
const label = new Gtk.Label({label: 'drag me', hexpand: true, vexpand: true});

const source = new Gtk.DragSource({
    actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE,
});
source.connect('prepare', () => {
    // A GValue typed G_TYPE_FILE: GJS would type a bare Gio.File as
    // GLocalFile, which has no serializers.
    const value = new GObject.Value();
    value.init(Gio.File.$gtype);
    value.set_object(Gio.File.new_for_path(path));
    return Gdk.ContentProvider.new_for_value(value);
});
source.connect('drag-begin', () => say('drag-begin'));
source.connect('drag-cancel', (_s, _drag, reason) => {
    say(`drag-cancel reason=${reason}`);
    return false;
});
source.connect('drag-end', (_s, drag, deleteData) =>
    say(`drag-end delete=${deleteData} action=${drag.get_selected_action()}`));
label.add_controller(source);
window.set_child(label);
window.connect('close-request', () => {
    loop.quit();
    return false;
});
window.present();
say('ready');
loop.run();
