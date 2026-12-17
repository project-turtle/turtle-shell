// turtle-shell: the sound device a volume slider row (the stock Volume and
// Microphone rows, js/ui/status/volume.js) plays to or records from, named
// above its slider. With several devices to pick from the name is a button
// that opens the row's menu (the device list), with a small arrow, in place
// of the row's arrow button; with one it's only a label.
//
// The name is the one the device list shows ("Speakers – Built-in Audio"),
// for the device the mixer reports active, else the stream's device.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

const SYNC = GObject.BindingFlags.SYNC_CREATE;

// The name over the slider. Only the slider counts toward its width, so a
// long device name is cut short with "…" instead of widening quick settings.
const DeviceColumn = GObject.registerClass(
class DeviceColumn extends St.BoxLayout {
    vfunc_get_preferred_width(forHeight) {
        return this._slider?.get_preferred_width(forHeight) ??
            super.vfunc_get_preferred_width(forHeight);
    }
});

/**
 * @param {object|null} device - a Gvc.MixerUIDevice
 * @returns {string|null} its name as the stock device list shows it
 */
function deviceName(device) {
    if (!device?.description)
        return null;
    return device.origin
        ? `${device.description} – ${device.origin}`
        : device.description;
}

/**
 * Names the device above a stock volume slider row's slider.
 *
 * @param {object} item - the stock StreamSlider
 * @param {string} activeSignal - the mixer's signal for a new active
 *   device ('active-output-update' or 'active-input-update')
 * @param {Function} openMenu - opens the row's menu
 */
export function addDeviceName(item, activeSignal, openMenu) {
    const mixer = item._control;
    const box = item.child;
    const sliderBin = item.slider.get_parent();
    if (!mixer || !box || !sliderBin || item._turtleDeviceName)
        return;

    const column = new DeviceColumn({
        style_class: 'turtle-slider-device-box',
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    box.insert_child_above(column, sliderBin);
    box.remove_child(sliderBin);

    const label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    const arrow = new St.Icon({
        style_class: 'turtle-slider-device-arrow',
        icon_name: 'pan-down-symbolic',
        y_align: Clutter.ActorAlign.CENTER,
    });
    const nameBox = new St.BoxLayout();
    nameBox.add_child(label);
    nameBox.add_child(arrow);
    const button = new St.Button({
        style_class: 'turtle-slider-device',
        child: nameBox,
        x_align: Clutter.ActorAlign.START,
        accessible_name: item.menuButtonAccessibleName,
    });
    column.add_child(button);
    column.add_child(sliderBin);
    column._slider = sliderBin;

    // The name opens the menu instead. (Kept: stock code binds to it.)
    box.remove_child(item._menuButton);
    for (const prop of ['reactive', 'can-focus'])
        item.bind_property('menu-enabled', button, prop, SYNC);
    item.bind_property('menu-enabled', arrow, 'visible', SYNC);
    button.connect('clicked', () => openMenu());

    let activeId = null;
    const sync = () => {
        const {stream} = item;
        const device = (activeId !== null ? item._lookupDevice(activeId) : null) ??
            (stream ? mixer.lookup_device_from_stream(stream) : null);
        const name = deviceName(device) ?? stream?.description ?? '';
        label.text = name;
        button.visible = name !== '';
    };
    mixer.connectObject(activeSignal, (_m, id) => {
        activeId = id;
        sync();
    }, button);
    item.connectObject('stream-updated', sync, button);
    sync();

    item._turtleDeviceName = button;
}
