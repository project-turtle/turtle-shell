// turtle-shell: Bring Forward (macOS style). Settings → Windows →
// Background Windows; keys in org.gnome.shell.turtle:
//
// - `background-click`: 'click-through' (default, stock: the click focuses
//   the window and goes in at once), 'bring-forward' (the first left click on
//   a window that isn't focused only brings it to the front; the next one
//   goes in) or 'when-covered' (that only while another window overlaps it,
//   so side-by-side/tiled windows take clicks right away).
// - `dim-background-windows` (Dim Background Windows): darken or tint the
//   windows whose next click would only bring them forward ("waiting"
//   windows). How (Settings → Appearance → Shell Appearance → Advanced →
//   Background Window Dimming): `dim-style` 'darken' (darker by
//   `dim-darkness`) or 'tint' (blended by `dim-opacity` toward the wallpaper
//   palette's color at `dim-tone`, even with shell tinting off), plus
//   `dim-blur` (a slight blur, on or off). The dim
//   fades out and in 1:1 with the overview (its state adjustment), and
//   windows parked on other workspaces already have the look they will
//   have once shown, so a workspace switch slides them in dimmed.
// - `companion-apps`: app IDs whose windows are companion windows (by
//   default the preview Files opens with Space). A companion never covers a
//   window, and while it has the focus, the window it was opened from (its
//   parent, else the last window used) stays as if it still had it: not
//   dimmed, and it takes clicks right away. The other way around, a
//   companion doesn't wait while its parent has the focus.
// - `drag-without-bringing-forward` (Drag From Background): a left
//   press on a window that isn't focused doesn't focus or raise it yet; it
//   comes forward on the release, or as soon as it is clear the press
//   doesn't drag a file out (about a quarter second past the drag threshold
//   without a file drag, or when Mutter starts moving the window). A file
//   dragged out of a window behind others leaves it there. Independent of
//   `background-click`; with Bring Forward too, a held click brings its
//   window forward on the release instead of the press.
//
// The mechanics live in src/shell-background-click.c: clicks on app windows
// never reach shell event filters, so libshell wraps Mutter's own filter.
// For every plain left press on a window (no Super, no other button down,
// no shell grab, no pen) it asks wantsFirstClick() below; on yes it
// activates the window and keeps the click from the app. Press-and-drag
// still reaches the app (the press is replayed once the pointer moves past
// the drag threshold), and scrolling, hovering, right/middle clicks and
// drops are never touched. With Click Through no handler is set, so the hook
// only forwards events. For Drag Without Bringing Forward the hook asks
// wantsDeferredActivation() and hands the press to the app without letting
// Mutter tie it to the window.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from '../main.js';
import {adjustAnimationTime} from '../../misc/animationUtils.js';
import * as DynamicColors from './dynamicColors.js';
import * as SwitchProgress from './switchProgress.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY_MODE = 'background-click';
const KEY_DIM = 'dim-background-windows';
const KEY_STYLE = 'dim-style';
const KEY_DARKNESS = 'dim-darkness';
const KEY_TONE = 'dim-tone';
const KEY_OPACITY = 'dim-opacity';
const KEY_BLUR = 'dim-blur';
const KEY_DRAG = 'drag-without-bringing-forward';
const KEY_COMPANIONS = 'companion-apps';
const LOOK_KEYS = [KEY_STYLE, KEY_DARKNESS, KEY_TONE, KEY_OPACITY, KEY_BLUR];
const KEYS = [KEY_MODE, KEY_DIM, KEY_DRAG, KEY_COMPANIONS, ...LOOK_KEYS];
const WM_SCHEMA = 'org.gnome.desktop.wm.preferences';

export const Mode = {
    CLICK_THROUGH: 'click-through',
    BRING_FORWARD: 'bring-forward',
    WHEN_COVERED: 'when-covered',
};

// dim-style values.
export const DimStyle = {
    DARKEN: 'darken',
    TINT: 'tint',
};

