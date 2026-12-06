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
//    monitor stays where it is.
//  - Drag a window out of a thumbnail onto another thumbnail (of any strip)
//    or onto a monitor's workspace in the overview to move it there (like
//    stock thumbnails).
//  - The frame around the current workspace follows swipes 1:1.
//
// windowDrop.js also shows one below the top bar while a window is dragged
// onto the workspace indicator (fitWidth: as wide as its thumbnails). The
// window held there is left out of the thumbnails (heldWindow).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Background from '../background.js';
import * as DND from '../dnd.js';
import * as Main from '../main.js';

// Upper bound of the strip's height, as a fraction of the height it is
// laid out in (see ControlsManagerLayout).
const MAX_THUMBNAIL_SCALE = 0.12;
// Preferred thumbnail height, as a fraction of the monitor height.
const THUMBNAIL_SCALE = 0.1;

const SWITCH_TIME = 250;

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

// A window in a thumbnail, at its place on the monitor. It can be dragged
// onto another workspace; what is dragged is a copy of it, so the
// thumbnail can rebuild meanwhile.
const StripWindow = GObject.registerClass(
class StripWindow extends Clutter.Clone {
    _init(actor, x, y, draggable) {
        super._init({source: actor, x, y, reactive: draggable});
        this.metaWindow = actor.meta_window;
        if (!draggable)
            return;

        // DND source
        this._delegate = this;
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
            Main.overview.beginWindowDrag(window);
        });
        this._draggable.connect('drag-cancelled',
            () => Main.overview.cancelledWindowDrag(window));
        this._draggable.connect('drag-end', () => {
            if (!destroyed)
                this.opacity = 255;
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

        // Monitor-sized, scaled down in vfunc_allocate.
        this._contents = new Clutter.Actor({
            layout_manager: new Clutter.BinLayout(),
        });
        this.add_child(this._contents);

        const backgroundGroup = new Meta.BackgroundGroup({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this._contents.add_child(backgroundGroup);
        this._bgManager = new Background.BackgroundManager({
            container: backgroundGroup,
            monitorIndex,
            controlPosition: false,
            useContentSize: false,
        });

        this._windows = new Clutter.Actor({x_expand: true, y_expand: true});
        this._contents.add_child(this._windows);

        // Over the wallpaper, which hides the thumbnail's own background.
        this._dropHighlight = new St.Widget({
            style_class: 'turtle-workspace-thumbnail-drop',
            visible: false,
        });
        this.add_child(this._dropHighlight);

        const click = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_PRIMARY,
        });
        click.connect('recognize', () => this._strip.activate(this.index));
        this.add_action(click);

        // DND target
        this._delegate = this;

        this.connect('destroy', () => {
            this._bgManager.destroy();
            this._bgManager = null;
        });
    }

    set dropTarget(target) {
        this._dropHighlight.visible = target;
        if (target)
            this.add_style_pseudo_class('drop');
        else
            this.remove_style_pseudo_class('drop');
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
            if (vws.getWorkspaceOf(window) !== this.index)
                continue;
            if (held && (window === held || held.is_ancestor_of_transient(window)))
                continue;
            this._windows.add_child(new StripWindow(actor,
                actor.x - monitor.x, actor.y - monitor.y, draggable));
        }
        this.empty = this._windows.get_n_children() === 0;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const [width, height] = box.get_size();
        if (monitor) {
            const scale = width / monitor.width;
            this._contents.set_scale(scale, scale);
            this._contents.allocate(new Clutter.ActorBox({
                x1: 0, y1: 0, x2: monitor.width, y2: monitor.height,
            }));
        }
        this._dropHighlight.allocate(new Clutter.ActorBox({
            x1: 0, y1: 0, x2: width, y2: height,
        }));
    }

    // Draggable target interface: windows only.
    handleDragOver(source) {
        if (!source.metaWindow || !this._strip.canDrop(source.metaWindow, this.index)) {
            this._strip.setDropTarget(null);
            return DND.DragMotionResult.CONTINUE;
        }
        this._strip.setDropTarget(this);
        return DND.DragMotionResult.MOVE_DROP;
    }

    acceptDrop(source) {
        this._strip.setDropTarget(null);
        if (!source.metaWindow)
            return false;
        return this._strip.drop(source.metaWindow, this.index);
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
        this._thumbnails = [];
        this._vws = null;
        this._dropTarget = null;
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

        this.connect('notify::mapped', () => {
            if (this.mapped)
                this._sync(true);
        });
        this.connect('destroy', () => this.setDropTarget(null));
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
        this._monitorIndex = monitorIndex;
        this._thumbnails.forEach(t => t.destroy());
        this._thumbnails = [];
        if (this.mapped)
            this._sync(true);
    }

    _connect() {
        const vws = Main.virtualWorkspaces;
        if (!vws || this._vws)
            return;
        this._vws = vws;
        vws.connectObject(
            'changed', () => this._sync(false),
            'progress', (_vws, monitor) => this._onProgress(monitor),
            'swipe-end', (_vws, monitor, index, duration) =>
                this._onSwipeEnd(monitor, index, duration),
            this);
        Main.overview.connectObject(
            'windows-restacked', () => this._sync(false),
            'window-drag-end', () => this.setDropTarget(null),
            'window-drag-cancelled', () => this.setDropTarget(null),
            this);
    }

    _sync(jump) {
        this._connect();
        const vws = this._vws;
        if (!vws || !this.mapped || !Main.layoutManager.monitors[this._monitorIndex])
            return;
        const monitor = this._monitorIndex;
        const count = vws.getCount(monitor);
        const active = vws.getActive(monitor);

        while (this._thumbnails.length < count) {
            const thumbnail = new StripThumbnail(this, monitor, this._thumbnails.length);
            this.add_child(thumbnail);
            this._thumbnails.push(thumbnail);
        }
        while (this._thumbnails.length > count)
            this._thumbnails.pop().destroy();
        // Windows can be dragged out of the overview's strips; the drop
        // strip (fitWidth) shows while mutter moves a window.
        const params = {held: this._heldWindow, draggable: !this._fitWidth};
        this._thumbnails.forEach((thumbnail, i) => {
            thumbnail.index = i;
            thumbnail.rebuild(vws, params);
        });
        this.set_child_above_sibling(this._indicator, null);

        if (!this._swiping)
            this._moveTo(active, jump ? 0 : SWITCH_TIME);
        this.queue_relayout();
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

    canDrop(window, index) {
        const vws = this._vws;
        return vws && !(window.get_monitor() === this._monitorIndex &&
            vws.getWorkspaceOf(window) === index);
    }

    drop(window, index) {
        if (!this.canDrop(window, index))
            return false;
        return this._vws.moveWindowTo(window, this._monitorIndex, index);
    }

    // The thumbnail at a stage position, if any.
    thumbnailAt(x, y) {
        return this._thumbnails.find(thumbnail => {
            const [tx, ty] = thumbnail.get_transformed_position();
            const [width, height] = thumbnail.get_transformed_size();
            return x >= tx && x < tx + width && y >= ty && y < ty + height;
        }) ?? null;
    }

    // Highlights a thumbnail as the drop target. Shell drags (trackDrag)
    // clear it when they leave the strip; window moves (windowDrop.js)
    // clear it themselves.
    setDropTarget(thumbnail, trackDrag = true) {
        if (this._dropTarget === thumbnail)
            return;
        if (this._dropTarget)
            this._dropTarget.dropTarget = false;
        this._dropTarget = thumbnail;
        if (thumbnail)
            thumbnail.dropTarget = true;
        if (thumbnail && trackDrag) {
            if (!this._dragMonitor) {
                // Clear the highlight when the drag leaves the strip.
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

    vfunc_get_preferred_width(_forHeight) {
        if (!this._fitWidth)
            return [0, 0];
        // Thumbnails at their preferred height, side by side.
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const n = Main.virtualWorkspaces?.getCount(this._monitorIndex) ?? 1;
        const themeNode = this.get_theme_node();
        if (!monitor)
            return themeNode.adjust_preferred_width(0, 0);
        const height = Math.round(monitor.height * THUMBNAIL_SCALE);
        const thumbWidth = height * monitor.width / monitor.height;
        const spacing = themeNode.get_length('spacing');
        const width = Math.round(n * thumbWidth + (n - 1) * spacing);
        return themeNode.adjust_preferred_width(width, width);
    }

    vfunc_get_preferred_height(_forWidth) {
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const themeNode = this.get_theme_node();
        const height = Math.round((monitor?.height ?? 0) * THUMBNAIL_SCALE);
        return themeNode.adjust_preferred_height(height, height);
    }

    // Thumbnails centered in a row, as large as the height allows.
    _thumbnailBoxes(contentBox) {
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const n = this._thumbnails.length;
        if (!monitor || n === 0)
            return null;
        const spacing = this.get_theme_node().get_length('spacing');
        const [width, height] = contentBox.get_size();
        const aspect = monitor.width / monitor.height;
        let thumbHeight = height;
        let thumbWidth = thumbHeight * aspect;
        const maxWidth = (width - spacing * (n - 1)) / n;
        if (thumbWidth > maxWidth) {
            thumbWidth = maxWidth;
            thumbHeight = thumbWidth / aspect;
        }
        const total = n * thumbWidth + (n - 1) * spacing;
        const x0 = contentBox.x1 + (width - total) / 2;
        const y0 = contentBox.y1 + (height - thumbHeight) / 2;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const xAt = i => {
            const slot = rtl ? n - 1 - i : i;
            return x0 + slot * (thumbWidth + spacing);
        };
        return {xAt, y0, thumbWidth, thumbHeight, n};
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const contentBox = this.get_theme_node().get_content_box(box);
        const layout = this._thumbnailBoxes(contentBox);
        if (!layout) {
            this._indicator.allocate(new Clutter.ActorBox());
            return;
        }
        const {xAt, y0, thumbWidth, thumbHeight, n} = layout;
        this._thumbnails.forEach((thumbnail, i) => {
            const x1 = Math.round(xAt(i));
            const y1 = Math.round(y0);
            thumbnail.allocate(new Clutter.ActorBox({
                x1, y1,
                x2: x1 + Math.round(thumbWidth),
                y2: y1 + Math.round(thumbHeight),
            }));
        });

        // The frame, between two thumbnails while it moves.
        const position = Math.clamp(this._position.value, 0, n - 1);
        const left = Math.floor(position);
        const right = Math.min(left + 1, n - 1);
        const t = position - left;
        const x = xAt(left) + (xAt(right) - xAt(left)) * t;
        const border = this._indicator.get_theme_node().get_border_width(St.Side.TOP);
        const x1 = Math.round(x - border);
        const y1 = Math.round(y0 - border);
        this._indicator.allocate(new Clutter.ActorBox({
            x1, y1,
            x2: x1 + Math.round(thumbWidth + 2 * border),
            y2: y1 + Math.round(thumbHeight + 2 * border),
        }));
    }
});
