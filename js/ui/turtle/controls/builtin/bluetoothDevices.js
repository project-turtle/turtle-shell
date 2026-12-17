// turtle-shell: Connected Devices: the connected Bluetooth devices that
// report a battery, in the top bar: each one's icon with a thin bar to its
// right that fills from the bottom (like Turtle Vitals' slim bar; amber when
// low, green while charging), and optionally the percentage (right-click →
// Show Percentages). Earbuds show their lower earbud, never the case. Its
// menu lists the connected devices with their cards, like the Bluetooth
// menu (js/ui/turtle/bluetooth/deviceMenu.js). Hidden while no connected
// device reports a battery; in Edit Mode it then shows its own headset icon,
// so there's something to see and drag.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PopupMenu from '../../../popupMenu.js';

import {LOW_LEVEL} from '../../bluetooth/store.js';
import {DeviceSection} from '../../bluetooth/deviceMenu.js';
import {ClickAction, LockPolicy, TurtleControl, View, Zone, toGicon} from '../control.js';

const ICON = 'audio-headset-symbolic';
const DEVICE_FALLBACK_ICON = 'bluetooth-active-symbolic';
const PERCENT_KEY = 'top-bar-show-percentage';

// A thin track that fills from the bottom with the level; the theme sets
// its size, and its color (the top bar's, or amber / green).
const SlimBar = GObject.registerClass(
class TurtleBtSlimBar extends St.DrawingArea {
    constructor() {
        super({
            style_class: 'turtle-bt-slim-bar',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._level = 0;
    }

    get level() {
        return this._level;
    }

    set level(level) {
        if (this._level === level)
            return;
        this._level = level;
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const color = this.get_theme_node().get_foreground_color();
        const [r, g, b] = [color.red / 255, color.green / 255, color.blue / 255];
        const pill = (y, height) => {
            const radius = w / 2;
            cr.newSubPath();
            cr.arc(radius, y + radius, radius, Math.PI, 0);
            cr.arc(radius, y + height - radius, radius, 0, Math.PI);
            cr.closePath();
            cr.fill();
        };
        cr.setSourceRGBA(r, g, b, 0.3);
        pill(0, h);
        const level = Math.max(0, Math.min(1, this._level / 100));
        if (level > 0.005) {
            const fill = w + level * (h - w);
            cr.setSourceRGBA(r, g, b, color.alpha / 255);
            pill(h - fill, fill);
        }
        cr.$dispose();
    }
});

function setClass(actor, name, on) {
    if (on)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

// The devices in the top bar: icon, bar and percentage each.
const DevicesIndicator = GObject.registerClass(
class TurtleBtDevicesIndicator extends St.BoxLayout {
    constructor(control) {
        super({
            style_class: 'turtle-bt-indicator',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._control = control;
        this._cells = [];
        // Shown only while there are no devices: the top bar hides the
        // control then, except in Edit Mode.
        this._emptyIcon = new St.Icon({
            style_class: 'turtle-bt-indicator-icon turtle-bt-indicator-empty',
            icon_name: ICON,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._emptyIcon);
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
                const icon = new St.Icon({
                    style_class: 'turtle-bt-indicator-icon',
                    fallback_icon_name: DEVICE_FALLBACK_ICON,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                const bar = new SlimBar();
                const label = new St.Label({
                    style_class: 'turtle-bt-indicator-label',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                box.add_child(icon);
                box.add_child(bar);
                box.add_child(label);
                this.add_child(box);
                cell = this._cells[i] = {box, icon, bar, label};
            }
            const level = device.level;
            const charging = device.batteries.some(b => b.charging && b.kind !== 'case');
            const low = !charging && level <= LOW_LEVEL;
            cell.icon.icon_name = device.iconName;
            cell.bar.level = level;
            setClass(cell.bar, 'low', low);
            setClass(cell.bar, 'charging', charging);
            cell.label.text = _('%d%%').format(level);
            cell.label.visible = showText;
            setClass(cell.label, 'low', low);
            cell.box.accessible_name = `${device.name} ${cell.label.text}`;
            cell.box.visible = true;
        });
        for (const cell of this._cells.slice(devices.length))
            cell.box.visible = false;
        this._emptyIcon.visible = devices.length === 0;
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
            name: _('Connected Devices'),
            supportedZones: [Zone.PANEL],
            supportedViews: [View.LARGE, View.SMALL],
            defaultCompactClick: ClickAction.MENU,
            lockPolicy: LockPolicy.HIDDEN,
        }, {
            title: _('Connected Devices'),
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
