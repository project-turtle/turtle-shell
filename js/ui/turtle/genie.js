// turtle-shell: a macOS-like "genie" minimize. The window is sucked into
// its dock icon (and grows back out of it on unminimize) as one flat
// four-cornered shape: no mesh, no shader, no offscreen copy. Like the
// stock minimize it only changes the window actor's transform and opacity,
// so it costs no more to draw.
//
// The shape (quadAt()): the window's top and bottom edges stay horizontal
// and each moves on its own, so the window becomes a trapezoid. It is one
// continuous motion: every corner speeds up once and slows down once, with
// no pause between "narrowing" and "sliding".
//  - The edge facing the icon (the bottom one, with the dock at the bottom)
//    leads. It follows one curved path toward the icon: narrowing runs
//    ahead of the glide down (`squeeze` bends the path), both driven by the
//    same eased progress, so the narrowing hands over to the glide without
//    stopping.
//  - The far edge starts `lead` later and is dragged along behind,
//    narrowing as it comes down and held back a little more on the way
//    (`stretch`), so the window stretches out vertically.
//  - The leading edge is kept from getting much narrower than `1 - taper`
//    of the far one (a soft limit, so it slows into it rather than hitting
//    it): a flat picture squeezed into a steep trapezoid looks like a sheet
//    tilted far away (see below). The limit lets go as the far edge
//    arrives, so both end exactly on the icon.
//  - The window fades out over the end (`fade-start`).
// Unminimize plays the same thing backwards: the top comes out first.
//
// How a trapezoid is drawn: no 2D (affine) transform makes one, and a
// projective 4x4 matrix would, but Clutter's paint volume code
// (_clutter_paint_volume_transform(), used for culling and for the window
// group's damage) ignores a matrix's w row, so the window would be culled
// or leave trails. Instead the window is tilted in 3D (an affine matrix
// with z) so that the stage's own perspective camera (fovy 60°, the 2D
// plane at distance D = height / (2 tan 30°)) projects its corners exactly
// onto the trapezoid (matrixFor()). The picture inside therefore looks
// like a tilted sheet rather than a linear stretch.
//
// Settings: org.gnome.shell.turtle.minimize-animation (Turtle Settings →
// Windows → Minimize: Genie / Scale and its Advanced subpage, read at the
// start of each animation). Hooked from windowManager.js's
// _minimizeWindow()/_unminimizeWindow() for windows with a dock icon.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';

import {adjustAnimationTime} from '../../misc/animationUtils.js';

const SCHEMA = 'org.gnome.shell.turtle.minimize-animation';

// The leading and trailing edges' widths never differ by more than this
// factor, whatever `taper` says: it keeps the tilted plane within the
// stage camera's near and far planes (see matrixFor()).
const MAX_EDGE_RATIO = 20;

let _settings;
let _settingsLooked = false;

/** @type {Map<Clutter.Actor, {timeline: Clutter.Timeline}>} */
const _running = new Map();

function _getSettings() {
    if (!_settingsLooked) {
        _settingsLooked = true;
        if (Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true))
            _settings = new Gio.Settings({schema_id: SCHEMA});
    }
    return _settings ?? null;
}

function _params() {
    const settings = _getSettings();
    if (!settings || settings.get_string('effect') !== 'genie')
        return null;
    return {
        duration: settings.get_int('duration'),
        lead: settings.get_double('lead'),
        squeeze: settings.get_double('squeeze'),
        stretch: settings.get_double('stretch'),
        taper: settings.get_double('taper'),
        fadeStart: settings.get_double('fade-start'),
    };
}

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = x => (1 - Math.cos(Math.PI * x)) / 2;
// A smooth max(x, 0) (softplus).
const softplus = x => x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x));

// How gently the taper limit takes hold, in units of horizontal progress.
const TAPER_SOFTNESS = 0.15;

/**
 * The window's shape at time `t` of a minimize (0: the window, 1: the icon).
 *
 * @param {number} t - 0..1
 * @param {{x, y, width, height}} win - the window, in stage coordinates
 * @param {{x, y, width, height}} icon - the dock icon, in stage coordinates
 * @param {object} params - lead, squeeze, stretch, taper (see the schema)
 * @returns {number[][]} top-left, top-right, bottom-right, bottom-left
 */
