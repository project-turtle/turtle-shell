// turtle-shell: drag a window onto the workspace indicator to move it to
// another workspace.
//
//  - While a window is moved with the pointer (mutter's MOVING grab: a
//    titlebar drag or Super+drag), resting on the top bar's workspace
//    indicator, or on a monitor's workspace pill (workspacePills.js), drops
//    that monitor's workspace strip (workspaceStrip.js) below it.
//  - Releasing on a thumbnail moves the window to that workspace, back
//    where it was before the drag. The last thumbnail is the empty
//    workspace at the end, so dropping there makes a new one; so does
//    releasing between two thumbnails (or before the first), where the
//    strip opens a slot for it. The monitor stays on its workspace, like
//    drops in the overview. The window never shows on the current
//    workspace meanwhile.
//  - Releasing anywhere else is mutter's: in the top bar it still
//    maximizes the window. Esc cancels as usual.
//  - The strip goes away when the pointer leaves it and the indicator.
//  - While the strip is down, the window shrinks to a translucent copy at
//    the pointer, above the strip (like a window dragged in the overview),
//    and grows back when the strip goes. Dropped, the copy shrinks into the
//    workspace it went to. The strip's thumbnails leave the window out
//    while it is held (mutter still has it where the drag took it).
//  - mutter maximizes a window released at the top edge by where its last
//    pointer motion was, so a quick release on the strip can maximize it:
//    the drop undoes that.
//  - Resting on the dock (or the primary monitor's bottom edge, unless a
//    monitor is below it) shrinks the window to the translucent copy at the
//    pointer (as over the strip), brings up the dock and highlights its
//    app's icon; leaving, it grows back. Released there, the copy shrinks
//    into the icon, the window minimized, and the window goes back where it
//    was before the drag, so it unminimizes there. Off with
//    dock-drop-minimize.
//  - With a monitor above the top bar's monitor, a moved window passes
//    behind the bar without stopping there (BarPass). Released with its top
//    behind the bar, it moves down below the bar.
//  - The top bar (or the screen's top edge) stops a window moved with
//    Super+drag, as it stops one moved by its titlebar (TopStop).
//
// mutter holds an input grab during the move, so nothing in the shell sees
// the pointer: it is polled while a move runs. The pills stay shown for the
// whole move, so there is something to drag onto on every monitor.
//
// A window dragged in the shell instead (from the dock's window picker,
// dockApps.js, with DND) drops the strip the same way (beginShellDrag()).
// There the strip takes the drop itself, as a DND target, and the drag's
// own copy of the window stands in for the shrunken one.
//
// A file dragged out of an app (any app's drag-and-drop) drops the strip as
// well: holding it over a thumbnail switches to that workspace
// (workspaceStrip.js holdFile()), and leaving the strip puts it away, to
// drop the file on a window there. A drag that moves a window along (a
// browser tab torn out into its own window) is a window move for mutter,
// and is handled as one.
//  - Resting a file at the left or right edge of the screen switches that
//    monitor to the workspace before or after, and on to the next one while
//    it stays there. Not where another monitor is beyond the edge, nor to
//    the empty workspace at the end (nothing to drop on).
//  - Where the indicator or the pill is out of reach (hidden over a
//    fullscreen window), resting it at the monitor's top edge drops the
//    strip, where it is otherwise.
//
// On with the turtle panel layout and per-monitor workspaces. Log lines
// start with "turtle-window-drop:".

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Signals from '../../misc/signals.js';
import * as Main from '../main.js';
import {
    MINIMIZE_WINDOW_ANIMATION_TIME,
    MINIMIZE_WINDOW_ANIMATION_MODE,
} from '../windowManager.js';
import * as Blur from './blur.js';
import {userTime} from './dockPlaces.js';
import {WorkspaceStrip} from './workspaceStrip.js';

const POLL_INTERVAL = 16; // ms
const DWELL_TIME = 150; // ms on the indicator before the strip drops
const LEAVE_TIME = 250; // ms outside the strip before it goes
const KEEP_MARGIN = 24; // px around the strip and indicator that keep it
const GAP = 6; // px between the indicator and the strip
const SHOW_TIME = 150;
const HIDE_TIME = 100;
// The dragged window's copy, as for windows dragged in the overview
// (windowPreview.js).
const GHOST_MAX_SIZE = 256; // px
const GHOST_OPACITY = 100;
const GHOST_SCALE_TIME = 200; // ms
const GHOST_DROP_TIME = 200; // ms

