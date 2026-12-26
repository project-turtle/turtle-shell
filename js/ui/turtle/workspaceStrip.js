// turtle-shell: the overview's workspace strip, one per monitor, for
// per-monitor workspaces (virtualWorkspaces.js). It stands in for the stock
// ThumbnailsBox (same layout interface: should-show, expand-fraction,
// maxThumbnailScale, setMonitorIndex).
//
//  - One thumbnail per virtual workspace of the monitor, the last one the
//    empty workspace at the end (drawn plain: a drop there makes a new one).
//  - Click a thumbnail to switch the monitor to it; clicking the current one
//    leaves the overview (like stock thumbnails).
//  - Drop a window on a thumbnail to move it there, from any monitor. The
//    monitor stays where it is. A ring shows around the thumbnail while it
//    hovers there (only where a drop would move it).
//  - Drop a window between two thumbnails (or before the first) to make a
//    new workspace there: while it hovers there, the thumbnails part to
//    open a slot where the new workspace goes, which becomes its thumbnail.
//  - Drag a window out of a thumbnail onto another thumbnail (of any strip)
//    or onto a monitor's workspace in the overview to move it there (like
//    stock thumbnails).
//  - Drop an app (a dock icon) on a thumbnail to open a new window of it
//    there, or between two thumbnails to open it on a new workspace there
//    (virtualWorkspaces.js launchOn()).
//  - Hold a file (any app's drag-and-drop) over a thumbnail to switch the
//    monitor to that workspace, to drop it on a window there. (The strip
//    can't take the drop: mutter cancels app drags released on the shell.)
//  - Thumbnails of removed workspaces collapse, new ones grow; while a drag
//    is over the strip, empty workspaces stay (holdCompaction()).
//  - The frame around the current workspace follows swipes 1:1.
//
// windowDrop.js also shows one below the top bar while a window is dragged
// onto the workspace indicator (fitWidth: as wide as its thumbnails). The
// window held there is left out of the thumbnails (heldWindow).

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as DND from '../dnd.js';
import * as Main from '../main.js';
import {userTime} from './dockPlaces.js';

// Upper bound of the strip's height, as a fraction of the height it is
// laid out in (see ControlsManagerLayout).
const MAX_THUMBNAIL_SCALE = 0.12;
// Preferred thumbnail height, as a fraction of the monitor height.
const THUMBNAIL_SCALE = 0.1;

const SWITCH_TIME = 250;
// Thumbnails and the drop slot opening or closing.
const ITEM_TIME = 200;
// The ring around the thumbnail a drag is over, fading in or out.
const RING_TIME = 120;
// How far into a thumbnail (as a fraction of its width) a drop still goes
// between it and its neighbour.
const GAP_EDGE = 0.15;
// The slot's width, as a fraction of a thumbnail's: the thumbnails part by
// less than half a thumbnail, so moving from the slot onto a neighbour's
// center stays on that neighbour as the slot closes.
const SLOT_SCALE = 0.5;
// How long a drag rests over a gap before its slot opens (and the gap
// becomes a drop target), so passing between thumbnails doesn't part them.
const SLOT_DELAY = 300; // ms

// How long a file is held over a thumbnail before its workspace shows.
const FILE_DELAY = 400; // ms

// A window dragged out of a thumbnail, as for stock thumbnails
// (workspaceThumbnail.js, windowPreview.js).
const DRAG_MAX_SIZE = 256; // px
const DRAG_OPACITY = 100;

const WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

// The window being dragged out of a thumbnail, if any: thumbnails rebuilt
// meanwhile leave a gap for it too.
let draggedWindow = null;

// What a drag source drops: its window, or {app} for an app that can open
// a new window (as stock thumbnails take them), else null.
function dropItem(source) {
    if (source?.metaWindow)
        return source.metaWindow;
    if (source?.app?.can_open_new_window?.())
        return {app: source.app};
    return null;
}

