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
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Layout from '../layout.js';
import * as Main from '../main.js';
import * as SwitchProgress from './switchProgress.js';

const TURTLE_SCHEMA = 'org.gnome.shell.turtle';
const SLIDE_TIME = 250;
const FADE_TIME = 250; // as the overview transition
const HIDE_DELAY = 500; // ms after pointer/menu leaves a revealed panel
const REVEAL_TIMEOUT = 1500; // ms a top-edge revealed panel waits for pointer
const PRESSURE_THRESHOLD = 80; // px
const PRESSURE_TIMEOUT = 1000; // ms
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
        this._hiddenForWindow = false;
        this._revealed = false;
        this._hideTimeoutId = 0;
        this._pressureBarrier = null;
        this._barriers = [];
        this._watchedMenu = null;
        this._hideMode = 'fullscreen';
        this._transparent = true;
        this._stageAffectsStruts = true;
        this._parkAffectsStruts = true;
        this._unredirectDisabled = false;
        this._settings = null;
        this._solidTo = 0; // backdrop opacity (0..1) set or easing to
        this._awayTo = 0; // how far slid away (0..1) set or easing to
        this._windows = new Set();
        this._laterId = 0;

        this._setupSettings();

        Main.sessionMode.connectObject('updated', () => this._syncEnabled(), this);
        // Slid away, it stays off a monitor above.
        Layout.clipSlideToMonitor(this._box, () => Main.layoutManager.primaryMonitor);
        // At shutdown the bar goes early, and what we follow may already be
        // gone: from then on every handler does nothing.
        this._box.connectObject('destroy', () => {
            this._enabled = false;
            this._syncUnredirect();
            this._settings?.disconnectObject(this);
            this._settings = null;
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
        return this._awayTo >= 0.5;
    }

    get hideMode() {
        return this._hideMode;
    }

    get transparent() {
        return this._transparent;
    }

    get panelHeight() {
        return this._box ? Math.round(this._box.get_preferred_height(-1)[1]) : 0;
    }

    _setupSettings() {
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(TURTLE_SCHEMA, true);
        if (!schema)
            return;
        this._settings = new Gio.Settings({schema_id: TURTLE_SCHEMA});
        if (schema.has_key('panel-hide-mode')) {
            this._hideMode = this._settings.get_string('panel-hide-mode');
            this._settings.connectObject('changed::panel-hide-mode', () => {
                this._hideMode = this._settings.get_string('panel-hide-mode');
                this._revealed = false;
                this._removeHideTimeout();
                this._updateBarrier();
                this._sync();
            }, this);
        }
        if (schema.has_key('panel-transparent')) {
            this._transparent = this._settings.get_boolean('panel-transparent');
            this._settings.connectObject('changed::panel-transparent', () => {
                this._transparent = this._settings.get_boolean('panel-transparent');
                this._sync();
            }, this);
        }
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
        this._panel.track_hover = true;
        this._panel.connectObject('notify::hover', () => this._onPanelHover(), this);

        global.display.connectObject(
            'window-created', (_display, window) => this._watchWindow(window),
            'restacked', () => this._queueSync(),
            'window-entered-monitor', () => this._queueSync(),
            'window-left-monitor', () => this._queueSync(),
            'workareas-changed', () => this._queueSync(),
            this);
        Main.layoutManager.connectObject('monitors-changed',
            () => this._updateBarrier(), this);
        global.workspace_manager.connectObject('active-workspace-changed',
            () => this._queueSync(), this);
        global.window_manager.connectObject('map',
            (_wm, actor) => {
                this._nudgeMappedWindow(actor?.meta_window);
                this._queueSync();
            }, this);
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

        this._pressureBarrier = new Layout.PressureBarrier(
            PRESSURE_THRESHOLD, PRESSURE_TIMEOUT, Shell.ActionMode.NORMAL);
        this._pressureBarrier.connect('trigger', () => this._reveal());
        this._updateBarrier();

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
        this._setStruts(true, true);
        this._fullscreen = false;
        this._hiddenForWindow = false;
        this._revealed = false;
        this._awayTo = 0;
        this._box.remove_transition('translation-y');
        this._box.translation_y = 0;
        this._syncUnredirect();
        Main.layoutManager._updateVisibility();
        Main.layoutManager._queueUpdateRegions();
    }

    _disconnect() {
        this._removeHideTimeout();
        this._removeBarriers();
        this._pressureBarrier?.destroy();
        this._pressureBarrier = null;
        if (this._watchedMenu) {
            this._watchedMenu.disconnectObject(this);
            this._watchedMenu = null;
        }
        this._panel.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        global.window_manager.disconnectObject(this);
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
            'notify::maximized-horizontally', () => this._queueSync(),
            'notify::maximized-vertically', () => this._queueSync(),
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
        const windowHide = Main.sessionMode.hasWindows && this._hideMode !== 'fullscreen'
            ? SwitchProgress.blend(index, ws => this._shouldHideForWindow(index, ws) ? 1 : 0)
            : 0;
        this._hiddenForWindow = windowHide >= 0.5;
        // Never change struts mid-swipe: changing workareas during a 1:1
        // switch resizes the live window actors behind the swipe clones.
        if (!SwitchProgress.driven(index)) {
            const activeWs = Main.virtualWorkspaces
                ? Main.virtualWorkspaces.getActive(index)
                : global.workspace_manager.get_active_workspace_index();
            const [stageStruts, parkStruts] = this._desiredStruts(index, activeWs);
            this._setStruts(stageStruts, parkStruts);
        }

        const activeMenu = this._panel.menuManager?.activeMenu;
        if (activeMenu && activeMenu !== this._watchedMenu) {
            this._watchedMenu?.disconnectObject(this);
            this._watchedMenu = activeMenu;
            activeMenu.connectObject('open-state-changed', (_m, isOpen) => {
                if (!isOpen)
                    this._scheduleHide(HIDE_DELAY);
            }, this);
        }
        const keptForWindow = this._revealed || this._panel.hover || !!activeMenu;

        const away = Main.sessionMode.hasWindows
            ? SwitchProgress.blend(index, ws => {
                if (SwitchProgress.fullscreenOn(index, ws))
                    return 1;
                if (this._shouldHideForWindow(index, ws))
                    return keptForWindow ? 0 : 1;
                return 0;
            })
            : 0;

        const solid = !this._transparent
            ? 1
            : desktop * SwitchProgress.blend(index,
                ws => (this._isFilled(index, ws) || this._shouldHideForWindow(index, ws)) ? 1 : 0);
        this._setSolid(solid, ease);
        this._setAway(desktop * away, ease);
        this._syncUnredirect();
    }

    // Called by virtualWorkspaces.js right before moving windows between STAGE
    // and PARK on a workspace switch: drop struts synchronously on whichever
    // real workspace will receive a bar-hiding window so it never resizes.
    prepareWorkspaceSwitch(monitor, targetWs) {
        if (!this._enabled || this._hideMode === 'fullscreen' ||
            monitor !== Main.layoutManager.primaryIndex)
            return;
        const [stageStruts, parkStruts] = this._desiredStruts(monitor, targetWs);
        this._setStruts(
            this._stageAffectsStruts && stageStruts,
            this._parkAffectsStruts && parkStruts,
            {sync: true});
    }

    // Called by virtualWorkspaces.js right after moving windows between STAGE
    // and PARK: restore any strut now that bar-hiding windows are settled.
    finishWorkspaceSwitch(monitor, targetWs) {
        if (!this._enabled || this._hideMode === 'fullscreen' ||
            monitor !== Main.layoutManager.primaryIndex)
            return;
        const [stageStruts, parkStruts] = this._desiredStruts(monitor, targetWs);
        this._setStruts(stageStruts, parkStruts);
        this._syncUnredirect();
    }

    // In 'fullscreen' mode, the top bar keeps its strut everywhere.
    // In 'fullscreen-maximized-tiled', neither STAGE nor PARK needs a top strut
    // (both maximized and tiled windows fill the full monitor), avoiding any
    // strut toggling or mutter constraints.c:515 shifts on parked windows.
    // In 'fullscreen-maximized', only workspaces showing a vertically-tiled
    // window need the top strut so tiled titlebars stay below the visible bar;
    // floating and maximized workspaces both leave the strut off so maximized
    // windows never shift or crop when swiping to/from floating workspaces.
    _desiredStruts(index, activeWs) {
        if (!Main.sessionMode.hasWindows || this._hideMode === 'fullscreen')
            return [true, true];
        if (this._hideMode === 'fullscreen-maximized-tiled')
            return [false, false];
        const stageStruts = !this._shouldHideForWindow(index, activeWs) &&
            this._hasTiledWindow(index, activeWs);
        const parkStruts = !this._hasParkedHiddenWindow(index, activeWs) &&
            this._hasParkedTiledWindow(index, activeWs);
        return [stageStruts, parkStruts];
    }

    // When the panel's strut is off on a workspace with a visible top bar
    // (floating windows in fullscreen-maximized / fullscreen-maximized-tiled),
    // keep newly mapped floating windows from landing behind the top bar.
    _nudgeMappedWindow(window) {
        if (!window || !this._enabled || this._stageAffectsStruts)
            return;
        const primary = Main.layoutManager.primaryIndex;
        if (primary < 0 || window.get_monitor() !== primary ||
            !COUNTED_TYPES.includes(window.get_window_type()) ||
            window.is_fullscreen() || window.maximized_vertically)
            return;
        const activeWs = Main.virtualWorkspaces
            ? Main.virtualWorkspaces.getActive(primary)
            : global.workspace_manager.get_active_workspace_index();
        if (this._shouldHideForWindow(primary, activeWs))
            return;
        const mon = Main.layoutManager.monitors[primary];
        const [, panelHeight] = this._box.get_preferred_height(-1);
        const f = window.get_frame_rect();
        if (mon && panelHeight > 0 && f.y < mon.y + panelHeight)
            window.move_frame(false, f.x, mon.y + Math.round(panelHeight));
    }

    _setStruts(stageAffects, parkAffects, opts = {}) {
        this._stageAffectsStruts = stageAffects;
        this._parkAffectsStruts = parkAffects;
        Main.layoutManager.setPanelAffectsStruts(stageAffects, parkAffects, opts);
    }

    // When the panel hides for a maximized window and releases its strut, that
    // window covers the entire monitor so mutter can direct-scanout it,
    // skipping the stage. Hold disable_unredirect while the bar is visible or
    // sliding over it.
    _syncUnredirect() {
        let inhibit = false;
        if (this._enabled && this._box && !this._stageAffectsStruts && this._hiddenForWindow) {
            const sliding = !!this._box.get_transition('translation-y');
            inhibit = this._box.visible || sliding || this._awayTo < 1;
        }
        if (inhibit === this._unredirectDisabled)
            return;
        this._unredirectDisabled = inhibit;
        if (inhibit)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    _hasTiledWindow(index, ws) {
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                !window.showing_on_its_workspace() ||
                !SwitchProgress.isWindowOn(window, index, ws))
                continue;
            if (window.maximized_vertically && !window.maximized_horizontally)
                return true;
        }
        return false;
    }

    _hasParkedTiledWindow(index, activeWs) {
        const vws = Main.virtualWorkspaces;
        if (!vws)
            return false;
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                !window.showing_on_its_workspace())
                continue;
            const ws = vws.getWorkspaceOf(window);
            if (ws === undefined || ws === activeWs)
                continue;
            if (window.maximized_vertically && !window.maximized_horizontally)
                return true;
        }
        return false;
    }

    _shouldHideForWindow(index, ws) {
        if (this._hideMode === 'fullscreen')
            return false;
        const hideTiled = this._hideMode === 'fullscreen-maximized-tiled';
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                !window.showing_on_its_workspace() ||
                !SwitchProgress.isWindowOn(window, index, ws))
                continue;
            if (!window.maximized_vertically)
                continue;
            if (window.maximized_horizontally || hideTiled)
                return true;
        }
        return false;
    }

    _hasParkedHiddenWindow(index, activeWs) {
        if (this._hideMode === 'fullscreen')
            return false;
        const vws = Main.virtualWorkspaces;
        if (!vws)
            return false;
        const hideTiled = this._hideMode === 'fullscreen-maximized-tiled';
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                !window.showing_on_its_workspace())
                continue;
            const ws = vws.getWorkspaceOf(window);
            if (ws === undefined || ws === activeWs)
                continue;
            if (!window.maximized_vertically)
                continue;
            if (window.maximized_horizontally || hideTiled)
                return true;
        }
        return false;
    }

    _onPanelHover() {
        if (this._hideMode === 'fullscreen')
            return;
        if (this._panel.hover) {
            this._revealed = true;
            this._removeHideTimeout();
            this._sync();
        } else {
            this._scheduleHide(HIDE_DELAY);
        }
    }

    _reveal() {
        if (this._hideMode === 'fullscreen' || this._fullscreen || !this._hiddenForWindow)
            return;
        this._revealed = true;
        this._sync();
        this._scheduleHide(REVEAL_TIMEOUT);
    }

    _scheduleHide(delay) {
        this._removeHideTimeout();
        this._hideTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hideTimeoutId = 0;
            if (!this._panel.hover && !this._panel.menuManager?.activeMenu)
                this._revealed = false;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeHideTimeout() {
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = 0;
        }
    }

    _removeBarriers() {
        for (const barrier of this._barriers) {
            this._pressureBarrier?.removeBarrier(barrier);
            barrier.destroy();
        }
        this._barriers = [];
    }

    _updateBarrier() {
        this._removeBarriers();
        if (!this._enabled || !this._pressureBarrier || this._hideMode === 'fullscreen')
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        // Leave the top-left hot corner untouched.
        const x1 = monitor.x + Math.min(8, monitor.width);
        this._barriers = Main.layoutManager.createEdgeBarriers(monitor,
            Meta.Side.TOP, x1, monitor.x + monitor.width);
        this._barriers.forEach(b => this._pressureBarrier.addBarrier(b));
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
            this._syncUnredirect();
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
        this._syncUnredirect();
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
        this._syncUnredirect();
    }
}
