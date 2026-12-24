// turtle-shell: drop files from apps onto dock icons ("adopted helper window").
//
// Stock mutter cancels a client drag that is released over shell chrome, so
// the dock can't be a drop target by itself. Instead:
//  - A small GTK4 process (data/turtle-dock-drop-helper.js) is started through
//    Meta.WaylandClient. Its window is invisible and has a GtkDropTarget.
//  - Its MetaWindowActor is moved out of global.window_group into a
//    single-child holder just above the dock, so it stays above the dock
//    through restacks and in the overview.
//  - It is kept over the dash and is inhibit_mapped() (not shown, not
//    pickable, not an X11 drop candidate) except while a drag is in progress
//    and the dock is shown. Clicks on the dock never reach it.
//  - The helper reports hover positions and drops over a pipe. We map them to
//    the dock icon below, highlight it, and open the files with its app.
//    Files dropped on a pinned folder (or a drive) are copied or moved into
//    it by the helper (like Files does), files dropped on the trash are
//    trashed by it; folders dropped on the pin slot get pinned.
//  - The same helper process draws the folder popup (dockFolders.js). Its
//    window is told apart by title and handed over ('popup-window'), and
//    messages this file doesn't handle are passed on ('helper-message').
//
// Window type: UTILITY, made "above". Like DOCK and DESKTOP it never takes
// focus and is kept out of window lists, and since the dock reserves no strut
// it isn't pushed off its position. Unlike DOCK it is an X11 drop target, and
// unlike DESKTOP (a fallback candidate) it wins over windows below the dock,
// so XWayland sources can drop on it too. See
// docs/research/deep/dnd/prototype-notes.md.
//
// Everything here is optional: failures only log `turtle-dock-drop:` warnings.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Signals from '../../misc/signals.js';
import * as Main from '../main.js';
import {userTime} from './dockPlaces.js';

const HELPER_NAME = 'turtle-dock-drop-helper.js';
const DROP_TITLE = 'turtle-dock-drop';
const POPUP_TITLE = 'turtle-dock-popup';
const WINDOW_TYPE = Meta.WindowType.UTILITY;

const LINGER_TIME = 800; // ms the helper stays mapped after a drag, for the drop
const START_TIMEOUT = 10000; // ms to wait for the helper's window
const RESTART_DELAY = 2000; // ms
const MAX_RESTARTS = 3;
const EDGE_SIZE = 2; // px at the bottom edge that reveal a hidden dock mid-drag

/**
 * @param {Shell.App} app
 * @returns {boolean} whether the app can be launched with files
 */
export function canOpenFiles(app) {
    const info = app?.app_info;
    return !!info && (info.supports_uris() || info.supports_files());
}

