// turtle-shell: dock popups grow out of their dock icon and shrink back into
// it, like macOS stacks: scaled about the icon's center, from the icon's
// size, fading in and out. Used by the folder popups (dockFolders.js) and
// the window picker (dockApps.js).
//
// Tune the animation here. Durations are in ms (stretched by the
// slow-down factor); modes are Clutter.AnimationMode values. With reduced
// motion the popups only fade.

import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

// Opening: grows to full size while fading in.
export const OPEN_TIME = 200;
export const OPEN_MODE = Clutter.AnimationMode.EASE_OUT_CUBIC;
export const OPEN_FADE_TIME = 150;
export const OPEN_FADE_MODE = Clutter.AnimationMode.EASE_OUT_QUAD;

// Closing: shrinks back into the icon while fading out.
export const CLOSE_TIME = 150;
export const CLOSE_MODE = Clutter.AnimationMode.EASE_IN_QUAD;
export const CLOSE_FADE_TIME = 150;
export const CLOSE_FADE_MODE = Clutter.AnimationMode.LINEAR;

function useMotion() {
    return St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE;
}

/**
 * Where a popup grows from: the icon's center, relative to the popup, and
 * the popup's scale at the icon's size.
 *
 * @param {{x, y, width, height}} iconRect the icon, in stage coordinates
 * @param {{x, y, width, height}} rect the popup at full size, likewise
 * @returns {{pivot: Graphene.Point, scale: number}}
 */
export function origin(iconRect, rect) {
    const width = Math.max(rect.width, 1);
    const height = Math.max(rect.height, 1);
    return {
        pivot: new Graphene.Point({
            x: (iconRect.x + iconRect.width / 2 - rect.x) / width,
            y: (iconRect.y + iconRect.height / 2 - rect.y) / height,
        }),
        scale: Math.min(1, iconRect.width / width, iconRect.height / height),
    };
}

/**
 * Grows the actor out of from (see origin()). It must be mapped (unmapped
 * actors don't animate).
 *
 * @param {Clutter.Actor} actor
 * @param {{pivot: Graphene.Point, scale: number}} from
 */
export function grow(actor, from) {
    const scale = useMotion() ? from.scale : 1;
    actor.remove_all_transitions();
    actor.set({pivot_point: from.pivot, scale_x: scale, scale_y: scale, opacity: 0});
    actor.ease({
        scale_x: 1,
        scale_y: 1,
        duration: OPEN_TIME,
        mode: OPEN_MODE,
    });
    actor.ease({
        opacity: 255,
        duration: OPEN_FADE_TIME,
        mode: OPEN_FADE_MODE,
    });
}

/**
 * Shrinks the actor back into to (see origin()), fading it out.
 *
 * @param {Clutter.Actor} actor
 * @param {{pivot: Graphene.Point, scale: number}} to
 * @param {Function} onStopped called when done (or interrupted)
 */
export function shrink(actor, to, onStopped) {
    const scale = useMotion() ? to.scale : 1;
    actor.remove_all_transitions();
    actor.pivot_point = to.pivot;
    // (onStopped goes with the one that ends last)
    const fadeLast = CLOSE_FADE_TIME > CLOSE_TIME;
    actor.ease({
        opacity: 0,
        duration: CLOSE_FADE_TIME,
        mode: CLOSE_FADE_MODE,
        onStopped: fadeLast ? onStopped : undefined,
    });
    actor.ease({
        scale_x: scale,
        scale_y: scale,
        duration: CLOSE_TIME,
        mode: CLOSE_MODE,
        onStopped: fadeLast ? undefined : onStopped,
    });
}
