// turtle-shell: a line of text above a 4×1 slider row's slider (the sound
// device on Volume and Microphone, sliderDevice.js; a control's sliderLabel
// on Turtle's own and extensions' slider rows, views.js).
//
// Empty, there's no line and the row looks stock. With text, and a menu,
// the line is a button with a small down arrow that opens the menu, in
// place of the row's arrow button; without a menu it's only text. Only the
// slider counts toward the row's width: a long line is cut short with "…"
// instead of widening quick settings.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

const SYNC = GObject.BindingFlags.SYNC_CREATE;

const LabelColumn = GObject.registerClass(
class TurtleSliderLabelColumn extends St.BoxLayout {
    vfunc_get_preferred_width(forHeight) {
        return this._slider?.get_preferred_width(forHeight) ??
            super.vfunc_get_preferred_width(forHeight);
    }
});

/**
 * Adds the line above a slider row's slider.
 *
 * @param {St.BoxLayout} box - the row's box (icon, slider bin, arrow button)
 * @param {object} params
 * @param {St.Widget} params.sliderBin - the slider's bin, in box
 * @param {St.Widget} params.menuButton - the row's arrow button, in box
 * @param {GObject.Object} params.menuSource - what says there's a menu
 * @param {string} params.menuProp - its boolean property ('has-menu'…)
 * @param {Function} params.openMenu - opens the row's menu
 * @param {string} [params.accessibleName] - the line's, as a button
 * @returns {{button: St.Button, setText: Function}}
 */
export function addSliderLabel(box, params) {
    const {sliderBin, menuButton, menuSource, menuProp, openMenu} = params;

    const column = new LabelColumn({
        style_class: 'turtle-slider-label-box',
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    box.insert_child_above(column, sliderBin);
    box.remove_child(sliderBin);

    const label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    const arrow = new St.Icon({
        style_class: 'turtle-slider-label-arrow',
        icon_name: 'pan-down-symbolic',
        y_align: Clutter.ActorAlign.CENTER,
    });
    const lineBox = new St.BoxLayout();
    lineBox.add_child(label);
    lineBox.add_child(arrow);
    const button = new St.Button({
        style_class: 'turtle-slider-label',
        child: lineBox,
        x_align: Clutter.ActorAlign.START,
        accessible_name: params.accessibleName ?? null,
        visible: false,
    });
    column.add_child(button);
    column.add_child(sliderBin);
    column._slider = sliderBin;

    // The arrow button sits in a slot that hides while the line shows (its
    // own visibility stays the menu's: stock code binds to it).
    const slot = new St.Bin({y_expand: true});
    box.insert_child_above(slot, menuButton);
    box.remove_child(menuButton);
    slot.set_child(menuButton);

    for (const prop of ['reactive', 'can-focus'])
        menuSource.bind_property(menuProp, button, prop, SYNC);
    menuSource.bind_property(menuProp, arrow, 'visible', SYNC);
    button.connect('clicked', () => openMenu());

    const setText = text => {
        label.text = text ?? '';
        button.visible = label.text !== '';
        slot.visible = !button.visible;
    };
    setText('');
    return {button, setText};
}
