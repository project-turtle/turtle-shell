// turtle-shell: how the turtle top bar looks.
//
//  - Clear: no background, white text and icons with a soft shadow (the
//    "turtle-clear" style class, _panel.scss).
//  - Solid black ("turtle-solid") while the primary monitor shows a
//    maximized window, or tiled windows that together fill its width. A
//    window that only touches the bar doesn't count. The overview keeps the
//    bar clear.
//  - Fullscreen: while the primary monitor shows a fullscreen window, the
//    bar slides up out of sight. Nothing brings it back at the top edge. The
//    overview does, following the overview's progress (1:1 with the swipe).
//    The bar keeps its strut while away, so windows behind don't resize.
//
// On whenever the session mode uses the turtle panel (sessionMode.js:
// "turtlePanel", or TURTLE_PANEL=1 in tests); off on the lock screen.

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Layout from '../layout.js';
import * as Main from '../main.js';

const SLIDE_TIME = 250;
// Gaps allowed between tiled windows and at the work area's edges.
const FILL_SLACK = 8;

const COUNTED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

export class PanelLook {
    constructor(panel) {
        this._panel = panel;
        this._box = Main.layoutManager.panelBox;
        this._enabled = false;
        this._fullscreen = false;
        this._windows = new Set();
        this._laterId = 0;

        Main.sessionMode.connectObject('updated', () => this._syncEnabled(), this);
        // Slid away, it stays off a monitor above.
        Layout.clipSlideToMonitor(this._box, () => Main.layoutManager.primaryMonitor);
        // At shutdown the bar goes early, and what we follow may already be
        // gone: from then on every handler does nothing.
        this._box.connectObject('destroy', () => {
            this._enabled = false;
            this._box = null;
            Main.layoutManager.panelVisibilityHandler = null;
        }, this);
        this._syncEnabled();
    }

    get solid() {
        return this._panel.has_style_class_name('turtle-solid');
    }

    // Whether the bar is slid away for a fullscreen window.
    get slidAway() {
        return this._fullscreen;
    }

    _syncEnabled() {
        if (!this._box)
            return;
        const enabled = !!Main.sessionMode.usesTurtlePanel;
        if (enabled === this._enabled)
            return;
        this._enabled = enabled;
        if (enabled)
            this._enable();
        else
            this._disable();
    }

    _enable() {
        this._panel.add_style_class_name('turtle-clear');

        global.display.connectObject(
            'window-created', (_display, window) => this._watchWindow(window),
            'restacked', () => this._queueSync(),
            'window-entered-monitor', () => this._queueSync(),
            'window-left-monitor', () => this._queueSync(),
            'workareas-changed', () => this._queueSync(),
            this);
        global.workspace_manager.connectObject('active-workspace-changed',
            () => this._queueSync(), this);
        Main.virtualWorkspaces?.connectObject('changed', () => this._queueSync(), this);
        Main.overview.connectObject(
            'showing', () => this._syncSolid(),
            'hiding', () => this._syncSolid(),
            this);
        Main.overview._overview?.controls._stateAdjustment.connectObject(
            'notify::value', () => this._syncSlide(false), this);
        for (const window of global.display.list_all_windows())
            this._watchWindow(window);

        // The layout manager hands the bar's fullscreen visibility to us.
        Main.layoutManager.panelVisibilityHandler = () => this._syncSlide();
        this._syncSlide(false);
        this._syncSolid();
    }

    _disable() {
        this._disconnect();
        this._panel.remove_style_class_name('turtle-clear');
        this._panel.remove_style_class_name('turtle-solid');
        Main.layoutManager.panelVisibilityHandler = null;
        this._fullscreen = false;
        this._box.remove_transition('translation-y');
        this._box.translation_y = 0;
        Main.layoutManager._updateVisibility();
        Main.layoutManager._queueUpdateRegions();
    }

