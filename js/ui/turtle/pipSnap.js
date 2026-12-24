// turtle-shell: picture-in-picture windows that snap to the screen's edges
// and corners (pip.js, the `snap-to` setting, Turtle Settings → Windows →
// Picture-in-Picture → Snap To), or only to the corners. Also what moves
// one out of the pointer's way (dodge(), pipHover.js), snapping or not.
//
//  - Let go of, a PiP glides to an edge of its monitor and rests there, GAP
//    from it, or right at it (`snap-gap`). It keeps the pointer's speed: thrown, it coasts, slows down
//    and settles where it would have come to a stop, or at the edge it was
//    thrown at (pickSpot()). Near a corner it takes the corner. Pressed
//    while it glides, it stops under the pointer.
//  - What it rests at is a spot (an edge or two, and its place along the
//    edge), not a position: resized by the app or the user, or its monitor
//    changed, it stays at its edge.
//  - The top bar pushes it: its spot's top edge is the bottom of the bar as
//    drawn right now (panelLook.js slides the bar), so it moves with the bar
//    in the same frame, down as the bar comes and back up to the screen's
//    edge as it goes. That goes for any spot the bar reaches.
//  - A new PiP opens at the last spot used, or the bottom right corner, or
//    another corner if a PiP is there already.
//  - Not snapping (`snap-to` 'off'), a PiP only has a spot once it dodged,
//    until it is moved.
//  - Dodging, it slides off the screen at the edge it is at and back in at
//    the opposite one. Only its actor slides, clipped to the monitor (there
//    may be another one next to it); the window itself moves once, while it
//    is out of sight.
//
// mutter would undo some of this: it moves windows out of the bar's space
// as the bar's strut comes back, and puts a window where the app's last
// resize had it. A Meta.ExternalConstraint has the last word on where the
// window is, except while the user moves or resizes it.
//
// mutter also tiles or maximizes a window dropped near a screen edge (edge
// tiling), where a PiP is dropped all the time, and there is no way to opt a
// window out. So the constraint keeps the window's size and place as mutter
// tiles it, the preview and the resize animation are left out
// (windowManager.js, refusesTiling()), and it is untiled in the same frame.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from '../main.js';
import * as SwitchProgress from './switchProgress.js';

// Between a resting PiP and the edge (or the top bar).
const GAP = 12; // px
// This close to a second edge, it takes the corner: a share of the
// monitor's shorter side.
const CORNER_SHARE = 0.12;

// The pointer's speed is taken over this long before the release.
const VELOCITY_WINDOW = 100; // ms
const MAX_VELOCITY = 6000; // px/s
// Thrown faster than this, it goes to the edge it was thrown at.
const THROW_VELOCITY = 500; // px/s
// With only corners to go to, a throw this much slower along one side than
// along the other doesn't count along it.
const CORNER_THROW_SLOPE = 0.4;
// Thrown at v px/s, it coasts v * COAST_TIME px.
const COAST_TIME = 0.25; // s
// The spring (critically damped) that takes it to its spot. At
// 2 / COAST_TIME, coasting only ever slows down.
const STIFFNESS = 2 / COAST_TIME; // 1/s
// Dodging: off the screen, back in, and back if it is held on its way out.
const SLIDE_OUT_TIME = 200; // ms
const SLIDE_IN_TIME = 300; // ms
const SLIDE_BACK_TIME = 150; // ms
// How long an app has to draw its window smaller after full screen.
const RESTORE_TIMEOUT = 1000; // ms
// As good as opaque, see _drawSlide().
const SLIDE_OPACITY = 254;
// It dodges to a corner at least this far from the pointer.
const DODGE_MARGIN = 48; // px

const MOVE_OPS = [
    Meta.GrabOp.MOVING,
    Meta.GrabOp.MOVING_UNCONSTRAINED,
    Meta.GrabOp.KEYBOARD_MOVING,
];

const BUTTONS_MASK = Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;

const CORNERS = [
    {h: 'right', v: 'bottom'},
    {h: 'right', v: 'top'},
    {h: 'left', v: 'bottom'},
    {h: 'left', v: 'top'},
];