// Dim Background Windows: how fast. How dark is a setting (the stock
// dimming of a parent of an attached modal dialog is a darkness of 0.3).
const DIM_TIME = 200;
const UNDIM_TIME = 150;
const DIM_EFFECT_NAME = 'turtle-background-dim';
const BLUR_EFFECT_NAME = 'turtle-background-dim-blur';
// The blur radius with dim-blur on (logical px).
const BLUR_RADIUS = 4;
// windowManager.js's dimmer for parents of attached modal dialogs.
const STOCK_DIMMER_NAME = 'gnome-shell-window-dimmer';

// Windows whose first click can be held back.
const CLICKED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

// Windows that count as covering another one.
const COVERING_TYPES = [
    ...CLICKED_TYPES,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.MENU,
    Meta.WindowType.SPLASHSCREEN,
];

// An open menu closes on the next click elsewhere; that click must reach
// Mutter's popup grab as usual.
const MENU_TYPES = [
    Meta.WindowType.DROPDOWN_MENU,
    Meta.WindowType.POPUP_MENU,
    Meta.WindowType.COMBO,
];

/** @returns {boolean} whether the feature is on (turtle mode or TURTLE_BACKGROUND_CLICK=1) */
export function isEnabled() {
    return !!Main.sessionMode.backgroundClick ||
        GLib.getenv('TURTLE_BACKGROUND_CLICK') === '1';
}

/** @returns {boolean} whether the settings schema has the keys */
export function isAvailable() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return KEYS.every(k => !!schema?.has_key(k));
}

// How many UndimmedClones are painting now (their windows' dim effects
// stand aside meanwhile).
let undimmedPaints = 0;

/**
 * A clone of a window actor that paints it without its dim (the dock's
 * window picker previews, js/ui/turtle/dockApps.js), while the window
 * itself stays dimmed. Other clones (the overview, a workspace switch)
 * paint the dim as usual.
 */
export const UndimmedClone = GObject.registerClass(
class UndimmedClone extends Clutter.Clone {
    vfunc_paint(paintContext) {
        undimmedPaints++;
        try {
            super.vfunc_paint(paintContext);
        } finally {
            undimmedPaints--;
        }
    }
});

// Tints and darkens what it paints (each 0..1, already times the dim
// level). One shader for both, so a dimmed window costs one offscreen pass
// (two with blur).
const DimEffect = GObject.registerClass(
class DimEffect extends Clutter.ShaderEffect {
    // Painted by an UndimmedClone: the window as is. (The bypass drops the
    // cached offscreen image; the window's next own paint redraws it.)
    vfunc_paint(node, paintContext, flags) {
        if (undimmedPaints > 0)
            flags |= Clutter.EffectPaintFlags.BYPASS_EFFECT;
        super.vfunc_paint(node, paintContext, flags);
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            'uniform float turtle_darkness;\n' +
            'uniform float turtle_tint;\nuniform vec3 turtle_tint_color;\n',
            // Premultiplied: the tint color is scaled by alpha.
            'cogl_color_out.rgb = mix(cogl_color_out.rgb,\n' +
            '    turtle_tint_color * cogl_color_out.a, turtle_tint);\n' +
            'cogl_color_out.rgb *= 1.0 - turtle_darkness;\n');
    }

    /**
     * @param {object} look
     * @param {number} look.darkness
     * @param {number} look.tint
     * @param {number[]} look.tintColor - [r, g, b], 0..1
     */
    setDim({darkness, tint, tintColor}) {
        this.set_uniform_float('turtle_darkness', 1, [darkness]);
        this.set_uniform_float('turtle_tint', 1, [tint]);
        this.set_uniform_float('turtle_tint_color', 3, tintColor);
        this.queue_repaint();
    }
});

const isShown = w => !w.minimized && !!w.get_compositor_private()?.visible &&
    w.located_on_workspace(global.workspace_manager.get_active_workspace());

const hasFocus = w => w === global.display.focus_window || w.has_focus();

function overlaps(a, b) {
    return Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) &&
        Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
}

/**
 * A window as it looks undimmed, for screenshots of it.
 *
 * @param {Meta.WindowActor} actor
 * @returns {Clutter.Content}
 */