// Dropping on the dock: around the dock, and at the screen's bottom edge.
const DOCK_MARGIN = 8; // px
const BOTTOM_EDGE = 2; // px

// A file resting at a screen edge (_updateEdge()).
const FILE_EDGE_SIZE = 2; // px
const FILE_EDGE_DELAY = 500; // ms
const FILE_EDGE_REPEAT = 1000; // ms until the next workspace
// Moving further restarts the wait: files are also dragged along an edge
// (over a scrollbar, a browser's tabs).
const FILE_EDGE_REST = 16; // px

// How far past an edge mutter holds a moved window (edge-resistance.c).
const EDGE_RESISTANCE = 32; // px

const MOVE_OPS = [Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED];
const DROP_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

function stageRect(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {x, y, width, height};
}

function contains(rect, x, y, margin = 0) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

function union(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
        x, y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) - y,
    };
}

function monitorAbove(monitor) {
    return Main.layoutManager.monitors.some(m => m.y + m.height === monitor.y &&
        m.x < monitor.x + monitor.width && m.x + m.width > monitor.x);
}

// The highest a moved window's frame (rect, in stage coordinates) may go:
// mutter keeps the top of a window moved by its titlebar inside the work
// area (constrain_titlebar_visible() in constraints.c), so below the top
// bar, or below the screen's top edge where there is no bar. That is the
// lowest work area top of the monitors the window spans horizontally. A
// monitor with another one above it doesn't stop the window (it moves on
// onto that one, BarPass). -Infinity: no limit.
export function topLimit(rect) {
    let limit = -Infinity;
    for (const monitor of Main.layoutManager.monitors) {
        if (rect.x >= monitor.x + monitor.width || rect.x + rect.width <= monitor.x ||
            monitorAbove(monitor))
            continue;
        limit = Math.max(limit, Main.layoutManager.getWorkAreaForMonitor(monitor.index).y);
    }
    return limit;
}

// mutter lets a window moved with Super+drag (MOVING_UNCONSTRAINED) go up
// past the top of the work area: constrain_titlebar_visible() skips
// unconstrained moves. It ends up behind the top bar or off the screen,
// where its titlebar can't be reached. Each frame, a window mutter moved
// above topLimit() moves back down to it, as a titlebar drag stops there.
// The stage's before-update runs after mutter's move (in its laters; see
// BarPass), so the window never shows above it. mutter places the window
// from the pointer each motion, so moving down it follows the pointer again
// once the pointer is back where it held the window. Released, mutter moves
// it to the pointer once more, right before grab-op-end.
class TopStop {
    constructor() {
        this._window = null;
        global.display.connectObject(
            'grab-op-begin', (_display, window, op) => this._begin(window, op),
            'grab-op-end', () => {
                if (this._window)
                    this._update();
                this._end();
            },
            this);
    }

    _begin(window, op) {
        this._end();
        if (op !== Meta.GrabOp.MOVING_UNCONSTRAINED || !window ||
            !Main.sessionMode.usesTurtlePanel ||
            !DROP_TYPES.includes(window.get_window_type()))
            return;
        this._window = window;
        global.stage.connectObject('before-update', () => this._update(), this);
    }

    _end() {
        global.stage.disconnectObject(this);
        this._window = null;
    }

    _update() {
        const window = this._window;
        if (window.get_compositor_private() === null) {
            this._end();
            return;
        }
        if (window.is_fullscreen() || window.maximized_vertically ||
            window.maximized_horizontally)
            return;
        const frame = window.get_frame_rect();
        const limit = topLimit(frame);
        if (frame.y < limit)
            window.move_frame(true, frame.x, limit);
    }
}

