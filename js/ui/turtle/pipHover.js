// turtle-shell: what a picture-in-picture window does with the pointer over
// it (pip.js, the `hover-action` setting, Turtle Settings → Windows →
// Picture-in-Picture → On Hover). 'stay': nothing (then this isn't there).
//
//  - 'dodge': it slides off the screen and in again at the other side
//    (pipSnap.js dodge(), whether it snaps or not).
//  - 'ghost': it turns see-through.
//  - Either way the pointer goes to what is underneath: hovering, clicks,
//    scrolling and drops. All the time, not only once the pointer is over it:
//    its app would hear of the pointer first, and show its controls.
//  - Holding Super with the pointer over it, it stays put, solid, and takes
//    clicks, so it can be moved, resized, closed... Mutter would move a
//    window Super+clicked; this one's app gets the click instead
//    (shell-background-click.c). Super+right-click still opens the window
//    menu. Used that way, it is left alone until the pointer leaves it.
//    Letting go of Super after that doesn't open the overview (after a
//    short tap it still does).
//  - Tucked away at the side of the screen (pipSnap.js) it does neither, and
//    brought back it is left alone until the pointer leaves it.
//
// Clicks go through a window whose surfaces aren't reactive (ClickThrough):
// Clutter picks what is underneath, for Wayland and X11 windows alike. So do
// touches, which have no Super to hold; a full screen one takes everything.
//
// Shell event handlers never see the pointer over a window, nor Super: the
// cursor tracker tells when the pointer moves, the keymap when Super goes
// down, and while the pointer is over a PiP both are polled. Super+click
// means the PiP from the first moment: a press that still went to the window
// underneath would have mutter move that one.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';

// A see-through PiP, of 255.
export const GHOST_OPACITY = 64;
const FADE_TIME = 150; // ms

// How often Super and the buttons are checked, the pointer over a PiP.
const POLL_MS = 30;
// Super held for less is a tap: it opens the overview.
const TAP_MS = 300;
// Letting go of Super can be noticed before the overview asks about it.
const RELEASE_GRACE_MS = 200;

const SUPER_MASK = Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK;
const BUTTONS_MASK = Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;

const nowMs = () => GLib.get_monotonic_time() / 1000;

// Keeps every surface of a window from being picked. Mutter makes surfaces
// reactive again as the app updates them (subsurfaces, which browsers draw
// their videos in) and adds new ones.
class ClickThrough {
    constructor(actor) {
        // The actors that would be reactive.
        this._held = new Set();
        this._watched = new Set();
        this._watch(actor);
    }

    _watch(actor) {
        if (this._watched.has(actor))
            return;
        this._watched.add(actor);
        actor.connectObject(
            'notify::reactive', () => this._hold(actor),
            'child-added', (_actor, child) => this._watch(child),
            'destroy', () => {
                this._watched.delete(actor);
                this._held.delete(actor);
            },
            this);
        this._hold(actor);
        for (const child of actor.get_children())
            this._watch(child);
    }

    _hold(actor) {
        if (!actor.reactive)
            return;
        this._held.add(actor);
        actor.reactive = false;
    }

    // restore: false for a window that is going away.
    destroy({restore = true} = {}) {
        for (const actor of this._watched)
            actor.disconnectObject(this);
        if (restore) {
            for (const actor of this._held)
                actor.reactive = true;
        }
        this._watched.clear();
        this._held.clear();
    }
}

export class PipHover {
    /**
     * @param {object} manager - the PipManager
     * @param {string} mode - 'dodge' or 'ghost'
     */
    constructor(manager, mode) {
        this._manager = manager;
        this._mode = mode;
        // window -> {
        //   held: Super holds it in place,
        //   used: clicked while held: left alone until the pointer leaves,
        //   ghost: it is see-through,
        //   through: ?ClickThrough,
        // }
        this._states = new Map();
        this._pollId = 0;
        this._heldSince = 0;
        this._heldUntil = 0;
        this._usedSuper = false;

        this._tracker = global.backend.get_cursor_tracker();
        this._tracker.connectObject('position-invalidated', () => this.sync(), this);
        this._keymap = global.stage.context.get_backend().get_default_seat().get_keymap();
        this._keymap.connectObject('state-changed', () => this.sync(), this);
        Main.overview.connectObject('hidden', () => this.sync(), this);
        global.display.connectObject('grab-op-end', () => this.sync(), this);
        Shell.util_set_modified_click_handler(() => this._takeClick());
        this.sync();
    }

