// turtle-shell: launchers, keyboard shortcuts that open apps. Set in
// Settings → Keyboard → Keyboard Shortcuts → Launchers, or from Spotlight's
// "Set Shortcut…" (spotlight.js).
//
//  - org.gnome.shell.turtle launchers: a list of (target, action,
//    accelerators). The target is an app id (org.gnome.Calculator.desktop)
//    or one of: 'home-folder' (a new Files window at the home folder),
//    'web-browser' and 'email' (the default app for https: and mailto:).
//    The action is 'open' (the app's last used window comes forward, like
//    a dock click; the app starts if it has no window) or 'new-window'. An
//    app can have both, each with its own shortcuts.
//  - The shell grabs them itself, on the desktop and in the overview, and
//    starts apps with its own launch context, so a running app comes
//    forward instead of posting "X is ready" as gsd-media-keys' launchers
//    did. The Turtle session turns those off
//    (data/turtle-session/build-turtle-keybinding-schemas.py).
//  - The defaults are gsd-media-keys' launchers with the keys they had:
//    Settings, Home Folder (Super+E), Web Browser, Calculator (Super+C)
//    and Email. Removing a default's shortcut keeps it in the list, with
//    none; removing another launcher's drops it.
//  - On in the Turtle session (sessionMode.launchers), or with
//    TURTLE_LAUNCHERS=1 (tests).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';
import * as Signals from '../../misc/signals.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY = 'launchers';

export const OPEN = 'open';
export const NEW_WINDOW = 'new-window';

export const HOME_FOLDER = 'home-folder';
export const WEB_BROWSER = 'web-browser';
export const EMAIL = 'email';

// Targets that aren't apps: their names and, for the default apps, the
// URI scheme whose default app they open.
const SPECIAL = {
    __proto__: null,
    [HOME_FOLDER]: {name: 'Home Folder'},
    [WEB_BROWSER]: {name: 'Web Browser', scheme: 'https'},
    [EMAIL]: {name: 'Email', scheme: 'mailto'},
};

/** @returns {boolean} */
export function isEnabled() {
    return !!Main.sessionMode.launchers ||
        GLib.getenv('TURTLE_LAUNCHERS') === '1';
}

/** @returns {boolean} whether the settings key exists */
export function isAvailable() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return !!schema?.has_key(KEY);
}

/**
 * The app a target opens.
 *
 * @param {string} target
 * @returns {Shell.App|null}
 */
export function appFor(target) {
    const appSystem = Shell.AppSystem.get_default();
    const special = SPECIAL[target];
    if (!special)
        return appSystem.lookup_app(target);
    if (!special.scheme)
        return null;
    const info = Gio.AppInfo.get_default_for_uri_scheme(special.scheme);
    return info?.get_id() ? appSystem.lookup_app(info.get_id()) : null;
}

/**
 * A launcher's name, as Settings shows it: "Calculator", "Calculator (New
 * Window)", "Home Folder".
 *
 * @param {string} target
 * @param {string} action
 * @returns {string}
 */
export function launcherName(target, action) {
    const name = SPECIAL[target]?.name ??
        Shell.AppSystem.get_default().lookup_app(target)?.get_name() ??
        target.replace(/\.desktop$/, '');
    return action === NEW_WINDOW && target !== HOME_FOLDER
        ? `${name} (New Window)` : name;
}

/** One launcher, as a binding Spotlight's recorder sets (shortcuts.js). */
export class LauncherBinding {
    /**
     * @param {Launchers} launchers
     * @param {string} target
     * @param {string} action
     */
    constructor(launchers, target, action) {
        this._launchers = launchers;
        this.target = target;
        this.action = action;
    }

    get available() {
        return this._launchers.writable;
    }

    get() {
        return this._launchers.getAccel(this.target, this.action);
    }

    set(accel) {
        this._launchers.set(this.target, this.action, accel);
    }

    same(other) {
        return other instanceof LauncherBinding &&
            other.target === this.target && other.action === this.action;
    }
}

export class Launchers extends Signals.EventEmitter {
    constructor() {
        super();
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._grabs = new Map(); // keybinding action -> {target, action}
        this._settings.connect(`changed::${KEY}`, () => {
            this._regrab();
            this.emit('changed');
        });
        this._activatedId = global.display.connect('accelerator-activated',
            (_display, action, _device, timestamp) => this._onActivated(action, timestamp));
        this._regrab();
    }

    get writable() {
        return this._settings.is_writable(KEY);
    }

