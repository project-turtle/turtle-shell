// turtle-shell: the seam, a bar drawn where two workspaces meet while a
// monitor's desktop slides from one workspace to the next
// (virtualWorkspaces.js _buildAnimation()). Mostly for when the wallpaper
// stays still (wallpaper-slide off): the workspaces still sit right next to
// each other, the seam is drawn over their edges.
//
// Its path, for one boundary crossing the monitor (s: how far the
// workspaces have moved, 0..width), here for a switch to the next workspace
// (it comes in from the right; mirrored for the previous one):
//  - it grows out of the edge the next workspace comes from, stuck to it:
//    growth × s, eased (start easing), up to the stuck width;
//  - then (a quarter of the way at the latest) it lets go and slides across
//    to the far edge (slide easing). It doesn't follow the real boundary
//    exactly: it starts behind it, meets it halfway and arrives ahead of it.
//    While sliding it grows on, from the stuck width up to the sliding width,
//    and back down before the far edge;
//  - there it sticks again and shrinks into the edge.
// Growing uses the start easing, shrinking the end easing (forward in time:
// ease-in shrinks slowly at first). Its width is the smaller of the two, so
// different easings never make it jump.
// With seam-wallpaper-follows (and wallpaper-slide on) the two wallpaper
// copies meet at the seam's middle instead of at the real boundary.
//
// All development settings (keys seam-* in org.gnome.shell.turtle), read
// when a switch starts; Settings → Window Management → Seam Look.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';

// It lets go of the edge by this part of the way at the latest.
const LET_GO_BY = 0.25;

export const EASINGS = {
    'linear': t => t,
    'ease-in-quad': t => t * t,
    'ease-out-quad': t => 1 - (1 - t) * (1 - t),
    'ease-in-out-quad': t => t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2,
    'ease-in-cubic': t => t ** 3,
    'ease-out-cubic': t => 1 - (1 - t) ** 3,
    'ease-in-out-cubic': t => t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2,
    'ease-in-out-sine': t => -(Math.cos(Math.PI * t) - 1) / 2,
};

/**
 * Reads the seam's settings.
 *
 * @param {boolean} slideWallpaper whether the wallpaper slides this time
 * @returns {object|null} the options, or null when no seam is drawn
 */
export function readOptions(slideWallpaper) {
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    if (!settings.get_boolean('seam'))
        return null;
    if (slideWallpaper && !settings.get_boolean('seam-with-wallpaper-slide'))
        return null;
    const [ok, color] = Cogl.Color.from_string(settings.get_string('seam-color'));
    return {
        stuckWidth: settings.get_int('seam-stuck-width'),
        slidingWidth: settings.get_int('seam-sliding-width'),
        growth: settings.get_double('seam-growth'),
        startEasing: EASINGS[settings.get_string('seam-start-easing')] ?? EASINGS.linear,
        endEasing: EASINGS[settings.get_string('seam-end-easing')] ?? EASINGS.linear,
        slideEasing: EASINGS[settings.get_string('seam-slide-easing')] ?? EASINGS.linear,
        opacity: settings.get_double('seam-opacity'),
        color: ok ? color : new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 255}),
        wallpaperFollows: slideWallpaper && settings.get_boolean('seam-wallpaper-follows'),
    };
}

// Grows from `from` to `to` over a distance d (px) moved.
function grow(d, from, to, growth, ease) {
    if (to <= from || growth <= 0)
        return from;
    const t = Math.min(growth * Math.max(d, 0) / (to - from), 1);
    return from + (to - from) * ease(t);
}

// Its width d px from an edge, s0 where it lets go of the edge.
function widthFrom(d, s0, options, ease) {
    const stuck = Math.max(options.stuckWidth, 0);
    if (d <= s0)
        return grow(d, 0, stuck, options.growth, ease);
    const w0 = grow(s0, 0, stuck, options.growth, ease);
    return grow(d - s0, w0, Math.max(options.slidingWidth, w0), options.growth, ease);
}

/**
 * Where the seam is for one boundary crossing the monitor.
 *
 * @param {number} s how far the workspaces moved (0..width): 0 when the
 *   boundary is at the right edge, width at the left edge
 * @param {number} width the monitor's width
 * @param {object} options from readOptions()
 * @returns {{left: number, width: number}} in monitor coordinates
 */
export function geometry(s, width, options) {
    const stuck = Math.max(options.stuckWidth, 0);
    // Where it lets go of the edge: at the stuck width, or a quarter of the
    // way at the latest so there is always a slide (it lets go narrower).
    const latest = width * LET_GO_BY;
    const s0 = options.growth > 0 ? Math.min(stuck / options.growth, latest) : latest;
    // Shrinking, forward in time, is growing backwards from the far edge.
    const shrinkEasing = t => 1 - options.endEasing(1 - t);
    const w = Math.min(
        widthFrom(s, s0, options, options.startEasing),
        widthFrom(width - s, s0, options, shrinkEasing));
    // 0 while stuck to the right edge, 1 once stuck to the left one.
    let u = 0;
    if (s >= width - s0)
        u = 1;
    else if (s > s0)
        u = options.slideEasing((s - s0) / (width - 2 * s0));
    return {left: (width - w) * (1 - u), width: w};
}

export class Seam {
    /**
     * @param {Clutter.Actor} parent the switch overlay, clipped to the monitor
     * @param {number} width the monitor's width
     * @param {number} height the monitor's height
     * @param {object} options from readOptions()
     */
    constructor(parent, width, height, options) {
        this._width = width;
        this._options = options;
        this._origin = 0;
        this.actor = new Clutter.Actor({
            name: 'turtle-vws-switch-seam',
            height,
            background_color: options.color,
            opacity: Math.round(Math.clamp(options.opacity, 0, 1) * 255),
            visible: false,
            reactive: false,
        });
        parent.add_child(this.actor);
    }

    /**
     * Sets the workspace the switch starts from (its progress). Boundaries
     * past it are crossed going forward (the seam starts at the right
     * edge), the ones before it going back (it starts at the left edge).
     *
     * @param {number} progress
     */
    setOrigin(progress) {
        this._origin = progress;
    }

    /**
     * Places the seam for the strip's progress (in workspaces).
     *
     * @param {number} progress
     * @param {number} count the number of workspaces in the strip
     * @returns {number} how far the seam's middle is from the real boundary
     *   (px, positive: to the right), 0 when there is none
     */
    update(progress, count) {
        const k = Math.floor(progress);
        const frac = progress - k;
        if (frac < 1e-6 || k < 0 || k >= count - 1) {
            this.actor.hide();
            return 0;
        }
        const W = this._width;
        // The boundary between workspaces k and k + 1, s px from the right.
        const s = frac * W;
        const forward = Math.round(this._origin) <= k;
        let {left, width} = geometry(forward ? s : W - s, W, this._options);
        if (!forward)
            left = W - left - width;
        this.actor.set_position(left, 0);
        this.actor.width = width;
        this.actor.visible = width > 0.01;
        return width > 0.01 ? left + width / 2 - (W - s) : 0;
    }
}
