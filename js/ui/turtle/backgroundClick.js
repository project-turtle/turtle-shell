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
//   windows). How: `dim-darkness`, `dim-transparency`, `dim-tint`,
//   `dim-tint-color`, `dim-blur` (the window) and `dim-background-blur`
//   (what shows through it) (development settings).
// - `drag-without-bringing-forward` (Drag Without Bringing Forward): a left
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

const SCHEMA = 'org.gnome.shell.turtle';
const KEY_MODE = 'background-click';
const KEY_DIM = 'dim-background-windows';
const KEY_DARKNESS = 'dim-darkness';
const KEY_TRANSPARENCY = 'dim-transparency';
const KEY_TINT = 'dim-tint';
const KEY_TINT_COLOR = 'dim-tint-color';
const KEY_BLUR = 'dim-blur';
const KEY_BACKGROUND_BLUR = 'dim-background-blur';
const KEY_DRAG = 'drag-without-bringing-forward';
const LOOK_KEYS = [KEY_DARKNESS, KEY_TRANSPARENCY, KEY_TINT, KEY_TINT_COLOR, KEY_BLUR, KEY_BACKGROUND_BLUR];
const KEYS = [KEY_MODE, KEY_DIM, KEY_DRAG, ...LOOK_KEYS];
const WM_SCHEMA = 'org.gnome.desktop.wm.preferences';

export const Mode = {
    CLICK_THROUGH: 'click-through',
    BRING_FORWARD: 'bring-forward',
    WHEN_COVERED: 'when-covered',
};

// Dim Background Windows: how fast. How dark and how see-through are
// settings (the stock dimming of a parent of an attached modal dialog is a
// darkness of 0.3).
const DIM_TIME = 200;
const UNDIM_TIME = 150;
const DIM_EFFECT_NAME = 'turtle-background-dim';
const BLUR_EFFECT_NAME = 'turtle-background-dim-blur';
// The actor under a see-through dimmed window that blurs what is behind it.
export const BACKGROUND_BLUR_NAME = 'turtle-background-dim-behind';
// libadwaita's window corner radius (logical px), for that blur's corners.
const WINDOW_CORNER_RADIUS = 12;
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

// Tints, darkens and fades what it paints (each 0..1, already times the
// dim level). One shader for all three, so a dimmed window costs one
// offscreen pass (two with blur). Window actors with an effect are left out
// of Mutter's culling, so what is behind a see-through window is drawn.
const DimEffect = GObject.registerClass(
class DimEffect extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            'uniform float turtle_darkness;\nuniform float turtle_fade;\n' +
            'uniform float turtle_tint;\nuniform vec3 turtle_tint_color;\n',
            // Premultiplied: the tint color is scaled by alpha, and scaling
            // all four channels fades.
            'cogl_color_out.rgb = mix(cogl_color_out.rgb,\n' +
            '    turtle_tint_color * cogl_color_out.a, turtle_tint);\n' +
            'cogl_color_out.rgb *= 1.0 - turtle_darkness;\n' +
            'cogl_color_out *= 1.0 - turtle_fade;\n');
    }

    /**
     * @param {object} look
     * @param {number} look.darkness
     * @param {number} look.fade
     * @param {number} look.tint
     * @param {number[]} look.tintColor - [r, g, b], 0..1
     */
    setDim({darkness, fade, tint, tintColor}) {
        this.set_uniform_float('turtle_darkness', 1, [darkness]);
        this.set_uniform_float('turtle_fade', 1, [fade]);
        this.set_uniform_float('turtle_tint', 1, [tint]);
        this.set_uniform_float('turtle_tint_color', 3, tintColor);
        this.queue_repaint();
    }
});

