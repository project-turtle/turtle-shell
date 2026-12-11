// turtle-shell: kinetic (inertial) touchpad scrolling for an St.ScrollView.
//
// St scrolls a view by exactly the deltas it gets and stops dead when the
// fingers lift; it has no kinetic scrolling (GTK has its own). Libinput
// ends a two-finger scroll with a zero-delta event flagged "finished";
// on it we take the fingers' recent velocity and keep the view gliding,
// decelerating, like GTK does. Fingers coming back on the pad (a hold),
// another scroll or a click stop the glide; keyboard navigation's own
// scroll (ensureActorVisibleInScrollView) replaces it.
//
// St's own scroll handling is untouched: we only watch its events and
// move the same adjustment afterwards. Wheels and other sources don't glide.

import Clutter from 'gi://Clutter';

// Velocity is taken from the deltas of the last VELOCITY_WINDOW ms.
const VELOCITY_WINDOW = 100; // ms
// Below this (px/ms) a lift is a stop, not a flick.
const MIN_VELOCITY = 0.1;
const MAX_VELOCITY = 8;
// Time constant of the exponential decay (a flick at v px/ms glides
// v * DECAY_TIME px). EASE_OUT_CUBIC starts at 3 × distance / duration,
// so a duration of 3 × DECAY_TIME starts at the fingers' speed.
const DECAY_TIME = 325; // ms

// Same scroll step as st_adjustment_adjust_for_scroll_event().
function scrollUnit(adjustment) {
    return Math.pow(adjustment.page_size, 2 / 3);
}

/**
 * Adds kinetic touchpad scrolling to a scroll view's vertical adjustment.
 *
 * @param {St.ScrollView} scrollView
 * @returns {{stop: () => void}} stops a running glide (call it before
 *   setting the adjustment's value directly)
 */
export function addKineticScrolling(scrollView) {
    const adjustment = scrollView.vadjustment;
    let samples = []; // [time ms, px]

    const stop = () => adjustment.remove_transition('value');

    // The fingers lifted at liftTime: their speed over the last
    // VELOCITY_WINDOW ms (none if they had stopped).
    const glide = liftTime => {
        const recent = samples.filter(([t]) => liftTime - t <= VELOCITY_WINDOW);
        samples = [];
        if (recent.length < 2)
            return;
        // The first sample's movement happened before its time stamp, so
        // the span starts there.
        const span = liftTime - recent[0][0];
        if (span <= 0)
            return;
        const distance = recent.slice(1).reduce((sum, [, px]) => sum + px, 0);
        let velocity = distance / span;
        if (Math.abs(velocity) < MIN_VELOCITY)
            return;
        velocity = Math.clamp(velocity, -MAX_VELOCITY, MAX_VELOCITY);

        const min = adjustment.lower;
        const max = Math.max(min, adjustment.upper - adjustment.page_size);
        const from = adjustment.value;
        const to = Math.clamp(from + velocity * DECAY_TIME, min, max);
        if (Math.abs(to - from) < 1)
            return;
        // Running into an edge: shorten it to keep the start speed.
        const duration = 3 * DECAY_TIME * Math.abs(to - from) / Math.abs(velocity * DECAY_TIME);
        adjustment.ease(to, {
            duration: Math.round(duration),
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    };

    // Runs before St's class handler (scroll-event is RUN_LAST); we never
    // stop the event, so St still scrolls by the delta.
    scrollView.connect('scroll-event', (_actor, event) => {
        // Mutter follows every DISCRETE_SCROLL_STEP of a finger scroll with
        // an emulated wheel click (meta-seat-impl.c,
        // check_notify_discrete_scroll()), so a real flick sends one after
        // nearly every delta. St ignores them; so must we, or they wipe the
        // samples and a lift never glides.
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_PROPAGATE;
        stop();
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH ||
            event.get_scroll_source() !== Clutter.ScrollSource.FINGER) {
            samples = [];
            return Clutter.EVENT_PROPAGATE;
        }
        const [, dy] = event.get_scroll_delta();
        const finished = event.get_scroll_finish_flags() &
            Clutter.ScrollFinishFlags.VERTICAL;
        if (finished) {
            if (samples.length > 0)
                glide(event.get_time());
            return Clutter.EVENT_PROPAGATE;
        }
        samples.push([event.get_time(), dy * scrollUnit(adjustment)]);
        if (samples.length > 32)
            samples.shift();
        return Clutter.EVENT_PROPAGATE;
    });

    scrollView.connect('captured-event', (_actor, event) => {
        switch (event.type()) {
        case Clutter.EventType.TOUCHPAD_HOLD:
        case Clutter.EventType.BUTTON_PRESS:
        case Clutter.EventType.TOUCH_BEGIN:
            stop();
            samples = [];
            break;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    scrollView.connect('notify::mapped', () => {
        if (!scrollView.mapped) {
            stop();
            samples = [];
        }
    });

    return {stop};
}
