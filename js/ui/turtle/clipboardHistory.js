// turtle-shell: clipboard history, shown by Spotlight's Clipboard view
// (Super+V, spotlightClipboard.js).
//
// Watches the clipboard (mutter's selection, 'owner-changed') and keeps the
// copied text, and images when the save-images setting is on, newest first.
// A copy that is already in the history moves to the top. Not recorded:
// copies marked secret by password managers (x-kde-passwordManagerHint),
// copies on the lock screen, copies while paused (the setting `paused`,
// which stays on across logouts until resumed) or turned off (`enabled`).
//
// Up to max-items unpinned items are kept, the oldest going first; pinned
// items don't count and are never removed automatically. Pinned items are
// always saved to disk, the rest only with the persist setting, in
// $XDG_DATA_HOME/turtle-shell/clipboard/ (readable only by the user).
//
// Unpinned items held in memory (text, and images not saved to disk, as
// when persist is off) are also capped at max-memory MB: past it, the
// oldest images go first, then the oldest text. The newest copy always
// stays.
//
// Choosing an item (select()) makes it the clipboard's content, for the
// user to paste: nothing is pasted for them.
//
// Images: their pixel size is read from the PNG header (apps copy images as
// PNG; other formats go without), and their thumbnail is decoded in a
// thread (GdkPixbuf) once and kept.
//
// Settings: org.gnome.shell.turtle.clipboard.

import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Signals from '../../misc/signals.js';
import * as Main from '../main.js';

export const SCHEMA = 'org.gnome.shell.turtle.clipboard';

const SECRET_MIMETYPE = 'x-kde-passwordManagerHint';
const TEXT_MIMETYPES = [
    'text/plain;charset=utf-8',
    'UTF8_STRING',
    'text/plain',
    'STRING',
    'TEXT',
];
const IMAGE_MIMETYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];
const MAX_TEXT_LENGTH = 1 << 20; // characters
const MAX_IMAGE_SIZE = 10 << 20; // bytes
const MB = 1 << 20; // max-memory's unit
const SAVE_DELAY = 500; // ms
const INDEX_FILE = 'history.json';
const BACKUP_FILE = `${INDEX_FILE}.bak`;

export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
}

let nextId = 1;

// An image's width and height from its PNG header, else null.
function pngSize(data) {
    const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
    if (data.length < 24 || SIGNATURE.some((b, i) => data[i] !== b))
        return null;
    // The first chunk, IHDR: its length, its type, then the size.
    const view = new DataView(data.buffer, data.byteOffset, 24);
    const width = view.getUint32(16), height = view.getUint32(20);
    return width > 0 && height > 0 ? {width, height} : null;
}

class Item {
    constructor(params) {
        this.id = nextId++;
        this.kind = params.kind; // 'text' or 'image'
        this.text = params.text ?? '';
        this.mimetype = params.mimetype ?? null;
        this.bytes = params.bytes ?? null; // image data in memory
        this.file = params.file ?? null; // or on disk (a saved image)
        this.hash = params.hash ?? null;
        this.size = params.size ?? 0;
        // (an image's pixel size, when known)
        this.width = Number.isInteger(params.width) ? params.width : 0;
        this.height = Number.isInteger(params.height) ? params.height : 0;
        this.pinned = !!params.pinned;
        this.time = params.time ?? Date.now();
        this._thumbnail = null; // {size, content, callbacks}
        this._writing = false;
    }

    get isImage() {
        return this.kind === 'image';
    }

    // Roughly how many bytes it holds in memory (an image saved to disk:
    // none; thumbnails are small and not counted).
    get memorySize() {
        return this.isImage ? this.bytes?.get_size() ?? 0 : this.text.length;
    }

    clearThumbnail() {
        if (!this._thumbnail)
            return false;
        this._thumbnail = null;
        return true;
    }

    // Calls back with the image scaled to fit size×size (stage px), as a
    // St.ImageContent, or null when it can't be read: at once when it is
    // already loaded, else once it is (decoded in a thread, then kept).
    loadThumbnail(size, callback) {
        if (this._thumbnail?.size !== size) {
            this._thumbnail = {size, content: undefined, callbacks: []};
            this._decodeThumbnail(this._thumbnail);
        }
        const thumbnail = this._thumbnail;
        if (thumbnail.content !== undefined)
            callback(thumbnail.content);
        else
            thumbnail.callbacks.push(callback);
    }

