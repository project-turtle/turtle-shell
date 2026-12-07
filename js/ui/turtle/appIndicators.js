// turtle-shell: app indicators (the system tray) in the top bar.
//
// Apps that show a tray icon through StatusNotifierItem (KDE/Ayatana
// AppIndicator, Electron, Qt, ...) or the legacy XEmbed tray get an icon with
// its menu in the right side of the top bar, before the system menu.
//
// The protocol code is the AppIndicator and KStatusNotifierItem Support
// extension (https://github.com/ubuntu/gnome-shell-extension-appindicator,
// GPL-2.0-or-later), vendored in appIndicators/ with small changes marked
// "turtle-shell" (interfaces from the JS resources, the bus analyzer tool in
// $pkgdatadir/appindicator, icons hidden on the lock screen). This file takes
// the place of its extension.js: the shell owns the
// org.kde.StatusNotifierWatcher name for the whole session instead of
// enabling and disabling around the lock screen, so apps never have to
// register again; the icons are only hidden while locked.
//
// Settings: the org.gnome.shell.turtle.appindicator schema (same keys as the
// extension's). On in session modes with "appIndicators" (turtle.json), or
// with TURTLE_APP_INDICATORS=1 (tests).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from '../main.js';

import * as IndicatorStatusIcon from './appIndicators/indicatorStatusIcon.js';
import * as Interfaces from './appIndicators/interfaces.js';
import * as StatusNotifierWatcher from './appIndicators/statusNotifierWatcher.js';
import * as TrayIconsManager from './appIndicators/trayIconsManager.js';
import * as Util from './appIndicators/util.js';
import {Logger} from './appIndicators/logger.js';
import {SettingsManager} from './appIndicators/settingsManager.js';

const SCHEMA_ID = 'org.gnome.shell.turtle.appindicator';

/**
 * @returns {boolean} whether this session shows app indicators
 */
export function isEnabled() {
    return !!Main.sessionMode.appIndicators ||
        GLib.getenv('TURTLE_APP_INDICATORS') === '1';
}

/**
 * @returns {boolean} whether the settings schema is installed
 */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA_ID, true);
}

export class AppIndicators {
    constructor() {
        // What the vendored code expects from its Extension object.
        const extension = {
            metadata: {
                name: 'AppIndicatorSupport',
                uuid: 'turtle-shell-appindicators',
            },
            path: GLib.build_filenamev([global.datadir, 'appindicator']),
            getSettings: () => new Gio.Settings({schema_id: SCHEMA_ID}),
        };

        Logger.init(extension);
        Interfaces.initialize();
        SettingsManager.initialize(extension);

        // Never destroyed, unlike the extension's. If another tray host
        // holds the name, ours is queued and takes over when it's gone.
        this._watchDog = new Util.NameWatcher(StatusNotifierWatcher.WATCHER_BUS_NAME);
        this._watcher = new StatusNotifierWatcher.StatusNotifierWatcher(
            extension, this._watchDog);

        TrayIconsManager.TrayIconsManager.initialize();

        Main.sessionMode.connect('updated', () => this._syncShown());
        this._syncShown();
    }

    _syncShown() {
        IndicatorStatusIcon.setIconsShown(!Main.sessionMode.isLocked &&
            !Main.sessionMode.isGreeter);
    }

    /**
     * @returns {object[]} the app indicator and legacy tray icon buttons in
     *   the panel (tests)
     */
    get icons() {
        return [
            ...IndicatorStatusIcon.getAppIndicatorIcons(),
            ...IndicatorStatusIcon.getTrayIcons(),
        ];
    }
}
