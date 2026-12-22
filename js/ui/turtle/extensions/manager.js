// turtle-shell: Turtle Extensions: plugins that add Controls to the top bar
// and quick settings (not GNOME Shell extensions: those stay off in the
// turtle session, Main.extensionManager is untouched).
//
// Started by the Controls (controls/manager.js) and stopped before them.
// Sources (extensions.json):
//  - local: a folder linked in place while it's being developed; loaded
//    from copies (reloader.js), with Reload Extension / Auto Reload;
//  - file: installed once from a .turtle-ext file (a renamed ZIP);
//  - github: installed from a repository's releases, updated every day
//    (unless pinned to a tag or updates are turned off for it).
// Installed revisions live in extensions/<id>/<version>-<sha8>/.
//
// Loading is two-phase: the new revision is imported first; only if that
// works does the old one go (disable(), its controls, timers and
// stylesheets) and the new one get enable(ctx). A revision that fails to
// import leaves the old one running; one whose enable() fails gives way to
// the old one again.
//
// Crash guard ($XDG_STATE_HOME/turtle-shell/startup.json): the shell notes
// that it's starting, which extension it's enabling, and an update not yet
// proven good (the replaced version waits in extensions-prev/). After a
// start that didn't last 30 s (or a crash with an update pending):
//  - an update pending: rolled back to the previous version;
//  - a crash while enabling an extension: that extension is turned off;
//  - two unexplained crashes in a row: Extensions Safe Mode (no extension
//    is enabled; Turtle Settings → Extensions turns them back on).
// A notification says what happened.
//
// D-Bus: org.gnome.Shell.Turtle.Extensions (dbus.js), used by Turtle
// Settings → Extensions and the turtle-ext command.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from '../../main.js';
import * as MessageTray from '../../messageTray.js';
import * as Signals from '../../../misc/signals.js';

import {Zone} from '../controls/control.js';
import {ExtensionContext, controlId, extensionIdOf, installRegisterClassWrapper} from './context.js';
import {ExtensionsDBus, confirmInstall} from './dbus.js';
import {
    GitHubClient,
    InstallCancelled,
    InstallError,
    PACKAGE_SUFFIX,
    cleanStaging,
    hashFile,
    installArchive,
    normalizeSha256,
    parseGitHubSpec
} from './installer.js';
import {
    compareVersions,
    deleteRecursive,
    ensureDir,
    incompatibleReason,
    listChildren,
    load as loadManifest,
    paths,
    readJson,
    resolveInside,
    writeAtomically
} from './manifest.js';
import {DevMirror, FolderWatcher} from './reloader.js';
import {ExtensionStore, ExtensionsIndex} from './store.js';

export const SCHEMA_ID = 'org.gnome.shell.turtle.extensions';

const LOG_LINES = 200;
const STARTUP_GRACE_S = 30;
const UPDATE_TICK_S = 60 * 60;
// Older releases tried when the latest needs a newer extension API.
const MAX_FALLBACK_RELEASES = 10;

export const State = {
    ENABLED: 'enabled',
    DISABLED: 'disabled',
    ERROR: 'error',
    INCOMPATIBLE: 'incompatible',
    LOADING: 'loading',
};

/**
 * @returns {boolean} whether the settings schema is installed
 */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA_ID, true);
}

function envSeconds(name, fallback) {
    const v = parseFloat(GLib.getenv(name) ?? '');
    return Number.isFinite(v) && v >= 0 ? v : fallback;
}

function nowIso() {
    return GLib.DateTime.new_now_utc().format_iso8601();
}

// --- Crash guard ---

export class CrashGuard {
    constructor() {
        this._file = paths.startup;
        this._state = {};
    }

    get state() {
        return {...this._state};
    }

    _write() {
        try {
            writeAtomically(this._file, JSON.stringify(this._state, null, 2));
        } catch (e) {
            console.log(`turtle-extensions: can't write ${this._file.get_path()}: ${e.message}`);
        }
    }

    /**
     * The shell starts: what went wrong last time.
     *
     * @returns {{rollback: object|null, disable: string|null, safeMode: boolean, crashed: boolean}}
     */
    begin() {
        const prev = readJson(this._file) ?? {};
        const unclean = prev.running === true;
        const result = {rollback: null, disable: null, safeMode: false, crashed: unclean};
        if (unclean && prev.pendingUpdate)
            result.rollback = prev.pendingUpdate;
        if (unclean && prev.enabling)
            result.disable = prev.enabling;
        const crashCount = unclean && prev.startupInProgress ? (prev.crashCount ?? 0) + 1 : 0;
        if (!result.rollback && !result.disable && crashCount >= 2)
            result.safeMode = true;
        this._session = GLib.uuid_string_random();
        this._state = {
            running: true,
            startupInProgress: true,
            crashCount,
            session: this._session,
            enabling: null,
            pendingUpdate: result.rollback ? null : prev.pendingUpdate ?? null,
            safeMode: result.safeMode,
        };
        this._write();
        return result;
    }

    /** @param {string|null} id - the extension being enabled */
    setEnabling(id) {
        this._state.enabling = id;
        this._write();
    }

    /** @param {object|null} update - {id, fromDir, toDir, tag} */
    setPendingUpdate(update) {
        this._state.pendingUpdate = update ? {...update, session: this._session} : null;
        this._write();
    }

    get pendingUpdate() {
        return this._state.pendingUpdate ?? null;
    }

    /**
     * The start went well (30 s after startup-complete).
     *
     * @returns {object|null} an update of an earlier session now proven good
     */
    startupSucceeded() {
        const update = this._state.pendingUpdate;
        const proven = update && update.session !== this._session ? update : null;
        this._state.startupInProgress = false;
        this._state.crashCount = 0;
        this._state.safeMode = false;
        if (proven)
            this._state.pendingUpdate = null;
        this._write();
        return proven;
    }

    // Logout or restart: not a crash.
    shutdown() {
        this._state.running = false;
        this._state.enabling = null;
        this._write();
    }
}

// --- The manager ---

