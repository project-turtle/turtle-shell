/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: touchpad scroll and gesture speed.
//
// Scroll speed (src/shell-scroll-hook.c): libshell's definition of
// libinput_event_pointer_get_scroll_value() is the one libmutter's PLT binds
// to (the startup self-check reports "active"), and the factor follows
// org.gnome.desktop.peripherals.touchpad scroll-speed live, clamped to
// [0.05, 10]. Headless Mutter has no libinput, so the scaling of real events
// is covered by tests/turtle/scroll-hook-uinput.c (root, uinput) instead.
//
// Gesture speed (js/ui/turtle/touchpadSpeed.js): three-finger swipe deltas
// that TouchpadSwipeGesture passes on are scaled by
// org.gnome.shell.turtle touchpad-gesture-speed, live.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as SwipeTracker from 'resource:///org/gnome/shell/ui/swipeTracker.js';

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle} = createTestHelpers('touchpadSpeed');

const near = (a, b) => Math.abs(a - b) < 1e-9;

// Enough of a Clutter.Event for TouchpadSwipeGesture._handleEvent().
function fakeSwipe(phase, dy, time) {
    return {
        type: () => Clutter.EventType.TOUCHPAD_SWIPE,
        get_gesture_phase: () => phase,
        get_touchpad_gesture_finger_count: () => 3,
        get_time: () => time,
        get_coords: () => [100, 100],
        get_gesture_motion_delta_unaccelerated: () => [0, dy],
    };
}

// Feeds a vertical three-finger swipe (a 20-unit move past the drag
// threshold, which is passed on too, then `steps` moves of `dy`) and returns
// the summed |delta| the gesture emitted.
function swipe(actor, gesture, steps, dy) {
    let total = 0;
    const id = gesture.connect('update', (g, time, delta) => {
        total += Math.abs(delta);
    });
    const {BEGIN, UPDATE, END} = Clutter.TouchpadGesturePhase;
    let time = 1000;
    gesture._handleEvent(actor, fakeSwipe(BEGIN, 0, time));
    gesture._handleEvent(actor, fakeSwipe(UPDATE, 20, time += 10));
    for (let i = 0; i < steps; i++)
        gesture._handleEvent(actor, fakeSwipe(UPDATE, dy, time += 10));
    gesture._handleEvent(actor, fakeSwipe(END, 0, time += 10));
    gesture.disconnect(id);
    return total;
}

export async function run() {
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    Scripting.disableHelperAutoExit();

    const touchpad = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'});
    const turtle = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});

    try {
        // 1. Scroll speed: the hook is bound and follows the key live.
        const state = Shell.util_get_touchpad_scroll_hook_state();
        check(state === 'active', `the scroll hook is active (${state})`);
        check(near(touchpad.get_double('scroll-speed'), 1) &&
            near(Shell.util_get_touchpad_scroll_factor(), 1),
        'scroll factor 1 by default');

        const factorBecomes = async (value, expected) => {
            touchpad.set_double('scroll-speed', value);
            await waitFor(() => near(Shell.util_get_touchpad_scroll_factor(), expected),
                `scroll-speed ${value} -> factor ${expected} ` +
                `(is ${Shell.util_get_touchpad_scroll_factor()})`);
            check(true, `scroll-speed ${value} -> factor ${expected}`);
        };
        await factorBecomes(0.5, 0.5);
        await factorBecomes(2.5, 2.5);
        await factorBecomes(0.01, 0.05);
        await factorBecomes(50, 10);
        touchpad.reset('scroll-speed');
        await waitFor(() => near(Shell.util_get_touchpad_scroll_factor(), 1),
            'reset -> factor 1');
        check(true, 'reset -> factor 1');

        // 2. Gesture speed scales TouchpadSwipeGesture's deltas, live.
        check(near(turtle.get_double('touchpad-gesture-speed'), 1),
            'gesture speed 1 by default');
        const actor = new St.Widget();
        const tracker = new SwipeTracker.SwipeTracker(actor,
            Clutter.Orientation.VERTICAL, Shell.ActionMode.ALL,
            {allowDrag: false, allowScroll: false});
        tracker.connect('begin', () => tracker.confirmSwipe(300, [0, 1], 0, 0));
        const gesture = tracker._touchpadGesture;

        // 20 + 10 * 5 units of finger movement.
        const base = swipe(actor, gesture, 10, 5);
        check(near(base, 70), `speed 1: deltas pass through (${base})`);

        turtle.set_double('touchpad-gesture-speed', 0.5);
        await settle(50);
        const slow = swipe(actor, gesture, 10, 5);
        check(near(slow, 35), `speed 0.5: deltas halved (${slow})`);

        turtle.set_double('touchpad-gesture-speed', 2);
        await settle(50);
        const fast = swipe(actor, gesture, 10, 5);
        check(near(fast, 140), `speed 2: deltas doubled (${fast})`);

        turtle.reset('touchpad-gesture-speed');
        await settle(50);
        check(near(swipe(actor, gesture, 10, 5), 70), 'reset: deltas pass through');

        actor.destroy();
    } finally {
        touchpad.reset('scroll-speed');
        turtle.reset('touchpad-gesture-speed');
    }
}