export function captureUndimmed(actor) {
    const effects = [DIM_EFFECT_NAME, BLUR_EFFECT_NAME]
        .map(name => actor.get_effect(name)).filter(effect => effect?.enabled);
    effects.forEach(effect => (effect.enabled = false));
    try {
        return actor.paint_to_content(null);
    } finally {
        effects.forEach(effect => (effect.enabled = true));
    }
}

export class BackgroundClick {
    constructor() {
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._wmSettings = new Gio.Settings({schema_id: WM_SCHEMA});
        this._mode = Mode.CLICK_THROUGH;
        this._dim = false;
        this._handlerSet = false;
        this._dragHandlerSet = false;
        this._deferDrag = false;
        this._companionApps = new Set();
        this._tracking = false;
        this._dimLaterId = 0;
        this._dimmed = new Set();
        // Windows kept undimmed (keepUndimmed()).
        this._undimmed = new Set();
        // actor -> {effect, level (0 = normal, 1 = dimmed), timeline}
        this._dimStates = new Map();

        const state = Shell.util_get_background_click_hook_state();
        this._hookActive = state === 'active';
        if (!this._hookActive)
            console.log(`turtle-background-click: hook ${state}; clicks always go through`);

        this._settings.connectObject('changed', (_s, key) => {
            if (LOOK_KEYS.includes(key))
                this._applyDimLook();
            else if (KEYS.includes(key))
                this._sync();
        }, this);
        this._wmSettings.connectObject('changed::focus-mode', () => this._queueDimUpdate(), this);
        this._sync();
    }

    /** @returns {string} the click mode (a Mode value) */
    get mode() {
        return this._mode;
    }

    get _enabled() {
        return this._mode === Mode.BRING_FORWARD || this._mode === Mode.WHEN_COVERED;
    }

    /** @returns {boolean} whether Drag Without Bringing Forward is on */
    get dragWithoutBringingForward() {
        return this._deferDrag;
    }

    /** @returns {boolean} whether Dim Background Windows is in effect */
    get dimming() {
        return this._dim;
    }

    /**
     * How dimmed windows look. 'darken': darker by dim-darkness, no tint;
     * 'tint': blended by dim-opacity toward the wallpaper color at dim-tone
     * (dim-darkness unused).
     *
     * @returns {{style: string, darkness: number, tint: number,
     *   tintColor: number[], blur: number}} (blur radius in logical pixels,
     *   tintColor [r, g, b] 0..1)
     */
    get dimLook() {
        if (!this._dimLook) {
            const tinted = this._settings.get_string(KEY_STYLE) === DimStyle.TINT;
            this._dimLook = {
                style: tinted ? DimStyle.TINT : DimStyle.DARKEN,
                darkness: tinted ? 0 : this._settings.get_double(KEY_DARKNESS),
                tint: tinted ? this._settings.get_double(KEY_OPACITY) : 0,
                tintColor: tinted ? this._tintColor() : [0, 0, 0],
                blur: this._settings.get_boolean(KEY_BLUR) ? BLUR_RADIUS : 0,
            };
        }
        return this._dimLook;
    }

    // The wallpaper palette's color at dim-tone, whether or not shell
    // tinting is enabled; follows wallpaper and palette changes.
    _tintColor() {
        const colors = DynamicColors.enable();
        if (!colors)
            return [0, 0, 0];
        if (!this._watchingWallpaper) {
            this._watchingWallpaper = true;
            colors.connectObject('changed', () => this._applyDimLook(true), this);
        }
        const argb = colors.toneColor(this._settings.get_int(KEY_TONE));
        return [(argb >> 16) & 0xff, (argb >> 8) & 0xff, argb & 0xff].map(v => v / 255);
    }

    _sync() {
        this._mode = this._settings.get_string(KEY_MODE);
        this._dim = this._enabled && this._hookActive &&
            this._settings.get_boolean(KEY_DIM);
        this._companionApps = new Set(this._settings.get_strv(KEY_COMPANIONS));

        if (this._enabled !== this._handlerSet) {
            this._handlerSet = this._enabled;
            Shell.util_set_background_click_handler(
                this._enabled ? window => this._wantsFirstClick(window) : null);
        }

        this._deferDrag = this._hookActive && this._settings.get_boolean(KEY_DRAG);
        if (this._deferDrag !== this._dragHandlerSet) {
            this._dragHandlerSet = this._deferDrag;
            Shell.util_set_background_drag_handler(
                this._deferDrag ? window => this._wantsDeferredActivation(window) : null);
        }

        this._syncTracking();
        this._queueDimUpdate();
    }

