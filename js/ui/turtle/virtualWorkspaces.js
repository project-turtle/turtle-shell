// turtle-shell: independent workspaces per monitor ("virtual workspaces").
//
// Prototype. Design (docs/research/deep/SUMMARY.md, section 1):
//  - mutter keeps exactly two real workspaces: STAGE (index 0, always
//    active) and PARK (index 1, never shown). Every monitor shows the windows
//    of its own current virtual workspace on STAGE. Windows of hidden virtual
//    workspaces are "parked" on PARK.
//  - The shell owns the model: which virtual workspace each top-level window
//    belongs to, and which one each monitor shows. Transients follow their
//    root window (mutter moves transients with their parent).
//  - Activation of a parked window (alt-tab, dock, notifications,
//    xdg-activation, _NET_ACTIVE_WINDOW) is caught synchronously on
//    notify::user-time, which mutter emits before it raises and focuses the
//    window: the window's monitor switches to its virtual workspace first.
//    The switch then plays as a slide from the workspace it left, like
//    stock GNOME animates every workspace change (the windows are already
//    in place under the overlay).
//  - launchOn() opens a new window of an app on a given workspace (apps
//    dropped on a workspace in the overview). The workspace is kept for it
//    (even a new, empty one) until the window comes, which then goes there
//    instead of the current workspace. It opens there quietly: until it is
//    first focused (at most LAUNCH_TIMEOUT_MS), isLaunching() keeps the
//    "is ready" notification away, and the launch's own activation doesn't
//    switch the monitor to it.
//  - Moving a window to another workspace with the keyboard (moveWindow())
//    takes the user along: the window stays where it is on screen while the
//    workspaces slide behind it, like in stock GNOME.
//  - Switch order: show the new windows, focus one, then hide the old ones.
//  - Like GNOME's dynamic workspaces, an empty workspace disappears once the
//    monitor shows another one (in the overview too); there is always one
//    empty workspace at the end of each monitor. A window can also be
//    dropped between two workspaces, making a new one there (insert).
//  - Monitors are known by name (vendor, product and serial, else the
//    connector). When a monitor is unplugged, its workspaces are added after
//    the workspaces of the monitor its windows land on; when it comes back,
//    it gets its windows and its current workspace back.
//  - New windows are left where mutter puts them (STAGE, or their parent's
//    workspace for dialogs) and join their monitor's current virtual
//    workspace at their first map.
//  - Guards: a stray real switch to PARK is undone before the next frame,
//    never from inside mutter's own workspace activation (re-entering it
//    recurses: mutter re-activates the window it was focusing). If mutter
//    switched to focus a parked window, that window is revealed instead.
//    The workspace count is pinned to 2, and windows that mutter or X11
//    clients move between STAGE and PARK behind our back are reconciled.
//
// Signals (for indicators and the dock):
//  - 'changed': a monitor's current workspace, its workspace count or the
//    window model changed. Emitted once, before the next frame.
//  - 'progress' (monitor): a switch animation or swipe moved; read
//    getProgress(monitor), or getBlend(monitor) for the two workspaces it
//    is between. Chrome that depends on a workspace's windows (the top
//    bar's look, the dock) follows it 1:1 (switchProgress.js), using
//    isSwitching() and isWindowOnWorkspace().
//  - 'window-moved' (window): moveWindow() or moveWindowTo() moved it to
//    another workspace (the overview drops its preview there right away).
//  - 'swipe-end' (monitor, index, duration): a swipe in the overview ended;
//    the monitor switches to index (its views ease there over duration).
//  - 'renumbered' (monitor, map): workspaces of the monitor were removed or
//    inserted; map[old index] is the new index, or -1 for a removed one.
//    Emitted as it happens (before any window moves into an inserted
//    workspace), so views can move their per-workspace actors along
//    (workspacesView.js, workspaceStrip.js) instead of rebuilding them.
//
// A workspace strip with a drag over it holds off the removal of its
// monitor's empty workspaces (holdCompaction()) until the drag leaves, so
// thumbnails never renumber under the pointer.
//
// Log lines are prefixed with "turtle-vws:" so they are easy to find with
// `turtlectl logs`.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from '../background.js';
import * as Main from '../main.js';
import * as Signals from '../../misc/signals.js';
import * as SwipeTracker from '../swipeTracker.js';
import * as SwitchSeam from './switchSeam.js';

const STAGE_INDEX = 0;
const PARK_INDEX = 1;

// The highest virtual workspace a monitor can switch to is one past the last
// non-empty one (like GNOME's dynamic workspaces), capped here.
const MAX_WORKSPACES = 9;

const SWITCH_DURATION = 250;
const FIRST_MAP_TIMEOUT_MS = 1500;
// How long a workspace waits for the window of an app launched onto it.
const LAUNCH_TIMEOUT_MS = 15000;

const MANAGED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.MENU,
    Meta.WindowType.SPLASHSCREEN,
];

// Whether per-monitor workspaces are on (turtle mode, or
// TURTLE_PER_MONITOR_WORKSPACES=1 in other modes for tests).
export function isEnabled() {
    return (Main.sessionMode.perMonitorWorkspaces ||
            GLib.getenv('TURTLE_PER_MONITOR_WORKSPACES') === '1') &&
        Main.sessionMode.hasWorkspaces;
}

// Kinds of window that can be tag-along windows.
const TAG_ALONG_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.UTILITY,
];

/**
 * A "tag-along window": a window the user put on every workspace (window
 * menu "Tag Along"), so it follows to whichever workspace its monitor
 * shows. The engine leaves it alone (it is on screen whatever workspace is
 * shown); the overview keeps a place for it on every workspace of its
 * monitor and glides it between them (workspace.js, workspacesView.js),
 * the workspace strip leaves it out, and the desktop's
 * switch animation keeps it in place, behind the windows above it
 * (_buildAnimation()). Not the shell's own helper surfaces (stuck too), not
 * picture-in-picture windows (pip.js, which float over the overview).
 *
 * @param {Meta.Window} window
 * @returns {boolean}
 */
export function isTagAlongWindow(window) {
    return !window.is_override_redirect() && window.is_on_all_workspaces() &&
        TAG_ALONG_TYPES.includes(window.get_window_type()) &&
        !window.get_transient_for() && !window.is_skip_taskbar() &&
        !window._turtleUnmanaged && !Main.pip?.isPip(window);
}

// The event's timestamp; outside an event, the last user time. (0 makes
// mutter use the current time as a new user time, which makes the startup
// token of any app still launching look stale: "is ready" instead of focus.)
function eventTime() {
    return global.get_current_time() || global.display.get_last_user_time();
}

function vwsLog(message) {
    console.log(`turtle-vws: ${message}`);
}

function describe(window) {
    if (!window)
        return 'null';
    const title = window.get_title() ?? '';
    return `${window.get_wm_class() ?? '?'}:"${title.slice(0, 30)}"`;
}

function rootOf(window) {
    let root = window;
    for (let parent = root.get_transient_for(); parent; parent = parent.get_transient_for())
        root = parent;
    return root;
}

// The two workspaces a progress is between and how far (t, 0..1) it is from
// the lower one to the higher one: its neighbors, or those of span.
function blendAt(progress, span = null) {
    const from = span?.[0] ?? Math.floor(progress);
    const to = span?.[1] ?? from + 1;
    return {from, to, t: Math.clamp((progress - from) / (to - from), 0, 1)};
}

// Hides windows by moving them to the PARK workspace.
class ParkingBackend {
    get name() {
        return 'parking';
    }

    get stage() {
        return global.workspace_manager.get_workspace_by_index(STAGE_INDEX);
    }

    get park() {
        return global.workspace_manager.get_workspace_by_index(PARK_INDEX);
    }

    get ready() {
        return global.workspace_manager.n_workspaces >= 2;
    }

    isHidden(window) {
        return this.ready && window.get_workspace() === this.park;
    }

    hide(window) {
        if (this.ready && window.get_workspace() !== this.park)
            window.change_workspace(this.park);
    }

    show(window) {
        if (window.get_workspace() !== this.stage)
            window.change_workspace(this.stage);
    }
}

