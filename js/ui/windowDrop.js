// turtle-shell: drag a window onto the workspace indicator to move it to
// another workspace.
//
//  - While a window is moved with the pointer (mutter's MOVING grab: a
//    titlebar drag or Super+drag), resting on the top bar's workspace
//    indicator, or on a monitor's workspace pill (workspacePills.js), drops
//    that monitor's workspace strip (workspaceStrip.js) below it.
//  - Releasing on a thumbnail moves the window to that workspace, back
//    where it was before the drag. The last thumbnail ("+") is the empty
//    workspace at the end, so dropping there makes a new one. The monitor
//    stays on its workspace, like drops in the overview.
//  - Releasing anywhere else is mutter's: in the top bar it still
//    maximizes the window. Esc cancels as usual.
//  - The strip goes away when the pointer leaves it and the indicator.
//  - While the strip is down, the window shrinks to a translucent copy at
//    the pointer, above the strip (like a window dragged in the overview),
//    and grows back when the strip goes. Dropped, the copy shrinks into the
//    workspace it went to.
//  - mutter maximizes a window released at the top edge by where its last
//    pointer motion was, so a quick release on the strip can maximize it:
//    the drop undoes that.
//  - With a monitor above the top bar's monitor, mutter lets a moved
//    window stop with its top behind the bar (its strut is then in the
//    middle of the screen). Released there, it moves down below the bar.
//
// mutter holds an input grab during the move, so nothing in the shell sees
// the pointer: it is polled while a move runs. The pills stay shown for the
// whole move, so there is something to drag onto on every monitor.
//
// On with the turtle panel layout and per-monitor workspaces. Log lines
// start with "turtle-window-drop:".

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Signals from '../misc/signals.js';
import * as Main from './main.js';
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

// Signals: 'strip-shown' (monitor), 'strip-hidden', 'dropped' (window,
// monitor, index).
export class WindowDrop extends Signals.EventEmitter {
    constructor() {
        super();

        this._drag = null;
        this._pollId = 0;
        this._dwell = null; // {monitor, since}
        this._leaveSince = 0;
        this._shown = null; // {monitor, trigger, holder, box, strip}
        this._ghost = null; // see _updateGhost()

        global.display.connectObject(
            'grab-op-begin', (_display, window, op) => this._onGrabBegin(window, op),
            'grab-op-end', (_display, window, op) => this._onGrabEnd(window, op),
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

    // The dragged window's shrunken copy (tests), or null.
    get ghost() {
        return this._ghost?.clone ?? null;
    }

    _enabled() {
        return !!Main.sessionMode.usesTurtlePanel && !!Main.virtualWorkspaces &&
            !Main.overview.visible;
    }

    _onGrabBegin(window, op) {
        if (!MOVE_OPS.includes(op) || !window || !this._enabled() ||
            !DROP_TYPES.includes(window.get_window_type()))
            return;
        this._stop();
        this._drag = {
            window,
            rect: window.get_frame_rect(),
            maximized: window.maximized_horizontally && window.maximized_vertically,
            tiled: window.maximized_horizontally || window.maximized_vertically,
        };
        Main.workspacePills?.hold('window-drag', true);
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
        GLib.Source.set_name_by_id(this._pollId, '[gnome-shell] windowDrop poll');
    }

    _onGrabEnd(window, _op) {
        const drag = this._drag;
        if (!drag || window !== drag.window) {
            this._stop();
            return;
        }

        // Released (not Esc, not unmanaged) on a thumbnail?
        const event = Clutter.get_current_event();
        const type = event?.type();
        const released = type === Clutter.EventType.BUTTON_RELEASE ||
            type === Clutter.EventType.TOUCH_END;
        let target = null;
        if (this._shown && released) {
            const [x, y] = event.get_coords();
            const thumbnail = this._shown.strip.thumbnailAt(x, y);
            if (thumbnail && this._shown.strip.canDrop(window, thumbnail.index)) {
                target = {
                    monitor: this._shown.monitor,
                    index: thumbnail.index,
                    rect: stageRect(thumbnail),
                };
            }
        }
        const ghost = this._ghost;
        this._ghost = null;
        this._stop();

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

        // The window stays hidden until it is on its new workspace.
        this._dropGhost(ghost, target.rect);
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._drop(drag, target.monitor, target.index);
            ghost?.restore();
            return false;
        });
    }