    /**
     * Called by the hook for a plain left press on `window`.
     *
     * @param {Meta.Window} window
     * @returns {boolean} whether the click only brings `window` to the front
     */
    _wantsFirstClick(window) {
        try {
            return this.wantsFirstClick(window);
        } catch (e) {
            logError(e, 'turtle-background-click');
            return false;
        }
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether a left click on `window` now only brings it
     *   to the front
     */
    wantsFirstClick(window) {
        if (!this._enabled)
            return false;
        const shown = global.display.list_all_windows().filter(isShown);
        if (shown.some(w => MENU_TYPES.includes(w.get_window_type())))
            return false;
        return this._isWaiting(window, shown);
    }

    _wantsDeferredActivation(window) {
        try {
            return this.wantsDeferredActivation(window);
        } catch (e) {
            logError(e, 'turtle-background-click: drag');
            return false;
        }
    }

    /**
     * Called by the hook for a plain left press on `window` while Drag
     * Without Bringing Forward is on.
     *
     * @param {Meta.Window} window
     * @returns {boolean} whether `window` should come forward only once it
     *   is clear the press doesn't drag a file out of it
     */
    wantsDeferredActivation(window) {
        if (!this._deferDrag)
            return false;
        if (window === global.display.focus_window || window.has_focus())
            return false;
        if (!CLICKED_TYPES.includes(window.get_window_type()) ||
            window._turtleUnmanaged || Main.pip?.isPip(window))
            return false;
        // With focus following the pointer the window is focused already.
        if (this._wmSettings.get_enum('focus-mode') !== 0 /* click */)
            return false;
        // An open menu closes on this press, which must not reach the window.
        const shown = global.display.list_all_windows().filter(isShown);
        return !shown.some(w => MENU_TYPES.includes(w.get_window_type()));
    }

    /**
     * Whether `window`'s next click would only bring it forward (leaving out
     * open menus, which only matter for the click itself).
     *
     * @param {Meta.Window} window
     * @param {Meta.Window[]} shown - the windows on screen
     * @param {(w: Meta.Window) => boolean} [isFocused] - whether a window has
     *   the focus (by default: now)
     * @returns {boolean}
     */
    _isWaiting(window, shown, isFocused = hasFocus, sorted = null) {
        if (!this._enabled)
            return false;
        if (isFocused(window))
            return false;
        if (!CLICKED_TYPES.includes(window.get_window_type()) ||
            window._turtleUnmanaged || Main.pip?.isPip(window))
            return false;
        // With focus following the pointer the window is focused already.
        if (this._wmSettings.get_enum('focus-mode') !== 0 /* click */)
            return false;

        if (this._mode === Mode.WHEN_COVERED)
            return this._isCovered(window, shown, sorted);
        return !this._sharesFocus(window, shown, isFocused);
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether it is a window of one of the companion-apps
     */
    isCompanion(window) {
        return this._companionApps.has(window.get_wm_class()) ||
            this._companionApps.has(window.get_gtk_application_id());
    }

    // Whether the focus is on a companion opened from `window`, or `window`
    // is a companion opened from the window with the focus.
    _sharesFocus(window, shown, isFocused) {
        // A window can get the focus just before its actor shows.
        let focused = [global.display.focus_window, ...shown].find(w => w && isFocused(w));
        // A clicked PiP only borrows the focus (pip.js).
        if (Main.pip?.isPip(focused)) {
            focused = Main.pip.focusTarget(focused);
            if (window === focused)
                return true;
        }
        if (!focused)
            return false;
        if (this.isCompanion(focused))
            return window === (this._companionParent(focused) ?? this._lastUsed(shown));
        return this.isCompanion(window) && this._companionParent(window) === focused;
    }

    // The window a companion belongs to, if its app told.
    _companionParent(companion) {
        let parent = companion.get_transient_for();
        while (parent && this.isCompanion(parent))
            parent = parent.get_transient_for();
        return parent;
    }

    // The last window used that isn't a companion.
    _lastUsed(shown) {
        return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).find(w =>
            shown.includes(w) && !this.isCompanion(w) && !Main.pip?.isPip(w));
    }

    _isCovered(window, shown, sorted = null) {
        sorted ??= global.display.sort_windows_by_stacking(shown);
        const index = sorted.indexOf(window);
        if (index < 0)
            return false;

        const rect = window.get_frame_rect();
        return sorted.slice(index + 1).some(w =>
            !w.is_override_redirect() &&
            COVERING_TYPES.includes(w.get_window_type()) &&
            !w._turtleUnmanaged && !Main.pip?.isPip(w) && !this.isCompanion(w) &&
            overlaps(rect, w.get_frame_rect()));
    }

    // ---- Dim Background Windows --------------------------------------------

    _syncTracking() {
        const want = this._dim;
        if (want === this._tracking)
            return;
        this._tracking = want;

        if (!want) {
            global.display.disconnectObject(this);
            global.workspace_manager.disconnectObject(this);
            Main.virtualWorkspaces?.disconnectObject(this);
            Main.overview.disconnectObject(this);
            this._overviewAdjustment?.disconnectObject(this);
            this._overviewAdjustment = null;
            for (const window of global.display.list_all_windows())
                window.disconnectObject(this);
            return;
        }

        const queue = () => this._queueDimUpdate();
        global.display.connectObject(
            'notify::focus-window', queue,
            'restacked', queue,
            'window-created', (_d, window) => {
                this._trackWindow(window);
                queue();
            }, this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', queue, this);
        // Which workspace each window is on, for the parked ones.
        Main.virtualWorkspaces?.connectObject('changed', queue, this);
        // The dim follows the overview's progress 1:1.
        Main.overview.connectObject(
            'showing', () => {
                this._watchOverviewAdjustment();
                this._paintAllDims();
            },
            'hidden', () => this._paintAllDims(), this);
        this._watchOverviewAdjustment();
        for (const window of global.display.list_all_windows())
            this._trackWindow(window);
    }

    _watchOverviewAdjustment() {
        const adjustment = SwitchProgress.overviewAdjustment();
        if (!adjustment || adjustment === this._overviewAdjustment)
            return;
        this._overviewAdjustment?.disconnectObject(this);
        this._overviewAdjustment = adjustment;
        adjustment.connectObject('notify::value', () => this._paintAllDims(), this);
    }

    // How much of the dim shows: all of it on the desktop, none with the
    // overview open, in between as it opens or closes.
    get _overviewFactor() {
        return 1 - SwitchProgress.overviewProgress();
    }

    _trackWindow(window) {
        const queue = () => this._queueDimUpdate();
        const queueGeom = () => {
            if (this._mode === Mode.WHEN_COVERED)
                this._queueDimUpdate();
        };
        window.connectObject(
            'position-changed', queueGeom,
            'size-changed', queueGeom,
            'notify::minimized', queue,
            'notify::wm-class', queue,
            'workspace-changed', queue,
            'shown', queue,
            'unmanaged', () => {
                window.disconnectObject(this);
                queue();
            }, this);
    }

    _queueDimUpdate() {
        if (this._dimLaterId)
            return;
        this._dimLaterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._dimLaterId = 0;
                try {
                    this._updateWaiting();
                } catch (e) {
                    logError(e, 'turtle-background-click: waiting windows');
                }
                return GLib.SOURCE_REMOVE;
            });
    }