export class VirtualWorkspaces extends Signals.EventEmitter {
    constructor() {
        super();
        this._backend = new ParkingBackend();
        this._changedId = 0;

        this._ws = new Map();           // root window -> virtual workspace index
        this._family = new Map();       // child window -> its root, as last seen
        this._keyTarget = null;         // see _targetMonitor()
        this._windowSignals = new Map(); // window -> [signal ids]
        this._pending = new Map();      // new window, placed at its first map -> timeout id
        this._lastUserTime = new Map();
        this._active = [];              // monitor index -> shown virtual workspace
        this._changing = 0;             // > 0 while we move windows ourselves
        this._strayId = 0;
        this._strayFocus = null;
        this._strayTarget = null;
        this._strayTimes = [];
        this._userTimeWindow = null;    // last window whose user time was set
        this._userTimeAt = 0;
        this._lastFocus = null;
        this._switchAnimation = null;
        this._externalMoves = new Set();
        this._externalId = 0;
        this._parkLost = false;
        this._keys = [];                // monitor index -> monitor key
        this._savedActive = new Map();  // monitor key -> shown virtual workspace
        this._where = new WeakMap();    // window -> key of the monitor it was on
        this._home = new Map();         // root moved off an unplugged monitor -> {key, ws}
        this._compactionHolds = new Map(); // holder -> monitor whose compaction waits
        this._compactionDeferred = false;  // a held monitor has empty workspaces to drop
        this._expected = [];               // launchOn(): {app, monitor, ws, time, timeoutId}
        this._launched = new Map();        // window launched by launchOn() -> {time, until}

        this._pinSettings();
        this._ensureWorkspaces(true);
        this._keys = this._computeKeys();
        this._syncMonitors();

        const wm = global.workspace_manager;
        wm.connect('notify::n-workspaces', () => this._ensureWorkspaces(false));
        wm.connect('active-workspace-changed', () => this._onActiveWorkspaceChanged());

        const display = global.display;
        display.connect('window-created', (_d, window) => this._onWindowCreated(window));
        display.connect('window-entered-monitor',
            (_d, monitor, window) => this._onWindowEnteredMonitor(monitor, window));
        display.connect('notify::focus-window', () => {
            const focus = display.focus_window;
            if (focus)
                this._launched.delete(focus);
            if (focus && !this._backend.isHidden(focus))
                this._lastFocus = focus;
        });
        Main.layoutManager.connect('monitors-changed', () => this._onMonitorsChanged());

        // Existing windows (X11 windows on startup) start on each monitor's
        // first virtual workspace.
        for (const actor of global.get_window_actors()) {
            this._rememberMonitor(actor.meta_window);
            this._adopt(actor.meta_window, false);
        }
        this._reconcileAll('startup');

        // Stock shell code that would switch real workspaces activates the
        // window directly instead; the activation hook does the rest.
        (Shell.App.set_switch_workspaces_on_activate ??
         Shell.app_set_switch_workspaces_on_activate)(false);

        this._setupKeybindings();
        this._setupSwipe();
        // The stock swipe switches real workspaces (re-enabled by
        // workspaceAnimation.js only while Main.virtualWorkspaces is unset).
        Main.wm._workspaceAnimation._swipeTracker.enabled = false;
        // The overview hides PARK and its thumbnails while we are on
        // (workspacesView.js, workspaceThumbnail.js); it was built before us.
        const controls = Main.overview._overview?.controls;
        controls?._thumbnailsBox?._updateShouldShow?.();
        controls?._workspacesDisplay?._updateSwipeTracker?.();

        vwsLog(`enabled (backend=${this._backend.name}, monitors=${this._active.length})`);
    }

    get enabled() {
        return true;
    }

    // --- public API --------------------------------------------------------

    getActive(monitor) {
        return this._active[monitor] ?? 0;
    }

    // The current workspace of a monitor, fractional while a switch animation
    // or swipe runs on it.
    getProgress(monitor) {
        const swipe = this._overviewSwipe;
        if (swipe?.monitor === monitor)
            return swipe.progress;
        const data = this._switchAnimation;
        if (data?.monitor === monitor)
            return -data.strip.translation_x / data.width;
        return this.getActive(monitor);
    }

    // The two workspaces the monitor is between and how far (t, 0..1) it is
    // from the lower one (from) to the higher one (to). They are neighbors,
    // except in a switch that goes straight to a workspace further away
    // (_animateTo()).
    getBlend(monitor) {
        const data = this._switchAnimation;
        return blendAt(this.getProgress(monitor),
            data?.monitor === monitor ? data.span : null);
    }

    // Whether a switch animation or swipe runs on the monitor (its progress
    // moves).
    isSwitching(monitor) {
        return this._switchAnimation?.monitor === monitor ||
            this._overviewSwipe?.monitor === monitor;
    }

    // Whether workspace ws of the monitor is empty and goes away once the
    // monitor no longer shows it (_compact()): any empty workspace but the
    // one at the end. Indicators shrink its dot as a switch away from it
    // moves, so the dot is gone when it is removed.
    isDroppedWhenLeft(monitor, ws) {
        if (ws < 0 || ws >= this.getCount(monitor) - 1)
            return false;
        if ([...this._compactionHolds.values()].includes(monitor))
            return false;
        for (const [root, rootWs] of this._ws) {
            if (rootWs === ws && this._monitorOf(root) === monitor && this._isManaged(root))
                return false;
        }
        return !this._expected.some(e => e.monitor === monitor && e.ws === ws);
    }

    // Whether the window is there when the monitor shows its virtual
    // workspace ws: parked for ws, or on screen and staying through a switch
    // of the monitor (shown on the current workspace, or not one of the
    // monitor's switching windows, like the switch animation leaves them).
    isWindowOnWorkspace(window, monitor, ws) {
        const root = rootOf(window);
        // Carried along by the switch (moveWindow()): there all the way.
        const data = this._switchAnimation;
        if (data?.monitor === monitor && data.carried === root)
            return true;
        if (this._backend.isHidden(window))
            return this._monitorOf(root) === monitor && this._ws.get(root) === ws;
        if (this._monitorOf(root) !== monitor || this._pending.has(root) ||
            !this._ws.has(root) || !this._isManaged(root))
            return true;
        return ws === this.getActive(monitor);
    }

    // Whether the window is on screen (on its monitor's current workspace),
    // as opposed to parked on another workspace.
    isWindowShown(window) {
        return !this._backend.isHidden(window);
    }

    // The monitor whose workspaces the window belongs to (its root's).
    getMonitorOf(window) {
        return this._monitorOf(rootOf(window));
    }

    getWorkspaceOf(window) {
        return this._ws.get(rootOf(window));
    }

    // The used workspaces plus one empty one at the end (which may be the
    // one shown).
    getCount(monitor) {
        let last = this._lastUsed(monitor);
        for (const expected of this._expected) {
            if (expected.monitor === monitor)
                last = Math.max(last, expected.ws);
        }
        return Math.min(Math.max(last + 2, this.getActive(monitor) + 1), MAX_WORKSPACES);
    }

    // The last workspace of the monitor with a window (-1: none).
    _lastUsed(monitor) {
        let last = -1;
        for (const [root, ws] of this._ws) {
            if (this._monitorOf(root) === monitor && this._isManaged(root))
                last = Math.max(last, ws);
        }
        return last;
    }

    activateWindow(window, time) {
        if (!time)
            time = eventTime();
        // The activation hook reveals the window's virtual workspace.
        window.activate(time);
    }

    switchMonitor(monitor, index, params = {}) {
        const {animate = true, time = global.get_current_time()} = params;
        this._finishAnimation();
        const from = this.getActive(monitor);
        index = Math.max(0, Math.min(index, this.getCount(monitor) - 1));
        if (index === from)
            return;

        if (animate && this._canAnimate()) {
            this._animateSwitch(monitor, from, index, time);
            return;
        }
        this._switch(monitor, index, {time, focus: true});
    }

    // Switches the monitor by delta (-1 / +1) within its workspace count.
    // With quick, a slide running on the monitor turns to the workspace
    // past the one it was going to, instead of ending first (fast wheel
    // scrolling, quick-workspace-scroll).
    switchRelative(monitor, delta, params = {}) {
        const {quick = false, time = global.get_current_time()} = params;
        const data = this._switchAnimation;
        // (A switch straight to a workspace further away can't turn, nor one
        // that carries a window to its new workspace.)
        if (quick && data?.monitor === monitor && (data.span || data.carried)) {
            this._finishAnimation();
        } else if (quick && data?.monitor === monitor && data.target !== undefined) {
            const target = data.target + delta;
            if (target >= 0 && target < data.count)
                this._animateTo(data, target, SWITCH_DURATION, time);
            return;
        }
        const target = this.getActive(monitor) + delta;
        if (target < 0 || target >= this.getCount(monitor))
            return;
        this.switchMonitor(monitor, target, params);
    }

    // Whether wheel scrolling switches workspaces without waiting
    // (quick-workspace-scroll).
    get quickScroll() {
        this._turtleSettings ??= new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
        return this._turtleSettings.get_boolean('quick-workspace-scroll');
    }

    // Whether the wallpaper slides along with the windows when switching
    // workspaces on the desktop (wallpaper-slide).
    get slideWallpaper() {
        this._turtleSettings ??= new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
        return this._turtleSettings.get_boolean('wallpaper-slide');
    }

    // How the windows change over when switching workspaces on the desktop
    // (workspace-switch-style): 'slide', 'fade' or 'wipe'.
    get switchStyle() {
        this._turtleSettings ??= new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
        return this._turtleSettings.get_string('workspace-switch-style');
    }

    // The monitor under the pointer.
    pointerMonitor() {
        const [x, y] = global.get_pointer();
        const rect = new Mtk.Rectangle({x, y, width: 1, height: 1});
        return global.display.get_monitor_index_for_rect(rect);
    }

