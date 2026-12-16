// turtle-shell: Bluetooth Devices: the connected devices that report a
// battery, in the top bar: each one's icon in a ring that fills with its
// battery (amber when low), with the percentage (right-click → Show
// Percentages). Its menu lists the connected devices with their cards, like
// the Bluetooth menu (js/ui/turtle/bluetooth/deviceMenu.js). Hidden while
// no connected device reports a battery.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PopupMenu from '../../../popupMenu.js';

import {LOW_LEVEL} from '../../bluetooth/store.js';
import {BatteryRing, DeviceSection} from '../../bluetooth/deviceMenu.js';
import {ClickAction, LockPolicy, TurtleControl, View, Zone, toGicon} from '../control.js';

const ICON = 'bluetooth-active-symbolic';
const PERCENT_KEY = 'top-bar-show-percentage';

// The rings and percentages in the top bar.
const DevicesIndicator = GObject.registerClass(
class TurtleBtDevicesIndicator extends St.BoxLayout {
    constructor(control) {
        super({
            style_class: 'turtle-bt-indicator',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._control = control;
        this._cells = [];
        control.store.connectObject('changed', () => this.sync(), this);
        control.store.settings.connectObject(`changed::${PERCENT_KEY}`, () => this.sync(), this);
        this.connect('destroy', () => {
            control.store.disconnectObject(this);
            control.store.settings.disconnectObject(this);
        });
        this.sync();
    }

    sync() {
        const devices = this._control.devices;
        const showText = this._control.store.settings.get_boolean(PERCENT_KEY);
        devices.forEach((device, i) => {
            let cell = this._cells[i];
            if (!cell) {
                const box = new St.BoxLayout({
                    style_class: 'turtle-bt-indicator-device',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                const ring = new BatteryRing({size: 20, iconSize: 11});
                const label = new St.Label({
                    style_class: 'turtle-bt-indicator-label',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                box.add_child(ring);
                box.add_child(label);
                this.add_child(box);
                cell = this._cells[i] = {box, ring, label};
            }
            const level = device.level;
            cell.ring.update({
                icon: device.iconName,
                level,
                charging: device.batteries.some(b => b.charging && b.kind !== 'case'),
            });
            cell.label.text = _('%d%%').format(level);
            cell.label.visible = showText;
            if (level <= LOW_LEVEL)
                cell.label.add_style_class_name('low');
            else
                cell.label.remove_style_class_name('low');
            cell.box.visible = true;
        });
        for (const cell of this._cells.slice(devices.length))
            cell.box.visible = false;
    }
});

export class BluetoothDevicesControl extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {BtDeviceStore} store
     */
    constructor(store) {
        super({
            id: 'turtle.bluetooth-devices',
            name: _('Bluetooth Devices'),
            supportedZones: [Zone.PANEL],
            supportedViews: [View.LARGE, View.SMALL],
            defaultCompactClick: ClickAction.MENU,
            lockPolicy: LockPolicy.HIDDEN,
        }, {
            title: _('Bluetooth Devices'),
            hasMenu: true,
        });
        this.store = store;
        this.menuIcon = toGicon(ICON);
        store.connectObject('changed', () => this._sync(), this);
        store.settings.connectObject(`changed::${PERCENT_KEY}`,
            () => this.emit('context-settings-changed'), this);
        this._sync();
    }

    /** @returns {BtDevice[]} the connected devices that report a battery */
    get devices() {
        return this.store.connectedDevices.filter(d => d.level >= 0);
    }

    _sync() {
        const devices = this.devices;
        this.visible = devices.length > 0;
        this.icon = toGicon(devices[0]?.iconName ?? ICON);
        this.subtitle = devices.map(d => `${d.name} ${_('%d%%').format(d.level)}`).join(' · ') || null;
    }

    createIndicatorActor() {
        return new DevicesIndicator(this);
    }

    buildMenu(menu) {
        menu.addMenuItem(new DeviceSection(this.store, {connectedOnly: true}));
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addSettingsAction(_('Bluetooth Settings'), 'gnome-bluetooth-panel.desktop');
    }

    getContextSettings() {
        return [{
            type: 'toggle',
            label: _('Show Percentages'),
            value: this.store.settings.get_boolean(PERCENT_KEY),
            onChange: value => this.store.settings.set_boolean(PERCENT_KEY, value),
        }];
    }

    destroy() {
        this.store.disconnectObject(this);
        this.store.settings.disconnectObject(this);
        super.destroy();
    }
}
