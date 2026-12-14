// turtle-shell: the seam, a bar drawn where two workspaces meet while a
// monitor's desktop slides from one workspace to the next
// (virtualWorkspaces.js _buildAnimation()). Mostly for when the wallpaper
// stays still (wallpaper-slide off): the workspaces still sit right next to
// each other, the seam is drawn over their edges.
//
// Its path, for one boundary crossing the monitor (s: how far the
// workspaces have moved, 0..width):
//  - it grows out of the edge the next workspace comes from, stuck to it:
//    growth × s, eased, up to the stuck width;
//  - then (a quarter of the way at the latest) it lets go and slides across to the far edge (slide easing). It
//    doesn't follow the real boundary exactly: it starts behind it, meets it
//    halfway and arrives ahead of it. While sliding it grows on, from the
//    stuck width up to the sliding width, and back down before the far edge;
//  - there it sticks again and shrinks into the edge, mirroring the start.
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
        growthEasing: EASINGS[settings.get_string('seam-growth-easing')] ?? EASINGS.linear,
        slideEasing: EASINGS[settings.get_string('seam-slide-easing')] ?? EASINGS.linear,
        opacity: settings.get_double('seam-opacity'),
        color: ok ? color : new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 255}),
        wallpaperFollows: slideWallpaper && settings.get_boolean('seam-wallpaper-follows'),
    };
}

// Grows from `from` to `to` over a distance d (px) moved.
function grow(d, from, to, options) {
    if (to <= from || options.growth <= 0)
        return from;
    const t = Math.min(options.growth * Math.max(d, 0) / (to - from), 1);
    return from + (to - from) * options.growthEasing(t);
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
    const growStuck = d => grow(d, 0, stuck, options);
    // Where it lets go of the edge: at the stuck width, or a quarter of the
    // way at the latest so there is always a slide (it lets go narrower).
    const latest = width * LET_GO_BY;
    const s0 = options.growth > 0 ? Math.min(stuck / options.growth, latest) : latest;
    const w0 = growStuck(s0);
    if (s <= s0) {
        const w = growStuck(s);
        return {left: width - w, width: w};
    }
    if (s >= width - s0) {
        const w = growStuck(width - s);
        return {left: 0, width: w};
    }
    const u = options.slideEasing((s - s0) / (width - 2 * s0));
    const middle = width - w0 / 2 + (w0 - width) * u;
    const w = grow(Math.min(s - s0, width - s0 - s), w0, Math.max(options.slidingWidth, w0), options);
    return {left: middle - w / 2, width: w};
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
        const s = frac * this._width;
        const {left, width} = geometry(s, this._width, this._options);
        this.actor.set_position(left, 0);
        this.actor.width = width;
        this.actor.visible = width > 0.01;
        return width > 0.01 ? left + width / 2 - (this._width - s) : 0;
    }
}
