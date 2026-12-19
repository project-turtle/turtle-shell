// turtle-shell: a floating workspace pill at the top of every monitor but
// the primary one (which has the top bar's indicator).
//
//  - It shows that monitor's workspaces as dots, and works like the top
//    bar's indicator: a click toggles the overview, scrolling switches the
//    monitor's workspace, and a window dragged onto it drops the monitor's
//    workspace strip (windowDrop.js).
//  - Like the dock it reserves no space. It slides up out of the way while a
//    window overlaps it, and comes back when the pointer pushes against the
//    top edge, while it is hovered, and for the whole of a window drag.
//    Where another monitor is above, the pointer crosses there instead (no
//    barrier), and the pill doesn't slide onto that monitor. Like the
//    dock's, its hover area reaches the screen edge: a pointer still
//    pressing the edge keeps it. Clicks and scrolls there work like on the
//    pill (like the top bar's buttons and the dock's icons reaching the
//    screen edge), and hovering there highlights the pill.
//  - It looks like the top bar's indicator floating on the wallpaper: no
//    background, white dots with the bar's soft shadow. While a window is
//    under it (where it shows anyway: pushed in, hovered, a window drag) it
//    has a solid black pill behind the dots, and it fades back to clear
//    once the window is gone. Like the bar's black, that follows switches of
//    its monitor's workspaces and the overview 1:1 (switchProgress.js);
//    other changes ease. With the solid top bar style (`panel-style`, or
//    `panel-transparent` off), it is always black, like the bar. The
//    shadow style's gradient is the bar's alone; the pill stays clear.
//  - Shown over a window that covers its whole monitor (maximized: there is
//    no top bar here), it keeps mutter from scanning that window out
//    directly, which would skip drawing the pill (like the OSDs do).
//  - It is hidden in the overview (each monitor has its strip there), on
//    monitors showing a fullscreen window, and on the lock screen.
//
// On with the turtle panel layout and per-monitor workspaces.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Layout from '../layout.js';
import * as Main from '../main.js';
import {createMonitorDots} from '../panel.js';
import {readPanelStyle} from './panelLook.js';
import * as SwitchProgress from './switchProgress.js';

const TURTLE_SCHEMA = 'org.gnome.shell.turtle';

const MARGIN = 4; // px between the pill and the top edge
const ANIMATION_TIME = 200; // ms
const HIDE_DELAY = 500; // ms after the pointer leaves the pill
const REVEAL_TIMEOUT = 1500; // ms a revealed pill waits for the pointer
const OVERVIEW_FADE_TIME = 250; // ms
const BACKDROP_FADE_TIME = 250; // ms, as the top bar's black

const PRESSURE_THRESHOLD = 100; // px, same as the hot corner and the dock
const PRESSURE_TIMEOUT = 1000; // ms
const BARRIER_HALF_WIDTH = 200; // px each side of the pill's center

// Windows the pill gets out of the way of (the dock's list).
const DODGE_WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.UTILITY,
    Meta.WindowType.SPLASHSCREEN,
];

