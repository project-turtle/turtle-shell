// turtle-shell: the header line (sliderLabel.js) of the stock slider rows
// (js/ui/status/volume.js Volume and Microphone, js/ui/status/brightness.js
// Brightness), and the sound device Volume and Microphone play to or record
// from, on its right. With several devices to pick from the name is a
// button that opens the row's menu (the device list), with a small arrow;
// with one it's only text.
//
// The name is short: a Bluetooth device's is the one Turtle shows for it
// (the name the user gave it in Turtle, else its own), and its icon (the
// one the user picked) stands in for the row's; any other device's is its
// port ("Speakers"), with its card ("Speakers – Built-in Audio") only when
// another device has the same port name. While the stream is muted a
// device icon is dimmed (the stock icons have their own muted look).

import Clutter from 'gi://Clutter';
import Gvc from 'gi://Gvc';
import St from 'gi://St';

import * as BtStore from '../bluetooth/store.js';
import {addressOfStream} from '../bluetooth/sound.js';
import {addSliderHeader} from './sliderLabel.js';

/**
 * @param {object|null} device - a Gvc.MixerUIDevice ({description, origin})
 * @param {object} [params]
 * @param {object|null} [params.bt] - the Turtle Bluetooth device it is
 *   ({name}), if any
 * @param {boolean} [params.bluetooth] - whether it's a Bluetooth device
 * @param {object[]} [params.others] - the row's other devices
 * @returns {string|null} its short name
 */
export function shortDeviceName(device, {bt = null, bluetooth = false, others = []} = {}) {
    if (bt?.name)
        return bt.name;
    if (!device)
        return null;
    const {description, origin} = device;
    if (bluetooth && origin)
        return origin;
    if (!description)
        return origin || null;
    const twin = others.some(o => o !== device && o?.description === description);
    return twin && origin ? `${description} – ${origin}` : description;
}

/**
 * Lays a stock slider row out with a header line.
 *
 * @param {object} item - the stock QuickSlider
 * @param {object} params
 * @param {string} params.title - the row's title
 * @param {Function} params.openMenu - opens the row's menu
 * @returns {object|null} the header (sliderLabel.js addSliderHeader())
 */
export function addStockSliderHeader(item, {title, openMenu}) {
    if (item._turtleHeader)
        return item._turtleHeader;
    const box = item.child;
    const sliderBin = item.slider?.get_parent();
    if (!box || !sliderBin || !item._iconButton || !item._menuButton)
        return null;
    item._turtleHeader = addSliderHeader(box, {
        iconButton: item._iconButton,
        sliderBin,
        menuButton: item._menuButton,
        menuSource: item,
        menuProp: 'menu-enabled',
        openMenu,
        title,
        accessibleName: item.menuButtonAccessibleName,
    });
    return item._turtleHeader;
}

function btStore() {
    return BtStore.isEnabled() && BtStore.isAvailable() ? BtStore.getStore() : null;
}

/**
 * Names the device on the right of a stock volume row's header.
 *
 * @param {object} item - the stock StreamSlider, with a header
 * @param {string} activeSignal - the mixer's signal for a new active
 *   device ('active-output-update' or 'active-input-update')
 */
export function addDeviceName(item, activeSignal) {
    const mixer = item._control;
    const header = item._turtleHeader;
    if (!mixer || !header || item._turtleDeviceName)
        return;
    const {button, setText} = header;

    // The stock icon and the device's, one showing.
    const iconButton = item._iconButton;
    const stockIcon = item._icon;
    const deviceIcon = new St.Icon({style_class: 'turtle-slider-device-icon', visible: false});
    const icons = new St.Widget({layout_manager: new Clutter.BinLayout()});
    iconButton.remove_child(stockIcon);
    icons.add_child(stockIcon);
    icons.add_child(deviceIcon);
    iconButton.set_child(icons);

    const store = btStore();
    let activeId = null;
    let stream = null;
    const sync = () => {
        const device = (activeId !== null ? item._lookupDevice(activeId) : null) ??
            (item.stream ? mixer.lookup_device_from_stream(item.stream) : null);
        const deviceStream = (device instanceof Gvc.MixerUIDevice
            ? mixer.get_stream_from_device(device) : null) ?? item.stream;
        const address = addressOfStream(deviceStream?.get_name?.() ?? deviceStream?.name);
        const bt = address
            ? store?.devices.find(d => d.key.toUpperCase() === address) ?? null
            : null;
        const others = [...item._deviceItems?.keys() ?? []].map(id => item._lookupDevice(id));
        setText(shortDeviceName(device, {bt, bluetooth: !!address, others}) ??
            item.stream?.description ?? '');

        deviceIcon.icon_name = bt?.iconName ?? null;
        deviceIcon.visible = !!bt?.iconName;
        stockIcon.visible = !deviceIcon.visible;
        const muted = !!item.stream?.is_muted;
        if (muted && deviceIcon.visible)
            iconButton.add_style_class_name('turtle-slider-muted');
        else
            iconButton.remove_style_class_name('turtle-slider-muted');
    };
    const followStream = () => {
        stream?.disconnectObject(button);
        stream = item.stream ?? null;
        stream?.connectObject('notify::is-muted', sync, button);
        sync();
    };
    mixer.connectObject(activeSignal, (_m, id) => {
        activeId = id;
        sync();
    }, button);
    item.connectObject('stream-updated', followStream, button);
    store?.connectObject('changed', sync, button);
    button.connect('destroy', () => stream?.disconnectObject(button));
    followStream();

    item._turtleDeviceName = button;
}
