// turtle-shell: Noise Control: the noise cancellation / transparency /
// adaptive… modes of connected earbuds or headphones, through BudsLink
// (js/ui/turtle/bluetooth/). A click goes to the next mode; the menu lists
// them. Shown only while a device BudsLink supports is connected and offers
// modes (the first of its button sets, "Noise Control" or "Modes").

import GObject from 'gi://GObject';

import * as PopupMenu from '../../../popupMenu.js';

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
            defaultCompactClick: ClickAction.TOGGLE,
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
        const key = target
            ? JSON.stringify([target.device.path, target.device.name, target.toggle.buttons])
            : null;
        if (key !== this._menuKey) {
            this._menuKey = key;
            this._section.removeAll();
            this._items = [];
            if (target) {
                this._section.addMenuItem(
                    new PopupMenu.PopupSeparatorMenuItem(target.device.name));
                for (const button of target.toggle.buttons) {
                    const item = this._section.addAction(button.name, () => {
                        const now = this.target;
                        now?.device.budsLink.setToggle(now.toggle.id, button.index);
                    }, button.icon);
                    this._items.push({index: button.index, item});
                }
            }
        }
        for (const {index, item} of this._items ?? []) {
            item.setOrnament(target?.toggle.value === index
                ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
        }
    }

    destroy() {
        this._store.disconnectObject(this);
        super.destroy();
    }
}