const WorkspacePill = GObject.registerClass(
class WorkspacePill extends St.Bin {
    _init(manager, monitorIndex, vws) {
        // Monitor-wide but not reactive: only the pill takes input.
        super._init({
            name: `turtleWorkspacePill${monitorIndex}`,
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
        });
        this._manager = manager;
        this.monitorIndex = monitorIndex;
        this._shown = true;
        this._sliding = false;
        this._revealed = false;
        this._unredirectDisabled = false;
        this._backdropTo = 0; // backdrop opacity (0..255) set or easing to
        this._hiddenTo = 0; // how far slid away (0..1), set or easing to
        this._hideTimeoutId = 0;
        this._laterId = 0;

        // Its hover follows the hover area's (below).
        this.button = new St.Button({
            style_class: 'turtle-workspace-pill',
            accessible_name: _('Workspaces'),
            track_hover: false,
            can_focus: false,
            child: createMonitorDots(vws, monitorIndex),
        });
        this.button.connect('clicked', () => this._activate());
        // Black behind the dots while a window is under the pill
        // (syncBackdrop()). It fills the pill's box (BinLayout fills only
        // expanding children), which the button sizes.
        this._backdrop = new St.Widget({
            style_class: 'turtle-workspace-pill-backdrop',
            x_expand: true,
            y_expand: true,
            opacity: 0,
        });
        this.button.bind_property('visible', this._backdrop, 'visible',
            GObject.BindingFlags.SYNC_CREATE);
        // Once the backdrop is mostly black, hovering lightens instead of
        // going black (like the top bar's .turtle-solid, panelLook.js).
        this._backdrop.connect('notify::opacity', () => {
            if (this._backdrop.opacity >= 128)
                this.button.add_style_class_name('turtle-solid');
            else
                this.button.remove_style_class_name('turtle-solid');
        });
        this._pillBox = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._pillBox.add_child(this._backdrop);
        this._pillBox.add_child(this.button);
        // The pill and the gap above it, up to the screen edge, where the
        // pointer stops after pushing the pill in.
        this._hoverArea = new St.Bin({
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            style: `padding-top: ${MARGIN}px;`,
            child: this._pillBox,
        });
        this._hoverArea.bind_property('hover', this.button, 'hover',
            GObject.BindingFlags.SYNC_CREATE);
        // Scrolls on the pill come up here too.
        this._hoverArea.connect('scroll-event',
            (_actor, event) => Main.wm.handleWorkspaceScroll(event));
        // A click in the gap above the pill; the pill's own clicks are the
        // button's.
        const gapClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_PRIMARY,
        });
        gapClick.connect('should-handle-sequence', (_gesture, event) => {
            if (!this.button.visible)
                return false;
            const [x, y] = event.get_coords();
            const [bx, by] = this.button.get_transformed_position();
            const [bw, bh] = this.button.get_transformed_size();
            return !(x >= bx && x < bx + bw && y >= by && y < by + bh);
        });
        gapClick.connect('recognize', () => this._activate());
        this._hoverArea.add_action(gapClick);
        this._hoverArea.connect('notify::hover', () => {
            if (this.hovered) {
                this._revealed = true;
                this._removeHideTimeout();
                this.updateVisibility();
            } else {
                this.scheduleHide(HIDE_DELAY);
            }
        });
        this.set_child(this._hoverArea);

        Main.layoutManager.addChrome(this, {
            affectsStruts: false,
            trackFullscreen: true,
        });
        // Below the lock screen, like the dock.
        Main.layoutManager.uiGroup.set_child_below_sibling(this,
            Main.layoutManager.screenShieldGroup);

        this._pressureBarrier = new Layout.PressureBarrier(
            PRESSURE_THRESHOLD, PRESSURE_TIMEOUT, Shell.ActionMode.NORMAL);
        this._pressureBarrier.connect('trigger', () => this._reveal());
        this._barriers = [];
        // Slid away, it stays off a monitor above.
        Layout.clipSlideToMonitor(this,
            () => Main.layoutManager.monitors[this.monitorIndex] ?? null);

        this.connect('notify::height', () => this.queueUpdateVisibility());
        this.connect('notify::mapped', () => this._syncUnredirect());
        this.button.connect('notify::visible', () => this._syncUnredirect());
        this.connect('destroy', () => this._onDestroy());

        const monitor = Main.layoutManager.monitors[monitorIndex];
        this.set_position(monitor.x, monitor.y);
        this.width = monitor.width;
        this._updateBarrier(monitor);
        this.sync();
    }

    _activate() {
        if (Main.overview.shouldToggleByCornerOrButton())
            Main.overview.toggle();
    }

    // Overview, session mode or a window drag changed.
    sync() {
        const enabled = this._manager.enabled;
        const visible = enabled && !Main.overview.visibleTarget;
        this.button.remove_transition('opacity');
        if (visible && !this.button.visible) {
            this.button.show();
            this.button.ease({
                opacity: 255,
                duration: OVERVIEW_FADE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else if (!visible && this.button.visible) {
            if (!enabled) {
                this.button.hide();
            } else {
                this.button.ease({
                    opacity: 0,
                    duration: OVERVIEW_FADE_TIME,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => this.button.hide(),
                });
            }
        } else if (visible) {
            this.button.opacity = 255;
        }
        this.updateVisibility();
    }

    // Whether it is shown (or sliding in), rather than slid away.
    get isShown() {
        return this._shown;
    }

    // The pill and the gap above it, which take input like the pill.
    get hitArea() {
        return this._hoverArea;
    }

    // Whether the pointer is on the pill or in the gap above it.
    get hovered() {
        return this._hoverArea.hover;
    }

    _reveal() {
        this._revealed = true;
        this.updateVisibility();
        this.scheduleHide(REVEAL_TIMEOUT);
    }

    scheduleHide(delay) {
        this._removeHideTimeout();
        this._hideTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hideTimeoutId = 0;
            if (!this.hovered)
                this._revealed = false;
            this.updateVisibility();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._hideTimeoutId, '[gnome-shell] workspacePill hide');
    }

    _removeHideTimeout() {
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = 0;
        }
    }

    // Where the pill is when shown, in stage coordinates.
    _pillRect() {
        const area = this._hoverArea.get_allocation_box();
        const pillBox = this._pillBox.get_allocation_box();
        const box = this.button.get_allocation_box();
        return {
            x: this.x + area.x1 + pillBox.x1 + box.x1,
            y: this.y + area.y1 + pillBox.y1 + box.y1,
            width: box.get_width(),
            height: box.get_height(),
        };
    }

    // Whether a window it dodges is under the pill: on screen, or (ws) when
    // its monitor shows its virtual workspace ws.
    _windowOverlaps(ws = null) {
        const pill = this._pillRect();
        if (pill.width <= 0 || pill.height <= 0)
            return false;
        // Parked windows (other virtual workspaces) aren't on the active
        // workspace.
        const windows = ws === null
            ? global.workspace_manager.get_active_workspace().list_windows()
            : global.display.list_all_windows().filter(window =>
                !window.is_override_redirect() &&
                SwitchProgress.isWindowOn(window, this.monitorIndex, ws));
        return windows.some(window => {
            if (window.get_monitor() !== this.monitorIndex ||
                !window.showing_on_its_workspace() ||
                !DODGE_WINDOW_TYPES.includes(window.get_window_type()))
                return false;
            const f = window.get_frame_rect();
            return f.x < pill.x + pill.width && pill.x < f.x + f.width &&
                f.y < pill.y + pill.height && pill.y < f.y + f.height;
        });
    }

    queueUpdateVisibility() {
        if (this._laterId || this._destroyed)
            return;
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this.updateVisibility();
                return false;
            });
    }

    // Slid away while a window is under it, unless kept (revealed, hovered,
    // a window drag). Like the dock (dock.js) and the bar's look, it follows
    // a switch on its monitor and the overview 1:1 (switchProgress.js); at
    // rest changes ease.
    updateVisibility() {
        if (this._destroyed)
            return;
        const index = this.monitorIndex;
        const overlapCache = new Map();
        const overlaps = ws => {
            if (!overlapCache.has(ws))
                overlapCache.set(ws, this._windowOverlaps(ws));
            return overlapCache.get(ws);
        };
        const kept = this._revealed || this.hovered || this._manager.held;
        const desktop = 1 - SwitchProgress.overviewProgress();
        const hidden = kept ? 0
            : desktop * SwitchProgress.blend(index, ws => overlaps(ws) ? 1 : 0);
        this._setHidden(hidden, !SwitchProgress.driven(index));
        this._syncUnredirect();
        this.syncBackdrop(overlaps);
    }

    // Slides the pill up by value (0..1) of its height.
    _setHidden(value, ease) {
        this._shown = value < 1;
        const target = -value * this.height;
        if (ease && St.Settings.get().enable_animations) {
            if (value === this._hiddenTo)
                return;
            this._hiddenTo = value;
            this._sliding = true;
            this.ease({
                translation_y: target,
                duration: ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => {
                    this._sliding = false;
                    this._syncUnredirect();
                    Main.layoutManager._queueUpdateRegions();
                },
            });
            return;
        }
        this._hiddenTo = value;
        this.remove_transition('translation-y');
        this._sliding = value > 0 && value < 1;
        if (this.translation_y !== target) {
            this.translation_y = target;
            Main.layoutManager._queueUpdateRegions();
        }
    }

    // How opaque the black backdrop is right now, 0..1.
    get backdropOpacity() {
        return this._backdrop.opacity / 255;
    }

    // Sets the black backdrop for the workspace the monitor shows (mixed
    // while a switch runs on it) and the overview's progress, like the top
    // bar's (panelLook.js): while either moves it follows directly; at rest
    // changes ease.
    syncBackdrop(overlaps = null) {
        if (this._destroyed)
            return;
        const index = this.monitorIndex;
        // Always black when the top bar is (not transparent: panelLook.js).
        const solid = !this._manager.transparent;
        const desktop = solid ? 1 : 1 - SwitchProgress.overviewProgress();
        const covered = solid ? 1 : SwitchProgress.blend(index,
            ws => (overlaps ? overlaps(ws) : this._windowOverlaps(ws)) ? 1 : 0);
        const opacity = Math.round(desktop * covered * 255);
        if (!SwitchProgress.driven(index) &&
            St.Settings.get().enable_animations) {
            if (opacity === this._backdropTo)
                return;
            this._backdropTo = opacity;
            this._backdrop.ease({
                opacity,
                duration: BACKDROP_FADE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            return;
        }
        this._backdropTo = opacity;
        this._backdrop.remove_transition('opacity');
        if (this._backdrop.opacity !== opacity)
            this._backdrop.opacity = opacity;
    }

    // mutter scans a window covering the whole monitor out directly, without
    // drawing the stage (meta-compositor-view-native.c): nothing of the
    // shell above it shows. Here, unlike under the top bar, a maximized
    // window does cover it, so while the pill is drawn over a window
    // (shown or sliding), keep mutter compositing.
    _syncUnredirect(overlapped = null) {
        const candidate = !this._destroyed && this.mapped && this.button.visible &&
            (this._shown || this._sliding);
        const disable = candidate && (overlapped ?? this._windowOverlaps());
        if (disable === this._unredirectDisabled)
            return;
        this._unredirectDisabled = disable;
        if (disable)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    // Along the top edge around the pill, blocking upward motion, but not
    // where another monitor is above: the pointer goes there.
    _updateBarrier(monitor) {
        const center = monitor.x + monitor.width / 2;
        this._barriers = Main.layoutManager.createEdgeBarriers(monitor,
            Meta.Side.TOP, Math.round(center - BARRIER_HALF_WIDTH),
            Math.round(center + BARRIER_HALF_WIDTH));
        this._barriers.forEach(b => this._pressureBarrier.addBarrier(b));
    }

    // At shutdown the chrome goes before the manager: from then on the
    // manager forgets this pill and nothing updates it.
    _onDestroy() {
        this._destroyed = true;
        this._syncUnredirect(false);
        this._manager.forget(this);
        this._removeHideTimeout();
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        for (const barrier of this._barriers) {
            this._pressureBarrier.removeBarrier(barrier);
            barrier.destroy();
        }
        this._barriers = [];
        this._pressureBarrier.destroy();
    }
});

export class WorkspacePills {
    constructor(vws) {
        this._vws = vws;
        this._pills = [];
        this._holds = new Set();
        this._transparent = true;

        // Like the top bar's (panelLook.js).
        const schema = Gio.SettingsSchemaSource.get_default()
            ?.lookup(TURTLE_SCHEMA, true);
        if (schema?.has_key('panel-transparent') || schema?.has_key('panel-style')) {
            this._settings = new Gio.Settings({schema_id: TURTLE_SCHEMA});
            this._transparent = readPanelStyle(this._settings, schema) !== 'solid';
            const sync = () => {
                this._transparent = readPanelStyle(this._settings, schema) !== 'solid';
                this._pills.forEach(p => p.syncBackdrop());
            };
            for (const key of ['panel-transparent', 'panel-style']) {
                if (schema.has_key(key))
                    this._settings.connectObject(`changed::${key}`, sync, this);
            }
        }

        this._windows = new Set();
        this._tracking = false;
        Main.layoutManager.connectObject('monitors-changed', () => this._rebuild(), this);
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        this._rebuild();
    }

    _syncTracking() {
        const want = this._pills.length > 0;
        if (want === this._tracking)
            return;
        this._tracking = want;

        if (!want) {
            Main.overview.disconnectObject(this);
            global.display.disconnectObject(this);
            global.workspace_manager.disconnectObject(this);
            this._vws.disconnectObject(this);
            SwitchProgress.overviewAdjustment()?.disconnectObject(this);
            for (const window of this._windows)
                window.disconnectObject(this);
            this._windows.clear();
            return;
        }

        Main.overview.connectObject(
            'showing', () => this._sync(),
            'hiding', () => this._sync(),
            'hidden', () => this._sync(),
            this);
        // Windows the pills may have to dodge.
        const queue = () => this._queueUpdate();
        global.display.connectObject(
            'window-created', (_display, window) => this._watchWindow(window),
            'restacked', queue,
            'window-entered-monitor', queue,
            'window-left-monitor', queue,
            this);
        global.workspace_manager.connectObject('active-workspace-changed', queue, this);
        // A switch's and the overview's steps: the pills (slide and
        // backdrop) follow them in the same step.
        this._vws.connectObject(
            'changed', queue,
            'progress', (_vws, monitor) => this.getPill(monitor)?.updateVisibility(),
            this);
        SwitchProgress.overviewAdjustment()?.connectObject('notify::value',
            () => this._pills.forEach(p => p.updateVisibility()), this);
        for (const window of global.display.list_all_windows())
            this._watchWindow(window);
    }

    _queueUpdate() {
        this._pills.forEach(p => p.queueUpdateVisibility());
    }

    _watchWindow(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        const queue = () => this._queueUpdate();
        const queueMonitor = () => {
            this.getPill(window.get_monitor())?.queueUpdateVisibility();
        };
        window.connectObject(
            'position-changed', queueMonitor,
            'size-changed', queueMonitor,
            'shown', queue,
            'workspace-changed', queue,
            'notify::minimized', queue,
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                queue();
            }, this);
        queue();
    }

    get enabled() {
        return !!Main.sessionMode.usesTurtlePanel;
    }

    // Whether the top bar is clear over the desktop (its style isn't
    // 'solid', panelLook.js readPanelStyle()); if not, the pills are always
    // black too.
    get transparent() {
        return this._transparent;
    }

    // Whether something holds the pills shown (hold()).
    get held() {
        return this._holds.size > 0;
    }

    get pills() {
        return [...this._pills];
    }

    getPill(monitor) {
        return this._pills.find(p => p.monitorIndex === monitor) ?? null;
    }

    // Keeps every pill shown while a reason (any string) holds.
    hold(reason, active) {
        if (this._holds.has(reason) === active)
            return;
        if (active)
            this._holds.add(reason);
        else
            this._holds.delete(reason);
        this._pills.forEach(p => {
            if (active)
                p.updateVisibility();
            else
                p.scheduleHide(HIDE_DELAY);
        });
    }

    forget(pill) {
        this._pills = this._pills.filter(p => p !== pill);
    }

    _rebuild() {
        [...this._pills].forEach(p => p.destroy());
        const {monitors, primaryIndex} = Main.layoutManager;
        this._pills = [...monitors.keys()]
            .filter(i => i !== primaryIndex)
            .map(i => new WorkspacePill(this, i, this._vws));
        this._syncTracking();
    }

    _sync() {
        this._pills.forEach(p => p.sync());
    }
}
