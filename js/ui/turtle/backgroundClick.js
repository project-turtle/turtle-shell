// turtle-shell: Bring Forward (macOS style). Settings → Window Management →
// Clicking Background Windows; keys in org.gnome.shell.turtle:
//
// - `background-click`: 'click-through' (default, stock: the click focuses
//   the window and goes in at once), 'bring-forward' (the first left click on
//   a window that isn't focused only brings it to the front; the next one
//   goes in) or 'when-covered' (that only while another window overlaps it,
//   so side-by-side/tiled windows take clicks right away).
// - `dim-background-windows` (Dim Background Windows): slightly darken the
//   windows whose next click would only bring them forward ("waiting"
//   windows).
// - `pause-background-hover` (Pause Hover Effects): waiting windows get no
//   pointer movement (no hover highlights or tooltips) until scrolled or
//   clicked.
//
// The mechanics live in src/shell-background-click.c: clicks on app windows
// never reach shell event filters, so libshell wraps Mutter's own filter.
// For every plain left press on a window (no Super, no other button down,
// no shell grab, no pen) it asks wantsFirstClick() below; on yes it
// activates the window and keeps the click from the app. Press-and-drag
// still reaches the app (the press is replayed once the pointer moves past
// the drag threshold), and scrolling, right/middle clicks and drops are
// never touched. For Pause Hover Effects JS hands it the waiting windows.
// With Click Through no handler is set, so the hook only forwards events.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';
import {adjustAnimationTime} from '../../misc/animationUtils.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY_MODE = 'background-click';
const KEY_DIM = 'dim-background-windows';
const KEY_HOVER = 'pause-background-hover';
const KEYS = [KEY_MODE, KEY_DIM, KEY_HOVER];
const WM_SCHEMA = 'org.gnome.desktop.wm.preferences';

export const Mode = {
    CLICK_THROUGH: 'click-through',
    BRING_FORWARD: 'bring-forward',
    WHEN_COVERED: 'when-covered',
};

// Dim Background Windows: how dark (the stock dimming of a parent of an attached
// modal dialog is -0.3) and how fast.
export const DIM_BRIGHTNESS = -0.15;
const DIM_TIME = 200;
const UNDIM_TIME = 150;
const DIM_EFFECT_NAME = 'turtle-background-dim';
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

const isShown = w => !w.minimized && !!w.get_compositor_private()?.visible &&
    w.located_on_workspace(global.workspace_manager.get_active_workspace());

function overlaps(a, b) {
    return Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) &&
        Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
}

