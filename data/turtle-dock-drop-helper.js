// turtle-shell: GTK4 helper for the dock. It has two windows:
//  - "turtle-dock-drop": an invisible drop target for files dragged onto the
//    dock (js/ui/dockDrop.js);
//  - "turtle-dock-popup": the popup of a pinned folder's files, a grid or a
//    list (js/ui/dockFolders.js), created when the shell asks for it.
//
// gnome-shell starts this through Meta.WaylandClient, adopts both windows
// into the chrome (it tells them apart by title) and decides where they go
// and when they show. GTK does the real Wayland drag and drop; copies and
// moves go through Files (org.gnome.Nautilus.FileOperations2) for progress,
// conflict handling and undo.
//
// Protocol: one JSON object per line.
//   shell -> helper (stdin):
//     {"targets": [{"x", "y", "width", "height", "kind", "uri"?}, ...]}
//         rects in the drop window. kind is "app" (the shell opens the files
//         with it; copy only), "folder" (copy or move into uri, like Files),
//         "trash" (move them to the trash) or "pin" (the shell pins the
//         dropped folders)
//     {"popupInit": true}               create the popup window
//     {"popup": {"serial", "uri", "name", "maxWidth", "maxHeight",
//                "sort", "limit", "view"}}   show a folder: its `limit`
//         newest files (0: all), sorted "newest" or "alphabetical", as a
//         "grid" or a "list" (newest: the newest at the bottom). Sent again
//         with a new serial when the options change while it is open.
//     {"popupClosed": true}             the shell hid the popup
//     {"popupStyle": {"background", "border"}}   the popup's background (a
//         CSS color) and border (e.g. "1px solid rgba(...)", or "none");
//         with blur the shell blurs what is behind the popup
//   helper -> shell (stdout):
//     {"event": "ready"}
//     {"event": "enter" | "motion", "x", "y", "dirs"}  dirs: the drag has folders
//     {"event": "leave"}
//     {"event": "drop", "x", "y", "kind", "uris", "uri"?, "action"?}
//     {"event": "popup-size", "serial", "uri", "width", "height", "view",
//      "count", "names"}
//         the size the shell should give the popup window. count: the items
//         shown; names: the first ones, in the order shown; metrics: the
//         measured header, cell, row and frame padding sizes (logs, tests)
//     {"event": "popup-painted", "serial", "width", "height", "view",
//      "scroll": {"value", "upper", "pageSize"}}
//         the popup window has committed a frame of that request's folder
//         at that size; the shell shows it only then, so it never shows the
//         previous folder or size (see FolderPopup._afterPaint()). scroll:
//         the view's vertical adjustment, for tests
//     {"event": "popup-open", "uri"}    a file or folder was activated
//     {"event": "popup-close", "reason": "escape" | "focus"}
//     {"event": "popup-drop", "uris", "action"}  files dropped into the popup
//     {"event": "file-op", "action", "count", "dest", "ok", "error"?}
// The helper exits when stdin closes (the shell went away).

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

let GioUnix = null;
try {
    GioUnix = (await import('gi://GioUnix')).default;
} catch {}
const UnixInputStream = GioUnix?.InputStream ?? Gio.UnixInputStream;
const UnixOutputStream = GioUnix?.OutputStream ?? Gio.UnixOutputStream;

// Thumbnails are optional.
let GnomeDesktop = null;
try {
    GnomeDesktop = (await import('gi://GnomeDesktop?version=4.0')).default;
} catch {}

const {COPY, MOVE} = Gdk.DragAction;

Gtk.init();

const loop = new GLib.MainLoop(null, false);
const stdout = new UnixOutputStream({fd: 1, close_fd: false});
const stdin = new Gio.DataInputStream({
    base_stream: new UnixInputStream({fd: 0, close_fd: false}),
});

function send(message) {
    try {
        stdout.write_all(`${JSON.stringify(message)}\n`, null);
        stdout.flush(null);
    } catch {
        loop.quit();
    }
}

function warn(message) {
    printerr(`turtle-dock-drop-helper: ${message}`);
}

// ---- Files --------------------------------------------------------------

const typeCache = new Map(); // uri -> Gio.FileType, for the current drag

function isDir(file) {
    const uri = file.get_uri();
    let type = typeCache.get(uri);
    if (type === undefined) {
        type = file.query_file_type(Gio.FileQueryInfoFlags.NONE, null);
        typeCache.set(uri, type);
    }
    return type === Gio.FileType.DIRECTORY;
}