    _decodeThumbnail(thumbnail) {
        const done = content => {
            if (this._thumbnail !== thumbnail)
                return;
            thumbnail.content = content;
            thumbnail.callbacks.splice(0).forEach(callback => callback(content));
        };
        const fail = e => {
            console.warn(`turtle-clipboard: can't show image item ${this.id}: ${e.message}`);
            done(null);
        };
        const decode = stream => {
            const {size} = thumbnail;
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, size, size, true, null,
                (_source, result) => {
                    let pixbuf;
                    try {
                        pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                    } catch (e) {
                        stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
                        fail(e);
                        return;
                    }
                    stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
                    const content = St.ImageContent.new_with_preferred_size(
                        pixbuf.width, pixbuf.height);
                    try {
                        content.set_bytes(
                            global.stage.context.get_backend().get_cogl_context(),
                            pixbuf.read_pixel_bytes(),
                            pixbuf.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                            pixbuf.width, pixbuf.height, pixbuf.rowstride);
                    } catch (e) {
                        fail(e);
                        return;
                    }
                    done(content);
                });
        };
        if (this.bytes) {
            decode(Gio.MemoryInputStream.new_from_bytes(this.bytes));
        } else if (this.file) {
            Gio.File.new_for_path(this.file).read_async(GLib.PRIORITY_DEFAULT, null,
                (file, result) => {
                    try {
                        decode(file.read_finish(result));
                    } catch (e) {
                        fail(e);
                    }
                });
        } else {
            done(null);
        }
    }

    getBytes() {
        if (this.bytes)
            return this.bytes;
        if (!this.file)
            return null;
        try {
            const [bytes] = Gio.File.new_for_path(this.file).load_bytes(null);
            return bytes;
        } catch (e) {
            console.warn(`turtle-clipboard: can't read ${this.file}: ${e.message}`);
            return null;
        }
    }

    matches(text) {
        return this.kind === 'text' && this.text === text;
    }
}