// A window in a thumbnail, at its place on the monitor. It can be dragged
// onto another workspace; what is dragged is a copy of it, so the
// thumbnail can rebuild meanwhile.
const StripWindow = GObject.registerClass(
class StripWindow extends Clutter.Clone {
    _init(actor, x, y, draggable) {
        super._init({source: actor, x, y, reactive: draggable});
        this.metaWindow = actor.meta_window;
        if (this.metaWindow === draggedWindow)
            this.opacity = 0;
        if (!draggable)
            return;

        // DND source
        this._delegate = this;
        this.inStrip = true; // (overview.js: a file held here isn't for it)
        this._draggable = DND.makeDraggable(this, {
            restoreOnSuccess: false,
            dragActorMaxSize: DRAG_MAX_SIZE,
            dragActorOpacity: DRAG_OPACITY,
        });
        // The drag goes on if the thumbnail rebuilds meanwhile (this
        // clone destroyed): not tied to it.
        const window = this.metaWindow;
        let destroyed = false;
        this.connect('destroy', () => (destroyed = true));
        this._draggable.connect('drag-begin', () => {
            this.opacity = 0; // the copy is dragged instead
            draggedWindow = window;
            Main.overview.beginWindowDrag(window);
        });
        this._draggable.connect('drag-cancelled',
            () => Main.overview.cancelledWindowDrag(window));
        this._draggable.connect('drag-end', () => {
            if (!destroyed)
                this.opacity = 255;
            if (draggedWindow === window)
                draggedWindow = null;
            Main.overview.endWindowDrag(window);
        });
    }

    // A copy as large as this one is on screen, so the drag starts where
    // the window is in the thumbnail.
    getDragActor() {
        const [width] = this.get_transformed_size();
        const scale = this.width > 0 ? width / this.width : 1;
        return new Clutter.Clone({
            source: this.source,
            width: this.width,
            height: this.height,
            scale_x: scale,
            scale_y: scale,
        });
    }

    getDragActorSource() {
        return this;
    }
});

const StripThumbnail = GObject.registerClass(
class StripThumbnail extends St.Widget {
    _init(strip, monitorIndex, index) {
        super._init({
            style_class: 'turtle-workspace-thumbnail',
            reactive: true,
            track_hover: true,
            clip_to_allocation: true,
        });
        this._strip = strip;
        this._monitorIndex = monitorIndex;
        this.index = index;
        this.empty = true;

        // Monitor-sized, scaled down in vfunc_allocate. No wallpaper: the
        // thumbnail's own translucent background, over the overview's
        // (blurred) background or the drop strip's blur.
        this._contents = new Clutter.Actor({
            layout_manager: new Clutter.BinLayout(),
        });
        this.add_child(this._contents);

        this._windows = new Clutter.Actor({x_expand: true, y_expand: true});
        this._contents.add_child(this._windows);

        const click = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_PRIMARY,
        });
        click.connect('recognize', () => this._strip.activate(this.index));
        this.add_action(click);
    }

    // Clones of the windows of this workspace, at their place on the
    // monitor, in stacking order. Leaves out a window held over the strip
    // (and its dialogs), which isn't where mutter has it.
    rebuild(vws, {held = null, draggable = false} = {}) {
        this._windows.destroy_all_children();
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        if (!monitor)
            return;
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (window.minimized || window.get_monitor() !== this._monitorIndex)
                continue;
            if (!WINDOW_TYPES.includes(window.get_window_type()))
                continue;
            // Not windows on every workspace: tag-along windows (left out,
            // the user, 2026-12-11), picture-in-picture windows that tag
            // along (they float above the overview, pip.js), the shell's
            // own helpers.
            if (window.is_on_all_workspaces() || vws.getWorkspaceOf(window) !== this.index)
                continue;
            if (held && (window === held || held.is_ancestor_of_transient(window)))
                continue;
            this._windows.add_child(new StripWindow(actor,
                actor.x - monitor.x, actor.y - monitor.y, draggable));
        }
        this.empty = this._windows.get_n_children() === 0;
    }

    clear() {
        this._windows.destroy_all_children();
        this.empty = true;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const [width] = box.get_size();
        if (monitor) {
            const scale = width / monitor.width;
            this._contents.set_scale(scale, scale);
            this._contents.allocate(new Clutter.ActorBox({
                x1: 0, y1: 0, x2: monitor.width, y2: monitor.height,
            }));
        }
    }
});

