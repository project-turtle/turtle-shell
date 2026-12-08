// turtle-shell: what Spotlight's search finds besides apps (spotlight.js):
// system commands (lock, log out, power off...), Turtle Shell commands,
// quick toggles, Settings pages and Spotlight's own views (Apps,
// Clipboard), and how all results, apps included, rank.
//
// Everything here is a small list in memory, matched synchronously on each
// keystroke: no D-Bus search providers, nothing that arrives later and
// reorders the results.
//
// Each item: {id, name, description, iconName | gicon, keywords (folded),
// shortcut() (a label, or null), available(), activate()}. An item with
// keepOpen activates with Spotlight still open (switching views).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from '../main.js';
import * as SystemActions from '../../misc/systemActions.js';
import * as DockPlaces from './dockPlaces.js';

const SHELL_KEYBINDINGS = 'org.gnome.shell.keybindings';
const MEDIA_KEYS = 'org.gnome.settings-daemon.plugins.media-keys';

// --- matching ----------------------------------------------------------

// Lower case, without accents.
export function fold(text) {
    return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

function words(folded) {
    return folded.split(/[^\p{L}\p{N}]+/u).filter(w => w);
}

const collapse = folded => folded.replace(/[^\p{L}\p{N}]+/gu, '');

// A prepared query: matchTier() compares names with it.
export function prepareQuery(text) {
    const folded = fold(text.trim());
    return {folded, collapsed: collapse(folded), terms: words(folded)};
}

// How well a name (and its keywords, folded) matches: 0 the name starts
// with the query, 1 every word of the query starts a word of the name, 2
// every word starts a word of the name or a keyword, 3 the name contains
// it; -1 no match.
export function matchTier(name, keywords, query) {
    if (query.terms.length === 0)
        return -1;
    const folded = fold(name);
    if (folded.startsWith(query.folded) ||
        (query.collapsed && collapse(folded).startsWith(query.collapsed)))
        return 0;
    const nameWords = words(folded);
    if (query.terms.every(t => nameWords.some(w => w.startsWith(t))))
        return 1;
    if (query.terms.every(t => nameWords.some(w => w.startsWith(t)) ||
        keywords.some(k => k.startsWith(t))))
        return 2;
    if (folded.includes(query.folded))
        return 3;
    return -1;
}

const tokenize = text => words(fold(text));

// --- shortcuts ---------------------------------------------------------

const MODIFIERS = {
    super: 'Super',
    primary: 'Ctrl',
    control: 'Ctrl',
    ctrl: 'Ctrl',
    alt: 'Alt',
    mod1: 'Alt',
    shift: 'Shift',
    meta: 'Meta',
    hyper: 'Hyper',
};

// '<Super>l' -> 'Super+L', '<Control><Alt>Delete' -> 'Ctrl+Alt+Delete'.
export function formatAccelerator(accel) {
    if (!accel)
        return null;
    const parts = [];
    let rest = accel;
    let m;
    while ((m = /^<([^>]+)>/.exec(rest))) {
        parts.push(MODIFIERS[m[1].toLowerCase()] ?? m[1]);
        rest = rest.slice(m[0].length);
    }
    if (!rest)
        return null;
    rest = rest.replace(/_[LR]$/, ''); // Super_L
    if (rest.length === 1)
        rest = rest.toUpperCase();
    else
        rest = rest[0].toUpperCase() + rest.slice(1).replace(/_/g, ' ');
    if (!parts.includes(rest))
        parts.push(rest);
    return parts.join('+');
}

const settingsCache = new Map();

function lookupSettings(schemaId) {
    if (!settingsCache.has(schemaId)) {
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
        settingsCache.set(schemaId, schema ? new Gio.Settings({settings_schema: schema}) : null);
    }
    return settingsCache.get(schemaId);
}

// The first binding of a keybinding key, formatted, or null.
export function keybinding(schemaId, key) {
    const settings = lookupSettings(schemaId);
    if (!settings?.settings_schema.has_key(key))
        return null;
    const value = settings.get_value(key);
    const accel = value.get_type_string() === 'as'
        ? value.deepUnpack().find(a => a) : value.deepUnpack();
    return formatAccelerator(accel);
}

// --- the items ---------------------------------------------------------

const SYSTEM_SHORTCUTS = {
    'lock-screen': () => keybinding(MEDIA_KEYS, 'screensaver'),
    'logout': () => keybinding(MEDIA_KEYS, 'logout'),
    'power-off': () => keybinding(MEDIA_KEYS, 'shutdown'),
    'restart': () => keybinding(MEDIA_KEYS, 'reboot'),
    'open-screenshot-ui': () => keybinding(SHELL_KEYBINDINGS, 'show-screenshot-ui'),
};

// Settings pages (gnome-<id>-panel.desktop), shown when installed. Turtle
// Shell's own page is the "Turtle Settings" command.
const SETTINGS_PANELS = [
    'wifi', 'network', 'bluetooth', 'background', 'notifications',
    'multitasking', 'applications', 'privacy', 'online-accounts', 'sharing',
    'sound', 'power', 'display', 'mouse', 'keyboard', 'printers',
    'universal-access', 'system', 'color', 'wacom', 'wellbeing',
];
export const TURTLE_PANEL = 'gnome-turtle-panel.desktop';

function launchDesktopFile(id) {
    const app = Shell.AppSystem.get_default().lookup_app(id);
    if (app) {
        app.app_info.launch([], global.create_app_launch_context(0, -1));
        return;
    }
    // Not installed as a desktop file: the panel by its name.
    const panel = id.replace(/^gnome-(.*)-panel\.desktop$/, '$1');
    try {
        GLib.spawn_async(null, ['gnome-control-center', panel], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    } catch (e) {
        console.warn(`turtle-spotlight: can't open Settings: ${e.message}`);
    }
}

// Turtle Shell's Settings page; section: a part of it to show
// ('clipboard').
export function openTurtleSettings(section = null) {
    if (!section) {
        launchDesktopFile(TURTLE_PANEL);
        return;
    }
    // The Settings binary the page's desktop file runs (Turtle's own).
    const app = Shell.AppSystem.get_default().lookup_app(TURTLE_PANEL);
    const exe = app?.app_info.get_executable() ?? 'gnome-control-center';
    try {
        GLib.spawn_async(null, [exe, 'turtle', section], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    } catch (e) {
        console.warn(`turtle-spotlight: can't open Settings: ${e.message}`);
    }
}

function settingsToggle(schemaId, key, {invert = false} = {}) {
    return {
        available: () => !!lookupSettings(schemaId)?.settings_schema.has_key(key),
        get: () => lookupSettings(schemaId).get_boolean(key) !== invert,
        toggle: () => {
            const settings = lookupSettings(schemaId);
            settings.set_boolean(key, !settings.get_boolean(key));
        },
    };
}

const quickSettings = () => Main.panel?.statusArea?.quickSettings;

const TOGGLES = [
    {
        id: 'toggle:dark-style',
        name: 'Dark Style',
        iconName: 'dark-mode-symbolic',
        keywords: 'dark light theme mode appearance color scheme',
        available: () => !!lookupSettings('org.gnome.desktop.interface'),
        get: () => lookupSettings('org.gnome.desktop.interface')
            .get_string('color-scheme') === 'prefer-dark',
        toggle() {
            lookupSettings('org.gnome.desktop.interface').set_string('color-scheme',
                this.get() ? 'default' : 'prefer-dark');
        },
    },
    {
        id: 'toggle:do-not-disturb',
        name: 'Do Not Disturb',
        iconName: 'notifications-disabled-symbolic',
        keywords: 'dnd notifications banners quiet silence focus',
        ...settingsToggle('org.gnome.desktop.notifications', 'show-banners', {invert: true}),
    },
    {
        id: 'toggle:night-light',
        name: 'Night Light',
        iconName: 'night-light-symbolic',
        keywords: 'night light warm color temperature blue',
        ...settingsToggle('org.gnome.settings-daemon.plugins.color', 'night-light-enabled'),
    },
    {
        id: 'toggle:wifi',
        name: 'Wi-Fi',
        iconName: 'network-wireless-symbolic',
        keywords: 'wifi wireless wlan network internet',
        available: () => !!quickSettings()?._network?._client?.wireless_hardware_enabled,
        get: () => quickSettings()._network._client.wireless_enabled,
        toggle() {
            const client = quickSettings()._network._client;
            client.dbus_set_property('/org/freedesktop/NetworkManager',
                'org.freedesktop.NetworkManager', 'WirelessEnabled',
                new GLib.Variant('b', !client.wireless_enabled), 2000, null)
                .catch(logError);
        },
    },
    {
        id: 'toggle:bluetooth',
        name: 'Bluetooth',
        iconName: 'bluetooth-active-symbolic',
        keywords: 'bluetooth wireless devices',
        available: () => !!quickSettings()?._bluetooth?._client?.available,
        get: () => quickSettings()._bluetooth._client.active,
        toggle: () => quickSettings()._bluetooth._client.toggleActive(),
    },
];

// The items, made once per Spotlight (spotlight: for its views and the
// clipboard history).
export class Items {
    constructor(spotlight) {
        this._spotlight = spotlight;
        this._appSystem = Shell.AppSystem.get_default();
        this._panels = null;
        this._appSystem.connect('installed-changed', () => (this._panels = null));
        this._fixed = [
            ...this._modes(),
            ...this._systemActions(),
            ...this._turtleCommands(),
            ...TOGGLES.map(t => this._toggle(t)),
        ];
    }

    // Every item that can show now.
    all() {
        this._panels ??= this._settingsPanels();
        return [...this._fixed, ...this._panels].filter(item => item.available());
    }

    _modes() {
        const spotlight = this._spotlight;
        return [{
            id: 'mode:clipboard',
            name: 'Clipboard',
            description: 'Clipboard history',
            iconName: 'edit-paste-symbolic',
            keywords: tokenize('clipboard history paste copy'),
            shortcut: () => keybinding('org.gnome.shell.turtle', 'toggle-clipboard'),
            available: () => !!spotlight.clipboard,
            keepOpen: true,
            activate: () => spotlight.setMode('clipboard'),
        }, {
            id: 'mode:apps',
            name: 'Apps',
            description: 'All apps',
            iconName: 'view-app-grid-symbolic',
            keywords: tokenize('apps applications grid all programs launcher'),
            shortcut: () => keybinding(SHELL_KEYBINDINGS, 'toggle-application-view'),
            available: () => true,
            keepOpen: true,
            activate: () => spotlight.setMode('apps'),
        }];
    }

    _systemActions() {
        const actions = SystemActions.getDefault();
        // (no public list of the actions: their ids, names and keywords)
        return [...actions._actions.keys()].map(id => ({
            id: `system:${id}`,
            get name() {
                return actions.getName(id);
            },
            description: 'System',
            get iconName() {
                return actions.getIconName(id);
            },
            keywords: actions._actions.get(id).keywords,
            shortcut: SYSTEM_SHORTCUTS[id] ?? (() => null),
            available: () => !!actions._actions.get(id).available && !!actions.getName(id),
            activate: () => actions.activateAction(id),
        }));
    }

    _turtleCommands() {
        const spotlight = this._spotlight;
        const clipboard = () => spotlight.clipboard;
        return [{
            id: 'turtle:clear-clipboard',
            name: 'Clear Clipboard History',
            description: 'Turtle Shell',
            iconName: 'edit-clear-all-symbolic',
            keywords: tokenize('clipboard history clear delete erase'),
            shortcut: () => null,
            available: () => !!clipboard()?.enabled,
            activate: () => clipboard().clear(),
        }, {
            id: 'turtle:pause-clipboard',
            get name() {
                return clipboard()?.paused
                    ? 'Resume Clipboard History' : 'Pause Clipboard History';
            },
            description: 'Turtle Shell',
            get iconName() {
                return clipboard()?.paused
                    ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
            },
            keywords: tokenize('clipboard history pause resume stop start incognito private'),
            shortcut: () => null,
            available: () => !!clipboard()?.enabled,
            activate: () => (clipboard().paused = !clipboard().paused),
        }, {
            id: 'turtle:empty-trash',
            name: 'Empty Trash',
            description: 'Turtle Shell',
            iconName: 'user-trash-symbolic',
            keywords: tokenize('trash empty delete bin'),
            shortcut: () => null,
            available: () => true,
            activate: () => DockPlaces.emptyTrash(),
        }, {
            id: 'turtle:overview',
            name: 'Show Overview',
            description: 'Turtle Shell',
            iconName: 'view-grid-symbolic',
            keywords: tokenize('overview activities workspaces windows'),
            shortcut: () => keybinding(SHELL_KEYBINDINGS, 'toggle-overview') ??
                formatAccelerator(lookupSettings('org.gnome.mutter')?.get_string('overlay-key')),
            available: () => Main.sessionMode.hasOverview,
            activate: () => Main.overview.show(),
        }, {
            id: 'turtle:settings',
            name: 'Turtle Settings',
            description: 'Turtle Shell',
            iconName: 'preferences-system-symbolic',
            keywords: tokenize('turtle shell settings preferences dock top bar'),
            shortcut: () => null,
            available: () => true,
            activate: () => openTurtleSettings(),
        }];
    }

    _toggle(toggle) {
        return {
            id: toggle.id,
            name: toggle.name,
            get description() {
                return toggle.get() ? 'On · Turn off' : 'Off · Turn on';
            },
            iconName: toggle.iconName,
            keywords: tokenize(`${toggle.keywords} toggle on off`),
            shortcut: () => null,
            available: () => {
                try {
                    return toggle.available();
                } catch {
                    return false;
                }
            },
            activate: () => toggle.toggle(),
        };
    }

    _settingsPanels() {
        const items = [];
        for (const panel of SETTINGS_PANELS) {
            const id = `gnome-${panel}-panel.desktop`;
            const app = this._appSystem.lookup_app(id);
            if (!app)
                continue;
            const info = app.app_info;
            items.push({
                id: `settings:${panel}`,
                name: app.get_name(),
                description: 'Settings',
                gicon: info.get_icon(),
                keywords: [
                    ...tokenize('settings'),
                    ...(info.get_keywords() ?? []).flatMap(k => tokenize(k)),
                ],
                shortcut: () => null,
                available: () => true,
                activate: () => launchDesktopFile(id),
            });
        }
        return items;
    }
}
