// turtle-shell: keyboard shortcuts set from Spotlight (spotlight.js "Set
// Shortcut…").
//
//  - App shortcuts: org.gnome.shell.turtle app-shortcuts maps app ids to an
//    accelerator. The shell grabs them itself (global.display
//    grab_accelerator(), like gsd-media-keys' custom shortcuts) and opens
//    or focuses the app like a dock click (app.activate_full()), so a
//    running app comes up instead of posting "is ready". Work on the
//    desktop and in the overview.
//  - Commands (Log Out, Lock Screen, Show Overview...) keep their own
//    settings keys (media-keys, shell keybindings); setting one replaces
//    the key's bindings with the new one.
//  - A new shortcut that another known one already uses (a window manager,
//    shell, media key or custom shortcut, a Turtle key, an app shortcut) is
//    a conflict: Spotlight names it and replaces it on confirmation
//    (findConflict()).
//  - Like GNOME Settings, a shortcut needs Ctrl, Alt or Super, except
//    function keys and special keys (media keys, Print).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';
import * as Signals from '../../misc/signals.js';

const SCHEMA = 'org.gnome.shell.turtle';
const APP_KEY = 'app-shortcuts';
const MEDIA_KEYS = 'org.gnome.settings-daemon.plugins.media-keys';
const CUSTOM_KEYBINDING = `${MEDIA_KEYS}.custom-keybinding`;

// Schemas whose 'as' keys are keybindings (checked for conflicts).
const KEYBINDING_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    MEDIA_KEYS,
];

// Turtle's own keybindings, with names.
const TURTLE_KEYBINDINGS = {
    'toggle-spotlight': 'Spotlight',
    'toggle-clipboard': 'Clipboard History',
};

const MODIFIER_KEYS = new Set([
    Clutter.KEY_Shift_L, Clutter.KEY_Shift_R,
    Clutter.KEY_Control_L, Clutter.KEY_Control_R,
    Clutter.KEY_Alt_L, Clutter.KEY_Alt_R,
    Clutter.KEY_Meta_L, Clutter.KEY_Meta_R,
    Clutter.KEY_Super_L, Clutter.KEY_Super_R,
    Clutter.KEY_Hyper_L, Clutter.KEY_Hyper_R,
    Clutter.KEY_ISO_Level3_Shift, Clutter.KEY_ISO_Level5_Shift,
    Clutter.KEY_Caps_Lock, Clutter.KEY_Num_Lock,
]);

const MODIFIER_NAMES = {
    primary: 'ctrl', control: 'ctrl', ctrl: 'ctrl',
    alt: 'alt', mod1: 'alt',
    super: 'super', mod4: 'super',
    shift: 'shift',
    meta: 'meta', hyper: 'hyper',
};

const settingsCache = new Map();

function lookupSettings(schemaId) {
    if (!settingsCache.has(schemaId)) {
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
        settingsCache.set(schemaId, schema ? new Gio.Settings({settings_schema: schema}) : null);
    }
    return settingsCache.get(schemaId);
}

/**
 * @param {string} accel - e.g. '<Super><Shift>t'
 * @returns {string|null} a form two accelerators for the same keys share
 */
export function normalize(accel) {
    if (!accel)
        return null;
    const mods = new Set();
    let rest = accel;
    let m;
    while ((m = /^<([^>]+)>/.exec(rest))) {
        mods.add(MODIFIER_NAMES[m[1].toLowerCase()] ?? m[1].toLowerCase());
        rest = rest.slice(m[0].length);
    }
    if (!rest)
        return null;
    return `${[...mods].sort().join('+')}|${rest.toLowerCase()}`;
}

/**
 * Whether a key press is a modifier on its own (a shortcut in progress).
 *
 * @param {number} keyval
 * @returns {boolean}
 */
export function isModifierKey(keyval) {
    return MODIFIER_KEYS.has(keyval);
}

/**
 * The modifiers of a key press that make shortcuts (no Caps or Num Lock).
 *
 * @param {Clutter.ModifierType} state
 * @returns {Clutter.ModifierType}
 */
export function shortcutModifiers(state) {
    const {CONTROL_MASK, MOD1_MASK, SUPER_MASK, MOD4_MASK, SHIFT_MASK} = Clutter.ModifierType;
    let mods = state & (CONTROL_MASK | MOD1_MASK | SHIFT_MASK);
    if (state & (SUPER_MASK | MOD4_MASK))
        mods |= SUPER_MASK;
    return mods;
}

/**
 * The key a shortcut is recorded with: the layout turns Ctrl+Alt+F1..F12
 * into console switches (Switch_VT_N), which are those F keys.
 *
 * @param {number} keyval
 * @returns {number}
 */
export function baseKeyval(keyval) {
    const vt = /^(?:XF86)?Switch_VT_(\d+)$/.exec(Clutter.keyval_name(keyval) ?? '');
    return vt ? Clutter[`KEY_F${vt[1]}`] ?? keyval : keyval;
}

