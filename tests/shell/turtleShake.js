/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: shake the pointer to enlarge it
// (js/ui/turtle/shakeToLocate.js). A vigorous shake shows the big arrow at
// the pointer (system cursor hidden), growing while the shake goes on and
// gone well under a second after it stops; slow or ordinary movement,
// shaking with a button held, a sensitivity that asks for more, or the
// setting turned off don't. The system cursor's hide/show calls stay
// balanced on every exit path.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {createTestHelpers, now} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleShake', {
    shotPrefix: 'tshake',
});

const STEP_MS = 8; // a 125 Hz mouse

let pointer = null;
let pointerAt = [0, 0];

function moveTo(x, y) {
    pointer.notify_absolute_motion(now(), x, y);
    pointerAt = [x, y];
}

// Moves horizontally by `dx` over `ms`, one event per STEP_MS.
async function sweep(dx, ms, dy = 0) {
    const steps = Math.max(Math.round(ms / STEP_MS), 1);
    const [x0, y0] = pointerAt;
    for (let i = 1; i <= steps; i++) {
        moveTo(x0 + dx * i / steps, y0 + dy * i / steps);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(STEP_MS);
    }
}

// `strokes` back-and-forth strokes of `amplitude` px, `ms` each, starting
// to the right (so `strokes` - 1 direction reversals).
async function shake(strokes, {amplitude = 300, ms = 100, dy = 0} = {}) {
    for (let i = 0; i < strokes; i++) {
        // eslint-disable-next-line no-await-in-loop
        await sweep(i % 2 === 0 ? amplitude : -amplitude, ms, i % 2 === 0 ? dy : -dy);
    }
}

function button(pressed) {
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
        pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
}