    /** @returns {{target: string, action: string, accels: string[]}[]} */
    list() {
        return this._read(this._settings.get_value(KEY));
    }

    /** @returns {{target: string, action: string, accels: string[]}[]} */
    defaults() {
        return this._read(this._settings.get_default_value(KEY));
    }

    _read(variant) {
        return variant.deepUnpack().map(([target, action, accels]) =>
            ({target, action, accels: accels.filter(a => a)}));
    }

    _write(list) {
        this._settings.set_value(KEY, new GLib.Variant('a(ssas)',
            list.map(l => [l.target, l.action, l.accels])));
    }

    /**
     * @param {string} target
     * @param {string} action
     * @returns {{target: string, action: string, accels: string[]}|null}
     */
    find(target, action) {
        return this.list().find(l => l.target === target && l.action === action) ?? null;
    }

    /**
     * The first shortcut of a launcher.
     *
     * @param {string} target
     * @param {string} action
     * @returns {string|null}
     */
    getAccel(target, action) {
        return this.find(target, action)?.accels[0] ?? null;
    }

    /**
     * Sets a launcher's shortcut (replacing the ones it had), adding the
     * launcher if needed. With no accel, a default launcher keeps its place
     * with no shortcut and any other one goes.
     *
     * @param {string} target
     * @param {string} action
     * @param {string|null} accel
     */
    set(target, action, accel) {
        const list = this.list();
        const i = list.findIndex(l => l.target === target && l.action === action);
        if (accel) {
            if (i >= 0)
                list[i].accels = [accel];
            else
                list.push({target, action, accels: [accel]});
        } else if (i >= 0) {
            const isDefault = this.defaults().some(l => l.target === target && l.action === action);
            if (isDefault)
                list[i].accels = [];
            else
                list.splice(i, 1);
        } else {
            return;
        }
        this._write(list);
    }

    /**
     * Takes one shortcut away from a launcher (another one now uses it).
     *
     * @param {string} target
     * @param {string} action
     * @param {Function} matches - accel => whether it is the one to remove
     */
    removeAccel(target, action, matches) {
        const list = this.list();
        const launcher = list.find(l => l.target === target && l.action === action);
        if (!launcher)
            return;
        launcher.accels = launcher.accels.filter(a => !matches(a));
        this._write(list);
    }

    binding(target, action) {
        return new LauncherBinding(this, target, action);
    }

    /**
     * Opens what a launcher opens.
     *
     * @param {string} target
     * @param {string} action
     * @param {number} timestamp
     * @returns {boolean} whether there was something to open
     */
    activate(target, action, timestamp = global.get_current_time()) {
        if (target === HOME_FOLDER) {
            const uri = Gio.File.new_for_path(GLib.get_home_dir()).get_uri();
            try {
                Gio.AppInfo.launch_default_for_uri(uri,
                    global.create_app_launch_context(timestamp, -1));
            } catch (e) {
                logError(e, 'turtle-launchers: no app for the home folder');
                return false;
            }
            Main.overview.hide();
            return true;
        }
        const app = appFor(target);
        console.log(`turtle-launchers: ${action} ${target}${app ? ` (${app.get_id()})` : ' (no app)'}`);
        if (!app)
            return false;
        Main.overview.hide();
        if (action === NEW_WINDOW)
            app.open_new_window(-1);
        else
            app.activate_full(-1, timestamp);
        return true;
    }

    _regrab() {
        for (const action of this._grabs.keys())
            global.display.ungrab_accelerator(action);
        this._grabs.clear();
        for (const {target, action, accels} of this.list()) {
            for (const accel of accels) {
                // (held down, it opens the app once)
                const grab = global.display.grab_accelerator(accel,
                    Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
                if (grab === Meta.KeyBindingAction.NONE) {
                    console.warn(`turtle-launchers: can't grab ${accel} for ${target}`);
                    continue;
                }
                Main.wm.allowKeybinding(Meta.external_binding_name_for_action(grab),
                    Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);
                this._grabs.set(grab, {target, action});
            }
        }
    }

    _onActivated(grab, timestamp) {
        const launcher = this._grabs.get(grab);
        if (launcher)
            this.activate(launcher.target, launcher.action, timestamp);
    }

    destroy() {
        for (const action of this._grabs.keys())
            global.display.ungrab_accelerator(action);
        this._grabs.clear();
        global.display.disconnect(this._activatedId);
        this._settings.run_dispose();
    }
}
