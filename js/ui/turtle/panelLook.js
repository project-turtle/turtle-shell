// turtle-shell: how the turtle top bar looks.
//
//  - Clear: no background, white text and icons with a soft shadow (the
//    "turtle-clear" style class, _panel.scss).
//  - Solid black while the primary monitor shows a maximized window, or
//    tiled windows that together fill its width. A window that only touches
//    the bar doesn't count. The overview keeps the bar clear. The black is
//    the panel's background color (painted under its clear theme
//    background), so it can be any opacity in between.
//  - Fullscreen: while the primary monitor shows a fullscreen window, the
//    bar slides up out of sight. Nothing brings it back at the top edge. The
//    overview does. The bar keeps its strut while away, so windows behind
//    don't resize.
//
// Both follow switches of the primary monitor's workspaces and the overview
// 1:1 (switchProgress.js): mid-swipe the black is part-way between the two
// workspaces' looks, it fades out as the overview opens, and a cancelled
// swipe takes it back. Other changes (a window maximized, fullscreen) ease.
//
// On whenever the session mode uses the turtle panel (sessionMode.js:
// "turtlePanel", or TURTLE_PANEL=1 in tests); off on the lock screen.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Layout from '../layout.js';
import * as Main from '../main.js';
import * as SwitchProgress from './switchProgress.js';

const SLIDE_TIME = 250;
const FADE_TIME = 250; // as the overview transition
// Gaps allowed between tiled windows and at the work area's edges.
const FILL_SLACK = 8;

const COUNTED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

function black(opacity) {
    return new Cogl.Color({red: 0, green: 0, blue: 0, alpha: Math.round(opacity * 255)});
}

export class PanelLook {
    constructor(panel) {
        this._panel = panel;
        this._box = Main.layoutManager.panelBox;
        this._enabled = false;
        this._fullscreen = false;
        this._solidTo = 0; // backdrop opacity (0..1) set or easing to
        this._awayTo = 0; // how far slid away (0..1) set or easing to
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

    // Whether the bar is (or is turning) solid black.
    get solid() {
        return this._solidTo >= 0.5;
    }

    // How opaque the black backdrop is right now, 0..1.
    get backdropOpacity() {
        return this._panel.background_color.alpha / 255;
    }

    // Whether the primary monitor shows a fullscreen window, so the bar is
    // slid away outside the overview.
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
        // A switch's and the overview's steps: follow them in the same step.
        Main.virtualWorkspaces?.connectObject(
            'changed', () => this._queueSync(),
            'progress', (_vws, monitor) => {
                if (monitor === Main.layoutManager.primaryIndex)
                    this._sync();
            }, this);
        Main.overview.connectObject(
            'showing', () => this._sync(),
            'hidden', () => this._sync(),
            this);
        SwitchProgress.overviewAdjustment()?.connectObject(
            'notify::value', () => this._sync(), this);
        for (const window of global.display.list_all_windows())
            this._watchWindow(window);

        // The layout manager hands the bar's fullscreen visibility to us.
        Main.layoutManager.panelVisibilityHandler = () => this._sync();
        this._sync({animate: false});
    }

    _disable() {
        this._disconnect();
        this._panel.remove_style_class_name('turtle-clear');
        this._panel.remove_transition('background-color');
        this._panel.background_color = black(0);
        this._solidTo = 0;
        Main.layoutManager.panelVisibilityHandler = null;
        this._fullscreen = false;
        this._awayTo = 0;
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
        SwitchProgress.overviewAdjustment()?.disconnectObject(this);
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
                this._sync();
                return false;
            });
    }

    // Sets the backdrop and the slide from the primary monitor's workspace
    // (mixed while a switch runs on it) and the overview's progress. While
    // either moves they follow it directly; at rest changes ease (unless
    // animate is false).
    _sync({animate = true} = {}) {
        if (!this._enabled || !this._box)
            return;
        const index = Main.layoutManager.primaryIndex;
        if (index < 0)
            return;
        const ease = animate && !SwitchProgress.driven(index) &&
            St.Settings.get().enable_animations;
        const desktop = 1 - SwitchProgress.overviewProgress();

        const fullscreen = Main.sessionMode.hasWindows
            ? SwitchProgress.blend(index, ws => SwitchProgress.fullscreenOn(index, ws) ? 1 : 0)
            : 0;
        if (fullscreen >= 0.5 !== this._fullscreen) {
            this._fullscreen = fullscreen >= 0.5;
            console.log(`turtle-panel: ${this._fullscreen ? 'slide away' : 'slide back'} (fullscreen)`);
        }
        const solid = SwitchProgress.blend(index, ws => this._isFilled(index, ws) ? 1 : 0);
        this._setSolid(desktop * solid, ease);
        this._setAway(desktop * fullscreen, ease);
    }

    // --- solid or clear ----------------------------------------------------

    _setSolid(value, ease) {
        if (ease) {
            if (value === this._solidTo)
                return;
            this._solidTo = value;
            this._panel.ease({
                background_color: black(value),
                duration: FADE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            return;
        }
        this._solidTo = value;
        this._panel.remove_transition('background-color');
        const color = black(value);
        if (this._panel.background_color.alpha !== color.alpha)
            this._panel.background_color = color;
    }

    // Whether the primary monitor (index) shows a maximized window, or tiled
    // (vertically maximized) windows that together span its width, on its
    // workspace ws.
    _isFilled(index, ws) {
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        const spans = [];
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                !window.showing_on_its_workspace() ||
                !SwitchProgress.isWindowOn(window, index, ws))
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

    // Slides the bar up by value (0..1) of its height.
    _setAway(value, ease) {
        const [, height] = this._box.get_preferred_height(-1);
        const target = -Math.round(value * height);
        if (ease) {
            if (value === this._awayTo)
                return;
            this._awayTo = value;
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
        this._awayTo = value;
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
