// turtle-shell: the dock's app icons (dock.js): running dots, the focused
// app's highlight, and the window picker.
//
//  - Dots: one per window of a running app, up to MAX_DOTS. The ones for
//    windows on screen (on their monitor's current workspace, not
//    minimized) are opaque and come first; the others are translucent. A
//    workspace switch fades them 1:1 (switchProgress.js).
//  - The focused app's icon gets a slight background tint (turtle-focused).
//  - Clicking an app depends on dock-click-action. 'show-previews'
//    (default): an app with more than one window opens the window picker;
//    otherwise its window is focused. 'focus-first': clicking focuses its
//    most recent window, and clicking the focused app again, when it has
//    more than one window, opens the picker. 'focus-only': no picker (the
//    stock right-click menu still lists the windows). Focusing is stock
//    app.activate(); a window on another workspace slides its monitor
//    there (virtualWorkspaces.js).
//  - Minimizing a window shrinks it into its app's icon (where the icon
//    rests, even while the dock is slid away), and unminimizing grows it
//    back out (windowManager.js, via the window's icon geometry). In the
//    overview's transitions, minimized windows grow out of their icon into
//    their place and shrink back into it (workspace.js). Windows without an
//    icon here keep the stock animations.
//  - Window picker: a popup above the icon with a live preview and the
//    title of each of the app's windows, on every monitor and workspace,
//    in the order they were opened (never by recent use or by where they
//    are). Titles of windows not on screen are dimmed. Click a preview to
//    focus its window (sliding to its workspace), or its close button to
//    close it. Drag a preview onto the desktop to bring the window to that
//    monitor's current workspace, or onto the top bar's workspace
//    indicator or a workspace pill to drop that monitor's workspace strip
//    and move it to a workspace there (windowDrop.js), as with a window
//    moved by its titlebar. The dragged copy is the shrunken, translucent
//    window, like there. Once it leaves the dock (and where the picker
//    was) for the desktop, outside the overview, it grows into the window
//    itself under the pointer (the real one hides meanwhile), and dropped
//    there the window is placed where it shows (maximized and fullscreen
//    windows stay so, on that monitor); back over the dock, the bar or the
//    strip it shrinks again. Grown, the top bar stops it, as it stops a
//    window moved by its titlebar.
//  - The picker grows out of the icon and shrinks back into it, like the
//    folder popups (popupGrow.js).
//
// An app's windows here are its top-level windows that show in the
// taskbar (appWindows()); dialogs on top of them don't count.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as BoxPointer from '../boxpointer.js';
import * as DND from '../dnd.js';
import * as Main from '../main.js';
import * as PopupMenu from '../popupMenu.js';
import * as PopupGrow from './popupGrow.js';
import * as SwitchProgress from './switchProgress.js';
import {topLimit} from './windowDrop.js';

const MAX_DOTS = 4;
// The dot of a window that isn't on screen.
const DIMMED_DOT_OPACITY = 90;

// The picker's previews fit in this box (at scale 1).
const PREVIEW_WIDTH = 176;
const PREVIEW_HEIGHT = 110;
// The picker stays this much narrower than its monitor.
const PICKER_MARGIN = 48;
// The title of a window that isn't on screen.
const ELSEWHERE_TITLE_OPACITY = 120;
const CLOSE_FADE_TIME = 100;

// A dragged window, as when it is dragged onto a workspace indicator
// (windowDrop.js) or out of an overview thumbnail.
const DRAG_MAX_SIZE = 256;
const DRAG_OPACITY = 100;
// Growing into the window over the desktop, and shrinking back.
const DRAG_GROW_TIME = 200; // ms
// A copy dropped on the desktop settling into the window.
const DRAG_LAND_TIME = 150; // ms

const WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

// The app's top-level taskbar windows, in the order they were opened.
export function appWindows(app) {
    return app.get_windows()
        .filter(w => !w.is_skip_taskbar() && !w.get_transient_for() &&
            WINDOW_TYPES.includes(w.get_window_type()))
        .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
}