    moveWindow(window, index, params = {}) {
        const root = rootOf(window);
        if (!this._isManaged(root))
            return;
        const monitor = this._monitorOf(root);
        const running = this._switchAnimation;
        // Fingers are on the touchpad: their swipe ends here, and what is
        // left of it must not drag a new animation along.
        const swiping = running && running.target === undefined;
        const from = this._shownProgress(monitor);
        // A switch running lands first, or it would end on its own workspace
        // afterwards and leave the window behind.
        this._finishAnimation();
        this._cancelAnimation();
        index = Math.max(0, Math.min(index, this.getCount(monitor) - 1));
        vwsLog(`move ${describe(root)} m${monitor}: ${this._ws.get(root)} -> ${index}`);
        this._ws.set(root, index);
        this._home.delete(root); // placed by the user now
        this._queueChanged();
        this.emit('window-moved', root);
        // Follow the window, like dragging it to another Space on macOS.
        this._switch(monitor, index, {time: params.time, focus: false});
        this._changing++;
        try {
            this._backend.show(root);
        } finally {
            this._changing--;
        }
        root.activate(params.time ?? global.get_current_time());
        // The window stays put while the workspaces slide behind it, from
        // where the monitor was.
        if (!swiping && this._canAnimate())
            this._slideFrom(monitor, from, {carried: root});
    }

    // Whether a window (or, with window null, a new window of an app) can be
    // dropped between two workspaces of a monitor, making a new one at index
    // (before the workspace there). Not where that changes nothing (next to
    // the window's own workspace, which only it is on), nor past the
    // workspace limit.
    canInsert(window, monitor, index) {
        const root = window ? rootOf(window) : null;
        if (root && !this._isPlaced(root))
            return false;
        if (this._overviewSwipe || !Main.layoutManager.monitors[monitor] ||
            index < 0 || index >= this.getCount(monitor))
            return false;
        const expected = this._expected.filter(e => e.monitor === monitor).map(e => e.ws);
        let last = Math.max(this.getActive(monitor), ...expected);
        for (const r of this._rootsOn(monitor)) {
            if (r !== root)
                last = Math.max(last, this._ws.get(r));
        }
        if (last >= MAX_WORKSPACES - 1)
            return false;
        if (!root)
            return true;
        const ws = this._ws.get(root);
        if (this._monitorOf(root) === monitor && (ws === index || ws === index - 1)) {
            return expected.includes(ws) ||
                this._rootsOn(monitor).some(r => r !== root && this._ws.get(r) === ws);
        }
        return true;
    }

    // Moves a window to a workspace of any monitor without switching to it
    // (overview drag and drop). With insert, a new workspace is made at index
    // first (the ones from index on move up one). Returns whether it moved.
    moveWindowTo(window, monitor, index, params = {}) {
        const {insert = false} = params;
        const root = rootOf(window);
        if (!this._isPlaced(root) || !Main.layoutManager.monitors[monitor])
            return false;
        if (insert) {
            if (!this.canInsert(window, monitor, index))
                return false;
            this._insert(monitor, index);
        }
        const from = this._monitorOf(root);
        index = Math.max(0, Math.min(index, this.getCount(monitor) - 1));
        if (from === monitor && this._ws.get(root) === index)
            return false;
        vwsLog(`move ${describe(root)}: m${from} ws ${this._ws.get(root)} -> m${monitor} ws ${index}`);
        this._ws.set(root, index);
        this._home.delete(root); // placed by the user now
        const shown = index === this.getActive(monitor);
        this._changing++;
        try {
            // Hide first: a parked window entering a monitor keeps its
            // workspace (_onWindowEnteredMonitor).
            if (!shown)
                this._backend.hide(root);
            if (from !== monitor)
                root.move_to_monitor(monitor);
            if (shown)
                this._backend.show(root);
            if (!shown)
                this._focusAwayFrom(root);
        } finally {
            this._changing--;
        }
        this._queueChanged();
        this.emit('window-moved', root);
        return true;
    }

