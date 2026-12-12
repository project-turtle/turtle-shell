// turtle-shell: clicking a background window only brings it to the front
// (macOS style), per the `background-window-click` key:
//
// - 'click-through' (default): stock behavior, the click focuses the window
//   and goes into it.
// - 'focus-first': the first left click on a window that isn't focused only
//   activates it; the next one goes in.
// - 'focus-first-if-covered': the same, but only while another window
//   overlaps it, so side-by-side (tiled) windows still click through.
//
// The mechanics live in src/shell-background-click.c: clicks on app windows
// never reach shell event filters, so libshell wraps Mutter's own filter.
// For every plain left press on a window (no Super, no other button down,
// no shell grab, no pen) it asks wantsFirstClick() below; on yes it activates
// the window and keeps the click from the app. Press-and-drag still reaches
// the app (the press is replayed once the pointer moves past the drag
// threshold), and scrolling, hovering, right/middle clicks and drops are
// never touched. In 'click-through' no handler is set, so the hook only
// forwards events.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY = 'background-window-click';
const WM_SCHEMA = 'org.gnome.desktop.wm.preferences';

export const Mode = {
    CLICK_THROUGH: 'click-through',
    FOCUS_FIRST: 'focus-first',
    FOCUS_FIRST_IF_COVERED: 'focus-first-if-covered',
};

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

/** @returns {boolean} whether the settings schema has the key */
export function isAvailable() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return !!schema?.has_key(KEY);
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
        this._handlerSet = false;

        const state = Shell.util_get_background_click_hook_state();
        if (state !== 'active')
            console.log(`turtle-background-click: hook ${state}; clicks always go through`);

        this._settings.connectObject(`changed::${KEY}`, () => this._sync(), this);
        this._sync();
    }

    /** @returns {string} the current mode (a Mode value) */
    get mode() {
        return this._mode;
    }

    _sync() {
        this._mode = this._settings.get_string(KEY);
        const want = this._mode === Mode.FOCUS_FIRST ||
            this._mode === Mode.FOCUS_FIRST_IF_COVERED;
        if (want === this._handlerSet)
            return;

        this._handlerSet = want;
        Shell.util_set_background_click_handler(
            want ? window => this._wantsFirstClick(window) : null);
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
        if (this._mode !== Mode.FOCUS_FIRST && this._mode !== Mode.FOCUS_FIRST_IF_COVERED)
            return false;
        if (window === global.display.focus_window || window.has_focus())
            return false;
        if (!CLICKED_TYPES.includes(window.get_window_type()) ||
            window._turtleUnmanaged || Main.pip?.isPip(window))
            return false;
        // With focus following the pointer the window is focused already.
        if (this._wmSettings.get_enum('focus-mode') !== 0 /* click */)
            return false;

        const shown = global.display.list_all_windows().filter(isShown);
        if (shown.some(w => MENU_TYPES.includes(w.get_window_type())))
            return false;

        if (this._mode === Mode.FOCUS_FIRST_IF_COVERED)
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

    destroy() {
        if (this._handlerSet)
            Shell.util_set_background_click_handler(null);
        this._handlerSet = false;
        this._settings.disconnectObject(this);
    }
}
