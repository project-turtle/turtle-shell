// turtle-shell: the label (tooltip) above a dock icon, with a small arrow
// under it pointing at the icon.
//
// The box and the arrow are one shape: the label draws its background and
// border along a single outline, and blur.js cuts the blur and the shadow to
// the same one (Blur.setArrow()). The label's size includes the arrow (its
// bottom padding makes room for it).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Blur from './blur.js';

export const DockLabel = GObject.registerClass(
class TurtleDockLabel extends St.Label {
    _init() {
        super._init({style_class: 'dash-label turtle-dock-label'});
        this._pointX = null;
        this._arrowX = 0;

        this._shape = new St.DrawingArea();
        this._shape.connect('repaint', () => this._draw());
        this.insert_child_below(this._shape, this.clutter_text);
        this.connect('style-changed', () => this._shape.queue_repaint());
    }

    /** @returns {number} the arrow's middle, in the label's coordinates */
    get arrowX() {
        return this._arrowX;
    }

    /**
     * Points the arrow at a place along the label (by default its middle).
     *
     * @param {number} x - in the label's coordinates
     */
    pointAt(x) {
        if (this._pointX === x)
            return;
        this._pointX = x;
        this.queue_relayout();
    }

    // The outline's measures. The corner radius is the box's (St allows any).
    _geometry() {
        const node = this.get_theme_node();
        const base = node.get_length('-arrow-base');
        const rise = node.get_length('-arrow-rise');
        const [width, height] = this.allocation.get_size();
        const bottom = height - rise;
        const radius = Math.min(node.get_border_radius(St.Corner.BOTTOMLEFT),
            width / 2, bottom / 2);
        return {base, rise, width, bottom, radius};
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);

        const [width, height] = box.get_size();
        this._shape.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));

        const {base, rise, radius} = this._geometry();
        // Not under the box's round ends, if there is room.
        const min = Math.min(radius + base / 2, width / 2);
        const arrowX = Math.clamp(this._pointX ?? width / 2, min, width - min);
        if (this._arrowX !== arrowX) {
            this._arrowX = arrowX;
            this._shape.queue_repaint();
        }
        Blur.setArrow(this, arrowX, base, rise);
    }

    // The box and the arrow in one line, moved inwards by inset.
    _outline(cr, inset) {
        const {base, rise, width, bottom, radius} = this._geometry();
        const half = base / 2;
        const slope = Math.hypot(half, rise);
        const arrowHalf = half + inset * (half - slope) / rise;
        const tip = bottom + rise - inset * slope / half;
        const r = Math.max(radius - inset, 0);
        const [x1, y1, x2, y2] = [inset, inset, width - inset, bottom - inset];

        cr.newPath();
        cr.arc(x1 + r, y1 + r, r, Math.PI, 3 * Math.PI / 2);
        cr.arc(x2 - r, y1 + r, r, 3 * Math.PI / 2, 2 * Math.PI);
        cr.arc(x2 - r, y2 - r, r, 0, Math.PI / 2);
        cr.lineTo(this._arrowX + arrowHalf, y2);
        cr.lineTo(this._arrowX, tip);
        cr.lineTo(this._arrowX - arrowHalf, y2);
        cr.arc(x1 + r, y2 - r, r, Math.PI / 2, Math.PI);
        cr.closePath();
    }

    _draw() {
        const node = this.get_theme_node();
        const cr = this._shape.get_context();

        this._outline(cr, 0);
        cr.setSourceColor(node.get_color('-arrow-background-color'));
        cr.fill();

        const border = node.get_border_width(St.Side.BOTTOM);
        if (border > 0) {
            this._outline(cr, border / 2);
            cr.setLineWidth(border);
            cr.setSourceColor(node.get_color('-arrow-border-color'));
            cr.stroke();
        }
        cr.$dispose();
    }
});