export class BackgroundClick {
    constructor() {
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._wmSettings = new Gio.Settings({schema_id: WM_SCHEMA});
        this._mode = Mode.CLICK_THROUGH;
        this._dim = false;
        this._pauseHover = false;
        this._handlerSet = false;
        this._tracking = false;
        this._dimLaterId = 0;
        this._dimmed = new Set();
        this._paused = new Set();
        // actor -> {effect, level (0 = normal, 1 = dimmed), timeline}
        this._dimStates = new Map();

        const state = Shell.util_get_background_click_hook_state();
        this._hookActive = state === 'active';
        if (!this._hookActive)
            console.log(`turtle-background-click: hook ${state}; clicks always go through`);

        this._settings.connectObject('changed', (_s, key) => {
            if (KEYS.includes(key))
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

    /** @returns {boolean} whether Dim Background Windows is in effect */
    get dimming() {
        return this._dim;
    }

    /** @returns {boolean} whether Pause Hover Effects is in effect */
    get pausingHover() {
        return this._pauseHover;
    }

    _sync() {
        this._mode = this._settings.get_string(KEY_MODE);
        this._dim = this._enabled && this._hookActive &&
            this._settings.get_boolean(KEY_DIM);
        this._pauseHover = this._enabled && this._hookActive &&
            this._settings.get_boolean(KEY_HOVER);

        if (this._enabled !== this._handlerSet) {
            this._handlerSet = this._enabled;
            Shell.util_set_background_click_handler(
                this._enabled ? window => this._wantsFirstClick(window) : null);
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

    /**
     * Whether `window`'s next click would only bring it forward (leaving out
     * open menus, which only matter for the click itself).
     *
     * @param {Meta.Window} window
     * @param {Meta.Window[]} shown - the windows on screen
     * @returns {boolean}
     */
    _isWaiting(window, shown) {
        if (!this._enabled)
            return false;
        if (window === global.display.focus_window || window.has_focus())
            return false;
        if (!CLICKED_TYPES.includes(window.get_window_type()) ||
            window._turtleUnmanaged || Main.pip?.isPip(window))
            return false;
        // With focus following the pointer the window is focused already.
        if (this._wmSettings.get_enum('focus-mode') !== 0 /* click */)
            return false;

        if (this._mode === Mode.WHEN_COVERED)
            return this._isCovered(window, shown);
        return true;
    }

    _isCovered(window, shown) {
        const sorted = global.display.sort_windows_by_stacking(shown);
        const index = sorted.indexOf(window);
        if (index < 0)
            return false;

        const rect = window.get_frame_rect();
        return sorted.slice(index + 1).some(w =>
            !w.is_override_redirect() &&
            COVERING_TYPES.includes(w.get_window_type()) &&
            !w._turtleUnmanaged && !Main.pip?.isPip(w) &&
            overlaps(rect, w.get_frame_rect()));
    }

    // ---- Dim Background Windows, Pause Hover Effects -----------------------

    _syncTracking() {
        const want = this._dim || this._pauseHover;
        if (want === this._tracking)
            return;
        this._tracking = want;

        if (!want) {
            global.display.disconnectObject(this);
            global.workspace_manager.disconnectObject(this);
            Main.overview.disconnectObject(this);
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
        Main.overview.connectObject(
            'showing', queue,
            'hidden', queue, this);
        for (const window of global.display.list_all_windows())
            this._trackWindow(window);
    }

    _trackWindow(window) {
        const queue = () => this._queueDimUpdate();
        window.connectObject(
            'position-changed', queue,
            'size-changed', queue,
            'notify::minimized', queue,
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

    /** @returns {Meta.Window[]} the windows Dim Background Windows darkens now */
    dimmedWindows() {
        return [...this._dimmed].map(a => a.meta_window).filter(w => !!w);
    }

    /** @returns {Meta.Window[]} the windows Pause Hover Effects holds movement from */
    pausedWindows() {
        return [...this._paused];
    }

    _updateWaiting() {
        const shown = (this._dim || this._pauseHover) && !Main.overview.visible
            ? global.display.list_all_windows().filter(isShown) : [];
        const waiting = shown.filter(w => this._isWaiting(w, shown));

        // An open menu takes the pointer itself; leave hovering alone.
        const menuOpen = shown.some(w => MENU_TYPES.includes(w.get_window_type()));
        const paused = new Set(this._pauseHover && !menuOpen ? waiting : []);
        if (paused.size !== this._paused.size || [...paused].some(w => !this._paused.has(w))) {
            this._paused = paused;
            Shell.util_set_background_hover_paused_windows([...paused]);
        }

        this._updateDim(this._dim ? waiting : []);
    }

    _updateDim(waiting) {
        const want = new Set();
        // The overview shows every window as a clone of its actor; dimming
        // there would only look broken (waiting is empty then).
        for (const window of waiting) {
            const actor = window.get_compositor_private();
            // A parent of an attached modal dialog is dimmed already.
            if (!actor || actor.get_effect(STOCK_DIMMER_NAME)?.enabled)
                continue;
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

    // The brightness is animated by hand: GJS crashes setting the effect's
    // `brightness` property (a Cogl.Color whose setter takes a float), which
    // is what ease_property() does when it doesn't animate.
    _setDimmed(actor, dimmed) {
        let state = this._dimStates.get(actor);
        if (!state) {
            if (!dimmed)
                return;
            const effect = new Clutter.BrightnessContrastEffect({name: DIM_EFFECT_NAME});
            actor.add_effect(effect);
            state = {effect, level: 0, timeline: null};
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

        const apply = level => {
            state.level = level;
            state.effect.set_brightness(level * DIM_BRIGHTNESS);
        };
        const finish = () => {
            state.timeline = null;
            apply(dimmed ? 1 : 0);
            // Leave no effect on an undimmed window (it costs an offscreen
            // redirect every frame).
            if (!dimmed) {
                actor.disconnectObject(this);
                actor.remove_effect(state.effect);
                this._dimStates.delete(actor);
            }
        };

        const from = state.level;
        const to = dimmed ? 1 : 0;
        const duration = actor.mapped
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
        if (this._dimLaterId)
            global.compositor.get_laters().remove(this._dimLaterId);
        this._dimLaterId = 0;
        this._dim = false;
        this._pauseHover = false;
        this._syncTracking();
        if (this._paused.size)
            Shell.util_set_background_hover_paused_windows([]);
        this._paused.clear();
        for (const [actor, state] of this._dimStates) {
            state.timeline?.stop();
            actor.disconnectObject(this);
            actor.remove_effect(state.effect);
        }
        this._dimStates.clear();
        this._dimmed.clear();
        this._settings.disconnectObject(this);
        this._wmSettings.disconnectObject(this);
    }
}