function filesystemOf(file) {
    try {
        return file.query_info('id::filesystem', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_string('id::filesystem');
    } catch {
        return null;
    }
}

// What dropping files into dest does, like Files: nothing if they are all
// there already (or dest is inside one of them), a move on the same
// filesystem and a copy otherwise. Shift/Ctrl override it (the compositor
// picks the final action).
function folderAction(files, dest) {
    if (!files?.length)
        return 0;
    if (files.every(f => f.get_parent()?.equal(dest)))
        return 0;
    if (files.some(f => f.equal(dest) || dest.has_prefix(f)))
        return 0;
    const fs = filesystemOf(dest);
    return fs && files.every(f => filesystemOf(f) === fs) ? MOVE : COPY;
}

function fileOp(action, files, dest) {
    const uris = files.map(f => f.get_uri());
    const destUri = dest.get_uri();
    const report = (ok, error) => send({
        event: 'file-op', action, count: uris.length, dest: destUri, ok,
        ...error ? {error} : {},
    });

    Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
        'org.gnome.Nautilus.FileOperations2', action === 'move' ? 'MoveURIs' : 'CopyURIs',
        new GLib.Variant('(assa{sv})', [uris, destUri, {}]),
        null, Gio.DBusCallFlags.NONE, GLib.MAXINT32, null,
        (conn, res) => {
            try {
                conn.call_finish(res);
                report(true);
            } catch (e) {
                // Only fall back when Files isn't there at all: after any
                // other error it may have done part of the work.
                if (e.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN) ||
                    e.matches(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER))
                    fallbackFileOp(action, files, dest, report);
                else
                    report(false, e.message);
            }
        });
}

// Moves files to the trash, through Files (progress, undo) if it is there.
function trashFiles(files) {
    const uris = files.map(f => f.get_uri());
    const report = (ok, error) => send({
        event: 'file-op', action: 'trash', count: uris.length, dest: 'trash:///', ok,
        ...error ? {error} : {},
    });

    Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
        'org.gnome.Nautilus.FileOperations2', 'TrashURIs',
        new GLib.Variant('(asa{sv})', [uris, {}]),
        null, Gio.DBusCallFlags.NONE, GLib.MAXINT32, null,
        (conn, res) => {
            try {
                conn.call_finish(res);
                report(true);
            } catch (e) {
                if (!e.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN) &&
                    !e.matches(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER)) {
                    report(false, e.message);
                    return;
                }
                // Without Files: plain GIO, no undo.
                let pending = files.length;
                let error = null;
                for (const file of files) {
                    file.trash_async(GLib.PRIORITY_DEFAULT, null, (f, r) => {
                        try {
                            f.trash_finish(r);
                        } catch (err) {
                            error ??= err.message;
                        }
                        if (--pending === 0)
                            report(!error, error);
                    });
                }
            }
        });
}

// Without Files: plain GIO, no progress, no undo, no folder copies.
function fallbackFileOp(action, files, dest, report) {
    let pending = files.length;
    let error = null;
    const done = e => {
        if (e)
            error ??= e.message;
        if (--pending === 0)
            report(!error, error);
    };
    for (const file of files) {
        const target = dest.get_child(file.get_basename());
        const finish = method => (f, res) => {
            try {
                f[method](res);
                done(null);
            } catch (e) {
                done(e);
            }
        };
        if (action === 'move') {
            file.move_async(target, Gio.FileCopyFlags.NONE, GLib.PRIORITY_DEFAULT,
                null, null, finish('move_finish'));
        } else if (isDir(file)) {
            done(new Error(`copying folders needs Files (${file.get_basename()})`));
        } else {
            file.copy_async(target, Gio.FileCopyFlags.NONE, GLib.PRIORITY_DEFAULT,
                null, null, finish('copy_finish'));
        }
    }
}

// The files of the drag over a drop target, read once per drag; GTK's
// preload doesn't fill in its value here. onLoaded runs when they arrive.
class DragFiles {
    constructor(target, onLoaded) {
        this._target = target;
        this._onLoaded = onLoaded;
        this._drop = null;
        this.files = null;
    }

    // The files, or null until they are read.
    update() {
        const drop = this._target.get_current_drop();
        if (drop === this._drop)
            return this.files;
        this._drop = drop;
        this.files = null;
        drop?.read_value_async(Gdk.FileList.$gtype, GLib.PRIORITY_DEFAULT, null, (d, res) => {
            let files = null;
            try {
                files = d.read_value_finish(res)?.get_files?.() ?? null;
            } catch (e) {
                warn(`reading the dragged files failed: ${e.message}`);
            }
            if (this._drop !== d)
                return;
            this.files = files;
            this._onLoaded?.();
        });
        return null;
    }

    clear() {
        this._drop = null;
        this.files = null;
    }
}

function chosenAction(target) {
    const actions = target.get_current_drop()?.get_actions() ?? 0;
    return actions & MOVE ? 'move' : 'copy';
}

// ---- Theme --------------------------------------------------------------