/**
 * The spot a window let go of at (x, y) with a velocity (px/s) settles at.
 *
 * @param {{x: number, y: number}} position
 * @param {{x: number, y: number}} velocity
 * @param {{x1: number, y1: number, x2: number, y2: number}} bounds - where
 *   the window's top left corner can be
 * @param {number} cornerSize - how close to a second edge is a corner
 * @param {boolean} [cornersOnly] - always settles in a corner
 * @returns {{h: ?string, v: ?string, x: number, y: number}} the edges it is
 *   at ('left' or 'right', 'top' or 'bottom'), and its place along them
 */
export function pickSpot(position, velocity, bounds, cornerSize, cornersOnly = false) {
    const {x1, y1, x2, y2} = bounds;
    // Where it would come to a stop.
    let x = Math.clamp(position.x + velocity.x * COAST_TIME, x1, x2);
    let y = Math.clamp(position.y + velocity.y * COAST_TIME, y1, y2);

    if (cornersOnly) {
        // The nearest one, or across the screen the way it was thrown.
        const across = (v, other) =>
            Math.abs(v) >= THROW_VELOCITY && Math.abs(v) >= Math.abs(other) * CORNER_THROW_SLOPE;
        const right = across(velocity.x, velocity.y)
            ? velocity.x > 0 : x - x1 > x2 - x;
        const bottom = across(velocity.y, velocity.x)
            ? velocity.y > 0 : y - y1 > y2 - y;
        return {
            h: right ? 'right' : 'left', v: bottom ? 'bottom' : 'top',
            x: right ? x2 : x1, y: bottom ? y2 : y1,
        };
    }

    const nearest = () => Math.min(x - x1, x2 - x, y - y1, y2 - y);

    // Thrown, and stopping away from any edge: on to the one ahead.
    if (Math.hypot(velocity.x, velocity.y) >= THROW_VELOCITY && nearest() > cornerSize) {
        const time = (from, v, low, high) => {
            if (v === 0)
                return Infinity;
            return ((v > 0 ? high : low) - from) / v;
        };
        const t = Math.min(time(x, velocity.x, x1, x2), time(y, velocity.y, y1, y2));
        x = Math.clamp(x + velocity.x * t, x1, x2);
        y = Math.clamp(y + velocity.y * t, y1, y2);
    }

    const h = x - x1 <= x2 - x ? 'left' : 'right';
    const v = y - y1 <= y2 - y ? 'top' : 'bottom';
    const toH = Math.min(x - x1, x2 - x);
    const toV = Math.min(y - y1, y2 - y);
    return {
        h: toH <= toV || toH <= cornerSize ? h : null,
        v: toV < toH || toV <= cornerSize ? v : null,
        x, y,
    };
}

const OPPOSITE = {left: 'right', right: 'left', top: 'bottom', bottom: 'top'};

const PipSnapConstraint = GObject.registerClass({
    Implements: [Meta.ExternalConstraint],
}, class PipSnapConstraint extends GObject.Object {
    constructor(snap) {
        super();
        this._snap = snap;
    }

    vfunc_constrain(window, info) {
        return this._snap._constrain(window, info);
    }
});

function filled(window) {
    return window.maximized_horizontally || window.maximized_vertically;
}

function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width &&
        a.y < b.y + b.height && b.y < a.y + a.height;
}