export const WorkspaceStrip = GObject.registerClass({
    Properties: {
        'expand-fraction': GObject.ParamSpec.double(
            'expand-fraction', null, null,
            GObject.ParamFlags.READWRITE,
            0, 1, 1),
        'should-show': GObject.ParamSpec.boolean(
            'should-show', null, null,
            GObject.ParamFlags.READABLE,
            true),
    },
}, class WorkspaceStrip extends St.Widget {
    _init(monitorIndex, params = {}) {
        super._init({
            style_class: 'turtle-workspace-strip',
            reactive: !params.fitWidth,
            x_expand: !params.fitWidth,
        });
        this._monitorIndex = monitorIndex;
        this._fitWidth = !!params.fitWidth;
        this._expandFraction = 1;
        // What is laid out in a row, in order: the thumbnails, thumbnails
        // still collapsing (leaving), and the slot opened for a drop between
        // two of them. Each has a size from 0 (collapsed) to 1, and a scale
        // (its width as a fraction of a thumbnail's when open):
        // {actor, slot, scale, leaving, size: St.Adjustment, gap (slots)}.
        this._items = [];
        this._thumbnails = []; // the thumbnails of the workspaces, in order
        this._vws = null;
        this._dropTarget = null; // {index, gap}
        this._rowSize = null; // {thumbWidth, spacing}, as last laid out
        this._pendingGap = -1; // the gap whose slot opens after SLOT_DELAY
        this._pendingGapId = 0;
        this._slot = null; // the open slot's item
        this._insertSlot = null; // the slot a window was just dropped in
        this._fileHold = {}; // holds compaction (holdFile())
        this._fileTarget = -1; // the workspace a held file switches to
        this._fileTargetId = 0;
        this._fileSwitched = -1; // the one it just switched to
        this._fileMonitor = null;
        this._swiping = false;
        this._heldWindow = null;

        // Where the frame is, in workspaces (fractional while it moves).
        this._position = new St.Adjustment({
            actor: this,
            lower: 0,
            upper: 1000,
            value: 0,
        });
        this._position.connect('notify::value', () => this.queue_relayout());

        this._indicator = new St.Widget({
            style_class: 'turtle-workspace-strip-indicator',
        });
        this.add_child(this._indicator);

        // Around the thumbnail a drag would drop on, above the frame.
        this._dropRing = new St.Widget({
            style_class: 'turtle-workspace-strip-drop-ring',
            opacity: 0,
            visible: false,
        });
        this.add_child(this._dropRing);
        this._ringItem = null; // the item it is around (also fading out)
        this._ringShown = false;

        // DND target (windows), for the thumbnails and the gaps between them.
        this._delegate = this;

        this.connect('notify::mapped', () => {
            if (this.mapped)
                this._sync(true);
            else if (!this._dragMonitor)
                this._thumbnails.forEach(thumbnail => thumbnail.clear());
        });
        this.connect('destroy', () => this._onDestroy());
    }

    _onDestroy() {
        this._cancelPendingGap();
        this.holdFile(null);
        if (this._fileMonitor) {
            DND.removeDragMonitor(this._fileMonitor);
            this._fileMonitor = null;
        }
        this._vws?.holdCompaction(this, -1);
        if (this._dragMonitor) {
            DND.removeDragMonitor(this._dragMonitor);
            this._dragMonitor = null;
        }
        this._items.forEach(item => item.size.remove_transition('value'));
        this._position.remove_transition('value');
    }

    get monitorIndex() {
        return this._monitorIndex;
    }

    get maxThumbnailScale() {
        return MAX_THUMBNAIL_SCALE;
    }

    // Nothing to show if per-monitor workspaces failed to start.
    get shouldShow() {
        return !!Main.virtualWorkspaces;
    }

    // A window held over the strip (windowDrop.js), left out of the
    // thumbnails while it is.
    get heldWindow() {
        return this._heldWindow;
    }

    set heldWindow(window) {
        if (this._heldWindow === window)
            return;
        this._heldWindow = window;
        this._sync(false);
    }

    // Where a drag over the strip would drop (tests): {index, gap}, or null.
    get dropTarget() {
        return this._dropTarget;
    }

    // The slot open between two thumbnails, if any (tests).
    get slot() {
        return this._slot?.actor ?? null;
    }

    // The ring around the thumbnail a drag is over, if shown (tests).
    get dropRing() {
        return this._ringShown ? this._dropRing : null;
    }

    get expandFraction() {
        return this._expandFraction;
    }

    set expandFraction(fraction) {
        if (this._expandFraction === fraction)
            return;
        this._expandFraction = fraction;
        this.notify('expand-fraction');
        this.queue_relayout();
    }

    setMonitorIndex(monitorIndex) {
        if (this._monitorIndex === monitorIndex)
            return;
        this.setDropTarget(null);
        this.holdFile(null);
        this._monitorIndex = monitorIndex;
        [...this._items].forEach(item => this._destroyItem(item));
        this._slot = this._insertSlot = null;
        this._updateThumbnails();
        if (this.mapped)
            this._sync(true);
    }

    _connect() {
        const vws = Main.virtualWorkspaces;
        if (!vws || this._vws)
            return;
        this._vws = vws;
        vws.connectObject(
            'renumbered', (_vws, monitor, map) => this._onRenumbered(monitor, map),
            'changed', () => this._sync(false),
            'progress', (_vws, monitor) => this._onProgress(monitor),
            'swipe-end', (_vws, monitor, index, duration) =>
                this._onSwipeEnd(monitor, index, duration),
            this);
        Main.overview.connectObject(
            'windows-restacked', () => this._sync(false),
            'window-drag-end', () => {
                this.setDropTarget(null);
                this._sync(false); // shows a window dragged out of a thumbnail
            },
            'window-drag-cancelled', () => this.setDropTarget(null),
            this);
    }

    // --- items -------------------------------------------------------------

    _addItem(actor, {slot = false, before = null, size = 1} = {}) {
        const item = {
            actor,
            slot,
            scale: slot ? SLOT_SCALE : 1,
            leaving: false,
            size: new St.Adjustment({actor: this, lower: 0, upper: 1, value: size}),
        };
        actor.opacity = Math.round(255 * size);
        item.size.connect('notify::value', () => {
            item.actor.opacity = Math.round(255 * item.size.value);
            this.queue_relayout();
        });
        const at = before ? this._items.indexOf(before) : -1;
        if (at < 0)
            this._items.push(item);
        else
            this._items.splice(at, 0, item);
        this.add_child(actor);
        this._raiseFrames();
        return item;
    }

    // The frame and the ring stay above the thumbnails.
    _raiseFrames() {
        this.set_child_above_sibling(this._indicator, null);
        this.set_child_above_sibling(this._dropRing, null);
    }

    _ease(item, value, onComplete) {
        item.size.remove_transition('value');
        if (!this.mapped || item.size.value === value) {
            item.size.value = value;
            onComplete?.();
            return;
        }
        item.size.ease(value, {
            duration: ITEM_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete,
        });
    }

    // Collapses and goes.
    _removeItem(item) {
        if (item.leaving)
            return;
        item.leaving = true;
        item.actor.reactive = false;
        this._ease(item, 0, () => this._destroyItem(item));
    }

    _destroyItem(item) {
        const at = this._items.indexOf(item);
        if (at >= 0)
            this._items.splice(at, 1);
        item.size.remove_transition('value');
        item.actor.destroy();
    }

    _liveThumbnailItems() {
        return this._items.filter(item => !item.slot && !item.leaving);
    }

    _updateThumbnails() {
        this._thumbnails = this._liveThumbnailItems().map(item => item.actor);
        this._thumbnails.forEach((thumbnail, i) => (thumbnail.index = i));
        this._syncDropRing();
    }

    _sync(jump) {
        this._connect();
        const vws = this._vws;
        if (!vws || !this.mapped || !Main.layoutManager.monitors[this._monitorIndex])
            return;
        const monitor = this._monitorIndex;
        const count = vws.getCount(monitor);
        const active = vws.getActive(monitor);

        if (jump) {
            // Shown anew: no animation left over from before.
            this._items.filter(item => item.slot || item.leaving)
                .forEach(item => this._destroyItem(item));
            this._slot = this._insertSlot = null;
            this.setDropTarget(null);
            this._items.forEach(item => this._ease(item, 1));
        }
        const live = this._liveThumbnailItems();
        for (let i = live.length; i < count; i++) {
            const item = this._addItem(new StripThumbnail(this, monitor, i),
                {size: jump ? 1 : 0});
            this._ease(item, 1);
        }
        for (let i = live.length - 1; i >= count; i--) {
            if (jump)
                this._destroyItem(live[i]);
            else
                this._removeItem(live[i]);
        }
        this._updateThumbnails();
        // Windows can be dragged out of the overview's strips; the drop
        // strip (fitWidth) shows while mutter moves a window.
        const params = {held: this._heldWindow, draggable: !this._fitWidth};
        this._thumbnails.forEach(thumbnail => thumbnail.rebuild(vws, params));
        this._raiseFrames();

        if (!this._swiping)
            this._moveTo(active, jump ? 0 : SWITCH_TIME);
        this.queue_relayout();
    }

    // Workspaces were removed or inserted (the 'changed' that updates the
    // thumbnails' windows comes later): the thumbnails of removed ones collapse, new ones grow (from the
    // slot a window was dropped in, if that's where), and the others move
    // along. The frame stays on the workspace shown.
    _onRenumbered(monitor, map) {
        if (monitor !== this._monitorIndex || !this._vws)
            return;
        const count = this._vws.getCount(monitor);
        const placed = new Array(count).fill(null);
        this._liveThumbnailItems().forEach((item, i) => {
            const index = map[i] ?? i;
            if (index >= 0 && index < count && !placed[index])
                placed[index] = item;
            else
                this._removeItem(item);
        });
        const insertSlot = this._insertSlot;
        this._insertSlot = null;
        for (let i = 0; i < count; i++) {
            if (placed[i])
                continue;
            const thumbnail = new StripThumbnail(this, monitor, i);
            if (insertSlot?.gap === i && !insertSlot.leaving) {
                // The slot becomes the new workspace's thumbnail, growing
                // from the room the slot took.
                insertSlot.actor.destroy();
                insertSlot.actor = thumbnail;
                insertSlot.slot = false;
                insertSlot.size.remove_transition('value');
                if (this._rowSize) {
                    const {thumbWidth, spacing} = this._rowSize;
                    insertSlot.size.value *=
                        (insertSlot.scale * thumbWidth + spacing) / (thumbWidth + spacing);
                }
                insertSlot.scale = 1;
                thumbnail.opacity = Math.round(255 * insertSlot.size.value);
                this.add_child(thumbnail);
                placed[i] = insertSlot;
                this._ease(insertSlot, 1);
                continue;
            }
            const before = placed.slice(i + 1).find(item => item) ?? null;
            placed[i] = this._addItem(thumbnail, {before, size: 0});
            this._ease(placed[i], 1);
        }
        if (insertSlot?.slot)
            this._removeItem(insertSlot);
        this._updateThumbnails();
        this._raiseFrames();
        if (!this._swiping) {
            this._position.remove_transition('value');
            this._position.value = this._vws.getActive(monitor);
        }
    }

    _moveTo(index, duration) {
        const transition = this._position.get_transition('value');
        if (transition && transition.get_interval().peek_final_value() === index)
            return;
        this._position.remove_transition('value');
        if (duration === 0 || !this.mapped) {
            this._position.value = index;
            return;
        }
        this._position.ease(index, {
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _onProgress(monitor) {
        if (monitor !== this._monitorIndex || !Main.overview.visible)
            return;
        this._swiping = true;
        this._position.remove_transition('value');
        this._position.value = this._vws.getProgress(monitor);
    }

    _onSwipeEnd(monitor, index, duration) {
        if (monitor !== this._monitorIndex)
            return;
        this._swiping = false;
        this._moveTo(index, duration);
    }

    // Called by the thumbnails.
    activate(index) {
        const vws = this._vws;
        if (!vws)
            return;
        if (vws.getActive(this._monitorIndex) === index) {
            Main.overview.hide();
            return;
        }
        vws.switchMonitor(this._monitorIndex, index, {time: global.get_current_time()});
    }

    // --- dropping windows --------------------------------------------------

    // Whether the window (or {app}, see dropItem()) can be dropped on
    // target: a workspace ({index}), or the gap before one ({index, gap:
    // true}), which makes a new workspace.
    canDrop(window, target) {
        const vws = this._vws;
        if (!vws || !window || !target || target.pending)
            return false;
        const app = window instanceof Meta.Window ? null : window.app;
        if (target.gap)
            return vws.canInsert(app ? null : window, this._monitorIndex, target.index);
        if (app)
            return true;
        // (No workspace: it was closed during the drag, or is on all of them.)
        const ws = vws.getWorkspaceOf(window);
        return ws !== undefined &&
            !(window.get_monitor() === this._monitorIndex && ws === target.index);
    }

    // Moves the window to target (see canDrop()), or opens a new window of
    // an app there; the monitor stays where it is. Returns whether it did.
    drop(window, target) {
        if (!this.canDrop(window, target)) {
            this.setDropTarget(null);
            return false;
        }
        // The open slot becomes the new workspace's thumbnail
        // (_onRenumbered(), from inside moveWindowTo()).
        const slot = target.gap && this._slot?.gap === target.index ? this._slot : null;
        if (slot)
            this._slot = null;
        this.setDropTarget(null);
        this._insertSlot = slot;
        const params = {insert: !!target.gap};
        const moved = window instanceof Meta.Window
            ? this._vws.moveWindowTo(window, this._monitorIndex, target.index, params)
            : this._vws.launchOn(window.app, this._monitorIndex, target.index, params);
        if (this._insertSlot) {
            this._removeItem(this._insertSlot);
            this._insertSlot = null;
        }
        return moved;
    }

    // Where a window dropped at a stage position would go (see canDrop()),
    // or null.
    targetAt(x, y, window) {
        const [ok, lx, ly] = this.transform_stage_point(x, y);
        return ok ? this._targetAt(lx, ly, window) : null;
    }

    // The drop target's place on the stage: {x, y, width, height}.
    targetRect(target) {
        const actor = target.gap ? this._slot?.actor : this._thumbnails[target.index];
        const [x, y] = (actor ?? this).get_transformed_position();
        const [width, height] = (actor ?? this).get_transformed_size();
        return {x, y, width, height};
    }

    // What a drop at (x, y) in the strip goes to. Over a thumbnail, its
    // workspace; between two thumbnails (and a bit into each) or before the
    // first, a new workspace there. Hit against where the thumbnails and
    // the open slot are once done moving, so the target doesn't flip back
    // and forth as the slot opens.
    // A gap whose slot isn't open yet comes back as {index, gap: true,
    // pending: true}: no drop target until the slot opens (setDropTarget()).
    _targetAt(x, y, window) {
        const target = this._hitAt(x, y, window);
        if (target?.gap && this._slot?.gap !== target.index)
            return {index: target.index, gap: true, pending: true};
        return target;
    }

    _hitAt(x, y, window) {
        // Any x: the gap before the first thumbnail reaches past the end.
        const [width, height] = this.get_size();
        const n = this._thumbnails.length;
        if (!window || n === 0 || y < 0 || y >= height)
            return null;
        const contentBox = this.get_theme_node().get_content_box(
            new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        const open = this._slot?.gap ?? -1;
        const entries = [];
        for (let i = 0; i < n; i++) {
            if (i === open)
                entries.push({gap: i});
            entries.push({index: i});
        }
        const layout = this._layout(contentBox,
            entries.map(e => ({size: 1, scale: e.gap === undefined ? 1 : SLOT_SCALE})));
        if (!layout)
            return null;
        const {boxes, thumbWidth, spacing} = layout;
        const edge = thumbWidth * GAP_EDGE;
        const boxOf = i => boxes[entries.findIndex(e => e.index === i)];
        const within = (lo, hi) => x >= lo && x < hi;
        const accept = target => this.canDrop(window, target) ? target : null;

        if (open >= 0) {
            const box = boxes[entries.findIndex(e => e.gap === open)];
            if (within(box.x1 - edge, box.x2 + edge))
                return accept({index: open, gap: true});
        }
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        for (let i = 0; i < n; i++) {
            if (i === open)
                continue;
            // Between the facing edges of the thumbnails before and after.
            const after = boxOf(i);
            const before = i > 0 ? boxOf(i - 1) : null;
            let lo, hi;
            if (rtl) {
                lo = after.x2;
                hi = before ? before.x1 : after.x2 + spacing;
            } else {
                lo = before ? before.x2 : after.x1 - spacing;
                hi = after.x1;
            }
            if (within(lo - edge, hi + edge)) {
                const target = accept({index: i, gap: true});
                if (target)
                    return target;
            }
        }
        for (let i = 0; i < n; i++) {
            const box = boxOf(i);
            if (within(box.x1, box.x2))
                return accept({index: i, gap: false});
        }
        return null;
    }

    // Opens the slot for a drop between two thumbnails, before the
    // thumbnail at index (-1: none); the one open before closes.
    _openSlot(index) {
        if ((this._slot?.gap ?? -1) === index)
            return;
        if (this._slot)
            this._removeItem(this._slot);
        this._slot = null;
        if (index < 0)
            return;
        const before = this._liveThumbnailItems()[index] ?? null;
        const slot = new St.Widget({style_class: 'turtle-workspace-strip-slot'});
        this._slot = this._addItem(slot, {slot: true, before, size: 0});
        this._slot.gap = index;
        this._ease(this._slot, 1);
    }

    // The ring goes around the thumbnail that is the drop target, or fades
    // out where it was.
    _syncDropRing() {
        const target = this._dropTarget;
        const index = target ? target.gap ? -1 : target.index : this._fileTarget;
        const item = this._liveThumbnailItems()[index] ?? null;
        if (item && item !== this._ringItem) {
            this._ringItem = item;
            this.queue_relayout();
        }
        if (this._ringShown === !!item)
            return;
        this._ringShown = !!item;
        this._dropRing.remove_all_transitions();
        if (item)
            this._dropRing.show();
        this._dropRing.ease({
            opacity: item ? 255 : 0,
            duration: RING_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._ringShown)
                    return;
                this._dropRing.hide();
                this._ringItem = null;
            },
        });
    }

    // Shows where a drag over the strip would drop: a ring around the
    // thumbnail, or a slot opens for a new workspace. Empty workspaces of
    // the monitor stay meanwhile. Shell drags (trackDrag) clear it when they leave the
    // strip; window moves (windowDrop.js) clear it themselves.
    setDropTarget(target, trackDrag = true) {
        // Over a gap: its slot opens (and it becomes the target) after a
        // rest; meanwhile nothing is the target.
        const pending = target?.pending ? target.index : -1;
        if (pending !== this._pendingGap) {
            this._cancelPendingGap();
            if (pending >= 0) {
                this._pendingGap = pending;
                this._pendingGapId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SLOT_DELAY, () => {
                    this._pendingGapId = 0;
                    this._pendingGap = -1;
                    this._dropTarget = {index: pending, gap: true};
                    this._openSlot(pending);
                    return GLib.SOURCE_REMOVE;
                });
                GLib.Source.set_name_by_id(this._pendingGapId, '[gnome-shell] turtle strip slot');
            }
        }
        const shown = pending >= 0 ? null : target;
        const current = this._dropTarget;
        if (current?.index !== shown?.index || !!current?.gap !== !!shown?.gap) {
            this._dropTarget = shown ? {index: shown.index, gap: !!shown.gap} : null;
            this._openSlot(shown?.gap ? shown.index : -1);
            this._syncDropRing();
        }
        this._vws?.holdCompaction(this, target ? this._monitorIndex : -1);
        if (target && trackDrag) {
            if (!this._dragMonitor) {
                // Clear it when the drag leaves the strip.
                this._dragMonitor = {
                    dragMotion: event => {
                        if (!this.contains(event.targetActor))
                            this.setDropTarget(null);
                        return DND.DragMotionResult.CONTINUE;
                    },
                };
                DND.addDragMonitor(this._dragMonitor);
            }
        } else if (this._dragMonitor) {
            DND.removeDragMonitor(this._dragMonitor);
            this._dragMonitor = null;
        }
    }

    _cancelPendingGap() {
        if (this._pendingGapId)
            GLib.source_remove(this._pendingGapId);
        this._pendingGapId = 0;
        this._pendingGap = -1;
    }

    // --- files dragged out of apps -----------------------------------------

    // A file is held at a stage position over the strip; null: it left, or
    // the drag ended. The ring shows around the thumbnail there, and after a
    // rest the monitor switches to its workspace. Empty workspaces stay
    // meanwhile, so the thumbnails don't move under the pointer.
    holdFile(position) {
        const vws = this._vws;
        vws?.holdCompaction(this._fileHold, position ? this._monitorIndex : -1);
        let index = -1;
        if (vws && position) {
            const [x, y] = position;
            index = this._thumbnails.findIndex(thumbnail => {
                const [ok, tx, ty] = thumbnail.transform_stage_point(x, y);
                return ok && tx >= 0 && tx < thumbnail.width && ty >= 0 && ty < thumbnail.height;
            });
        }
        // (The workspace counts as current once the switch is done.)
        if (index !== this._fileSwitched)
            this._fileSwitched = -1;
        if (index === this._fileSwitched || index === vws?.getActive(this._monitorIndex))
            index = -1;
        if (index === this._fileTarget)
            return;

        this._fileTarget = index;
        this._syncDropRing();
        if (this._fileTargetId)
            GLib.source_remove(this._fileTargetId);
        this._fileTargetId = 0;
        if (index < 0)
            return;
        this._fileTargetId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FILE_DELAY, () => {
            this._fileTargetId = 0;
            this._fileTarget = -1;
            this._fileSwitched = index;
            this._syncDropRing();
            console.log(`turtle-strip: file held over m${this._monitorIndex} ws ${index}`);
            vws.switchMonitor(this._monitorIndex, index, {time: userTime()});
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._fileTargetId, '[gnome-shell] turtle strip file');
    }

    // In the overview (windowDrop.js follows the pointer for its strip).
    _onFileOver() {
        if (this._fitWidth)
            return;
        this.holdFile(global.get_pointer());
        if (this._fileMonitor)
            return;
        const stop = () => {
            this.holdFile(null);
            DND.removeDragMonitor(this._fileMonitor);
            this._fileMonitor = null;
            Main.xdndHandler.disconnectObject(this);
        };
        this._fileMonitor = {
            dragMotion: event => {
                if (!this.contains(event.targetActor))
                    stop();
                return DND.DragMotionResult.CONTINUE;
            },
        };
        DND.addDragMonitor(this._fileMonitor);
        Main.xdndHandler.connectObject('drag-end', stop, this);
    }

    // Draggable target interface: windows and apps (dropItem()).
    handleDragOver(source, _actor, x, y) {
        if (source === Main.xdndHandler) {
            this._onFileOver();
            return DND.DragMotionResult.CONTINUE;
        }
        const item = dropItem(source);
        const target = this._targetAt(x, y, item);
        this.setDropTarget(target);
        if (!target || target.pending)
            return DND.DragMotionResult.CONTINUE;
        return item instanceof Meta.Window
            ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.COPY_DROP;
    }

    acceptDrop(source, actor, x, y) {
        const item = dropItem(source);
        const target = this._targetAt(x, y, item);
        if (!target) {
            this.setDropTarget(null);
            return false;
        }
        const dropped = this.drop(item, target);
        if (dropped && !(item instanceof Meta.Window))
            source.animateLaunchAtPos?.(actor.x, actor.y);
        return dropped;
    }

    // --- layout ------------------------------------------------------------

    vfunc_get_preferred_width(_forHeight) {
        if (!this._fitWidth)
            return [0, 0];
        // Thumbnails at their preferred height, side by side.
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const themeNode = this.get_theme_node();
        if (!monitor)
            return themeNode.adjust_preferred_width(0, 0);
        const count = Main.virtualWorkspaces?.getCount(this._monitorIndex) ?? 1;
        const {thumbs, gaps} = this._items.length > 0
            ? this._measure(this._items.map(item => ({size: item.size.value, scale: item.scale})))
            : {thumbs: count, gaps: Math.max(count - 1, 0)};
        const height = Math.round(monitor.height * THUMBNAIL_SCALE);
        const thumbWidth = height * monitor.width / monitor.height;
        const spacing = themeNode.get_length('spacing');
        const width = Math.round(thumbs * thumbWidth + gaps * spacing);
        return themeNode.adjust_preferred_width(width, width);
    }

    vfunc_get_preferred_height(_forWidth) {
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const themeNode = this.get_theme_node();
        const height = Math.round((monitor?.height ?? 0) * THUMBNAIL_SCALE);
        return themeNode.adjust_preferred_height(height, height);
    }

    // How long a row of items ({size, scale}) is, in thumbnail widths and in
    // spacings: a narrower item (the slot) has the full spacing around it.
    _measure(items) {
        return {
            thumbs: items.reduce((sum, {size, scale}) => sum + size * scale, 0),
            gaps: Math.max(items.reduce((sum, {size}) => sum + size, 0) - 1, 0),
        };
    }

    // Items ({size, scale}) centered in a row, as large as the height
    // allows: an item takes size * scale of a thumbnail's width and size of
    // the spacing, and shows that wide and size times as high, centered on
    // its place.
    _layout(contentBox, items) {
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        if (!monitor || items.length === 0)
            return null;
        const spacing = this.get_theme_node().get_length('spacing');
        const [width, height] = contentBox.get_size();
        const aspect = monitor.width / monitor.height;
        const {thumbs, gaps} = this._measure(items);
        let thumbHeight = height;
        let thumbWidth = thumbHeight * aspect;
        if (!this._fitWidth && thumbs > 0) {
            const maxWidth = (width - spacing * gaps) / thumbs;
            if (thumbWidth > maxWidth) {
                thumbWidth = maxWidth;
                thumbHeight = thumbWidth / aspect;
            }
        }
        const total = thumbs * thumbWidth + gaps * spacing;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const centerY = contentBox.y1 + height / 2;
        let x = contentBox.x1 + (width - total) / 2;
        const boxes = items.map(({size, scale}) => {
            const w = size * scale * thumbWidth;
            const h = size * thumbHeight;
            let x1 = x;
            x += size * (scale * thumbWidth + spacing);
            if (rtl)
                x1 = contentBox.x1 + contentBox.x2 - x1 - w;
            return {x1, y1: centerY - h / 2, x2: x1 + w, y2: centerY + h / 2};
        });
        return {boxes, thumbWidth, thumbHeight, spacing};
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const contentBox = this.get_theme_node().get_content_box(box);
        const layout = this._layout(contentBox,
            this._items.map(item => ({size: item.size.value, scale: item.scale})));
        if (!layout) {
            this._indicator.allocate(new Clutter.ActorBox());
            this._dropRing.allocate(new Clutter.ActorBox());
            return;
        }
        this._rowSize = {thumbWidth: layout.thumbWidth, spacing: layout.spacing};
        const round = b => {
            const x1 = Math.round(b.x1);
            const y1 = Math.round(b.y1);
            return new Clutter.ActorBox({
                x1, y1,
                x2: x1 + Math.round(b.x2 - b.x1),
                y2: y1 + Math.round(b.y2 - b.y1),
            });
        };
        this._items.forEach((item, i) => item.actor.allocate(round(layout.boxes[i])));

        const ringBox = layout.boxes[this._items.indexOf(this._ringItem)];
        const ringBorder = this._dropRing.get_theme_node().get_border_width(St.Side.TOP);
        this._dropRing.allocate(ringBox ? round({
            x1: ringBox.x1 - ringBorder,
            y1: ringBox.y1 - ringBorder,
            x2: ringBox.x2 + ringBorder,
            y2: ringBox.y2 + ringBorder,
        }) : new Clutter.ActorBox());

        // The frame, between two thumbnails while it moves.
        const live = this._items.flatMap((item, i) =>
            item.slot || item.leaving ? [] : [layout.boxes[i]]);
        const n = live.length;
        if (n === 0) {
            this._indicator.allocate(new Clutter.ActorBox());
            return;
        }
        const position = Math.clamp(this._position.value, 0, n - 1);
        const left = live[Math.floor(position)];
        const right = live[Math.min(Math.floor(position) + 1, n - 1)];
        const t = position - Math.floor(position);
        const lerp = key => left[key] + (right[key] - left[key]) * t;
        const border = this._indicator.get_theme_node().get_border_width(St.Side.TOP);
        this._indicator.allocate(round({
            x1: lerp('x1') - border,
            y1: lerp('y1') - border,
            x2: lerp('x2') + border,
            y2: lerp('y2') + border,
        }));
    }
});
