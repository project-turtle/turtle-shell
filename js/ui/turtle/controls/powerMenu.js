// turtle-shell: which items the Power Off menu shows.
//
// Right-click the Power Off control → Menu Items: one switch per item
// (Screen Off, Suspend, Hibernate, Restart, Power Off, Log Out, Switch
// User), saved as the hidden ids in `power-menu-hidden`
// (org.gnome.shell.turtle.controls). A hidden-list, so items added later
// show until turned off, except the `optIn` ones: those stay hidden, also
// for users with a saved list, until turned on (`power-menu-shown`).
//
// The stock menu (js/ui/status/system.js ShutdownItem) binds each item's
// visibility to SystemActions' can-* property; this takes those bindings
// over (turtleActions) and shows an item when it's available and not
// hidden. The stock button still hides itself once no item shows; the last
// shown item's switch is grayed out so the menu can't be emptied that way.
//
// Turtle adds three things to the stock menu:
//  - Screen Off (opt-in): turns the screen off without locking
//    (../screenOff.js);
//  - Hibernate (hidden by default, like stock which has none): asks logind
//    directly (CanHibernate/Hibernate), offered only where logind allows it;
//  - Log Out shows whenever it's allowed (lockdown, not on the lock screen),
//    while stock hides it for a single local user unless
//    org.gnome.shell always-show-log-out.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as Main from '../../main.js';
import * as SystemActions from '../../../misc/systemActions.js';
import {logErrorUnlessCancelled} from '../../../misc/errorUtils.js';

const HIDDEN_KEY = 'power-menu-hidden';
const SHOWN_KEY = 'power-menu-shown';
const LOCKDOWN_SCHEMA = 'org.gnome.desktop.lockdown';
const DISABLE_LOG_OUT_KEY = 'disable-log-out';

const LOGIND = ['org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager'];

// In menu order.
const ITEMS = [
    {id: 'turn-off-screen', label: () => _('Screen Off'), optIn: true},
    {id: 'suspend', label: () => _('Suspend')},
    {id: 'hibernate', label: () => _('Hibernate')},
    {id: 'restart', label: () => _('Restart')},
    {id: 'power-off', label: () => _('Power Off')},
    {id: 'logout', label: () => _('Log Out')},
    {id: 'switch-user', label: () => _('Switch User')},
];
const OPT_IN = new Set(ITEMS.filter(i => i.optIn).map(i => i.id));

/**
 * @param {string} method - a logind Manager method taking no or one boolean
 * @param {boolean} [interactive]
 * @returns {Promise<GLib.Variant>}
 */
function callLogind(method, interactive = null) {
    const params = interactive === null ? null : new GLib.Variant('(b)', [interactive]);
    return Gio.DBus.system.call(...LOGIND, method, params, null,
        Gio.DBusCallFlags.NONE, -1, null);
}

export class PowerMenu {
    /**
     * @param {object} shutdownItem - the stock ShutdownItem (system.js)
     * @param {Gio.Settings} settings - org.gnome.shell.turtle.controls
     */
    constructor(shutdownItem, settings) {
        this._shutdownItem = shutdownItem;
        this._settings = settings;
        this._systemActions = SystemActions.getDefault();
        this._lockdown = new Gio.Settings({schema_id: LOCKDOWN_SCHEMA});
        this._canHaveHibernate = false;
        this._hibernateNeedsAuth = false;
        this._readShown();
        this._showLogOut = null;

        this._ownItems = [];
        // id -> {item, available()}
        this._entries = new Map();
        for (const {id, item, propName, binding} of shutdownItem.turtleActions) {
            binding.unbind();
            this._entries.set(id, {
                item,
                available: () => this._systemActions[propName.replace(/-./g, m => m[1].toUpperCase())],
            });
            this._systemActions.connectObject(`notify::${propName}`, () => this._sync(), this);
        }
        this._addHibernate();
        this._addScreenOff();

        const onChanged = () => {
            this._readShown();
            this._sync();
        };
        settings.connectObject(
            `changed::${HIDDEN_KEY}`, onChanged,
            `changed::${SHOWN_KEY}`, onChanged, this);
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        // As stock does for the others: polkit policy doesn't notify.
        shutdownItem.connectObject('notify::mapped', () => {
            if (shutdownItem.mapped)
                this._updateHaveHibernate().catch(logError);
        }, this);
        this._updateHaveHibernate().catch(logError);
        this._sync();
    }

    _readShown() {
        this._hidden = new Set(this._settings.get_strv(HIDDEN_KEY));
        this._shown = new Set(this._settings.get_strv(SHOWN_KEY));
    }

