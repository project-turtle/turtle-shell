// turtle-shell: JSON state of Turtle Extensions.
//
//  - ExtensionStore: an extension's own settings (ctx.store), kept in
//    $XDG_CONFIG_HOME/turtle-shell/extensions/<id>.json. No schema to
//    compile: values are anything JSON can hold. Writes are debounced and
//    atomic; the store outlives reloads (the manager keeps one per id), so
//    an extension being developed keeps its settings.
//  - ExtensionsIndex: Turtle's own record of what's installed
//    ($XDG_DATA_HOME/turtle-shell/extensions.json): enabled, where it came
//    from (GitHub repository, tag, SHA-256 pin, HTTP cache), the installed
//    revision, updates turned off, which controls were placed once.

import GLib from 'gi://GLib';

import {paths, readJson, writeAtomically} from './manifest.js';

const SAVE_DELAY = 250; // ms
const INDEX_SCHEMA_VERSION = 1;

export class ExtensionStore {
    /**
     * @param {string} id - the extension's id
     */
    constructor(id) {
        this._id = id;
        this._file = paths.config.get_child(`${id}.json`);
        const data = readJson(this._file);
        this._data = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
        this._listeners = new Map(); // key → Set of callbacks
        this._saveId = 0;
    }

    get file() {
        return this._file;
    }

    /**
     * @param {string} key
     * @param {*} [fallback]
     * @returns {*} a copy of the value (changing it doesn't change the store)
     */
    get(key, fallback = undefined) {
        if (!Object.hasOwn(this._data, key))
            return fallback;
        return structuredCopy(this._data[key]);
    }

    /**
     * @param {string} key
     * @param {*} value - anything JSON can hold
     */
    set(key, value) {
        if (typeof key !== 'string' || !key)
            throw new TypeError('ctx.store keys are non-empty strings');
        if (value === undefined) {
            this.delete(key);
            return;
        }
        const json = JSON.stringify(value);
        if (json === undefined)
            throw new TypeError(`ctx.store.set(${key}): the value can't be saved as JSON`);
        if (JSON.stringify(this._data[key]) === json)
            return;
        this._data[key] = JSON.parse(json);
        this._queueSave();
        this._notify(key);
    }

    delete(key) {
        if (!Object.hasOwn(this._data, key))
            return;
        delete this._data[key];
        this._queueSave();
        this._notify(key);
    }

    keys() {
        return Object.keys(this._data);
    }

    /**
     * @param {string|null} key - the key, or null for every key
     * @param {Function} callback - (key, value)
     * @returns {Function} disconnects it
     */
    onChanged(key, callback) {
        const k = key ?? '*';
        if (!this._listeners.has(k))
            this._listeners.set(k, new Set());
        this._listeners.get(k).add(callback);
        return () => this._listeners.get(k)?.delete(callback);
    }

    // Drops the callbacks of the extension (it was disabled or reloaded).
    clearListeners() {
        this._listeners.clear();
    }

    _notify(key) {
        const value = this.get(key);
        for (const k of [key, '*']) {
            for (const callback of this._listeners.get(k) ?? []) {
                try {
                    callback(key, value);
                } catch (e) {
                    console.log(`turtle-extensions: ${this._id}: ctx.store listener: ${e}`);
                }
            }
        }
    }

    _queueSave() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY, () => {
            this._saveId = 0;
            this.flush();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Writes now (pending writes, shutdown).
    flush() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
        }
        try {
            writeAtomically(this._file, JSON.stringify(this._data, null, 2));
        } catch (e) {
            console.log(`turtle-extensions: ${this._id}: can't save settings: ${e.message}`);
        }
    }

    get dirty() {
        return this._saveId !== 0;
    }

    // The extension was uninstalled.
    deleteFile() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
        }
        try {
            this._file.delete(null);
        } catch {}
    }
}

function structuredCopy(value) {
    return value === null || typeof value !== 'object' ? value : JSON.parse(JSON.stringify(value));
}

/**
 * Turtle's record of installed extensions (extensions.json).
 */
export class ExtensionsIndex {
    constructor() {
        this._file = paths.index;
        const data = readJson(this._file);
        this._data = {
            schemaVersion: INDEX_SCHEMA_VERSION,
            // No prototype: "constructor" is a valid id.
            extensions: Object.create(null),
        };
        if (data?.extensions && typeof data.extensions === 'object')
            Object.assign(this._data.extensions, data.extensions);
    }

    get ids() {
        return Object.keys(this._data.extensions);
    }

    /**
     * @param {string} id
     * @returns {object|null}
     */
    get(id) {
        return this._data.extensions[id] ?? null;
    }

    /**
     * Changes an entry (made if missing) and saves.
     *
     * @param {string} id
     * @param {object} changes - fields to set (merged one level deep into
     *   `source`)
     * @returns {object} the entry
     */
    update(id, changes) {
        const entry = this._data.extensions[id] ?? {
            enabled: true,
            disableUpdates: false,
            autoWatch: false,
            activeDir: null,
            placedOnce: [],
            source: null,
        };
        for (const [key, value] of Object.entries(changes)) {
            if (key === 'source' && value && entry.source)
                entry.source = {...entry.source, ...value};
            else
                entry[key] = value;
        }
        this._data.extensions[id] = entry;
        this.save();
        return entry;
    }

    /**
     * Notes something about the source of an extension, unless it was
     * uninstalled meanwhile (update() would bring it back).
     *
     * @param {string} id
     * @param {object} source - fields to set
     */
    updateSource(id, source) {
        if (this.get(id))
            this.update(id, {source});
    }

    remove(id) {
        delete this._data.extensions[id];
        this.save();
    }

    save() {
        writeAtomically(this._file, JSON.stringify(this._data, null, 2));
    }
}