export function quadAt(t, win, icon, params) {
    const {lead, squeeze, stretch, taper} = params;
    const down = icon.y + icon.height / 2 >= win.y + win.height / 2;
    const span = Math.max(1 - lead, 1e-3);
    const winCx = win.x + win.width / 2;
    const iconCx = icon.x + icon.width / 2;
    // The path's bend: horizontal progress 1 - (1 - q)^n runs ahead,
    // vertical progress q^n behind, for one eased progress q.
    const n = 1 + 2 * squeeze;

    const leadQ = easeInOut(clamp(t / span));
    const trailQ = easeInOut(clamp((t - lead) / span));
    const trailH = 1 - (1 - trailQ) ** n;
    const trailV = trailQ - stretch * Math.sin(Math.PI * trailQ);
    let leadH = 1 - (1 - leadQ) ** n;
    const leadV = leadQ ** n;

    // Taper: the leading edge's width 1 - (1 - r) h (as a share of the
    // window's) stays above (1 - taper) of the trailing edge's, i.e. its
    // horizontal progress below `hMax`, softly; the limit lets go as the
    // trailing edge arrives.
    const r = Math.min(icon.width / win.width, 1 - 1e-3);
    const cap = Math.min(taper, 0.95);
    const hMax = (1 - (1 - cap) * (1 - (1 - r) * trailH)) / (1 - r);
    const d = TAPER_SOFTNESS;
    const capped = leadH - d * (softplus((leadH - hMax) / d) - softplus(-hMax / d));
    leadH = lerp(capped, leadH, trailH ** 3);

    const edgeAt = (h, v, y0, y1) =>
        [lerp(winCx, iconCx, h), lerp(win.width, icon.width, h), lerp(y0, y1, v)];
    const [topH, topV, bottomH, bottomV] = down
        ? [trailH, trailV, leadH, leadV] : [leadH, leadV, trailH, trailV];
    const top = edgeAt(topH, topV, win.y, icon.y);
    const bottom = edgeAt(bottomH, bottomV, win.y + win.height, icon.y + icon.height);

    // Keep the tilted plane within the camera's range (see matrixFor()).
    const [leading, trailing] = down ? [bottom, top] : [top, bottom];
    if (leading[1] < trailing[1] / MAX_EDGE_RATIO)
        leading[1] = trailing[1] / MAX_EDGE_RATIO;
    if (trailing[1] < leading[1] / MAX_EDGE_RATIO)
        trailing[1] = leading[1] / MAX_EDGE_RATIO;

    // Never upside down or flat.
    if (bottom[2] < top[2] + 1) {
        const mid = (top[2] + bottom[2]) / 2;
        top[2] = mid - 0.5;
        bottom[2] = mid + 0.5;
    }
    for (const e of [top, bottom])
        e[1] = Math.max(e[1], 1);

    return [
        [top[0] - top[1] / 2, top[2]],
        [top[0] + top[1] / 2, top[2]],
        [bottom[0] + bottom[1] / 2, bottom[2]],
        [bottom[0] - bottom[1] / 2, bottom[2]],
    ];
}

/**
 * The actor transform (relative to its allocation's origin) that the stage
 * camera projects onto `quad`, as column-major floats for
 * Graphene.Matrix.init_from_float(); null for a degenerate quad.
 *
 * @param {number[][]} quad - stage coordinates, see quadAt()
 * @param {number} width - the actor's width
 * @param {number} height - the actor's height
 * @param {number[]} origin - the actor's allocation origin in the stage
 * @param {{width, height, fovy}} stage - the stage size and its camera's
 *   vertical field of view, in degrees
 * @returns {number[]|null}
 */
export function matrixFor(quad, width, height, origin, stage) {
    // The homography from the unit square onto the quad (Heckbert):
    // x = (a u + b v + c) / w, y = (d u + e v + f) / w, w = g u + h v + 1.
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
    const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-6 || width <= 0 || height <= 0)
        return null;
    const g = (dx3 * dy2 - dx2 * dy3) / den;
    const h = (dx1 * dy3 - dx3 * dy1) / den;
    const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, c = x0;
    const d = y1 - y0 + g * y1, e = y3 - y0 + h * y3, f = y0;

    const ws = [1, 1 + g, 1 + g + h, 1 + h];
    const wMin = Math.min(...ws), wMax = Math.max(...ws);
    if (wMin <= 1e-6)
        return null;

    // A point P = (X, Y, Z) shows on screen at C + (P.xy - C) D / (D - Z).
    // With Z = D (1 - k w) and P.xy = C + k (N - C w) it lands on N / w for
    // any k > 0; k = 1 / sqrt(wMin wMax) puts the plane as far in front of
    // the stage plane as behind it, in ratio.
    const k = 1 / Math.sqrt(wMin * wMax);
    const D = stage.height / (2 * Math.tan(stage.fovy * Math.PI / 360));
    const cx = stage.width / 2, cy = stage.height / 2;

    const Xu = k * (a - cx * g), Xv = k * (b - cx * h), X0 = cx + k * (c - cx);
    const Yu = k * (d - cy * g), Yv = k * (e - cy * h), Y0 = cy + k * (f - cy);
    const Zu = -D * k * g, Zv = -D * k * h, Z0 = D * (1 - k);

    return [
        Xu / width, Yu / width, Zu / width, 0,
        Xv / height, Yv / height, Zv / height, 0,
        0, 0, 1, 0,
        X0 - origin[0], Y0 - origin[1], Z0, 1,
    ];
}