const css = new Gtk.CssProvider();
// The drop window is nearly transparent: a window that draws nothing never
// commits a buffer and so never maps. The shell also paints it at opacity 0.
// The popup matches the dock (always dark).
css.load_from_string(`
window.turtle-drop, window.turtle-drop.background {
    background: rgba(0, 0, 0, 0.01);
    box-shadow: none;
}
window.turtle-popup, window.turtle-popup.background {
    background: transparent;
    box-shadow: none;
}
.turtle-popup-frame {
    background-color: rgba(48, 48, 52, 0.97);
    color: white;
    border-radius: 24px;
    padding: 12px;
}
.turtle-popup-frame.drop-hover {
    background-color: rgba(62, 62, 68, 0.97);
}
.turtle-popup-header {
    padding: 0 6px 8px 10px;
    min-height: 32px;
}
.turtle-popup-title {
    font-weight: bold;
}
.turtle-popup-message {
    color: alpha(white, 0.7);
}
.turtle-popup-frame gridview,
.turtle-popup-frame listview,
.turtle-popup-frame scrolledwindow {
    background: transparent;
    padding: 0;
    margin: 0;
    border: none;
}
/* The cells and rows have no padding of their own: their contents do, so
   measuring a prototype measures a whole cell (FolderPopup._measure()). */
.turtle-popup-frame gridview > child {
    padding: 0;
    margin: 0;
    border-radius: 14px;
    background: transparent;
}
.turtle-popup-item {
    padding: 4px;
}
.turtle-popup-frame gridview > child:hover,
.turtle-popup-frame gridview > child:focus-visible {
    background-color: alpha(white, 0.1);
}
.turtle-popup-frame gridview > child:selected {
    background-color: alpha(white, 0.16);
}
.turtle-popup-item label {
    font-size: 0.9em;
}
.turtle-popup-frame listview > row {
    padding: 0;
    margin: 0;
    min-height: 0;
    border: none;
    border-radius: 10px;
    background: transparent;
}
.turtle-popup-row {
    padding: 4px 8px;
}
.turtle-popup-frame listview > row:hover,
.turtle-popup-frame listview > row:focus-visible {
    background-color: alpha(white, 0.1);
}
.turtle-popup-frame listview > row:selected {
    background-color: alpha(white, 0.16);
}
`);
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

// The background the shell asks for (popupStyle), over the default above.
const styleCss = new Gtk.CssProvider();
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), styleCss,
    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION + 1);

const CSS_COLOR = '(rgba?\\([0-9., ]+\\)|#[0-9a-fA-F]{3,8})';

function setPopupStyle({background, border = 'none'}) {
    // Only plain colors (rgb()/rgba()/#hex) and solid borders from the shell.
    const borderMatch = typeof border === 'string' &&
        new RegExp(`^(?:none|([0-9]+)px solid (${CSS_COLOR}))$`).exec(border);
    if (typeof background !== 'string' || !new RegExp(`^${CSS_COLOR}$`).test(background) ||
        !borderMatch)
        return;
    // Drawn inside the frame: a real border would make it larger than the
    // window sized for it (popup metrics above).
    const [, width, color] = borderMatch;
    const shadow = width ? `inset 0 0 0 ${width}px ${color}` : 'none';
    styleCss.load_from_string(`
.turtle-popup-frame { background-color: ${background}; box-shadow: ${shadow}; }
.turtle-popup-frame.drop-hover { background-color: shade(${background}, 1.25); }
`);
}

// Dark scrollbars and buttons, like the dock.
try {
    const settings = Gtk.Settings.get_default();
    if (Gtk.InterfaceColorScheme && 'gtk_interface_color_scheme' in settings)
        settings.gtk_interface_color_scheme = Gtk.InterfaceColorScheme.DARK;
    else
        settings.gtk_application_prefer_dark_theme = true;
} catch (e) {
    warn(`no dark theme: ${e.message}`);
}

// ---- Drop window ----------------------------------------------------------

let targets = [];

function targetAt(x, y) {
    return targets.find(t =>
        x >= t.x && x < t.x + t.width && y >= t.y && y < t.y + t.height) ?? null;
}

// The action a drop at (x, y) would get, and the actions offered for it.
// Dropping on an app is copy only: a file opened by an app must never be
// deleted by its source.
function dropActions(target, files) {
    switch (target?.kind) {
    case 'app':
        return [COPY, COPY];
    case 'pin':
        return files?.some(isDir) ? [COPY, COPY] : [0, COPY];
    case 'trash':
        // Not what is in the trash already.
        return files?.length && !files.some(f => f.get_uri_scheme() === 'trash')
            ? [MOVE, MOVE] : [0, MOVE];
    case 'folder': {
        const action = folderAction(files, Gio.File.new_for_uri(target.uri));
        return [action, COPY | MOVE];
    }
    default:
        return [0, COPY];
    }
}

const dropWindow = new Gtk.Window({
    title: 'turtle-dock-drop',
    decorated: false,
    default_width: 1,
    default_height: 1,
    css_classes: ['turtle-drop'],
});
const dropArea = new Gtk.Box({hexpand: true, vexpand: true});

// Gdk.FileList covers text/uri-list and the file transfer portal. The files
// are read on enter, so hovering knows whether the drag has folders and
// where they live.
const dropTarget = Gtk.DropTarget.new(Gdk.FileList.$gtype, COPY | MOVE);
let lastPosition = null;
// Once read, tell the shell about folders (for the pin slot) right away.
const dragFiles = new DragFiles(dropTarget, () => {
    if (lastPosition && dragFiles.files?.some(isDir)) {
        send({event: 'motion', x: lastPosition[0], y: lastPosition[1], dirs: true});
    }
});

