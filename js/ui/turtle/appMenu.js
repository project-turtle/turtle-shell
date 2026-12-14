// turtle-shell: the dock's app menu (right click on an app icon), and the
// app actions it shares with Spotlight's app menu (spotlight.js).
//
// The dock's menu is the stock app menu (appMenu.js) with Turtle's changes:
//  - Open Windows (even with one window), New Window and the app's own
//    actions (Private Window...), stock.
//  - Pin to Dock / Unpin (stock "Pin to Dash" renamed).
//  - App Details, a submenu: Show Desktop File (a Files window with the
//    app's .desktop file selected) and Open in Software (the stock App
//    Details item: the app's page in Software, when Software is installed).
//  - Quit, or "Quit N Windows" when the app has more than one window.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {AppMenu} from '../appMenu.js';
import * as Main from '../main.js';
import * as PopupMenu from '../popupMenu.js';
import {appWindows} from './dockApps.js';
import {userTime} from './dockPlaces.js';

const SOFTWARE_APP_ID = 'org.gnome.Software.desktop';
const FILES_APP_ID = 'org.gnome.Nautilus.desktop';

// An activation token for an app we ask over D-Bus to show a window, so it
// comes up instead of posting "is ready" (see userTime()).
function activationToken(appId) {
    const info = Gio.DesktopAppInfo.new(appId);
    if (!info)
        return '';
    try {
        return global.create_app_launch_context(userTime(), -1)
            .get_startup_notify_id(info, []) ?? '';
    } catch {
        return '';
    }
}

/**
 * @param {Shell.App} app
 * @returns {string|null} the path of the app's .desktop file
 */
export function desktopFilePath(app) {
    return app?.app_info?.get_filename?.() ?? null;
}

/**
 * Whether Software is installed (to show an app's page in it).
 *
 * @returns {boolean}
 */
export function hasSoftware() {
    return Shell.AppSystem.get_default().lookup_app(SOFTWARE_APP_ID) !== null;
}

/**
 * Shows the app's page in Software (the stock App Details item).
 *
 * @param {Shell.App} app
 */
export function openInSoftware(app) {
    const id = app.get_id();
    const token = activationToken(SOFTWARE_APP_ID);
    const platformData = token
        ? {'activation-token': new GLib.Variant('s', token)} : {};
    console.log(`turtle-app-menu: ${id} in Software`);
    Gio.DBus.session.call('org.gnome.Software', '/org/gnome/Software',
        'org.gtk.Actions', 'Activate',
        new GLib.Variant('(sava{sv})', [
            'details', [GLib.Variant.new('(ss)', [id, ''])], platformData,
        ]),
        null, Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
            try {
                conn.call_finish(res);
            } catch (e) {
                console.warn(`turtle-app-menu: could not open Software: ${e.message}`);
            }
        });
}

/**
 * Shows the app's .desktop file selected in a Files window.
 *
 * @param {Shell.App} app
 */
export function showDesktopFile(app) {
    const path = desktopFilePath(app);
    if (!path)
        return;
    const uri = Gio.File.new_for_path(path).get_uri();
    console.log(`turtle-app-menu: showing ${uri}`);
    Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1', 'ShowItems',
        new GLib.Variant('(ass)', [[uri], activationToken(FILES_APP_ID)]),
        null, Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
            try {
                conn.call_finish(res);
            } catch (e) {
                console.warn(`turtle-app-menu: could not show ${uri}: ${e.message}`);
            }
        });
}

/**
 * "Quit", or "Quit N Windows" for an app with more than one window.
 *
 * @param {Shell.App} app
 * @returns {string}
 */
export function quitLabel(app) {
    const n = app ? appWindows(app).length : 0;
    return n > 1 ? `Quit ${n} Windows` : 'Quit';
}

// The dock's app menu (see the top).
export class DockAppMenu extends AppMenu {
    constructor(sourceActor, side, params) {
        super(sourceActor, side, params);
        this.actor.add_style_class_name('turtle-dock-app-menu');

        // The stock App Details item makes way for the submenu.
        this._detailsItem.visible = false;
        this._detailsSubmenu = new PopupMenu.PopupSubMenuMenuItem('App Details');
        const position = this._getMenuItems().indexOf(this._detailsItem);
        this.addMenuItem(this._detailsSubmenu, position);
        const {menu} = this._detailsSubmenu;
        this._showDesktopItem = menu.addAction('Show Desktop File', () => {
            showDesktopFile(this._app);
            Main.overview.hide();
        });
        this._softwareItem = menu.addAction('Open in Software', () => {
            openInSoftware(this._app);
            Main.overview.hide();
        });
        this.connect('open-state-changed', (_menu, open) => {
            if (!open)
                this._detailsSubmenu.setSubmenuShown(false);
        });
        this._updateDetailsVisibility();
    }

    // (Also called by the stock constructor, before the submenu exists.)
    _updateDetailsVisibility() {
        super._updateDetailsVisibility();
        if (!this._detailsSubmenu)
            return;
        this._detailsItem.visible = false;
        this._softwareItem.visible = hasSoftware();
        this._showDesktopItem.visible = !!desktopFilePath(this._app);
        this._detailsSubmenu.visible =
            this._softwareItem.visible || this._showDesktopItem.visible;
    }

    _updateFavoriteItem() {
        super._updateFavoriteItem();
        if (this._toggleFavoriteItem.visible &&
            !this._appFavorites.isFavorite(this._app.get_id()))
            this._toggleFavoriteItem.label.text = 'Pin to Dock';
    }

    _updateQuitItem() {
        super._updateQuitItem();
        this._quitItem.label.text = quitLabel(this._app);
    }

    _updateWindowsSection() {
        super._updateWindowsSection();
        this._updateQuitItem();
    }

    setApp(app) {
        super.setApp(app);
        this._updateDetailsVisibility();
    }
}