export class ClipboardHistory extends Signals.EventEmitter {
    constructor() {
        super();
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._clipboard = St.Clipboard.get_default();
        this._items = []; // newest first
        this._saveId = 0;
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'turtle-shell', 'clipboard']);

        this._load();

        this._settings.connectObject(
            'changed::enabled', () => {
                if (!this.enabled)
                    this._removeWhere(item => !item.pinned);
                this.emit('changed');
            },
            'changed::paused', () => this.emit('changed'),
            'changed::max-items', () => this._trimAndNotify(),
            'changed::max-memory', () => this._trimAndNotify(),
            'changed::save-images', () => {
                if (!this._settings.get_boolean('save-images'))
                    this._removeWhere(item => item.isImage && !item.pinned);
            },
            'changed::persist', () => this._queueSave(),
            this);

        // When an app that copied something quits, mutter keeps its copy: from
        // inside the owner-changed to none, it sets a new owner holding it.
        // Not a new copy, and nothing says anymore that it was a secret (or
        // made while paused, or was deleted since).
        this._ownerGone = false;
        global.display.get_selection().connectObject(
            'owner-changed', (_selection, type, source) => {
                if (type !== Meta.SelectionType.SELECTION_CLIPBOARD)
                    return;
                if (!source)
                    this._ownerGone = true;
                else if (!this._ownerGone)
                    this._onOwnerChanged(source);
            },
            'owner-changed', (_selection, type, source) => {
                if (type === Meta.SelectionType.SELECTION_CLIPBOARD && !source)
                    this._ownerGone = false;
            }, GObject.ConnectFlags.AFTER,
            this);
    }

    get enabled() {
        return this._settings.get_boolean('enabled');
    }

    get paused() {
        return this._settings.get_boolean('paused');
    }

    set paused(paused) {
        this._settings.set_boolean('paused', paused);
    }

    // Pinned items first, then the rest, newest first in each.
    get items() {
        return [
            ...this._items.filter(item => item.pinned),
            ...this._items.filter(item => !item.pinned),
        ];
    }

    get settings() {
        return this._settings;
    }

    // Makes the item the clipboard's content (and the newest).
    select(item) {
        if (!this._items.includes(item))
            return;
        if (item.isImage) {
            const bytes = item.getBytes();
            if (!bytes)
                return;
            this._clipboard.set_content(St.ClipboardType.CLIPBOARD, item.mimetype, bytes);
        } else {
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, item.text);
        }
        this._moveToTop(item);
        console.log(`turtle-clipboard: selected item ${item.id}`);
    }

    setPinned(item, pinned) {
        if (!this._items.includes(item) || item.pinned === pinned)
            return;
        item.pinned = pinned;
        // Unpinning an old item must not drop it (max-items): it counts as
        // the newest.
        if (!pinned) {
            this._items.splice(this._items.indexOf(item), 1);
            this._items.unshift(item);
        }
        this._trim();
        this._changed();
    }

    remove(item) {
        this._removeWhere(i => i === item);
    }

    // Clears the history; pinned items stay.
    clear() {
        this._removeWhere(item => !item.pinned);
    }

    // Releases decoded image thumbnails (re-decoded lazily next time the
    // Clipboard view opens).
    clearThumbnails() {
        let cleared = false;
        for (const item of this._items) {
            if (item.clearThumbnail())
                cleared = true;
        }
        if (cleared)
            Shell.util_queue_trim_heap();
    }

    // --- recording -----------------------------------------------------

    _recording() {
        return this.enabled && !this.paused && !Main.sessionMode.isLocked &&
            !Main.sessionMode.isGreeter;
    }

    _onOwnerChanged(source) {
        if (!source || !this._recording())
            return;
        const mimetypes = source.get_mimetypes();
        if (mimetypes.includes(SECRET_MIMETYPE)) {
            console.log('turtle-clipboard: not recording a secret');
            return;
        }
        // Text first: apps copying text often offer a picture of it too
        // (spreadsheet cells).
        if (TEXT_MIMETYPES.some(m => mimetypes.includes(m))) {
            this._clipboard.get_text(St.ClipboardType.CLIPBOARD,
                (_clipboard, text) => this._addText(text));
            return;
        }
        const image = IMAGE_MIMETYPES.find(m => mimetypes.includes(m));
        if (image && this._settings.get_boolean('save-images')) {
            this._clipboard.get_content(St.ClipboardType.CLIPBOARD, image,
                (_clipboard, bytes) => this._addImage(image, bytes));
        }
    }

    _addText(text) {
        if (!text || !text.trim() || text.length > MAX_TEXT_LENGTH || !this._recording())
            return;
        const existing = this._items.find(item => item.matches(text));
        if (existing) {
            this._moveToTop(existing);
            return;
        }
        this._add(new Item({kind: 'text', text}));
    }

    _addImage(mimetype, bytes) {
        const size = bytes?.get_size() ?? 0;
        if (size === 0 || size > MAX_IMAGE_SIZE || !this._recording())
            return;
        // Take our own GBytes ref without copying the whole image through JS:
        // St unrefs its bytes once this callback returns.
        bytes = GLib.Bytes.new_from_bytes(bytes, 0, size);
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        const existing = this._items.find(item => item.isImage && item.hash === hash);
        if (existing) {
            this._moveToTop(existing);
            return;
        }
        const header = size >= 24 ? GLib.Bytes.new_from_bytes(bytes, 0, 24).get_data() : null;
        const {width = 0, height = 0} = header ? (pngSize(header) ?? {}) : {};
        this._add(new Item({kind: 'image', mimetype, bytes, hash, size, width, height}));
    }

    _add(item) {
        this._items.unshift(item);
        console.log(`turtle-clipboard: recorded ${item.kind} item ${item.id}`);
        this._trim();
        this._changed();
    }

    _moveToTop(item) {
        item.time = Date.now();
        const i = this._items.indexOf(item);
        if (i > 0) {
            this._items.splice(i, 1);
            this._items.unshift(item);
        }
        this._changed();
    }

    // Drops the oldest unpinned items beyond max-items, then, while unpinned
    // items hold more than max-memory, the oldest unpinned images, then the
    // oldest unpinned text (never the newest item). Returns whether it
    // dropped any.
    _trim() {
        const n = this._items.length;
        const max = this._settings.get_int('max-items');
        let unpinned = 0;
        this._items = this._items.filter(item => item.pinned || ++unpinned <= max);

        const cap = this._settings.get_int('max-memory') * MB;
        let used = 0;
        for (const item of this._items)
            used += item.pinned ? 0 : item.memorySize;
        let freedImages = false;
        for (const kind of ['image', 'text']) {
            for (let i = this._items.length - 1; i > 0 && used > cap; i--) {
                const item = this._items[i];
                if (item.pinned || item.kind !== kind || item.memorySize === 0)
                    continue;
                used -= item.memorySize;
                freedImages ||= item.isImage;
                this._items.splice(i, 1);
                console.log(`turtle-clipboard: over max-memory, dropped ${item.kind} item ${item.id}`);
            }
        }
        if (freedImages)
            Shell.util_queue_trim_heap();
        return this._items.length !== n;
    }

    _trimAndNotify() {
        if (this._trim())
            this._changed();
    }

    _removeWhere(predicate) {
        const n = this._items.length;
        this._items = this._items.filter(item => !predicate(item));
        if (this._items.length !== n) {
            this._changed();
            Shell.util_queue_trim_heap();
        }
    }

    _changed() {
        this._queueSave();
        this.emit('changed');
    }

    // --- saving ----------------------------------------------------------

    _saved() {
        const persist = this._settings.get_boolean('persist');
        return this._items.filter(item => item.pinned || persist);
    }

    _load() {
        const index = Gio.File.new_for_path(GLib.build_filenamev([this._dir, INDEX_FILE]));
        let entries;
        try {
            const [, contents] = index.load_contents(null);
            entries = JSON.parse(new TextDecoder().decode(contents));
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return;
            console.log(`turtle-clipboard: can't load the history: ${e.message}`);
            // Kept aside: the next save would replace it, pinned items too.
            try {
                index.move(index.get_parent().get_child(BACKUP_FILE),
                    Gio.FileCopyFlags.OVERWRITE, null, null);
            } catch (err) {
                console.log(`turtle-clipboard: can't keep the unreadable history: ${err.message}`);
            }
            return;
        }
        const persist = this._settings.get_boolean('persist');
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (!entry || typeof entry !== 'object' || (!entry.pinned && !persist))
                continue;
            if (entry.kind === 'text' && typeof entry.text === 'string') {
                this._items.push(new Item(entry));
            } else if (entry.kind === 'image' && typeof entry.hash === 'string' &&
                       /^[0-9a-f]+$/.test(entry.hash)) {
                const file = GLib.build_filenamev([this._dir, entry.hash]);
                if (GLib.file_test(file, GLib.FileTest.EXISTS))
                    this._items.push(new Item({...entry, file}));
            }
        }
        this._trim();
        console.log(`turtle-clipboard: loaded ${this._items.length} items`);
    }

    _queueSave() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DELAY, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._saveId, '[gnome-shell] turtle-clipboard save');
    }

    // Writes the index and the images it needs (each once), and removes the
    // images it doesn't need anymore.
    _save() {
        const items = this._saved();
        const dir = Gio.File.new_for_path(this._dir);
        if (items.length === 0 && !dir.query_exists(null))
            return;
        try {
            GLib.mkdir_with_parents(this._dir, 0o700);
            const keep = new Set([INDEX_FILE]);
            const entries = items.map(item => {
                const entry = {kind: item.kind, pinned: item.pinned, time: item.time};
                if (!item.isImage)
                    return {...entry, text: item.text};
                keep.add(item.hash);
                const path = GLib.build_filenamev([this._dir, item.hash]);
                if (!item.file && !item._writing && item.bytes) {
                    item._writing = true;
                    this._write(path, item.bytes, ok => {
                        item._writing = false;
                        if (!ok)
                            return;
                        const stillPersisted = this._items.includes(item) &&
                            (item.pinned || this._settings.get_boolean('persist'));
                        if (stillPersisted) {
                            item.file = path;
                            item.bytes = null;
                            Shell.util_queue_trim_heap();
                        } else if (!this._items.some(i => i.isImage && i.hash === item.hash &&
                                (i.pinned || this._settings.get_boolean('persist')))) {
                            try {
                                Gio.File.new_for_path(path).delete(null);
                            } catch {
                                // ignore
                            }
                        }
                    });
                }
                return {
                    ...entry, mimetype: item.mimetype, hash: item.hash, size: item.size,
                    width: item.width, height: item.height,
                };
            });
            this._write(GLib.build_filenamev([this._dir, INDEX_FILE]),
                new GLib.Bytes(new TextEncoder().encode(JSON.stringify(entries))));
            // Images that aren't saved anymore live in memory only (and
            // count toward max-memory).
            let loaded = false;
            for (const item of this._items) {
                if (item.isImage && item.file && !keep.has(item.hash)) {
                    item.bytes = item.getBytes();
                    item.file = null;
                    loaded = true;
                }
            }
            // (Trimmed items aren't in the index: no need to save again.)
            if (loaded && this._trim())
                this.emit('changed');
            // Nor those of an unreadable history kept aside (_load()).
            let backup = '';
            try {
                const [, contents] = dir.get_child(BACKUP_FILE).load_contents(null);
                backup = new TextDecoder().decode(contents);
            } catch {}
            const children = dir.enumerate_children('standard::name',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let info;
            while ((info = children.next_file(null))) {
                // Images only (named by their SHA-256): not the index's
                // temporary file while it is being replaced.
                const name = info.get_name();
                if (/^[0-9a-f]{64}$/.test(name) && !keep.has(name) && !backup.includes(name))
                    dir.get_child(name).delete(null);
            }
            children.close(null);
        } catch (e) {
            console.warn(`turtle-clipboard: can't save the history: ${e.message}`);
        }
    }

    _write(path, bytes, onDone = null) {
        Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                    onDone?.(true);
                } catch (e) {
                    console.warn(`turtle-clipboard: can't write ${path}: ${e.message}`);
                    onDone?.(false);
                }
            });
    }

    destroy() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._save();
        }
        this._settings.disconnectObject(this);
        global.display.get_selection().disconnectObject(this);
    }
}
