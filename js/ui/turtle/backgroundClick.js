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
// - `drag-without-bringing-forward` (Drag From Background): a left
//   press on a window that isn't focused doesn't focus or raise it yet; it
//   comes forward on the release, or as soon as it is clear the press
//   doesn't drag a file out (about a quarter second past the drag threshold
//   without a file drag, or when Mutter starts moving the window). A file
//   dragged out of a window behind others leaves it there. Independent of
//   `background-click`; with Bring Forward too, a held click brings its
//   window forward on the release instead of the press.
//
// A click on a waiting window's title bar buttons (close, minimize,
// maximize) always goes in, as on macOS: one click closes a dimmed window.
// Apps draw those buttons themselves, so the shell can't see them; it takes
// the corner(s) of the window where `button-layout`
// (org.gnome.desktop.wm.preferences) puts them, a title bar tall (Mutter's
// own frame) or a header bar tall, about a button wide per button. While
// the pointer rests there (HOVER_DELAY) a dimmed window undims, so the
// buttons and their hover look are easy to see; it dims again as the
// pointer leaves.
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
const LOOK_KEYS = [KEY_STYLE, KEY_DARKNESS, KEY_TONE, KEY_OPACITY, KEY_BLUR];
const KEYS = [KEY_MODE, KEY_DIM, KEY_DRAG, ...LOOK_KEYS];
const WM_SCHEMA = 'org.gnome.desktop.wm.preferences';
const KEY_BUTTON_LAYOUT = 'button-layout';

// The title bar buttons apps draw (GTK, libadwaita, Mutter's frames).
const CONTROL_BUTTONS = ['minimize', 'maximize', 'close'];
// Where they are when the app draws its own title bar: a header bar this
// tall at the top of the window, with each button about this wide plus some
// space at the window's edge (libadwaita: a 47 px header bar with 6 px
// padding and 34 px buttons 3 px apart; GTK 3, Firefox and Chromium are
// close). A click on what is next to them just goes in too.
const CONTROLS_HEIGHT = 48;
const CONTROLS_BUTTON_WIDTH = 40;
const CONTROLS_EDGE = 8;
// How long the pointer rests on a dimmed window's buttons before it undims
// (so passing over a title bar doesn't flash it).
const HOVER_DELAY = 80;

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
        // Windows kept undimmed (keepUndimmed()).
        this._undimmed = new Set();
        // The dimmed window whose title bar buttons the pointer is on (kept
        // undimmed meanwhile), and the one it is waiting HOVER_DELAY for.
        this._hoverWindow = null;
        this._hoverPending = null;
        this._hoverTimeoutId = 0;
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
        this._wmSettings.connectObject(
            'changed::focus-mode', () => this._queueDimUpdate(),
            `changed::${KEY_BUTTON_LAYOUT}`, () => (this._controls = null), this);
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
        const [x, y] = global.get_pointer();
        if (this.isOnWindowControls(window, x, y))
            return false;
        return this._isWaiting(window, shown);
    }

    // How many title bar buttons button-layout puts in the window's left and
    // right corners (swapped for right-to-left text, as GTK does).
    get _controlCounts() {
        if (!this._controls) {
            const sides = this._wmSettings.get_string(KEY_BUTTON_LAYOUT).split(':');
            const count = side => (side ?? '').split(',')
                .filter(b => CONTROL_BUTTONS.includes(b.trim())).length;
            this._controls = [count(sides[0]), count(sides[1])];
            if (Clutter.get_default_text_direction() === Clutter.TextDirection.RTL)
                this._controls.reverse();
        }
        return this._controls;
    }

    /**
     * Whether (x, y) is on `window`'s title bar buttons, where a click
     * always goes in. Apps draw their own, so this is the corner of the
     * window that button-layout puts them in: as tall as Mutter's title bar
     * when it draws one, else as a header bar.
     *
     * @param {Meta.Window} window
     * @param {number} x - stage coordinates
     * @param {number} y
     * @returns {boolean}
     */
    isOnWindowControls(window, x, y) {
        if (window.is_fullscreen())
            return false;
        const [left, right] = this._controlCounts;
        if (!left && !right)
            return false;

        const frame = window.get_frame_rect();
        const client = window.frame_rect_to_client_rect(frame);
        const height = client.y > frame.y ? client.y - frame.y : CONTROLS_HEIGHT;
        if (y < frame.y || y >= frame.y + height)
            return false;

        const width = n => n > 0 ? CONTROLS_EDGE + n * CONTROLS_BUTTON_WIDTH : 0;
        return (x >= frame.x && x < frame.x + width(left)) ||
            (x < frame.x + frame.width && x >= frame.x + frame.width - width(right));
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
    _isWaiting(window, shown, isFocused = hasFocus) {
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
            global.backend.get_cursor_tracker().disconnectObject(this);
            this._setHoverWindow(null);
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
        // Undim a window while the pointer is on its title bar buttons.
        global.backend.get_cursor_tracker().connectObject(
            'position-invalidated', () => this._syncHover(), this);
    }

    // The window the pointer is on: the topmost shown one there.
    _windowAt(x, y) {
        const shown = global.display.list_all_windows().filter(isShown);
        return global.display.sort_windows_by_stacking(shown).reverse().find(w => {
            const r = w.get_frame_rect();
            return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
        }) ?? null;
    }

    _syncHover() {
        if (this._dimmed.size === 0 && !this._hoverWindow && !this._hoverPending)
            return;
        const [x, y] = global.get_pointer();
        let hovered = null;
        if (!Main.overview.visible) {
            const window = this._windowAt(x, y);
            const dimmed = window && (window === this._hoverWindow ||
                this._dimmed.has(window.get_compositor_private()));
            if (dimmed && this.isOnWindowControls(window, x, y))
                hovered = window;
        }

        if (hovered === this._hoverWindow) {
            this._cancelHoverDelay();
            return;
        }
        if (!hovered) {
            this._setHoverWindow(null);
            return;
        }
        if (hovered === this._hoverPending)
            return;
        this._cancelHoverDelay();
        this._hoverPending = hovered;
        this._hoverTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_DELAY, () => {
            this._hoverTimeoutId = 0;
            this._hoverPending = null;
            this._setHoverWindow(hovered);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHoverDelay() {
        if (this._hoverTimeoutId)
            GLib.source_remove(this._hoverTimeoutId);
        this._hoverTimeoutId = 0;
        this._hoverPending = null;
    }

    _setHoverWindow(window) {
        this._cancelHoverDelay();
        if (window === this._hoverWindow)
            return;
        this._hoverWindow?.disconnectObject(this._hoverWatch);
        this._hoverWindow = window;
        // (Its own object: the window's other signals are connected with
        // `this` and dropped on their own.)
        this._hoverWatch ??= {};
        window?.connectObject('unmanaged', () => this._setHoverWindow(null), this._hoverWatch);
        this._queueDimUpdate();
    }

    /** @returns {Meta.Window|null} the dimmed window kept undimmed because
     *   the pointer is on its title bar buttons */
    get hoveredControlsWindow() {
        return this._hoverWindow;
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
        this._updateDim([
            ...shown.filter(w => this._isWaiting(w, shown)),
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
            for (const window of windows) {
                if (this._isWaiting(window, onScreen, w => w === focused))
                    waiting.push(window);
            }
        }
        return waiting;
    }

    _updateDim(waiting) {
        const want = new Set();
        for (const window of waiting) {
            if (this._undimmed.has(window) || window === this._hoverWindow)
                continue;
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
    // aren't properties; see also mutter-and-shell-pitfalls.md on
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
        this._cancelHoverDelay();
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
