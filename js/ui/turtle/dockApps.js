// turtle-shell: the dock's app icons (dock.js): running dots, the focused
// app's highlight, and the window picker.
//
//  - Dots: one per window of a running app, up to MAX_DOTS. The ones for
//    windows on screen (on their monitor's current workspace, not
//    minimized) are opaque and come first; the others are translucent.
//    While any of its windows are elsewhere, at least the last dot is
//    translucent. A dot stands for a count: a workspace switch fades the
//    dots between the two counts 1:1 (switchProgress.js), and changes
//    nothing between workspaces with as many of the app's windows.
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
//    grouped by workspace: monitors left to right, each monitor's
//    workspaces in order, and in a workspace the windows in the order they
//    were opened (never by recent use). A thin line parts the groups.
//    Titles: windows on their monitor's current workspace bold, others
//    regular; minimized windows' titles regular and dimmed, wherever they
//    are (2026-12-13), and their previews translucent (2026-12-15). The
//    previews show windows as they are, never darkened by Dim Background
//    Windows (backgroundClick.js) while the windows themselves are
//    (2026-12-15). The previews keep their size; past
//    the monitor's width the list scrolls sideways (the wheel too, and a
//    touchpad flick glides on, kineticScroll.js), with an overlay
//    scrollbar that shows only while it scrolls, and opens scrolled to the
//    windows of the current workspace. Click a preview to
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
//    windows stay so, on that monitor); back over the dock or the strip it
//    shrinks again. Dropped while shrunken anywhere but on a target (the
//    strip), the drag is cancelled: the window stays put. Grown, the top
//    bar stops it, as it stops a window moved by its titlebar: it stays
//    grown with the pointer over the bar, and dropped there it is placed
//    below it (2026-12-14). It is never dimmed while dragged (Dim
//    Background Windows, backgroundClick.js).
//  - Dragging an app icon on the desktop (not in the overview; 2026-12-14)
//    pops out its most recently used window that is minimized or isn't on
//    its monitor's current workspace (never one shown there): over
//    the dock it stays the icon (reorder, pin, the trash: stock), over the
//    desktop it grows into the window under the pointer, held near the
//    middle of its top edge (and stopped by the top bar, as above), and
//    over the strip it is a mini window. Dropped on the desktop (or the
//    bar) or the strip, the window moves there as from the picker (so a
//    single window on another workspace, or a minimized one, can be
//    brought over); let go as the icon or a mini window off a target, the
//    drag is cancelled. Apps with no such window, and the overview, keep
//    the stock drag (in the overview, a new window where it is dropped;
//    on the desktop it only reorders on the dock).
//  - The picker grows out of the icon and shrinks back into it, like the
//    folder popups (popupGrow.js).
//  - Double click ('show-previews'): the second click closes the picker
//    that the first one opened and focuses (and raises) the app's most
//    recently used window instead (2026-12-13).
//  - Files dragged out of apps open the picker too, by resting on an icon
//    (dockDragPicker.js).
//  - Attention: a window that asked for the focus and didn't get it
//    (windowAttentionHandler.js) marks its app's icon instead of posting an
//    "is ready" notification. The icon gets an accent background
//    (turtle-attention) until the window is focused, stops asking or
//    closes, and bounces up once, like on macOS: a copy of the icon jumps
//    from where it is to above where it rests and falls back, so it bounces
//    into view even while the dock is slid away (the real icon is hidden
//    meanwhile). Not over a fullscreen window, where the dock stays away;
//    with reduced motion, the dock comes up for a moment instead.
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
import {UndimmedClone} from './backgroundClick.js';
import {DockDragPicker} from './dockDragPicker.js';
import {addKineticScrolling, autoHideScrollbar} from './kineticScroll.js';
import {topLimit} from './windowDrop.js';

const MAX_DOTS = 4;
// The dot of a window that isn't on screen.
const DIMMED_DOT_OPACITY = 90;

// The picker's previews fit in this box (at scale 1).
const PREVIEW_WIDTH = 176;
const PREVIEW_HEIGHT = 110;
// The picker stays this much narrower than its monitor.
const PICKER_MARGIN = 48;
// A wheel click glides the list this long.
const WHEEL_SCROLL_TIME = 200; // ms
// The title and preview of a minimized window.
const MINIMIZED_TITLE_OPACITY = 120;
const MINIMIZED_PREVIEW_OPACITY = 110;
const CLOSE_FADE_TIME = 100;

// An icon asking for attention jumps this much of its height above where
// it rests, and falls back.
const BOUNCE_HEIGHT = 0.6;
const BOUNCE_UP_TIME = 220; // ms
const BOUNCE_DOWN_TIME = 260; // ms

// A window dragged out of its app icon is held this far below its top
// edge (the middle of a header bar).
const ICON_DRAG_GRAB_Y = 20;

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

// The app's top-level taskbar windows, in the order they were opened
// (picture-in-picture windows left out, pip.js).
export function appWindows(app) {
    return app.get_windows()
        .filter(w => !w.is_skip_taskbar() && !w.get_transient_for() &&
            WINDOW_TYPES.includes(w.get_window_type()) &&
            !Main.pip?.isPip(w))
        .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
}