function onDropMotion(event, x, y) {
    lastPosition = [x, y];
    const files = dragFiles.update();
    send({event, x, y, dirs: !!files?.some(isDir)});
    const [action, actions] = dropActions(targetAt(x, y), files);
    // Read when GTK answers the compositor, right after this handler.
    dropTarget.actions = actions;
    return action;
}

dropTarget.connect('enter', (_t, x, y) => onDropMotion('enter', x, y));
dropTarget.connect('motion', (_t, x, y) => onDropMotion('motion', x, y));
dropTarget.connect('leave', () => {
    lastPosition = null;
    dragFiles.clear();
    typeCache.clear();
    send({event: 'leave'});
});
dropTarget.connect('drop', (_t, value, x, y) => {
    const files = value?.get_files() ?? [];
    const target = targetAt(x, y);
    const [action] = dropActions(target, files);
    if (!target || !action || files.length === 0) {
        send({event: 'leave'});
        return false;
    }

    const uris = files.map(f => f.get_uri());
    switch (target.kind) {
    case 'app':
        send({event: 'drop', x, y, kind: 'app', uris});
        break;
    case 'pin':
        send({event: 'drop', x, y, kind: 'pin',
            uris: files.filter(isDir).map(f => f.get_uri())});
        break;
    case 'trash':
        trashFiles(files);
        send({event: 'drop', x, y, kind: 'trash', uris});
        break;
    case 'folder': {
        const chosen = chosenAction(dropTarget);
        fileOp(chosen, files, Gio.File.new_for_uri(target.uri));
        send({event: 'drop', x, y, kind: 'folder', uris, uri: target.uri, action: chosen});
        break;
    }
    }
    typeCache.clear();
    return true;
});
dropArea.add_controller(dropTarget);
dropWindow.set_child(dropArea);
dropWindow.connect('close-request', () => true); // only the shell ends us

// ---- Folder popup ---------------------------------------------------------

// Sizes the popup is made of. The heights that depend on fonts and the
// theme (the header, a cell with a two-line name, a list row) and the
// frame's padding are measured (FolderPopup._measure()), so the window is
// exactly as tall as its rows: no stray pixel of scrolling.
const ITEM_WIDTH = 104; // a grid cell (its size request includes its padding)
const ITEM_MIN_HEIGHT = 112; // likewise
const ICON_SIZE = 64;
const LIST_ICON_SIZE = 32;
const LIST_WIDTH = 320; // the list, without the frame's padding
const MIN_COLUMNS = 3;
const MAX_COLUMNS = 6;
const MAX_ROWS = 4; // of the grid; the list is at most as tall
const MAX_THUMBNAILERS = 2;
const UNLIMITED = 0xffffffff; // a SliceListModel size that takes everything
// A name long enough to wrap to two lines (measuring a grid cell).
const TWO_LINE_NAME = 'W'.repeat(64);

const ATTRIBUTES = [
    'standard::name', 'standard::display-name', 'standard::icon',
    'standard::content-type', 'standard::is-hidden', 'standard::is-backup',
    'standard::type', 'time::modified', 'time::modified-usec',
    'time::changed', 'time::changed-usec',
    'thumbnail::path', 'thumbnail::failed', 'thumbnail::is-valid',
].join(',');

function fileOf(info) {
    return info.get_attribute_object('standard::file');
}

// Newest first: by the later of the modification time and the inode change
// time, which is when a file was moved or copied into the folder.
function recency(info) {
    const time = name => info.get_attribute_uint64(`time::${name}`) * 1e6 +
        info.get_attribute_uint32(`time::${name}-usec`);
    return Math.max(time('modified'), time('changed'));
}

let collator = null;
try {
    collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
} catch {}

// By name, like Files: "file2" before "file10", case aside.
function compareNames(a, b) {
    const x = a.get_display_name(), y = b.get_display_name();
    return (collator ? collator.compare(x, y) : x.localeCompare(y)) || (x < y ? -1 : x > y ? 1 : 0);
}

function ordering(d) {
    if (d === 0)
        return Gtk.Ordering.EQUAL;
    return d < 0 ? Gtk.Ordering.SMALLER : Gtk.Ordering.LARGER;
}

const newestFirst = Gtk.CustomSorter.new((a, b) =>
    ordering(recency(b) - recency(a) || compareNames(a, b)));
const oldestFirst = Gtk.CustomSorter.new((a, b) =>
    ordering(recency(a) - recency(b) || compareNames(b, a)));
const byName = Gtk.CustomSorter.new((a, b) => ordering(compareNames(a, b)));

class Thumbnailer {
    constructor() {
        this._factory = null;
        try {
            this._factory = GnomeDesktop?.DesktopThumbnailFactory.new(
                GnomeDesktop.DesktopThumbnailSize.LARGE) ?? null;
        } catch (e) {
            warn(`no thumbnails: ${e.message}`);
        }
        this._paths = new Map(); // key -> path
        this._queue = [];
        this._waiting = new Map(); // key -> [callback]
        this._running = 0;
    }

