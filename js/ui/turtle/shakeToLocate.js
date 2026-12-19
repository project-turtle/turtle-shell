// turtle-shell: shake the pointer to enlarge it (macOS "shake to locate").
//
// Detection: the cursor tracker's `position-invalidated` (every pointer
// motion, also over app windows) samples directly at most once per
// SAMPLE_INTERVAL_US while idle — without scheduling a BEFORE_REDRAW later,
// so Mutter can keep using the hardware cursor plane without waking the
// compositor. Once a shake starts the effect, a BEFORE_REDRAW later drives
// the arrow animation every frame until it ends. Each sample feeds a small
// state machine that counts horizontal (and diagonal) direction reversals: a
// reversal counts when the stroke before it was long and fast enough, and
// enough of them within WINDOW_MS start the effect (thresholds per
// sensitivity notch in SENSITIVITIES).
//
// Effect: the system cursor is hidden for a moment
// (inhibit_cursor_visibility(), refcounted and shared with the lock screen
// and the magnifier) and a vector arrow drawn here follows the pointer above
// all shell chrome, growing with how vigorously the pointer is shaken and
// shrinking back once it stops; then the real cursor comes back. Every exit
// path goes through _endEffect(), which shows the cursor again exactly once
// (_showSystemCursor() is guarded), and a watchdog ends the effect if frames
// stop coming.
//
// The arrow is a stand-in for whatever cursor is shown: the shell isn't told
// the current cursor's shape name, and themed cursors only go up to ~96 px.
// ArrowActor is the only place that knows what it looks like.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Signals from '../../misc/signals.js';
import * as Main from '../main.js';

const SCHEMA = 'org.gnome.shell.turtle';
const ENABLED_KEY = 'shake-to-enlarge';
const SENSITIVITY_KEY = 'shake-to-enlarge-sensitivity';

// Thresholds per sensitivity notch. A stroke is the pointer's travel in one
// horizontal direction; it counts as a shake stroke when it covers at least
// `distance` logical px horizontally at an average of `speed` px/s or more.
// `reversals` such strokes ending in a direction change within WINDOW_MS
// start the effect.
export const SENSITIVITIES = {
    low: {reversals: 5, distance: 50, speed: 900},
    medium: {reversals: 4, distance: 35, speed: 600},
    high: {reversals: 3, distance: 25, speed: 400},
};
const DEFAULT_SENSITIVITY = 'medium';

const WINDOW_MS = 1000; // sliding window for counting reversals
const PAUSE_MS = 150; // a gap between samples this long breaks a stroke
// A stroke must be mostly horizontal: horizontal travel over path length
// (0.45 lets strokes up to ~63° from horizontal count; vertical don't).
const MIN_HORIZONTAL_RATIO = 0.45;
const JITTER_PX = 0.5; // smaller horizontal moves don't change direction

const MAX_SCALE = 5; // largest arrow, in multiples of the cursor size
const NO_ANIMATION_SCALE = 3.5; // fixed size when animations are off
const START_ENERGY = 0.12; // how big the arrow is when the effect starts
const GROW_RATE = 1.6; // energy per second at vigor 1
const GROW_TIME_CONSTANT_MS = 35; // smoothing of the size toward its target
const HOLD_MS = 450; // still shaking if a reversal counted this recently
const STOP_SPEED_FACTOR = 0.3; // below this × min speed the shake has stopped
const SPEED_TIME_CONSTANT_MS = 120; // smoothing of the pointer speed
const SHRINK_MS = 320; // shrinking back to the cursor's size
const WATCHDOG_MS = 500; // checks that frames still come while the cursor is hidden
const STALL_MS = 1500; // no frame for this long: give the cursor back
const SAMPLE_INTERVAL_US = 16000; // idle detection cap (~62.5 Hz)

const BUTTONS_MASK = Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK |
    Clutter.ModifierType.BUTTON4_MASK |
    Clutter.ModifierType.BUTTON5_MASK;