// Where the windows of the drag are dropped outside any other target: the
// desktop of a monitor. Only there during a drag from the picker (or of an
// app out of Spotlight, which opens a new window there), between the
// windows and the chrome (the dock, the bar and the strip stay on top).
export const DesktopDropTarget = GObject.registerClass(
class DesktopDropTarget extends St.Widget {
    _init() {
        super._init({
            name: 'turtleDesktopDropTarget',
            reactive: false,
            x: 0,
            y: 0,
            width: global.stage.width,
            height: global.stage.height,
        });
        this._delegate = this;
        Main.layoutManager.uiGroup.insert_child_above(this, global.window_group);
    }

    handleDragOver(source) {
        if (source.metaWindow)
            return DND.DragMotionResult.MOVE_DROP;
        if (source.isTurtleAppSource)
            return DND.DragMotionResult.COPY_DROP;
        return DND.DragMotionResult.CONTINUE;
    }

    // Brings the window to the current workspace of the monitor it was
    // dropped on, keeping its place there, and focuses it. An app opens a
    // new window there (or shows its window, if it can't open another).
    acceptDrop(source, _actor, x, y) {
        const rect = new Mtk.Rectangle({x: Math.round(x), y: Math.round(y), width: 1, height: 1});
        const monitor = global.display.get_monitor_index_for_rect(rect);
        const vws = Main.virtualWorkspaces;
        if (source.isTurtleAppSource) {
            const {app} = source;
            console.log(`turtle-dock: ${app.get_id()} dropped on the desktop of m${monitor}`);
            if (!app.can_open_new_window())
                app.activate();
            else if (!vws?.launchOn(app, monitor, vws.getActive(monitor)))
                app.open_new_window(-1);
            return true;
        }
        const window = source.metaWindow;
        const actor = window?.get_compositor_private();
        if (!actor)
            return false;
        // Where the drag's copy shows it, if it grew into the window.
        const frame = source.grownFrame?.() ?? null;
        if (vws)
            vws.moveWindowTo(window, monitor, vws.getActive(monitor));
        else if (monitor >= 0 && window.get_monitor() !== monitor)
            window.move_to_monitor(monitor);
        const placed = frame && window.allows_move() && !window.is_fullscreen() &&
            !window.maximized_horizontally && !window.maximized_vertically;
        if (placed)
            window.move_frame(true, frame.x, frame.y);
        console.log(`turtle-dock: ${window.get_title()} dropped on the desktop of m${monitor}` +
            `${placed ? ` at ${frame.x},${frame.y}` : ''}`);
        // The copy settles into the window, which shows without its own
        // animation.
        source.land?.();
        if (window.minimized)
            Main.wm.skipNextEffect(actor);
        Main.activateWindow(window);
        return true;
    }
});