/**
 * The accelerator for a key press: '<Super><Shift>t'.
 *
 * @param {number} keyval
 * @param {Clutter.ModifierType} mods - shortcutModifiers()
 * @returns {string|null}
 */
export function acceleratorFor(keyval, mods) {
    keyval = baseKeyval(keyval);
    const name = Clutter.keyval_name(Clutter.keyval_to_lower(keyval));
    if (!name)
        return null;
    const {CONTROL_MASK, MOD1_MASK, SUPER_MASK, SHIFT_MASK} = Clutter.ModifierType;
    return `${mods & SUPER_MASK ? '<Super>' : ''}${mods & CONTROL_MASK ? '<Control>' : ''}${
        mods & MOD1_MASK ? '<Alt>' : ''}${mods & SHIFT_MASK ? '<Shift>' : ''}${name}`;
}

/**
 * The modifiers held so far, for a shortcut being recorded: 'Super+Shift+…'.
 *
 * @param {number} keyval - a modifier key just pressed (not in mods yet)
 * @param {Clutter.ModifierType} mods - shortcutModifiers()
 * @returns {string}
 */
export function heldLabel(keyval, mods) {
    const {CONTROL_MASK, MOD1_MASK, SUPER_MASK, SHIFT_MASK} = Clutter.ModifierType;
    const name = Clutter.keyval_name(keyval) ?? '';
    const held = [
        ['Super', mods & SUPER_MASK || /^(Super|Meta|Hyper)_/.test(name)],
        ['Ctrl', mods & CONTROL_MASK || name.startsWith('Control_')],
        ['Alt', mods & MOD1_MASK || name.startsWith('Alt_')],
        ['Shift', mods & SHIFT_MASK || name.startsWith('Shift_')],
    ].filter(([, on]) => on).map(([label]) => label);
    return [...held, '…'].join('+');
}

/**
 * Whether a key press makes a usable shortcut: with Ctrl, Alt or Super, or
 * a function or special key (as GNOME Settings).
 *
 * @param {number} keyval
 * @param {Clutter.ModifierType} mods - shortcutModifiers()
 * @returns {boolean}
 */
export function isValidShortcut(keyval, mods) {
    if (isModifierKey(keyval))
        return false;
    keyval = baseKeyval(keyval);
    const {CONTROL_MASK, MOD1_MASK, SUPER_MASK} = Clutter.ModifierType;
    if (mods & (CONTROL_MASK | MOD1_MASK | SUPER_MASK))
        return true;
    const name = Clutter.keyval_name(keyval) ?? '';
    return /^F\d+$/.test(name) || name.startsWith('XF86') ||
        ['Print', 'Pause', 'Scroll_Lock', 'Sys_Req', 'Break'].includes(name);
}

/**
 * A command's keybinding (a settings key of type 'as' or 's').
 */
export class KeyBinding {
    /**
     * @param {string} schemaId
     * @param {string} key
     */
    constructor(schemaId, key) {
        this.schemaId = schemaId;
        this.key = key;
    }

    get _settings() {
        const settings = lookupSettings(this.schemaId);
        return settings?.settings_schema.has_key(this.key) ? settings : null;
    }

    get available() {
        return !!this._settings?.is_writable(this.key);
    }

    _isList() {
        return this._settings.settings_schema.get_key(this.key)
            .get_value_type().dup_string() === 'as';
    }

    /** @returns {string|null} its first accelerator */
    get() {
        const settings = this._settings;
        if (!settings)
            return null;
        if (this._isList())
            return settings.get_strv(this.key).find(a => a) ?? null;
        return settings.get_string(this.key) || null;
    }

    /** @param {string|null} accel - null: none */
    set(accel) {
        const settings = this._settings;
        if (!settings)
            return;
        if (this._isList())
            settings.set_strv(this.key, accel ? [accel] : []);
        else
            settings.set_string(this.key, accel ?? '');
    }

    same(other) {
        return other instanceof KeyBinding &&
            other.schemaId === this.schemaId && other.key === this.key;
    }
}

/**
 * An app's shortcut (AppShortcuts).
 */
export class AppBinding {
    /**
     * @param {AppShortcuts} shortcuts
     * @param {string} appId
     */
    constructor(shortcuts, appId) {
        this._shortcuts = shortcuts;
        this.appId = appId;
    }

    get available() {
        return this._shortcuts.writable;
    }

    get() {
        return this._shortcuts.get(this.appId);
    }

    set(accel) {
        this._shortcuts.set(this.appId, accel);
    }

    same(other) {
        return other instanceof AppBinding && other.appId === this.appId;
    }
}

/**
 * App shortcuts (see the top), grabbed while the shell runs.
 */
