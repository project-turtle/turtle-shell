// turtle-shell: how the turtle top bar looks.
//
//  - Clear: no background, white text and icons with a soft shadow (the
//    "turtle-clear" style class, _panel.scss).
//  - Shadow (panel-style 'shadow'): clear, plus a black-to-clear gradient
//    from the bar's top to its bottom (".turtle-panel-shadow", _panel.scss),
//    an actor between the black backdrop and the buttons. Otherwise like
//    clear: solid black over the same windows, gone in the overview.
//  - Solid (panel-style 'solid' or panel-transparent off): always black.
//  - Solid black while the primary monitor shows a maximized or vertically
//    tiled window (unless hidden for that window with top-edge reveal off). A
//    floating window that only touches the bar doesn't count. The overview
//    keeps the bar clear. The black is the panel's background color (painted
//    under its clear theme background), so it can be any opacity in between.
//    A hovered or pressed button gets a black pill on the clear bar and the
//    usual lighter one on the black bar ("turtle-solid", _panel.scss).
//  - Hiding: while the primary monitor shows a fullscreen window (or a
//    maximized/tiled window per panel-hide-mode), the bar slides up out of
//    sight. A Meta.ExternalConstraint expands maximized (and in
//    fullscreen-maximized-tiled, tiled) windows to full monitor height
//    whether or not the bar has its strut, so they never resize with it
//    (e.g. parked during workspace swipes).
//  - The bar's strut: kept while the primary monitor's current workspace
//    shows the bar, so floating windows are stopped below it. While the bar
//    is hidden for a maximized/tiled window there, the strut is dropped on
//    the real workspace that shows the windows (layout.js
//    setPanelStrutDroppedOn()), so floating windows can go anywhere,
//    including the bar's space. Once that workspace shows the bar again
//    (the window restored, closed or moved away) the strut returns and
//    mutter pushes them back down below it. Windows of a workspace that
//    hides the bar stay in the bar's space while it is parked (the other
//    real workspace keeps the strut) and when it comes back.
//  - Top-edge reveal (panel-edge-reveal, default off): when on, pushing the
//    top edge summons the bar while hidden for maximized/tiled windows (never
//    for fullscreen). When off, only the overview brings the bar back.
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
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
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
// Gaps allowed at the work area's top edge.
const FILL_SLACK = 8;

const COUNTED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

function black(opacity) {
    return new Cogl.Color({red: 0, green: 0, blue: 0, alpha: Math.round(opacity * 255)});
}

/**
 * The top bar's style: 'transparent', 'shadow' or 'solid' (`panel-style`).
 * `panel-transparent` off means solid whatever `panel-style` says, so the
 * older key keeps working on its own.
 *
 * @param {Gio.Settings} settings
 * @param {Gio.SettingsSchema} schema
 * @returns {string}
 */
export function readPanelStyle(settings, schema) {
    if (schema.has_key('panel-transparent') && !settings.get_boolean('panel-transparent'))
        return 'solid';
    if (schema.has_key('panel-style'))
        return settings.get_string('panel-style');
    return 'transparent';
}