// With a monitor above the top bar's monitor, a window can be moved between
// the two, passing behind the bar. mutter's edge resistance holds a moved
// window for 32 px of pointer motion at each edge it reaches, and each
// horizontal edge holds both the window's top and its bottom: the bar's
// bottom edge (its strut), the monitors' shared edge (kept by mutter, as a
// monitor touches it there) and the bar's top edge. Moving up, the window
// then stops with its top at the bar's bottom, with its top at the shared
// edge, with its bottom at the bar's bottom and with its bottom at the
// shared edge; moving down, with its bottom and then its top at the bar's
// top. A stop that leaves the window behind the bar is skipped: right after
// mutter moved the window in a frame (the stage's before-update runs after
// mutter's laters), the window goes where the pointer puts it, so the
// stop is never painted. mutter resists only the edges between where a
// window is and where the pointer takes it, so it moves freely from there.
// The stops that keep the window clear of the bar stay.
//
// mutter places the window at the pointer minus a fixed offset (from where
// the button was pressed, which the shell doesn't see). The offset is
// learned from motions that moved the window as far as the pointer.
class BarPass {
    constructor() {
        this._drag = null; // {window, offset, x, y, px, py}
        global.display.connectObject(
            'grab-op-begin', (_display, window, op) => this._begin(window, op),
            'grab-op-end', () => this._end(),
            this);
    }

    // The bar's monitor and work area, while a monitor is above it (and
    // the bar keeps windows out of its space: panelLook.js).
    _bar() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || Main.layoutManager.panelStrutDropped || !monitorAbove(monitor))
            return null;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        return area.y > monitor.y ? {monitor, area} : null;
    }

    _begin(window, op) {
        this._end();
        if (op !== Meta.GrabOp.MOVING || !window ||
            !Main.sessionMode.usesTurtlePanel || !this._bar())
            return;
        const frame = window.get_frame_rect();
        const [px, py] = global.get_pointer();
        this._drag = {window, offset: py - frame.y, x: frame.x, y: frame.y, px, py};
        global.stage.connectObject('before-update', () => this._update(), this);
    }

    _end() {
        global.stage.disconnectObject(this);
        this._drag = null;
    }

    _update() {
        const drag = this._drag;
        const {window} = drag;
        const bar = this._bar();
        if (window.get_compositor_private() === null || !bar) {
            this._end();
            return;
        }
        const frame = window.get_frame_rect();
        const [px, py] = global.get_pointer();
        if ((frame.x !== drag.x || frame.y !== drag.y) &&
            frame.x - drag.x === px - drag.px && frame.y - drag.y === py - drag.py)
            drag.offset = py - frame.y;
        // Where mutter put it, for the next frame's comparison.
        Object.assign(drag, {x: frame.x, y: frame.y, px, py});

        // The pointer can be a motion ahead of mutter (input has its own
        // thread): the window doesn't skip a stop that keeps it clear of the
        // bar (its top at the bar's bottom, its bottom at the bar's top).
        const {monitor, area} = bar;
        const y = Math.clamp(py - drag.offset, monitor.y - frame.height, area.y);
        const behindBar = frame.y < area.y && frame.y + frame.height > monitor.y &&
            frame.x < monitor.x + monitor.width && frame.x + frame.width > monitor.x;
        if (behindBar && y !== frame.y && Math.abs(y - frame.y) <= EDGE_RESISTANCE &&
            !window.maximized_vertically)
            window.move_frame(true, frame.x, y);
    }
}

