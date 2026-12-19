// turtle-shell: right-click options of the top bar clock and of quick
// settings outside its controls, in the declarative format of
// getContextSettings() (control.js), and the parts of their menus they hide.
//
// Clock (right-click it): Show Date, Show Weekday, Show Seconds and 24-Hour
// Time (the stock org.gnome.desktop.interface keys GnomeDesktop.WallClock
// follows), and Menu Items: Events, World Clocks and Weather in the calendar
// (only those that would show: calendars set up, Clocks / Weather
// installed), hidden ids saved in `calendar-hidden`.
//
// Quick settings (right-click the Background Apps row or an empty spot):
// Background Apps (`show-background-apps`). The empty spot offers it too
// because a hidden row can't be right-clicked.
//
// Hiding uses one-line hooks in the stock sections (turtleHidden, read by
// their _sync() / _syncVisibility() in dateMenu.js and backgroundApps.js),
// so the stock conditions keep working underneath.

import Gio from 'gi://Gio';

import * as Main from '../../main.js';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CALENDAR_HIDDEN_KEY = 'calendar-hidden';
const BACKGROUND_APPS_KEY = 'show-background-apps';

// In menu order. shown(dateMenu): whether stock would show it (see each
// section's _sync() in dateMenu.js).
const CALENDAR_SECTIONS = [
    {
        id: 'events',
        label: () => _('Events'),
        section: m => m._eventsItem,
        shown: m => !!m._eventSource?.hasCalendars,
    },
    {
        id: 'world-clocks',
        label: () => _('World Clocks'),
        section: m => m._clocksItem,
        shown: m => m._clocksItem._clocksApp != null,
    },
    {
        id: 'weather',
        label: () => _('Weather'),
        section: m => m._weatherItem,
        shown: m => !!m._weatherItem._weatherClient.available,
    },
];

export class AreaSettings {
    /**
     * @param {Gio.Settings} settings - org.gnome.shell.turtle.controls
     * @param {object} qs - Main.panel.statusArea.quickSettings
     */
    constructor(settings, qs) {
        this._settings = settings;
        this._interface = new Gio.Settings({schema_id: INTERFACE_SCHEMA});
        this._backgroundApps = qs._backgroundApps?.quickSettingsItems ?? [];
        settings.connectObject(
            `changed::${CALENDAR_HIDDEN_KEY}`, () => this._syncCalendar(),
            `changed::${BACKGROUND_APPS_KEY}`, () => this._syncBackgroundApps(),
            this);
        this._syncCalendar();
        this._syncBackgroundApps();
    }

    get _dateMenu() {
        return Main.panel.statusArea.dateMenu ?? null;
    }

    /** @returns {Clutter.Actor[]} the stock Background Apps rows */
    get backgroundAppsItems() {
        return this._backgroundApps;
    }

    _syncCalendar() {
        const dateMenu = this._dateMenu;
        if (!dateMenu)
            return;
        const hidden = this._settings.get_strv(CALENDAR_HIDDEN_KEY);
        for (const {id, section} of CALENDAR_SECTIONS) {
            const actor = section(dateMenu);
            actor.turtleHidden = hidden.includes(id);
            actor._sync();
        }
    }

    _syncBackgroundApps() {
        const hidden = !this._settings.get_boolean(BACKGROUND_APPS_KEY);
        for (const item of this._backgroundApps) {
            item.turtleHidden = hidden;
            item._syncVisibility?.();
        }
    }

    _interfaceToggle(label, key) {
        return {
            type: 'toggle',
            label,
            value: this._interface.get_boolean(key),
            onChange: value => this._interface.set_boolean(key, value),
        };
    }

    /** @returns {object[]} the clock's right-click entries */
    clockSettings() {
        const entries = [
            this._interfaceToggle(_('Show Date'), 'clock-show-date'),
            this._interfaceToggle(_('Show Weekday'), 'clock-show-weekday'),
            this._interfaceToggle(_('Show Seconds'), 'clock-show-seconds'),
            {
                type: 'toggle',
                label: _('24-Hour Time'),
                value: this._interface.get_string('clock-format') === '24h',
                onChange: value => this._interface.set_string('clock-format', value ? '24h' : '12h'),
            },
        ];

        const dateMenu = this._dateMenu;
        const hidden = new Set(this._settings.get_strv(CALENDAR_HIDDEN_KEY));
        const offered = dateMenu && Main.sessionMode.allowSettings
            ? CALENDAR_SECTIONS.filter(s => s.shown(dateMenu)) : [];
        if (offered.length > 0) {
            entries.push({
                type: 'submenu',
                label: _('Menu Items'),
                entries: offered.map(({id, label}) => ({
                    type: 'toggle',
                    label: label(),
                    value: !hidden.has(id),
                    onChange: value => {
                        const ids = new Set(this._settings.get_strv(CALENDAR_HIDDEN_KEY));
                        if (value)
                            ids.delete(id);
                        else
                            ids.add(id);
                        this._settings.set_strv(CALENDAR_HIDDEN_KEY, [...ids]);
                    },
                })),
            });
        }
        return entries;
    }

    /** @returns {object[]} the right-click entries of quick settings outside its controls */
    quickSettingsAreaSettings() {
        return [{
            type: 'toggle',
            label: _('Background Apps'),
            value: this._settings.get_boolean(BACKGROUND_APPS_KEY),
            onChange: value => this._settings.set_boolean(BACKGROUND_APPS_KEY, value),
        }];
    }

    destroy() {
        this._settings.disconnectObject(this);
        const dateMenu = this._dateMenu;
        for (const {section} of dateMenu ? CALENDAR_SECTIONS : []) {
            const actor = section(dateMenu);
            actor.turtleHidden = false;
            actor._sync();
        }
        for (const item of this._backgroundApps) {
            item.turtleHidden = false;
            item._syncVisibility?.();
        }
    }
}