// Expands maximized (and optionally vertically tiled) windows on the primary
// monitor into the top bar's strut while keeping the strut active so floating
// windows are still stopped by the top bar and parked windows never shift.
const PanelFullHeightConstraint = GObject.registerClass({
    Implements: [Meta.ExternalConstraint],
}, class PanelFullHeightConstraint extends GObject.Object {
    constructor(panelLook) {
        super();
        this._panelLook = panelLook;
    }

    vfunc_constrain(window, info) {
        return this._panelLook._constrainWindow(window, info);
    }
});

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
        this._edgeRevealMode = 'never';
        this._transparent = true;
        this._style = 'transparent';
        this._shadow = null;
        this._unredirectDisabled = false;
        this._settings = null;
        this._solidTo = 0; // backdrop opacity (0..1) set or easing to
        this._awayTo = 0; // how far slid away (0..1) set or easing to
        this._windows = new Set();
        this._constrainedWindows = new Set();
        this._constraint = new PanelFullHeightConstraint(this);
        this._laterId = 0;
        this._grabbedWindow = null;
        this._revealHolds = new Set();
        this._solidHolds = new Set();

        this._setupSettings();

        Main.sessionMode.connectObject('updated', () => this._syncEnabled(), this);
        // Slid away, it stays off a monitor above.
        Layout.clipSlideToMonitor(this._box, () => Main.layoutManager.primaryMonitor);
        // At shutdown the bar goes early, and what we follow may already be
        // gone: from then on every handler does nothing.
        this._box.connectObject('destroy', () => {
            this._enabled = false;
            this._disconnect();
            this._syncUnredirect();
            this._settings?.disconnectObject(this);
            this._settings = null;
            this._box = null;
            Main.layoutManager.panelVisibilityHandler = null;
            Main.layoutManager.setPanelStrutDroppedOn(-1);
        }, this);
        this._syncEnabled();
    }

    /**
     * Keeps the bar shown, even for fullscreen windows, until released
     * (e.g. while arranging controls in Edit Mode, js/ui/turtle/controls/).
     *
     * @param {string} token
     * @param {object} [params]
     * @param {boolean} [params.solid] - also keep it solid black
     */
    holdReveal(token, {solid = false} = {}) {
        this._revealHolds.add(token);
        if (solid)
            this._solidHolds.add(token);
        this._sync();
    }

    /** @param {string} token */
    releaseReveal(token) {
        const held = this._revealHolds.delete(token);
        if (this._solidHolds.delete(token) || held)
            this._sync();
    }

    // Whether the bar is (or is turning) solid black.
    get solid() {
        return this._solidTo >= 0.5;
    }

    // How opaque the black backdrop is right now, 0..1.
    get backdropOpacity() {
        return this._panel.background_color.alpha / 255;
    }

    // Whether the bar is slid away outside the overview.
    get slidAway() {
        return this._awayTo >= 0.5;
    }

    get hideMode() {
        return this._hideMode;
    }

    get edgeReveal() {
        return this._edgeRevealMode !== 'never';
    }

    get edgeRevealMode() {
        return this._edgeRevealMode;
    }

    get transparent() {
        return this._transparent;
    }

    // 'transparent', 'shadow' or 'solid' (readPanelStyle()).
    get style() {
        return this._style;
    }

    // How strong the black-to-clear gradient is right now, 0..1.
    get shadowOpacity() {
        return this._shadow?.visible ? this._shadow.opacity / 255 : 0;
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
                this._syncConstraints();
                this._sync();
            }, this);
        }
        const applyRevealMode = mode => {
            this._edgeRevealMode = mode;
            if (mode === 'never') {
                this._revealed = false;
                this._removeHideTimeout();
            }
            this._updateBarrier();
            this._sync();
        };
        if (schema.has_key('panel-edge-reveal-mode')) {
            this._edgeRevealMode = this._settings.get_string('panel-edge-reveal-mode');
            if (this._edgeRevealMode === 'never' &&
                schema.has_key('panel-edge-reveal') &&
                this._settings.get_boolean('panel-edge-reveal'))
                this._edgeRevealMode = 'windowed';
            this._settings.connectObject('changed::panel-edge-reveal-mode', () => {
                applyRevealMode(this._settings.get_string('panel-edge-reveal-mode'));
            }, this);
        }
        if (schema.has_key('panel-edge-reveal')) {
            if (!schema.has_key('panel-edge-reveal-mode'))
                this._edgeRevealMode = this._settings.get_boolean('panel-edge-reveal') ? 'windowed' : 'never';
            this._settings.connectObject('changed::panel-edge-reveal', () => {
                const on = this._settings.get_boolean('panel-edge-reveal');
                if (on && this._edgeRevealMode === 'never')
                    applyRevealMode('windowed');
                else if (!on)
                    applyRevealMode('never');
            }, this);
        }
        const applyStyle = () => {
            this._style = readPanelStyle(this._settings, schema);
            this._transparent = this._style !== 'solid';
            this._sync();
        };
        this._style = readPanelStyle(this._settings, schema);
        this._transparent = this._style !== 'solid';
        for (const key of ['panel-transparent', 'panel-style']) {
            if (schema.has_key(key))
                this._settings.connectObject(`changed::${key}`, applyStyle, this);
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
        // Under the buttons, over the black backdrop (the panel's own
        // background color), so it simply disappears as the bar turns black.
        this._shadow = new St.Widget({
            style_class: 'turtle-panel-shadow',
            visible: false,
        });
        this._panel.insert_child_at_index(this._shadow, 0);
        this._panel.turtleShadow = this._shadow;
        this._panel.track_hover = true;
        this._panel.connectObject('notify::hover', () => this._onPanelHover(), this);

        global.display.connectObject(
            'window-created', (_display, window) => this._watchWindow(window),
            'restacked', () => this._queueSync(),
            'window-entered-monitor', () => this._queueSync(),
            'window-left-monitor', () => this._queueSync(),
            'workareas-changed', () => this._queueSync(),
            'grab-op-begin', (_display, window) => {
                this._grabbedWindow = window;
            },
            'grab-op-end', () => {
                this._grabbedWindow = null;
            },
            this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._updateBarrier();
            this._reconstrainWindows();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed',
            () => this._queueSync(), this);
        global.window_manager.connectObject('map', () => this._queueSync(), this);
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
        if (this._hideMode !== 'fullscreen')
            this._reconstrainWindows();

        // The layout manager hands the bar's fullscreen visibility to us.
        Main.layoutManager.panelVisibilityHandler = () => this._sync();
        this._sync({animate: false});
    }

    _disable() {
        const hadConstrained = [...this._constrainedWindows];
        this._disconnect();
        this._panel.remove_style_class_name('turtle-clear');
        this._panel.remove_style_class_name('turtle-solid');
        this._panel.turtleShadow = null;
        this._shadow?.destroy();
        this._shadow = null;
        this._panel.remove_transition('background-color');
        this._panel.background_color = black(0);
        this._solidTo = 0;
        Main.layoutManager.panelVisibilityHandler = null;
        this._fullscreen = false;
        this._hiddenForWindow = false;
        this._revealed = false;
        this._awayTo = 0;
        this._box.remove_transition('translation-y');
        this._box.translation_y = 0;
        this._syncUnredirect();
        Main.layoutManager.setPanelStrutDroppedOn(-1);
        for (const window of hadConstrained) {
            if (!window.is_fullscreen() && window.maximized_vertically) {
                const f = window.get_frame_rect();
                window.move_resize_frame(false, f.x, f.y, f.width, f.height);
            }
        }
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
        for (const window of this._constrainedWindows)
            window.remove_external_constraint(this._constraint);
        this._constrainedWindows.clear();
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        this._grabbedWindow = null;
        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }
    }

    _watchWindow(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        if (this._hideMode !== 'fullscreen' &&
            COUNTED_TYPES.includes(window.get_window_type())) {
            window.add_external_constraint(this._constraint);
            this._constrainedWindows.add(window);
        }
        const queueGeom = () => {
            if (window.get_monitor() === Main.layoutManager.primaryIndex &&
                (window.maximized_vertically || window.is_fullscreen()))
                this._queueSync();
        };
        window.connectObject(
            'position-changed', queueGeom,
            'size-changed', queueGeom,
            'workspace-changed', () => this._queueSync(),
            'notify::minimized', () => this._queueSync(),
            'notify::maximized-horizontally', () => {
                if (this._enabled && this._hideMode === 'fullscreen-maximized' &&
                    window.maximized_vertically && !window.maximized_horizontally &&
                    !window.is_fullscreen() &&
                    window.get_monitor() === Main.layoutManager.primaryIndex) {
                    const area = Main.layoutManager.getWorkAreaForMonitor(
                        Main.layoutManager.primaryIndex);
                    const f = window.get_frame_rect();
                    if (f.y < area.y)
                        window.move_resize_frame(false, f.x, area.y, f.width, area.height);
                }
                this._queueSync();
            },
            'notify::maximized-vertically', () => this._queueSync(),
            'unmanaged', () => {
                if (this._constrainedWindows.delete(window))
                    window.remove_external_constraint(this._constraint);
                window.disconnectObject(this);
                this._windows.delete(window);
                this._queueSync();
            }, this);
        this._queueSync();
    }

    _constrainWindow(window, info) {
        if (!this._enabled || this._hideMode === 'fullscreen' ||
            !Main.sessionMode.hasWindows ||
            !COUNTED_TYPES.includes(window.get_window_type()) ||
            window.is_fullscreen())
            return true;

        const primary = Main.layoutManager.primaryIndex;
        const mon = Main.layoutManager.primaryMonitor;
        if (primary < 0 || !mon)
            return true;

        const rect = info.new_rect;
        const monIndex = rect.width > 0 && rect.height > 0
            ? global.display.get_monitor_index_for_rect(rect)
            : window.get_monitor();
        if (monIndex !== primary)
            return true;

        if (!window.maximized_vertically) {
            this._keepInBarSpace(window, info, mon);
            return true;
        }

        const fullMax = window.maximized_horizontally;
        if (!fullMax && this._hideMode !== 'fullscreen-maximized-tiled') {
            // Tiled windows keep below the bar even where its strut is
            // dropped, so they don't resize as their workspace is parked.
            const bottom = this._barBottom(mon);
            if (rect.y < bottom) {
                info.set_rect(new Mtk.Rectangle({
                    x: rect.x,
                    y: bottom,
                    width: rect.width,
                    height: Math.max(rect.height - (bottom - rect.y), 1),
                }));
            }
            return true;
        }

        const target = fullMax
            ? new Mtk.Rectangle({x: mon.x, y: mon.y, width: mon.width, height: mon.height})
            : new Mtk.Rectangle({x: rect.x, y: mon.y, width: rect.width, height: mon.height});
        info.set_rect(target);
        return true;
    }

    // Where the bar's space ends (its strut's bottom edge).
    _barBottom(mon) {
        const bottom = Main.layoutManager._panelStrutBottom;
        if (bottom !== null)
            return bottom;
        const [, height] = this._box.get_preferred_height(-1);
        return mon.y + Math.round(height);
    }

    // A floating window in the bar's space, on a workspace that hides the
    // bar, stays there when mutter constrains it to a work area with the
    // bar's strut: parked (the parking workspace keeps the strut), or shown
    // again before the strut is dropped. Not while the user moves or
    // resizes it.
    _keepInBarSpace(window, info, mon) {
        const vws = Main.virtualWorkspaces;
        if (!vws || window === this._grabbedWindow)
            return;
        const rect = info.new_rect;
        const frame = window.get_frame_rect();
        const bottom = this._barBottom(mon);
        if (frame.y < mon.y || frame.y >= bottom ||
            rect.y <= frame.y || rect.y > bottom)
            return;
        const ws = vws.getWorkspaceOf(window);
        if (ws === undefined ||
            !this._shouldHideForWindow(Main.layoutManager.primaryIndex, ws))
            return;
        info.set_rect(new Mtk.Rectangle({
            x: rect.x, y: frame.y, width: rect.width, height: rect.height,
        }));
    }

    // Drops the bar's strut while the primary monitor's current workspace
    // (not mid-swipe: the one it rests on) hides the bar for a window.
    _syncStrut() {
        let dropOn = -1;
        const index = Main.layoutManager.primaryIndex;
        if (this._enabled && this._box && index >= 0 &&
            Main.sessionMode.hasWindows && this._hideMode !== 'fullscreen') {
            const vws = Main.virtualWorkspaces;
            const active = vws
                ? vws.getActive(index)
                : global.workspace_manager.get_active_workspace_index();
            if (this._shouldHideForWindow(index, active))
                dropOn = vws ? 0 : active;
        }
        Main.layoutManager.setPanelStrutDroppedOn(dropOn);
    }

    // Only attach the external constraint while panel-hide-mode can hide the
    // bar for maximized/tiled windows; in the default 'fullscreen' mode,
    // mutter doesn't need to call into JS on every window geometry constrain.
    _syncConstraints() {
        if (!this._enabled)
            return;
        if (this._hideMode === 'fullscreen') {
            const hadConstrained = [...this._constrainedWindows];
            for (const window of hadConstrained)
                window.remove_external_constraint(this._constraint);
            this._constrainedWindows.clear();
            const primary = Main.layoutManager.primaryIndex;
            if (primary >= 0) {
                for (const window of hadConstrained) {
                    if (window.get_monitor() !== primary ||
                        window.is_fullscreen() ||
                        !window.maximized_vertically)
                        continue;
                    const f = window.get_frame_rect();
                    window.move_resize_frame(false, f.x, f.y, f.width, f.height);
                }
            }
            return;
        }
        for (const window of this._windows) {
            if (!this._constrainedWindows.has(window) &&
                COUNTED_TYPES.includes(window.get_window_type())) {
                window.add_external_constraint(this._constraint);
                this._constrainedWindows.add(window);
            }
        }
        this._reconstrainWindows();
    }

    _reconstrainWindows() {
        const primary = Main.layoutManager.primaryIndex;
        if (primary < 0)
            return;
        for (const window of this._constrainedWindows) {
            if (window.get_monitor() !== primary ||
                window.is_fullscreen() ||
                !window.maximized_vertically)
                continue;
            const f = window.get_frame_rect();
            window.move_resize_frame(false, f.x, f.y, f.width, f.height);
        }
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

        const activeMenu = this._panel.menuManager?.activeMenu;
        if (activeMenu && activeMenu !== this._watchedMenu) {
            this._watchedMenu?.disconnectObject(this);
            this._watchedMenu = activeMenu;
            activeMenu.connectObject('open-state-changed', (_m, isOpen) => {
                if (!isOpen)
                    this._scheduleHide(HIDE_DELAY);
            }, this);
        }
        const keptForFullscreen = this._edgeRevealMode === 'always' &&
            (this._revealed || !!activeMenu);
        const keptForWindow = this._edgeRevealMode !== 'never' &&
            (this._revealed || this._panel.hover || !!activeMenu);

        const away = Main.sessionMode.hasWindows && this._revealHolds.size === 0
            ? SwitchProgress.blend(index, ws => {
                if (SwitchProgress.fullscreenOn(index, ws))
                    return keptForFullscreen ? 0 : 1;
                if (this._shouldHideForWindow(index, ws))
                    return keptForWindow ? 0 : 1;
                return 0;
            })
            : 0;

        const solid = !this._transparent || this._solidHolds.size > 0
            ? 1
            : desktop * SwitchProgress.blend(index,
                ws => this._shouldBeSolid(index, ws) ? 1 : 0);
        this._setSolid(solid, ease);
        this._setShadow(this._style === 'shadow' ? desktop : 0);
        this._setAway(desktop * away, ease);
        this._syncUnredirect();
        this._syncStrut();
    }

    // When the panel hides for a maximized window, the constraint expands that
    // window to cover the entire monitor so mutter can direct-scanout it,
    // skipping the stage. Hold disable_unredirect while the bar is visible or
    // sliding over it.
    _syncUnredirect() {
        let inhibit = false;
        if (this._enabled && this._box && (this._hiddenForWindow || this._fullscreen)) {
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

    _shouldHideForWindow(index, ws) {
        if (this._hideMode === 'fullscreen')
            return false;
        const hideTiled = this._hideMode === 'fullscreen-maximized-tiled';
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                window.is_fullscreen() ||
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

    // Solid black when visible behind a maximized/tiled window, or when
    // edge-reveal can summon it over a window-hidden or fullscreen workspace.
    _shouldBeSolid(index, ws) {
        if (SwitchProgress.fullscreenOn(index, ws))
            return this._edgeRevealMode === 'always';
        if (this._shouldHideForWindow(index, ws))
            return this._edgeRevealMode !== 'never';
        return this._isFilled(index, ws);
    }

    _onPanelHover() {
        const allowFullscreen = this._fullscreen && this._edgeRevealMode === 'always' && this._revealed;
        const allowWindow = !this._fullscreen && this._hideMode !== 'fullscreen' && this._edgeRevealMode !== 'never';
        if (!allowFullscreen && !allowWindow)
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
        const canRevealFullscreen = this._fullscreen && this._edgeRevealMode === 'always';
        const canRevealWindow = !this._fullscreen && this._hiddenForWindow &&
            this._hideMode !== 'fullscreen' && this._edgeRevealMode !== 'never';
        if (!canRevealFullscreen && !canRevealWindow)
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
        const needBarrier = this._edgeRevealMode === 'always' ||
            (this._edgeRevealMode === 'windowed' && this._hideMode !== 'fullscreen');
        if (!this._enabled || !this._pressureBarrier || !needBarrier)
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

    // The shadow style's gradient: fades with the overview like the black,
    // and is simply covered by the black when the bar turns solid.
    _setShadow(value) {
        if (!this._shadow)
            return;
        this._shadow.visible = value > 0;
        this._shadow.opacity = Math.round(value * 255);
    }

    _setSolid(value, ease) {
        if (value >= 0.5)
            this._panel.add_style_class_name('turtle-solid');
        else
            this._panel.remove_style_class_name('turtle-solid');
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

    // Whether the primary monitor (index) shows a maximized or vertically
    // tiled window on its workspace ws.
    _isFilled(index, ws) {
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        for (const window of this._windows) {
            if (!COUNTED_TYPES.includes(window.get_window_type()) ||
                window.get_monitor() !== index ||
                window.is_fullscreen() ||
                !window.showing_on_its_workspace() ||
                !SwitchProgress.isWindowOn(window, index, ws))
                continue;
            if (!window.maximized_vertically)
                continue;
            if (window.maximized_horizontally)
                return true;
            const rect = window.get_frame_rect();
            if (rect.y <= area.y + FILL_SLACK)
                return true;
        }
        return false;
    }

    // --- slide away --------------------------------------------------------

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
