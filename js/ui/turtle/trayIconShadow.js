// turtle-shell: the soft round shadow behind each app indicator (tray) icon
// on the clear top bar.
//
// The bar's other icons get St's icon-shadow, made from the icon's shape.
// Tray icons can't all get that: icons an app sends as raw pixels
// (StatusNotifierItem IconPixmap, e.g. Sunshine or Trayscale) are drawn as
// the St.Icon's own content, which St doesn't shadow, and legacy XEmbed
// icons aren't St.Icons at all. So every tray icon gets the same plain radial
// gradient behind it instead (their icon-shadow is turned off, _panel.scss).
// It doesn't depend on the icon, so an icon that changes often costs
// nothing: St draws the gradient once for its size and keeps it.
//
// The shadow is wider than the icon but takes no room: the wrapper is laid
// out like the icon alone, and the shadow is centered on the icon, past the
// wrapper's edges.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

export const TrayIconShadow = GObject.registerClass(
class TrayIconShadow extends St.Widget {
    /** @param {Clutter.Actor} icon - the tray icon */
    constructor(icon) {
        super({style_class: 'turtle-tray-icon'});
        this._shadow = new St.Widget({style_class: 'turtle-tray-icon-shadow'});
        this.add_child(this._shadow);
        this.icon = icon;
        this.add_child(icon);

        icon.bind_property('visible', this, 'visible',
            GObject.BindingFlags.SYNC_CREATE);
        // Gone with the icon: once it's out (destroying the wrapper from the
        // icon's own 'destroy' would destroy it a second time, mid-way).
        this.connect('child-removed', (_, child) => {
            if (child === icon)
                this.destroy();
        });
    }

    vfunc_get_preferred_width(forHeight) {
        return this.icon.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(forWidth) {
        return this.icon.get_preferred_height(forWidth);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        // The icon's own alignment and margins still apply.
        this.icon.allocate(Clutter.ActorBox.new(
            0, 0, box.get_width(), box.get_height()));

        const iconBox = this.icon.get_allocation_box();
        const [, width] = this._shadow.get_preferred_width(-1);
        const [, height] = this._shadow.get_preferred_height(-1);
        const x = Math.round((iconBox.x1 + iconBox.x2 - width) / 2);
        const y = Math.round((iconBox.y1 + iconBox.y2 - height) / 2);
        this._shadow.allocate(Clutter.ActorBox.new(x, y, x + width, y + height));
    }
});
