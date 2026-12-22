// turtle-shell: the header line of a 4×1 slider row in quick settings: the
// row's icon (still its button: mute on Volume), a title ("Sound",
// "Brightness", the control's name) and, on the right, what the slider
// controls (the sound device on Volume and Microphone, sliderDevice.js; a
// control's sliderLabel on Turtle's own and extensions' rows, views.js).
// The slider spans the whole row underneath.
//
// With a menu, the right side is a button with a small down arrow that
// opens it (just the arrow when there's no text), in place of the row's
// arrow button; without one it's only text. The icon's left edge and the
// right side's right edge line up with the ends of the track
// (_turtle-controls.scss). Only the slider counts toward the row's width:
// a long title or text is cut short with "…" instead of widening quick
// settings.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

const SYNC = GObject.BindingFlags.SYNC_CREATE;

const HeaderColumn = GObject.registerClass(
class TurtleSliderHeaderColumn extends St.BoxLayout {
    vfunc_get_preferred_width(forHeight) {
        return this._slider?.get_preferred_width(forHeight) ??
            super.vfunc_get_preferred_width(forHeight);
    }
});

function ellipsizedLabel(params) {
    const label = new St.Label({y_align: Clutter.ActorAlign.CENTER, ...params});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

/**
 * Turns a slider row's box (icon button, slider bin, arrow button) into a
 * header line over a full-width slider.
 *
 * @param {St.BoxLayout} box - the row's box
 * @param {object} params
 * @param {St.Button} params.iconButton - the row's icon button, in box
 * @param {St.Widget} params.sliderBin - the slider's bin, in box
 * @param {St.Widget} params.menuButton - the row's arrow button, in box
 * @param {GObject.Object} params.menuSource - what says there's a menu
 * @param {string} params.menuProp - its boolean property ('has-menu'…)
 * @param {Function} params.openMenu - opens the row's menu
 * @param {string} params.title - the row's title
 * @param {string} [params.accessibleName] - the right side's, as a button
 * @returns {{button: St.Button, setText: Function, setTitle: Function}}
 */
export function addSliderHeader(box, params) {
    const {iconButton, sliderBin, menuButton, menuSource, menuProp, openMenu} = params;

    const column = new HeaderColumn({
        style_class: 'turtle-slider-column',
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
    });
    const header = new St.BoxLayout({style_class: 'turtle-slider-header', x_expand: true});
    column.add_child(header);

    box.insert_child_above(column, sliderBin);
    box.remove_child(sliderBin);
    column.add_child(sliderBin);
    column._slider = sliderBin;

    box.remove_child(iconButton);
    iconButton.set({y_expand: false, y_align: Clutter.ActorAlign.CENTER});
    header.add_child(iconButton);

    const title = ellipsizedLabel({style_class: 'turtle-slider-title', text: params.title ?? ''});
    header.add_child(title);

    const label = ellipsizedLabel();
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
        x_expand: true,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
        accessible_name: params.accessibleName ?? null,
    });
    header.add_child(button);

    // The row's arrow button stays (stock code binds to it) but never
    // shows: the right side opens the menu.
    const slot = new St.Bin({visible: false});
    box.insert_child_above(slot, menuButton);
    box.remove_child(menuButton);
    slot.set_child(menuButton);

    const sync = () => {
        const hasMenu = !!menuSource[menuProp.replace(/-(.)/g, (_m, c) => c.toUpperCase())];
        label.visible = label.text !== '';
        button.visible = label.visible || hasMenu;
    };
    for (const prop of ['reactive', 'can-focus'])
        menuSource.bind_property(menuProp, button, prop, SYNC);
    menuSource.bind_property(menuProp, arrow, 'visible', SYNC);
    menuSource.connectObject(`notify::${menuProp}`, sync, button);
    button.connect('clicked', () => openMenu());

    const setText = text => {
        label.text = text ?? '';
        sync();
    };
    const setTitle = text => {
        title.text = text ?? '';
    };
    setText('');
    return {button, setText, setTitle};
}
