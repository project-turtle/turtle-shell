// turtle-shell: which items the Power Off menu shows.
//
// Right-click the Power Off control → Menu Items: one switch per item
// (Suspend, Hibernate, Restart, Power Off, Log Out, Switch User), saved as
// the hidden ids in `power-menu-hidden` (org.gnome.shell.turtle.controls).
// A hidden-list, so items added later show until turned off.
//
// The stock menu (js/ui/status/system.js ShutdownItem) binds each item's
// visibility to SystemActions' can-* property; this takes those bindings
// over (turtleActions) and shows an item when it's available and not
// hidden. The stock button still hides itself once no item shows; the last
// shown item's switch is grayed out so the menu can't be emptied that way.
//
// Turtle adds two things to the stock menu:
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
const LOCKDOWN_SCHEMA = 'org.gnome.desktop.lockdown';
const DISABLE_LOG_OUT_KEY = 'disable-log-out';

const LOGIND = ['org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager'];

// In menu order.
const ITEMS = [
    {id: 'suspend', label: () => _('Suspend')},
    {id: 'hibernate', label: () => _('Hibernate')},
    {id: 'restart', label: () => _('Restart')},
    {id: 'power-off', label: () => _('Power Off')},
    {id: 'logout', label: () => _('Log Out')},
    {id: 'switch-user', label: () => _('Switch User')},
];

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
        this._hidden = new Set(settings.get_strv(HIDDEN_KEY));
        this._showLogOut = null;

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

        settings.connectObject(`changed::${HIDDEN_KEY}`, () => {
            this._hidden = new Set(settings.get_strv(HIDDEN_KEY));
            this._sync();
        }, this);
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        // As stock does for the others: polkit policy doesn't notify.
        shutdownItem.connectObject('notify::mapped', () => {
            if (shutdownItem.mapped)
                this._updateHaveHibernate().catch(logError);
        }, this);
        this._updateHaveHibernate().catch(logError);
        this._sync();
    }

    _addHibernate() {
        const shutdown = this._shutdownItem;
        const item = shutdown.menu.addAction(_('Hibernate'), () => {
            Main.panel.closeQuickSettings();
            callLogind('Hibernate', true).catch(logErrorUnlessCancelled);
        });
        const suspend = this._entries.get('suspend')?.item;
        const index = shutdown.menu._getMenuItems().indexOf(suspend);
        if (index >= 0)
            shutdown.menu.moveMenuItem(item, index + 1);
        item.visible = false;
        shutdown._items.push(item);
        item.connectObject('notify::visible', () => shutdown._sync(), this);
        this._entries.set('hibernate', {item, available: () => this._canHibernate});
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
            item.visible = !this._hidden.has(id) && !!available();
    }

    _setShown(id, shown) {
        const hidden = new Set(this._hidden);
        if (shown)
            hidden.delete(id);
        else
            hidden.add(id);
        this._settings.set_strv(HIDDEN_KEY, ITEMS.map(i => i.id).filter(i => hidden.has(i)));
    }

    /** @returns {object[]} the right-click menu entries (control.js) */
    getContextSettings() {
        const offered = ITEMS.filter(({id}) => this._offered(id));
        const shown = offered.filter(({id}) => !this._hidden.has(id));
        if (offered.length < 2)
            return [];
        return [{
            type: 'submenu',
            label: _('Menu Items'),
            entries: offered.map(({id, label}) => ({
                type: 'toggle',
                label: label(),
                value: !this._hidden.has(id),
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

        const hibernate = this._entries.get('hibernate').item;
        shutdown._items = shutdown._items.filter(i => i !== hibernate);
        hibernate.destroy();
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
