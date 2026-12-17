// turtle-shell: windows ignore the pointer and touch while they minimize,
// and while they unminimize until they're most of the way back
// (windowManager.js's _minimizeWindow()/_unminimizeWindow()).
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
// "Most of the way back" (releaseWhenArrived()) is measured on screen, so
// it means the same for every animation, whatever its curve: each frame,
// how far the window's drawn corners still are from where it will rest,
// against the farthest they were. The `unminimize-input-at` setting
// (org.gnome.shell.turtle.minimize-animation, Turtle Settings → Windows →
// Minimize → Advanced → Clickable At) is the share of that way it must
// have covered. A fade that doesn't move the window counts its opacity
// instead.
//
// Mutter changes these actors' reactive flag only when a surface is mapped,
// unmapped or unmanaged. A window unmanaged while inert is forgotten
// without restoring anything: Mutter has made its surfaces non-reactive
// and is about to throw them away.

import Gio from 'gi://Gio';

const SCHEMA = 'org.gnome.shell.turtle.minimize-animation';
const INPUT_AT_KEY = 'unminimize-input-at';
const DEFAULT_INPUT_AT = 0.9;

/** @type {Map<Clutter.Actor, {actors: Map<Clutter.Actor, number>, window: Meta.Window?, unmanagingId: number, frameId: number}>} */
const _inert = new Map();

let _settings;
let _settingsLooked = false;

function _inputAt() {
    if (!_settingsLooked) {
        _settingsLooked = true;
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
        if (schema?.has_key(INPUT_AT_KEY))
            _settings = new Gio.Settings({schema_id: SCHEMA});
    }
    return _settings?.get_double(INPUT_AT_KEY) ?? DEFAULT_INPUT_AT;
}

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
    if (record.frameId)
        global.stage.disconnect(record.frameId);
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
    const record = {actors, window, unmanagingId: 0, frameId: 0};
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
 * release() once the window actor is drawn most of the way to `rect`
 * (the `unminimize-input-at` share of it), unless released earlier. Call
 * it once the animation has set the actor where it starts. Does nothing
 * for a window actor that isn't inert.
 *
 * @param {Meta.WindowActor} windowActor
 * @param {Mtk.Rectangle} rect - where the actor rests at the end
 */
export function releaseWhenArrived(windowActor, rect) {
    const record = _inert.get(windowActor);
    if (!record || record.frameId)
        return;
    const share = _inputAt();
    if (share <= 0) {
        release(windowActor);
        return;
    }
    // In get_abs_allocation_vertices() order: top-left, top-right,
    // bottom-left, bottom-right.
    const {x, y, width, height} = rect;
    const rest = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]];
    let farthest = 0;
    record.frameId = global.stage.connect('after-update', () => {
        const corners = windowActor.get_abs_allocation_vertices();
        const off = Math.max(...corners.map((v, i) =>
            Math.hypot(v.x - rest[i][0], v.y - rest[i][1])));
        farthest = Math.max(farthest, off);
        const arrived = farthest >= 1 ? 1 - off / farthest : windowActor.opacity / 255;
        if (arrived >= share)
            release(windowActor);
    });
}

/**
 * @param {Meta.WindowActor} windowActor
 * @returns {boolean} whether the window actor ignores input now
 */
export function isInert(windowActor) {
    return _inert.has(windowActor);
}