    // Whether the user wants the item (it may still be unavailable).
    _isShown(id) {
        return OPT_IN.has(id) ? this._shown.has(id) : !this._hidden.has(id);
    }

    _addHibernate() {
        this._addItem('hibernate', _('Hibernate'), 1, () => this._canHibernate, () => {
            callLogind('Hibernate', true).catch(logErrorUnlessCancelled);
        });
    }

    _addScreenOff() {
        this._addItem('turn-off-screen', _('Screen Off'), 0,
            () => Main.screenOff?.available, () => Main.screenOff.turnOff());
    }

    // Turtle's own item, `offset` places after Suspend (0: right before it).
    _addItem(id, label, offset, available, activate) {
        const shutdown = this._shutdownItem;
        const item = shutdown.menu.addAction(label, () => {
            Main.panel.closeQuickSettings();
            activate();
        });
        const suspend = this._entries.get('suspend')?.item;
        const index = shutdown.menu._getMenuItems().indexOf(suspend);
        if (index >= 0)
            shutdown.menu.moveMenuItem(item, index + offset);
        item.visible = false;
        shutdown._items.push(item);
        item.connectObject('notify::visible', () => shutdown._sync(), this);
        this._entries.set(id, {item, available});
        this._ownItems.push(item);
    }

    async _updateHaveHibernate() {
        let result = 'na';
        try {
            [result] = (await callLogind('CanHibernate')).deepUnpack();
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.debug(`turtle-power-menu: CanHibernate failed: ${e.message}`);
        }
        if (!this._entries)
            return;
        this._canHaveHibernate = result === 'yes' || result === 'challenge';
        this._hibernateNeedsAuth = result === 'challenge';
        this._sync();
    }

    get _canHibernate() {
        const {isLocked, isGreeter} = Main.sessionMode;
        return this._canHaveHibernate && !isGreeter &&
            !(isLocked && this._hibernateNeedsAuth);
    }

    // Whether the item can show at all here (so has a switch).
    _offered(id) {
        // Log Out shows whenever it's allowed (see the header).
        if (id === 'logout')
            return !this._lockdown.get_boolean(DISABLE_LOG_OUT_KEY);
        return !!this._entries.get(id)?.available();
    }

    _sync() {
        if (!this._entries)
            return;
        // (Setting it notifies can-logout, which syncs again.)
        const showLogOut = !this._hidden.has('logout');
        if (this._showLogOut !== showLogOut) {
            this._showLogOut = showLogOut;
            this._systemActions.turtleAlwaysShowLogOut = showLogOut;
        }
        for (const [id, {item, available}] of this._entries)
            item.visible = this._isShown(id) && !!available();
    }

    _setShown(id, shown) {
        // An opt-in item is listed when shown, the others when hidden.
        const optIn = OPT_IN.has(id);
        const ids = new Set(optIn ? this._shown : this._hidden);
        if (shown === optIn)
            ids.add(id);
        else
            ids.delete(id);
        this._settings.set_strv(optIn ? SHOWN_KEY : HIDDEN_KEY,
            ITEMS.map(i => i.id).filter(i => ids.has(i)));
    }

    /** @returns {object[]} the right-click menu entries (control.js) */
    getContextSettings() {
        const offered = ITEMS.filter(({id}) => this._offered(id));
        const shown = offered.filter(({id}) => this._isShown(id));
        if (offered.length < 2)
            return [];
        return [{
            type: 'submenu',
            label: _('Menu Items'),
            entries: offered.map(({id, label}) => ({
                type: 'toggle',
                label: label(),
                value: this._isShown(id),
                // The last item stays: an empty menu would hide the button.
                sensitive: !(shown.length === 1 && shown[0].id === id),
                onChange: value => this._setShown(id, value),
            })),
        }];
    }

    destroy() {
        if (!this._entries)
            return;
        const shutdown = this._shutdownItem;
        this._settings.disconnectObject(this);
        this._systemActions.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        shutdown.disconnectObject(this);
        this._systemActions.turtleAlwaysShowLogOut = false;

        shutdown._items = shutdown._items.filter(i => !this._ownItems.includes(i));
        this._ownItems.forEach(i => i.destroy());
        // Back to the stock bindings.
        for (const action of shutdown.turtleActions) {
            action.binding = this._systemActions.bind_property(action.propName,
                action.item, 'visible',
                GObject.BindingFlags.DEFAULT | GObject.BindingFlags.SYNC_CREATE);
        }
        shutdown._sync();
        this._entries = null;
    }
}
