// turtle-shell: the label (tooltip) above a dock icon, with a small arrow
// under it pointing at the icon.
//
// The arrow is a child drawn just below the label's box, in the label's own
// background and border (from the theme, or blur.js's stylesheet), so it
// shows, hides and moves with the label. The label's size doesn't include it.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

const ARROW_WIDTH = 14;
const ARROW_HEIGHT = 6;

export const DockLabel = GObject.registerClass(
class TurtleDockLabel extends St.Label {
    _init(params) {
        super._init(params);
        this._arrowX = null;

        this._arrow = new St.DrawingArea();
        this._arrow.connect('repaint', () => this._drawArrow());
        this.add_child(this._arrow);
        this.connect('style-changed', () => {
            this.queue_relayout();
            this._arrow.queue_repaint();
        });
    }

    /** @returns {number} how far the arrow reaches below the label */
    get arrowHeight() {
        return ARROW_HEIGHT * this._scale();
    }

    /** @returns {Clutter.Actor} */
    get arrow() {
        return this._arrow;
    }

    /**
     * Points the arrow at a place along the label (by default its middle).
     *
     * @param {number} x - in the label's coordinates
     */
    pointAt(x) {
        if (this._arrowX === x)
            return;
        this._arrowX = x;
        this.queue_relayout();
    }

    _scale() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);

        const node = this.get_theme_node();
        const border = node.get_border_width(St.Side.BOTTOM);
        const width = ARROW_WIDTH * this._scale();
        const [labelWidth, labelHeight] = box.get_size();
        // Not under the label's round ends.
        const radius = Math.min(node.get_border_radius(St.Corner.BOTTOMLEFT), labelHeight / 2);
        const min = Math.min(radius, (labelWidth - width) / 2);
        const x = Math.round(Math.clamp((this._arrowX ?? labelWidth / 2) - width / 2,
            min, labelWidth - width - min));

        // Over the label's bottom border, which stops where the arrow starts.
        const arrowBox = new Clutter.ActorBox();
        arrowBox.set_origin(x, labelHeight - border);
        arrowBox.set_size(width, this.arrowHeight + border);
        this._arrow.allocate(arrowBox);
    }

    _drawArrow() {
        const node = this.get_theme_node();
        const border = node.get_border_width(St.Side.BOTTOM);
        const [width, height] = this._arrow.get_surface_size();
        const cr = this._arrow.get_context();

        const outline = () => {
            cr.moveTo(0, border / 2);
            cr.lineTo(width / 2, height - border);
            cr.lineTo(width, border / 2);
        };

        outline();
        cr.lineTo(width, 0);
        cr.lineTo(0, 0);
        cr.closePath();
        cr.setSourceColor(node.get_background_color());
        cr.fill();

        if (border > 0) {
            outline();
            cr.setLineWidth(border);
            cr.setSourceColor(node.get_border_color(St.Side.BOTTOM));
            cr.stroke();
        }
        cr.$dispose();
    }
});
