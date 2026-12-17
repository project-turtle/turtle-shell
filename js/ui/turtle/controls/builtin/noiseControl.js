// turtle-shell: Noise Control: the noise cancellation / transparency /
// adaptive… modes of connected earbuds or headphones, through BudsLink
// (js/ui/turtle/bluetooth/). A click on the top bar button opens its menu
// (right-click → Toggle makes it go to the next mode, like the tile's main
// click). The menu has the same buttons as the device's card: the modes,
// Conversation Awareness…, and BudsLink's slider or switches. Shown only
// while a device BudsLink supports is connected and offers modes (the first
// of its button sets, "Noise Control" or "Modes").

import GObject from 'gi://GObject';

import * as PopupMenu from '../../../popupMenu.js';

import {BudsLinkControls} from '../../bluetooth/deviceMenu.js';

import {ClickAction, LockPolicy, TurtleControl, View, toGicon} from '../control.js';

const ICON = 'bbm-anc-on-symbolic';
// Modes that don't change what you hear.
const OFF_ICONS = ['bbm-anc-off-symbolic'];

export class NoiseControlControl extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {BtDeviceStore} store
     */
    constructor(store) {
        super({
            id: 'turtle.noise-control',
            name: _('Noise Control'),
            supportedViews: [View.LARGE, View.SMALL],
            hasStatusIcon: true,
            defaultCompactClick: ClickAction.MENU,
            // Its modes aren't on/off: no switch in its menu header.
            headerSwitch: false,
            lockPolicy: LockPolicy.HIDDEN,
        }, {
            title: _('Noise Control'),
            toggleable: true,
            hasMenu: true,
        });
        this._store = store;
        this._section = null;
        this._menuKey = null;
        this.menuIcon = toGicon(ICON);
        store.connectObject('changed', () => this._sync(), this);
        this._sync();
    }

    /**
     * @returns {object|null} {device (BtDevice), toggle} the modes shown, of
     *   the first connected device that has some
     */
    get target() {
        for (const device of this._store.connectedDevices) {
            const toggle = device.budsLink?.toggles.find(t => t.id === 1);
            if (toggle)
                return {device, toggle};
        }
        return null;
    }

    activate() {
        const target = this.target;
        if (!target)
            return;
        const {device, toggle} = target;
        const {buttons} = toggle;
        const i = buttons.findIndex(b => b.index === toggle.value);
        const next = buttons[(i + 1) % buttons.length];
        device.budsLink.setToggle(toggle.id, next.index);
    }

    _sync() {
        const target = this.target;
        this.visible = !!target;
        if (!target) {
            this.icon = toGicon(ICON);
            this.subtitle = null;
            this.active = false;
            this._syncMenu(null);
            return;
        }
        const {device, toggle} = target;
        const current = toggle.buttons.find(b => b.index === toggle.value) ?? null;
        this.title = toggle.title || _('Noise Control');
        this.icon = toGicon(current?.icon ?? ICON);
        this.subtitle = current?.name ?? device.name;
        this.active = !!current && !OFF_ICONS.includes(current.icon);
        this._syncMenu(target);
    }

    buildMenu(menu) {
        this._section = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._section);
        this._sync();
    }

    _syncMenu(target) {
        if (!this._section)
            return;
        const key = target ? JSON.stringify([target.device.path, target.device.name]) : null;
        if (key !== this._menuKey) {
            this._menuKey = key;
            this._section.removeAll();
            this._controls = null;
            if (target) {
                this._section.addMenuItem(
                    new PopupMenu.PopupSeparatorMenuItem(target.device.name));
                const item = new PopupMenu.PopupBaseMenuItem({
                    reactive: false,
                    can_focus: false,
                    style_class: 'turtle-bt-controls-item',
                });
                // The modes' title is the menu's own.
                this._controls = new BudsLinkControls(() => this.target?.device ?? null,
                    {untitled: target.toggle.id});
                item.add_child(this._controls);
                this._section.addMenuItem(item);
            }
        }
        this._controls?.sync();
    }

    destroy() {
        this._store.disconnectObject(this);
        super.destroy();
    }
}