export class DockDrop extends Signals.EventEmitter {
    /**
     * @param {Dock} dock - Main.dock
     * @param {object} [params]
     * @param {Meta.WindowType} [params.windowType] - for experiments
     * @param {string} [params.helperPath] - for tests
     */
    constructor(dock, params = {}) {
        super();

        this._dock = dock;
        this._windowType = params.windowType ?? WINDOW_TYPE;
        this._helperPath = params.helperPath ??
            GLib.build_filenamev([global.datadir, HELPER_NAME]);

        this._client = null;
        this._proc = null;
        this._window = null;
        this._ready = false;
        this._mapped = false;
        this._windowRect = null;
        this._sentTargets = null;
        this._hover = null;
        this._restarts = 0;
        this._dragActive = false;
        this._lingerId = 0;
        this._restartId = 0;
        this._startTimeoutId = 0;
        this._writing = false;
        this._queue = [];

        // Opacity 0: the helper is never seen, but is still picked for input.
        this._holder = new Clutter.Actor({name: 'turtleDockDropHolder', opacity: 0});
        Main.layoutManager.uiGroup.insert_child_above(this._holder, dock);

        const queueSync = () => this._queueSync();
        this._dnd = global.backend.get_dnd();
        this._dndIds = [
            this._dnd.connect('dnd-enter', () => this._onDragBegin()),
            this._dnd.connect('dnd-position-change',
                (_dnd, x, y) => this._onDragMotion(x, y)),
            this._dnd.connect('dnd-leave', () => this._onDragEnd()),
        ];
        dock.connectObject(
            'notify::translation-y', () => {
                if (this._dragActive)
                    this._queueSync();
            },
            'notify::visible', queueSync,
            'destroy', () => this.destroy(),
            this);
        dock.dash.connectObject(
            'notify::allocation', queueSync,
            'notify::visible', queueSync,
            this);
        // The dash spans the dock; its icons move inside this container.
        dock.dash._dashContainer.connectObject('notify::allocation', queueSync, this);
        Main.sessionMode.connectObject('updated', queueSync, this);
        Main.layoutManager.connectObject('monitors-changed', queueSync, this);

        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete',
                () => this._startHelper(), this);
        } else {
            this._startHelper();
        }
    }

    /** @returns {Meta.Window|null} the helper's window, once adopted */
    get window() {
        return this._window;
    }

    /** @returns {boolean} whether the helper's window can receive drops now */
    get mapped() {
        return this._mapped;
    }

    /** @returns {boolean} whether the helper is running and listening */
    get ready() {
        return this._ready;
    }

    /** @returns {Clutter.Actor} the holder of the drop window */
    get holder() {
        return this._holder;
    }

    _warn(message) {
        console.warn(`turtle-dock-drop: ${message}`);
    }

    _startHelper() {
        this._restartId = 0;

        const gjs = GLib.find_program_in_path('gjs');
        if (!gjs || !GLib.file_test(this._helperPath, GLib.FileTest.EXISTS)) {
            this._warn(`helper not found (gjs: ${gjs}, ${this._helperPath}); ` +
                'dropping files on the dock is off');
            return;
        }

        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
        });
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        // A transparent surface: no GL context, no accessibility bus.
        launcher.setenv('GSK_RENDERER', 'cairo', true);
        launcher.setenv('GTK_A11Y', 'none', true);
        // Return large freed folder-thumbnail buffers straight to the OS.
        launcher.setenv('MALLOC_MMAP_THRESHOLD_', '131072', false);

        try {
            this._client = Meta.WaylandClient.new_subprocess(global.context,
                launcher, [gjs, '-m', this._helperPath]);
            // Our copy of the helper's Wayland socket (else open until the
            // garbage collector runs).
            launcher.close();
        } catch (e) {
            this._warn(`could not start the helper: ${e.message}`);
            this._scheduleRestart();
            return;
        }

        const proc = this._client.get_subprocess();
        this._proc = proc;
        this._cancellable = new Gio.Cancellable();
        this._stdin = proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({
            base_stream: proc.get_stdout_pipe(),
            close_base_stream: true,
        });
        this._readLine(this._stdout, this._cancellable);
        proc.wait_async(this._cancellable, () => this._onHelperExit(proc));

        global.display.connectObject('window-created',
            (_display, window) => this._onWindowCreated(window), this);
        this._startTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            START_TIMEOUT, () => {
                this._startTimeoutId = 0;
                this._warn('the helper did not show a window; stopping it');
                proc.force_exit();
                return GLib.SOURCE_REMOVE;
            });
    }

    _scheduleRestart() {
        if (this._destroyed || this._restartId)
            return;
        if (this._restarts >= MAX_RESTARTS) {
            this._warn('giving up on the helper; dropping files on the dock is off');
            return;
        }
        this._restarts++;
        this._restartId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESTART_DELAY,
            () => {
                this._startHelper();
                return GLib.SOURCE_REMOVE;
            });
    }

    _stopHelper() {
        this._cancellable?.cancel();
        this._cancellable = null;
        global.display.disconnectObject(this);
        if (this._startTimeoutId) {
            GLib.source_remove(this._startTimeoutId);
            this._startTimeoutId = 0;
        }
        this._proc?.force_exit();
        this._proc = null;
        this._client = null;
        this._stdin = null;
        this._stdout = null;
        this._ready = false;
        this._writing = false;
        this._queue = [];
        this._sentTargets = null;
        this._popupWindow = null;
    }

    _onHelperExit(proc) {
        if (proc !== this._proc)
            return;
        const status = proc.get_if_signaled()
            ? `signal ${proc.get_term_sig()}`
            : `status ${proc.get_exit_status()}`;
        this._warn(`the helper exited (${status})`);
        this._stopHelper();
        this._scheduleRestart();
    }

    _onWindowCreated(window) {
        if (!this._client || window.get_client_type() !== Meta.WindowClientType.WAYLAND ||
            !this._client.owns_window(window))
            return;

        // The helper has two toplevels: the drop window first, then the
        // popup. Their titles may not be known yet. Anything else (e.g. a
        // GTK tooltip) is left to mutter.
        const title = window.get_title();
        if (window.get_window_type() !== Meta.WindowType.NORMAL ||
            (title && title !== DROP_TITLE && title !== POPUP_TITLE))
            return;
        if (title === POPUP_TITLE || (!title && this._window)) {
            if (!this._popupWindow) {
                this._popupWindow = window;
                window.connectObject('unmanaged', () => {
                    window.disconnectObject(this);
                    if (this._popupWindow === window)
                        this._popupWindow = null;
                }, this);
                this.emit('popup-window', window);
            }
            return;
        }
        if (this._window)
            return;

        if (this._startTimeoutId) {
            GLib.source_remove(this._startTimeoutId);
            this._startTimeoutId = 0;
        }

        // Before the first map: never focused, never listed. It has to map
        // once to get a buffer (and an input region); the holder hides it
        // until it is inhibited.
        this._mapped = true;
        this._shownOnce = false;
        this._holder.hide();
        window._turtleUnmanaged = true; // virtualWorkspaces.js leaves it alone
        window.set_type(this._windowType);
        window.hide_from_window_list();
        window.stick();
        this._dock.ignoreWindow(window);

        const actor = window.get_compositor_private();
        actor.get_parent()?.remove_child(actor);
        this._holder.add_child(actor);
        actor.connectObject('notify::visible', () => this._queueSync(), this);

        this._window = window;
        this._windowRect = null;
        window.connectObject('shown', () => {
            if (this._shownOnce)
                return;
            this._shownOnce = true;
            // Only now is it in mutter's stack (raising it earlier fails
            // an assertion in meta_window_set_stack_position_no_sync).
            window.make_above();
            this._queueSync();
        }, 'unmanaged', () => {
            window.disconnectObject(this);
            if (this._window === window) {
                this._window = null;
                this._mapped = false;
            }
        }, this);
        this._queueSync();
    }

    _readLine(stream, cancellable) {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            let line;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    this._warn(`reading from the helper failed: ${e.message}`);
                return;
            }
            if (line === null || cancellable.is_cancelled())
                return; // EOF; wait_async reports the exit

            try {
                this._onMessage(JSON.parse(line));
            } catch (e) {
                this._warn(`bad message from the helper: ${e.message}`);
            }
            this._readLine(s, cancellable);
        });
    }

    /**
     * Sends a message to the helper (see the protocol in the helper). Dropped
     * if the helper isn't running; a restarted helper says 'helper-ready'.
     *
     * @param {object} message
     */
    send(message) {
        if (!this._stdin)
            return;
        // Only the newest target list matters.
        if (message.targets)
            this._queue = this._queue.filter(m => !m.targets);
        this._queue.push(message);
        this._flushWrite();
    }

    _flushWrite() {
        if (this._writing || this._queue.length === 0 || !this._stdin)
            return;

        const text = this._queue.map(m => `${JSON.stringify(m)}\n`).join('');
        const bytes = new GLib.Bytes(new TextEncoder().encode(text));
        const stdin = this._stdin;
        this._queue = [];
        this._writing = true;
        stdin.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, this._cancellable,
            (s, res) => {
                if (stdin !== this._stdin)
                    return;
                this._writing = false;
                try {
                    s.write_bytes_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        this._warn(`writing to the helper failed: ${e.message}`);
                    return;
                }
                this._flushWrite();
            });
    }

    _onMessage(message) {
        switch (message.event) {
        case 'ready':
            this._ready = true;
            this._restarts = 0;
            console.log('turtle-dock-drop: helper ready');
            if (this._dragActive)
                this._sendTargets();
            this.emit('helper-ready');
            break;
        case 'enter':
        case 'motion':
            this._dock.setExternalDrag(true);
            this._dock.folders?.setDragHasFolders(!!message.dirs);
            this._setHover(this._hitTest(message.x, message.y));
            // Items can move mid-drag (e.g. the pin slot appears).
            this._sendTargets();
            break;
        case 'leave':
            this._setHover(null);
            this._dock.setExternalDrag(false);
            this._dock.folders?.setDragHasFolders(false);
            break;
        case 'drop':
            this._onDrop(message);
            break;
        case 'file-op':
            if (message.ok) {
                console.log(`turtle-dock-drop: ${message.action} of ${message.count} ` +
                    `item(s) into ${message.dest} done`);
            } else {
                this._warn(`${message.action} into ${message.dest} failed: ${message.error}`);
            }
            this.emit('helper-message', message);
            break;
        default:
            this.emit('helper-message', message);
        }
    }

    // Maps a helper-window position to the dock item below it. Whether a
    // folder or the pin slot takes the files depends on them, so the helper
    // decides that; the dock only highlights them.
    _hitTest(x, y) {
        if (!this._window)
            return null;
        const frame = this._window.get_frame_rect();
        const sx = frame.x + x, sy = frame.y + y;
        const hit = this._dock.getDropTargets().find(({rect}) =>
            sx >= rect.x && sx < rect.x + rect.width &&
            sy >= rect.y && sy < rect.y + rect.height);
        if (!hit)
            return null;
        return {...hit, accepts: hit.kind !== 'app' || canOpenFiles(hit.app)};
    }

    _setHover(hit) {
        if (this._hover?.item === hit?.item)
            return;

        if (this._hover) {
            const {item, icon, dragLabel} = this._hover;
            item.disconnectObject(this);
            if (dragLabel) {
                item.setDragLabel(null);
            } else {
                icon.set_hover(false);
                item.hideLabel();
            }
        }
        this._hover = hit;
        if (hit) {
            // The dash can rebuild its items mid-drag.
            hit.item.connectObject('destroy', () => {
                if (this._hover?.item === hit.item)
                    this._hover = null;
            }, this);
            // Apps that can open files light up like on hover; the others
            // only show their name (and GTK shows a no-drop cursor). The
            // trash says what a drop does.
            if (hit.dragLabel) {
                hit.item.setDragLabel(hit.dragLabel);
            } else {
                if (hit.accepts)
                    hit.icon.set_hover(true);
                hit.item.showLabel();
            }
        }
        this.emit('hover-changed', hit?.app ?? null, hit?.accepts ?? false);
    }

    _onDrop({x, y, uris, kind, uri, action}) {
        const hit = this._hitTest(x, y);
        this._setHover(null);
        this._dock.setExternalDrag(false);
        this._dock.folders?.setDragHasFolders(false);

        if (!hit?.accepts || !Array.isArray(uris) || uris.length === 0)
            return;
        if (kind !== (hit.kind ?? 'app')) {
            this._warn(`drop on ${kind ?? 'app'} but the dock has ${hit.kind} there`);
            return;
        }

        switch (hit.kind) {
        case 'app':
            console.log(`turtle-dock-drop: opening ${uris.length} item(s) with ${hit.app.id}`);
            this.emit('files-dropped', hit.app, uris);
            this._launchApp(hit.app, uris);
            break;
        case 'folder':
            // The helper copies or moves them.
            console.log(`turtle-dock-drop: ${action} ${uris.length} item(s) into ${uri}`);
            this.emit('folder-drop', uri, uris, action);
            break;
        case 'trash':
            // The helper trashes them.
            console.log(`turtle-dock-drop: trashing ${uris.length} item(s)`);
            this.emit('trash-drop', uris);
            break;
        case 'pin':
            console.log(`turtle-dock-drop: pinning ${uris.length} folder(s)`);
            this.emit('pin-drop', uris);
            this._dock.folders?.pin(uris);
            break;
        }
    }

    // Tests replace this.
    _launchApp(app, uris) {
        try {
            // A helper message, not an event: launched with 0, an app
            // already running behind a window posts "is ready" instead of
            // coming up (userTime()).
            const context = global.create_app_launch_context(userTime(), -1);
            app.app_info.launch_uris(uris, context);
            if (Main.overview.visible)
                Main.overview.hide();
        } catch (e) {
            this._warn(`could not open files with ${app.id}: ${e.message}`);
        }
    }

    _onDragBegin() {
        if (this._lingerId) {
            GLib.source_remove(this._lingerId);
            this._lingerId = 0;
        }
        this._dragActive = true;
        // Show the dock for the whole drag (it may be hidden by a window).
        if (this._canShow(false))
            this._dock.setFileDrag(true);
        console.log(`turtle-dock-drop: drag began (dock shown: ${this._dock.isShown}, ` +
            `can show: ${this._canShow()})`);
        this._sync();
    }

    _onDragMotion(x, y) {
        if (this._dock.isShown || !this._canShow(false))
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        if (y >= monitor.y + monitor.height - EDGE_SIZE &&
            x >= monitor.x && x < monitor.x + monitor.width)
            this._dock.revealForDrag();
    }

    _onDragEnd() {
        this._setHover(null);
        this._dock.setExternalDrag(false);
        this._dock.folders?.setDragHasFolders(false);
        if (this._lingerId)
            GLib.source_remove(this._lingerId);
        // The drop reaches the helper after dnd-leave; stay mapped for it.
        this._lingerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LINGER_TIME, () => {
            this._lingerId = 0;
            this._dragActive = false;
            this._dock.setFileDrag(false);
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _canShow(needShown = true) {
        return Main.sessionMode.dockFileDrop && !Main.sessionMode.isLocked &&
            this._dock.visible && this._dock.dash.visible &&
            (!needShown || this._dock.isShown);
    }

    _queueSync() {
        if (this._syncId)
            return;
        const laters = global.compositor.get_laters();
        this._syncId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            delete this._syncId;
            this._sync();
            return false;
        });
    }

    _sync() {
        // Placing a Wayland window before its first map keeps it from mapping.
        if (!this._window || !this._shownOnce)
            return;

        const {uiGroup} = Main.layoutManager;
        if (this._holder.get_previous_sibling() !== this._dock)
            uiGroup.set_child_above_sibling(this._holder, this._dock);

        const dash = this._dock.dashRect;
        const rect = {
            x: Math.round(dash.x),
            y: Math.round(dash.y),
            width: Math.round(dash.width),
            height: Math.round(dash.height),
        };
        const valid = rect.width > 0 && rect.height > 0;
        const old = this._windowRect;
        if (valid && (!old || old.x !== rect.x || old.y !== rect.y ||
                      old.width !== rect.width || old.height !== rect.height)) {
            this._window.move_resize_frame(false,
                rect.x, rect.y, rect.width, rect.height);
            this._windowRect = rect;
        }
        if (this._dragActive)
            this._sendTargets();
        this._setMapped(valid && this._dragActive && this._canShow());
        // After the first map, show the holder once inhibit_mapped() took.
        // Until mutter actually hides the window (it defers that, e.g.
        // during a workspace switch), hide the holder so the invisible
        // window can't swallow clicks on the dock.
        if (this._mapped || !this._window.get_compositor_private().visible)
            this._holder.show();
        else
            this._holder.hide();
    }

    _setMapped(mapped) {
        if (this._mapped === mapped || !this._window)
            return;
        this._mapped = mapped;
        console.log(`turtle-dock-drop: ${mapped ? 'mapped' : 'unmapped'}`);
        if (mapped)
            this._window.uninhibit_mapped();
        else
            this._window.inhibit_mapped();
    }

    _sendTargets() {
        if (!this._ready || !this._windowRect)
            return;
        const origin = this._windowRect;
        const targets = this._dock.getDropTargets()
            .filter(({kind, app}) => kind !== 'app' || canOpenFiles(app))
            .map(({kind, uri, rect}) => ({
                x: Math.round(rect.x - origin.x),
                y: Math.round(rect.y - origin.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                kind,
                ...uri ? {uri} : {},
            }));
        const key = JSON.stringify(targets);
        if (key === this._sentTargets)
            return;
        this._sentTargets = key;
        this.send({targets});
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        this._dndIds.forEach(id => this._dnd.disconnect(id));
        this._dock.disconnectObject(this);
        this._dock.dash.disconnectObject(this);
        this._dock.dash._dashContainer.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        if (this._syncId)
            global.compositor.get_laters().remove(this._syncId);
        delete this._syncId;
        for (const id of [this._lingerId, this._restartId])
            if (id)
                GLib.source_remove(id);
        this._lingerId = this._restartId = 0;

        this._setHover(null);
        this._dock.setFileDrag(false);
        const window = this._window;
        this._window = null;
        if (window) {
            window.disconnectObject(this);
            const actor = window.get_compositor_private();
            if (actor?.get_parent() === this._holder) {
                this._holder.remove_child(actor);
                global.window_group.add_child(actor);
            }
        }
        this._stopHelper();
        this._holder.destroy();
    }
}