    /**
     * @returns {Meta.Window[]} the windows Dim Background Windows darkens
     *   (parked ones included; in the overview, they show it by
     *   dimLevel())
     */
    dimmedWindows() {
        return [...this._dimmed].map(a => a.meta_window).filter(w => !!w);
    }

    /**
     * @param {Meta.Window} window
     * @returns {number} how much of the dim the window shows now, 0..1 (its
     *   fade, times how far the overview is closed)
     */
    dimLevel(window) {
        const state = this._dimStates.get(window.get_compositor_private());
        return state ? state.level * this._overviewFactor : 0;
    }

    /**
     * Keeps a window from being dimmed while keep is true (a window dragged
     * out of the dock: its copies paint its effects, js/ui/turtle/dockApps.js).
     *
     * @param {Meta.Window} window
     * @param {boolean} keep
     */
    keepUndimmed(window, keep) {
        if (keep === this._undimmed.has(window))
            return;
        if (keep)
            this._undimmed.add(window);
        else
            this._undimmed.delete(window);
        this._queueDimUpdate();
    }

    _updateWaiting() {
        if (!this._dim) {
            this._updateDim([]);
            return;
        }
        const all = global.display.list_all_windows();
        const shown = all.filter(isShown);
        const sorted = this._mode === Mode.WHEN_COVERED
            ? global.display.sort_windows_by_stacking(shown) : null;
        this._updateDim([
            ...shown.filter(w => this._isWaiting(w, shown, hasFocus, sorted)),
            ...this._waitingParked(all, shown),
        ]);
    }

