// turtle-shell: shows the keys of a shortcut on screen ("Super + Space"),
// for screen recordings only (the README clips, docs/media/scripts).
//
// Off unless the shell starts with TURTLE_SHOW_SHORTCUTS=1: main.js then
// creates the one KeyDisplay; otherwise nothing is created, connected or
// drawn. It doesn't watch the keyboard: Mutter handles the shell's
// keybindings (Super+Space, Super+A…) before a shell event filter would see
// them, so whoever presses the keys calls show() (the media recorder does it
// for each shortcut it types).
//
// The keys appear as keycaps in a blurred pill at the bottom-left of the
// primary monitor, clear of Spotlight (centered), the dock (bottom center)
// and quick settings (top right). The fade and slide are eases (scaled by
// St.Settings.slow_down_factor like every shell animation); the time the
// pill stays is a timeout, scaled by hand so it reads the same in a
// slowed-down recording.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from '../main.js';
import * as Blur from './blur.js';

const HOLD_MS = 1100; // how long the keys stay, once faded in
const FADE_IN_MS = 180;
const FADE_OUT_MS = 260;
const SLIDE_PX = 14;
const MARGIN_PX = 24; // from the primary monitor's left and bottom edges

const KEY_LABELS = {
    [Clutter.KEY_Super_L]: 'Super',
    [Clutter.KEY_Super_R]: 'Super',
    [Clutter.KEY_Control_L]: 'Ctrl',
    [Clutter.KEY_Control_R]: 'Ctrl',
    [Clutter.KEY_Alt_L]: 'Alt',
    [Clutter.KEY_Alt_R]: 'Alt',
    [Clutter.KEY_Shift_L]: 'Shift',
    [Clutter.KEY_Shift_R]: 'Shift',
    [Clutter.KEY_space]: 'Space',
    [Clutter.KEY_Tab]: 'Tab',
    [Clutter.KEY_Return]: 'Enter',
    [Clutter.KEY_Escape]: 'Esc',
    [Clutter.KEY_BackSpace]: 'Backspace',
    [Clutter.KEY_Delete]: 'Delete',
    [Clutter.KEY_Left]: '←',
    [Clutter.KEY_Right]: '→',
    [Clutter.KEY_Up]: '↑',
    [Clutter.KEY_Down]: '↓',
};

const MODIFIERS = new Set([
    Clutter.KEY_Super_L, Clutter.KEY_Super_R, Clutter.KEY_Control_L, Clutter.KEY_Control_R,
    Clutter.KEY_Alt_L, Clutter.KEY_Alt_R, Clutter.KEY_Shift_L, Clutter.KEY_Shift_R,
]);

/** @returns {boolean} whether the shell was started to show shortcuts */
export function isEnabled() {
    return GLib.getenv('TURTLE_SHOW_SHORTCUTS') === '1';
}

/**
 * @param {number} keyval
 * @returns {string} the keycap text for a key
 */
export function keyLabel(keyval) {
    if (keyval in KEY_LABELS)
        return KEY_LABELS[keyval];
    const ch = String.fromCodePoint(Clutter.keysym_to_unicode(keyval) || 0x3f);
    return ch.toUpperCase();
}

/**
 * @param {number[]} keyvals - keys pressed together
 * @returns {boolean} whether they are a shortcut (a modifier and a key)
 */
export function isShortcut(keyvals) {
    return keyvals.some(k => MODIFIERS.has(k)) && keyvals.some(k => !MODIFIERS.has(k));
}

export class KeyDisplay {
    constructor() {
        this._hideId = 0;
        this._pill = new St.BoxLayout({
            style_class: 'turtle-key-display',
            reactive: false,
            opacity: 0,
            visible: false,
        });
        Blur.track(this._pill, Blur.Group.POPUPS);
        Main.layoutManager.uiGroup.add_child(this._pill);
    }

    /**
     * Shows keys pressed together, e.g. [KEY_Super_L, KEY_space].
     *
     * @param {number[]} keyvals
     */
    showKeyvals(keyvals) {
        this.show(keyvals.map(keyLabel));
    }

    /**
     * Shows keycaps with these labels, e.g. ['Super', 'Space'].
     *
     * @param {string[]} labels
     */
    show(labels) {
        this._pill.destroy_all_children();
        labels.forEach((label, i) => {
            if (i > 0) {
                this._pill.add_child(new St.Label({
                    style_class: 'turtle-key-display-plus',
                    text: '+',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
            this._pill.add_child(new St.Label({
                style_class: 'turtle-key-display-key',
                text: label,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        });

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const wasShown = this._pill.visible && this._pill.opacity > 0;
        this._pill.remove_all_transitions();
        // Shown before it's measured: a hidden actor has no style yet.
        this._pill.show();
        const [, height] = this._pill.get_preferred_height(-1);
        this._pill.set_position(monitor.x + MARGIN_PX,
            monitor.y + monitor.height - MARGIN_PX - Math.round(height));
        Main.layoutManager.uiGroup.set_child_above_sibling(this._pill, null);
        if (!wasShown) {
            this._pill.opacity = 0;
            this._pill.translation_y = SLIDE_PX;
        }
        this._pill.ease({
            opacity: 255,
            translation_y: 0,
            duration: FADE_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });

        this._clearHide();
        const slow = St.Settings.get().slow_down_factor || 1;
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            Math.round((FADE_IN_MS + HOLD_MS) * slow), () => {
                this._hideId = 0;
                this._pill.ease({
                    opacity: 0,
                    translation_y: SLIDE_PX / 2,
                    duration: FADE_OUT_MS,
                    mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                    onStopped: finished => {
                        if (finished)
                            this._pill.hide();
                    },
                });
                return GLib.SOURCE_REMOVE;
            });
    }

    _clearHide() {
        if (this._hideId) {
            GLib.source_remove(this._hideId);
            this._hideId = 0;
        }
    }

    destroy() {
        this._clearHide();
        this._pill.destroy();
    }
}