export class PipSnap {
    /**
     * @param {object} manager - the PipManager
     * @param {string} mode - the `snap-to` setting
     */
    constructor(manager, mode) {
        this._manager = manager;
        this._mode = mode;
        this._gap = manager.settings.get_boolean('snap-gap');
        this._constraint = new PipSnapConstraint(this);
        // window -> {
        //   spot: see pickSpot(),
        //   monitor, area: its index and place,
        //   inset: how far down the top bar reached last (_topInset()),
        //   flight: {x, y, vx, vy, released} while gliding,
        //   slide: {phase: 'out' | 'in' | 'back', edge: the one it goes off
        //     or comes in at, target: the spot it goes to, x, y: how far
        //     its actor is from its place, timeline} while dodging,
        //   grab: {start, samples, filled} while moved or resized,
        //   untiling: mutter tiled it at the end of a move, to be undone,
        //   redocking: its monitor changed, about to glide to its edges there,
        //   restoring: timeout id while it gets its size back after full
        //     screen,
        // }
        this._states = new Map();
        this._lastSpot = null;
        this._timeline = null;
        this._lastFrame = 0;
        this._laters = new Set();
        this._box = Main.layoutManager.panelBox;

        const follow = () => this._follow();
        this._box.connectObject(
            'notify::translation-y', follow,
            'notify::visible', follow,
            'destroy', () => (this._box = null),
            this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            for (const window of this._states.keys())
                this._queueRedock(window);
        }, this);
        // Ones that don't tag along keep out of the bar's way on their own
        // workspace: again as it comes to rest.
        Main.virtualWorkspaces?.connectObject('changed', follow, this);
        Main.overview.connectObject(
            // (Its copy there would not slide along.)
            'showing', () => this._finishSlides(),
            'hidden', follow,
            this);
        global.display.connectObject(
            'workareas-changed', follow,
            'grab-op-begin', (_display, window, op) => this._onGrabBegin(window, op),
            'grab-op-end', (_display, window, op) => this._onGrabEnd(window, op),
            this);
    }

    /**
     * Changes what the windows snap to; they go there.
     *
     * @param {string} mode - the `snap-to` setting
     */
    setMode(mode) {
        if (mode === this._mode)
            return;
        this._mode = mode;
        for (const [window, state] of this._states) {
            if (state.grab || state.untiling)
                continue;
            if (this._snaps) {
                this._settle(window, state);
            } else {
                this._stopSlide(window, state);
                state.spot = state.flight = null;
            }
        }
    }

    /** Leaves a gap between the windows and the edges, or not (`snap-gap`). */
    syncGap() {
        const gap = this._manager.settings.get_boolean('snap-gap');
        if (gap === this._gap)
            return;
        this._gap = gap;
        for (const [window, state] of this._states) {
            if (!state.slide && this._holds(window, state))
                this._glide(window, state);
        }
    }

    get _snaps() {
        return this._mode !== 'off';
    }

    /**
     * Snaps a PiP from now on.
     *
     * @param {Meta.Window} window
     * @param {object} [params]
     * @param {boolean} [params.opened] - it just opened: put it at the last
     *   spot, instead of gliding to the nearest edge
     */
    add(window, {opened = false} = {}) {
        if (this._states.has(window))
            return;
        const state = {
            spot: null, monitor: -1, area: null, inset: 0,
            flight: null, slide: null, grab: null, untiling: false, redocking: false,
            restoring: 0,
        };
        this._states.set(window, state);
        window.add_external_constraint(this._constraint);
        window.connectObject(
            'size-changed', () => {
                this._stopRestoring(state);
                this._follow();
            },
            'notify::fullscreen', () => this._onFullscreen(window, state),
            this);
        if (!this._locate(window, state) || !this._snaps)
            return;
        if (opened) {
            state.spot = this._openingSpot(window, state);
            this._rest(window, state);
        } else {
            this._settle(window, state);
        }
    }

    /** @param {Meta.Window} window */
    remove(window) {
        const state = this._states.get(window);
        if (!state)
            return;
        this._stopSlide(window, state);
        this._stopRestoring(state);
        if (state.grab)
            global.stage.disconnectObject(state.grab);
        this._states.delete(window);
        window.disconnectObject(this);
        window.remove_external_constraint(this._constraint);
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether this decides where the window is
     */
    has(window) {
        const state = this._states.get(window);
        return !!state && (this._snaps || !!state.spot);
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether mutter tiling or maximizing the window now
     *   is a move's edge tiling, which is undone
     */
    refusesTiling(window) {
        const state = this._states.get(window);
        return !!state && this._snaps &&
            (state.untiling || (!!state.grab && !state.grab.filled));
    }

    /**
     * @param {Meta.Window} window
     * @returns {?object} the edges it rests at or glides to ({h, v}), and
     *   whether it glides (tests)
     */
    describe(window) {
        const state = this._states.get(window);
        const spot = state?.slide?.target ?? state?.spot;
        if (!spot)
            return null;
        return {h: spot.h, v: spot.v, gliding: !!state.flight || !!state.slide};
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window is on its way out of the
     *   pointer's way
     */
    isDodging(window) {
        return !!this._states.get(window)?.slide;
    }

    /**
     * Moves a PiP out of the pointer's way: off the screen and in again at
     * the opposite edge, or at a corner if that is no better.
     *
     * @param {Meta.Window} window
     * @param {number} px - the pointer
     * @param {number} py
     * @returns {boolean} whether there is one
     */
    dodge(window, px, py) {
        const state = this._states.get(window);
        // (One that glides is on its way already; see _onFrame().)
        if (!state || state.flight || state.slide || state.grab ||
            state.untiling || state.redocking || window.is_fullscreen() || filled(window) || !this._locate(window, state))
            return false;
        const frame = window.get_frame_rect();
        const {width, height} = frame;
        const from = state.spot ?? this._spotAt(window, state, frame);
        const across = from.h
            ? {...from, h: OPPOSITE[from.h]} : {...from, v: OPPOSITE[from.v]};
        const others = this._others(window, state);
        const pointer = {
            x: px - DODGE_MARGIN, y: py - DODGE_MARGIN,
            width: 2 * DODGE_MARGIN, height: 2 * DODGE_MARGIN,
        };
        const placed = spot => ({
            spot,
            rect: {...this._restingPlace(window, state, width, height, spot), width, height},
        });
        const {x, y} = placed(across).rect;
        const places = [
            placed(across),
            ...CORNERS.map(placed).sort((a, b) =>
                Math.hypot(a.rect.x - x, a.rect.y - y) - Math.hypot(b.rect.x - x, b.rect.y - y)),
        ].filter(({rect}) => !overlaps(rect, pointer));
        const place = places.find(({rect}) => !others.some(o => overlaps(o, rect))) ??
            places[0];
        if (!place)
            return false;
        const target = {...place.spot, x: place.rect.x, y: place.rect.y};
        if (!St.Settings.get().enable_animations) {
            state.spot = target;
            this._rest(window, state);
            return true;
        }
        state.slide = {phase: 'out', edge: from.h ?? from.v, target, x: 0, y: 0, timeline: null};
        this._runSlide(window, state, SLIDE_OUT_TIME, Clutter.AnimationMode.EASE_IN_QUAD);
        return true;
    }

    // --- dodging ------------------------------------------------------------

    // How far its actor has to be from its place to be off the screen.
    _offScreen(window, state, edge) {
        const {area} = state;
        // (With its shadow.)
        const r = window.get_buffer_rect().union(window.get_frame_rect());
        switch (edge) {
        case 'left':
            return [area.x - r.x - r.width, 0];
        case 'right':
            return [area.x + area.width - r.x, 0];
        case 'top':
            return [0, area.y - r.y - r.height];
        default:
            return [0, area.y + area.height - r.y];
        }
    }

    _runSlide(window, state, duration, mode) {
        const {slide} = state;
        slide.timeline?.stop();
        const timeline = new Clutter.Timeline({actor: global.stage, duration});
        slide.timeline = timeline;
        timeline.set_progress_mode(mode);
        const [fromX, fromY] = [slide.x, slide.y];
        const step = progress => {
            if (state.grab || window.is_fullscreen() || filled(window) || !this._located(state)) {
                this._stopSlide(window, state);
                return;
            }
            if (slide.phase === 'out' && this._manager.hover?.holds(window)) {
                // Super: it comes back.
                slide.phase = 'back';
                this._runSlide(window, state, SLIDE_BACK_TIME, Clutter.AnimationMode.EASE_OUT_QUAD);
                return;
            }
            const [toX, toY] = slide.phase === 'out'
                ? this._offScreen(window, state, slide.edge) : [0, 0];
            slide.x = Math.round(fromX + (toX - fromX) * progress);
            slide.y = Math.round(fromY + (toY - fromY) * progress);
            this._drawSlide(window, state);
        };
        timeline.connect('new-frame', () => step(timeline.get_progress()));
        timeline.connect('completed', () => {
            if (state.slide !== slide || slide.timeline !== timeline)
                return;
            if (slide.phase === 'out') {
                this._slideIn(window, state);
                return;
            }
            this._stopSlide(window, state);
            // (The pointer may be there already.)
            this._manager.hover?.sync();
        });
        timeline.start();
    }

    // Off the screen: moves to the other side, and comes in there.
    _slideIn(window, state) {
        const {slide} = state;
        state.spot = slide.target;
        this._rest(window, state);
        slide.phase = 'in';
        slide.edge = slide.target.h ?? slide.target.v;
        [slide.x, slide.y] = this._offScreen(window, state, slide.edge);
        this._drawSlide(window, state);
        this._runSlide(window, state, SLIDE_IN_TIME, Clutter.AnimationMode.EASE_OUT_CUBIC);
    }

    _drawSlide(window, state) {
        const actor = window.get_compositor_private();
        if (!actor)
            return;
        const {slide, area} = state;
        // Mutter doesn't draw what is under an opaque window, clipped or
        // not: the monitor next to it would show garbage there.
        if (actor.opacity === 255)
            actor.opacity = SLIDE_OPACITY;
        actor.set({translation_x: slide.x, translation_y: slide.y});
        actor.set_clip(area.x - actor.x - slide.x, area.y - actor.y - slide.y,
            area.width, area.height);
    }

    // Leaves it where the window is.
    _stopSlide(window, state) {
        if (!state.slide)
            return;
        state.slide.timeline?.stop();
        state.slide = null;
        const actor = window.get_compositor_private();
        if (!actor)
            return;
        actor.set({translation_x: 0, translation_y: 0});
        actor.remove_clip();
        if (actor.opacity === SLIDE_OPACITY)
            actor.opacity = 255;
    }

    _finishSlides() {
        for (const [window, state] of this._states) {
            const {slide} = state;
            if (!slide)
                continue;
            this._stopSlide(window, state);
            if (slide.phase === 'out') {
                state.spot = slide.target;
                this._rest(window, state);
            }
        }
    }

    // --- where it rests -----------------------------------------------------

    // Takes note of the window's monitor. False if it has none.
    _locate(window, state) {
        const monitor = Main.layoutManager.monitors[window.get_monitor()];
        if (!monitor)
            return false;
        const {x, y, width, height} = monitor;
        state.monitor = monitor.index;
        state.area = {x, y, width, height};
        return true;
    }

    // Whether the monitor is still where it was (mutter moves the windows
    // before the layout manager and we hear of a change).
    _located(state) {
        if (!state.area || state.monitor < 0 ||
            state.monitor >= global.display.get_n_monitors())
            return false;
        const now = global.display.get_monitor_geometry(state.monitor);
        const {area} = state;
        return now.x === area.x && now.y === area.y &&
            now.width === area.width && now.height === area.height;
    }

    // How far down the top bar reaches on the window's monitor, as drawn
    // now. For a PiP on one workspace the bar as it is there: what it was
    // last, while a switch or the overview moves the bar for others.
    _topInset(window, state) {
        if (state.monitor !== Main.layoutManager.primaryIndex || !this._box)
            return (state.inset = 0);
        if (!window.is_on_all_workspaces() &&
            (SwitchProgress.driven(state.monitor) || !this._manager.isShown(window)))
            return state.inset;
        const bottom = this._box.visible
            ? this._box.y + this._box.height + this._box.translation_y : -Infinity;
        state.inset = Math.max(0, Math.round(bottom - state.area.y));
        return state.inset;
    }

    // Where a window of this size can have its top left corner.
    _bounds(window, state, width, height) {
        const {area} = state;
        const gap = this._gap
            ? GAP * St.ThemeContext.get_for_stage(global.stage).scale_factor : 0;
        const x1 = area.x + gap;
        const y1 = area.y + this._topInset(window, state) + gap;
        return {
            x1, y1,
            x2: Math.max(x1, area.x + area.width - gap - width),
            y2: Math.max(y1, area.y + area.height - gap - height),
        };
    }

    _restingPlace(window, state, width, height, spot = state.spot) {
        const {x1, y1, x2, y2} = this._bounds(window, state, width, height);
        const along = {left: x1, right: x2, top: y1, bottom: y2};
        return {
            x: Math.round(along[spot.h] ?? Math.clamp(spot.x, x1, x2)),
            y: Math.round(along[spot.v] ?? Math.clamp(spot.y, y1, y2)),
        };
    }

    // The spot for a window at (x, y), moving that fast.
    _spotAt(window, state, {x, y, width, height}, velocity = {x: 0, y: 0}) {
        return pickSpot({x, y}, velocity,
            this._bounds(window, state, width, height),
            Math.min(state.area.width, state.area.height) * CORNER_SHARE,
            this._mode === 'corners');
    }

    // Where the other PiPs of its monitor rest, or are about to.
    _others(window, state) {
        return [...this._states]
            .map(([w, s]) => [w, s, s.slide?.phase === 'out' ? s.slide.target : s.spot])
            .filter(([w, s, spot]) => w !== window && spot && s.monitor === state.monitor)
            .map(([w, s, spot]) => {
                const f = w.get_frame_rect();
                return {
                    ...this._restingPlace(w, s, f.width, f.height, spot),
                    width: f.width, height: f.height,
                };
            });
    }

    // The last spot used or a corner, the first with no other PiP there.
    _openingSpot(window, state) {
        const {width, height} = window.get_frame_rect();
        const others = this._others(window, state);
        const last = this._lastSpot;
        const usable = last && (this._mode !== 'corners' || (last.h && last.v));
        const spots = [...usable ? [last] : [], ...CORNERS];
        const free = spots.find(spot => {
            const place = this._restingPlace(window, state, width, height, spot);
            return !others.some(o => overlaps(o, {...place, width, height}));
        });
        return {...free ?? spots[0]};
    }

    // --- moving it ----------------------------------------------------------

    // Whether we decide where it is now.
    _holds(window, state) {
        return !!state.spot && !state.grab && !state.untiling &&
            !window.is_fullscreen() && !filled(window) && this._located(state);
    }

    // mutter asks where the window may go.
    _constrain(window, info) {
        const state = this._states.get(window);
        if (!state || window.is_fullscreen())
            return true;
        if (state.grab && this._snaps) {
            // Tiled by letting go near an edge: stays as it is.
            if (!filled(window))
                state.grab.filled = false;
            else if (!state.grab.filled)
                state.untiling = true;
        }
        if (state.untiling) {
            info.set_rect(window.get_frame_rect());
            return true;
        }
        if (!this._holds(window, state))
            return true;
        const rect = info.new_rect;
        if (rect.width <= 0 || rect.height <= 0)
            return true;
        // Moved to another monitor (a shortcut, dropped on a workspace
        // there): settles on that one.
        if (!state.flight && !this._placing &&
            global.display.get_monitor_index_for_rect(rect) !== state.monitor) {
            this._queueRedock(window);
            return true;
        }
        const {x, y} = state.flight ?? this._restingPlace(window, state, rect.width, rect.height);
        info.set_rect(new Mtk.Rectangle({
            x: Math.round(x), y: Math.round(y), width: rect.width, height: rect.height,
        }));
        return true;
    }

    // Leaving full screen, the window is as large as the screen until its app
    // has drawn it smaller. Moved before that (the top bar coming back does),
    // mutter would keep it that large: _place() waits until then.
    _onFullscreen(window, state) {
        this._stopRestoring(state);
        if (window.is_fullscreen())
            return;
        state.restoring = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESTORE_TIMEOUT, () => {
            state.restoring = 0;
            this._follow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopRestoring(state) {
        if (state.restoring)
            GLib.source_remove(state.restoring);
        state.restoring = 0;
    }

    _place(window, x, y) {
        if (this._states.get(window)?.restoring)
            return;
        const frame = window.get_frame_rect();
        x = Math.round(x);
        y = Math.round(y);
        if (frame.x === x && frame.y === y)
            return;
        this._placing = true;
        window.move_frame(true, x, y);
        this._placing = false;
        // (After the move: the window's actor moves after position-changed.)
        this._manager.overviewLayer?.layout();
    }

    _rest(window, state) {
        state.flight = null;
        const {width, height} = window.get_frame_rect();
        const {x, y} = this._restingPlace(window, state, width, height);
        this._place(window, x, y);
    }

    // The resting ones follow the top bar (and their own size). The gliding
    // ones do as they glide, and one just moved to another monitor is about
    // to: following here would take it back.
    _follow() {
        for (const [window, state] of this._states) {
            if (!state.flight && !state.redocking && this._holds(window, state))
                this._rest(window, state);
        }
    }

    // Picks the spot for where the window is and how fast it moves, and
    // glides there.
    _settle(window, state, velocity = {x: 0, y: 0}) {
        if (window.is_fullscreen() || filled(window) || !this._locate(window, state))
            return;
        state.spot = this._spotAt(window, state, window.get_frame_rect(), velocity);
        this._lastSpot = {...state.spot};
        this._glide(window, state, velocity);
    }

    _glide(window, state, velocity = {x: 0, y: 0}) {
        this._stopSlide(window, state);
        if (!St.Settings.get().enable_animations) {
            this._rest(window, state);
            return;
        }
        const {x, y} = window.get_frame_rect();
        state.flight = {x, y, vx: velocity.x, vy: velocity.y, released: false};
        if (this._timeline)
            return;
        this._lastFrame = GLib.get_monotonic_time();
        this._timeline = new Clutter.Timeline({
            actor: global.stage,
            duration: 1000,
            repeat_count: -1,
        });
        this._timeline.connect('new-frame', () => this._onFrame());
        this._timeline.start();
    }

    _onFrame() {
        const now = GLib.get_monotonic_time();
        // (A stalled frame doesn't make it jump.)
        const dt = Math.min((now - this._lastFrame) / 1e6, 0.05);
        this._lastFrame = now;
        let landed = false;
        for (const [window, state] of this._states) {
            if (!state.flight)
                continue;
            if (this._holds(window, state))
                this._fly(window, state, dt);
            else
                state.flight = null;
            landed ||= !state.flight;
        }
        // (Under the pointer it may have to go on.)
        if (landed)
            this._manager.hover?.sync();
        if (![...this._states.values()].some(state => state.flight))
            this._stopTimeline();
    }

    _stopTimeline() {
        this._timeline?.stop();
        this._timeline = null;
    }

    _fly(window, state, dt) {
        const {flight} = state;
        const frame = window.get_frame_rect();

        // Pressed (again, since it was let go of), or held with Super: it
        // waits under the pointer, for a click or to be moved.
        const [px, py, mods] = global.get_pointer();
        if (this._manager.hover?.holds(window)) {
            flight.vx = flight.vy = 0;
            return;
        }
        if (!(mods & BUTTONS_MASK)) {
            flight.released = true;
        } else if (flight.released && !this._manager.hover?.letsThrough(window) &&
            overlaps(frame, {x: px, y: py, width: 1, height: 1})) {
            flight.vx = flight.vy = 0;
            return;
        }

        const target = this._restingPlace(window, state, frame.width, frame.height);
        const {x1, y1, x2, y2} = this._bounds(window, state, frame.width, frame.height);
        const decay = Math.exp(-STIFFNESS * dt);
        // One step of the spring, stopped at the edges (let go of beyond
        // one, it comes back from there).
        const step = (at, v, to, low, high) => {
            const pull = v + STIFFNESS * (at - to);
            const next = to + (at - to + pull * dt) * decay;
            const stopped = Math.clamp(next, Math.min(low, at), Math.max(high, at));
            return [stopped, stopped === next ? (v - STIFFNESS * pull * dt) * decay : 0];
        };
        [flight.x, flight.vx] = step(flight.x, flight.vx, target.x, x1, x2);
        [flight.y, flight.vy] = step(flight.y, flight.vy, target.y, y1, y2);
        if (Math.hypot(flight.x - target.x, flight.y - target.y) < 0.5 &&
            Math.hypot(flight.vx, flight.vy) < 10)
            this._rest(window, state);
        else
            this._place(window, flight.x, flight.y);
    }

    // --- moved by the user --------------------------------------------------

    _onGrabBegin(window, op) {
        const state = this._states.get(window);
        if (!state)
            return;
        state.flight = null;
        this._stopSlide(window, state);
        state.grab = {
            start: window.get_frame_rect(),
            samples: [],
            filled: filled(window),
        };
        if (!MOVE_OPS.includes(op))
            return;
        const {samples} = state.grab;
        global.stage.connectObject('before-update', () => {
            samples.push(this._sample(window));
            while (samples[0].time < samples.at(-1).time - VELOCITY_WINDOW)
                samples.shift();
        }, state.grab);
    }

    // The pointer rather than the window: mutter holds a moved window back
    // at the edges. (A touch doesn't move the pointer: then the window.)
    _sample(window) {
        const [px, py] = global.get_pointer();
        const {x, y} = window.get_frame_rect();
        return {time: GLib.get_monotonic_time() / 1000, px, py, x, y};
    }

    _velocity(window, samples) {
        const end = this._sample(window);
        const start = samples.find(s => end.time - s.time <= VELOCITY_WINDOW);
        if (!start || end.time - start.time < 1)
            return {x: 0, y: 0};
        let [dx, dy] = [end.px - start.px, end.py - start.py];
        if (dx === 0 && dy === 0)
            [dx, dy] = [end.x - start.x, end.y - start.y];
        const seconds = (end.time - start.time) / 1000;
        const speed = Math.hypot(dx, dy) / seconds;
        const scale = Math.min(1, MAX_VELOCITY / Math.max(speed, 1)) / seconds;
        return {x: dx * scale, y: dy * scale};
    }

    _onGrabEnd(window, op) {
        const state = this._states.get(window);
        const grab = state?.grab;
        if (!grab)
            return;
        global.stage.disconnectObject(grab);
        state.grab = null;

        const frame = window.get_frame_rect();
        const velocity = this._velocity(window, grab.samples);
        const finish = () => {
            if (window.is_fullscreen() || filled(window))
                return;
            const moved = frame.x !== grab.start.x || frame.y !== grab.start.y;
            if (!this._snaps && (moved || !state.spot)) {
                state.spot = null;
                return;
            }
            if (!MOVE_OPS.includes(op) && state.spot) {
                // Resized: back to its edges, at its new place along them.
                state.spot.x = frame.x;
                state.spot.y = frame.y;
                this._glide(window, state);
            } else if (state.spot && !moved) {
                // Only clicked, or cancelled.
                this._glide(window, state);
            } else {
                this._settle(window, state, velocity);
            }
        };
        if (!state.untiling) {
            finish();
            return;
        }
        // After mutter is done with the move, before anything is drawn.
        this._later(Meta.LaterType.RESIZE, window, () => {
            window.unmaximize();
            state.untiling = false;
            finish();
        });
    }

    // Its monitor changed: the same edges there.
    _queueRedock(window) {
        const state = this._states.get(window);
        if (!state || state.redocking)
            return;
        state.redocking = true;
        this._later(Meta.LaterType.BEFORE_REDRAW, window, () => {
            state.redocking = false;
            this._stopSlide(window, state);
            if (state.grab || state.untiling || !this._locate(window, state))
                return;
            if (state.spot && !window.is_fullscreen() && !filled(window))
                this._glide(window, state);
        });
    }

    // Runs fn in a later, unless the window is gone by then.
    _later(type, window, fn) {
        const state = this._states.get(window);
        const id = global.compositor.get_laters().add(type, () => {
            this._laters.delete(id);
            if (this._states.get(window) === state)
                fn();
            return false;
        });
        this._laters.add(id);
    }

    destroy() {
        this._stopTimeline();
        for (const id of this._laters)
            global.compositor.get_laters().remove(id);
        this._laters.clear();
        for (const window of [...this._states.keys()])
            this.remove(window);
        this._box?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.virtualWorkspaces?.disconnectObject(this);
        Main.overview.disconnectObject(this);
        global.display.disconnectObject(this);
    }
}
