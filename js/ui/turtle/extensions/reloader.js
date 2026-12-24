// turtle-shell: reloading Turtle Extensions linked from a folder (being
// developed).
//
// A module URL is imported once per shell (SpiderMonkey keeps every module
// it loaded), so a linked folder is never imported in place: each load
// copies it to $XDG_RUNTIME_DIR/turtle-shell/ext-dev/<id>/rev-<N>/ (every
// file but .git, node_modules, _work and symlinks), and imports from
// there. Every revision has new URLs, so every module of it (timer.js as
// well as extension.js) is read again; icons, schemas and import.meta.url
// resolve inside the same copy.
//
// Auto Reload watches the folder: one Gio.FileMonitor per folder in it
// (new folders get one), with moves reported as such (editors that save
// by renaming a temporary file), ignoring swap and backup files, and
// reloads 300 ms after the last change.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteRecursive, ensureDir, listChildren, paths} from './manifest.js';

const SKIPPED_DIRS = new Set(['.git', 'node_modules', '_work', '.hg', '.svn']);
const DEBOUNCE_MS = 300;
// Prior revisions stay in memory (module graphs aren't freed).
const RELOAD_WARNING = 20;
const MAX_FILES = 2000;

// The last revision of each extension: never used twice in a shell, even
// when it's unlinked and linked again (its modules are cached by URL).
const lastRevision = new Map();

/**
 * @param {string} name - a file name
 * @returns {boolean} whether changes to it are noise (swap files, backups)
 */
export function isIgnoredName(name) {
    return name.endsWith('.swp') || name.endsWith('.swx') || name.endsWith('~') ||
        name.startsWith('.#') || name === '4913' || name.startsWith('.goutputstream-') ||
        SKIPPED_DIRS.has(name);
}

/**
 * Copies a folder (regular files and folders only).
 *
 * @param {Gio.File} from
 * @param {Gio.File} to
 * @param {object} [counter]
 */
export function copyTree(from, to, counter = {files: 0}) {
    ensureDir(to);
    for (const info of listChildren(from)) {
        const name = info.get_name();
        if (info.get_is_symlink())
            continue;
        const type = info.get_file_type();
        if (type === Gio.FileType.DIRECTORY) {
            if (SKIPPED_DIRS.has(name))
                continue;
            copyTree(from.get_child(name), to.get_child(name), counter);
        } else if (type === Gio.FileType.REGULAR) {
            if (++counter.files > MAX_FILES)
                throw new Error(`More than ${MAX_FILES} files: is this the right folder?`);
            from.get_child(name).copy(to.get_child(name),
                Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.OVERWRITE, null, null);
        }
    }
}

/**
 * The copies of one linked extension.
 */
export class DevMirror {
    /**
     * @param {string} id
     * @param {Gio.File} source - the linked folder
     */
    constructor(id, source) {
        this._id = id;
        this._source = source;
        this._root = paths.dev.get_child(id);
        this._reloads = 0;
    }

    get source() {
        return this._source;
    }

    /**
     * Copies the folder to a new revision.
     *
     * @returns {Gio.File} the copy
     */
    stage() {
        const revision = (lastRevision.get(this._id) ?? 0) + 1;
        lastRevision.set(this._id, revision);
        const dir = this._root.get_child(`rev-${revision}`);
        if (dir.query_exists(null))
            deleteRecursive(dir);
        copyTree(this._source, dir);
        if (++this._reloads === RELOAD_WARNING) {
            console.log(`turtle-extensions: ${this._id} was loaded ${RELOAD_WARNING} times: ` +
                'every revision stays in memory until you log out');
        }
        return dir;
    }

    /** @param {Gio.File} dir - a revision no longer in use */
    discard(dir) {
        try {
            deleteRecursive(dir);
        } catch (e) {
            console.log(`turtle-extensions: can't delete ${dir.get_path()}: ${e.message}`);
        }
    }

    // Every revision (the extension was unlinked, or the shell starts).
    clear() {
        try {
            deleteRecursive(this._root);
        } catch {}
    }
}

/**
 * Calls back (debounced) when anything in a folder changes.
 */
export class FolderWatcher {
    /**
     * @param {Gio.File} root
     * @param {Function} callback
     */
    constructor(root, callback) {
        this._root = root;
        this._callback = callback;
        this._monitors = new Map(); // path → Gio.FileMonitor
        this._timeoutId = 0;
        this._watch(root);
    }

    _watch(dir) {
        const path = dir.get_path();
        if (this._monitors.has(path))
            return;
        let monitor;
        try {
            monitor = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        } catch (e) {
            console.log(`turtle-extensions: can't watch ${path}: ${e.message}`);
            return;
        }
        monitor.set_rate_limit(100);
        monitor.connect('changed', (_m, file, otherFile, event) =>
            this._changed(file, otherFile, event));
        // Kept here, or the garbage collector would stop it.
        this._monitors.set(path, monitor);
        try {
            for (const info of listChildren(dir)) {
                if (info.get_file_type() === Gio.FileType.DIRECTORY &&
                    !info.get_is_symlink() && !SKIPPED_DIRS.has(info.get_name()))
                    this._watch(dir.get_child(info.get_name()));
            }
        } catch {}
    }

    _unwatch(file) {
        const prefix = file.get_path();
        for (const [path, monitor] of this._monitors) {
            if (path === prefix || path.startsWith(`${prefix}/`)) {
                monitor.cancel();
                this._monitors.delete(path);
            }
        }
    }

    _changed(file, otherFile, event) {
        const E = Gio.FileMonitorEvent;
        const names = [file, otherFile].filter(f => !!f).map(f => f.get_basename());
        const relevant = [file, otherFile].filter(f => !!f && !this._ignored(f));
        if (relevant.length === 0)
            return;
        switch (event) {
        case E.CREATED:
        case E.MOVED_IN:
        case E.RENAMED: {
            const target = event === E.RENAMED ? otherFile : file;
            if (event === E.RENAMED)
                this._unwatch(file);
            if (target && !this._ignored(target)) {
                const type = target.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                if (type === Gio.FileType.DIRECTORY)
                    this._watch(target);
            }
            break;
        }
        case E.DELETED:
        case E.MOVED_OUT:
            this._unwatch(file);
            break;
        case E.CHANGED:
        case E.CHANGES_DONE_HINT:
        case E.ATTRIBUTE_CHANGED:
            break;
        default:
            return;
        }
        if (names.every(n => isIgnoredName(n)))
            return;
        this._queue();
    }

    // Swap files, backups and anything under .git & co.
    _ignored(file) {
        const rel = this._root.get_relative_path(file);
        if (rel === null)
            return true;
        return rel.split('/').some(part => isIgnoredName(part));
    }

    _queue() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
            this._timeoutId = 0;
            this._callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    get root() {
        return this._root;
    }

    get watchedFolders() {
        return [...this._monitors.keys()];
    }

    destroy() {
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
        for (const monitor of this._monitors.values())
            monitor.cancel();
        this._monitors.clear();
    }
}
