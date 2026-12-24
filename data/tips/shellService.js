// turtle-shell: what the Tips app asks the running Turtle Shell to do
// (js/ui/turtle/tips.js). The shell opens Settings too: it can always bring
// its window to the front, an app can't.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const NAME = 'org.gnome.Shell';
const PATH = '/org/gnome/Shell/Turtle/Tips';
const IFACE = 'org.gnome.Shell.Turtle.Tips';
const TIMEOUT_MS = 5000;

const call = (iface, method, params) => new Promise((resolve, reject) => {
    Gio.DBus.session.call(NAME, PATH, iface, method, params, null,
        Gio.DBusCallFlags.NO_AUTO_START, TIMEOUT_MS, null, (bus, result) => {
            try {
                resolve(bus.call_finish(result).recursiveUnpack());
            } catch (e) {
                reject(e);
            }
        });
});

/** @param {string} view - 'search', 'apps' or 'clipboard' */
export const openSpotlight = view => call(IFACE, 'OpenSpotlight', new GLib.Variant('(s)', [view]));

/** @param {string} page - a page and its subpages, like 'turtle dock' */
export const openSettings = page => call(IFACE, 'OpenSettings', new GLib.Variant('(s)', [page]));

/** @returns {Promise<boolean>} whether there is a touchpad (yes, if the shell doesn't say) */
export async function hasTouchpad() {
    try {
        const [value] = await call('org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [IFACE, 'HasTouchpad']));
        return value;
    } catch {
        return true;
    }
}