    // A window released with its top behind the top bar (possible only
    // with a monitor above the bar's monitor) moves down below the bar.
    _keepOutOfPanel(window) {
        if (window.get_compositor_private() === null ||
            window.maximized_vertically || window.is_fullscreen() ||
            window.get_monitor() !== Main.layoutManager.primaryIndex)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const frame = window.get_frame_rect();
        if (frame.y >= monitor.y && frame.y < area.y) {
            console.log(`turtle-window-drop: ${window.get_title()} moved out from behind the top bar`);
            window.move_frame(true, frame.x, area.y);
        }
    }

    _drop(drag, monitor, index) {
        const {window, rect} = drag;
        if (window.get_compositor_private() === null)
            return; // gone meanwhile
        // Back where it was before the drag; moveWindowTo() keeps its place
        // relative to the monitor when it changes monitor. mutter may have
        // maximized it at the release (see the top).
        if (drag.maximized) {
            window.maximize();
        } else {
            if (!drag.tiled &&
                (window.maximized_horizontally || window.maximized_vertically))
                window.unmaximize();
            window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        }
        const moved = Main.virtualWorkspaces?.moveWindowTo(window, monitor, index);
        console.log(`turtle-window-drop: ${window.get_title()} -> m${monitor} ws ${index}${moved ? '' : ' (not moved)'}`);
        if (moved)
            this.emit('dropped', window, monitor, index);
    }

    _stop() {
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
        this._drag = null;
        this._dwell = null;
        this._leaveSince = 0;
        this._hide();
    }

    // Where a strip can be dropped from: the top bar's indicator for the
    // primary monitor, the pills for the others.
    _triggers() {
        const triggers = [];
        const indicator = Main.panel.statusArea.workspaceIndicator;
        if (indicator?.mapped && Main.layoutManager.panelBox.visible &&
            Main.layoutManager.panelBox.translation_y === 0)
            triggers.push({monitor: Main.layoutManager.primaryIndex, actor: indicator});
        for (const pill of Main.workspacePills?.pills ?? []) {
            if (pill.button.mapped)
                triggers.push({monitor: pill.monitorIndex, actor: pill.button});
        }
        return triggers;
    }

    _update() {
        if (!this._drag)
            return;
        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        this._updateGhost(x, y, now);
        const triggers = this._triggers();
        const over = triggers.find(t => contains(stageRect(t.actor), x, y));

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
        const keep = union(stripRect, stageRect(shown.trigger));
        if (contains(keep, x, y, KEEP_MARGIN)) {
            this._leaveSince = 0;
            const thumbnail = shown.strip.thumbnailAt(x, y);
            const canDrop = thumbnail && shown.strip.canDrop(this._drag.window, thumbnail.index);
            shown.strip.setDropTarget(canDrop ? thumbnail : null, false);
            return;
        }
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
        const box = new St.Bin({
            style_class: 'turtle-drop-strip',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            child: strip,
            opacity: 0,
            translation_y: -GAP * 2,
        });
        // Monitor-wide and not reactive: centered on the monitor, like the
        // indicator and the pills.
        const holder = new St.Bin({
            name: 'turtleDropStrip',
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            child: box,
        });
        Main.layoutManager.addTopChrome(holder);
        const triggerRect = stageRect(trigger.actor);
        holder.set_position(monitor.x, Math.round(triggerRect.y + triggerRect.height + GAP));
        holder.width = monitor.width;

        box.ease({
            opacity: 255,
            translation_y: 0,
            duration: SHOW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._shown = {monitor: trigger.monitor, trigger: trigger.actor, holder, box, strip};
        this._leaveSince = 0;
        this._shrinkWindow();
        console.log(`turtle-window-drop: strip down on m${trigger.monitor}`);
        this.emit('strip-shown', trigger.monitor);
    }

    _hide() {
        const shown = this._shown;
        if (!shown)
            return;
        this._shown = null;
        if (this._ghost)
            this._ghost.direction = -1;
        shown.strip.setDropTarget(null, false);
        shown.box.remove_all_transitions();
        shown.box.ease({
            opacity: 0,
            duration: HIDE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => shown.holder.destroy(),
        });
        this.emit('strip-hidden');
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
