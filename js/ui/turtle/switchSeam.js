// turtle-shell: the seam, a bar drawn where two workspaces meet while a
// monitor's desktop slides from one workspace to the next
// (virtualWorkspaces.js _buildAnimation()). The workspaces still sit right
// next to each other: the seam is drawn over their edges.
//
// For one boundary crossing the monitor (s: how far the workspaces have
// moved, 0..width), the seam:
//  - grows out of the edge the next workspace comes from, stuck to it, as
//    fast as the workspaces move, up to its width (seam-width);
//  - lets go and slides across to the far edge at an even speed. It doesn't
//    follow the real boundary exactly: it starts behind it, meets it halfway
//    and arrives ahead of it;
//  - sticks to the far edge and shrinks into it.
// The path is the same whichever way the switch goes.
//
// Black, or with seam-tint (org.gnome.shell.turtle.tint) the shell's tinted
// overview color.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';

import * as DynamicColors from './dynamicColors.js';

// It lets go of the edge by this part of the way at the latest, so a wide
// seam on a narrow monitor still slides (it lets go narrower).
const LET_GO_BY = 0.25;

const TINT_SCHEMA = 'org.gnome.shell.turtle.tint';

/**
 * Where the seam is for one boundary crossing the monitor.
 *
 * @param {number} s how far the workspaces moved (0..width): 0 when the
 *   boundary is at the right edge, width at the left edge
 * @param {number} width the monitor's width
 * @param {number} size the seam's width (seam-width)
 * @returns {{left: number, width: number}} in monitor coordinates
 */
export function geometry(s, width, size) {
    const s0 = Math.min(Math.max(size, 0), width * LET_GO_BY);
    const w = Math.max(Math.min(s, s0, width - s), 0);
    // 0 while stuck to the right edge, 1 once stuck to the left one.
    const u = Math.clamp((s - s0) / (width - 2 * s0), 0, 1);
    return {left: (width - w) * (1 - u), width: w};
}

// Black, or the tinted overview color with seam-tint on.
function seamColor() {
    const black = new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 255});
    if (!DynamicColors.isAvailable())
        return black;
    const settings = new Gio.Settings({schema_id: TINT_SCHEMA});
    if (!settings.settings_schema.has_key('seam-tint') || !settings.get_boolean('seam-tint'))
        return black;
    return DynamicColors.getManager()?.getShellColors()?.seam ?? black;
}

export class Seam {
    /**
     * @param {Clutter.Actor} parent the switch overlay, clipped to the monitor
     * @param {number} width the monitor's width
     * @param {number} height the monitor's height
     * @param {number} size the seam's width (seam-width)
     */
    constructor(parent, width, height, size) {
        this._width = width;
        this._size = size;
        this.actor = new Clutter.Actor({
            name: 'turtle-vws-switch-seam',
            height,
            background_color: seamColor(),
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
     */
    update(progress, count) {
        const k = Math.floor(progress);
        const frac = progress - k;
        if (frac < 1e-6 || k < 0 || k >= count - 1) {
            this.actor.hide();
            return;
        }
        const {left, width} = geometry(frac * this._width, this._width, this._size);
        this.actor.set_position(left, 0);
        this.actor.width = width;
        this.actor.visible = width > 0.01;
    }
}
