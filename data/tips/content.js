// turtle-shell: what the Tips app shows (tips.json), with the user's own
// shortcuts filled in.
//
// Texts in tips.json have two kinds of markup, the same for the app and
// turtleos.org:
//   **bold**
//   {search}    a shortcut from the "keys" table: the user's own here, its
//               default on the website
//   {Ctrl+V}    any other name in braces is just those keys
// (not in titles and "about", which are plain text)
//
// A group has full tips (with a picture and steps) and sections of quick ones
// ({icon, title, text, list, opens}; all but the icon and title may be missing).
// The icon shows what the tip does, not how (a pin, not a mouse button). It is
// one of Adwaita's, or one of our own from icons/ (tips-…-symbolic).
//
// The format is checked by turtle-tools/pr-check.py.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

const FILE = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('tips.json');

export const content = JSON.parse(new TextDecoder().decode(FILE.load_contents(null)[1]));

const byId = new Map(content.groups.flatMap(group =>
    group.tips.map((tip, index) => [tip.id, {group, tip, index}])));

/**
 * @param {string} id - a tip's id
 * @returns {{group: object, tip: object, index: number}|undefined}
 */
export const findTip = id => byId.get(id);

function openSettings(schemaId, key) {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
    return schema?.has_key(key) ? new Gio.Settings({settings_schema: schema}) : null;
}

// The shortcuts in the "keys" table, as the user has them.
const Shortcuts = GObject.registerClass({
    Signals: {'changed': {}},
}, class Shortcuts extends GObject.Object {
    constructor() {
        super();
        this._settings = new Map(); // `${schema} ${key}` -> Gio.Settings or null
    }

    _value(setting) {
        const [schema, key] = setting.split(' ');
        if (!this._settings.has(setting)) {
            const settings = openSettings(schema, key);
            settings?.connect(`changed::${key}`, () => this.emit('changed'));
            this._settings.set(setting, settings);
        }
        return this._settings.get(setting)?.get_value(key).deepUnpack();
    }

    /**
     * @param {string} name - a name from the "keys" table
     * @returns {string} its keys, like "Super+Space", or '' when it has none
     */
    get(name) {
        const {default: fallback, setting, launcher, superKey} = content.keys[name];
        // (Super alone does what the user picked for it)
        if (superKey && (this._value('org.gnome.shell.turtle super-key-action') ?? superKey) === superKey)
            return 'Super';

        const accelerators = launcher
            ? this._value('org.gnome.shell.turtle launchers')
                ?.filter(([target]) => target === launcher).flatMap(([, , keys]) => keys)
            : this._value(setting);
        if (!accelerators)
            return fallback;
        // (media keys are on few keyboards, so they come last)
        const found = [...accelerators].sort((a, b) => a.includes('XF86') - b.includes('XF86'))
            .map(accelerator => Gtk.accelerator_parse(accelerator))
            .find(([ok, key]) => ok && key);
        return found ? Gtk.accelerator_get_label(found[1], found[2]) : '';
    }
});

export const shortcuts = new Shortcuts();

/**
 * @param {string} text - a text from tips.json
 * @returns {{text: string, bold?: boolean, keys?: string[]}[]} its pieces, in order
 */
export function parseText(text) {
    return text.split(/(\*\*.+?\*\*|\{.+?\})/).filter(piece => piece).map(piece => {
        if (piece.startsWith('**'))
            return {text: piece.slice(2, -2), bold: true};
        if (!piece.startsWith('{'))
            return {text: piece};
        const name = piece.slice(1, -1);
        const label = (content.keys[name] ? shortcuts.get(name) : name) || 'Not Set';
        return {text: label, keys: label.split('+')};
    });
}

const plain = text => parseText(text).map(piece => piece.text).join('').toLowerCase();

/**
 * @param {string} query - what the user typed
 * @returns {{tips: object[], quick: object[]}} the tips with every word of it
 */
export function searchTips(query) {
    const words = query.toLowerCase().split(/\s+/).filter(word => word);
    const matches = (group, ...texts) => {
        const all = [group.name.toLowerCase(), ...texts.map(plain)].join('\n');
        return words.every(word => all.includes(word));
    };
    return {
        tips: content.groups.flatMap(group => group.tips.filter(tip =>
            matches(group, tip.title, tip.about ?? '', ...tip.steps, tip.note ?? ''))),
        quick: content.groups.flatMap(group => group.quick.flatMap(({name = '', tips}) => tips.filter(tip =>
            matches(group, name, tip.title, tip.text ?? '', ...tip.list ?? [], tip.opens?.where ?? '')))),
    };
}

/** @returns {string} text for Pango markup */
export const escape = text => GLib.markup_escape_text(text, -1);