// Signals: 'strip-shown' (monitor), 'strip-hidden', 'dropped' (window,
// monitor, index).
export class WindowDrop extends Signals.EventEmitter {
    constructor() {
        super();

        this._drag = null;
        this._pollId = 0;
        this._dwell = null; // {monitor, since}
        this._leaveSince = 0;
        this._edge = null; // see _updateEdge()
        this._shown = null; // {monitor, trigger, holder, box, strip}
        this._ghost = null; // see _updateGhost()
        this._dockDwell = 0; // when the pointer reached the dock
        this._dockDrop = null; // see _setDockDrop()
        this._barPass = new BarPass();
        this._topStop = new TopStop();
        this._settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
        const syncDockMinimize = () => {
            this._dockMinimize = this._settings.get_boolean('dock-drop-minimize');
        };
        this._settings.connect('changed::dock-drop-minimize', syncDockMinimize);
        syncDockMinimize();

        global.display.connectObject(
            'grab-op-begin', (_display, window, op) => this._onGrabBegin(window, op),
            'grab-op-end', (_display, window, op) => this._onGrabEnd(window, op),
            this);
        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._beginFileDrag(),
            'dnd-leave', () => this._endFileDrag(),
            this);
    }

    // The monitor whose strip is down, or -1.
    get stripMonitor() {
        return this._shown?.monitor ?? -1;
    }

    // The strip that is down (tests).
    get strip() {
        return this._shown?.strip ?? null;
    }

    get dragging() {
        return !!this._drag;
    }

    // Whether a file is dragged out of an app (see the top).
    get draggingFile() {
        return !!this._drag?.file;
    }

    // The dragged window's shrunken copy (tests), or null.
    get ghost() {
        return this._ghost?.clone ?? null;
    }

    _enabled() {
        return !!Main.sessionMode.usesTurtlePanel && !!Main.virtualWorkspaces &&
            !Main.overview.visible;
    }

    _onGrabBegin(window, op) {
        // The drag moves a window along.
        this._endFileDrag();
        if (!MOVE_OPS.includes(op) || !window || !this._enabled() ||
            !DROP_TYPES.includes(window.get_window_type()) || this._drag?.shell ||
            Main.pip?.floatsAbove(window))
            return;
        this._stop();
        this._drag = {
            window,
            rect: window.get_frame_rect(),
            maximized: window.maximized_horizontally && window.maximized_vertically,
            tiled: window.maximized_horizontally || window.maximized_vertically,
        };
        this._startPolling();
    }

    // A window dragged with the shell's DND (see the top), or an app
    // (window null: Spotlight's results, opened where they are dropped): the
    // indicators drop their strip for it. The drag's actor (dragActor(),
    // made by DND after drag-begin) stays above the strip. Returns whether
    // it is on.
    beginShellDrag(window, dragActor) {
        if (!this._enabled())
            return false;
        this._stop();
        this._drag = {window, shell: true, dragActor};
        this._startPolling();
        return true;
    }

    // The shell drag ended; dropped: on the strip (which moved the window).
    endShellDrag(dropped) {
        if (this._drag?.shell)
            this._stop({keepHeld: dropped});
    }

    // (Also in the overview, which may close during the drag; its own strips
    // take the file there.)
    _beginFileDrag() {
        if (!Main.sessionMode.usesTurtlePanel || !Main.virtualWorkspaces ||
            (this._drag && !this._drag.file))
            return;
        this._stop();
        this._drag = {window: null, file: true};
        this._startPolling();
    }

    _endFileDrag() {
        if (this._drag?.file)
            this._stop();
    }

    _startPolling() {
        Main.workspacePills?.hold('window-drag', true);
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
        GLib.Source.set_name_by_id(this._pollId, '[gnome-shell] windowDrop poll');
    }

    _onGrabEnd(window, _op) {
        const drag = this._drag;
        if (drag?.shell)
            return;
        if (!drag || window !== drag.window) {
            this._stop();
            return;
        }

        // Released (not Esc, not unmanaged) on a thumbnail?
        const event = Clutter.get_current_event();
        const type = event?.type();
        const released = type === Clutter.EventType.BUTTON_RELEASE ||
            type === Clutter.EventType.TOUCH_END;
        if (released && this._dockDrop) {
            this._minimizeIntoDock(drag);
            return;
        }
        let target = null;
        if (this._shown && released) {
            const [x, y] = event.get_coords();
            const {strip} = this._shown;
            const at = strip.targetAt(x, y, window);
            // (a gap whose slot hasn't opened yet isn't a target)
            if (at && !at.pending) {
                target = {
                    monitor: this._shown.monitor,
                    index: at.index,
                    insert: at.gap,
                    rect: strip.targetRect(at),
                };
            }
        }
        const ghost = this._ghost;
        this._ghost = null;
        // Dropped: the strip fades out without the window, which the copy
        // takes into its thumbnail.
        this._stop({keepHeld: !!target});

        const laters = global.compositor.get_laters();
        if (!target) {
            this._dropGhost(ghost, null);
            // After mutter is done with the move.
            if (released) {
                laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._keepOutOfPanel(window);
                    return false;
                });
            }
            return;
        }

        // The window stays hidden until it is on its new workspace. mutter
        // hides a window moved off the shown workspace in its calc-showing
        // phase, which comes before the before-redraw laters of a frame: for
        // a move made in one, that's the next frame's. Showing the window
        // again in the same later would paint it for a frame where it was.
        this._dropGhost(ghost, target.rect);
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._drop(drag, target.monitor, target.index, target.insert);
            if (ghost) {
                laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                    ghost.restore();
                    return false;
                });
            }
            return false;
        });
    }

    // A window released with its top behind the top bar (possible only
    // with a monitor above the bar's monitor) moves down below the bar.
    _keepOutOfPanel(window) {
        if (window.get_compositor_private() === null ||
            window.maximized_vertically || window.is_fullscreen() ||
            window.get_monitor() !== Main.layoutManager.primaryIndex ||
            Main.layoutManager.panelStrutDropped)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const frame = window.get_frame_rect();
        if (frame.y >= monitor.y && frame.y < area.y) {
            console.log(`turtle-window-drop: ${window.get_title()} moved out from behind the top bar`);
            window.move_frame(true, frame.x, area.y);
        }
    }

    // Puts the window back where it was before the drag. mutter may have
    // maximized it at the release (see the top).
    _restorePlace(drag) {
        const {window, rect} = drag;
        if (drag.maximized) {
            window.maximize();
        } else {
            if (!drag.tiled &&
                (window.maximized_horizontally || window.maximized_vertically))
                window.unmaximize();
            window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        }
    }

    _drop(drag, monitor, index, insert = false) {
        const {window} = drag;
        if (window.get_compositor_private() === null)
            return; // gone meanwhile
        // Back where it was before the drag; moveWindowTo() keeps its place
        // relative to the monitor when it changes monitor.
        this._restorePlace(drag);
        const moved = Main.virtualWorkspaces?.moveWindowTo(window, monitor, index, {insert});
        console.log(`turtle-window-drop: ${window.get_title()} -> m${monitor} ` +
            `${insert ? 'new ' : ''}ws ${index}${moved ? '' : ' (not moved)'}`);
        if (moved)
            this.emit('dropped', window, monitor, index);
    }

    _stop({keepHeld = false} = {}) {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }
        if (this._drag)
            Main.workspacePills?.hold('window-drag', false);
        if (this._ghost) {
            this._ghost.restore();
            this._ghost.clone.destroy();
            this._ghost = null;
        }
        this._setDockDrop(false);
        this._dockDwell = 0;
        this._drag = null;
        this._dwell = null;
        this._edge = null;
        this._leaveSince = 0;
        this._hide({keepHeld});
    }

    // Where a strip can be dropped from: the top bar's indicator for the
    // primary monitor, the pills for the others.
    _triggers() {
        const triggers = [];
        const indicator = Main.panel.statusArea.workspaceIndicator;
        if (indicator?.mapped && Main.layoutManager.panelBox.visible &&
            Main.layoutManager.panelBox.translation_y === 0)
            triggers.push({monitor: Main.layoutManager.primaryIndex, rect: () => stageRect(indicator)});
        for (const pill of Main.workspacePills?.pills ?? []) {
            if (pill.button.mapped)
                triggers.push({monitor: pill.monitorIndex, rect: () => stageRect(pill.hitArea)});
        }
        return triggers;
    }

    // The screen edge a file is at: {monitor, side: 'left' | 'right' |
    // 'top'}, or null. The top edge only where nothing else drops the strip.
    _edgeAt(x, y, triggers) {
        const {monitors} = Main.layoutManager;
        const monitor = monitors.find(m => contains(m, x, y));
        if (!monitor)
            return null;
        const free = (px, py) => !monitors.some(m => contains(m, px, py));
        const {index} = monitor;
        if (y < monitor.y + FILE_EDGE_SIZE && free(x, monitor.y - 1) &&
            !triggers.some(t => t.monitor === index))
            return {monitor: index, side: 'top'};
        if (x < monitor.x + FILE_EDGE_SIZE && free(monitor.x - 1, y))
            return {monitor: index, side: 'left'};
        const right = monitor.x + monitor.width;
        if (x >= right - FILE_EDGE_SIZE && free(right, y))
            return {monitor: index, side: 'right'};
        return null;
    }

    // Every poll of a file drag: resting at a screen edge (see the top).
    _updateEdge(x, y, now, triggers) {
        const at = this._shown || Main.dock?.apps?.dragHover.isOpen
            ? null : this._edgeAt(x, y, triggers);
        const edge = this._edge;
        if (!at || at.monitor !== edge?.monitor || at.side !== edge.side ||
            Math.hypot(x - edge.x, y - edge.y) > FILE_EDGE_REST) {
            this._edge = at && {...at, x, y, since: now, delay: FILE_EDGE_DELAY};
            return;
        }
        if (now - edge.since < edge.delay)
            return;
        edge.since = now;
        edge.delay = FILE_EDGE_REPEAT;
        const {monitor, side} = edge;
        const vws = Main.virtualWorkspaces;
        if (side === 'right' && vws.getActive(monitor) >= vws.getCount(monitor) - 2)
            return;
        console.log(`turtle-window-drop: file at the ${side} edge of m${monitor}`);
        if (side === 'top') {
            const {x: left, y: top, width} = Main.layoutManager.monitors[monitor];
            const rect = {x: left, y: top, width, height: FILE_EDGE_SIZE};
            // Below where the top bar is otherwise (and may come back to).
            const [, barHeight] = Main.layoutManager.panelBox.get_preferred_height(-1);
            this._show({monitor, rect: () => rect, bottom: top + barHeight});
        } else {
            vws.switchRelative(monitor, side === 'left' ? -1 : 1, {time: userTime()});
        }
    }

    _update() {
        if (!this._drag)
            return;
        const {file} = this._drag;
        if (file && Main.overview.visible) {
            this._dwell = null;
            this._edge = null;
            this._hide();
            return;
        }
        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        this._updateGhost(x, y, now);
        this._updateDockDrop(x, y, now);
        const triggers = this._triggers();
        const over = triggers.find(t => contains(t.rect(), x, y));

        if (file)
            this._updateEdge(x, y, now, triggers);

        // On another indicator: drop that one's strip after the dwell.
        if (over && over.monitor !== this._shown?.monitor) {
            if (this._dwell?.monitor !== over.monitor)
                this._dwell = {monitor: over.monitor, since: now};
            else if (now - this._dwell.since >= DWELL_TIME)
                this._show(over);
            return;
        }
        if (!over)
            this._dwell = null;

        const shown = this._shown;
        if (!shown)
            return;
        const stripRect = stageRect(shown.box);
        const keep = union(stripRect, shown.trigger.rect());
        // (A shell drag's target is the strip's own, see handleDragOver().)
        const shell = this._drag.shell;
        if (contains(keep, x, y, KEEP_MARGIN)) {
            this._leaveSince = 0;
            if (file)
                shown.strip.holdFile([x, y]);
            else if (!shell)
                shown.strip.setDropTarget(shown.strip.targetAt(x, y, this._drag.window), false);
            return;
        }
        if (!shell && !file)
            shown.strip.setDropTarget(null, false);
        if (!this._leaveSince)
            this._leaveSince = now;
        else if (now - this._leaveSince >= LEAVE_TIME)
            this._hide();
    }

    _show(trigger) {
        this._hide();
        const monitor = Main.layoutManager.monitors[trigger.monitor];
        if (!monitor)
            return;

        const strip = new WorkspaceStrip(trigger.monitor, {fitWidth: true});
        // Held at the pointer: not where mutter has it.
        strip.heldWindow = this._drag.window;
        const box = new St.Bin({
            style_class: 'turtle-drop-strip',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            child: strip,
            opacity: 0,
            translation_y: -GAP * 2,
        });
        // Blurred behind, like the dock.
        Blur.track(box, Blur.Group.POPUPS);
        // Monitor-wide and not reactive: centered on the monitor, like the
        // indicator and the pills.
        const holder = new St.Bin({
            name: 'turtleDropStrip',
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            child: box,
        });
        Main.layoutManager.addTopChrome(holder);
        const triggerRect = trigger.rect();
        const bottom = trigger.bottom ?? triggerRect.y + triggerRect.height;
        holder.set_position(monitor.x, Math.round(bottom + GAP));
        holder.width = monitor.width;
        // A window covering the monitor would be scanned out directly,
        // without the strip over it.
        global.compositor.disable_unredirect();
        holder.connect('destroy', () => global.compositor.enable_unredirect());

        box.ease({
            opacity: 255,
            translation_y: 0,
            duration: SHOW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._shown = {monitor: trigger.monitor, trigger, holder, box, strip};
        this._leaveSince = 0;
        const dragActor = this._drag.dragActor?.();
        if (!this._drag.shell && !this._drag.file)
            this._shrinkWindow();
        else if (dragActor?.get_parent() === Main.layoutManager.uiGroup)
            Main.layoutManager.uiGroup.set_child_above_sibling(dragActor, null);
        console.log(`turtle-window-drop: strip down on m${trigger.monitor}`);
        this.emit('strip-shown', trigger.monitor);
    }

    _hide({keepHeld = false} = {}) {
        const shown = this._shown;
        if (!shown)
            return;
        this._shown = null;
        if (this._ghost)
            this._ghost.direction = -1;
        shown.strip.setDropTarget(null, false);
        shown.strip.holdFile(null);
        // The window grows back where it is.
        if (!keepHeld)
            shown.strip.heldWindow = null;
        shown.box.remove_all_transitions();
        shown.box.ease({
            opacity: 0,
            duration: HIDE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => shown.holder.destroy(),
        });
        this.emit('strip-hidden');
    }

    // --- dropping on the dock ---------------------------------------------

    // Whether the pointer is on the dock or the bottom edge (see the top).
    _onDock(x, y) {
        const dock = Main.dock;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!dock?.apps || !dock.dash.visible || !monitor)
            return false;
        const bottom = monitor.y + monitor.height;
        if (x < monitor.x || x >= monitor.x + monitor.width || y >= bottom)
            return false;
        const dash = dock.dashRect;
        if (x >= dash.x - DOCK_MARGIN && x < dash.x + dash.width + DOCK_MARGIN &&
            y >= dash.y - DOCK_MARGIN)
            return true;
        return y >= bottom - BOTTOM_EDGE && !Main.layoutManager.monitors.some(m =>
            m.y === bottom && m.x < monitor.x + monitor.width && m.x + m.width > monitor.x);
    }

    // Every poll of a move: on the dock for the dwell time, the window can
    // be dropped there.
    _updateDockDrop(x, y, now) {
        const drag = this._drag;
        const on = this._dockMinimize && drag.window && !drag.shell && !this._shown &&
            drag.window.can_minimize() && this._onDock(x, y);
        if (!on) {
            this._dockDwell = 0;
            this._setDockDrop(false);
        } else if (!this._dockDwell) {
            this._dockDwell = now;
        } else if (now - this._dockDwell >= DWELL_TIME) {
            this._setDockDrop(true);
        }
    }

    // The window over the dock: shrunk to its copy at the pointer, the dock
    // up and its app's icon highlighted. Leaving, the copy grows back.
    _setDockDrop(active) {
        if (!!this._dockDrop === active)
            return;
        const dock = Main.dock;
        if (!active) {
            const {icon} = this._dockDrop;
            this._dockDrop = null;
            if (this._ghost && !this._shown)
                this._ghost.direction = -1;
            if (icon)
                icon.checked = false;
            dock.hold('window-drop', false);
            return;
        }
        const {window} = this._drag;
        if (!window.get_compositor_private())
            return;
        dock.apps.updateIconGeometry(window);
        const icon = dock.apps.itemFor(window)?.icon ?? null;
        if (icon)
            icon.checked = true;
        dock.hold('window-drop', true);
        this._dockDrop = {icon};
        this._shrinkWindow();
        console.log(`turtle-window-drop: ${window.get_title()} over the dock`);
    }

    // Released on the dock: the copy at the pointer shrinks into its app's
    // icon (like a minimize) while the window minimizes without its own
    // animation and goes back where it was.
    _minimizeIntoDock(drag) {
        const {window} = drag;
        const {icon} = this._dockDrop;
        this._dockDrop = null;
        // The copy is the drop's now (_stop() would show the window again).
        const ghost = this._ghost;
        this._ghost = null;
        this._stop();
        const actor = window.get_compositor_private();
        const dock = Main.dock;
        dock.apps.updateIconGeometry(window);
        const [hasIcon, geom] = window.get_icon_geometry();
        dock.hold('window-drop', true);
        const done = () => {
            ghost?.clone.destroy();
            if (icon)
                icon.checked = false;
            dock.hold('window-drop', false);
        };
        if (!ghost) {
            done();
        } else {
            const {clone, width, height, pivotX, pivotY} = ghost;
            clone.remove_all_transitions();
            // Scaled about its pivot (see _shrinkWindow()): placed so it
            // ends centered on the icon.
            let target = {};
            if (hasIcon) {
                const scale = Math.min(geom.width / width, geom.height / height);
                const cx = geom.x + geom.width / 2;
                const cy = geom.y + geom.height / 2;
                target = {
                    x: Math.round(cx - scale * width / 2 - pivotX * width * (1 - scale)),
                    y: Math.round(cy - scale * height / 2 - pivotY * height * (1 - scale)),
                    scale_x: scale,
                    scale_y: scale,
                };
            }
            clone.ease({
                ...target,
                opacity: 0,
                duration: MINIMIZE_WINDOW_ANIMATION_TIME,
                mode: MINIMIZE_WINDOW_ANIMATION_MODE,
                onStopped: done,
            });
        }
        if (!actor)
            return;

        // After mutter is done with the move; the window shows again once
        // it's hidden (see _onGrabEnd()).
        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (window.get_compositor_private() === null)
                return false;
            this._restorePlace(drag);
            Main.wm.skipNextEffect(actor);
            window.minimize();
            console.log(`turtle-window-drop: ${window.get_title()} dropped on the dock, minimized`);
            laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                ghost?.restore();
                return false;
            });
            return false;
        });
    }

    // --- the window's shrunken copy ------------------------------------

    // Hides the window and shows a copy that shrinks to the pointer.
    _shrinkWindow() {
        if (this._ghost) {
            this._ghost.direction = 1;
            Main.layoutManager.uiGroup.set_child_above_sibling(this._ghost.clone, null);
            return;
        }
        const actor = this._drag.window.get_compositor_private();
        if (!actor)
            return;
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        if (width <= 0 || height <= 0)
            return;
        const [px, py] = global.get_pointer();
        // The point of the window under the pointer stays under it (kept
        // inside the window: mutter may hold the window below the bar
        // while the pointer is on the indicator).
        const pivotX = Math.clamp((px - x) / width, 0, 1);
        const pivotY = Math.clamp((py - y) / height, 0, 1);
        const clone = new Clutter.Clone({
            source: actor,
            reactive: false,
            width,
            height,
            pivot_point: new Graphene.Point({x: pivotX, y: pivotY}),
        });
        // Above everything, the strip included.
        Main.layoutManager.uiGroup.add_child(clone);
        const opacity = actor.opacity;
        actor.opacity = 0;
        this._ghost = {
            clone,
            actor,
            width,
            height,
            pivotX,
            pivotY,
            scale: Math.min(1, GHOST_MAX_SIZE / Math.max(width, height)),
            progress: 0, // 0: the window, 1: shrunk at the pointer
            direction: 1,
            last: GLib.get_monotonic_time() / 1000,
            restore: () => {
                if (actor.get_stage())
                    actor.opacity = opacity;
            },
        };
        this._updateGhost(px, py, this._ghost.last);
    }

    // Every poll: the copy follows the pointer, shrinking or growing back.
    _updateGhost(px, py, now) {
        const ghost = this._ghost;
        if (!ghost)
            return;
        const step = (now - ghost.last) / GHOST_SCALE_TIME;
        ghost.last = now;
        ghost.progress = Math.clamp(ghost.progress + ghost.direction * step, 0, 1);
        if (ghost.progress === 0 && ghost.direction < 0) {
            // Grown back: show the window again.
            ghost.restore();
            ghost.clone.destroy();
            this._ghost = null;
            return;
        }
        const k = 1 - (1 - ghost.progress) ** 2; // ease out
        // Where the pivot is: on the window, or at the pointer.
        const [ax, ay] = ghost.actor.get_stage()
            ? ghost.actor.get_transformed_position() : [ghost.clone.x, ghost.clone.y];
        const fromX = ax + ghost.pivotX * ghost.width;
        const fromY = ay + ghost.pivotY * ghost.height;
        const pivotX = fromX + (px - fromX) * k;
        const pivotY = fromY + (py - fromY) * k;
        const scale = 1 + (ghost.scale - 1) * k;
        ghost.clone.set_position(
            Math.round(pivotX - ghost.pivotX * ghost.width),
            Math.round(pivotY - ghost.pivotY * ghost.height));
        ghost.clone.set_scale(scale, scale);
        ghost.clone.opacity = Math.round(255 + (GHOST_OPACITY - 255) * k);
    }

    // The drag ended: the copy shrinks into the workspace it was dropped on
    // (rect), or fades while the window shows again.
    _dropGhost(ghost, rect) {
        if (!ghost)
            return;
        const {clone} = ghost;
        clone.remove_all_transitions();
        if (!rect) {
            ghost.restore();
            clone.ease({
                opacity: 0,
                duration: HIDE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => clone.destroy(),
            });
            return;
        }
        const scale = Math.min(rect.width / ghost.width, rect.height / ghost.height) * 0.6;
        clone.ease({
            x: Math.round(rect.x + rect.width / 2 - ghost.pivotX * ghost.width),
            y: Math.round(rect.y + rect.height / 2 - ghost.pivotY * ghost.height),
            scale_x: scale,
            scale_y: scale,
            opacity: 0,
            duration: GHOST_DROP_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => clone.destroy(),
        });
    }
}
