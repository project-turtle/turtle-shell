// turtle-shell: Touchpad: one click lets the touchpad work while typing (games
// that use the keyboard and the touchpad together), and turns it off or on.
//
// Backed by org.gnome.desktop.peripherals.touchpad: the toggle flips
// "disable-while-typing" (on = the touchpad also works while typing); the
// menu also has "Touchpad Enabled" (send-events). Turning the touchpad off
// remembers the previous send-events mode and restores it when turned back
// on. It never leaves a computer without a pointer: with no external mouse
// it is only turned off while one is connected ("disabled-on-external-
// mouse"), and if the last external mouse goes away while it is off, it
// comes back on. Shown only when a touchpad is present.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import * as Main from '../../../main.js';
import * as PopupMenu from '../../../popupMenu.js';

import {ClickAction, LockPolicy, TurtleControl, View, toGicon} from '../control.js';

const SCHEMA_ID = 'org.gnome.desktop.peripherals.touchpad';
const DWT_KEY = 'disable-while-typing';
const SEND_EVENTS_KEY = 'send-events';
const PREVIOUS_KEY = 'touchpad-previous-send-events';

export class TouchpadControl extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {Gio.Settings} turtleSettings - org.gnome.shell.turtle.controls
     * @param {object} [params]
     * @param {Gio.Settings} [params.touchpadSettings] - for tests
     * @param {Function} [params.devices] - lists input devices (tests)
     */
    constructor(turtleSettings, params = {}) {
        super({
            id: 'turtle.touchpad',
            name: _('Touchpad'),
            supportedViews: [View.LARGE, View.SMALL],
            hasStatusIcon: true,
            defaultCompactClick: ClickAction.TOGGLE,
            lockPolicy: LockPolicy.HIDDEN,
        }, {
            title: _('Touchpad'),
            toggleable: true,
            hasMenu: true,
        });
        this._turtleSettings = turtleSettings;
        this._settings = params.touchpadSettings ?? new Gio.Settings({schema_id: SCHEMA_ID});
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._listDevices = params.devices ?? (() => this._seat.list_devices());
        this._fakePresent = GLib.getenv('TURTLE_FAKE_TOUCHPAD') === '1';
        this.menuIcon = toGicon('input-touchpad-symbolic');

        this._settings.connectObject('changed', () => this._sync(), this);
        this._seat.connectObject(
            'device-added', () => this._devicesChanged(),
            'device-removed', () => this._devicesChanged(),
            this);
        this._sync();
    }

    _devices(type) {
        return this._listDevices().filter(d => d.get_device_type() === type);
    }

    get hasTouchpad() {
        return this._fakePresent || this._devices(Clutter.InputDeviceType.TOUCHPAD_DEVICE).length > 0;
    }

    get hasExternalMouse() {
        return this._devices(Clutter.InputDeviceType.POINTER_DEVICE).length > 0;
    }

    // The touchpad also works while typing.
    get worksWhileTyping() {
        return !this._settings.get_boolean(DWT_KEY);
    }

    get touchpadEnabled() {
        return this._settings.get_string(SEND_EVENTS_KEY) !== 'disabled';
    }

    activate() {
        this._settings.set_boolean(DWT_KEY, this.worksWhileTyping);
    }

    setWorksWhileTyping(works) {
        this._settings.set_boolean(DWT_KEY, !works);
    }

    setTouchpadEnabled(enabled) {
        const current = this._settings.get_string(SEND_EVENTS_KEY);
        if (enabled) {
            if (current === 'disabled') {
                let previous = this._turtleSettings.get_string(PREVIOUS_KEY);
                if (previous === 'disabled')
                    previous = 'enabled';
                this._settings.set_string(SEND_EVENTS_KEY, previous);
            }
            return;
        }
        if (current === 'disabled')
            return;
        this._turtleSettings.set_string(PREVIOUS_KEY, current);
        // Without a mouse it would leave no pointer: off only while one is
        // connected.
        this._settings.set_string(SEND_EVENTS_KEY,
            this.hasExternalMouse ? 'disabled' : 'disabled-on-external-mouse');
    }

    _devicesChanged() {
        // The last mouse went away while the touchpad is off.
        if (this._settings.get_string(SEND_EVENTS_KEY) === 'disabled' &&
            !this.hasExternalMouse) {
            console.log('turtle-touchpad: no mouse left, turning the touchpad back on');
            this.setTouchpadEnabled(true);
        }
        this._sync();
    }

    _sync() {
        const sendEvents = this._settings.get_string(SEND_EVENTS_KEY);
        this.visible = this.hasTouchpad;
        this.active = this.worksWhileTyping && sendEvents !== 'disabled';
        if (sendEvents === 'disabled') {
            this.icon = toGicon('touchpad-disabled-symbolic');
            this.subtitle = _('Off');
        } else {
            this.icon = toGicon('input-touchpad-symbolic');
            if (sendEvents === 'disabled-on-external-mouse')
                this.subtitle = _('Off with a mouse');
            else if (this.worksWhileTyping)
                this.subtitle = _('On while typing');
            else
                this.subtitle = _('Off while typing');
        }
        this._typingItem?.setToggleState(!this.worksWhileTyping);
        this._enabledItem?.setToggleState(this.touchpadEnabled);
    }

    buildMenu(menu) {
        this._typingItem = new PopupMenu.PopupSwitchMenuItem(
            _('Disable While Typing'), !this.worksWhileTyping);
        this._typingItem.connect('toggled', (_i, state) => this.setWorksWhileTyping(!state));
        menu.addMenuItem(this._typingItem);

        this._enabledItem = new PopupMenu.PopupSwitchMenuItem(
            _('Touchpad Enabled'), this.touchpadEnabled);
        this._enabledItem.connect('toggled', (_i, state) => this.setTouchpadEnabled(state));
        menu.addMenuItem(this._enabledItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addSettingsAction(_('Touchpad Settings'), 'gnome-mouse-panel.desktop');
    }

    getContextSettings() {
        return [{
            type: 'toggle',
            label: _('Disable While Typing'),
            value: !this.worksWhileTyping,
            onChange: state => this.setWorksWhileTyping(!state),
        }, {
            type: 'toggle',
            label: _('Touchpad Enabled'),
            value: this.touchpadEnabled,
            onChange: state => this.setTouchpadEnabled(state),
        }, {
            type: 'button',
            label: _('Touchpad Settings…'),
            onClick: () => {
                const app = Shell.AppSystem.get_default().lookup_app('gnome-mouse-panel.desktop');
                Main.overview.hide();
                app?.activate();
            },
        }];
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._seat.disconnectObject(this);
        super.destroy();
    }
}