    // Opens a new window of app on a workspace of a monitor (an app dropped
    // on a workspace in the overview). With insert, a new workspace is made
    // at index first. The monitor stays where it is. Returns whether it
    // launched.
    launchOn(app, monitor, index, params = {}) {
        const {insert = false} = params;
        if (!app || !Main.layoutManager.monitors[monitor])
            return false;
        if (insert) {
            if (!this.canInsert(null, monitor, index))
                return false;
            this._insert(monitor, index);
        }
        index = Math.max(0, Math.min(index, this.getCount(monitor) - 1));
        // The launch's timestamp (the drop), which mutter gives the startup
        // token the new window activates itself with.
        const expected = {app, monitor, ws: index, time: global.get_current_time(), timeoutId: 0};
        expected.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LAUNCH_TIMEOUT_MS, () => {
            expected.timeoutId = 0;
            this._dropExpected(expected, 'timed out');
            return GLib.SOURCE_REMOVE;
        });
        this._expected.push(expected);
        this._queueChanged();
        vwsLog(`launch ${app.get_id()} on m${monitor} ${insert ? 'new ' : ''}ws ${index}`);
        try {
            app.open_new_window(-1);
        } catch (e) {
            logError(e, `turtle-vws: launching ${app.get_id()}`);
            this._dropExpected(expected, 'failed');
            return false;
        }
        return true;
    }

    // Whether window is the new window of an app launched with launchOn()
    // (dropped on a workspace in the overview), still launching: until it
    // is first focused, for at most LAUNCH_TIMEOUT_MS. Before its first map
    // (where it is placed), any new window of such an app.
    isLaunching(window) {
        const launch = this._launched.get(window);
        if (launch) {
            if (GLib.get_monotonic_time() < launch.until)
                return true;
            this._launched.delete(window);
            return false;
        }
        if (!this._pending.has(window) || this._expected.length === 0)
            return false;
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        return this._expected.some(e => e.app === app);
    }

    // The window launched for a launchOn() of its app, if any.
    _takeExpected(window) {
        if (this._expected.length === 0)
            return null;
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const expected = this._expected.find(e => e.app === app);
        if (expected)
            this._dropExpected(expected, null);
        return expected ?? null;
    }

    _dropExpected(expected, reason) {
        const i = this._expected.indexOf(expected);
        if (i < 0)
            return;
        this._expected.splice(i, 1);
        if (expected.timeoutId)
            GLib.source_remove(expected.timeoutId);
        expected.timeoutId = 0;
        if (reason)
            vwsLog(`launch of ${expected.app.get_id()} on m${expected.monitor} ws ${expected.ws} ${reason}`);
        // Its workspace may be empty now.
        this._queueChanged();
    }

    // Places a new window launched with launchOn() (at its first map).
    _placeLaunched(window, expected) {
        const {monitor, ws} = expected;
        if (!Main.layoutManager.monitors[monitor])
            return false;
        this._ws.set(window, ws);
        const shown = ws === this.getActive(monitor);
        this._changing++;
        try {
            if (!shown)
                this._backend.hide(window);
            if (this._monitorOf(window) !== monitor)
                window.move_to_monitor(monitor);
            if (shown)
                this._backend.show(window);
            else
                this._focusAwayFrom(window);
        } finally {
            this._changing--;
        }
        return true;
    }

    // Moves the focus off a window that was just hidden (and its
    // transients) to the most recent window on screen.
    _focusAwayFrom(root) {
        const focus = global.display.focus_window;
        if (!focus || rootOf(focus) !== root)
            return;
        const time = global.get_current_time();
        const next = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
            .find(w => rootOf(w) !== root && !w.minimized && !this._backend.isHidden(w) &&
                !Main.pip?.isPip(w));
        if (next)
            next.focus(time);
        else
            global.display.unset_input_focus(time);
    }

    // Holds off removing the empty workspaces of a monitor (a drag is over
    // its strip), or lets them go (monitor -1).
    holdCompaction(holder, monitor) {
        if (monitor >= 0) {
            this._compactionHolds.set(holder, monitor);
            return;
        }
        // Compact what waited for it.
        if (this._compactionHolds.delete(holder) && this._compactionDeferred)
            this._queueChanged();
    }

    // --- model -------------------------------------------------------------

    _queueChanged() {
        if (this._changedId)
            return;
        // Before the next frame, so indicators never lag a switch.
        this._changedId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this._syncFamilies();
            this._compact(); // shown with this 'changed'
            this._changedId = 0;
            this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    // Whether the window is there and has its place (a drag can outlive the
    // window it drags).
    _isPlaced(root) {
        return this._windowSignals.has(root) && this._isManaged(root) &&
            !this._pending.has(root);
    }

    // Only the root of a family of windows has a workspace of its own. An app
    // can give a window a parent later, or take it away (or close it); mutter
    // has no signal for that, so this looks before the workspaces are used.
    _syncFamilies() {
        for (const window of this._windowSignals.keys()) {
            if (!this._isPlaced(window))
                continue;
            const root = rootOf(window);
            if (root !== window) {
                this._family.set(window, root);
                this._ws.delete(window);
                continue;
            }
            if (!this._ws.has(window)) {
                const ws = this._backend.isHidden(window)
                    ? this._ws.get(this._family.get(window))
                    : this.getActive(this._monitorOf(window));
                if (ws !== undefined)
                    this._ws.set(window, ws);
            }
            this._family.delete(window);
        }
    }

    // A monitor's workspaces were renumbered (map: old index -> new index
    // or -1).
    _renumbered(monitor, map) {
        this.emit('renumbered', monitor, map);
        this._queueChanged();
    }

    // Makes a new, empty workspace at index on a monitor: the windows from
    // there on move up one, and the monitor keeps showing the same windows.
    _insert(monitor, index) {
        // Switch animations hold clones per index.
        this._finishAnimation();
        this._cancelAnimation();
        const count = this.getCount(monitor);
        for (const [root, ws] of this._ws) {
            if (ws >= index && this._monitorOf(root) === monitor && this._isManaged(root))
                this._ws.set(root, ws + 1);
        }
        for (const expected of this._expected) {
            if (expected.monitor === monitor && expected.ws >= index)
                expected.ws++;
        }
        if (this.getActive(monitor) >= index)
            this._active[monitor]++;
        vwsLog(`insert m${monitor} ws ${index}, showing ${this._active[monitor]}`);
        this._renumbered(monitor, [...Array(count).keys()].map(i => i >= index ? i + 1 : i));
    }

    _pinSettings() {
        // In a real Turtle session, DCONF_PROFILE locks these three keys to
        // false / false / 2 without writing to the user's dconf DB, so
        // switching back to stock GNOME preserves their workspace settings.
        // Headless tests (GSETTINGS_BACKEND=memory) have no dconf profile,
        // so fall back to writing them when writable.
        const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        if (mutter.get_boolean('workspaces-only-on-primary') &&
            mutter.is_writable('workspaces-only-on-primary'))
            mutter.set_boolean('workspaces-only-on-primary', false);
        if (mutter.get_boolean('dynamic-workspaces') &&
            mutter.is_writable('dynamic-workspaces'))
            mutter.set_boolean('dynamic-workspaces', false);
        const wmPrefs = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        if (wmPrefs.get_int('num-workspaces') !== 2 &&
            wmPrefs.is_writable('num-workspaces'))
            wmPrefs.set_int('num-workspaces', 2);
    }

    _ensureWorkspaces(now) {
        // X11 clients can change the number of desktops (_NET_NUMBER_OF_DESKTOPS),
        // which would delete PARK and dump every parked window on screen.
        // Don't touch workspaces from inside mutter's removal; restore in an
        // idle and re-hide what got dumped (see _flushExternalMoves).
        const wm = global.workspace_manager;
        if (wm.n_workspaces < 2) {
            this._parkLost = true;
            const restore = () => {
                while (wm.n_workspaces < 2) {
                    vwsLog(`n-workspaces=${wm.n_workspaces}, restoring PARK`);
                    wm.append_new_workspace(false, global.get_current_time());
                }
                this._queueExternalMove(null);
                return GLib.SOURCE_REMOVE;
            };
            if (now)
                restore();
            else
                GLib.idle_add(GLib.PRIORITY_HIGH, restore);
        }
        if (wm.n_workspaces > 2) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                while (wm.n_workspaces > 2) {
                    const extra = wm.get_workspace_by_index(wm.n_workspaces - 1);
                    for (const w of extra.list_windows())
                        w.change_workspace(this._backend.park);
                    wm.remove_workspace(extra, global.get_current_time());
                }
                this._reconcileAll('extra-workspaces');
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _syncMonitors() {
        const n = Main.layoutManager.monitors.length;
        this._active.length = n;
        for (let i = 0; i < n; i++)
            this._active[i] ??= 0;
    }

    // Drops the empty workspaces of each monitor, except the one it shows:
    // the windows above them move down one. Only renumbers; nothing is shown
    // or hidden.
    _compact() {
        // Swipes and switch animations hold snap points and clones per index;
        // they queue 'changed' when they end.
        if (this._switchAnimation || this._overviewSwipe)
            return;
        const held = new Set(this._compactionHolds.values());
        this._compactionDeferred = false;
        for (let monitor = 0; monitor < this._active.length; monitor++) {
            const count = this.getCount(monitor);
            const roots = [...this._ws.keys()].filter(r =>
                this._monitorOf(r) === monitor && this._isManaged(r));
            const expected = this._expected.filter(e => e.monitor === monitor);
            const kept = new Set(roots.map(r => this._ws.get(r)));
            kept.add(this.getActive(monitor));
            // (waiting for a window launched onto it)
            expected.forEach(e => kept.add(e.ws));
            const order = [...kept].sort((a, b) => a - b);
            if (order.every((ws, i) => ws === i))
                continue;
            // A drag is over its strip (see the header).
            if (held.has(monitor)) {
                this._compactionDeferred = true;
                continue;
            }
            const renumber = new Map(order.map((ws, i) => [ws, i]));
            for (const root of roots)
                this._ws.set(root, renumber.get(this._ws.get(root)));
            for (const e of expected)
                e.ws = renumber.get(e.ws);
            const active = renumber.get(this.getActive(monitor));
            vwsLog(`compact m${monitor}: [${order.join(',')}] -> 0..${order.length - 1}, ` +
                `showing ${this._active[monitor]} -> ${active}`);
            this._active[monitor] = active;
            // The empty workspace at the end stays the one at the end.
            const map = [...Array(count).keys()].map(ws => renumber.get(ws) ?? -1);
            const end = this.getCount(monitor) - 1;
            if (map[count - 1] < 0 && !map.includes(end))
                map[count - 1] = end;
            this._renumbered(monitor, map);
        }
    }

    // --- monitors ----------------------------------------------------------

    // A stable name for a monitor (Meta.LogicalMonitor). Tests replace it.
    monitorKey(logicalMonitor) {
        const monitor = logicalMonitor.get_monitors()[0];
        if (!monitor)
            return `#${logicalMonitor.get_number()}`;
        const serial = monitor.get_serial();
        if (serial)
            return `${monitor.get_vendor()}|${monitor.get_product()}|${serial}`;
        return `connector|${monitor.get_connector()}`;
    }

    _computeKeys() {
        const keys = [];
        const manager = global.backend.get_monitor_manager();
        for (const logicalMonitor of manager.get_logical_monitors()) {
            const number = logicalMonitor.get_number();
            let key = this.monitorKey(logicalMonitor);
            // Two monitors with the same EDID (and serial): tell them apart
            // by connector.
            if (keys.includes(key))
                key = `${key}|${logicalMonitor.get_monitors()[0]?.get_connector()}`;
            keys[number] = key;
        }
        return keys;
    }

    // While mutter moves windows for a new monitor layout (before the
    // shell's monitors-changed), monitor indices mean something else.
    _monitorsChanging() {
        const keys = this._computeKeys();
        return keys.length !== this._keys.length || keys.some((k, i) => k !== this._keys[i]);
    }

    _rememberMonitor(window) {
        const key = this._keys[window.get_monitor()];
        if (key)
            this._where.set(window, key);
    }

    _onMonitorsChanged() {
        // A switch running counts as done.
        const running = this._switchAnimation;
        if (running?.target !== undefined)
            this._active[running.monitor] = running.target;
        this._cancelAnimation();
        // Monitor indices mean something else now.
        [...this._expected].forEach(e => this._dropExpected(e, 'dropped (monitors changed)'));
        const oldKeys = this._keys;
        oldKeys.forEach((key, i) => this._savedActive.set(key, this.getActive(i)));
        const keys = this._computeKeys();
        this._keys = keys;
        this._active = keys.map(key => this._savedActive.get(key) ?? 0);
        this._syncMonitors();

        // Windows mutter moved off an unplugged monitor, by the monitor they
        // landed on.
        const orphans = new Map();
        for (const root of [...this._ws.keys()]) {
            if (!this._isManaged(root))
                continue;
            const oldKey = this._where.get(root);
            const monitor = this._monitorOf(root);
            const key = keys[monitor];
            this._where.set(root, key);
            if (oldKey === undefined || oldKey === key)
                continue;
            const home = this._home.get(root);
            if (home?.key === key) {
                // Back on its own monitor (mutter remembers where it was).
                this._ws.set(root, home.ws);
                this._home.delete(root);
            } else if (!keys.includes(oldKey)) {
                if (!home)
                    this._home.set(root, {key: oldKey, ws: this._ws.get(root)});
                if (!orphans.has(monitor))
                    orphans.set(monitor, []);
                orphans.get(monitor).push(root);
            }
            // Otherwise it moved between two monitors that are both still
            // here (a layout change): it keeps its workspace number.
        }

        // Each unplugged monitor's workspaces go after the workspaces
        // already on the monitor, in order. Nothing jumps onto the
        // workspace you are looking at.
        for (const [monitor, roots] of orphans) {
            const moving = new Set(roots);
            let last = this.getActive(monitor);
            for (const root of this._ws.keys()) {
                if (!moving.has(root) && this._monitorOf(root) === monitor && this._isManaged(root))
                    last = Math.max(last, this._ws.get(root));
            }
            const groups = [...new Set(roots.map(r => `${this._home.get(r).key}\n${this._ws.get(r)}`))]
                .sort();
            for (const root of roots) {
                const group = groups.indexOf(`${this._home.get(root).key}\n${this._ws.get(root)}`);
                this._ws.set(root, Math.min(last + 1 + group, MAX_WORKSPACES - 1));
            }
            vwsLog(`m${monitor}: ${roots.length} windows from unplugged monitors ` +
                `on workspaces ${last + 1}..${last + groups.length}`);
        }

        // Before anything is renumbered: until its windows are back, the
        // returning monitor's workspaces look empty.
        this._restoreHomes();
        this._reconcileAll(`monitors-changed [${keys.join(' ; ')}]`);
        this._queueChanged();
    }

    // A monitor came back but mutter didn't move some of its windows back
    // (it usually does): move them ourselves.
    _restoreHomes() {
        for (const [root, home] of [...this._home]) {
            const monitor = this._keys.indexOf(home.key);
            if (monitor < 0 || !this._isManaged(root))
                continue;
            vwsLog(`${describe(root)} back to m${monitor} ws ${home.ws}`);
            this._home.delete(root);
            this._changing++;
            try {
                root.move_to_monitor(monitor);
            } finally {
                this._changing--;
            }
            this._where.set(root, home.key);
            this._ws.set(root, home.ws);
        }
    }

    _monitorOf(window) {
        const monitor = window.get_monitor();
        return monitor >= 0 ? monitor : Main.layoutManager.primaryIndex;
    }

    _isManaged(window) {
        if (window.is_override_redirect())
            return false;
        if (window.is_on_all_workspaces())
            return false;
        if (!MANAGED_TYPES.includes(window.get_window_type()))
            return false;
        // Helper surfaces the shell launches itself (e.g. the dock drop target).
        if (window._turtleUnmanaged)
            return false;
        return true;
    }

    _shouldShow(window) {
        const root = rootOf(window);
        // Not placed yet: no opinion, leave it where mutter put it.
        if (this._pending.has(root))
            return !this._backend.isHidden(root);
        const ws = this._ws.get(root);
        if (ws === undefined)
            return true;
        return ws === this.getActive(this._monitorOf(root));
    }

    _setVisible(window, visible) {
        this._queueChanged();
        this._changing++;
        try {
            if (visible)
                this._backend.show(window);
            else
                this._backend.hide(window);
        } finally {
            this._changing--;
        }
    }

    _reconcile(window) {
        if (!this._isManaged(window))
            return;
        const root = rootOf(window);
        const visible = this._shouldShow(root);
        if (visible === this._backend.isHidden(root))
            this._setVisible(root, visible);
        // Transients normally follow their root; catch the ones that didn't.
        if (window !== root && visible === this._backend.isHidden(window))
            this._setVisible(window, visible);
    }

    _reconcileAll(reason) {
        for (const actor of global.get_window_actors())
            this._reconcile(actor.meta_window);
        vwsLog(`reconciled (${reason}): active=[${this._active.join(',')}]`);
    }

    _connectWindow(window) {
        if (this._windowSignals.has(window))
            return;
        const ids = [
            window.connect('notify::user-time', () => this._onUserTime(window)),
            window.connect('workspace-changed', () => this._onWorkspaceChanged(window)),
            // Put on every workspace or taken off: the overview and the
            // strips show it elsewhere. Once off, it stays where it is then
            // (_handleExternalMove()), not where it was before.
            window.connect('notify::on-all-workspaces', () => {
                if (window.is_on_all_workspaces())
                    this._ws.delete(window);
                this._queueChanged();
            }),
            window.connect('notify::fullscreen', () => this._onFillsScreen(window)),
            window.connect('notify::maximized-horizontally', () => this._onFillsScreen(window)),
            window.connect('notify::maximized-vertically', () => this._onFillsScreen(window)),
            window.connect('unmanaged', () => this._forget(window)),
        ];
        this._windowSignals.set(window, ids);
    }

    // Full screen or maximized and pinned to top or tagging along make a
    // weird window (the user, 2026-12-11): going full screen (window menu,
    // Super+F) or maximized turns both off. (A PiP gets them back as it
    // leaves, pip.js.)
    _onFillsScreen(window) {
        if (!(window.is_fullscreen() || window.is_maximized()) || !window.mapped)
            return;
        // Undone right away (pipSnap.js).
        if (Main.pip?.snap?.refusesTiling(window))
            return;
        if (window.is_above())
            window.unmake_above();
        if (window.is_on_all_workspaces() && !window.is_always_on_all_workspaces())
            window.unstick();
    }

    _forget(window) {
        const ids = this._windowSignals.get(window);
        if (ids)
            ids.forEach(id => window.disconnect(id));
        this._windowSignals.delete(window);
        // Windows it leaves behind (a dialog that stays open) keep their
        // place; they are roots now (_syncFamilies()).
        const ws = this._ws.get(window);
        this._family.delete(window);
        for (const [child, root] of this._family) {
            if (root === window && ws !== undefined && !this._ws.has(child))
                this._ws.set(child, ws);
        }
        if (this._ws.delete(window))
            this._queueChanged();
        this._lastUserTime.delete(window);
        this._launched.delete(window);
        this._home.delete(window);
        const timeoutId = this._pending.get(window);
        if (timeoutId)
            GLib.source_remove(timeoutId);
        this._pending.delete(window);
        if (this._lastFocus === window)
            this._lastFocus = null;
        if (this._strayFocus === window)
            this._strayFocus = null;
        if (this._strayTarget === window)
            this._strayTarget = null;
        if (this._userTimeWindow === window)
            this._userTimeWindow = null;
    }

    _adopt(window, provisional) {
        this._connectWindow(window);
        this._lastUserTime.set(window, window.get_user_time());
        if (!this._isManaged(window))
            return;

        if (!provisional) {
            if (rootOf(window) === window && !this._ws.has(window)) {
                this._ws.set(window, this.getActive(this._monitorOf(window)));
                this._queueChanged();
            }
            return;
        }

        // Leave new windows where mutter puts them until their first map (on
        // Wayland, transient_for isn't known yet at window-created). Parking
        // them meanwhile breaks activation: a launched app activates its
        // window (startup token) while it would still be parked, and mutter
        // then switches to PARK to focus it.
        const decide = reason => {
            if (!this._pending.has(window))
                return;
            const timeoutId = this._pending.get(window);
            this._pending.delete(window);
            if (reason !== 'timeout')
                GLib.source_remove(timeoutId);
            // It may have stopped being ours since window-created (stuck, or
            // a shell helper like the dock drop target): leave it alone.
            if (!this._isManaged(window)) {
                vwsLog(`new ${describe(window)} (${reason}): not managed, ignored`);
                return;
            }
            const root = rootOf(window);
            // A new top-level window joins the current virtual workspace of
            // the monitor mutter placed it on (and is shown if mutter put it
            // on PARK, e.g. an X11 _NET_WM_DESKTOP hint), or the workspace it
            // was launched onto (launchOn()). A dialog follows its root.
            const expected = root === window ? this._takeExpected(window) : null;
            if (expected && this._placeLaunched(window, expected)) {
                reason += `, launched onto m${expected.monitor} ws ${expected.ws}`;
                if (global.display.focus_window !== window) {
                    this._launched.set(window, {
                        time: expected.time,
                        until: GLib.get_monotonic_time() + LAUNCH_TIMEOUT_MS * 1000,
                    });
                }
                // Flagged while it had the focus at its map (a refused token,
                // no notification then): a later real request still counts.
                if (this._backend.isHidden(window) && window.demands_attention)
                    window.unset_demands_attention();
            } else if (root === window) {
                this._ws.set(window, this.getActive(this._monitorOf(window)));
            }
            this._reconcile(window);
            this._queueChanged();
            vwsLog(`new ${describe(window)} (${reason}) root=${describe(root)} ` +
                `ws=${this._ws.get(root)} m${this._monitorOf(root)} ` +
                `-> ${this._backend.isHidden(window) ? 'hidden' : 'shown'}`);
        };
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FIRST_MAP_TIMEOUT_MS, () => {
            decide('timeout');
            return GLib.SOURCE_REMOVE;
        });
        this._pending.set(window, timeoutId);
        const mappedId = window.connect('notify::mapped', () => {
            if (!window.mapped)
                return;
            window.disconnect(mappedId);
            // Not from inside the notification: a window moved to STAGE
            // there stays hidden (mutter is still mapping it).
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                decide('first-map');
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    // --- switching ---------------------------------------------------------

    _rootsOn(monitor) {
        const roots = [];
        for (const root of this._ws.keys()) {
            if (this._monitorOf(root) === monitor && !this._pending.has(root) &&
                this._isManaged(root))
                roots.push(root);
        }
        return roots;
    }

    _switch(monitor, index, params = {}) {
        const {focus = true} = params;
        const time = params.time || global.get_current_time();
        const from = this.getActive(monitor);
        if (index === from)
            return;

        this._syncFamilies();
        this._active[monitor] = index;
        this._queueChanged();
        const roots = this._rootsOn(monitor);
        const incoming = roots.filter(r => this._ws.get(r) === index);
        const outgoing = roots.filter(r => this._ws.get(r) !== index && !this._backend.isHidden(r));

        const t0 = GLib.get_monotonic_time();
        this._changing++;
        try {
            // 1. show new
            for (const root of incoming)
                this._backend.show(root);

            // 2. focus (most recently used window of the new workspace)
            const focused = global.display.focus_window;
            const focusOnMonitor = focused && outgoing.includes(rootOf(focused));
            if (focus || focusOnMonitor) {
                const mru = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
                    .find(w => incoming.includes(rootOf(w)) && !w.minimized &&
                        !Main.pip?.isPip(w));
                if (mru)
                    mru.focus(time);
                else if (focusOnMonitor)
                    global.display.unset_input_focus(time);
            }

            // 3. hide old
            for (const root of outgoing)
                this._backend.hide(root);
        } finally {
            this._changing--;
        }
        const ms = (GLib.get_monotonic_time() - t0) / 1000;
        vwsLog(`switch m${monitor}: ${from} -> ${index} (show ${incoming.length}, hide ${outgoing.length}, ` +
            `${ms.toFixed(1)} ms, focus=${describe(global.display.focus_window)})`);
    }

    // --- signals -----------------------------------------------------------

    _onWindowCreated(window) {
        this._adopt(window, true);
    }

    _onWindowEnteredMonitor(monitor, window) {
        // mutter moving windows for a new monitor layout: handled once the
        // layout is known (_onMonitorsChanged).
        if (this._monitorsChanging())
            return;
        this._rememberMonitor(window);
        // Not created yet (it enters its monitor before window-created).
        if (!this._windowSignals.has(window))
            return;
        // Workspace counts are per monitor.
        this._queueChanged();
        if (this._changing || !this._isManaged(window))
            return;
        const root = rootOf(window);
        if (root !== window || this._pending.has(window) || this._backend.isHidden(window))
            return;
        // A visible window moved (dragged) to another monitor joins that
        // monitor's current virtual workspace.
        const ws = this.getActive(monitor);
        this._home.delete(window); // placed by the user now
        if (this._ws.get(window) !== ws) {
            vwsLog(`${describe(window)} entered m${monitor}: ws ${this._ws.get(window)} -> ${ws}`);
            this._ws.set(window, ws);
        }
    }

    _onUserTime(window) {
        const time = window.get_user_time();
        const last = this._lastUserTime.get(window) ?? 0;
        this._lastUserTime.set(window, time);
        // A window launched onto a hidden workspace activating itself with
        // its launch's token (time of the drop, or older): it stays there.
        // mutter's switch to PARK for it is then undone like any stray one.
        const launch = this._launched.get(rootOf(window));
        if (launch?.time && time <= launch.time && this._backend.isHidden(rootOf(window)) &&
            this.isLaunching(rootOf(window))) {
            vwsLog(`launched ${describe(window)} activated itself: stays on its workspace`);
            return;
        }
        // mutter sets the user time right before it activates a window; a
        // stray switch right after this is that activation (see below).
        this._userTimeWindow = window;
        this._userTimeAt = GLib.get_monotonic_time();
        if (this._changing || !this._isManaged(window))
            return;
        // Ignore lowered timestamps (mutter's sanity clamp of bogus X11
        // times). An equal one is a real activation: mutter re-sets the
        // window's own last user time when it activates it.
        if (last !== 0 && time < last)
            return;
        const root = rootOf(window);
        if (!this._backend.isHidden(root))
            return;
        // Synchronous: mutter raises and focuses the window right after this.
        vwsLog(`activation of hidden ${describe(window)}`);
        this._reveal(root, {animate: true});
    }

    // Shows a hidden window's virtual workspace on its monitor (with
    // animate, sliding there).
    _reveal(root, {animate = false} = {}) {
        const monitor = this._monitorOf(root);
        let ws = this._ws.get(root);
        if (ws === undefined || this._pending.has(root)) {
            // Not placed yet: it joins the monitor's current workspace.
            this._finishPending(root);
            ws = this.getActive(monitor);
            this._ws.set(root, ws);
            this._setVisible(root, true);
            this._queueChanged();
            return;
        }
        vwsLog(`reveal ${describe(root)}: m${monitor} ws ${ws}`);
        const from = this._shownProgress(monitor);
        if (this._switchAnimation?.monitor !== monitor)
            this._finishAnimation(); // another monitor's switch lands first
        this._cancelAnimation();
        this._switch(monitor, ws, {focus: false});
        // Already the current workspace, but the window was hidden anyway.
        this._reconcile(root);
        // Shown as a slide from where the monitor was. Synchronous: mutter
        // focuses the window right after this.
        if (animate && this._canAnimate() && !this._overviewSwipe)
            this._slideFrom(monitor, from);
    }

    _finishPending(window) {
        const timeoutId = this._pending.get(window);
        if (timeoutId)
            GLib.source_remove(timeoutId);
        this._pending.delete(window);
    }

    _onWorkspaceChanged(window) {
        if (this._changing || !this._isManaged(window))
            return;
        // Never move windows from inside mutter's own workspace change (it
        // may be relocating windows off a workspace it is removing).
        this._queueExternalMove(window);
    }

    _queueExternalMove(window) {
        if (window)
            this._externalMoves.add(window);
        if (this._externalId)
            return;
        this._externalId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this._externalId = 0;
            this._flushExternalMoves();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushExternalMoves() {
        const windows = [...this._externalMoves];
        this._externalMoves.clear();
        if (!this._backend.ready)
            return;
        if (this._parkLost) {
            this._parkLost = false;
            this._reconcileAll('park-restored');
            return;
        }
        for (const window of windows) {
            if (this._windowSignals.has(window))
                this._handleExternalMove(window);
        }
    }

    _handleExternalMove(window) {
        const workspace = window.get_workspace();
        if (!workspace)
            return; // became sticky
        const root = rootOf(window);
        if (this._pending.has(root))
            return;
        const ws = this._ws.get(root);
        if (ws === undefined && root === window) {
            // e.g. unstuck by the user: it joins the current workspace.
            this._ws.set(window, this.getActive(this._monitorOf(window)));
            this._reconcile(window);
            this._queueChanged();
        } else if (workspace === this._backend.stage && !this._shouldShow(root) && ws !== undefined) {
            // mutter showed a parked family on its own (e.g. a transient was
            // activated with ts=0, or an X11 MapRequest): follow it.
            const monitor = this._monitorOf(root);
            vwsLog(`${describe(window)} unparked externally: reveal m${monitor} ws ${ws}`);
            this._switch(monitor, ws, {focus: false});
        } else {
            // X11 _NET_WM_DESKTOP, a window dragged during a stray switch, ...
            vwsLog(`${describe(window)} moved externally to ws ${workspace.index()}, reconciling`);
            this._reconcile(window);
        }
    }

    _onActiveWorkspaceChanged() {
        const wm = global.workspace_manager;
        const index = wm.get_active_workspace_index();
        if (index === STAGE_INDEX)
            return;
        // A stray real switch (an activation path we don't hook, X11
        // _NET_CURRENT_DESKTOP, stock code we missed, ...). Never undo it
        // from in here: we are inside mutter's workspace activation, which
        // after this signal focuses (and so re-activates) its target window;
        // if that window is parked it switches to PARK again, recursing
        // without end. Undo it before the next frame instead.
        this._strayFocus ??= this._lastFocus;
        // An activation we didn't catch (its user time was set just now)?
        // Plain switches (pagers, _NET_CURRENT_DESKTOP) focus PARK's default
        // window instead, which must not be revealed.
        if (!this._strayTarget && this._userTimeWindow &&
            GLib.get_monotonic_time() - this._userTimeAt < 50 * 1000)
            this._strayTarget = this._userTimeWindow;
        if (this._strayId)
            return;
        vwsLog(`stray switch to ${index}, undoing it (focus was ${describe(this._strayFocus)})`);
        this._strayId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this._strayId = 0;
            this._undoStraySwitch();
            return GLib.SOURCE_REMOVE;
        });
    }

    _undoStraySwitch() {
        const wm = global.workspace_manager;
        const time = global.get_current_time();
        const lastFocus = this._strayFocus;
        const activated = this._strayTarget;
        this._strayFocus = null;
        this._strayTarget = null;

        const now = GLib.get_monotonic_time();
        this._strayTimes = this._strayTimes.filter(t => now - t < 2 * GLib.USEC_PER_SEC);
        this._strayTimes.push(now);
        if (this._strayTimes.length === 10)
            console.warn('turtle-vws: 10 stray workspace switches within 2 s');

        if (wm.get_active_workspace_index() === STAGE_INDEX || !this._backend.ready)
            return;

        // If mutter switched to activate a window, that window wins: reveal
        // it if it is still parked (mutter re-sets its user time while
        // focusing it on PARK, so the hook has often revealed it already).
        const target = activated && this._isManaged(activated) ? activated : null;
        if (target && this._backend.isHidden(target)) {
            vwsLog(`stray switch was for ${describe(target)}, revealing it`);
            this._reveal(rootOf(target));
        }
        this._changing++;
        try {
            if (target && !this._backend.isHidden(target))
                this._backend.stage.activate_with_focus(target, time || eventTime());
            else
                this._backend.stage.activate(time);
        } finally {
            this._changing--;
        }
        this._reconcileAll('stray-switch');
        if (!target && lastFocus && global.display.focus_window !== lastFocus &&
            !this._backend.isHidden(lastFocus))
            lastFocus.focus(time);
    }

    // --- keyboard ----------------------------------------------------------

    // The focused window's monitor. On an empty workspace nothing has the
    // focus: still the monitor of the last shortcut then, unless the pointer
    // went to another one.
    _targetMonitor() {
        const focus = global.display.focus_window;
        const pointer = global.display.get_current_monitor();
        if (focus && !this._backend.isHidden(focus))
            this._keyTarget = {monitor: this._monitorOf(focus), pointer};
        else if (this._keyTarget?.pointer !== pointer ||
            !Main.layoutManager.monitors[this._keyTarget.monitor])
            this._keyTarget = {monitor: pointer, pointer};
        return this._keyTarget.monitor;
    }

    _setupKeybindings() {
        const switchRelative = delta => () =>
            this.switchRelative(this._targetMonitor(), delta);
        const moveRelative = delta => (_display, window) => {
            window ??= global.display.focus_window;
            if (!window)
                return;
            const monitor = this._monitorOf(window);
            const target = (this._ws.get(rootOf(window)) ?? this.getActive(monitor)) + delta;
            if (target < 0 || target >= this.getCount(monitor))
                return;
            this.moveWindow(window, target);
        };
        const modes = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        for (const dir of ['left', 'up'])
            Main.wm.setCustomKeybindingHandler(`switch-to-workspace-${dir}`, modes, switchRelative(-1));
        for (const dir of ['right', 'down'])
            Main.wm.setCustomKeybindingHandler(`switch-to-workspace-${dir}`, modes, switchRelative(1));
        for (const dir of ['left', 'up'])
            Main.wm.setCustomKeybindingHandler(`move-to-workspace-${dir}`, modes, moveRelative(-1));
        for (const dir of ['right', 'down'])
            Main.wm.setCustomKeybindingHandler(`move-to-workspace-${dir}`, modes, moveRelative(1));
        for (let i = 1; i <= 12; i++) {
            // Like stock dynamic workspaces: nothing past the empty one at the end.
            Main.wm.setCustomKeybindingHandler(`switch-to-workspace-${i}`, modes, () => {
                const monitor = this._targetMonitor();
                if (i - 1 < this.getCount(monitor))
                    this.switchMonitor(monitor, i - 1);
            });
            Main.wm.setCustomKeybindingHandler(`move-to-workspace-${i}`, modes, (_display, window) => {
                if (window && i - 1 < this.getCount(this._monitorOf(window)))
                    this.moveWindow(window, i - 1);
            });
        }
        Main.wm.setCustomKeybindingHandler('switch-to-workspace-last', modes, () => {
            const monitor = this._targetMonitor();
            this.switchMonitor(monitor, this._lastUsed(monitor));
        });
        Main.wm.setCustomKeybindingHandler('move-to-workspace-last', modes, (_display, window) => {
            if (window)
                this.moveWindow(window, this._lastUsed(this._monitorOf(window)));
        });
    }

    // --- animation and 1:1 gestures ----------------------------------------

    _canAnimate() {
        return St.Settings.get().enable_animations && !Main.overview.visible;
    }

    // In the overview the swipe works only in the window picker (the app
    // grid pages with horizontal swipes itself).
    _overviewInWindowPicker() {
        const controls = Main.overview._overview?.controls;
        const state = controls?._stateAdjustment?.value;
        return state !== undefined && Math.abs(state - 1) < 0.01; // WINDOW_PICKER
    }

    _setupSwipe() {
        // Replaces the stock (global) workspace swipe, which is disabled in
        // workspaceAnimation.js while virtual workspaces are on.
        const tracker = new SwipeTracker.SwipeTracker(global.stage,
            Clutter.Orientation.HORIZONTAL,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            {
                allowDrag: false,
                phase: Clutter.EventPhase.CAPTURE,
                name: 'turtle per-monitor workspace swipe',
            });
        tracker.connect('begin', this._swipeBegin.bind(this));
        tracker.connect('update', this._swipeUpdate.bind(this));
        tracker.connect('end', this._swipeEnd.bind(this));
        global.display.bind_property('compositor-modifiers',
            tracker, 'scroll-modifiers', GObject.BindingFlags.SYNC_CREATE);
        Main.overview.connect('showing', () => {
            this._finishAnimation();
            this._cancelAnimation();
        });
        const controls = Main.overview._overview?.controls;
        const sync = () => {
            tracker.enabled = !Main.overview.visible || this._overviewInWindowPicker();
        };
        controls?._stateAdjustment?.connect('notify::value', sync);
        Main.overview.connect('showing', sync);
        Main.overview.connect('hidden', sync);
        this._swipeTracker = tracker;
    }

    // An overlay above the window group, clipped to one monitor, holding
    // clones of the windows of every virtual workspace of that monitor laid
    // out side by side. With wallpaper-slide on, each workspace sits on its
    // own copy of the wallpaper (so the wallpaper slides too, as in stock
    // GNOME); off (the default), one still wallpaper lies under the sliding
    // windows. A seam (switchSeam.js) is drawn where two workspaces meet.
    //
    // With workspace-switch-style 'fade' or 'wipe' nothing travels across
    // the screen (sliding windows can cause nausea): the workspaces lie on
    // top of each other, still, and the wallpaper never slides. The strip is
    // empty then and only carries the progress.
    //  - fade: the higher of the two workspaces fades in or out over the
    //    lower one. Each has its own copy of the wallpaper, so this is a true
    //    cross-fade: what is the same on both doesn't change on the way.
    //  - wipe: each is cut off at the edge between them as it crosses the
    //    monitor. The seam always covers that edge (its path is never
    //    further from it than its width).
    //
    // The real windows of the current workspace are hidden meanwhile; other
    // monitors keep running live. The overview's switches don't use this
    // overlay.
    //
    // A tag-along window (isTagAlongWindow()) stays put while the
    // workspaces slide under it, at its place in the stack: every workspace
    // has a clone of it among its windows, held still on screen and cut off
    // at the workspace's edges, so the window is behind whatever is above
    // it on each workspace, as it will be once the switch is done.
    //
    // The window the user carries to another workspace (carried, a root
    // window; moveWindow()) stays put with its dialogs too, but above the
    // workspaces and the seam: it has the focus and is on top at the end.
    _buildAnimation(monitor, {carried = null} = {}) {
        const geometry = Main.layoutManager.monitors[monitor];
        const container = new Clutter.Actor({
            name: 'turtle-vws-switch',
            x: geometry.x,
            y: geometry.y,
            width: geometry.width,
            height: geometry.height,
            clip_to_allocation: true,
            reactive: false,
        });
        const bgManagers = [];
        const addWallpaper = (parent, x = 0) => {
            const background = new Meta.BackgroundGroup({
                x,
                width: geometry.width,
                height: geometry.height,
            });
            parent.add_child(background);
            bgManagers.push(new Background.BackgroundManager({
                container: background,
                monitorIndex: monitor,
                controlPosition: false,
            }));
        };
        const count = this.getCount(monitor);
        const style = this.switchStyle;
        const slides = style !== 'fade' && style !== 'wipe';
        const slideWallpaper = slides && this.slideWallpaper;
        // The wallpaper: still, or one copy per workspace side by side,
        // moving with the windows.
        let wallpapers = null;
        if (slideWallpaper) {
            wallpapers = new Clutter.Actor({name: 'turtle-vws-switch-wallpapers'});
            container.add_child(wallpapers);
            for (let ws = 0; ws < count; ws++)
                addWallpaper(wallpapers, ws * geometry.width);
        } else if (style !== 'fade') {
            addWallpaper(container);
        }
        const strip = new Clutter.Actor({name: 'turtle-vws-switch-strip'});
        container.add_child(strip);
        // Holds the workspaces when they don't slide.
        const pile = slides ? null : new Clutter.Actor({name: 'turtle-vws-switch-pile'});
        if (pile)
            container.add_child(pile);
        const data = {
            monitor, container, strip, count, bgManagers,
            hiddenActors: new Set(),
            width: geometry.width,
            slides,
            carried,
            // The two workspaces it goes straight between (_animateTo()).
            span: null,
        };
        const workspaces = []; // one per workspace: its windows bottom to top
        const seam = this._turtleSettings.get_boolean('seam')
            ? new SwitchSeam.Seam(container, geometry.width, geometry.height,
                this._turtleSettings.get_int('seam-width'))
            : null;
        const follow = () => {
            const x = strip.translation_x;
            const {from, to, t} = blendAt(-x / geometry.width, data.span);
            seam?.update(from + t, count);
            if (wallpapers)
                wallpapers.translation_x = x;
            if (slides)
                return;
            const edge = Math.round(geometry.width * (1 - t));
            workspaces.forEach((group, ws) => {
                group.visible = (ws === from && t < 1) || (ws === to && t > 0);
                if (style === 'fade')
                    group.opacity = ws === to ? Math.round(255 * t) : 255;
                else if (ws === to)
                    group.set_clip(edge, 0, geometry.width - edge, geometry.height);
                else
                    group.set_clip(0, 0, edge, geometry.height);
            });
        };
        strip.connect('notify::translation-x', () => {
            follow();
            this.emit('progress', monitor);
        });
        Main.layoutManager.uiGroup.insert_child_above(container, global.window_group);
        // mutter scans a window covering the monitor (fullscreen) out
        // directly, skipping the stage, so the overlay wouldn't be drawn
        // until the switch commits. As the stock workspace animation does,
        // keep it compositing while the overlay is up.
        global.compositor.disable_unredirect();

        for (let ws = 0; ws < count; ws++) {
            const group = new Clutter.Actor({
                x: slides ? ws * geometry.width : 0,
                width: geometry.width,
                height: geometry.height,
                clip_to_allocation: true,
                // Fades as one picture, not window by window.
                offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            });
            if (style === 'fade')
                addWallpaper(group);
            (pile ?? strip).add_child(group);
            workspaces.push(group);
        }
        follow();
        const {hiddenActors} = data;
        const roots = new Set(this._rootsOn(monitor));
        // A clone above the workspaces that stays where its window is.
        // (The top bar can push a window meanwhile, panelLook.js, pipSnap.js.)
        const addOnTop = actor => {
            const clone = new Clutter.Clone({source: actor});
            container.add_child(clone);
            const sync = () => clone.set_position(actor.x - geometry.x, actor.y - geometry.y);
            actor.connectObject('notify::position', sync, clone);
            sync();
            return clone;
        };
        // Clones of tag-along windows, held still: [clone, workspace].
        const still = [];
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (window.minimized)
                continue;
            if (isTagAlongWindow(window) && window.get_monitor() === monitor &&
                actor.visible && actor.get_parent() === global.window_group) {
                workspaces.forEach((group, ws) => {
                    const clone = new Clutter.Clone({
                        source: actor,
                        x: actor.x - geometry.x,
                        y: actor.y - geometry.y,
                    });
                    group.add_child(clone);
                    still.push([clone, ws]);
                });
                continue;
            }
            const root = rootOf(window);
            if (!roots.has(root))
                continue;
            const ws = this._ws.get(root);
            if (ws === undefined || ws >= count)
                continue;
            if (root === carried) {
                addOnTop(actor);
            } else {
                workspaces[ws].add_child(new Clutter.Clone({
                    source: actor,
                    x: actor.x - geometry.x,
                    y: actor.y - geometry.y,
                }));
            }
            if (!this._backend.isHidden(window)) {
                hiddenActors.add(actor);
                actor.connectObject('destroy', () => hiddenActors.delete(actor), container);
                actor.opacity = 0;
            }
        }
        if (slides && still.length > 0) {
            const holdStill = () => {
                for (const [clone, ws] of still)
                    clone.translation_x = -strip.translation_x - ws * geometry.width;
            };
            strip.connect('notify::translation-x', holdStill);
            holdStill();
        }
        // Other windows on all workspaces (picture-in-picture, pip.js) stay
        // put above the sliding workspaces instead of being covered by them.
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (!window.is_on_all_workspaces() || isTagAlongWindow(window) || window.minimized ||
                window.is_override_redirect() || !actor.visible || window._turtleUnmanaged ||
                actor.get_parent() !== global.window_group ||
                window.get_monitor() !== monitor)
                continue;
            const clone = addOnTop(actor);
            // (See-through under the pointer, pipHover.js.)
            actor.bind_property('opacity', clone, 'opacity', GObject.BindingFlags.SYNC_CREATE);
        }
        return data;
    }

    _destroyAnimation() {
        const data = this._switchAnimation;
        if (!data)
            return;
        this._switchAnimation = null;
        data.strip.remove_all_transitions();
        this._queueChanged();
        for (const actor of data.hiddenActors)
            actor.opacity = 255;
        data.bgManagers.forEach(m => m.destroy());
        data.container.destroy();
        global.compositor.enable_unredirect();
    }

    _finishAnimation() {
        const data = this._switchAnimation;
        if (data?.target === undefined)
            return;
        this._destroyAnimation();
        this._switch(data.monitor, data.target, {time: data.time, focus: true});
    }

    _cancelAnimation() {
        if (!this._switchAnimation)
            return;
        const {monitor} = this._switchAnimation;
        this._destroyAnimation();
        vwsLog(`animation on m${monitor} cancelled (${new Error().stack.split('\n')[1]})`);
    }

    _setProgress(data, progress) {
        data.progress = progress;
        data.strip.translation_x = -progress * data.width;
    }

    _animateTo(data, index, duration, time) {
        data.target = index;
        data.time = time;
        // Fading or wiping to a workspace further away goes straight there,
        // or the ones in between would flash by. (Not from part-way, where
        // the windows of two neighbors show.)
        const progress = -data.strip.translation_x / data.width;
        const from = Math.round(progress);
        const direct = !data.slides && Math.abs(progress - from) < 1e-4 &&
            Math.abs(index - from) > 1;
        data.span = direct ? [Math.min(from, index), Math.max(from, index)] : null;
        // A new swipe can take over a running ease (_swipeBegin()); then
        // this one's end must not commit or tear down anything.
        const ease = data.ease = (data.ease ?? 0) + 1;
        data.strip.ease_property('translation-x', -index * data.width, {
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: finished => {
                if (this._switchAnimation !== data || data.ease !== ease)
                    return;
                // Commit while the overlay still covers the monitor, then
                // drop it: the real windows are already in place.
                this._destroyAnimation();
                if (finished)
                    this._switch(data.monitor, index, {time, focus: true});
            },
        });
    }

    _animateSwitch(monitor, from, to, time) {
        this._cancelAnimation();
        const data = this._buildAnimation(monitor);
        this._switchAnimation = data;
        this._setProgress(data, from);
        this._animateTo(data, to, SWITCH_DURATION, time);
    }

    // Where the monitor is now, for _slideFrom(): part-way through a switch
    // running on it. (One going straight to a workspace further away counts
    // as there.)
    _shownProgress(monitor) {
        const running = this._switchAnimation;
        return running?.monitor === monitor && running.span
            ? running.target : this.getProgress(monitor);
    }

    // Plays a switch that is already done as a slide from progress to the
    // monitor's current workspace. carried: see _buildAnimation().
    _slideFrom(monitor, progress, {carried = null} = {}) {
        const to = this.getActive(monitor);
        // (The workspaces past the last one went with the window that left.)
        const from = Math.min(progress, this.getCount(monitor) - 1);
        if (from === to)
            return;
        const data = this._buildAnimation(monitor, {carried});
        this._switchAnimation = data;
        this._setProgress(data, from);
        this._animateTo(data, to, SWITCH_DURATION, global.get_current_time());
    }

    _swipeBegin(tracker, gestureMonitor) {
        // The monitor under the pointer (scroll events can carry stale
        // coordinates).
        const monitor = this.pointerMonitor();
        if (monitor !== gestureMonitor)
            vwsLog(`swipe: gesture monitor ${gestureMonitor}, pointer on ${monitor}`);
        if (Main.overview.visible) {
            // No sliding strip here: the overview's window picker animates
            // the windows that come and go. Switch at the end.
            this._cancelAnimation();
            const current = this.getActive(monitor);
            const count = this.getCount(monitor);
            const progress = Main.overview._overview?.controls?._workspacesDisplay
                ?.getViewProgress?.(monitor) ?? current;
            this._overviewSwipe = {monitor, progress};
            vwsLog(`swipe begin (overview) m${monitor} at ${current}`);
            tracker.confirmSwipe(Main.layoutManager.monitors[monitor].width,
                [...Array(count).keys()], progress, current);
            this.emit('progress', monitor);
            return;
        }
        this._overviewSwipe = null;
        // A switch straight to a workspace further away ends first: a swipe
        // goes through the ones in between. So does one that carries a
        // window: a swipe leaves the window on its new workspace.
        if (this._switchAnimation?.span || this._switchAnimation?.carried)
            this._finishAnimation();
        let data = this._switchAnimation;
        if (data && data.monitor === monitor) {
            // Catch the running switch where it is: the strip stays put and
            // the swipe continues from there.
            data.ease = (data.ease ?? 0) + 1;
            data.strip.remove_all_transitions();
            data.target = undefined;
            data.progress = -data.strip.translation_x / data.width;
        } else {
            // Another monitor's switch finishes first.
            this._finishAnimation();
            this._cancelAnimation();
            data = this._buildAnimation(monitor);
            this._switchAnimation = data;
            this._setProgress(data, this.getActive(monitor));
        }
        const points = [...Array(data.count).keys()];
        const current = this.getActive(monitor);
        vwsLog(`swipe begin m${monitor} at ${current} (snap points ${points.length})`);
        tracker.confirmSwipe(data.width, points, data.progress, current);
    }

    _swipeUpdate(tracker, progress) {
        if (this._overviewSwipe) {
            this._overviewSwipe.progress = progress;
            this.emit('progress', this._overviewSwipe.monitor);
            return;
        }
        if (this._switchAnimation)
            this._setProgress(this._switchAnimation, progress);
    }

    _swipeEnd(tracker, duration, endProgress) {
        if (this._overviewSwipe) {
            const {monitor} = this._overviewSwipe;
            this._overviewSwipe = null;
            const index = Math.round(endProgress);
            vwsLog(`swipe end (overview) m${monitor} -> ${index}`);
            this.emit('swipe-end', monitor, index, duration);
            this.switchMonitor(monitor, index, {animate: false});
            this._queueChanged(); // compaction waited for the swipe
            return;
        }
        const data = this._switchAnimation;
        if (!data)
            return;
        const index = Math.round(endProgress);
        vwsLog(`swipe end m${data.monitor} -> ${index} (${duration} ms)`);
        this._animateTo(data, index, duration, Clutter.get_current_event_time());
    }
}