// The arrow, in units of 1/25 of the cursor size (so it is ~0.8 × the
// cursor size tall, like Adwaita's), tip at (0, 0).
const ARROW = [
    [0, 0],
    [0, 17],
    [4.2, 13.1],
    [7.0, 19.4],
    [9.9, 18.2],
    [7.2, 12.2],
    [12.6, 12.2],
];
const ARROW_UNITS_PER_CURSOR = 25;
const ARROW_OUTLINE = 1.6; // units
const ARROW_PAD = 1.4; // units around the arrow (outline), left/top
const ARROW_WIDTH = 15.5; // units, with the outline and the shadow
const ARROW_HEIGHT = 23; // units

/** @returns {boolean} whether shake to enlarge runs in this session */
export function isEnabled() {
    return !!Main.sessionMode.shakeToLocate ||
        GLib.getenv('TURTLE_SHAKE_TO_LOCATE') === '1';
}

/** @returns {boolean} whether the settings schema is installed */
export function isAvailable() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return !!schema?.has_key(ENABLED_KEY);
}

const easeOutCubic = t => 1 - (1 - t) ** 3;

// A crisp vector arrow redrawn at its current size (never a scaled
// texture). Its hotspot (the tip) is at `hotspot` px from its top left.
const ArrowActor = class {
    constructor() {
        this.actor = new St.DrawingArea({
            name: 'turtle-shake-cursor',
            reactive: false,
            visible: false,
        });
        this.actor.connect('repaint', area => this._repaint(area));
        this._unit = 0;
    }

    // Sets the size in logical px per arrow unit.
    setUnit(unit) {
        if (Math.abs(unit - this._unit) < 0.01)
            return;
        this._unit = unit;
        this.actor.set_size(
            Math.ceil(ARROW_WIDTH * unit), Math.ceil(ARROW_HEIGHT * unit));
        this.actor.queue_repaint();
    }

    get hotspot() {
        return ARROW_PAD * this._unit;
    }

    _repaint(area) {
        const cr = area.get_context();
        const [width] = area.get_surface_size();
        const [logicalWidth] = this.actor.get_size();
        // The surface is in physical px (resource scale); draw in units.
        const scale = logicalWidth > 0 ? width / logicalWidth * this._unit : 1;

        cr.save();
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.restore();

        cr.scale(scale, scale);
        cr.translate(ARROW_PAD, ARROW_PAD);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineCap(Cairo.LineCap.ROUND);

        const path = (dx, dy) => {
            cr.newPath();
            for (const [x, y] of ARROW)
                cr.lineTo(x + dx, y + dy);
            cr.closePath();
        };

        // Soft shadow
        path(0.5, 1.1);
        cr.setSourceRGBA(0, 0, 0, 0.12);
        cr.setLineWidth(ARROW_OUTLINE * 2.2);
        cr.strokePreserve();
        cr.setSourceRGBA(0, 0, 0, 0.18);
        cr.fill();

        // White outline, black body
        path(0, 0);
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setLineWidth(ARROW_OUTLINE * 2);
        cr.strokePreserve();
        cr.setSourceRGBA(0, 0, 0, 1);
        cr.fill();

        cr.$dispose();
    }

    destroy() {
        this.actor.destroy();
    }
};