export class TurtleExtensionManager extends Signals.EventEmitter {
    constructor(controls) {
        super();
        this._controls = controls;
        this._registry = controls.registry;
        this._settings = new Gio.Settings({schema_id: SCHEMA_ID});
        this._index = new ExtensionsIndex();
        this._extensions = new Map(); // id → record
        this._logs = new Map(); // id → lines (survive reloads)
        this._stores = new Map(); // id → ExtensionStore (survive reloads)
        this._queues = new Map(); // id → promise (one operation at a time)
        this._watchers = new Map(); // id → FolderWatcher
        this._mirrors = new Map(); // id → DevMirror
        this._github = null;
        this._safeMode = false;
        this._destroyed = false;
        this._graceId = 0;
        this._updateId = 0;
        this._updating = false;

        installRegisterClassWrapper();
        cleanStaging();
        try {
            deleteRecursive(paths.dev);
        } catch {}

        this._crashGuard = new CrashGuard();
        this._recovery = this._crashGuard.begin();
        this._safeMode = this._recovery.safeMode;

        global.connectObject('shutdown', () => this._shutdown(), this);
        this._dbus = new ExtensionsDBus(this);

        this._ready = this._startup().catch(e => {
            console.log(`turtle-extensions: startup failed: ${e.message}\n${e.stack}`);
        });
    }

    /** @returns {Promise} resolves once startup is done (tests) */
    get ready() {
        return this._ready;
    }

    get safeMode() {
        return this._safeMode;
    }

    get settings() {
        return this._settings;
    }

    get crashGuard() {
        return this._crashGuard;
    }

    get index() {
        return this._index;
    }

    // --- Startup ---

    async _startup() {
        const recovered = this._recover(this._recovery);
        this._discover();
        if (this._safeMode) {
            console.log('turtle-extensions: Safe Mode: extensions are off');
            this._notify(_('Turtle Extensions Are Off'),
                _('Turtle Shell didn’t start properly twice in a row, so extensions weren’t loaded. Turn them back on in Settings.'),
                [[_('Extensions…'), () => this.openSettings()]]);
        }
        for (const ext of this._extensions.values()) {
            if (this._destroyed)
                return;
            if (!this._safeMode && this._index.get(ext.id)?.enabled !== false) {
                // eslint-disable-next-line no-await-in-loop
                await this._queue(ext.id, () => this._enable(ext));
                this._syncWatcher(ext);
            } else if (ext.state === State.LOADING) {
                ext.state = State.DISABLED;
            }
        }
        for (const message of recovered)
            this._notify(...message);
        this._emitChanged('');

        // The start counts as good 30 s after startup is complete (an
        // extension's timer may still crash it).
        const startGrace = () => {
            this._graceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
                envSeconds('TURTLE_EXT_STARTUP_GRACE', STARTUP_GRACE_S), () => {
                    this._graceId = 0;
                    this._startupSucceeded();
                    return GLib.SOURCE_REMOVE;
                });
        };
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', startGrace, this);
        else
            startGrace();

