// turtle-shell: touchpad gesture speed.
//
// SwipeTracker treats a fixed number of touchpad units as one page or
// workspace, whatever the size of the touchpad, so three- and four-finger
// swipes feel too fast or too slow depending on the hardware.
// `touchpad-gesture-speed` in org.gnome.shell.turtle scales those deltas
// (TouchpadSwipeGesture in swipeTracker.js). Live; 1.0 changes nothing.
//
// Two-finger scrolling is scaled separately, in C, by the upstream key
// org.gnome.desktop.peripherals.touchpad scroll-speed
// (src/shell-scroll-hook.c). Turtle Settings calibrates both from one
// full-pad swipe. See docs/turtle/research/scroll-speed/SUMMARY.md.

import Gio from 'gi://Gio';

const SCHEMA = 'org.gnome.shell.turtle';
const GESTURE_SPEED_KEY = 'touchpad-gesture-speed';

// Same clamp as the scroll factor (and mutter!4952).
const MIN_SPEED = 0.05;
const MAX_SPEED = 10;

let _settings = null;
let _speed = 1;

function _clamp(speed) {
    if (!Number.isFinite(speed) || speed <= 0)
        return 1;
    return Math.min(Math.max(speed, MIN_SPEED), MAX_SPEED);
}

function _init() {
    _settings = false;

    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    if (!schema?.has_key(GESTURE_SPEED_KEY))
        return;

    _settings = new Gio.Settings({schema_id: SCHEMA});
    const update = () => {
        _speed = _clamp(_settings.get_double(GESTURE_SPEED_KEY));
    };
    _settings.connect(`changed::${GESTURE_SPEED_KEY}`, update);
    update();
}

/**
 * The factor to multiply touchpad gesture deltas by.
 *
 * @returns {number}
 */
export function gestureSpeed() {
    if (_settings === null)
        _init();
    return _speed;
}