// Whether the window is on its monitor's current workspace (minimized or
// not; tag-along windows always are).
function onCurrentWorkspace(window) {
    const vws = Main.virtualWorkspaces;
    if (!vws)
        return window.located_on_workspace(global.workspace_manager.get_active_workspace());
    const ws = vws.getWorkspaceOf(window);
    return ws === undefined || ws === vws.getActive(window.get_monitor());
}

// Where the windows of the drag are dropped outside any other target: the
// desktop of a monitor. Only there during a drag from the picker or of a
// dock icon on the desktop (or of an app out of Spotlight, which opens a
// new window there), between the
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
        this._aboveChrome = false;
        Main.layoutManager.uiGroup.insert_child_above(this, global.window_group);
    }

    // Above the chrome too (it draws nothing; only what DND picks changes),
    // or just above the windows.
    setAboveChrome(above) {
        if (this._aboveChrome === above)
            return;
        this._aboveChrome = above;
        const group = Main.layoutManager.uiGroup;
        group.set_child_above_sibling(this, above ? null : global.window_group);
    }

    // A window's copy still shrunken (over the dock, or where the picker
    // was) isn't a drop here: let go there, the drag is cancelled.
    _takes(source) {
        return !('windowDrag' in source) || !!source.windowDrag?.grown;
    }

    handleDragOver(source) {
        if (source.metaWindow) {
            return this._takes(source)
                ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE;
        }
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
        if (!actor || !this._takes(source)) {
            if (actor)
                console.log(`turtle-dock: ${window.get_title()} let go shrunken: the drag is cancelled`);
            return false;
        }
        // Where the drag's copy shows it, if it grew into the window.
        const frame = source.windowDrag?.grownFrame() ?? null;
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
        source.windowDrag?.land();
        if (window.minimized)
            Main.wm.skipNextEffect(actor);
        Main.activateWindow(window);
        return true;
    }
});

// What a window dragged out of the dock is with the pointer at x, y (see
// the top): 'home' over the dock down to the screen's edge (or other rects
// in homes, like where the picker was); 'small' with a workspace strip down
// (or in the overview); else 'grown', over the top bar too, which stops it
// as it stops a window moved by its titlebar.
function dragPlace(x, y, homes) {
    if (homes.some(r => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height))
        return 'home';
    if (Main.overview.visible || (Main.windowDrop?.stripMonitor ?? -1) >= 0)
        return 'small';
    return 'grown';
}

// Drives a WindowDragCopy through its drag (copy() returns it once DND has
// made it): its state where the pointer is (dragPlace()), also as a strip
// drops or goes away under a pointer at rest. While the copy is the window
// itself the desktop's drop target is above the chrome, so a drop over the
// top bar lands on the desktop like anywhere else.
class WindowDragFollower {
    constructor(copy, homes) {
        this._copy = copy;
        this._homes = homes;
        this._at = null;
        this.desktop = new DesktopDropTarget();
        this._monitor = {
            dragMotion: event => {
                this._at = [event.x, event.y];
                this._update();
                return DND.DragMotionResult.CONTINUE;
            },
        };
        DND.addDragMonitor(this._monitor);
        Main.windowDrop?.connectObject(
            'strip-shown', () => this._update(),
            'strip-hidden', () => this._update(),
            this);
    }

    _update() {
        const copy = this._copy();
        if (!copy || !this._at)
            return;
        const [x, y] = this._at;
        const state = dragPlace(x, y, this._homes);
        copy.setState(state, x, y);
        this.desktop.setAboveChrome(state === 'grown');
    }

    destroy() {
        DND.removeDragMonitor(this._monitor);
        Main.windowDrop?.disconnectObject(this);
        this.desktop.destroy();
    }
}

// A window dragged out of the dock: a window picker preview, or an app
// icon dragged on the desktop (see the top). DND's actor is a box the size
// of what is dragged; the copy in it (the window's actor at full size,
// scaled) can grow past it. Its states (setState()):
//  - 'grown': the window itself under the pointer (over the desktop); the
//    real window hides meanwhile.
//  - 'small': a translucent mini window, at most DRAG_MAX_SIZE.
//  - 'home': back in its app icon (the copy gone, the icon showing); for a
//    preview, the same as 'small'.
class WindowDragCopy {
    // width, height: the box's; scale: the copy's at first (a preview's).
    // icon: the stock drag actor of an app icon, shown in the box until the
    // window pops out of it (the copy starts hidden in it), held at grab
    // (a point of the window's buffer); else null, and the window is held
    // where the pointer took the preview.
    constructor(window, {width, height, scale = 1, icon = null, grab = null}) {
        this.window = window;
        const actor = window.get_compositor_private();
        this._actor = actor;
        this._icon = icon;
        const size = Math.max(actor.width, actor.height, 1);
        // (hidden in the icon, the icon's size)
        this._scale = icon ? Math.min(width, height) / size : scale;
        this.small = Math.min(icon ? 1 : scale, DRAG_MAX_SIZE / size);
        this.clone = new Clutter.Clone({
            source: actor,
            width: actor.width,
            height: actor.height,
            scale_x: this._scale,
            scale_y: this._scale,
            opacity: icon ? 0 : 255,
        });
        this.box = new Clutter.Actor({width, height});
        if (icon) {
            icon.set_size(width, height);
            this.box.add_child(icon);
        }
        this.box.add_child(this.clone);
        this.box.connect('notify::x', () => this._keepBelowTop());
        this.box.connect('notify::y', () => this._keepBelowTop());
        this.clone.connect('notify::scale-y', () => this._keepBelowTop());
        this.grabbed = grab; // the point of the window under the pointer
        this._placed = false;
        this._state = null;
        this._hidden = null; // the real window's opacity while hidden
        this._landed = false;
        // The copy paints the window's effects: no dim (backgroundClick.js).
        Main.backgroundClick?.keepUndimmed(window, true);
    }