        this._settings.connectObject('changed', () => this._scheduleUpdates(), this);
        this._scheduleUpdates();
    }

    _startupSucceeded() {
        const proven = this._crashGuard.startupSucceeded();
        if (proven) {
            try {
                deleteRecursive(paths.previous.get_child(proven.id));
            } catch {}
        }
        this.emit('startup-succeeded');
    }

    // What a bad previous start asks for, before anything loads; returns
    // the notifications to show.
    _recover({rollback, disable}) {
        const messages = [];
        if (rollback) {
            const name = this._index.get(rollback.id)?.name ?? rollback.id;
            if (this._rollBack(rollback)) {
                console.log(`turtle-extensions: ${rollback.id}: rolled back to ${rollback.fromDir} after a crash`);
                messages.push([_('Extension Update Undone'),
                    _('Turtle Shell stopped after %s was updated, so the previous version is back.').format(name)]);
            }
        }
        if (disable && disable !== rollback?.id && this._index.get(disable)) {
            this._index.update(disable, {enabled: false, crashed: true});
            const name = this._index.get(disable)?.name ?? disable;
            console.log(`turtle-extensions: ${disable}: turned off: the shell stopped while enabling it`);
            messages.push([_('Extension Turned Off'),
                _('Turtle Shell stopped while starting %s, so it was turned off.').format(name),
                [[_('Extensions…'), () => this.openSettings()]]]);
        }
        return messages;
    }

    // Brings back the version an update replaced.
    _rollBack({id, fromDir, toDir, tag}) {
        const prev = paths.previous.get_child(id).get_child(fromDir);
        const parent = paths.extensions.get_child(id);
        const target = parent.get_child(fromDir);
        try {
            if (prev.query_exists(null)) {
                ensureDir(parent);
                if (!target.query_exists(null))
                    prev.move(target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
            }
            if (!target.query_exists(null))
                return false;
            const entry = this._index.get(id);
            this._index.update(id, {
                activeDir: fromDir,
                source: {
                    ...entry?.source ?? {},
                    tag: entry?.source?.previousTag ?? entry?.source?.tag ?? null,
                    skipTag: tag ?? entry?.source?.tag ?? null,
                },
            });
            if (toDir && toDir !== fromDir)
                deleteRecursive(parent.get_child(toDir));
            deleteRecursive(paths.previous.get_child(id));
            return true;
        } catch (e) {
            console.log(`turtle-extensions: ${id}: rollback failed: ${e.message}`);
            return false;
        }
    }

    // Records for everything in extensions.json, and installed folders it
    // doesn't know (copied there by hand).
    _discover() {
        for (const id of this._index.ids)
            this._addRecord(id);
        let children = [];
        try {
            children = listChildren(paths.extensions);
        } catch {}
        for (const info of children) {
            const id = info.get_name();
            if (this._extensions.has(id) || info.get_file_type() !== Gio.FileType.DIRECTORY)
                continue;
            const dirs = listChildren(paths.extensions.get_child(id))
                .filter(i => i.get_file_type() === Gio.FileType.DIRECTORY)
                .map(i => i.get_name());
            const best = this._newestDir(id, dirs);
            if (!best)
                continue;
            this._index.update(id, {activeDir: best, source: {type: 'manual'}});
            this._addRecord(id);
        }
    }

    _newestDir(id, dirs) {
        let best = null;
        let bestVersion = null;
        for (const dir of dirs) {
            try {
                const m = loadManifest(paths.extensions.get_child(id).get_child(dir));
                if (m.id !== id)
                    continue;
                if (!best || compareVersions(m.version, bestVersion) > 0) {
                    best = dir;
                    bestVersion = m.version;
                }
            } catch {}
        }
        return best;
    }

    _addRecord(id) {
        const entry = this._index.get(id);
        const ext = {
            id,
            name: entry?.name ?? id,
            metadata: {id, name: entry?.name ?? id, version: entry?.version ?? '', description: ''},
            state: State.LOADING,
            error: null,
            instance: null,
            ctx: null,
            module: null,
            dir: null,
            controls: new Set(),
            store: this._store(id),
            logs: this._logLines(id),
        };
        this._extensions.set(id, ext);
        this._readMetadata(ext);
        return ext;
    }

    // The folder an extension's files are read from (the linked folder,
    // or its installed revision).
    _sourceDir(id) {
        const entry = this._index.get(id);
        if (entry?.source?.type === 'local')
            return entry.source.path ? Gio.File.new_for_path(entry.source.path) : null;
        if (entry?.activeDir)
            return paths.extensions.get_child(id).get_child(entry.activeDir);
        return null;
    }

    _readMetadata(ext) {
        const dir = this._sourceDir(ext.id);
        try {
            if (!dir)
                throw new Error('Its files are missing');
            const manifest = loadManifest(dir);
            if (manifest.id !== ext.id)
                throw new Error(`Its manifest says it's ${manifest.id}`);
            ext.metadata = manifest;
            ext.name = manifest.name;
            if (!manifest.compatible) {
                ext.state = State.INCOMPATIBLE;
                ext.error = incompatibleReason(manifest);
            } else if (ext.state === State.INCOMPATIBLE ||
                       (ext.state === State.ERROR && !ext.instance && ext.error === ext.metadataError)) {
                // Fixed since.
                ext.state = ext.instance ? State.ENABLED : State.DISABLED;
                ext.error = null;
            }
            ext.metadataError = null;
            const entry = this._index.get(ext.id);
            if (entry && (entry.name !== manifest.name || entry.version !== manifest.version))
                this._index.update(ext.id, {name: manifest.name, version: manifest.version});
            return manifest;
        } catch (e) {
            if (!ext.instance) {
                ext.state = State.ERROR;
                ext.error = e.message;
                ext.metadataError = e.message;
            }
            return null;
        }
    }

    _store(id) {
        if (!this._stores.has(id))
            this._stores.set(id, new ExtensionStore(id));
        return this._stores.get(id);
    }

    _logLines(id) {
        if (!this._logs.has(id))
            this._logs.set(id, []);
        return this._logs.get(id);
    }

    // One operation per extension at a time (a reload while enabling…).
    _queue(id, fn) {
        const prev = this._queues.get(id) ?? Promise.resolve();
        const next = prev.catch(() => {}).then(fn);
        this._queues.set(id, next);
        const cleanup = () => {
            if (this._queues.get(id) === next)
                this._queues.delete(id);
        };
        next.then(cleanup, cleanup);
        return next;
    }

    // --- Logs and errors ---

    appendLog(ext, level, text) {
        const time = GLib.DateTime.new_now_local().format('%H:%M:%S');
        for (const line of String(text).split('\n')) {
            ext.logs.push(`${time} ${level === 'info' ? '' : `${level.toUpperCase()}: `}${line}`);
        }
        if (ext.logs.length > LOG_LINES)
            ext.logs.splice(0, ext.logs.length - LOG_LINES);
        // Not console.warn/error: an extension's bug isn't the shell's
        // warning (and those are fatal in tests).
        console.log(`turtle-extensions: ${ext.id}: ${level === 'info' ? '' : `${level}: `}${text}`);
    }

    /**
     * An exception thrown by an extension's code.
     *
     * @param {object} extOrControl - its record, or one of its controls
     * @param {Error} error
     * @param {string} [where]
     */
    reportError(extOrControl, error, where = '') {
        const id = extOrControl?.extensionId ?? extOrControl?.id;
        const ext = this._extensions.get(id) ?? this._extensions.get(extensionIdOf(id));
        if (!ext) {
            console.log(`turtle-extensions: ${where}: ${error}`);
            return;
        }
        const message = error instanceof Error ? error.message : String(error);
        ext.lastError = `${where ? `${where}: ` : ''}${message}`;
        this.appendLog(ext, 'error', `${ext.lastError}${error?.stack ? `\n${error.stack.trim()}` : ''}`);
    }

    // --- Loading ---

    /**
     * @param {object} ext
     * @returns {Promise<Gio.File>} a folder to load from (local: a new copy)
     */
    _stageRevision(ext) {
        const entry = this._index.get(ext.id);
        if (entry?.source?.type === 'local') {
            let mirror = this._mirrors.get(ext.id);
            const source = Gio.File.new_for_path(entry.source.path);
            if (!mirror || !mirror.source.equal(source)) {
                mirror?.clear();
                mirror = new DevMirror(ext.id, source);
                this._mirrors.set(ext.id, mirror);
            }
            return mirror.stage();
        }
        const dir = this._sourceDir(ext.id);
        if (!dir)
            throw new Error('Its files are missing');
        return dir;
    }

    _discardRevision(ext, dir) {
        if (!dir)
            return;
        const mirror = this._mirrors.get(ext.id);
        if (mirror && dir.has_prefix(paths.dev))
            mirror.discard(dir);
    }

    /**
     * Imports a revision (phase one: nothing changes if this fails).
     *
     * @param {object} ext
     * @param {Gio.File} dir
     * @returns {Promise<object>} {module, manifest}
     */
    async _import(ext, dir) {
        const manifest = loadManifest(dir);
        if (manifest.id !== ext.id)
            throw new Error(`The manifest's id changed to ${manifest.id}`);
        if (!manifest.compatible)
            throw new Error(incompatibleReason(manifest));
        const entry = resolveInside(dir, manifest.entry);
        const module = await import(entry.get_uri());
        return {module, manifest};
    }

    // Phase two: the imported revision runs.
    async _activate(ext, dir, module, manifest) {
        let instance;
        const Default = module.default;
        if (typeof Default === 'function' && Default.prototype?.enable)
            instance = new Default();
        else if (Default && typeof Default.enable === 'function')
            instance = Default;
        else if (typeof module.enable === 'function')
            instance = {enable: module.enable, disable: module.disable};
        else
            throw new Error('The entry module exports no enable() (export default class { enable(ctx) {} disable() {} })');

        ext.metadata = manifest;
        ext.name = manifest.name;
        const ctx = new ExtensionContext(this, ext, dir);
        ext.ctx = ctx;
        this._crashGuard.setEnabling(ext.id);
        try {
            await instance.enable(ctx);
        } catch (e) {
            this._crashGuard.setEnabling(null);
            try {
                instance.disable?.();
            } catch {}
            ctx._destroy();
            ext.ctx = null;
            throw e;
        }
        this._crashGuard.setEnabling(null);
        ext.instance = instance;
        ext.module = module;
        ext.dir = dir;
        ext.state = State.ENABLED;
        ext.error = null;
        ext.loadedAt = nowIso();
        this.appendLog(ext, 'info', `enabled ${manifest.version} from ${dir.get_path()}`);
    }

    // Takes a running revision down: disable(), then what it made.
    _deactivate(ext) {
        const {instance, ctx} = ext;
        ext.instance = null;
        ext.ctx = null;
        if (instance) {
            try {
                instance.disable?.();
            } catch (e) {
                this.reportError(ext, e, 'disable()');
            }
        }
        ctx?._destroy();
        // Its controls must be gone even if it kept handles around.
        for (const control of [...ext.controls])
            this.controlUnregistered(ext, control);
    }

    async _enable(ext) {
        if (ext.state === State.ENABLED)
            return true;
        const manifest = this._readMetadata(ext);
        if (!manifest || !manifest.compatible) {
            this._emitChanged(ext.id);
            return false;
        }
        let dir = null;
        try {
            dir = this._stageRevision(ext);
            const {module, manifest: m} = await this._import(ext, dir);
            await this._activate(ext, dir, module, m);
            this._emitChanged(ext.id);
            return true;
        } catch (e) {
            this._discardRevision(ext, dir);
            ext.state = State.ERROR;
            ext.error = e.message;
            this.reportError(ext, e, 'enable');
            this._emitChanged(ext.id);
            return false;
        }
    }

    _disable(ext) {
        if (ext.instance || ext.ctx)
            this._deactivate(ext);
        const dir = ext.dir;
        ext.dir = null;
        this._discardRevision(ext, dir);
        if (ext.state !== State.INCOMPATIBLE)
            ext.state = State.DISABLED;
        ext.error = null;
        this._emitChanged(ext.id);
    }

    /**
     * Loads a new revision in place of the running one (two-phase).
     *
     * @param {object} ext
     * @param {Gio.File} dir
     * @returns {Promise<void>}
     */
    async _swap(ext, dir) {
        let imported;
        try {
            imported = await this._import(ext, dir);
        } catch (e) {
            // The running revision stays.
            this.reportError(ext, e, 'reload');
            throw e;
        }
        const old = ext.instance ? {dir: ext.dir, module: ext.module, manifest: ext.metadata} : null;
        if (old)
            this._deactivate(ext);
        try {
            await this._activate(ext, dir, imported.module, imported.manifest);
        } catch (e) {
            this.reportError(ext, e, 'enable');
            ext.state = State.ERROR;
            ext.error = e.message;
            if (old) {
                // Back to what worked.
                try {
                    await this._activate(ext, old.dir, old.module, old.manifest);
                    ext.lastError = `The new version failed to start: ${e.message}`;
                } catch (e2) {
                    this.reportError(ext, e2, 'enable (previous version)');
                }
            }
            throw e;
        }
        if (old && !old.dir.equal(dir))
            this._discardRevision(ext, old.dir);
    }

    // --- Controls of extensions ---

    controlRegistered(ext, control, placement) {
        ext.controls.add(control);
        this._registry.register(control);
        const entry = this._index.get(ext.id) ?? this._index.update(ext.id, {});
        const placed = entry.placedOnce ?? [];
        if (placed.includes(control.id))
            return;
        // New: shown somewhere, so it can be found.
        const zones = control.supportedZones;
        const inQs = zones.includes(Zone.QS_GRID);
        const inPanel = zones.includes(Zone.PANEL);
        let where = null;
        const placement_ = ['qs', 'panel', 'both', 'none'].includes(placement) ? placement : 'qs';
        if ((placement_ === 'qs' || placement_ === 'both') && inQs) {
            this._registry.place(control.id, Zone.QS_GRID);
            where = _('Quick Settings');
        }
        if ((placement_ === 'panel' || placement_ === 'both' || (placement_ === 'qs' && !inQs)) && inPanel) {
            this._registry.place(control.id, 'right');
            where = where ? _('the Top Bar and Quick Settings') : _('the Top Bar');
        }
        if (!where && placement_ !== 'none' && zones.includes(Zone.QS_TOP_ROW)) {
            this._registry.place(control.id, Zone.QS_TOP_ROW);
            where = _('Quick Settings');
        }
        this._index.update(ext.id, {placedOnce: [...placed, control.id]});
        if (where && !this._quietPlacement) {
            this._notify(_('Added %s to %s').format(control.name, where), '',
                [[_('Edit Layout…'), () => this._controls.editMode.enter()]]);
        }
    }

    controlUnregistered(ext, control) {
        ext.controls.delete(control);
        if (this._registry.get(control.id) === control)
            this._registry.unregister(control.id);
    }

    /**
     * @param {TurtleControl} control
     * @returns {object|null} {id, name, isLocal, autoReload} of its extension
     */
    extensionForControl(control) {
        const id = control?.extensionId ?? extensionIdOf(control?.id);
        const ext = id ? this._extensions.get(id) : null;
        if (!ext)
            return null;
        const entry = this._index.get(id);
        return {
            id,
            name: ext.name,
            categories: ext.metadata?.categories ?? [],
            isLocal: entry?.source?.type === 'local',
            autoReload: this._watchers.has(id),
        };
    }

    // --- Public operations (D-Bus, Settings, turtle-ext, context menus) ---

    _get(id) {
        const ext = this._extensions.get(id);
        if (!ext)
            throw new InstallError(`No extension ${id}`);
        return ext;
    }

    /**
     * @returns {object[]} every extension's description
     */
    list() {
        return [...this._extensions.keys()].sort().map(id => this.describe(id));
    }

    describe(id) {
        const ext = this._get(id);
        const entry = this._index.get(id) ?? {};
        const source = entry.source ?? {};
        return {
            id,
            name: ext.name,
            version: ext.metadata?.version ?? '',
            description: ext.metadata?.description ?? '',
            author: ext.metadata?.author ?? '',
            homepage: ext.metadata?.homepage ?? '',
            state: ext.state,
            error: ext.error ?? '',
            lastError: ext.lastError ?? '',
            enabled: entry.enabled !== false,
            sourceType: source.type ?? 'manual',
            path: source.type === 'local' ? source.path : (this._sourceDir(id)?.get_path() ?? ''),
            repo: source.repo ?? '',
            tag: source.tag ?? '',
            pinned: !!source.pinned,
            sha256: source.sha256 ?? '',
            disableUpdates: !!entry.disableUpdates,
            autoReload: this._watchers.has(id),
            updateAvailable: source.availableTag && source.availableTag !== source.tag
                ? source.availableTag : '',
            controls: [...ext.controls].map(c => c.id),
            loadedFrom: ext.dir?.get_path() ?? '',
        };
    }

    logs(id) {
        return [...this._get(id).logs];
    }

    enable(id) {
        const ext = this._get(id);
        return this._queue(id, async () => {
            this._index.update(id, {enabled: true, crashed: false});
            const ok = await this._enable(ext);
            this._syncWatcher(ext);
            if (!ok)
                throw new InstallError(ext.error ?? 'It failed to start');
        });
    }

    disable(id) {
        const ext = this._get(id);
        return this._queue(id, () => {
            this._index.update(id, {enabled: false});
            this._disable(ext);
            this._syncWatcher(ext);
        });
    }

    /**
     * Loads the extension again (a linked folder: from a new copy of it).
     *
     * @param {string} id
     * @returns {Promise<void>}
     */
    reload(id) {
        const ext = this._get(id);
        return this._queue(id, async () => {
            if (this._index.get(id)?.enabled === false) {
                // Off: just read its manifest again.
                this._readMetadata(ext);
                this._emitChanged(id);
                return;
            }
            this._readMetadata(ext);
            if (ext.state === State.INCOMPATIBLE) {
                this._disable(ext);
                ext.state = State.INCOMPATIBLE;
                throw new InstallError(ext.error);
            }
            if (!ext.instance) {
                const ok = await this._enable(ext);
                if (!ok)
                    throw new InstallError(ext.error ?? 'It failed to start');
                return;
            }
            const dir = this._stageRevision(ext);
            try {
                await this._swap(ext, dir);
                this.appendLog(ext, 'info', 'reloaded');
            } catch (e) {
                this._discardRevision(ext, dir);
                this._emitChanged(id);
                throw e;
            }
            this._emitChanged(id);
        });
    }

    /**
     * @param {string} id - a linked extension
     * @param {boolean} on - reload whenever its folder changes
     */
    setAutoReload(id, on) {
        const ext = this._get(id);
        const entry = this._index.get(id);
        if (entry?.source?.type !== 'local')
            throw new InstallError(`${id} isn't linked from a folder`);
        this._index.update(id, {autoWatch: !!on});
        this._syncWatcher(ext);
        this._emitChanged(id);
    }

    _syncWatcher(ext) {
        const entry = this._index.get(ext.id);
        const want = entry?.source?.type === 'local' && entry.autoWatch && entry.enabled !== false;
        const watcher = this._watchers.get(ext.id);
        if (want && !watcher) {
            const dir = Gio.File.new_for_path(entry.source.path);
            this._watchers.set(ext.id, new FolderWatcher(dir, () => {
                this.appendLog(ext, 'info', 'files changed: reloading');
                this.reload(ext.id).catch(() => {});
            }));
        } else if (!want && watcher) {
            watcher.destroy();
            this._watchers.delete(ext.id);
        }
    }

    /** @returns {object|null} the folder watcher of an extension (tests) */
    watcher(id) {
        return this._watchers.get(id) ?? null;
    }

    /**
     * @param {string} id
     * @param {boolean} disabled - no updates for it
     */
    setDisableUpdates(id, disabled) {
        this._get(id);
        this._index.update(id, {disableUpdates: !!disabled});
        this._emitChanged(id);
    }

    /**
     * Links a folder being developed (loaded from copies of it).
     *
     * @param {string} path
     * @param {object} [params]
     * @param {boolean} [params.confirm] - ask the user first
     * @returns {Promise<string>} the extension's id
     */
    async link(path, {confirm = true} = {}) {
        this._checkAllowed();
        const dir = Gio.File.new_for_path(path);
        const manifest = loadManifest(dir);
        const existing = this._index.get(manifest.id);
        if (existing && existing.source?.type !== 'local')
            throw new InstallError(`${manifest.id} is already installed (uninstall it first)`);
        if (confirm && !await confirmInstall({
            name: manifest.name, id: manifest.id, version: manifest.version,
            source: _('Folder %s').format(dir.get_path()), author: manifest.author,
        }))
            throw new InstallCancelled();
        return this._queue(manifest.id, async () => {
            const ext = this._extensions.get(manifest.id);
            if (ext)
                this._disable(ext);
            this._index.update(manifest.id, {
                enabled: true,
                name: manifest.name,
                version: manifest.version,
                activeDir: null,
                source: null,
            });
            this._index.update(manifest.id, {source: {type: 'local', path: dir.get_path(), installedAt: nowIso()}});
            const record = ext ?? this._addRecord(manifest.id);
            this._readMetadata(record);
            const ok = await this._enable(record);
            this._syncWatcher(record);
            this._emitChanged('');
            if (!ok)
                throw new InstallError(record.error ?? 'It failed to start');
            return manifest.id;
        });
    }

    /**
     * Installs (or updates) from a .turtle-ext file (a renamed ZIP).
     *
     * @param {string} path
     * @param {object} [params]
     * @param {string} [params.sha256] - required SHA-256 of the file
     * @param {boolean} [params.confirm]
     * @returns {Promise<string>} the extension's id
     */
    async installFile(path, {sha256 = null, confirm = true} = {}) {
        this._checkAllowed();
        const zip = Gio.File.new_for_path(path);
        if (!zip.get_basename().endsWith(PACKAGE_SUFFIX))
            throw new InstallError(`Turtle Extensions are installed from ${PACKAGE_SUFFIX} files`);
        const pin = normalizeSha256(sha256);
        const actual = await hashFile(zip);
        if (pin && pin !== actual)
            throw new InstallError(`The file's SHA-256 is ${actual}, expected ${pin}: refused`);
        const result = await installArchive(zip, {sha256: actual});
        return this._installed(result, {
            type: 'file',
            file: zip.get_basename(),
            sha256: result.sha256,
            installedAt: nowIso(),
        }, {confirm, sourceLabel: _('Extension file %s').format(zip.get_basename())});
    }

    _github_() {
        const base = this._settings.get_string('github-api-base') || 'https://api.github.com';
        if (!this._github || this._githubBase !== base) {
            this._github?.destroy();
            this._github = new GitHubClient({apiBase: base});
            this._githubBase = base;
        }
        return this._github;
    }

    /**
     * Installs from a GitHub repository's releases.
     *
     * @param {string} spec - owner/repo (latest release) or owner/repo@tag
     *   (pinned)
     * @param {object} [params]
     * @param {string} [params.sha256] - required SHA-256 of the ZIP asset
     * @param {boolean} [params.confirm]
     * @returns {Promise<string>} the extension's id
     */
    async installGitHub(spec, {sha256 = null, confirm = true} = {}) {
        this._checkAllowed();
        const {repo, tag} = parseGitHubSpec(spec);
        const pin = normalizeSha256(sha256);
        const github = this._github_();
        const cache = {};
        const latest = await github.getRelease(repo, tag, cache);
        // A pinned tag is that release, whatever it needs.
        const {release, asset, sha256: actual, result} =
            await this._fetchRunnable(repo, latest, {sha256: pin, fallback: !tag});
        const id = await this._installed(result, {
            type: 'github',
            repo,
            tag: release.tag_name,
            pinned: !!tag,
            assetName: asset.name,
            sha256: actual,
            sha256Pinned: !!pin,
            etagByUrl: cache,
            installedAt: nowIso(),
            lastCheckedAt: nowIso(),
        }, {
            confirm,
            sourceLabel: `github.com/${repo} ${release.tag_name}`,
            disableUpdates: !!tag,
        });
        return id;
    }

    /**
     * Downloads and unpacks a release. When this shell can't run it (it
     * needs a newer extension API), the newest older release it can run
     * instead: installing or updating never picks one that can't run.
     *
     * @param {string} repo
     * @param {object} release - the latest (or pinned) release
     * @param {object} params
     * @param {string} [params.expectedId]
     * @param {string} [params.sha256] - a pin (for release only)
     * @param {boolean} [params.fallback] - look at older releases
     * @param {string} [params.stopAt] - the installed tag: only releases
     *   listed before it
     * @returns {Promise<object>} {release, asset, sha256, result: what
     *   installArchive() unpacked, newest: release's when it was skipped};
     *   result.manifest.compatible is false when no release fits
     */
    async _fetchRunnable(repo, release, {expectedId = null, sha256 = null, fallback = true, stopAt = null} = {}) {
        const github = this._github_();
        const unpack = async (r, pin, id) => {
            const {zip, job, asset, sha256: actual} = await github.fetchReleaseZip(r, {sha256: pin});
            try {
                const result = await installArchive(zip, {expectedId: id, sha256: actual});
                return {release: r, asset, sha256: actual, result};
            } finally {
                try {
                    deleteRecursive(job);
                } catch {}
            }
        };
        const first = await unpack(release, sha256, expectedId);
        if (first.result.manifest.compatible || !fallback)
            return first;
        let list;
        try {
            list = await github.listReleases(repo);
        } catch (e) {
            console.log(`turtle-extensions: ${repo}: can't list releases: ${e.message}`);
            return first;
        }
        let tries = 0;
        for (const r of list) {
            if (r.tag_name === stopAt)
                break;
            if (r.tag_name === release.tag_name)
                continue;
            if (++tries > MAX_FALLBACK_RELEASES)
                break;
            let got;
            try {
                // eslint-disable-next-line no-await-in-loop
                got = await unpack(r, null, first.result.manifest.id);
            } catch (e) {
                console.log(`turtle-extensions: ${repo} ${r.tag_name}: ${e.message}`);
                continue;
            }
            if (got.result.manifest.compatible) {
                this._discardUnpacked(first.result);
                return {...got, newest: first.result};
            }
            this._discardUnpacked(got.result);
        }
        return first;
    }

    // Deletes an unpacked revision nothing uses.
    _discardUnpacked({manifest, dirName}) {
        const id = manifest.id;
        if (this._index.get(id)?.activeDir === dirName)
            return;
        try {
            deleteRecursive(paths.extensions.get_child(id).get_child(dirName));
        } catch {}
        try {
            if (listChildren(paths.extensions.get_child(id)).length === 0)
                paths.extensions.get_child(id).delete(null);
        } catch {}
    }

    // An archive was unpacked into extensions/<id>/<dirName>: confirm,
    // record and load it (hot, replacing a running version).
    async _installed({manifest, dirName}, source, {confirm, sourceLabel, disableUpdates = null}) {
        const id = manifest.id;
        const dirFile = paths.extensions.get_child(id).get_child(dirName);
        const existing = this._index.get(id);
        const cleanup = () => {
            if (this._index.get(id)?.activeDir !== dirName) {
                try {
                    deleteRecursive(dirFile);
                } catch {}
                try {
                    if (listChildren(paths.extensions.get_child(id)).length === 0)
                        paths.extensions.get_child(id).delete(null);
                } catch {}
            }
        };
        if (existing?.source?.type === 'local') {
            cleanup();
            throw new InstallError(`${id} is linked from a folder (uninstall it first)`);
        }
        if (!manifest.compatible) {
            cleanup();
            throw new InstallError(`${manifest.name}: ${incompatibleReason(manifest)}`);
        }
        if (confirm && !await confirmInstall({
            name: manifest.name, id, version: manifest.version,
            source: sourceLabel, author: manifest.author,
            update: !!existing,
        })) {
            cleanup();
            throw new InstallCancelled();
        }
        await this._queue(id, () => this._switchTo(id, dirName, source, {disableUpdates, manifest}));
        return id;
    }

    // Makes dirName the installed revision of id (loading it if enabled).
    async _switchTo(id, dirName, source, {disableUpdates = null, manifest = null, isUpdate = false} = {}) {
        const entry = this._index.get(id);
        const oldDir = entry?.activeDir ?? null;
        let ext = this._extensions.get(id);
        const changes = {
            name: manifest?.name ?? entry?.name ?? id,
            version: manifest?.version ?? entry?.version ?? '',
        };
        if (disableUpdates !== null)
            changes.disableUpdates = disableUpdates;
        const newSource = {...source};
        if (entry?.source?.tag && entry.source.tag !== source.tag)
            newSource.previousTag = entry.source.tag;
        if (!entry)
            this._index.update(id, {enabled: true, ...changes, source: newSource, activeDir: null});
        const dir = paths.extensions.get_child(id).get_child(dirName);

        if (!ext) {
            this._index.update(id, {...changes, source: newSource, activeDir: dirName});
            ext = this._addRecord(id);
            if (this._index.get(id).enabled !== false)
                await this._enable(ext);
            this._emitChanged('');
            if (ext.state === State.ERROR)
                throw new InstallError(`Installed, but it failed to start: ${ext.error}`);
            return;
        }

        if (oldDir === dirName) {
            // The same files again: just reload.
            this._index.update(id, {...changes, source: {...entry.source, ...newSource}});
            this._emitChanged(id);
            if (ext.instance) {
                await this._swap(ext, dir).catch(() => {});
            }
            return;
        }

        const running = !!ext.instance;
        if (running) {
            try {
                await this._swap(ext, dir);
            } catch (e) {
                // The old version runs again (or nothing did): the new
                // files go.
                try {
                    deleteRecursive(dir);
                } catch {}
                this._emitChanged(id);
                throw new InstallError(`The new version failed to start: ${e.message}`);
            }
        }
        this._index.update(id, {...changes, source: {...entry?.source ?? {}, ...newSource}, activeDir: dirName});
        this._readMetadata(ext);
        if (running)
            ext.state = State.ENABLED;
        // The replaced version waits in extensions-prev/ until the next
        // good start (a crash before that brings it back).
        if (oldDir) {
            const old = paths.extensions.get_child(id).get_child(oldDir);
            try {
                if (running || isUpdate) {
                    const prevParent = paths.previous.get_child(id);
                    deleteRecursive(prevParent);
                    ensureDir(prevParent);
                    if (old.query_exists(null))
                        old.move(prevParent.get_child(oldDir), Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
                    this._crashGuard.setPendingUpdate({id, fromDir: oldDir, toDir: dirName, tag: source.tag ?? null});
                } else {
                    deleteRecursive(old);
                }
            } catch (e) {
                console.log(`turtle-extensions: ${id}: can't keep the previous version: ${e.message}`);
            }
        }
        if (!running && this._index.get(id)?.enabled !== false && ext.state !== State.INCOMPATIBLE)
            await this._enable(ext);
        this._emitChanged(id);
    }

    /**
     * Uninstalls an extension (a linked folder is only unlinked) and
     * forgets where its controls were.
     *
     * @param {string} id
     */
    uninstall(id) {
        const ext = this._get(id);
        return this._queue(id, () => {
            const entry = this._index.get(id) ?? {};
            this._disable(ext);
            this._watchers.get(id)?.destroy();
            this._watchers.delete(id);
            this._mirrors.get(id)?.clear();
            this._mirrors.delete(id);
            const ids = new Set(entry.placedOnce ?? []);
            for (const zone of ['left', 'centerBefore', 'centerAfter', 'right', Zone.QS_GRID, Zone.QS_TOP_ROW]) {
                for (const cid of this._registry.zoneIds(zone)) {
                    if (cid.startsWith(controlId(id, '')))
                        ids.add(cid);
                }
            }
            for (const cid of ids)
                this._registry.forget(cid);
            if (entry.source?.type !== 'local') {
                for (const dir of [paths.extensions.get_child(id), paths.previous.get_child(id)]) {
                    try {
                        deleteRecursive(dir);
                    } catch (e) {
                        console.log(`turtle-extensions: ${id}: can't delete ${dir.get_path()}: ${e.message}`);
                    }
                }
            }
            try {
                deleteRecursive(paths.data.get_child(id));
            } catch {}
            this._stores.get(id)?.deleteFile();
            this._stores.delete(id);
            this._logs.delete(id);
            if (this._crashGuard.pendingUpdate?.id === id)
                this._crashGuard.setPendingUpdate(null);
            this._index.remove(id);
            this._extensions.delete(id);
            this._emitChanged('');
        });
    }

    _checkAllowed() {
        if (!global.settings.get_boolean('allow-extension-installation'))
            throw new InstallError(_('Installing extensions is turned off by your administrator'));
    }

    // --- Updates ---

    _scheduleUpdates() {
        if (this._updateId) {
            GLib.source_remove(this._updateId);
            this._updateId = 0;
        }
        const hours = this._settings.get_int('check-interval-hours');
        if (!this._settings.get_boolean('auto-update') || hours <= 0 || this._destroyed)
            return;
        // Hourly: whichever extension is due (staggered from login).
        const first = 120 + Math.floor(Math.random() * 480);
        this._updateId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, first, () => {
            this._updateId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, UPDATE_TICK_S, () => {
                this._autoUpdate().catch(() => {});
                return GLib.SOURCE_CONTINUE;
            });
            this._autoUpdate().catch(() => {});
            return GLib.SOURCE_REMOVE;
        });
    }

    // Updates every extension due for a check.
    async _autoUpdate() {
        if (this._updating || this._safeMode || !this._settings.get_boolean('auto-update'))
            return;
        this._updating = true;
        try {
            const hours = this._settings.get_int('check-interval-hours');
            for (const id of this._index.ids) {
                const entry = this._index.get(id);
                const last = entry?.source?.lastCheckedAt
                    ? GLib.DateTime.new_from_iso8601(entry.source.lastCheckedAt, null)?.to_unix() ?? 0 : 0;
                if (GLib.get_real_time() / 1e6 - last < hours * 3600)
                    continue;
                try {
                    // eslint-disable-next-line no-await-in-loop
                    const update = await this._checkOne(id);
                    if (update && this._autoUpdates(id))
                        // eslint-disable-next-line no-await-in-loop
                        await this.update(id);
                } catch (e) {
                    console.log(`turtle-extensions: ${id}: update check failed: ${e.message}`);
                    if (this._github?.rateLimitedUntil > Date.now())
                        break;
                }
                // eslint-disable-next-line no-await-in-loop
                await new Promise(r => GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 30, () => r() ?? GLib.SOURCE_REMOVE));
            }
        } finally {
            this._updating = false;
        }
    }

    _autoUpdates(id) {
        const entry = this._index.get(id);
        return this._settings.get_boolean('auto-update') && !entry?.disableUpdates &&
            !entry?.source?.pinned;
    }

    /**
     * Looks for a newer release of one GitHub extension.
     *
     * @param {string} id
     * @returns {Promise<object|null>} {id, current, latest} when there's one
     */
    async _checkOne(id) {
        const entry = this._index.get(id);
        const source = entry?.source;
        if (source?.type !== 'github')
            return null;
        const cache = {...source.etagByUrl ?? {}};
        const release = await this._github_().getRelease(source.repo, source.pinned ? source.tag : null, cache);
        const latest = release.tag_name;
        const available = latest !== source.tag && latest !== source.skipTag ? latest : null;
        this._index.update(id, {
            source: {etagByUrl: cache, lastCheckedAt: nowIso(), availableTag: available},
        });
        this._emitChanged(id);
        return available ? {id, current: source.tag, latest} : null;
    }

    /**
     * Checks every GitHub extension now (Check Now).
     *
     * @returns {Promise<object[]>} {id, current, latest} per available
     *   update
     */
    async checkUpdates() {
        const updates = [];
        for (const id of this._index.ids) {
            // eslint-disable-next-line no-await-in-loop
            const update = await this._checkOne(id).catch(e => {
                const ext = this._extensions.get(id);
                if (ext)
                    this.appendLog(ext, 'warning', `update check failed: ${e.message}`);
                if (e.until)
                    throw e;
                return null;
            });
            if (update)
                updates.push(update);
        }
        return updates;
    }

    /**
     * Installs the newest release of a GitHub extension (or of every one
     * with an update, without id).
     *
     * @param {string} [id]
     * @returns {Promise<string[]>} the ids updated
     */
    async update(id = '') {
        if (!id) {
            const updated = [];
            for (const eid of this._index.ids) {
                const entry = this._index.get(eid);
                if (entry?.source?.type !== 'github' || entry.source.pinned)
                    continue;
                // eslint-disable-next-line no-await-in-loop
                if (await this._updateOne(eid).catch(() => false))
                    updated.push(eid);
            }
            return updated;
        }
        this._get(id);
        return await this._updateOne(id) ? [id] : [];
    }

    async _updateOne(id) {
        const entry = this._index.get(id);
        const source = entry?.source;
        if (source?.type !== 'github')
            throw new InstallError(`${id} isn't installed from GitHub`);
        const github = this._github_();
        const cache = {...source.etagByUrl ?? {}};
        const latest = await github.getRelease(source.repo, source.pinned ? source.tag : null, cache);
        if (latest.tag_name === source.tag) {
            this._index.update(id, {source: {etagByUrl: cache, lastCheckedAt: nowIso(), availableTag: null}});
            return false;
        }
        const pin = source.pinned && source.sha256Pinned ? source.sha256 : null;
        const fetched = await this._fetchRunnable(source.repo, latest, {
            expectedId: id,
            sha256: pin,
            fallback: !source.pinned,
            stopAt: source.tag,
        });
        const {release, asset, sha256, result} = fetched;
        const ext = this._extensions.get(id);
        if (!result.manifest.compatible) {
            // Nothing newer it can run: not tried again until a newer
            // release.
            this._discardUnpacked(result);
            this._index.update(id, {source: {etagByUrl: cache, lastCheckedAt: nowIso(),
                skipTag: latest.tag_name, availableTag: null}});
            this._emitChanged(id);
            throw new InstallError(`${latest.tag_name}: ${incompatibleReason(result.manifest)}`);
        }
        if (ext && release !== latest)
            this.appendLog(ext, 'info', `${latest.tag_name} needs extension API ${fetched.newest.manifest.apiVersion}; ${release.tag_name} is the newest release this Turtle Shell runs`);
        if (ext)
            this.appendLog(ext, 'info', `updating ${source.tag} → ${release.tag_name}`);
        try {
            await this._queue(id, () => this._switchTo(id, result.dirName, {
                ...source,
                tag: release.tag_name,
                assetName: asset.name,
                sha256,
                etagByUrl: cache,
                lastCheckedAt: nowIso(),
                availableTag: null,
                // A newer release it can't run isn't offered again.
                skipTag: release !== latest ? latest.tag_name : null,
                updatedAt: nowIso(),
            }, {manifest: result.manifest, isUpdate: true}));
        } catch (e) {
            // Not tried again every day.
            this._index.update(id, {source: {skipTag: latest.tag_name, availableTag: null}});
            this._emitChanged(id);
            throw e;
        }
        return true;
    }

    // --- Elsewhere ---

    /** Opens Turtle Settings → Extensions. */
    openSettings() {
        import('../spotlightItems.js').then(({openTurtleSettings}) =>
            openTurtleSettings('extensions')).catch(e =>
            console.log(`turtle-extensions: can't open Settings: ${e.message}`));
    }

    _notify(title, body = '', actions = []) {
        if (this._destroyed)
            return;
        try {
            const source = MessageTray.getSystemSource();
            const notification = new MessageTray.Notification({
                source,
                title,
                body,
                isTransient: actions.length === 0,
            });
            for (const [label, callback] of actions)
                notification.addAction(label, callback);
            source.addNotification(notification);
        } catch (e) {
            console.log(`turtle-extensions: can't notify: ${e.message}`);
        }
    }

    _emitChanged(id) {
        if (this._destroyed)
            return;
        this.emit('extension-changed', id);
        this._dbus?.emitChanged(id);
    }

    // --- Shutdown ---

    _shutdown() {
        for (const store of this._stores.values()) {
            if (store.dirty)
                store.flush();
        }
        this._crashGuard.shutdown();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        for (const id of ['_graceId', '_updateId']) {
            if (this[id]) {
                GLib.source_remove(this[id]);
                this[id] = 0;
            }
        }
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.disconnectObject(this);
        for (const watcher of this._watchers.values())
            watcher.destroy();
        this._watchers.clear();
        for (const ext of this._extensions.values()) {
            if (ext.instance || ext.ctx)
                this._deactivate(ext);
        }
        for (const mirror of this._mirrors.values())
            mirror.clear();
        this._shutdown();
        this._dbus?.destroy();
        this._dbus = null;
        this._github?.destroy();
    }
}
