// turtle-shell: what Spotlight's search finds besides apps (spotlight.js):
// system commands (lock, log out, power off...), Turtle Shell commands,
// Settings pages and Spotlight's own views (Apps, Clipboard), and how all
// results, apps included, rank. (No quick toggles: "Wi-Fi" the toggle next
// to Wi-Fi the Settings page read as a duplicate.)
//
// Everything here is a small list in memory, matched synchronously on each
// keystroke: no D-Bus search providers, nothing that arrives later and
// reorders the results.
//
// Each item: {id, name, description (its tooltip), iconName | gicon, keywords (folded),
// shortcut() (a label, or null), available(), activate()}. An item with
// keepOpen activates with Spotlight still open (switching views). Items
// whose shortcut can be changed (Spotlight's "Set Shortcut…") have a
// binding (shortcuts.js KeyBinding) that shortcut() shows.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from '../main.js';
import * as SystemActions from '../../misc/systemActions.js';
import * as DockPlaces from './dockPlaces.js';
import {KeyBinding} from './shortcuts.js';
import {
    openSettingsApp,
    settingsExecutable,
    showRunningSettingsPage,
} from './settingsPanels.js';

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

// The settings keys of the system actions' shortcuts.
const SYSTEM_BINDINGS = {
    'lock-screen': [MEDIA_KEYS, 'screensaver'],
    'logout': [MEDIA_KEYS, 'logout'],
    'power-off': [MEDIA_KEYS, 'shutdown'],
    'restart': [MEDIA_KEYS, 'reboot'],
    'open-screenshot-ui': [SHELL_KEYBINDINGS, 'show-screenshot-ui'],
};

// An item's binding, and its shortcut() showing it.
function withBinding(schemaId, key) {
    return {
        binding: new KeyBinding(schemaId, key),
        shortcut: () => keybinding(schemaId, key),
    };
}

// Settings pages (gnome-<id>-panel.desktop), shown when installed. Turtle
// Shell's Desktop & Dock page is the "Desktop & Dock" command / panel.
const SETTINGS_PANELS = [
    'wifi', 'network', 'bluetooth', 'background', 'notifications',
    'applications', 'extensions', 'privacy', 'online-accounts', 'sharing',
    'sound', 'power', 'display', 'mouse', 'keyboard', 'printers',
    'universal-access', 'system', 'color', 'wacom', 'wellbeing', 'windows',
    'spotlight',
];
export const TURTLE_PANEL = 'gnome-turtle-panel.desktop';
export const SPOTLIGHT_PANEL = 'gnome-spotlight-panel.desktop';
export const EXTENSIONS_PANEL = 'gnome-extensions-panel.desktop';