// A window in the picker: its preview and title, and a close button on
// hover. Click to focus it; drag it elsewhere (see the top).
const PickerItem = GObject.registerClass(
class PickerItem extends St.Button {
    _init(picker, window, scale) {
        super._init({
            style_class: 'turtle-window-picker-item',
            can_focus: true,
            track_hover: true,
            reactive: true,
        });
        this._picker = picker;
        this.metaWindow = window;
        this._delegate = this;

        const content = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this.set_child(content);
        const box = new St.BoxLayout({
            style_class: 'turtle-window-picker-item-box',
            orientation: Clutter.Orientation.VERTICAL,
        });
        content.add_child(box);

        // The window's frame, scaled to fit, its shadows cut off.
        const width = Math.round(PREVIEW_WIDTH * scale);
        const height = Math.round(PREVIEW_HEIGHT * scale);
        const previewBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            width,
            height,
        });
        box.add_child(previewBox);
        const actor = window.get_compositor_private();
        const frame = window.get_frame_rect();
        const buffer = window.get_buffer_rect();
        const fit = Math.min(width / Math.max(frame.width, 1), height / Math.max(frame.height, 1));
        this._previewScale = fit;
        this._frameClip = new Clutter.Actor({
            width: Math.round(frame.width * fit),
            height: Math.round(frame.height * fit),
            clip_to_allocation: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        previewBox.add_child(this._frameClip);
        if (actor) {
            this._clone = new Clutter.Clone({
                source: actor,
                x: Math.round((buffer.x - frame.x) * fit),
                y: Math.round((buffer.y - frame.y) * fit),
                width: Math.round(actor.width * fit),
                height: Math.round(actor.height * fit),
            });
            this._frameClip.add_child(this._clone);
        }

        this._title = new St.Label({
            style_class: 'turtle-window-picker-title',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._title.style = `max-width: ${width}px;`;
        box.add_child(this._title);
        window.connectObject('notify::title', () => this._syncTitle(), this);
        this._syncTitle();

        this._closeButton = new St.Button({
            style_class: 'window-close turtle-window-picker-close',
            child: new St.Icon({icon_name: 'window-close-symbolic'}),
            opacity: 0,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.START,
            reactive: false,
        });
        this._closeButton.connect('clicked', () => {
            this.metaWindow.delete(global.get_current_time());
        });
        content.add_child(this._closeButton);
        this.connect('notify::hover', () => this._syncClose());
        this.connect('key-focus-in', () => this._syncClose());
        this.connect('key-focus-out', () => this._syncClose());

        this.connect('clicked', () => this._picker.activateWindow(this.metaWindow));

        this._drag = null; // see getDragActor()
        this._draggable = DND.makeDraggable(this, {restoreOnSuccess: false});
        this._draggable.connect('drag-begin', () => this._picker.dragBegin(this));
        this._draggable.connect('drag-cancelled', () => this._dragCancelled());
        this._draggable.connect('drag-end',
            (_draggable, _time, dropped) => this._picker.dragEnd(this, dropped));

        this.connect('destroy', () => this.metaWindow.disconnectObject(this));
    }

    // Whether the window is on screen (dims the title otherwise).
    setOnScreen(onScreen) {
        this._title.opacity = onScreen ? 255 : ELSEWHERE_TITLE_OPACITY;
        if (onScreen)
            this.remove_style_class_name('turtle-elsewhere');
        else
            this.add_style_class_name('turtle-elsewhere');
    }

    _syncTitle() {
        this._title.text = this.metaWindow.get_title() ?? '';
    }

    _syncClose() {
        const shown = this.hover || this.has_key_focus();
        this._closeButton.reactive = shown;
        this._closeButton.ease({
            opacity: shown ? 255 : 0,
            duration: CLOSE_FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // DND: the whole window, at the preview's size, shrinking to
    // DRAG_MAX_SIZE (if bigger) and turning translucent. The DND actor is a
    // box the preview's size; the copy in it (the window's actor, at full
    // size, scaled) can grow past it, into the window (setGrown()).
    getDragActor() {
        const actor = this.metaWindow.get_compositor_private();
        if (!actor)
            return new St.Widget();
        const [width, height] = this._clone?.get_transformed_size() ??
            [actor.width * this._previewScale, actor.height * this._previewScale];
        const scale = actor.width > 0 ? width / actor.width : this._previewScale;
        const clone = new Clutter.Clone({
            source: actor,
            width: actor.width,
            height: actor.height,
            scale_x: scale,
            scale_y: scale,
        });
        this.dragActor = new Clutter.Actor({width, height});
        this.dragActor.add_child(clone);
        this.dragActor.connect('notify::x', () => this._keepBelowTop());
        this.dragActor.connect('notify::y', () => this._keepBelowTop());
        clone.connect('notify::scale-y', () => this._keepBelowTop());
        this._drag = {
            actor,
            clone,
            scale, // the preview's
            small: Math.min(scale, DRAG_MAX_SIZE / Math.max(actor.width, actor.height, 1)),
            grabbed: null, // the point of the window under the pointer
            grown: null,
            hidden: null, // the real window's opacity while hidden
        };
        return this.dragActor;
    }

    // While dragged (the pointer at x, y): whether the copy is the window
    // itself under the pointer (over the desktop) or shrunken and
    // translucent.
    setGrown(grown, x, y) {
        const drag = this._drag;
        if (!drag || drag.grown === grown || !this.dragActor)
            return;
        if (!drag.grabbed) {
            // DND keeps the box at a fixed offset from the pointer; the
            // copy scales about the window's point there.
            const gx = x - this.dragActor.x;
            const gy = y - this.dragActor.y;
            drag.grabbed = {x: gx / drag.scale, y: gy / drag.scale};
            drag.clone.set_pivot_point(drag.grabbed.x / Math.max(drag.actor.width, 1),
                drag.grabbed.y / Math.max(drag.actor.height, 1));
            drag.clone.set_position(gx - drag.grabbed.x, gy - drag.grabbed.y);
        }
        drag.grown = grown;
        this._hideWindow(grown);
        drag.clone.ease({
            scale_x: grown ? 1 : drag.small,
            scale_y: grown ? 1 : drag.small,
            opacity: grown ? 255 : DRAG_OPACITY,
            // (growing, _keepBelowTop() moves it)
            ...grown ? {} : {translation_y: 0},
            duration: DRAG_GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // The top bar (or the screen's top edge) stops the grown copy, as it
    // stops a window moved by its titlebar (topLimit(), windowDrop.js): the
    // copy moves down from where the pointer holds it. Runs as the drag
    // moves and as the copy grows.
    _keepBelowTop() {
        const drag = this._drag;
        if (!drag?.grown || !this.dragActor)
            return;
        const {clone} = drag;
        const frame = this.metaWindow.get_frame_rect();
        const buffer = this.metaWindow.get_buffer_rect();
        const corner = (x, y) => clone.apply_relative_transform_to_point(null,
            new Graphene.Point3D({x, y, z: 0}));
        const left = corner(frame.x - buffer.x, frame.y - buffer.y);
        const right = corner(frame.x - buffer.x + frame.width, frame.y - buffer.y);
        // (where it would be at the pointer)
        const top = left.y - clone.translation_y;
        const limit = topLimit({x: left.x, y: top, width: right.x - left.x, height: 1});
        const shift = Math.max(0, Math.ceil(limit - top));
        if (shift !== clone.translation_y)
            clone.translation_y = shift;
    }

    // The real window hides while the copy is it.
    _hideWindow(hide) {
        const drag = this._drag;
        if (!drag || (drag.hidden !== null) === hide)
            return;
        if (hide) {
            drag.hidden = drag.actor.opacity;
            drag.actor.opacity = 0;
        } else {
            if (drag.actor.get_stage())
                drag.actor.opacity = drag.hidden;
            drag.hidden = null;
        }
    }

    // Where the copy shows the window's frame, if it grew into it.
    grownFrame() {
        const drag = this._drag;
        if (!drag?.grown || !drag.grabbed || !this.dragActor)
            return null;
        // (the copy's place at full size)
        const frame = this.metaWindow.get_frame_rect();
        const buffer = this.metaWindow.get_buffer_rect();
        const x = Math.round(this.dragActor.x + drag.clone.x + frame.x - buffer.x);
        const y = Math.round(this.dragActor.y + drag.clone.y + drag.clone.translation_y +
            frame.y - buffer.y);
        // (mutter doesn't keep it below the bar: dropped mid-grow)
        return {x, y: Math.max(y, topLimit({x, y, width: frame.width, height: frame.height}))};
    }

    // Dropped on the desktop: the copy settles into the window where it
    // ends up (the window shows when it's there).
    land() {
        const drag = this._drag;
        if (!drag)
            return;
        this._drag = null;
        const {actor, clone} = drag;
        const hidden = drag.hidden ?? actor.opacity;
        actor.opacity = 0;
        const [x, y] = clone.get_transformed_position();
        const [width] = clone.get_transformed_size();
        const scale = clone.width > 0 ? width / clone.width : 1;
        const copy = new Clutter.Clone({
            source: actor,
            width: clone.width,
            height: clone.height,
            x,
            y,
            scale_x: scale,
            scale_y: scale,
            opacity: clone.opacity,
        });
        Main.layoutManager.uiGroup.add_child(copy);
        const buffer = this.metaWindow.get_buffer_rect();
        copy.ease({
            x: buffer.x,
            y: buffer.y,
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: DRAG_LAND_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (actor.get_stage())
                    actor.opacity = hidden;
                copy.destroy();
            },
        });
    }

    // Esc or a drop nowhere: the copy goes back into the preview.
    _dragCancelled() {
        const drag = this._drag;
        if (!drag)
            return;
        this._hideWindow(false);
        drag.grown = null;
        drag.clone.ease({
            scale_x: drag.scale,
            scale_y: drag.scale,
            translation_y: 0,
            opacity: 255,
            duration: DRAG_GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // The drag ended (after its animations).
    dragEnded() {
        this._hideWindow(false);
        this._drag = null;
    }

    getDragActorSource() {
        return this._clone ?? this;
    }
});

// The popup with an app's windows (see the top). One at a time; it is
// destroyed once closed (and any drag from it ended).
const WindowPicker = class extends PopupMenu.PopupMenu {
    constructor(icon, dockApps) {
        super(icon, 0.5, St.Side.BOTTOM);
        this.app = icon.app;
        this._icon = icon;
        this._dockApps = dockApps;
        this._dragging = null;
        this._destroyed = false;

        this._growTag = {};
        this._growFromIcon();

        this.actor.add_style_class_name('turtle-window-picker');
        this._list = new St.BoxLayout({style_class: 'turtle-window-picker-list'});
        this.box.add_child(this._list);
        Main.uiGroup.add_child(this.actor);
        this.actor.hide();

        this._manager = new PopupMenu.PopupMenuManager(icon);
        this._manager.addMenu(this);

        this.app.connectObject('windows-changed', () => this._queueSync(), this);
        this.connect('open-state-changed', (_menu, open) => {
            // Highlighted while open (not by forcing hover: that would
            // show the icon's label over the picker).
            icon.checked = open;
            this._dockApps.dock.hold('window-picker', open);
            if (!open)
                this._maybeDestroy();
        });
        this.connect('menu-closed', () => this._maybeDestroy());
        this._sync();
    }

    get items() {
        return this._list.get_children();
    }

    popup() {
        if (this.items.length === 0)
            return;
        this.open();
        this._icon.emit('sync-tooltip');
        // Keyboard: arrows and Tab move into the previews.
        this.actor.grab_key_focus();
    }

    // The picker grows out of its icon and shrinks back into it
    // (popupGrow.js), instead of the stock popup animation.
    _growFromIcon() {
        const boxPointer = this._boxPointer;
        const {open, close} = BoxPointer.BoxPointer.prototype;
        const {NONE, SLIDE} = BoxPointer.PopupAnimation;
        boxPointer.open = (animate, onComplete) => {
            open.call(boxPointer, NONE, onComplete);
            if (!(animate & SLIDE))
                return;
            // Where it is is known once it's allocated (before it paints).
            boxPointer.opacity = 0;
            boxPointer.connectObject('notify::allocation', () => {
                boxPointer.disconnectObject(this._growTag);
                PopupGrow.grow(boxPointer, this._growOrigin());
            }, this._growTag);
        };
        boxPointer.close = (animate, onComplete) => {
            boxPointer.disconnectObject(this._growTag);
            if (!boxPointer.visible || !(animate & SLIDE)) {
                close.call(boxPointer, animate, onComplete);
                return;
            }
            PopupGrow.shrink(boxPointer, this._growOrigin(), () => {
                if (!this.isOpen)
                    close.call(boxPointer, NONE, onComplete);
            });
        };
    }

    _growOrigin() {
        // (in the ui group, at the stage's origin; unscaled)
        const box = this._boxPointer.get_allocation_box();
        const icon = this._icon.icon?.icon ?? this._icon;
        return PopupGrow.origin(this._dockApps.dock.itemRect(icon),
            {x: box.x1, y: box.y1, width: box.get_width(), height: box.get_height()});
    }

    activateWindow(window) {
        this.close();
        console.log(`turtle-dock: picker activates ${window.get_title()}`);
        Main.activateWindow(window);
    }

    dragBegin(item) {
        this._dragging = item;
        this._desktopTarget = new DesktopDropTarget();
        // (DND makes the drag's actor after this)
        Main.windowDrop?.beginShellDrag(item.metaWindow, () => item.dragActor);
        // Where the copy stays shrunken: the picker, and the dock down to
        // the screen's edge.
        const [x, y] = this.actor.get_transformed_position();
        const [width, height] = this.actor.get_transformed_size();
        const dash = this._dockApps.dock.dashRect;
        const monitor = Main.layoutManager.primaryMonitor;
        this._dragHome = [
            {x, y, width, height},
            {...dash, height: Math.max(dash.height, monitor.y + monitor.height - dash.y)},
        ];
        this._dragMonitor = {
            dragMotion: event => {
                item.setGrown(this._growsAt(event), event.x, event.y);
                return DND.DragMotionResult.CONTINUE;
            },
        };
        DND.addDragMonitor(this._dragMonitor);
        this.close({fadeOnly: true});
    }

    // Whether the dragged copy grows into the window (see the top).
    _growsAt({targetActor, x, y}) {
        return targetActor === this._desktopTarget && !Main.overview.visible &&
            (Main.windowDrop?.stripMonitor ?? -1) < 0 &&
            !this._dragHome.some(r => x >= r.x && x < r.x + r.width &&
                y >= r.y && y < r.y + r.height);
    }

    dragEnd(item, dropped) {
        if (this._dragging !== item)
            return;
        this._dragging = null;
        DND.removeDragMonitor(this._dragMonitor);
        this._dragMonitor = null;
        item.dragEnded();
        Main.windowDrop?.endShellDrag(dropped);
        this._desktopTarget?.destroy();
        this._desktopTarget = null;
        this._maybeDestroy();
    }

    _queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    // One item per window, in opening order, sized to fit the monitor.
    _sync() {
        if (this._destroyed || this._dragging)
            return;
        const windows = appWindows(this.app).filter(w => w.get_compositor_private());
        if (windows.length === 0) {
            this.close();
            return;
        }
        const current = new Map(this.items.map(item => [item.metaWindow, item]));
        const monitor = Main.layoutManager.findMonitorForActor(this._icon) ??
            Main.layoutManager.primaryMonitor;
        const themeScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Item padding and spacing, roughly (see the stylesheet).
        const itemWidth = (PREVIEW_WIDTH + 24) * themeScale;
        const room = (monitor?.width ?? 1920) - 2 * PICKER_MARGIN * themeScale;
        const scale = themeScale * Math.min(1, Math.max(0.35, room / (windows.length * itemWidth)));
        const unchanged = windows.length === current.size &&
            windows.every((w, i) => this.items[i]?.metaWindow === w) &&
            this._scale === scale;
        if (!unchanged) {
            this._list.destroy_all_children();
            for (const window of windows)
                this._list.add_child(new PickerItem(this, window, scale));
            this._scale = scale;
        }
        for (const item of this.items)
            item.setOnScreen(this._dockApps.isOnScreen(item.metaWindow));
    }

    _maybeDestroy() {
        if (this.isOpen || this._dragging || this._destroyed || this.actor.visible)
            return;
        this.destroy();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this.app.disconnectObject(this);
        this._manager.removeMenu(this);
        this._dockApps.pickerDestroyed(this);
        super.destroy();
    }
};

export class DockApps {
    constructor(dock) {
        this.dock = dock;
        this._vws = null;
        this._picker = null;
        this._tracker = Shell.WindowTracker.get_default();
        this._tracker.connectObject('notify::focus-app',
            () => dock.dash.refreshRunningStyle(), this);
        dock.dash.setRunningStyle(icon => this._style(icon));
        dock.dash.setActivateHandler((icon, button) => this._onActivate(icon, button));
        // The icons may have moved since the windows were minimized.
        const updateMinimized = () => global.display.list_all_windows()
            .filter(w => w.minimized).forEach(w => this.updateIconGeometry(w));
        Main.overview.connectObject(
            'showing', () => {
                this._picker?.close();
                updateMinimized();
            },
            'hiding', updateMinimized,
            this);
        dock.connect('destroy', () => this.destroy());
    }

    // The window picker that is open (tests), or null.
    get picker() {
        return this._picker?.isOpen ? this._picker : null;
    }

    useVirtualWorkspaces(vws) {
        this._vws = vws;
        this.dock.dash.refreshRunningStyle();
    }

    // Whether the window is on screen: on its monitor's current workspace,
    // not minimized.
    isOnScreen(window) {
        return this._shownAmount(window) === 1;
    }

    // How much the window is on screen (0..1, part-way while its monitor
    // switches workspaces).
    _shownAmount(window) {
        if (window.minimized)
            return 0;
        const vws = this._vws;
        if (!vws) {
            const active = global.workspace_manager.get_active_workspace();
            return window.located_on_workspace(active) ? 1 : 0;
        }
        const monitor = window.get_monitor();
        if (monitor < 0 || !vws.isSwitching(monitor))
            return vws.isWindowShown(window) ? 1 : 0;
        return SwitchProgress.blend(monitor,
            ws => SwitchProgress.isWindowOn(window, monitor, ws) ? 1 : 0);
    }

    // The dock item of the window's app (see Dock.getAppItems()), or null.
    itemFor(window) {
        const app = this._tracker.get_window_app(window);
        return app ? this.dock.getAppItems().find(t => t.app === app) ?? null : null;
    }

    // Points the window's (un)minimize animation at its app's icon (see
    // the top). Called as it (un)minimizes, before mutter runs the effect.
    updateIconGeometry(window) {
        const target = this.dock.dash.visible && this.itemFor(window);
        if (!target) {
            window.set_icon_geometry(null);
            return;
        }
        // The icon image, without the item's padding.
        const {x, y, width, height} = this.dock.itemRect(target.icon.icon?.icon ?? target.item);
        if (width <= 0 || height <= 0) {
            window.set_icon_geometry(null);
            return;
        }
        window.set_icon_geometry(new Mtk.Rectangle({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
        }));
    }

    // Restyles an icon after the stock running style (see the top).
    _style(icon) {
        const app = icon.app;
        const running = app.state !== Shell.AppState.STOPPED;
        if (running && this._tracker.focus_app === app)
            icon.add_style_class_name('turtle-focused');
        else
            icon.remove_style_class_name('turtle-focused');

        icon._dot.hide();
        let dots = icon._turtleDots;
        if (!dots) {
            dots = new St.BoxLayout({
                style_class: 'turtle-running-dots',
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.END,
            });
            dots.connect('style-changed', () => {
                dots.translation_y = dots.get_theme_node().get_length('offset-y');
            });
            icon._iconContainer.add_child(dots);
            icon._turtleDots = dots;
        }
        dots.visible = running;
        if (!running)
            return;

        // Still starting (no window yet): one dot, it was just launched here.
        const windows = appWindows(app);
        const amounts = windows.length > 0
            ? windows.map(w => this._shownAmount(w)).sort((a, b) => b - a).slice(0, MAX_DOTS)
            : [1];
        const children = dots.get_children();
        while (children.length < amounts.length) {
            const dot = new St.Widget({style_class: 'app-grid-running-dot'});
            dots.add_child(dot);
            children.push(dot);
        }
        while (children.length > amounts.length)
            children.pop().destroy();
        amounts.forEach((amount, i) => {
            children[i].opacity =
                Math.round(DIMMED_DOT_OPACITY + (255 - DIMMED_DOT_OPACITY) * amount);
        });
    }

    // Plain clicks on an app with more than one window open the picker
    // (in 'focus-first', only when the app is focused already); everything
    // else is stock (see the top).
    _onActivate(icon, button) {
        if (Main.overview.visible || this.dock.clickAction === 'focus-only')
            return false;
        const event = Clutter.get_current_event();
        const modifiers = event ? event.get_state() : 0;
        if (button === Clutter.BUTTON_MIDDLE ||
            (modifiers & Clutter.ModifierType.CONTROL_MASK) !== 0)
            return false;
        const app = icon.app;
        if (app.state !== Shell.AppState.RUNNING || appWindows(app).length < 2)
            return false;
        if (this.dock.clickAction === 'focus-first' && this._tracker.focus_app !== app)
            return false;
        this.openPicker(icon);
        return true;
    }

    // Opens the window picker for an app icon (closing another one).
    openPicker(icon) {
        if (this._picker?.isOpen && this._picker.app === icon.app)
            return this._picker;
        this._picker?.close();
        this._picker = new WindowPicker(icon, this);
        this._picker.popup();
        console.log(`turtle-dock: picker for ${icon.app.get_id()} ` +
            `(${this._picker.items.length} windows)`);
        return this._picker;
    }

    pickerDestroyed(picker) {
        if (this._picker === picker)
            this._picker = null;
    }

    destroy() {
        this._tracker.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._picker?.destroy();
        this._picker = null;
    }
}
