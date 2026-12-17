// turtle-shell: windows ignore the pointer and touch while they minimize,
// and while most of an unminimize plays (windowManager.js's
// _minimizeWindow()/_unminimizeWindow()).
//
// Why: Mutter gives a Wayland (and Xwayland) pointer to whatever surface
// actor Clutter picks under it (repick_for_event() in Mutter's
// meta-wayland-pointer.c), and picking follows the actor's transform. A
// window shrinking into its dock icon, or growing out of it, would
// otherwise catch clicks, hovers and scrolls meant for what is behind it.
//
// How: every reactive actor in the window actor's tree (its surface,
// subsurfaces, the Wayland background) is made non-reactive, and only
// those are made reactive again. A non-reactive parent doesn't stop its
// children from being picked, so the whole tree is walked. Clutter moves
// the pointer focus itself when an actor under it stops or starts being
// reactive (clutter_actor_set_reactive()), so input goes to whatever is
// behind at once, and back to the window when it's released, without
// moving the pointer. The keyboard focus is left alone.
//
// Mutter changes these actors' reactive flag only when a surface is mapped,
// unmapped or unmanaged. A window unmanaged while inert is forgotten
// without restoring anything: Mutter has made its surfaces non-reactive
// and is about to throw them away.

import GLib from 'gi://GLib';

/** @type {Map<Clutter.Actor, {actors: Map<Clutter.Actor, number>, window: Meta.Window?, unmanagingId: number, timeoutId: number}>} */
const _inert = new Map();

function _reactiveTree(actor, out = []) {
    if (actor.reactive)
        out.push(actor);
    for (const child of actor.get_children())
        _reactiveTree(child, out);
    return out;
}

function _forget(windowActor) {
    const record = _inert.get(windowActor);
    if (!record)
        return null;
    _inert.delete(windowActor);
    if (record.timeoutId)
        GLib.source_remove(record.timeoutId);
    if (record.unmanagingId)
        record.window.disconnect(record.unmanagingId);
    for (const [actor, destroyId] of record.actors)
        actor.disconnect(destroyId);
    return record;
}

/**
 * Makes a window actor ignore the pointer and touch until release().
 *
 * @param {Meta.WindowActor} windowActor
 */
export function makeInert(windowActor) {
    if (_inert.has(windowActor))
        return;
    const window = windowActor.meta_window ?? null;
    // Each actor with the handler that forgets it if it's destroyed
    // meanwhile (a subsurface going away).
    const actors = new Map();
    const record = {actors, window, unmanagingId: 0, timeoutId: 0};
    for (const actor of _reactiveTree(windowActor)) {
        actors.set(actor, actor.connect('destroy', () => {
            actors.delete(actor);
        }));
    }
    if (window) {
        record.unmanagingId = window.connect('unmanaging', () => {
            record.unmanagingId = 0;
            _forget(windowActor);
        });
    }
    _inert.set(windowActor, record);
    for (const actor of actors.keys())
        actor.reactive = false;
}

/**
 * Gives a window actor its input back (if makeInert() took it).
 *
 * @param {Meta.WindowActor} windowActor
 */
export function release(windowActor) {
    const record = _forget(windowActor);
    for (const actor of record?.actors.keys() ?? [])
        actor.reactive = true;
}

/**
 * release() after `ms` milliseconds, unless released earlier. Does
 * nothing for a window actor that isn't inert.
 *
 * @param {Meta.WindowActor} windowActor
 * @param {number} ms
 */
export function releaseAfter(windowActor, ms) {
    const record = _inert.get(windowActor);
    if (!record)
        return;
    if (record.timeoutId)
        GLib.source_remove(record.timeoutId);
    record.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(Math.round(ms), 0), () => {
        record.timeoutId = 0;
        release(windowActor);
        return GLib.SOURCE_REMOVE;
    });
    GLib.Source.set_name_by_id(record.timeoutId, '[gnome-shell] windowInert.releaseAfter');
}

/**
 * @param {Meta.WindowActor} windowActor
 * @returns {boolean} whether the window actor ignores input now
 */
export function isInert(windowActor) {
    return _inert.has(windowActor);
}