    _disconnect() {
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.virtualWorkspaces?.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.overview._overview?.controls._stateAdjustment.disconnectObject(this);
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }
    }

    _watchWindow(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        window.connectObject(
            'position-changed', () => this._queueSync(),
            'size-changed', () => this._queueSync(),
            'workspace-changed', () => this._queueSync(),
            'notify::minimized', () => this._queueSync(),
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                this._queueSync();
            }, this);
        this._queueSync();
    }

    _queueSync() {
        if (this._laterId || !this._enabled)
            return;
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this._syncSolid();
                return false;
            });
    }

    // --- solid or clear ----------------------------------------------------

    _syncSolid() {
        if (!this._box)
            return;
        const solid = this._enabled && !Main.overview.visibleTarget && this._isFilled();
        if (solid === this.solid)
            return;
        if (solid)
            this._panel.add_style_class_name('turtle-solid');
        else
            this._panel.remove_style_class_name('turtle-solid');
    }

    // Whether the primary monitor shows a maximized window, or tiled
    // (vertically maximized) windows that together span its width.
    _isFilled() {
        const index = Main.layoutManager.primaryIndex;
        if (index < 0)
            return false;
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        const active = global.workspace_manager.get_active_workspace();
        const spans = [];
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                !window.located_on_workspace(active) ||
                !window.showing_on_its_workspace())
                continue;
            if (!window.maximized_vertically)
                continue;
            if (window.maximized_horizontally)
                return true;
            const rect = window.get_frame_rect();
            if (rect.y <= area.y + FILL_SLACK)
                spans.push([rect.x, rect.x + rect.width]);
        }
        spans.sort((a, b) => a[0] - b[0]);
        let reach = area.x;
        for (const [x1, x2] of spans) {
            if (x1 > reach + FILL_SLACK)
                break;
            reach = Math.max(reach, x2);
        }
        return spans.length > 0 && reach >= area.x + area.width - FILL_SLACK;
    }

    // --- fullscreen --------------------------------------------------------

    // How far the overview is open, 0..1 (its state adjustment also goes
    // below 0 for the Spotlight swipe).
    _overviewProgress() {
        if (!Main.overview.visible)
            return 0;
        const value = Main.overview._overview?.controls._stateAdjustment.value ?? 1;
        return Math.clamp(value, 0, 1);
    }

    // Called by the layout manager when fullscreen or the overview changes
    // (animate: a fullscreen change slides), and on every overview step.
    _syncSlide(animate = true) {
        if (!this._enabled)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        const fullscreen = Main.sessionMode.hasWindows && !!monitor?.inFullscreen;
        const changed = fullscreen !== this._fullscreen;
        this._fullscreen = fullscreen;
        if (changed)
            console.log(`turtle-panel: ${fullscreen ? 'slide away' : 'slide back'} (fullscreen)`);

        const reveal = fullscreen ? this._overviewProgress() : 1;
        const [, height] = this._box.get_preferred_height(-1);
        const target = -Math.round((1 - reveal) * height);
        const transition = this._box.get_transition('translation-y');

        if (changed && animate && St.Settings.get().enable_animations &&
            !Main.overview.animationInProgress) {
            this._box.show();
            this._box.ease({
                translation_y: target,
                duration: SLIDE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: finished => {
                    if (finished)
                        this._finishSlide();
                },
            });
            return;
        }
        // A slide is still running and nothing new happened: let it finish.
        if (!changed && transition)
            return;
        if (transition)
            this._box.remove_transition('translation-y');
        if (this._box.translation_y !== target)
            this._box.translation_y = target;
        this._finishSlide();
    }

    // Hidden once fully away, so it takes no input. Its strut doesn't change
    // (layout.js measures the bar without its slide).
    _finishSlide() {
        const [, height] = this._box.get_preferred_height(-1);
        const visible = this._box.translation_y > -height;
        if (visible !== this._box.visible)
            this._box.visible = visible;
    }
}