const coglRgb = c => [c.red / 255, c.green / 255, c.blue / 255];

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
        this._handlerSet = false;
        this._dragHandlerSet = false;
        this._deferDrag = false;
        this._tracking = false;
        this._dimLaterId = 0;
        this._dimmed = new Set();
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
     * @returns {{darkness: number, transparency: number, tint: number,
     *   tintColor: number[], blur: number, backgroundBlur: number}} how
     *   dimmed windows look (blurs in logical pixels, tintColor [r, g, b] 0..1)
     */
    get dimLook() {
        this._dimLook ??= {
            darkness: this._settings.get_double(KEY_DARKNESS),
            transparency: this._settings.get_double(KEY_TRANSPARENCY),
            tint: this._settings.get_double(KEY_TINT),
            tintColor: this._tintColor(),
            blur: this._settings.get_int(KEY_BLUR),
            backgroundBlur: this._settings.get_int(KEY_BACKGROUND_BLUR),
        };
        return this._dimLook;
    }

    // dim-tint-color: 'wallpaper', 'accent' or a CSS color.
    _tintColor() {
        const value = this._settings.get_string(KEY_TINT_COLOR).trim();
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        if (!this._watchingAccent) {
            this._watchingAccent = true;
            themeContext.connectObject('changed', () => this._applyDimLook(true), this);
        }
        if (value === 'wallpaper' && this._settings.get_double(KEY_TINT) > 0) {
            const colors = DynamicColors.enable();
            if (colors && !this._watchingWallpaper) {
                this._watchingWallpaper = true;
                colors.connectObject('changed', () => this._applyDimLook(true), this);
            }
            const argb = colors?.activeSeed;
            if (argb !== undefined)
                return [(argb >> 16) & 0xff, (argb >> 8) & 0xff, argb & 0xff].map(v => v / 255);
        } else if (value !== 'accent' && value !== 'wallpaper') {
            const [ok, color] = Cogl.Color.from_string(value);
            if (ok)
                return coglRgb(color);
        }
        const [accent] = themeContext.get_accent_color();
        return coglRgb(accent);
    }

    _sync() {
        this._mode = this._settings.get_string(KEY_MODE);
        this._dim = this._enabled && this._hookActive &&
            this._settings.get_boolean(KEY_DIM);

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

    // ---- Dim Background Windows --------------------------------------------

    _syncTracking() {
        const want = this._dim;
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

    _updateWaiting() {
        const shown = this._dim && !Main.overview.visible
            ? global.display.list_all_windows().filter(isShown) : [];
        this._updateDim(shown.filter(w => this._isWaiting(w, shown)));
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

    // The development settings (or the tint's source colors) changed:
    // dimmed windows take the new look.
    _applyDimLook(onlyIfTinted = false) {
        if (onlyIfTinted && !(this._dimLook?.tint > 0))
            return;
        this._dimLook = null;
        for (const state of this._dimStates.values())
            state.apply(state.level);
    }

    // Blur, on its own effect (Shell.BlurEffect) only while dim-blur is set.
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

    // Blur behind: Shell.BlurEffect can't blur what is behind an actor
    // from inside the dim effect's offscreen, so an empty actor right under
    // the window, the size of its frame, blurs it (BACKGROUND mode). Only
    // while the window is see-through; it fades in and out with the level.
    _setBackgroundBlur(actor, state, level) {
        const {transparency, backgroundBlur} = this.dimLook;
        const want = backgroundBlur > 0 && transparency > 0 && !!actor.get_parent();
        if (want && !state.behind) {
            const window = actor.meta_window;
            const effect = new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND});
            const behind = new Clutter.Actor({name: BACKGROUND_BLUR_NAME, reactive: false});
            behind.add_effect(effect);
            const place = () => {
                const r = window.get_frame_rect();
                behind.set_position(r.x, r.y);
                behind.set_size(r.width, r.height);
                const square = window.is_fullscreen() || window.get_maximize_flags() !== 0;
                effect.corner_radius = square ? 0 : WINDOW_CORNER_RADIUS * this._scale;
            };
            const restack = () => {
                if (behind.get_parent() === actor.get_parent())
                    actor.get_parent().set_child_below_sibling(behind, actor);
            };
            actor.get_parent().insert_child_below(behind, actor);
            actor.bind_property('visible', behind, 'visible', GObject.BindingFlags.SYNC_CREATE);
            window.connectObject(
                'position-changed', place,
                'size-changed', place, behind);
            global.display.connectObject('restacked', restack, behind);
            place();
            state.behind = behind;
        } else if (!want && state.behind) {
            state.behind.destroy();
            state.behind = null;
        }
        if (state.behind) {
            state.behind.get_effects()[0].radius = Math.round(backgroundBlur * this._scale);
            state.behind.opacity = Math.round(255 * level);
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
        state.behind?.destroy();
        state.behind = null;
    }

    // The level is animated by hand with a timeline (the effect's uniforms
    // aren't properties; see also mutter-and-shell-pitfalls.md on
    // BrightnessContrastEffect).
    _setDimmed(actor, dimmed) {
        let state = this._dimStates.get(actor);
        if (!state) {
            if (!dimmed)
                return;
            const effect = new DimEffect({name: DIM_EFFECT_NAME});
            actor.add_effect(effect);
            state = {effect, blur: null, behind: null, level: 0, timeline: null};
            state.apply = level => {
                const {darkness, transparency, tint, tintColor} = this.dimLook;
                state.level = level;
                state.effect.setDim({
                    darkness: level * darkness,
                    fade: level * transparency,
                    tint: level * tint,
                    tintColor,
                });
                this._setBlur(actor, state, level);
                this._setBackgroundBlur(actor, state, level);
            };
            this._dimStates.set(actor, state);
            actor.connectObject('destroy', () => {
                state.timeline?.stop();
                state.behind?.destroy();
                state.behind = null;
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
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        DynamicColors.getManager()?.disconnectObject(this);
    }
}