function launchDesktopFile(id) {
    const app = Shell.AppSystem.get_default().lookup_app(id);
    if (app) {
        // Raises a running Settings rather than leaving it "ready".
        openSettingsApp(app);
        return;
    }
    // Not installed as a desktop file: the panel by its name.
    const panel = id.replace(/^gnome-(.*)-panel\.desktop$/, '$1');
    const exe = settingsExecutable();
    if (showRunningSettingsPage(panel, [], {exe}))
        return;
    try {
        GLib.spawn_async(null, [exe, panel], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    } catch (e) {
        console.warn(`turtle-spotlight: can't open Settings: ${e.message}`);
    }
}

// Turtle Shell's Settings page (Desktop & Dock); section: 'clipboard' (the
// clipboard history on the Spotlight page) or 'extensions' (the top-level
// Extensions page).
export function openTurtleSettings(section = null) {
    if (section === 'extensions') {
        launchDesktopFile(EXTENSIONS_PANEL);
        return;
    }
    if (!section) {
        launchDesktopFile(TURTLE_PANEL);
        return;
    }
    // The Spotlight page, or Desktop & Dock in an older Settings without it
    // (it redirects 'clipboard' itself when it has one).
    const appSystem = Shell.AppSystem.get_default();
    const spotlightApp = appSystem.lookup_app(SPOTLIGHT_PANEL);
    const panel = spotlightApp ? 'spotlight' : 'turtle';
    // The Settings binary the page's desktop file runs (Turtle's own).
    const app = spotlightApp ?? appSystem.lookup_app(TURTLE_PANEL);
    const exe = app?.app_info?.get_executable() || settingsExecutable();
    if (showRunningSettingsPage(panel, [section], {exe}))
        return;
    try {
        GLib.spawn_async(null, [exe, panel, section], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    } catch (e) {
        console.warn(`turtle-spotlight: can't open Settings: ${e.message}`);
    }
}

// The items, made once per Spotlight (spotlight: for its views and the
// clipboard history).
export class Items {
    constructor(spotlight) {
        this._spotlight = spotlight;
        this._appSystem = Shell.AppSystem.get_default();
        this._panels = null;
        this._turtleKeywords = null;
        this._appSystem.connect('installed-changed', () => {
            this._panels = null;
            this._turtleKeywords = null;
        });
        this._fixed = [
            ...this._modes(),
            ...this._systemActions(),
            ...this._turtleCommands(),
        ];
    }

    // Every item that can show now.
    all() {
        this._panels ??= this._settingsPanels();
        const turtle = lookupSettings('org.gnome.shell.turtle');
        const enabled = key =>
            !turtle?.settings_schema.has_key(key) || turtle.get_boolean(key);
        const allow = {
            settings: enabled('spotlight-search-settings'),
            system: enabled('spotlight-search-system-actions'),
            shell: enabled('spotlight-search-shell-actions'),
        };
        return [...this._fixed, ...this._panels]
            .filter(item => (!item.category || allow[item.category]) && item.available());
    }

    _modes() {
        const spotlight = this._spotlight;
        return [{
            id: 'mode:clipboard',
            category: 'shell',
            name: 'Clipboard',
            description: 'Clipboard history',
            iconName: 'edit-paste-symbolic',
            keywords: tokenize('clipboard history paste copy'),
            ...withBinding('org.gnome.shell.turtle', 'toggle-clipboard'),
            available: () => !!spotlight.clipboard,
            keepOpen: true,
            activate: () => spotlight.setMode('clipboard'),
        }, {
            id: 'mode:apps',
            category: 'shell',
            name: 'Apps',
            description: 'All apps',
            iconName: 'turtle-apps-symbolic',
            keywords: tokenize('apps applications grid all programs launcher'),
            ...withBinding(SHELL_KEYBINDINGS, 'toggle-application-view'),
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
            category: 'system',
            get name() {
                return actions.getName(id);
            },
            description: 'System',
            get iconName() {
                return actions.getIconName(id);
            },
            keywords: actions._actions.get(id).keywords,
            ...SYSTEM_BINDINGS[id] ? withBinding(...SYSTEM_BINDINGS[id]) : {shortcut: () => null},
            available: () => !!actions._actions.get(id).available && !!actions.getName(id),
            activate: () => actions.activateAction(id),
        }));
    }

    _turtleCommands() {
        const items = this;
        const spotlight = this._spotlight;
        const clipboard = () => spotlight.clipboard;
        return [{
            id: 'turtle:clear-clipboard',
            category: 'shell',
            name: 'Clear Clipboard History',
            description: 'Turtle Shell',
            iconName: 'edit-clear-all-symbolic',
            keywords: tokenize('clipboard history clear delete erase'),
            shortcut: () => null,
            available: () => !!clipboard()?.enabled,
            activate: () => clipboard().clear(),
        }, {
            id: 'turtle:pause-clipboard',
            category: 'shell',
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
            category: 'shell',
            name: 'Empty Trash',
            description: 'Turtle Shell',
            iconName: 'user-trash-symbolic',
            keywords: tokenize('trash empty delete bin'),
            shortcut: () => null,
            available: () => true,
            activate: () => DockPlaces.emptyTrash(),
        }, {
            id: 'turtle:overview',
            category: 'shell',
            name: 'Show Overview',
            description: 'Turtle Shell',
            iconName: 'view-grid-symbolic',
            keywords: tokenize('overview activities workspaces windows'),
            binding: new KeyBinding(SHELL_KEYBINDINGS, 'toggle-overview'),
            shortcut: () => keybinding(SHELL_KEYBINDINGS, 'toggle-overview') ??
                formatAccelerator(lookupSettings('org.gnome.mutter')?.get_string('overlay-key')),
            available: () => Main.sessionMode.hasOverview,
            activate: () => Main.overview.show(),
        }, {
            id: 'turtle:settings',
            category: 'settings',
            name: 'Desktop & Dock',
            description: 'Settings',
            iconName: 'preferences-system-symbolic',
            get keywords() {
                return items._turtleSettingsKeywords();
            },
            shortcut: () => null,
            available: () => true,
            activate: () => openTurtleSettings(),
        }];
    }

    _turtleSettingsKeywords() {
        if (this._turtleKeywords)
            return this._turtleKeywords;
        const base = tokenize(
            'turtle shell settings preferences desktop dock top bar panel ' +
            'transparent autohide intellihide edge reveal icon size fullscreen ' +
            'maximized tiled');
        const desktop = this._appSystem.lookup_app(TURTLE_PANEL)?.app_info;
        const fromDesktop = (desktop?.get_keywords() ?? [])
            .flatMap(k => tokenize(k))
            .filter(k => k !== 'spotlight');
        this._turtleKeywords = [...new Set([...base, ...fromDesktop])];
        return this._turtleKeywords;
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
                category: 'settings',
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