    // Calls back with a thumbnail path for the file, if one can be made.
    request(info, callback) {
        if (!this._factory || info.get_attribute_boolean('thumbnail::failed'))
            return;
        const file = fileOf(info);
        const uri = file?.get_uri();
        const contentType = info.get_content_type();
        const mtime = info.get_attribute_uint64('time::modified');
        const mime = contentType ? Gio.content_type_get_mime_type(contentType) : null;
        if (!uri || !mime)
            return;

        const key = `${uri} ${mtime}`;
        const path = this._paths.get(key);
        if (path) {
            callback(path);
            return;
        }
        const waiting = this._waiting.get(key);
        if (waiting) {
            waiting.push(callback);
            return;
        }
        if (!this._factory.can_thumbnail(uri, mime, mtime) ||
            this._factory.has_valid_failed_thumbnail(uri, mtime))
            return;

        this._waiting.set(key, [callback]);
        this._queue.push({key, uri, mime, mtime});
        this._next();
    }

    _next() {
        if (this._running >= MAX_THUMBNAILERS || this._queue.length === 0)
            return;
        const job = this._queue.shift();
        this._running++;
        const done = path => {
            this._running--;
            const callbacks = this._waiting.get(job.key) ?? [];
            this._waiting.delete(job.key);
            if (path) {
                this._paths.set(job.key, path);
                callbacks.forEach(cb => cb(path));
            }
            this._next();
        };
        const factory = this._factory;
        factory.generate_thumbnail_async(job.uri, job.mime, null, (_f, res) => {
            let pixbuf;
            try {
                pixbuf = factory.generate_thumbnail_finish(res);
            } catch {
                factory.create_failed_thumbnail_async(job.uri, job.mtime, null,
                    (_f2, r) => {
                        try {
                            factory.create_failed_thumbnail_finish(r);
                        } catch {}
                    });
                done(null);
                return;
            }
            factory.save_thumbnail_async(pixbuf, job.uri, job.mtime, null, (_f2, r) => {
                try {
                    factory.save_thumbnail_finish(r);
                } catch {
                    done(null);
                    return;
                }
                done(factory.lookup(job.uri, job.mtime));
            });
        });
    }
}

// The options of a popup request (see the protocol at the top).
function requestOptions({sort, limit, view}) {
    return {
        sort: sort === 'alphabetical' ? 'alphabetical' : 'newest',
        limit: Number.isInteger(limit) && limit > 0 ? limit : 0,
        view: view === 'list' ? 'list' : 'grid',
    };
}

