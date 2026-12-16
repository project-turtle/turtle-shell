// turtle-shell: Raise on Hover (Bring Forward While Dragging). Settings →
// Windows → Dragging Files; keys in org.gnome.shell.turtle:
//
// - `bring-forward-while-dragging` (on by default): while a file is dragged
//   (any Wayland drag-and-drop), holding it over a window for a moment
//   brings that window to the front for now: it is **lifted**. Holding it
//   over another window puts the lifted one back exactly where it was in
//   the stack and lifts the new one. Moving over the dock, the top bar or
//   other shell chrome puts it back at once (the way out from behind a
//   lifted window that covers the screen), and so does cancelling the drag.
//   The window the file is dropped on comes to the front and gets the focus.
// - `bring-forward-while-dragging-delay`: how long to hold it there, in ms
//   (development setting).
//
// Mutter tells the shell about every Wayland drag through MetaDnd
// (dnd-enter, dnd-position-change, dnd-leave; it emits them for every drag,
// not only during a shell grab). Raising a window under a still pointer
// restacks the window actors, which makes Clutter pick the pointer again on
// the next frame, so the drag's target follows the lifted window without
// the pointer moving. Mutter has no "put it back below that window" call:
// a lifted window goes back by raising, in their old order, the windows
// that were above it.
//
// Whether a drag ended in a drop or was cancelled (Escape, or the source
// giving up) isn't public; libshell's click hook knows the last input event
// that went through Mutter's event filter, which during a drag is the one
// Mutter's input grab handles right after (a button release for a drop).
// A drop on a window that refuses it still brings that window forward.
//
// Window drags that use drag-and-drop (a browser tab torn out into its own
// window, xdg-toplevel-drag) move a window along with the pointer; the first
// time a window under the pointer was created during the drag, or moved
// since it was first seen, nothing more is lifted for that drag.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY_ENABLED = 'bring-forward-while-dragging';
const KEY_DELAY = 'bring-forward-while-dragging-delay';
const KEYS = [KEY_ENABLED, KEY_DELAY];

// Windows that can be lifted and dropped on.
const LIFTED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

// What is under the pointer: a window, nothing (the desktop) or chrome.
const CHROME = Symbol('chrome');

/** @returns {boolean} whether the settings schema has the keys */
export function isAvailable() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return KEYS.every(k => !!schema?.has_key(k));
}

function sameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export class DragHover {
    constructor() {
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._enabled = false;
        this._drag = null;
        this._finishId = 0;
        this._pendingFinish = null;

        this._settings.connectObject('changed', (_s, key) => {
            if (KEYS.includes(key))
                this._sync();
        }, this);

        const dnd = global.backend.get_dnd();
        dnd.connectObject(
            'dnd-enter', () => this._begin(),
            'dnd-position-change', (_d, x, y) => this._move(x, y),
            'dnd-leave', () => this._end(), this);

        this._sync();
    }

    /** @returns {boolean} whether Bring Forward While Dragging is on */
    get enabled() {
        return this._enabled;
    }

    /** @returns {Meta.Window|null} the window lifted for the drag now */
    get liftedWindow() {
        return this._drag?.lifted ?? null;
    }

    /** @returns {boolean} whether a drag is being followed */
    get dragging() {
        return !!this._drag;
    }

    _sync() {
        this._enabled = this._settings.get_boolean(KEY_ENABLED);
        this._delay = this._settings.get_int(KEY_DELAY);
        if (!this._enabled && this._drag)
            this._stop(this._drag);
    }

    _begin() {
        if (!this._enabled)
            return;
        if (this._drag)
            this._stop(this._drag);

        // Windows made during the drag, and where each window was when the
        // drag first went over it.
        const drag = {
            hover: null,
            hoverId: 0,
            lifted: null,
            above: [],
            born: new Set(),
            seen: new Map(),
            disabled: false,
        };
        this._drag = drag;
        global.display.connectObject('window-created',
            (_d, window) => drag.born.add(window), this);
    }

    _move(x, y) {
        const drag = this._drag;
        if (!drag || drag.disabled)
            return;

        // The overview or Spotlight is open: leave things alone.
        if (Main.overview.visible || Main.modalCount > 0) {
            this._setHover(drag, null);
            return;
        }

        const target = this._targetAt(x, y);
        if (target === CHROME) {
            this._setHover(drag, null);
            this._putBack(drag);
            return;
        }
        if (target && this._movesWithDrag(drag, target)) {
            // A window drag: stop lifting for this drag.
            drag.disabled = true;
            this._setHover(drag, null);
            this._putBack(drag);
            return;
        }
        this._setHover(drag, target);
    }

    _movesWithDrag(drag, window) {
        if (drag.born.has(window))
            return true;
        const rect = window.get_frame_rect();
        const seen = drag.seen.get(window);
        if (!seen) {
            drag.seen.set(window, rect);
            return false;
        }
        return !sameRect(seen, rect);
    }

    /**
     * @param {number} x
     * @param {number} y
     * @returns {Meta.Window|symbol|null} the window that can be lifted or
     *   dropped on at (x, y), CHROME for the dock, top bar and other shell
     *   chrome (and its helper windows), or null for the desktop and
     *   windows that are never lifted
     */
    _targetAt(x, y) {
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        if (!actor || actor === global.stage)
            return null;

        for (let a = actor; a; a = a.get_parent()) {
            if (!(a instanceof Meta.WindowActor))
                continue;
            const window = a.meta_window;
            if (!window)
                return null;
            if (window._turtleUnmanaged)
                return CHROME;
            if (window.is_override_redirect() ||
                !LIFTED_TYPES.includes(window.get_window_type()) ||
                Main.pip?.isPip(window))
                return null;
            return window;
        }

        // The desktop background lives in the window group; the dock, top
        // bar and workspace pills are chrome.
        return global.window_group.contains(actor) ? null : CHROME;
    }

    _setHover(drag, window) {
        if (window === drag.hover)
            return;
        if (drag.hoverId)
            GLib.source_remove(drag.hoverId);
        drag.hoverId = 0;
        drag.hover = window;
        if (!window || window === drag.lifted)
            return;

        drag.hoverId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._delay, () => {
            drag.hoverId = 0;
            if (this._drag === drag && drag.hover === window)
                this._lift(drag, window);
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(drag.hoverId, '[gnome-shell] turtle drag hover');
    }

    _isManaged(window) {
        return !!window.get_compositor_private() &&
            global.display.list_all_windows().includes(window);
    }

    _lift(drag, window) {
        this._putBack(drag);
        if (!this._isManaged(window))
            return;

        const stack = global.display.sort_windows_by_stacking(
            global.display.list_all_windows().filter(w => !w.is_override_redirect()));
        const index = stack.indexOf(window);
        if (index < 0 || index === stack.length - 1)
            return;

        drag.lifted = window;
        drag.above = stack.slice(index + 1);
        window.raise();
    }

    // Puts the lifted window back: the windows that were above it go back
    // above it, in their old order.
    _putBack(drag) {
        const {lifted, above} = drag;
        drag.lifted = null;
        drag.above = [];
        if (!lifted)
            return;
        for (const window of above) {
            if (this._isManaged(window))
                window.raise();
        }
    }

    _end() {
        const drag = this._drag;
        if (!drag)
            return;

        // Mutter is in the middle of ending the drag (the drop was just
        // sent): note what happened, act once it is done.
        const dropped = this._wasDrop();
        const time = global.get_current_time();
        const [x, y] = global.get_pointer();
        const target = dropped && !drag.disabled &&
            !Main.overview.visible && Main.modalCount === 0
            ? this._targetAt(x, y) : null;

        this._stop(drag, false);
        this._flushFinish();
        const finish = () => this._finish(drag, target instanceof Meta.Window ? target : null, time);
        this._pendingFinish = finish;
        this._finishId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this._finishId = 0;
            this._pendingFinish = null;
            finish();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._finishId, '[gnome-shell] turtle drag hover drop');
    }

    // Runs a drop's pending finish now (another drag ended before it ran).
    _flushFinish() {
        const finish = this._pendingFinish;
        if (this._finishId)
            GLib.source_remove(this._finishId);
        this._finishId = 0;
        this._pendingFinish = null;
        finish?.();
    }

    _wasDrop() {
        if (Shell.util_get_background_click_hook_state() === 'active')
            return Shell.util_get_hooked_event_type() === Clutter.EventType.BUTTON_RELEASE;
        // Without the hook: the button is up after a drop, still down after
        // Escape.
        const [, , mods] = global.get_pointer();
        return !(mods & Clutter.ModifierType.BUTTON1_MASK);
    }

    _finish(drag, target, time) {
        if (target && this._isManaged(target)) {
            if (drag.lifted !== target)
                this._putBack(drag);
            target.activate(time);
        } else {
            this._putBack(drag);
        }
    }

    // Stops following `drag`; putBack: also put its lifted window back.
    _stop(drag, putBack = true) {
        if (drag.hoverId)
            GLib.source_remove(drag.hoverId);
        drag.hoverId = 0;
        if (putBack)
            this._putBack(drag);
        if (this._drag === drag) {
            this._drag = null;
            global.display.disconnectObject(this);
        }
    }

    destroy() {
        if (this._finishId)
            GLib.source_remove(this._finishId);
        this._finishId = 0;
        this._pendingFinish = null;
        if (this._drag)
            this._stop(this._drag);
        global.backend.get_dnd().disconnectObject(this);
        this._settings.disconnectObject(this);
    }
}
