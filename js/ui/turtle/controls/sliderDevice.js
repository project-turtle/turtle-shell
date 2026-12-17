// turtle-shell: the sound device a volume slider row (the stock Volume and
// Microphone rows, js/ui/status/volume.js) plays to or records from, named
// above its slider (sliderLabel.js). With several devices to pick from the
// name is a button that opens the row's menu (the device list), with a small
// arrow, in place of the row's arrow button; with one it's only a label.
//
// The name is the one the device list shows ("Speakers – Built-in Audio"),
// for the device the mixer reports active, else the stream's device.

import {addSliderLabel} from './sliderLabel.js';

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

    const {button, setText} = addSliderLabel(box, {
        sliderBin,
        menuButton: item._menuButton,
        menuSource: item,
        menuProp: 'menu-enabled',
        openMenu,
        accessibleName: item.menuButtonAccessibleName,
    });

    let activeId = null;
    const sync = () => {
        const {stream} = item;
        const device = (activeId !== null ? item._lookupDevice(activeId) : null) ??
            (stream ? mixer.lookup_device_from_stream(stream) : null);
        const name = deviceName(device) ?? stream?.description ?? '';
        setText(name);
    };
    mixer.connectObject(activeSignal, (_m, id) => {
        activeId = id;
        sync();
    }, button);
    item.connectObject('stream-updated', sync, button);
    sync();

    item._turtleDeviceName = button;
}