export class ShakeToLocate extends Signals.EventEmitter {
    constructor() {
        super();

        this._tracker = global.backend.get_cursor_tracker();
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });

        this._arrow = null;

        this._positionId = 0;
        this._laterId = 0;
        this._watchdogId = 0;
        this._lastSampleUs = 0;
        this._cursorHidden = false;
        this._unredirectDisabled = false;
        this._active = false;
        this._enabled = false;
        // For tests: how often the cursor was hidden and shown again.
        this.hideCount = 0;
        this._resetDetection();

        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._settings.connectObject(
            `changed::${ENABLED_KEY}`, () => this._syncEnabled(),
            `changed::${SENSITIVITY_KEY}`, () => this._syncSensitivity(),
            this);
        Main.sessionMode.connectObject('updated',
            () => this._endIfSuppressed(), this);
        Main.screenShield?.connectObject(
            'active-changed', () => this._endIfSuppressed(),
            'locked-changed', () => this._endIfSuppressed(),
            this);

        this._syncSensitivity();
        this._syncEnabled();
    }

    /** @returns {boolean} whether the enlarged arrow is showing */
    get active() {
        return this._active;
    }

    /** @returns {number} the arrow's size in multiples of the cursor size */
    get scale() {
        return this._active ? this._scale : 1;
    }

    /** @returns {boolean} whether this hides the system cursor right now */
    get cursorHidden() {
        return this._cursorHidden;
    }

    /** @returns {Clutter.Actor} the enlarged arrow */
    get arrowActor() {
        return this._ensureArrow().actor;
    }

    _ensureArrow() {
        if (!this._arrow) {
            this._arrow = new ArrowActor();
            Main.uiGroup.add_child(this._arrow.actor);
        }
        return this._arrow;
    }

    _syncSensitivity() {
        const name = this._settings.get_string(SENSITIVITY_KEY);
        this._thresholds = SENSITIVITIES[name] ?? SENSITIVITIES[DEFAULT_SENSITIVITY];
        this._resetDetection();
    }

    _syncEnabled() {
        const enabled = this._settings.get_boolean(ENABLED_KEY);
        if (enabled === this._enabled)
            return;
        this._enabled = enabled;

        if (enabled) {
            this._positionId = this._tracker.connect('position-invalidated',
                () => this._onPositionInvalidated());
        } else {
            this._tracker.disconnect(this._positionId);
            this._positionId = 0;
            this._endEffect();
            this._removeLater();
        }
        this._resetDetection();
    }

    _resetDetection() {
        this._lastSample = null; // {x, y, t}
        this._lastSampleUs = 0;
        this._strokeDir = 0;
        this._strokeStart = 0;
        this._strokeX = 0; // horizontal travel of the current stroke
        this._strokePath = 0; // path length of the current stroke
        this._reversals = []; // times (ms) of counted reversals
        this._lastReversal = 0;
        this._speed = 0; // smoothed pointer speed, px/s
    }

    _onPositionInvalidated() {
        if (this._active) {
            this._queueSample();
            return;
        }
        const now = GLib.get_monotonic_time();
        if (now - this._lastSampleUs < SAMPLE_INTERVAL_US)
            return;
        this._lastSampleUs = now;
        try {
            if (this._frame() === GLib.SOURCE_CONTINUE)
                this._queueSample();
        } catch (e) {
            logError(e, 'turtle-shake: ending the effect');
            this._endEffect();
            this._resetDetection();
        }
    }

    _queueSample() {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => this._onFrame());
    }

    _removeLater() {
        if (!this._laterId)
            return;
        global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
    }

    // One sample per frame; while the effect runs, every frame (the later
    // repeats).
    _onFrame() {
        try {
            const keepGoing = this._frame();
            if (!keepGoing)
                this._laterId = 0;
            return keepGoing;
        } catch (e) {
            logError(e, 'turtle-shake: ending the effect');
            this._laterId = 0;
            this._endEffect();
            this._resetDetection();
            return GLib.SOURCE_REMOVE;
        }
    }

    _frame() {
        const t = GLib.get_monotonic_time() / 1000;
        this._lastFrame = t;
        const [x, y, mods] = global.get_pointer();

        if (this._active) {
            if (this._isSuppressed(mods)) {
                this._endEffect();
                this._resetDetection();
                return GLib.SOURCE_REMOVE;
            }
            if (this._detect(x, y, t))
                this._onShake(t);
            return this._animate(x, y, t);
        }

        // Fast path while idle: check zero-cost JS conditions first, and only
        // query Mutter/Shell suppression state when a fast reversal occurs.
        if ((mods & BUTTONS_MASK) ||
            Main.sessionMode.isLocked || Main.screenShield?.active) {
            this._resetDetection();
            return GLib.SOURCE_REMOVE;
        }

        const counted = this._detect(x, y, t);
        if (counted && this._isSuppressed(mods)) {
            this._resetDetection();
            return GLib.SOURCE_REMOVE;
        }
        if (this._reversals.length >= this._thresholds.reversals) {
            this._startEffect(t);
            return this._animate(x, y, t);
        }
        return GLib.SOURCE_REMOVE;
    }

    // Updates the stroke state with a sample; returns whether a counted
    // reversal happened.
    _detect(x, y, t) {
        const last = this._lastSample;
        this._lastSample = {x, y, t};
        if (!last)
            return false;

        const dt = t - last.t;
        if (dt <= 0)
            return false;
        if (dt > PAUSE_MS) {
            // The pointer rested: a new stroke starts here.
            this._strokeDir = 0;
            this._speed = 0;
            this._pruneReversals(t);
            return false;
        }

        const dx = x - last.x;
        const dy = y - last.y;
        const step = Math.hypot(dx, dy);
        const alpha = 1 - Math.exp(-dt / SPEED_TIME_CONSTANT_MS);
        this._speed += (step / dt * 1000 - this._speed) * alpha;

        let counted = false;
        const dir = Math.abs(dx) < JITTER_PX ? 0 : Math.sign(dx);
        if (dir !== 0 && this._strokeDir !== 0 && dir !== this._strokeDir) {
            counted = this._endStroke(last.t);
            this._strokeDir = 0;
        }
        if (this._strokeDir === 0 && dir !== 0) {
            this._strokeDir = dir;
            this._strokeStart = last.t;
            this._strokeX = 0;
            this._strokePath = 0;
        }
        if (this._strokeDir !== 0) {
            this._strokeX += Math.abs(dx);
            this._strokePath += step;
        }
        this._pruneReversals(t);
        return counted;
    }

    // The current stroke ended at time `t` with a direction change.
    _endStroke(t) {
        const {distance, speed} = this._thresholds;
        const duration = Math.max(t - this._strokeStart, 1);
        const strokeSpeed = this._strokeX / duration * 1000;
        if (this._strokeX < distance || strokeSpeed < speed ||
            this._strokeX < MIN_HORIZONTAL_RATIO * this._strokePath)
            return false;

        this._reversals.push(t);
        this._lastReversal = t;
        return true;
    }

    _pruneReversals(t) {
        while (this._reversals.length > 0 && this._reversals[0] < t - WINDOW_MS)
            this._reversals.shift();
    }

    _isSuppressed(mods) {
        if (mods & BUTTONS_MASK)
            return true; // drawing, selecting, scrubbing, shell DnD
        if (global.display.is_grabbed())
            return true; // a window move or resize
        if (!this._tracker.get_sprite())
            return true; // the pointer is hidden (games, pointer lock)
        if (!this._active && !this._tracker.get_pointer_visible())
            return true; // hidden by someone else (touch, input capture)
        if (Main.sessionMode.isLocked || Main.screenShield?.active)
            return true;
        if (Main.magnifier?.isActive())
            return true;
        const monitor = global.display.get_current_monitor();
        if (monitor >= 0 && global.display.get_monitor_in_fullscreen(monitor))
            return true; // keeps direct scanout and VRR
        return false;
    }

    _endIfSuppressed() {
        if (!this._active)
            return;
        const [, , mods] = global.get_pointer();
        if (this._isSuppressed(mods)) {
            this._endEffect();
            this._resetDetection();
        }
    }

    _startEffect(t) {
        this._active = true;
        this._animations = St.Settings.get().enable_animations;
        this._energy = START_ENERGY;
        this._scale = this._animations ? 1 : NO_ANIMATION_SCALE;
        this._shrinkFrom = 0; // time the shrink started, or 0
        this._lastFrame = t;
        this._lastAnimate = t;
        this._cursorSize = this._interfaceSettings.get_int('cursor-size') || 24;

        // Above everything in the shell, including chrome raised later
        // (the screenshot UI raises itself when it opens).
        Main.uiGroup.set_child_above_sibling(this._ensureArrow().actor, null);
        this._hideSystemCursor();
        if (!this._unredirectDisabled) {
            // Mutter scans a monitor-covering window out directly, which
            // would skip drawing the arrow over it.
            global.compositor.disable_unredirect();
            this._unredirectDisabled = true;
        }
        this._watchdogId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WATCHDOG_MS, () => {
            const now = GLib.get_monotonic_time() / 1000;
            if (now - this._lastFrame > STALL_MS) {
                console.log('turtle-shake: no frames, giving the cursor back');
                this._watchdogId = 0;
                this._endEffect();
                this._resetDetection();
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
        this.emit('shake-started');
    }

    // A counted reversal while the effect runs.
    _onShake() {
        if (this._shrinkFrom) {
            // Shaking again while shrinking: grow from the current size.
            this._shrinkFrom = 0;
            this._energy = (this._scale - 1) / (MAX_SCALE - 1);
        }
    }

    // Grows, holds or shrinks the arrow and places it at the pointer;
    // returns whether to keep running every frame.
    _animate(x, y, t) {
        const dt = Math.max(t - this._lastAnimate, 0);
        this._lastAnimate = t;
        const {speed: minSpeed} = this._thresholds;
        const shaking = t - this._lastReversal < HOLD_MS &&
            this._speed > minSpeed * STOP_SPEED_FACTOR;

        if (!this._animations) {
            if (!shaking) {
                this._endEffect();
                return GLib.SOURCE_REMOVE;
            }
        } else if (shaking && !this._shrinkFrom) {
            const vigor = Math.clamp(this._speed / (2.5 * minSpeed), 0.35, 1.6);
            this._energy = Math.min(this._energy + dt / 1000 * GROW_RATE * vigor, 1);
            const target = 1 + (MAX_SCALE - 1) * this._energy;
            const alpha = 1 - Math.exp(-dt / GROW_TIME_CONSTANT_MS);
            this._scale += (target - this._scale) * alpha;
        } else {
            if (!this._shrinkFrom) {
                this._shrinkFrom = t;
                this._shrinkScale = this._scale;
            }
            const progress = Math.min((t - this._shrinkFrom) / SHRINK_MS, 1);
            this._scale = this._shrinkScale +
                (1 - this._shrinkScale) * easeOutCubic(progress);
            if (progress >= 1) {
                this._endEffect();
                return GLib.SOURCE_REMOVE;
            }
        }

        const unit = this._cursorSize * this._scale / ARROW_UNITS_PER_CURSOR;
        this._arrow.setUnit(unit);
        const hotspot = this._arrow.hotspot;
        this._arrow.actor.set_position(
            Math.round(x - hotspot), Math.round(y - hotspot));
        this._arrow.actor.show();
        return GLib.SOURCE_CONTINUE;
    }

    // Ends the effect (if running) and gives the cursor back. Safe to call
    // any number of times, from any state.
    _endEffect() {
        const wasActive = this._active;
        this._active = false;
        this._shrinkFrom = 0;
        this._arrow?.actor.hide();
        if (this._watchdogId) {
            GLib.source_remove(this._watchdogId);
            this._watchdogId = 0;
        }
        this._showSystemCursor();
        if (this._unredirectDisabled) {
            global.compositor.enable_unredirect();
            this._unredirectDisabled = false;
        }
        if (wasActive)
            this.emit('shake-ended');
    }

    // Like the magnifier: keep the pointer focus on the window under it
    // (hiding the cursor otherwise unfocuses it) and hide the cursor.
    _hideSystemCursor() {
        if (this._cursorHidden)
            return;
        this._cursorHidden = true;
        this.hideCount++;
        this._seat.inhibit_unfocus();
        this._tracker.inhibit_cursor_visibility();
    }

    _showSystemCursor() {
        if (!this._cursorHidden)
            return;
        this._cursorHidden = false;
        // Show the cursor before dropping the unfocus inhibit, so the
        // pointer focus never drops in between.
        this._tracker.uninhibit_cursor_visibility();
        this._seat.uninhibit_unfocus();
    }

    destroy() {
        this._removeLater();
        this._endEffect();
        if (this._positionId) {
            this._tracker.disconnect(this._positionId);
            this._positionId = 0;
        }
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        this._arrow?.destroy();
        this._arrow = null;
    }
}