class FolderPopup {
    constructor() {
        this._open = false;
        this._wasActive = false;
        this._request = null;
        this._paint = null; // {serial, width, height, state} until reported
        this._thumbnailer = new Thumbnailer();

        this.window = new Gtk.Window({
            title: 'turtle-dock-popup',
            decorated: false,
            default_width: 336,
            default_height: 176,
            css_classes: ['turtle-popup'],
        });
        this.window.connect('close-request', () => true);

        this._frame = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            css_classes: ['turtle-popup-frame'],
        });

        this._header = new Gtk.Box({css_classes: ['turtle-popup-header']});
        this._title = new Gtk.Label({
            xalign: 0,
            hexpand: true,
            ellipsize: 3, // Pango.EllipsizeMode.END
            css_classes: ['turtle-popup-title'],
        });
        const openButton = new Gtk.Button({
            label: 'Open in Files',
            css_classes: ['flat', 'turtle-popup-open'],
            valign: Gtk.Align.CENTER,
        });
        openButton.connect('clicked', () => {
            if (this._request)
                send({event: 'popup-open', uri: this._request.uri});
        });
        this._header.append(this._title);
        this._header.append(openButton);
        this._frame.append(this._header);

        // The folder's files, filtered, then its `limit` newest ones
        // (slice), then in the order shown (sorted: by name, oldest first
        // for a list, or as they are).
        this._dirList = new Gtk.DirectoryList({attributes: ATTRIBUTES, monitored: true});
        const filter = Gtk.CustomFilter.new(info =>
            !info.get_is_hidden() && !info.get_is_backup());
        const filtered = new Gtk.FilterListModel({model: this._dirList, filter});
        const recent = new Gtk.SortListModel({model: filtered, sorter: newestFirst});
        this._slice = new Gtk.SliceListModel({model: recent, offset: 0, size: UNLIMITED});
        this._model = new Gtk.SortListModel({model: this._slice, sorter: null});
        this._model.connect('items-changed', () => this._syncMessage());
        this._dirList.connect('notify::loading', () => this._onLoaded());
        this._dirList.connect('notify::error', () => this._syncMessage());
        this._selection = new Gtk.SingleSelection({
            model: this._model,
            autoselect: false,
            can_unselect: true,
        });

        const gridFactory = new Gtk.SignalListItemFactory();
        gridFactory.connect('setup', (_f, item) => (item.child = this._makeItem(false)));
        gridFactory.connect('bind', (_f, item) => this._bindItem(item.child, item.item));
        gridFactory.connect('unbind', (_f, item) => (item.child._info = null));
        // Never a minimum of more than one column: the window's minimum
        // size (xdg_toplevel min size, which GTK updates only with its next
        // frame) would still be the previous folder's when the shell
        // resizes it for the next, and mutter would keep it that wide. The
        // window's width gives the number of columns (up to max_columns).
        this._grid = new Gtk.GridView({
            factory: gridFactory,
            single_click_activate: true,
            min_columns: 1,
            max_columns: MIN_COLUMNS,
        });

        const listFactory = new Gtk.SignalListItemFactory();
        listFactory.connect('setup', (_f, item) => (item.child = this._makeItem(true)));
        listFactory.connect('bind', (_f, item) => this._bindItem(item.child, item.item));
        listFactory.connect('unbind', (_f, item) => (item.child._info = null));
        this._list = new Gtk.ListView({
            factory: listFactory,
            single_click_activate: true,
        });

        this._stack = new Gtk.Stack({hhomogeneous: false, vhomogeneous: false});
        for (const [name, view] of [['grid', this._grid], ['list', this._list]]) {
            view.connect('activate', (_v, position) => {
                const file = fileOf(this._model.get_item(position));
                if (file)
                    send({event: 'popup-open', uri: file.get_uri()});
            });
            const scroll = new Gtk.ScrolledWindow({
                child: view,
                hscrollbar_policy: Gtk.PolicyType.NEVER,
                vexpand: true,
            });
            view._scroll = scroll;
            this._stack.add_named(scroll, name);
        }
        this._message = new Gtk.Label({
            vexpand: true,
            css_classes: ['turtle-popup-message'],
        });
        this._stack.add_named(this._message, 'message');
        // Never shown: prototypes of a grid cell and a list row to measure
        // (hidden widgets measure as 0; a stack's other pages don't).
        const prototypes = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        this._protoItem = this._makeItem(false);
        this._protoItem._label.label = TWO_LINE_NAME;
        this._protoRow = this._makeItem(true);
        this._protoRow._label.label = TWO_LINE_NAME;
        prototypes.append(this._protoItem);
        prototypes.append(this._protoRow);
        this._stack.add_named(prototypes, 'prototypes');
        this._frame.append(this._stack);
        this._view = this._grid;

        // Files dropped into the popup go into its folder.
        this._dropTarget = Gtk.DropTarget.new(Gdk.FileList.$gtype, COPY | MOVE);
        const dragFiles = new DragFiles(this._dropTarget);
        const motion = () => {
            const files = dragFiles.update();
            const action = this._request && files
                ? folderAction(files, Gio.File.new_for_uri(this._request.uri))
                : 0;
            if (action)
                this._frame.add_css_class('drop-hover');
            else
                this._frame.remove_css_class('drop-hover');
            return action;
        };
        this._dropTarget.connect('enter', motion);
        this._dropTarget.connect('motion', motion);
        this._dropTarget.connect('leave', () => {
            dragFiles.clear();
            this._frame.remove_css_class('drop-hover');
        });
        this._dropTarget.connect('drop', (t, value) => {
            this._frame.remove_css_class('drop-hover');
            const files = value?.get_files() ?? [];
            const dest = this._request ? Gio.File.new_for_uri(this._request.uri) : null;
            if (!dest || !folderAction(files, dest))
                return false;
            const action = chosenAction(t);
            fileOp(action, files, dest);
            send({event: 'popup-drop', uris: files.map(f => f.get_uri()), action});
            return true;
        });
        this._frame.add_controller(this._dropTarget);

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, keyval) => {
            if (keyval !== Gdk.KEY_Escape)
                return false;
            send({event: 'popup-close', reason: 'escape'});
            return true;
        });
        this.window.add_controller(keys);

        // Clicking another window moves the focus away (the shell decides
        // whether that closes the popup).
        this.window.connect('notify::is-active', () => {
            const active = this.window.is_active;
            if (this._open && this._wasActive && !active)
                send({event: 'popup-close', reason: 'focus'});
            this._wasActive = active;
        });

        this.window.set_child(this._frame);
        this.window.present();
        // (Styled once in the window; before any cell is made.)
        this._measure();

        // See _afterPaint(). (The surface paints from its own 'paint'
        // handler, connected before these.)
        const clock = this.window.get_frame_clock();
        clock.connect('paint', () => this._onPaint());
        clock.connect('after-paint', () => this._afterPaint());
    }

    // A grid cell (an icon over its name, up to two lines) or a list row
    // (a small icon, then the name on one line).
    _makeItem(row) {
        const box = row
            ? new Gtk.Box({spacing: 10, css_classes: ['turtle-popup-row']})
            : new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 6,
                width_request: ITEM_WIDTH,
                height_request: ITEM_MIN_HEIGHT,
                css_classes: ['turtle-popup-item'],
            });
        const iconSize = row ? LIST_ICON_SIZE : ICON_SIZE;
        const image = new Gtk.Image({pixel_size: iconSize, margin_top: row ? 0 : 4});
        const label = row
            ? new Gtk.Label({
                xalign: 0,
                hexpand: true,
                single_line_mode: true,
                ellipsize: 2, // Pango.EllipsizeMode.MIDDLE
                max_width_chars: 1, // the width comes from the list
            })
            : new Gtk.Label({
                wrap: true,
                wrap_mode: 2, // Pango.WrapMode.WORD_CHAR
                lines: 2,
                ellipsize: 2, // Pango.EllipsizeMode.MIDDLE
                justify: Gtk.Justification.CENTER,
                max_width_chars: 1, // the width comes from the item
                hexpand: true,
                valign: Gtk.Align.START,
            });
        if (!row && this._twoLineHeight)
            label.height_request = this._twoLineHeight;
        box.append(image);
        box.append(label);
        box._image = image;
        box._label = label;

        // Dragging an item out offers the file. Like with Files, the drop
        // target copies or moves it; the popup never deletes anything.
        const drag = new Gtk.DragSource({actions: COPY | MOVE});
        drag.connect('prepare', () => {
            const file = box._info ? fileOf(box._info) : null;
            if (!file)
                return null;
            // A GValue typed G_TYPE_FILE (GTK serializes it as a file list
            // and text/uri-list). A boxed Gdk.FileList set from GJS ends up
            // empty, and a bare Gio.File would be typed GLocalFile.
            const value = new GObject.Value();
            value.init(Gio.File.$gtype);
            value.set_object(file);
            return Gdk.ContentProvider.new_for_value(value);
        });
        drag.connect('drag-begin', source => {
            source.set_icon(Gtk.WidgetPaintable.new(image), iconSize / 2, iconSize / 2);
        });
        box.add_controller(drag);
        return box;
    }

    _bindItem(box, info) {
        box._info = info;
        // No tooltip: it would be a separate window, below the popup.
        box._label.label = info.get_display_name();

        const path = info.get_attribute_byte_string('thumbnail::path');
        const valid = info.get_attribute_boolean('thumbnail::is-valid') ||
            !info.has_attribute('thumbnail::is-valid');
        if (path && valid) {
            box._image.gicon = Gio.FileIcon.new(Gio.File.new_for_path(path));
            return;
        }
        box._image.gicon = info.get_icon();
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            return;
        this._thumbnailer.request(info, thumbnail => {
            if (box._info === info)
                box._image.gicon = Gio.FileIcon.new(Gio.File.new_for_path(thumbnail));
        });
    }

    _syncMessage() {
        const error = this._dirList.error;
        let message = null;
        if (error)
            message = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)
                ? 'This folder no longer exists' : error.message;
        else if (!this._dirList.loading && this._model.get_n_items() === 0)
            message = 'This folder is empty';

        if (message)
            this._message.label = message;
        this._stack.visible_child = message ? this._message : this._view._scroll;
    }

    // Shows the options' view, sorted and cut to the limit.
    _applyOptions({sort, limit, view}) {
        this._slice.size = limit > 0 ? limit : UNLIMITED;
        if (sort === 'alphabetical')
            this._model.sorter = byName;
        else
            this._model.sorter = view === 'list' ? oldestFirst : null;
        const active = view === 'list' ? this._list : this._grid;
        // Only the shown view has the model (the other one makes no rows).
        for (const v of [this._grid, this._list])
            v.model = v === active ? this._selection : null;
        this._view = active;
        this._syncMessage();
    }

    load({serial, uri, name, maxWidth, maxHeight, ...options}) {
        this._open = true;
        this._wasActive = this.window.is_active;
        this._request = {serial, uri, name, maxWidth, maxHeight, ...requestOptions(options)};
        this._paint = null;
        this._title.label = name;
        this._applyOptions(this._request);
        this._selection.unselect_all();

        const file = Gio.File.new_for_uri(uri);
        if (!this._dirList.file?.equal(file))
            this._dirList.file = file;
        // An unchanged folder doesn't reload.
        if (!this._dirList.loading)
            this._onLoaded();
    }

    close() {
        this._open = false;
        this._request = null;
        this._paint = null;
    }

    // The sizes the popup is made of, measured (see the constants).
    _measure() {
        const nat = (widget, orientation, forSize = -1) =>
            widget.measure(orientation, forSize)[1];
        const {VERTICAL, HORIZONTAL} = Gtk.Orientation;
        // A two-line name, so every cell is as tall (the grid's rows are as
        // tall as their tallest cell).
        if (!this._twoLineHeight) {
            // (Long enough to fill two lines at any cell width.)
            this._twoLineHeight = nat(this._protoItem._label, VERTICAL, ITEM_WIDTH);
            this._protoItem._label.height_request = this._twoLineHeight;
        }
        const header = nat(this._header, VERTICAL);
        const stack = this._stack.measure(VERTICAL, -1);
        // The frame is a vertical box: header + stack + its padding.
        const frameHeight = nat(this._frame, VERTICAL) - header - stack[1];
        const frameWidth = this._frame.measure(HORIZONTAL, -1)[0] -
            Math.max(this._header.measure(HORIZONTAL, -1)[0],
                this._stack.measure(HORIZONTAL, -1)[0]);
        return {
            header,
            frameWidth,
            frameHeight,
            cellWidth: nat(this._protoItem, HORIZONTAL),
            cellHeight: nat(this._protoItem, VERTICAL, nat(this._protoItem, HORIZONTAL)),
            rowHeight: nat(this._protoRow, VERTICAL, LIST_WIDTH),
        };
    }

    _onLoaded() {
        this._syncMessage();
        if (!this._request || this._dirList.loading)
            return;

        const {serial, uri, maxWidth, maxHeight, view, sort} = this._request;
        const n = this._model.get_n_items();
        const m = this._measure();
        const chromeHeight = m.header + m.frameHeight;
        const maxContent = maxHeight - chromeHeight;

        let width, contentHeight;
        if (view === 'list') {
            const fitRows = Math.max(1, Math.floor(
                Math.min(maxContent, MAX_ROWS * m.cellHeight) / m.rowHeight));
            const rows = Math.min(fitRows, Math.max(1, n));
            width = Math.min(LIST_WIDTH + m.frameWidth, maxWidth);
            // An empty folder's message gets a grid cell's height.
            contentHeight = n > 0 ? rows * m.rowHeight : m.cellHeight;
            // Newest: the newest at the bottom, nearest the dock.
            if (n > 0)
                this._list.scroll_to(sort === 'newest' ? n - 1 : 0, Gtk.ListScrollFlags.NONE, null);
        } else {
            const fitColumns = Math.max(1,
                Math.floor((maxWidth - m.frameWidth) / m.cellWidth));
            const fitRows = Math.max(1, Math.floor(maxContent / m.cellHeight));
            const columns = Math.min(fitColumns,
                Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, Math.ceil(Math.sqrt(n * 1.5)))));
            const rows = Math.min(fitRows, MAX_ROWS, Math.max(1, Math.ceil(n / columns)));
            this._grid.max_columns = columns;
            width = columns * m.cellWidth + m.frameWidth;
            contentHeight = rows * m.cellHeight;
            if (n > 0)
                this._grid.scroll_to(0, Gtk.ListScrollFlags.NONE, null);
        }
        const height = chromeHeight + contentHeight;

        const names = [];
        for (let i = 0; i < Math.min(n, 12); i++)
            names.push(this._model.get_item(i).get_display_name());
        send({
            event: 'popup-size', serial, uri, width, height, view, count: n, names,
            metrics: {header: m.header, cellWidth: m.cellWidth, cellHeight: m.cellHeight,
                rowHeight: m.rowHeight, padding: m.frameHeight / 2},
        });
        // Report once this is drawn at that size (_afterPaint()), whatever
        // changed: queue a draw in case nothing did.
        this._paint = {serial, width, height, state: 'waiting'};
        this.window.queue_draw();
    }

    // The window just drew (its surface paints first). If at the requested
    // size, that frame has the request's folder in it.
    _onPaint() {
        const paint = this._paint;
        if (paint?.state === 'waiting' &&
            this.window.get_width() === paint.width &&
            this.window.get_height() === paint.height)
            paint.state = 'drawn';
    }

    // GDK commits a drawn frame on after-paint, then waits for the
    // compositor's frame callback before the next frame: that callback
    // comes once mutter has the frame. So the shell hears about a frame one
    // frame later, and never shows the popup before it has it (while the
    // window is hidden mutter sends no frame callbacks; the shell maps it
    // at opacity 0 meanwhile).
    _afterPaint() {
        const paint = this._paint;
        if (!paint)
            return;
        if (paint.state === 'drawn') {
            paint.state = 'committed';
            this.window.get_frame_clock().request_phase(Gdk.FrameClockPhase.AFTER_PAINT);
        } else if (paint.state === 'committed') {
            this._paint = null;
            const adjustment = this._view._scroll.vadjustment;
            send({
                event: 'popup-painted',
                serial: paint.serial,
                width: paint.width,
                height: paint.height,
                view: this._request?.view,
                scroll: {
                    value: adjustment.value,
                    upper: adjustment.upper,
                    pageSize: adjustment.page_size,
                },
            });
        }
    }
}

let popup = null;

// ---- Shell messages ---------------------------------------------------------

function onMessage(message) {
    if (Array.isArray(message.targets))
        targets = message.targets;
    if (message.popupInit && !popup)
        popup = new FolderPopup();
    if (message.popup)
        popup?.load(message.popup);
    if (message.popupClosed)
        popup?.close();
    if (message.popupStyle)
        setPopupStyle(message.popupStyle);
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
            onMessage(JSON.parse(line));
        } catch (e) {
            warn(`bad message: ${e.message}`);
        }
        readLine();
    });
}

readLine();
dropWindow.present();
send({event: 'ready'});
loop.run();