/**
 * The stage size and its camera's field of view, for matrixFor().
 *
 * @returns {{width: number, height: number, fovy: number}}
 */
export function stageCamera() {
    let fovy = 60;
    try {
        fovy = global.stage.get_perspective().fovy || 60;
    } catch {}
    return {width: global.stage.width, height: global.stage.height, fovy};
}

function _opacityAt(t, fadeStart) {
    if (fadeStart >= 1)
        return 1;
    const x = 1 - clamp((t - fadeStart) / (1 - fadeStart));
    return x * x * (3 - 2 * x);
}

function _run(actor, iconRect, forward, onDone) {
    const params = _params();
    if (!params)
        return false;

    stop(actor);

    const [px, py] = actor.get_parent()?.get_transformed_position() ?? [0, 0];
    const origin = [px + actor.x, py + actor.y];
    const win = {x: origin[0], y: origin[1], width: actor.width, height: actor.height};
    const icon = {
        x: iconRect.x, y: iconRect.y,
        width: Math.max(iconRect.width, 1), height: Math.max(iconRect.height, 1),
    };
    if (win.width < 1 || win.height < 1)
        return false;
    const stage = stageCamera();
    const matrix = new Graphene.Matrix();

    const apply = t => {
        const floats = matrixFor(quadAt(t, win, icon, params),
            win.width, win.height, origin, stage);
        if (floats) {
            matrix.init_from_float(floats);
            actor.set_transform(matrix);
        }
        actor.opacity = Math.round(255 * _opacityAt(t, params.fadeStart));
    };

    actor.set_scale(1, 1);
    actor.set_pivot_point(0, 0);
    apply(forward ? 0 : 1);
    if (!forward)
        actor.show();

    const duration = adjustAnimationTime(params.duration);
    if (duration <= 0) {
        onDone();
        return true;
    }

    const timeline = new Clutter.Timeline({actor, duration});
    timeline.connect('new-frame', () => {
        const p = timeline.get_progress();
        apply(forward ? p : 1 - p);
    });
    timeline.connect('stopped', () => {
        if (_running.get(actor)?.timeline !== timeline)
            return;
        _running.delete(actor);
        onDone();
    });
    _running.set(actor, {timeline});
    timeline.start();
    return true;
}

/**
 * Starts a genie minimize of a window actor into `iconRect`.
 *
 * @param {Meta.WindowActor} actor - the window's actor
 * @param {Mtk.Rectangle} iconRect - its dock icon, in stage coordinates
 * @param {Function} onDone - called once at the end (also when stopped)
 * @returns {boolean} false when the genie is off: animate it otherwise
 */
export function minimize(actor, iconRect, onDone) {
    return _run(actor, iconRect, true, onDone);
}

/**
 * Starts a genie unminimize out of `iconRect`. Shows the actor.
 *
 * @param {Meta.WindowActor} actor - the window's actor
 * @param {Mtk.Rectangle} iconRect - its dock icon, in stage coordinates
 * @param {Function} onDone - called once at the end (also when stopped)
 * @returns {boolean} false when the genie is off: animate it otherwise
 */
export function unminimize(actor, iconRect, onDone) {
    if (!_params())
        return false;
    const rect = actor.meta_window.get_buffer_rect();
    actor.set_position(rect.x, rect.y);
    return _run(actor, iconRect, false, onDone);
}

/**
 * @param {Clutter.Actor} actor
 * @returns {number} how long the genie running on `actor` takes, in
 *   milliseconds (0 when none runs)
 */
export function runningDuration(actor) {
    return _running.get(actor)?.timeline.get_duration() ?? 0;
}

/**
 * Stops a running genie (without calling its onDone) and resets the
 * actor's transform. Safe to call for any actor.
 *
 * @param {Clutter.Actor} actor - a window actor
 */
export function stop(actor) {
    const running = _running.get(actor);
    _running.delete(actor);
    running?.timeline.stop();
    if (actor.transform_set)
        actor.set_transform(null);
}