    // Whether the copy is the window itself (over the desktop).
    get grown() {
        return this._state === 'grown';
    }

    // While dragged, the pointer at x, y (see the class).
    setState(state, x, y) {
        if (state === 'home' && !this._icon)
            state = 'small';
        if (this._state === state || this._landed)
            return;
        const {clone} = this;
        if (!this._placed) {
            // DND keeps the box at a fixed offset from the pointer; the
            // copy scales about the window's point there.
            const gx = x - this.box.x;
            const gy = y - this.box.y;
            this.grabbed ??= {x: gx / this._scale, y: gy / this._scale};
            clone.set_pivot_point(this.grabbed.x / Math.max(this._actor.width, 1),
                this.grabbed.y / Math.max(this._actor.height, 1));
            clone.set_position(gx - this.grabbed.x, gy - this.grabbed.y);
            this._placed = true;
        }
        this._state = state;
        const grown = state === 'grown';
        this._hideWindow(grown);
        const scale = {grown: 1, small: this.small, home: this._scale}[state];
        const opacity = {grown: 255, small: DRAG_OPACITY, home: 0}[state];
        clone.ease({
            scale_x: scale,
            scale_y: scale,
            opacity,
            // (growing, _keepBelowTop() moves it)
            ...grown ? {} : {translation_y: 0},
            duration: DRAG_GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._icon?.ease({
            opacity: state === 'home' ? 255 : 0,
            duration: DRAG_GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // The top bar (or the screen's top edge) stops the grown copy, as it
    // stops a window moved by its titlebar (topLimit(), windowDrop.js): the
    // copy moves down from where the pointer holds it. Runs as the drag
    // moves and as the copy grows.
    _keepBelowTop() {
        if (!this.grown)
            return;
        const {clone} = this;
        const frame = this.window.get_frame_rect();
        const buffer = this.window.get_buffer_rect();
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
        if ((this._hidden !== null) === hide)
            return;
        if (hide) {
            this._hidden = this._actor.opacity;
            this._actor.opacity = 0;
        } else {
            if (this._actor.get_stage())
                this._actor.opacity = this._hidden;
            this._hidden = null;
        }
    }

    // Where the copy shows the window's frame, if it grew into it.
    grownFrame() {
        if (!this.grown || !this.grabbed)
            return null;
        // (the copy's place at full size)
        const frame = this.window.get_frame_rect();
        const buffer = this.window.get_buffer_rect();
        const {clone} = this;
        const x = Math.round(this.box.x + clone.x + frame.x - buffer.x);
        const y = Math.round(this.box.y + clone.y + clone.translation_y + frame.y - buffer.y);
        // (mutter doesn't keep it below the bar: dropped mid-grow)
        return {x, y: Math.max(y, topLimit({x, y, width: frame.width, height: frame.height}))};
    }

    // Dropped on the desktop: the copy settles into the window where it
    // ends up (the window shows when it's there).
    land() {
        if (this._landed)
            return;
        this._landed = true;
        const {clone} = this;
        const actor = this._actor;
        const hidden = this._hidden ?? actor.opacity;
        this._hidden = null;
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
        const buffer = this.window.get_buffer_rect();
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

    // Esc or a drop nowhere: the copy goes back where it came from (the
    // preview, or into the icon) as DND moves the box back.
    cancel() {
        if (this._landed)
            return;
        this._hideWindow(false);
        this._state = null;
        this.clone.ease({
            scale_x: this._scale,
            scale_y: this._scale,
            translation_y: 0,
            opacity: this._icon ? 0 : 255,
            duration: DRAG_GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._icon?.ease({
            opacity: 255,
            duration: DRAG_GROW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // The drag ended (after its animations).
    ended() {
        if (!this._landed)
            this._hideWindow(false);
        Main.backgroundClick?.keepUndimmed(this.window, false);
    }
}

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
            // Not darkened by Dim Background Windows (see the top).
            this._clone = new UndimmedClone({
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
        this._closeButton.visible = !picker.forDrag;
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

    // Whether the window is open on its monitor's current workspace (bolds
    // the title).
    setCurrent(current) {
        if (current)
            this.add_style_class_name('turtle-current');
        else
            this.remove_style_class_name('turtle-current');
    }

    // Whether the window is minimized (dims the title and the preview).
    setMinimized(minimized) {
        this._title.opacity = minimized ? MINIMIZED_TITLE_OPACITY : 255;
        this._frameClip.opacity = minimized ? MINIMIZED_PREVIEW_OPACITY : 255;
        if (minimized)
            this.add_style_class_name('turtle-minimized');
        else
            this.remove_style_class_name('turtle-minimized');
    }

    // Whether a file is held over it (an app's drag, which the shell gets no
    // hover for).
    setDropHover(hover) {
        if (hover)
            this.add_style_pseudo_class('hover');
        else
            this.remove_style_pseudo_class('hover');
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

    // DND: the whole window, at the preview's size (WindowDragCopy).
    getDragActor() {
        const actor = this.metaWindow.get_compositor_private();
        if (!actor)
            return new St.Widget();
        const [width, height] = this._clone?.get_transformed_size() ??
            [actor.width * this._previewScale, actor.height * this._previewScale];
        const scale = actor.width > 0 ? width / actor.width : this._previewScale;
        this._drag = new WindowDragCopy(this.metaWindow, {width, height, scale});
        this.dragActor = this._drag.box;
        return this.dragActor;
    }

    // The drag's copy of the window (DesktopDropTarget), while dragged.
    get windowDrag() {
        return this._drag;
    }

    // Whether the copy is the window itself (over the desktop), not
    // shrunken.
    get grown() {
        return !!this._drag?.grown;
    }

    // Esc or a drop nowhere: the copy goes back into the preview.
    _dragCancelled() {
        this._drag?.cancel();
    }

    // The drag ended (after its animations).
    dragEnded() {
        this._drag?.ended();
        this._drag = null;
    }

    getDragActorSource() {
        return this._clone ?? this;
    }
});

// The popup with an app's windows (see the top). One at a time; it is
// destroyed once closed (and any drag from it ended). forDrag: for a file
// dragged out of an app, so without a grab (dockDragPicker.js).
const WindowPicker = class extends PopupMenu.PopupMenu {
    constructor(icon, dockApps, {forDrag = false} = {}) {
        super(icon, 0.5, St.Side.BOTTOM);
        this.app = icon.app;
        this.forDrag = forDrag;
        this._icon = icon;
        this._dockApps = dockApps;
        this._dragging = null;
        this._destroyed = false;

        this._growTag = {};
        this._growFromIcon();

        this.actor.add_style_class_name('turtle-window-picker');
        this._list = new St.BoxLayout({style_class: 'turtle-window-picker-list'});
        // (Never St.PolicyType.NEVER: sideways, the view would ask for the
        // list's whole width, going off screen; vertically, St would show
        // the sideways scrollbar by comparing the list's width with the
        // view's height. The list never needs a vertical one, but St
        // counts the sideways one's height against it, so it stays
        // hidden; with no width, as St still counts it as shown and would
        // stop the right edge's fade that much short of the edge. Overlay
        // scrollbars, so St keeps no room for one; the list makes room
        // once it scrolls.)
        this._scrollView = new St.ScrollView({
            style_class: 'turtle-window-picker-scroll',
            hscrollbar_policy: St.PolicyType.AUTOMATIC,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            child: this._list,
        });
        const vbar = this._scrollView.get_children().find(c => c instanceof St.ScrollBar &&
            c.orientation === Clutter.Orientation.VERTICAL);
        vbar?.hide();
        vbar?.set_width(0);
        this._scrollView.connect('notify::hscrollbar-visible', () => {
            if (this._scrollView.hscrollbar_visible)
                this._list.add_style_class_name('turtle-scrolling');
            else
                this._list.remove_style_class_name('turtle-scrolling');
        });
        // A wheel scrolls the list sideways; a touchpad flick glides on
        // (connected first: _onScroll() stops the event).
        this._kinetic = addKineticScrolling(this._scrollView, {horizontal: true});
        this._wheel = null; // {to, time}: a wheel click's glide
        this._scrollView.connect('scroll-event', (_actor, event) => this._onScroll(event));
        // (a press on the scrollbar ends the opening's aim, see
        // _scrollToCurrent())
        this._scrollView.connect('captured-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN)
                this._stopScrollToCurrent();
            return Clutter.EVENT_PROPAGATE;
        });
        // (not for the jump to the current workspace on opening)
        this._jumping = false;
        autoHideScrollbar(this._scrollView, {horizontal: true, skip: () => this._jumping});
        this.box.add_child(this._scrollView);
        Main.uiGroup.add_child(this.actor);
        this.actor.hide();

        if (!forDrag) {
            this._manager = new PopupMenu.PopupMenuManager(icon);
            this._manager.addMenu(this);
        }

        this.app.connectObject('windows-changed', () => this._queueSync(), this);
        this.openTime = 0; // the time of the click that opened it (see the top)
        this.connect('open-state-changed', (_menu, open) => {
            // Highlighted while open (not by forcing hover: that would
            // show the icon's label over the picker).
            icon.checked = open;
            if (!open)
                this._maybeDoubleClick();
            this._dockApps.dock.hold('window-picker', open);
            if (!open)
                this._maybeDestroy();
        });
        this.connect('menu-closed', () => this._maybeDestroy());
        this._sync();
    }

    get items() {
        return this._list.get_children().filter(child => child instanceof PickerItem);
    }

    // Closed by a press on its icon right after the click that opened it:
    // a double click, which focuses the app's most recent window.
    _maybeDoubleClick() {
        const event = Clutter.get_current_event();
        if (!this.openTime || event?.type() !== Clutter.EventType.BUTTON_PRESS ||
            event.get_button() !== Clutter.BUTTON_PRIMARY)
            return;
        const interval = global.stage.context.get_settings().double_click_time;
        if (event.get_time() - this.openTime > interval)
            return;
        const [x, y] = event.get_coords();
        const [ix, iy] = this._icon.get_transformed_position();
        const [width, height] = this._icon.get_transformed_size();
        if (x < ix || x >= ix + width || y < iy || y >= iy + height)
            return;
        this.openTime = 0;
        // The release that follows doesn't click the icon (it missed the
        // press), so nothing opens the picker again.
        console.log(`turtle-dock: double click on ${this.app.get_id()}: its last window`);
        this._dockApps.activateRecent(this.app);
    }

    get scrollView() {
        return this._scrollView;
    }

    popup() {
        if (this.items.length === 0)
            return;
        this._scrollToCurrent();
        this.open();
        if (this.forDrag)
            return;
        this._icon.emit('sync-tooltip');
        // Keyboard: arrows and Tab move into the previews.
        this.actor.grab_key_focus();
    }

    // Where it is on the stage at full size (it may still be growing).
    get rect() {
        const box = this._boxPointer.get_allocation_box();
        return {x: box.x1, y: box.y1, width: box.get_width(), height: box.get_height()};
    }

    // The preview at a stage position, or null.
    itemAt(x, y) {
        return this.items.find(item => {
            const [ok, ix, iy] = item.transform_stage_point(x, y);
            return ok && ix >= 0 && ix < item.width && iy >= 0 && iy < item.height;
        }) ?? null;
    }

    // Highlights the preview a file is held over (null: none).
    setDropItem(item) {
        if (this._dropItem === item)
            return;
        // (the list may have been made anew)
        if (this.items.includes(this._dropItem))
            this._dropItem.setDropHover(false);
        this._dropItem = item;
        item?.setDropHover(true);
    }

    // Scrolls a list too long to fit, rightwards for a positive distance.
    scrollBy(distance) {
        const adjustment = this._scrollView.hadjustment;
        const {lower, upper, page_size: page} = adjustment;
        if (upper - lower <= page)
            return;
        this._stopScrollToCurrent();
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        adjustment.value = Math.clamp(adjustment.value + (rtl ? -distance : distance),
            lower, upper - page);
    }

    close(params) {
        // Shrinking away, it doesn't take a drop from what is below.
        if (this.forDrag && this.isOpen)
            Shell.util_set_hidden_from_pick(this.actor, true);
        return super.close(params);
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
        const icon = this._icon.icon?.icon ?? this._icon;
        return PopupGrow.origin(this._dockApps.dock.itemRect(icon), this.rect);
    }

    activateWindow(window, time) {
        this.close();
        console.log(`turtle-dock: picker activates ${window.get_title()}`);
        Main.activateWindow(window, time);
    }

    dragBegin(item) {
        this._dragging = item;
        // Where the copy stays shrunken: the picker, and the dock down to
        // the screen's edge.
        const [x, y] = this.actor.get_transformed_position();
        const [width, height] = this.actor.get_transformed_size();
        // (DND makes the drag's actor after this)
        this._follower = new WindowDragFollower(() => item.windowDrag,
            [{x, y, width, height}, this._dockApps.dockHome()]);
        Main.windowDrop?.beginShellDrag(item.metaWindow, () => item.dragActor);
        this.close({fadeOnly: true});
    }

    dragEnd(item, dropped) {
        if (this._dragging !== item)
            return;
        this._dragging = null;
        item.dragEnded();
        Main.windowDrop?.endShellDrag(dropped);
        this._follower?.destroy();
        this._follower = null;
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

    // A vertical wheel or swipe scrolls sideways (St scrolls the other
    // way). A wheel click glides there, a touchpad follows the fingers
    // (and glides on, see the constructor).
    _onScroll(event) {
        // (mutter follows a touchpad's deltas with emulated wheel clicks,
        // see kineticScroll.js)
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_STOP;
        this._stopScrollToCurrent();
        const adjustment = this._scrollView.hadjustment;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const direction = event.get_scroll_direction();
        // (any glide was stopped by kineticScroll.js, which started a new
        // one if the fingers just lifted)
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            this._wheel = null;
            const [dx, dy] = event.get_scroll_delta();
            const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
            if (delta !== 0)
                adjustment.adjust_for_scroll_event(rtl ? -delta : delta);
            return Clutter.EVENT_STOP;
        }
        let delta = direction === Clutter.ScrollDirection.UP ||
            direction === Clutter.ScrollDirection.LEFT ? -1 : 1;
        if (rtl)
            delta = -delta;
        // Clicks in a row add up (st_adjustment_adjust_for_scroll_event()'s
        // step).
        const now = GLib.get_monotonic_time() / 1000;
        const from = this._wheel && now - this._wheel.time < WHEEL_SCROLL_TIME
            ? this._wheel.to : adjustment.value;
        const {lower, upper, page_size: page} = adjustment;
        const to = Math.clamp(from + delta * Math.pow(page, 2 / 3),
            lower, Math.max(lower, upper - page));
        this._wheel = {to, time: now};
        adjustment.ease(to, {
            duration: WHEEL_SCROLL_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        return Clutter.EVENT_STOP;
    }

    // As the list is laid out, scrolls it to the windows on the current
    // workspace of the icon's monitor (else of any monitor): centered if
    // they fit, else from the first one. (Layout takes a few passes; it
    // aims again after each, until something else scrolls it.)
    _scrollToCurrent() {
        const adjustment = this._scrollView.hadjustment;
        this._stopScrollToCurrent();
        adjustment.connectObject('changed', () => {
            if (adjustment.page_size <= 0)
                return;
            const items = this.items;
            const monitor = this._monitorIndex();
            const first = items.find(i => i.current && i.metaWindow.get_monitor() === monitor) ??
                items.find(i => i.current);
            if (!first)
                return;
            const group = items.filter(i => i.groupKey === first.groupKey);
            const x1 = group[0].get_allocation_box().x1;
            const x2 = group.at(-1).get_allocation_box().x2;
            const {lower, upper, page_size: page} = adjustment;
            const value = x2 - x1 <= page ? (x1 + x2 - page) / 2 : x1;
            this._kinetic.stop();
            this._jumping = true;
            adjustment.value = Math.clamp(value, lower, Math.max(lower, upper - page));
            this._jumping = false;
        }, this._scrollTag ??= {});
    }

    _stopScrollToCurrent() {
        this._scrollView.hadjustment.disconnectObject(this._scrollTag ??= {});
    }

    // Scrolls the item into view (keyboard focus).
    scrollToItem(item) {
        this._stopScrollToCurrent();
        const adjustment = this._scrollView.hadjustment;
        const {x1, x2} = item.get_allocation_box();
        const {value, upper, page_size: page} = adjustment;
        let target;
        if (x1 < value)
            target = x1;
        else if (x2 > value + page)
            target = x2 - page;
        else
            return;
        adjustment.ease(Math.clamp(target, 0, Math.max(0, upper - page)), {
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _monitorIndex() {
        return Main.layoutManager.findIndexForActor(this._icon);
    }

    // The windows grouped by workspace (see the top): [window, group key].
    _ordered(windows) {
        const vws = Main.virtualWorkspaces;
        const monitors = Main.layoutManager.monitors;
        const placed = windows.map(window => {
            const monitor = window.get_monitor();
            const geometry = monitors[monitor];
            let ws;
            if (vws)
                ws = vws.getWorkspaceOf(window) ?? vws.getActive(monitor);
            else
                ws = window.get_workspace()?.index() ?? -1;
            return {
                window, monitor, ws,
                x: geometry?.x ?? 0,
                y: geometry?.y ?? 0,
                seq: window.get_stable_sequence(),
            };
        });
        placed.sort((a, b) => a.x - b.x || a.y - b.y || a.monitor - b.monitor ||
            a.ws - b.ws || a.seq - b.seq);
        return placed.map(p => [p.window, `${p.monitor}:${p.ws}`]);
    }

    // One item per window, grouped by workspace, at most as wide as the
    // monitor (scrolling past it).
    _sync() {
        if (this._destroyed || this._dragging)
            return;
        const windows = appWindows(this.app).filter(w => w.get_compositor_private());
        if (windows.length === 0) {
            this.close();
            return;
        }
        const ordered = this._ordered(windows);
        const monitor = Main.layoutManager.findMonitorForActor(this._icon) ??
            Main.layoutManager.primaryMonitor;
        const themeScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // (in the stylesheet's px)
        const room = (monitor?.width ?? 1920) / themeScale - 2 * PICKER_MARGIN;
        const scale = themeScale;
        this._scrollView.style = `max-width: ${Math.floor(room)}px;`;
        const layout = ordered.map(([w, key]) => `${w.get_stable_sequence()}@${key}`).join();
        if (layout !== this._layout || this._scale !== scale) {
            this._list.destroy_all_children();
            let lastKey = null;
            for (const [window, key] of ordered) {
                if (lastKey !== null && key !== lastKey) {
                    this._list.add_child(new St.Widget({
                        style_class: 'turtle-window-picker-separator',
                        y_expand: true,
                    }));
                }
                lastKey = key;
                const item = new PickerItem(this, window, scale);
                item.groupKey = key;
                item.connect('key-focus-in', () => this.scrollToItem(item));
                this._list.add_child(item);
            }
            this._layout = layout;
            this._scale = scale;
        }
        for (const item of this.items) {
            const {minimized} = item.metaWindow;
            item.current = onCurrentWorkspace(item.metaWindow);
            item.setCurrent(item.current && !minimized);
            item.setMinimized(minimized);
        }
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
        this._stopScrollToCurrent();
        this.app.disconnectObject(this);
        this._manager?.removeMenu(this);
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
        this._attention = new Set(); // windows asking for attention (see the top)
        this._attentionTag = {};
        this._bounces = new Map(); // icon -> {clone, stop}
        this._tracker.connectObject('notify::focus-app',
            () => dock.dash.refreshRunningStyle(), this);
        dock.dash.setRunningStyle(icon => this._style(icon));
        dock.dash.setActivateHandler((icon, button) => this._onActivate(icon, button));
        this._iconDrag = null; // see _iconDragActor()
        dock.dash.setDragActorHandler((icon, stock) => this._iconDragActor(icon, stock));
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
        this._dragPicker = new DockDragPicker(this);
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

    // Marks the app icon of a window that asked for the focus and didn't
    // get it, and bounces it once (see the top). False if the app has no
    // icon here.
    markAttention(window) {
        const target = this.itemFor(window);
        if (!target)
            return false;
        if (this._attention.has(window))
            return true;
        const marked = this.hasAttention(target.app);
        this._attention.add(window);
        const clear = () => this._clearAttention(window);
        window.connectObject(
            'notify::demands-attention', () => {
                if (!window.demands_attention && !window.urgent)
                    clear();
            },
            'notify::urgent', () => {
                if (!window.demands_attention && !window.urgent)
                    clear();
            },
            'focus', clear,
            'unmanaged', clear,
            this._attentionTag);
        this.dock.dash.refreshRunningStyle();
        if (!marked)
            this._bounce(target.icon);
        return true;
    }

    // Whether a window of the app asks for attention (its icon is marked).
    hasAttention(app) {
        for (const window of this._attention) {
            if (this._tracker.get_window_app(window) === app)
                return true;
        }
        return false;
    }

    // The jumping copy of the app's icon while it bounces, or null (tests).
    bouncingClone(app) {
        for (const [icon, {clone}] of this._bounces) {
            if (icon.app === app)
                return clone;
        }
        return null;
    }

    _clearAttention(window) {
        if (!this._attention.delete(window))
            return;
        window.disconnectObject(this._attentionTag);
        this.dock.dash.refreshRunningStyle();
    }

    // A copy of the icon jumps from where it is drawn (below the screen
    // while the dock is slid away) to above where it rests, and falls back.
    _bounce(icon) {
        if (this._bounces.has(icon) || !this.dock.canBounce)
            return;
        if (!St.Settings.get().enable_animations) {
            // The dock comes up for a moment, as for an edge push.
            this.dock.revealForDrag();
            return;
        }
        const monitor = Main.layoutManager.primaryMonitor;
        const [x, y] = icon.get_transformed_position();
        const [width, height] = icon.get_transformed_size();
        const rest = this.dock.itemRect(icon);
        if (!monitor || width <= 0 || height <= 0)
            return;

        // Clipped to the monitor, so it doesn't show on one below.
        const box = new Clutter.Actor({
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            clip_to_allocation: true,
        });
        const clone = new Clutter.Clone({
            source: icon,
            x: x - monitor.x,
            y: y - monitor.y,
            width,
            height,
        });
        box.add_child(clone);
        Main.layoutManager.uiGroup.insert_child_above(box, this.dock);
        icon.opacity = 0;
        // Drawn over a window that fills the monitor too.
        global.compositor.disable_unredirect();

        const stop = (iconDestroyed = false) => {
            if (this._bounces.get(icon)?.stop !== stop)
                return;
            this._bounces.delete(icon);
            if (!iconDestroyed) {
                icon.disconnectObject(box);
                icon.opacity = 255;
            }
            box.destroy();
            global.compositor.enable_unredirect();
        };
        this._bounces.set(icon, {clone, stop});
        // (The app closed meanwhile.)
        icon.connectObject('destroy', () => stop(true), box);
        console.log(`turtle-dock: bouncing ${icon.app.get_id()} (from ${Math.round(y)}, rest ${Math.round(rest.y)})`);

        clone.ease({
            translation_y: rest.y - height * BOUNCE_HEIGHT - y,
            duration: BOUNCE_UP_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: finished => {
                if (!finished) {
                    stop();
                    return;
                }
                clone.ease({
                    translation_y: 0,
                    duration: BOUNCE_DOWN_TIME,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onStopped: () => stop(),
                });
            },
        });
    }

    // Restyles an icon after the stock running style (see the top).
    _style(icon) {
        const app = icon.app;
        const running = app.state !== Shell.AppState.STOPPED;
        if (running && this._tracker.focus_app === app)
            icon.add_style_class_name('turtle-focused');
        else
            icon.remove_style_class_name('turtle-focused');
        if (running && this.hasAttention(app))
            icon.add_style_class_name('turtle-attention');
        else
            icon.remove_style_class_name('turtle-attention');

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
        const amounts = windows.length > 0 ? this._dotAmounts(windows) : [1];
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

    // How opaque each dot is (0..1): one dot per window, up to MAX_DOTS,
    // the ones for windows on screen first. While any windows are elsewhere,
    // the last dot stays dimmed for them. A dot stands for a count, not a
    // window: switching between workspaces with as many of the app's
    // windows changes nothing, and otherwise the dots between the two
    // counts fade 1:1 with the switch.
    _dotAmounts(windows) {
        const total = windows.length;
        const count = Math.min(total, MAX_DOTS);
        // Opaque dots when bright windows are on screen.
        const opaque = bright => total > bright
            ? Math.min(bright, count - 1) : Math.min(bright, count);
        const amounts = new Array(count).fill(0);
        for (const [bright, weight] of this._onScreenCounts(windows)) {
            const n = opaque(bright);
            for (let i = 0; i < n; i++)
                amounts[i] += weight;
        }
        return amounts.map(a => Math.clamp(a, 0, 1));
    }

    // How many of the windows are on screen: [count, weight] pairs, the
    // weights adding up to 1. One pair at rest; while monitors switch
    // workspaces, the counts at both ends of each switch, weighted by how
    // far it got.
    _onScreenCounts(windows) {
        const vws = this._vws;
        let counts = new Map([[0, 1]]);
        // (in pairs: [count, weight])
        const add = pairs => {
            const next = new Map();
            for (const [c, w] of counts) {
                for (const [n, v] of pairs)
                    next.set(c + n, (next.get(c + n) ?? 0) + w * v);
            }
            counts = next;
        };
        const shown = windows.filter(w => !w.minimized);
        if (!vws) {
            const active = global.workspace_manager.get_active_workspace();
            add([[shown.filter(w => w.located_on_workspace(active)).length, 1]]);
            return counts;
        }
        const byMonitor = new Map();
        for (const window of shown) {
            const monitor = window.get_monitor();
            if (!byMonitor.has(monitor))
                byMonitor.set(monitor, []);
            byMonitor.get(monitor).push(window);
        }
        for (const [monitor, list] of byMonitor) {
            if (monitor < 0 || !vws.isSwitching(monitor)) {
                add([[list.filter(w => vws.isWindowShown(w)).length, 1]]);
                continue;
            }
            const {from, to, t} = vws.getBlend(monitor);
            const on = ws => list.filter(w => SwitchProgress.isWindowOn(w, monitor, ws)).length;
            add(t > 0 ? [[on(from), 1 - t], [on(to), t]] : [[on(from), 1]]);
        }
        return counts;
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
        const picker = this.openPicker(icon);
        // (a second click soon after is a double click, in 'show-previews')
        if (this.dock.clickAction === 'show-previews')
            picker.openTime = event?.get_time() ?? 0;
        return true;
    }

    // Focuses and raises the app's most recently used window (a double
    // click), sliding to its workspace if it's elsewhere.
    activateRecent(app) {
        const window = app.get_windows().find(w => appWindows(app).includes(w));
        if (window)
            Main.activateWindow(window);
        else
            app.activate();
    }

    // Whether the app has windows for the picker.
    hasWindows(app) {
        return appWindows(app).length > 0;
    }

    // Opens the window picker for an app icon (closing another one).
    // params: WindowPicker's.
    openPicker(icon, params = {}) {
        if (this._picker?.isOpen && this._picker.app === icon.app)
            return this._picker;
        this._picker?.close();
        this._picker = new WindowPicker(icon, this, params);
        this._picker.popup();
        console.log(`turtle-dock: picker for ${icon.app.get_id()} ` +
            `(${this._picker.items.length} windows)`);
        return this._picker;
    }

    // The dock down to the screen's edge (dragPlace()).
    dockHome() {
        const dash = this.dock.dashRect;
        const monitor = Main.layoutManager.primaryMonitor;
        return {...dash, height: Math.max(dash.height, monitor.y + monitor.height - dash.y)};
    }

    // An app icon dragged on the desktop: its most recently used window
    // that is minimized or on another workspace pops out of it (see the
    // top). Returns DND's actor, or null for the stock drag (in the
    // overview, or an app with no such window).
    _iconDragActor(icon, stockActor) {
        if (Main.overview.visible || this._iconDrag || !icon._draggable)
            return null;
        const {app} = icon;
        const windows = appWindows(app);
        const window = app.get_windows().find(w => windows.includes(w) &&
            (w.minimized || !onCurrentWorkspace(w)));
        if (!window?.get_compositor_private())
            return null;
        const [width, height] = icon.get_size();
        const frame = window.get_frame_rect();
        const buffer = window.get_buffer_rect();
        const copy = new WindowDragCopy(window, {
            width,
            height,
            icon: stockActor(),
            grab: {
                x: frame.x - buffer.x + frame.width / 2,
                y: frame.y - buffer.y + Math.min(ICON_DRAG_GRAB_Y, frame.height / 2),
            },
        });
        const follower = new WindowDragFollower(() => copy, [this.dockHome()]);
        // What the workspace strip and the desktop take (dropItem(),
        // workspaceStrip.js; DesktopDropTarget).
        icon.metaWindow = window;
        icon.windowDrag = copy;
        Main.windowDrop?.beginShellDrag(window, () => copy.box);
        const drag = {icon, copy};
        this._iconDrag = drag;
        const draggable = icon._draggable;
        draggable.connectObject(
            'drag-cancelled', () => copy.cancel(),
            'drag-end', (_draggable, _time, dropped) => {
                draggable.disconnectObject(drag);
                copy.ended();
                delete icon.metaWindow;
                delete icon.windowDrag;
                Main.windowDrop?.endShellDrag(dropped);
                follower.destroy();
                this._iconDrag = null;
            },
            drag);
        console.log(`turtle-dock: dragging ${window.get_title()} out of ${app.get_id()}`);
        return copy.box;
    }

    pickerDestroyed(picker) {
        if (this._picker === picker)
            this._picker = null;
    }

    destroy() {
        this._tracker.disconnectObject(this);
        Main.overview.disconnectObject(this);
        for (const window of this._attention)
            window.disconnectObject(this._attentionTag);
        this._attention.clear();
        for (const {stop} of [...this._bounces.values()])
            stop();
        this._dragPicker.destroy();
        this._picker?.destroy();
        this._picker = null;
    }
}