    // Windows parked on workspaces their monitor doesn't show (virtual
    // workspaces) that will be waiting once it shows them. A switch focuses
    // the most recently used window of the workspace it goes to
    // (VirtualWorkspaces._switch()); the others there wait. Dimming them
    // ahead of time lets a switch slide them in already dimmed (its clones
    // paint their effects) instead of dimming them once it is done.
    _waitingParked(all, shown) {
        const vws = Main.virtualWorkspaces;
        if (!vws)
            return [];
        // `${monitor}:${ws}` -> {monitor, ws, windows}
        const groups = new Map();
        for (const window of all) {
            if (window.minimized || vws.isWindowShown(window))
                continue;
            const ws = vws.getWorkspaceOf(window);
            if (ws === undefined)
                continue;
            const monitor = vws.getMonitorOf(window);
            const key = `${monitor}:${ws}`;
            if (!groups.has(key))
                groups.set(key, {monitor, ws, windows: []});
            groups.get(key).windows.push(window);
        }
        if (groups.size === 0)
            return [];

        const tabList = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
        const waiting = [];
        for (const {monitor, ws, windows} of groups.values()) {
            const focused = tabList.find(w => windows.includes(w) && !Main.pip?.isPip(w));
            // On screen then: these, and the windows that stay through the
            // switch (other monitors', tag-along windows).
            const onScreen = [...windows,
                ...shown.filter(w => vws.isWindowOnWorkspace(w, monitor, ws))];
            const sorted = this._mode === Mode.WHEN_COVERED
                ? global.display.sort_windows_by_stacking(onScreen) : null;
            for (const window of windows) {
                if (this._isWaiting(window, onScreen, w => w === focused, sorted))
                    waiting.push(window);
            }
        }
        return waiting;
    }

    _updateDim(waiting) {
        const want = new Set();
        for (const window of waiting) {
            if (this._undimmed.has(window))
                continue;
            const actor = window.get_compositor_private();
            // A parent of an attached modal dialog is dimmed already.
            if (!actor)
                continue;
            const stockDimmer = actor.get_effect(STOCK_DIMMER_NAME);
            if (stockDimmer?.enabled) {
                // Again once it isn't (its dialog closed).
                stockDimmer.disconnectObject(this);
                stockDimmer.connectObject('notify::enabled',
                    () => this._queueDimUpdate(), this);
                continue;
            }
            want.add(actor);
        }

        for (const actor of [...this._dimmed]) {
            if (!want.has(actor))
                this._setDimmed(actor, false);
        }
        for (const actor of want) {
            if (!this._dimmed.has(actor))
                this._setDimmed(actor, true);
        }
    }

    // The dim look settings (or the tint's source colors) changed:
    // dimmed windows take the new look.
    _applyDimLook(onlyIfTinted = false) {
        if (onlyIfTinted && this._dimLook?.style !== DimStyle.TINT)
            return;
        this._dimLook = null;
        this._paintAllDims();
    }

    _paintAllDims() {
        for (const [actor, state] of this._dimStates)
            this._paintDim(actor, state);
    }