    /** @returns {string} 'dodge' or 'ghost' */
    get mode() {
        return this._mode;
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether Super holds the window in place
     */
    holds(window) {
        return !!this._states.get(window)?.held;
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window is see-through
     */
    ghosts(window) {
        return !!this._states.get(window)?.ghost;
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the pointer goes to what is underneath it
     */
    letsThrough(window) {
        return !!this._states.get(window)?.through;
    }

    /**
     * @returns {boolean} whether Super, just let go of, was held for a PiP
     *   and not to open the overview
     */
    usedSuper() {
        if (this._heldSince)
            return nowMs() - this._heldSince > TAP_MS;
        return this._usedSuper && nowMs() - this._heldUntil < RELEASE_GRACE_MS;
    }

    /**
     * Leaves the window alone until the pointer leaves it.
     *
     * @param {Meta.Window} window
     */
    use(window) {
        const state = this._states.get(window);
        if (!state)
            return;
        state.used = true;
        this.sync();
    }

    // A press with Super held: whether a PiP's app gets it, instead of mutter
    // moving the window. Super may be noticed only now, with the press on its
    // way to the window underneath; sync() has the pointer on the PiP then.
    _takeClick() {
        this.sync();
        const window = this._windowOf(this._pick());
        if (!this.holds(window))
            return false;
        // As mutter does for any press on a window. Not only for the keys: if
        // the app has it resized from this press and it isn't focused yet,
        // mutter gives its size to the window that loses the focus
        // (is_drag_resizing_window() in meta-window-wayland.c).
        window.focus(global.get_current_time());
        return true;
    }

    // What a click would go to now.
    _pick() {
        const [x, y] = global.get_pointer();
        return global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    }

    _windowOf(actor) {
        while (actor && !(actor instanceof Meta.WindowActor))
            actor = actor.get_parent();
        return actor?.meta_window ?? null;
    }

    // --- the pointer --------------------------------------------------------

    _floats(window) {
        return !window.is_fullscreen() && !window.is_maximized();
    }

    _isOver(window, px, py) {
        // Over the overview it is its copy that counts.
        if (Main.overview.visible)
            return !!this._manager.overviewLayer?.isHovered(window);
        if (window.minimized || !this._floats(window) || !this._manager.isShown(window) ||
            this._manager.snap?.isTucked(window))
            return false;
        const r = window.get_frame_rect();
        return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
    }

    /** Checks what the pointer is over and whether Super is held. */
    sync() {
        const windows = this._manager.windows;
        if (windows.length === 0) {
            this._stopPoll();
            this._syncHeld();
            return;
        }
        const [px, py, mods] = global.get_pointer();
        let watch = false;
        for (const window of windows) {
            if (!window.get_compositor_private())
                continue;
            let state = this._states.get(window);
            if (!state) {
                state = {held: false, used: false, ghost: false, through: null};
                this._states.set(window, state);
            }
            this._syncWindow(window, state, px, py, mods);
            watch ||= state.over;
        }
        this._syncHeld();
        // Super was used on one and is still down: until it is let go,
        // wherever the pointer is then.
        if (!this._heldSince && (mods & SUPER_MASK) && this.usedSuper()) {
            this._heldUntil = nowMs();
            watch = true;
        }
        if (watch)
            this._startPoll();
        else
            this._stopPoll();
    }

    _syncWindow(window, state, px, py, mods) {
        const pressed = !!(mods & BUTTONS_MASK);
        // (A press that began on it goes on wherever the pointer goes.)
        const over = this._isOver(window, px, py) || (state.held && pressed);
        state.over = over;
        state.held = over && !Main.overview.visible &&
            (!!(mods & SUPER_MASK) || (state.held && pressed));
        state.used = over && (state.used || (state.held && pressed));
        const free = !state.held && !state.used;
        this._setThrough(window, state, free && this._floats(window));

        if (this._mode === 'ghost')
            this._setGhost(window, state, over && free);
        else if (over && free && !Main.overview.visible && Main.modalCount === 0)
            this._manager.snap?.dodge(window, px, py);
    }

    _startPoll() {
        if (this._pollId)
            return;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
            this.sync();
            return this._pollId ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
    }

    _stopPoll() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
    }

    // How long Super has been held for a PiP.
    _syncHeld() {
        const held = [...this._states.values()].some(s => s.held);
        if (held && !this._heldSince) {
            this._heldSince = nowMs();
        } else if (!held && this._heldSince) {
            this._heldUntil = nowMs();
            this._usedSuper = this._heldUntil - this._heldSince > TAP_MS;
            this._heldSince = 0;
        }
    }

    // --- what it does -------------------------------------------------------

    _setGhost(window, state, ghost) {
        const actor = window.get_compositor_private();
        const opacity = ghost ? GHOST_OPACITY : 255;
        // (Again if something else, like its opening animation, changed it.)
        if (state.ghost === ghost && (!ghost || actor.opacity === opacity ||
            actor.get_transition('opacity')))
            return;
        state.ghost = ghost;
        actor.ease({
            opacity,
            duration: FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _setThrough(window, state, through) {
        if (through === !!state.through)
            return;
        if (through) {
            state.through = new ClickThrough(window.get_compositor_private());
        } else {
            const under = this._pick();
            state.through.destroy();
            state.through = null;
            // The relayout is a frame away, too late for a click right after
            // Super. Clutter looks again at once when what the pointer is on
            // stops being reactive.
            if (state.held && under.has_pointer && under !== global.stage &&
                this._windowOf(this._pick()) === window) {
                under.reactive = false;
                under.reactive = true;
            }
        }
        this._repick(window);
    }

    // The pointer is over something else now, without moving: Clutter looks
    // again after any relayout.
    _repick(window) {
        window.get_compositor_private()?.queue_relayout();
    }

    /**
     * Forgets a window, as it was.
     *
     * @param {Meta.Window} window
     * @param {object} [params]
     * @param {boolean} [params.gone] - it is closed: leave it as it is
     */
    remove(window, {gone = false} = {}) {
        const state = this._states.get(window);
        if (!state)
            return;
        this._states.delete(window);
        state.through?.destroy({restore: !gone});
        if (!gone)
            this._repick(window);
        const actor = window.get_compositor_private();
        if (!gone && state.ghost && actor) {
            actor.remove_transition('opacity');
            actor.opacity = 255;
        }
        this._syncHeld();
    }

    destroy() {
        this._stopPoll();
        Shell.util_set_modified_click_handler(null);
        this._tracker.disconnectObject(this);
        this._keymap.disconnectObject(this);
        Main.overview.disconnectObject(this);
        global.display.disconnectObject(this);
        for (const window of [...this._states.keys()])
            this.remove(window);
    }
}
