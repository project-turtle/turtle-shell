// turtle-shell: Turtle's xdg-desktop-portal Settings backend
// (org.freedesktop.impl.portal.desktop.turtle), used by appTint.js.
//
// xdg-desktop-portal (1.18+) can stack Settings backends: Turtle's
// turtle-portals.conf (data/xdg-desktop-portal/, found through the session's
// XDG_DATA_DIRS) lists "turtle" before "gnome". For each key the first backend
// that answers wins, and every backend's SettingChanged signal reaches apps.
// So this backend answers only what Turtle changes and returns NotFound for
// everything else, which GNOME's backend then answers as usual:
//
//  - org.freedesktop.appearance accent-color: the exact app accent while app
//    tinting is on. Firefox uses it as is; libadwaita rounds it to the
//    nearest of its 9 accents itself.
//  - A reduced-motion "pulse" (pulseReducedMotion()): SettingChanged with the
//    opposite of the user's setting, then the real one, sent through the
//    portal only, so the saved setting never changes. GTK 4.22+ re-reads
//    ~/.config/gtk-4.0/gtk.css (and every file it @imports, fresh from disk)
//    whenever reduced-motion, contrast or color scheme change; this is how
//    open apps pick up a rewritten turtle-colors.css. Firefox ignores
//    reduced-motion changes from the portal.
//
// The shell owns the name itself (no D-Bus activation file). xdg-desktop-portal
// talks to backends through a proxy that follows the name's owner, so it works
// whether it started before or after the shell, and after a shell restart.
// While the name has no owner, reads fall through to GNOME's backend.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BUS_NAME = 'org.freedesktop.impl.portal.desktop.turtle';
const OBJECT_PATH = '/org/freedesktop/portal/desktop';
const APPEARANCE = 'org.freedesktop.appearance';
const A11Y_SCHEMA = 'org.gnome.desktop.a11y.interface';

const PORTAL_NAME = 'org.freedesktop.portal.Desktop';
const PORTAL_IFACE = 'org.freedesktop.portal.Settings';
const GNOME_BACKEND = 'org.freedesktop.impl.portal.desktop.gnome';
const IMPL_IFACE = 'org.freedesktop.impl.portal.Settings';

const IFACE_XML = `<node>
  <interface name="${IMPL_IFACE}">
    <method name="ReadAll">
      <arg type="as" name="namespaces" direction="in"/>
      <arg type="a{sa{sv}}" name="value" direction="out"/>
    </method>
    <method name="Read">
      <arg type="s" name="namespace" direction="in"/>
      <arg type="s" name="key" direction="in"/>
      <arg type="v" name="value" direction="out"/>
    </method>
    <signal name="SettingChanged">
      <arg type="s" name="namespace"/>
      <arg type="s" name="key"/>
      <arg type="v" name="value"/>
    </signal>
    <property name="version" type="u" access="read"/>
  </interface>
</node>`;

// Whether a ReadAll() namespace list asks for org.freedesktop.appearance:
// empty means all, a trailing "*" is a prefix match.
function wantsAppearance(namespaces) {
    if (namespaces.length === 0)
        return true;
    return namespaces.some(ns => ns.endsWith('*')
        ? APPEARANCE.startsWith(ns.slice(0, -1))
        : ns === APPEARANCE);
}

function sameRgb(a, b) {
    return !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
}

export class SettingsPortal {
    constructor() {
        this._accent = null; // [r, g, b] in 0..1, or null
        this._a11ySettings = new Gio.Settings({schema_id: A11Y_SCHEMA});

        this._impl = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, this);
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(Gio.DBus.session,
            BUS_NAME, Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT | Gio.BusNameOwnerFlags.REPLACE,
            null, null);

        // When another backend (GNOME's, after appTint.js sets the nearest
        // GNOME accent) announces its accent, apps would switch to it. Answer
        // with the exact accent again; xdg-desktop-portal forwards signals in
        // order, so ours arrives last.
        this._portalSignalId = Gio.DBus.session.signal_subscribe(PORTAL_NAME,
            PORTAL_IFACE, 'SettingChanged', OBJECT_PATH, APPEARANCE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (!this._accent)
                    return;
                const [, key, value] = params.deepUnpack();
                if (key !== 'accent-color')
                    return;
                if (!sameRgb(value.deepUnpack(), this._accent))
                    this._emitAccent();
            });
    }

    // org.freedesktop.impl.portal.Settings.ReadAll
    ReadAllAsync([namespaces], invocation) {
        const result = {};
        if (this._accent && wantsAppearance(namespaces))
            result[APPEARANCE] = {'accent-color': this._accentVariant()};
        invocation.return_value(new GLib.Variant('(a{sa{sv}})', [result]));
    }

    // org.freedesktop.impl.portal.Settings.Read: NotFound lets
    // xdg-desktop-portal ask the next backend.
    ReadAsync([namespace, key], invocation) {
        if (this._accent && namespace === APPEARANCE && key === 'accent-color') {
            invocation.return_value(new GLib.Variant('(v)', [this._accentVariant()]));
            return;
        }
        invocation.return_dbus_error('org.freedesktop.portal.Error.NotFound',
            'Not provided by the Turtle backend');
    }

    get version() {
        return 2;
    }

    _accentVariant() {
        return new GLib.Variant('(ddd)', this._accent);
    }

    _emit(key, value) {
        this._impl?.emit_signal('SettingChanged',
            new GLib.Variant('(ssv)', [APPEARANCE, key, value]));
    }

    _emitAccent() {
        this._emit('accent-color', this._accentVariant());
    }

    /**
     * Sets the exact accent apps get through the portal, or null to hand the
     * accent back to GNOME's backend.
     *
     * @param {number[]|null} rgb - [r, g, b] in 0..1
     */
    setAccent(rgb) {
        if (rgb ? sameRgb(rgb, this._accent) : !this._accent)
            return;
        this._accent = rgb ? [...rgb] : null;
        if (this._accent) {
            this._emitAccent();
            return;
        }

        // Apps keep the last accent they were sent: send them GNOME's again.
        Gio.DBus.session.call(GNOME_BACKEND, OBJECT_PATH, IMPL_IFACE, 'Read',
            new GLib.Variant('(ss)', [APPEARANCE, 'accent-color']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NO_AUTO_START, -1, null,
            (conn, res) => {
                try {
                    const [value] = conn.call_finish(res).deepUnpack();
                    if (!this._accent)
                        this._emit('accent-color', value);
                } catch (e) {
                    console.debug(`turtle-settings-portal: no GNOME accent to restore: ${e.message}`);
                }
            });
    }

    /**
     * Makes open GTK 4.22+ apps re-read their user CSS
     * (~/.config/gtk-4.0/gtk.css and its imports), without changing the
     * user's reduced-motion setting.
     */
    pulseReducedMotion() {
        const real = this._a11ySettings.get_string('reduced-motion') === 'reduce' ? 1 : 0;
        this._emit('reduced-motion', new GLib.Variant('u', 1 - real));
        this._emit('reduced-motion', new GLib.Variant('u', real));
    }

    destroy() {
        if (this._portalSignalId) {
            Gio.DBus.session.signal_unsubscribe(this._portalSignalId);
            this._portalSignalId = 0;
        }
        if (this._nameId) {
            Gio.bus_unown_name(this._nameId);
            this._nameId = 0;
        }
        this._impl?.unexport();
        this._impl = null;
    }
}