    // Paints a window's dim at its level, times how much of the dim the
    // overview leaves. Fully hidden (the overview open), its effects are
    // off, so the overview's clones cost no offscreen passes.
    _paintDim(actor, state) {
        const {darkness, tint, tintColor} = this.dimLook;
        const level = state.level * this._overviewFactor;
        state.effect.enabled = level > 0;
        state.effect.setDim({
            darkness: level * darkness,
            tint: level * tint,
            tintColor,
        });
        this._setBlur(actor, state, level);
    }

    // Blur, on its own effect (Shell.BlurEffect) only while dim-blur is on.
    _setBlur(actor, state, level) {
        const radius = Math.round(level * this.dimLook.blur * this._scale);
        if (this.dimLook.blur > 0 && !state.blur) {
            state.blur = new Shell.BlurEffect({
                name: BLUR_EFFECT_NAME,
                mode: Shell.BlurMode.ACTOR,
            });
            // After the dim effect, so inside it: the window is blurred,
            // then tinted (the first effect paints the ones after it).
            actor.add_effect(state.blur);
        } else if (this.dimLook.blur <= 0 && state.blur) {
            actor.remove_effect(state.blur);
            state.blur = null;
        }
        if (state.blur) {
            state.blur.radius = radius;
            state.blur.enabled = radius > 0;
        }
    }

    get _scale() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _removeDimEffects(actor, state) {
        actor.remove_effect(state.effect);
        if (state.blur)
            actor.remove_effect(state.blur);
        state.blur = null;
    }

    // The level is animated by hand with a timeline (the effect's uniforms
    // aren't properties; see also pitfalls-rendering-and-ui.md on
    // BrightnessContrastEffect).
    _setDimmed(actor, dimmed) {
        let state = this._dimStates.get(actor);
        if (!state) {
            if (!dimmed)
                return;
            const effect = new DimEffect({name: DIM_EFFECT_NAME});
            actor.add_effect(effect);
            state = {effect, blur: null, level: 0, timeline: null};
            state.apply = level => {
                state.level = level;
                this._paintDim(actor, state);
            };
            this._dimStates.set(actor, state);
            actor.connectObject('destroy', () => {
                state.timeline?.stop();
                this._dimStates.delete(actor);
                this._dimmed.delete(actor);
            }, this);
        }

        if (dimmed)
            this._dimmed.add(actor);
        else
            this._dimmed.delete(actor);

        state.timeline?.stop();
        state.timeline = null;

        const apply = state.apply;
        const finish = () => {
            state.timeline = null;
            apply(dimmed ? 1 : 0);
            // Leave no effect on an undimmed window (it costs an offscreen
            // redirect every frame).
            if (!dimmed) {
                actor.disconnectObject(this);
                this._removeDimEffects(actor, state);
                this._dimStates.delete(actor);
            }
        };

        const from = state.level;
        const to = dimmed ? 1 : 0;
        // No fade for a window off screen (parked), nor in the overview,
        // where the dim comes and goes with the overview's own progress.
        const duration = actor.mapped && !Main.overview.visible
            ? adjustAnimationTime(dimmed ? DIM_TIME : UNDIM_TIME) : 0;
        if (duration <= 0 || from === to) {
            finish();
            return;
        }

        const timeline = new Clutter.Timeline({
            actor,
            duration,
            progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        timeline.connect('new-frame',
            () => apply(from + (to - from) * timeline.get_progress()));
        timeline.connect('completed', () => {
            if (state.timeline === timeline)
                finish();
        });
        state.timeline = timeline;
        timeline.start();
    }

    destroy() {
        if (this._handlerSet)
            Shell.util_set_background_click_handler(null);
        this._handlerSet = false;
        if (this._dragHandlerSet)
            Shell.util_set_background_drag_handler(null);
        this._dragHandlerSet = false;
        if (this._dimLaterId)
            global.compositor.get_laters().remove(this._dimLaterId);
        this._dimLaterId = 0;
        this._dim = false;
        this._syncTracking();
        for (const [actor, state] of this._dimStates) {
            state.timeline?.stop();
            actor.disconnectObject(this);
            this._removeDimEffects(actor, state);
        }
        this._dimStates.clear();
        this._dimmed.clear();
        this._settings.disconnectObject(this);
        this._wmSettings.disconnectObject(this);
        DynamicColors.getManager()?.disconnectObject(this);
    }
}
