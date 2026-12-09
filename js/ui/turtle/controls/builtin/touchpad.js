// turtle-shell: Touchpad: one click lets the touchpad work while typing (games
// that use the keyboard and the touchpad together).
//
// Backed by org.gnome.desktop.peripherals.touchpad: the toggle flips
// "disable-while-typing" (on = the touchpad also works while typing). It
// never turns the touchpad off (that could leave no way to point); one
// turned off elsewhere (Settings) shows as "Off". Shown only when a
// touchpad is present.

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

export class TouchpadControl extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {object} [params]
     * @param {Gio.Settings} [params.touchpadSettings] - for tests
     * @param {Function} [params.devices] - lists input devices (tests)
     */
    constructor(params = {}) {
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
        this._settings = params.touchpadSettings ?? new Gio.Settings({schema_id: SCHEMA_ID});
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._listDevices = params.devices ?? (() => this._seat.list_devices());
        this._fakePresent = GLib.getenv('TURTLE_FAKE_TOUCHPAD') === '1';
        this.menuIcon = toGicon('input-touchpad-symbolic');

        this._settings.connectObject('changed', () => this._sync(), this);
        this._seat.connectObject(
            'device-added', () => this._sync(),
            'device-removed', () => this._sync(),
            this);
        this._sync();
    }

    _devices(type) {
        return this._listDevices().filter(d => d.get_device_type() === type);
    }

    get hasTouchpad() {
        return this._fakePresent || this._devices(Clutter.InputDeviceType.TOUCHPAD_DEVICE).length > 0;
    }

    // The touchpad also works while typing.
    get worksWhileTyping() {
        return !this._settings.get_boolean(DWT_KEY);
    }

    activate() {
        this._settings.set_boolean(DWT_KEY, this.worksWhileTyping);
    }

    setWorksWhileTyping(works) {
        this._settings.set_boolean(DWT_KEY, !works);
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
    }

    buildMenu(menu) {
        this._typingItem = new PopupMenu.PopupSwitchMenuItem(
            _('Disable While Typing'), !this.worksWhileTyping);
        this._typingItem.connect('toggled', (_i, state) => this.setWorksWhileTyping(!state));
        menu.addMenuItem(this._typingItem);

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