// Counts the shell's calls hiding/showing the system cursor and holding the
// pointer focus, on the tracker and seat instances, and its unredirect
// holds.
function trackCursorInhibits(tracker, seat) {
    const counts = {visibility: 0, unfocus: 0};
    const wrap = (obj, name, key, delta) => {
        const orig = Object.getPrototypeOf(obj)[name];
        obj[name] = function (...args) {
            counts[key] += delta;
            return orig.call(this, ...args);
        };
    };
    wrap(tracker, 'inhibit_cursor_visibility', 'visibility', 1);
    wrap(tracker, 'uninhibit_cursor_visibility', 'visibility', -1);
    wrap(seat, 'inhibit_unfocus', 'unfocus', 1);
    wrap(seat, 'uninhibit_unfocus', 'unfocus', -1);
    // Only shakeToLocate.js's unredirect holds: animations elsewhere take
    // and drop their own.
    const compositor = global.compositor;
    counts.unredirect = 0;
    const wrapOwn = (name, delta) => {
        const orig = Object.getPrototypeOf(compositor)[name];
        compositor[name] = function (...args) {
            if (new Error().stack.includes('shakeToLocate.js'))
                counts.unredirect += delta;
            return orig.call(this, ...args);
        };
    };
    wrapOwn('disable_unredirect', 1);
    wrapOwn('enable_unredirect', -1);
    counts.stop = () => {
        delete tracker.inhibit_cursor_visibility;
        delete tracker.uninhibit_cursor_visibility;
        delete seat.inhibit_unfocus;
        delete seat.uninhibit_unfocus;
        delete compositor.disable_unredirect;
        delete compositor.enable_unredirect;
    };
    return counts;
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

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const mon = Main.layoutManager.primaryMonitor;
    const cx = mon.x + mon.width / 2;
    const cy = mon.y + mon.height / 2;
    await Scripting.sleep(50);
    moveTo(cx, cy);
    await settle();

    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'overview hides');
    }

    const shaker = Main.shakeToLocate;
    check(!!shaker, 'shake to enlarge runs');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    check(settings.get_boolean('shake-to-enlarge'), 'it is on by default');
    check(settings.get_string('shake-to-enlarge-sensitivity') === 'medium',
        'the default sensitivity is medium');

    const tracker = global.backend.get_cursor_tracker();
    const inhibits = trackCursorInhibits(tracker, seat);
    let started = 0, ended = 0;
    shaker.connect('shake-started', () => started++);
    shaker.connect('shake-ended', () => ended++);

    // Per-frame detection cost.
    const origFrame = shaker._frame;
    let frames = 0, frameUs = 0;
    shaker._frame = function () {
        const t0 = GLib.get_monotonic_time();
        try {
            return origFrame.call(this);
        } finally {
            frameUs += GLib.get_monotonic_time() - t0;
            frames++;
        }
    };

    const balanced = what => {
        check(!shaker.active && !shaker.cursorHidden, `${what}: the effect is off`);
        check(inhibits.visibility === 0,
            `${what}: cursor hide/show balanced (${inhibits.visibility})`);
        check(inhibits.unfocus === 0,
            `${what}: unfocus inhibit balanced (${inhibits.unfocus})`);
        check(inhibits.unredirect === 0,
            `${what}: unredirect holds balanced (${inhibits.unredirect})`);
        check(tracker.get_pointer_visible(), `${what}: the system cursor shows`);
        check(!shaker.arrowActor.visible, `${what}: the arrow is hidden`);
    };

    try {
        // 1. Slow back-and-forth (reading, scrubbing): 300 px/s.
        moveTo(cx - 150, cy);
        await Scripting.sleep(200);
        frames = frameUs = 0;
        await shake(6, {ms: 1000});
        await settle(200);
        check(started === 0, 'slow back-and-forth movement doesn\'t enlarge');
        METRICS.idleFrameCostUs = {
            value: frames ? Math.round(frameUs / frames) : 0, units: 'us',
            description: 'Average detection cost per frame while the pointer moves',
        };
        console.log(`turtleShake: ${frames} frames, ${(frameUs / Math.max(frames, 1)).toFixed(1)} us each`);

        // 2. Ordinary fast movement: long moves with pauses, and a single
        // quick back-and-forth (two reversals).
        await sweep(400, 200);
        await Scripting.sleep(300);
        await sweep(-500, 250, 120);
        await Scripting.sleep(300);
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(3, {ms: 100});
        await settle(200);
        check(started === 0, 'ordinary fast movement doesn\'t enlarge');

        // 3. Vertical shaking doesn't count.
        moveTo(cx, cy - 150);
        await Scripting.sleep(300);
        for (let i = 0; i < 8; i++) {
            // eslint-disable-next-line no-await-in-loop
            await sweep(0, 100, i % 2 === 0 ? 300 : -300);
        }
        await settle(200);
        check(started === 0, 'vertical shaking doesn\'t enlarge');

        // 4. Shaking with a button held (drawing, selecting).
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        button(true);
        await Scripting.sleep(50);
        const [, , mods] = global.get_pointer();
        check(mods & Clutter.ModifierType.BUTTON1_MASK,
            'the pointer\'s modifiers show the held button');
        await shake(10);
        check(started === 0, 'shaking with a button held doesn\'t enlarge');
        button(false);
        await settle(300);
        balanced('after shaking with a button held');

        // 5. A vigorous shake enlarges it, growing while it goes on.
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(5);
        check(started === 1, 'a vigorous shake enlarges the pointer');
        check(shaker.active && shaker.cursorHidden, 'the effect runs, the cursor is hidden');
        check(!tracker.get_pointer_visible(), 'the system cursor is hidden');
        const early = shaker.scale;
        await shake(6);
        const stopAt = now();
        const late = shaker.scale;
        check(late > early && late > 2.5,
            `the arrow grows while shaking goes on (${early.toFixed(2)} → ${late.toFixed(2)})`);
        const arrow = shaker.arrowActor;
        check(arrow.visible, 'the arrow shows');
        check(Main.uiGroup.get_last_child() === arrow, 'the arrow is above all shell chrome');
        // The arrow moves to the pointer once per frame, so right after a
        // fast stroke it is a frame behind; compare after the next frame.
        await Scripting.sleep(50);
        const [ax, ay] = arrow.get_transformed_position();
        const [px, py] = global.get_pointer();
        check(px > ax && py > ay && px - ax < 20 && py - ay < 20,
            `the arrow's tip is at the pointer (arrow at ${Math.round(ax)},${Math.round(ay)}, ` +
            `pointer at ${px},${py})`);
        check(inhibits.unredirect === 1, 'unredirection is held while the arrow shows');
        await screenshot('enlarged');

        // Stops: back to normal well under a second later.
        await waitFor(() => ended === 1, 'the effect ends after the shake stops', 2000);
        const endMs = (now() - stopAt) / 1000;
        check(endMs < 900, `it ends ${Math.round(endMs)} ms after the shake stops`);
        METRICS.endAfterShakeMs = {
            value: Math.round(endMs), units: 'ms',
            description: 'Time from the end of a shake to the normal cursor',
        };
        await settle(100);
        balanced('after a shake');
        await screenshot('back-to-normal');

        // 6. A button press while enlarged ends it right away.
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(6);
        check(shaker.active, 'shaking again enlarges it again');
        button(true);
        await sweep(10, 40);
        check(!shaker.active, 'a button press ends it');
        button(false);
        await settle(300);
        balanced('after a button press');

        // 7. Sensitivity: 3 reversals start it on high, not on medium.
        started = 0;
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(4);
        await settle(1000);
        check(started === 0, 'medium: 3 reversals aren\'t enough');
        settings.set_string('shake-to-enlarge-sensitivity', 'high');
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(4);
        check(started === 1, 'high: 3 reversals are enough');
        await waitFor(() => !shaker.active, 'the effect ends', 2000);
        settings.set_string('shake-to-enlarge-sensitivity', 'low');
        started = 0;
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(5, {amplitude: 120, ms: 150}); // 800 px/s
        await settle(1000);
        check(started === 0, 'low: a moderate shake isn\'t enough');
        settings.reset('shake-to-enlarge-sensitivity');
        await settle(100);
        balanced('after the sensitivity changes');

        // 8. Turning it off while enlarged ends it; while off, nothing.
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(6);
        check(shaker.active, 'enlarged before turning it off');
        settings.set_boolean('shake-to-enlarge', false);
        check(!shaker.active, 'turning it off ends the effect at once');
        balanced('after turning it off');
        started = 0;
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(10);
        check(started === 0, 'while off, shaking does nothing');
        settings.set_boolean('shake-to-enlarge', true);
        await settle(100);

        // 9. With animations off it still enlarges, at a fixed size.
        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        iface.set_boolean('enable-animations', false);
        await settle(100);
        moveTo(cx - 150, cy);
        await Scripting.sleep(300);
        await shake(5);
        check(shaker.active, 'animations off: a shake enlarges it');
        const fixed = shaker.scale;
        await shake(4);
        check(fixed > 2 && shaker.scale === fixed,
            `animations off: a fixed size (${fixed}), no growing`);
        await screenshot('no-animations');
        await waitFor(() => !shaker.active, 'animations off: the effect ends', 2000);
        iface.reset('enable-animations');
        await settle(100);
        balanced('at the end');
    } finally {
        settings.reset('shake-to-enlarge');
        settings.reset('shake-to-enlarge-sensitivity');
        shaker._frame = origFrame;
        inhibits.stop();
    }
}
