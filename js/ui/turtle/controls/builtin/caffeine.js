// turtle-shell: Caffeine: keeps the computer awake (no automatic suspend, no
// screen blanking), until turned off or for a chosen time.
//
// Asks gnome-session for an inhibitor (suspend | idle) owned by the shell,
// so it goes away with the shell: Caffeine always starts off. Without a
// session manager (headless tests) it still turns on and off, inhibiting
// nothing.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as GnomeSession from '../../../../misc/gnomeSession.js';
import * as PopupMenu from '../../../popupMenu.js';

import {ClickAction, LockPolicy, TurtleControl, View, toGicon} from '../control.js';

const ICON_ON = 'turtle-caffeine-on-symbolic';
const ICON_OFF = 'turtle-caffeine-off-symbolic';
const DURATION_KEY = 'caffeine-default-duration';
const TICK_SECONDS = 15;

// Minutes; 0 stays on until turned off.
export const DURATIONS = [0, 5, 15, 30, 60, 120];

/**
 * @param {number} minutes
 * @returns {string}
 */
function durationLabel(minutes) {
    if (minutes === 0)
        return _('Until Turned Off');
    if (minutes < 60)
        return ngettext('%d Minute', '%d Minutes', minutes).format(minutes);
    const hours = minutes / 60;
    return ngettext('%d Hour', '%d Hours', hours).format(hours);
}

/**
 * @param {number} seconds - time left
 * @returns {string} e.g. "24m", "1h 5m"
 */
export function shortTimeLeft(seconds) {
    const minutes = Math.max(1, Math.ceil(seconds / 60));
    if (minutes < 60)
        return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export class CaffeineControl extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    constructor(settings) {
        super({
            id: 'turtle.caffeine',
            name: _('Caffeine'),
            supportedViews: [View.LARGE, View.SMALL],
            hasShortText: true,
            hasStatusIcon: true,
            defaultCompactClick: ClickAction.TOGGLE,
            lockPolicy: LockPolicy.HIDDEN,
        }, {
            title: _('Caffeine'),
            toggleable: true,
            hasMenu: true,
        });
        this._settings = settings;
        this._cookie = null;
        this._pending = false;
        this._endTime = 0;
        this._tickId = 0;
        this._durationItems = new Map();
        this.menuIcon = toGicon(ICON_ON);
        this._settings.connectObject(`changed::${DURATION_KEY}`,
            () => this.emit('context-settings-changed'), this);
        this._sync();
    }

    get defaultDuration() {
        return this._settings.get_int(DURATION_KEY);
    }

    // Seconds left, or 0 when on until turned off (or off).
    get timeLeft() {
        if (!this.active || !this._endTime)
            return 0;
        return Math.max(0, (this._endTime - GLib.get_monotonic_time()) / GLib.USEC_PER_SEC);
    }

    get inhibiting() {
        return this._cookie !== null;
    }

    activate() {
        if (this.active)
            this.turnOff();
        else
            this.turnOn(this.defaultDuration);
    }

    /** @param {number} minutes - 0 for until turned off */
    turnOn(minutes) {
        this._removeTick();
        this._endTime = minutes > 0
            ? GLib.get_monotonic_time() + minutes * 60 * GLib.USEC_PER_SEC : 0;
        if (minutes > 0) {
            this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TICK_SECONDS, () => {
                if (this.timeLeft <= 0) {
                    this._tickId = 0;
                    this.turnOff();
                    return GLib.SOURCE_REMOVE;
                }
                this._sync();
                return GLib.SOURCE_CONTINUE;
            });
        }
        this._minutes = minutes;
        this.active = true;
        this._inhibit();
        this._sync();
    }

    turnOff() {
        this._removeTick();
        this._endTime = 0;
        this._minutes = null;
        this.active = false;
        this._uninhibit();
        this._sync();
    }

    _removeTick() {
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
    }

    _inhibit() {
        if (this._cookie !== null || this._pending)
            return;
        this._pending = true;
        const flags = GnomeSession.InhibitFlags.SUSPEND | GnomeSession.InhibitFlags.IDLE;
        Gio.DBus.session.call(
            'org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', 'Inhibit',
            new GLib.Variant('(susu)', ['org.gnome.Shell', 0, _('Caffeine is on'), flags]),
            new GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, -1, null,
            (connection, result) => {
                this._pending = false;
                let cookie;
                try {
                    [cookie] = connection.call_finish(result).deepUnpack();
                } catch (e) {
                    console.log(`turtle-caffeine: no inhibitor: ${e.message}`);
                    return;
                }
                this._cookie = cookie;
                // Turned off while asking.
                if (!this.active)
                    this._uninhibit();
            });
    }

    _uninhibit() {
        if (this._cookie === null)
            return;
        const cookie = this._cookie;
        this._cookie = null;
        Gio.DBus.session.call(
            'org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', 'Uninhibit',
            new GLib.Variant('(u)', [cookie]),
            null, Gio.DBusCallFlags.NONE, -1, null,
            (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (e) {
                    console.log(`turtle-caffeine: Uninhibit failed: ${e.message}`);
                }
            });
    }

    _sync() {
        this.icon = toGicon(this.active ? ICON_ON : ICON_OFF);
        const left = this.timeLeft;
        if (!this.active) {
            this.subtitle = null;
            this.shortText = null;
        } else if (left > 0) {
            this.shortText = shortTimeLeft(left);
            this.subtitle = _('%s left').format(this.shortText);
        } else {
            this.shortText = '∞';
            this.subtitle = _('Until turned off');
        }
        for (const [minutes, item] of this._durationItems) {
            item.setOrnament(this.active && this._minutes === minutes
                ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
        }
    }

    buildMenu(menu) {
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Keep Awake')));
        for (const minutes of DURATIONS) {
            const item = menu.addAction(durationLabel(minutes), () => this.turnOn(minutes));
            this._durationItems.set(minutes, item);
        }
        this._sync();
    }

    getContextSettings() {
        return [{
            type: 'radio',
            label: _('Default Duration'),
            value: this.defaultDuration,
            options: DURATIONS.map(m => ({value: m, label: durationLabel(m)})),
            onChange: value => this._settings.set_int(DURATION_KEY, value),
        }];
    }

    destroy() {
        this.turnOff();
        this._settings.disconnectObject(this);
        super.destroy();
    }
}