export class AppShortcuts extends Signals.EventEmitter {
    constructor() {
        super();
        this._settings = null;
        this._grabs = new Map(); // action -> app id
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
        if (!schema?.has_key(APP_KEY))
            return;
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._settings.connect(`changed::${APP_KEY}`, () => {
            this._regrab();
            this.emit('changed');
        });
        global.display.connect('accelerator-activated',
            (_display, action, _device, timestamp) => this._onActivated(action, timestamp));
        this._regrab();
    }

    get writable() {
        return !!this._settings?.is_writable(APP_KEY);
    }

    /** @returns {object} app id -> accelerator */
    all() {
        return this._settings?.get_value(APP_KEY).deepUnpack() ?? {};
    }

    /**
     * @param {string} appId
     * @returns {string|null}
     */
    get(appId) {
        return this.all()[appId] || null;
    }

    /**
     * @param {string} appId
     * @param {string|null} accel - null: none
     */
    set(appId, accel) {
        if (!this._settings)
            return;
        const all = this.all();
        if (accel)
            all[appId] = accel;
        else
            delete all[appId];
        this._settings.set_value(APP_KEY, new GLib.Variant('a{ss}', all));
    }

    binding(appId) {
        return new AppBinding(this, appId);
    }

    _regrab() {
        for (const action of this._grabs.keys())
            global.display.ungrab_accelerator(action);
        this._grabs.clear();
        for (const [appId, accel] of Object.entries(this.all())) {
            if (!accel)
                continue;
            const action = global.display.grab_accelerator(accel, Meta.KeyBindingFlags.NONE);
            if (action === Meta.KeyBindingAction.NONE) {
                console.warn(`turtle-shortcuts: can't grab ${accel} for ${appId}`);
                continue;
            }
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action),
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);
            this._grabs.set(action, appId);
        }
    }

    _onActivated(action, timestamp) {
        const appId = this._grabs.get(action);
        if (!appId)
            return;
        const app = Shell.AppSystem.get_default().lookup_app(appId);
        console.log(`turtle-shortcuts: ${appId}${app ? '' : ' (not installed)'}`);
        if (!app)
            return;
        Main.overview.hide();
        app.activate_full(-1, timestamp);
    }
}

// The keybindings known for conflicts: {name, accels, binding, remove(accel)}.
function knownBindings(appShortcuts) {
    const known = [];
    const fromKey = (schemaId, key, name) => {
        const settings = lookupSettings(schemaId);
        const schemaKey = settings?.settings_schema.has_key(key)
            ? settings.settings_schema.get_key(key) : null;
        if (!schemaKey || schemaKey.get_value_type().dup_string() !== 'as')
            return;
        known.push({
            name: name ?? (schemaKey.get_summary() || key),
            accels: settings.get_strv(key),
            binding: new KeyBinding(schemaId, key),
            remove: accel => settings.set_strv(key,
                settings.get_strv(key).filter(a => normalize(a) !== normalize(accel))),
        });
    };
    // Turtle's own first: they win over the stock ones they replace.
    for (const [key, name] of Object.entries(TURTLE_KEYBINDINGS))
        fromKey(SCHEMA, key, name);
    for (const schemaId of KEYBINDING_SCHEMAS) {
        const settings = lookupSettings(schemaId);
        for (const key of settings?.settings_schema.list_keys() ?? [])
            fromKey(schemaId, key);
    }

    // gsd-media-keys' custom shortcuts (Settings → Keyboard).
    const mediaKeys = lookupSettings(MEDIA_KEYS);
    if (mediaKeys?.settings_schema.has_key('custom-keybindings') &&
        Gio.SettingsSchemaSource.get_default().lookup(CUSTOM_KEYBINDING, true)) {
        for (const path of mediaKeys.get_strv('custom-keybindings')) {
            const custom = new Gio.Settings({schema_id: CUSTOM_KEYBINDING, path});
            known.push({
                name: custom.get_string('name') || custom.get_string('command'),
                accels: [custom.get_string('binding')],
                binding: null,
                remove: () => custom.set_string('binding', ''),
            });
        }
    }

    const appSystem = Shell.AppSystem.get_default();
    for (const [appId, accel] of Object.entries(appShortcuts?.all() ?? {})) {
        known.push({
            name: appSystem.lookup_app(appId)?.get_name() ?? appId,
            accels: [accel],
            binding: appShortcuts.binding(appId),
            remove: () => appShortcuts.set(appId, null),
        });
    }
    return known;
}

/**
 * The known shortcut that already uses accel, other than binding's own.
 *
 * @param {string} accel
 * @param {KeyBinding|AppBinding} binding - the one being set
 * @param {AppShortcuts} appShortcuts
 * @returns {{name: string, remove: Function}|null}
 */
export function findConflict(accel, binding, appShortcuts) {
    const wanted = normalize(accel);
    for (const known of knownBindings(appShortcuts)) {
        if (known.binding && binding.same(known.binding))
            continue;
        if (known.accels.some(a => normalize(a) === wanted))
            return {name: known.name, remove: () => known.remove(accel)};
    }
    return null;
}
