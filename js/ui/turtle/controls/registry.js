// turtle-shell: the Control registry: every registered Control, and where the
// user placed them (org.gnome.shell.turtle.controls).
//
// Placements are ordered id lists per zone, not grid positions, so controls
// that come and go (Wired, Microphone, a Bluetooth adapter) reflow without
// gaps. Lists keep the ids of controls that aren't registered (yet: Network
// and Bluetooth arrive after an async import; or on this machine), so a
// placement change never forgets them. A control is in at most one top bar
// zone and one quick settings zone (the top row or the grid).
//
// An Edit Mode drag shows where it would drop as it goes: preview() lays out
// a draft of the placements without saving it, until commitPreview() saves
// it or preview(null) drops it.

import Gio from 'gi://Gio';

import * as Signals from '../../../misc/signals.js';

import {ClickAction, StatusIconMode, View, Zone} from './control.js';

export const SCHEMA_ID = 'org.gnome.shell.turtle.controls';

// The app indicators' box, placed in the top bar like a control.
export const TRAY_ID = 'turtle-tray';
// The gap between the left and right groups of the quick settings top row.
export const SPACER_ID = 'spacer';

export const PANEL_ZONES = ['left', 'centerBefore', 'centerAfter', 'right'];
export const QS_ZONES = [Zone.QS_TOP_ROW, Zone.QS_GRID];

const QS_KEYS = {
    [Zone.QS_TOP_ROW]: 'qs-top-row',
    [Zone.QS_GRID]: 'qs-grid',
};

// Where controls are placed: an ordered id list per zone.
class Placements {
    constructor(panel, qs) {
        this._panel = panel;
        this._qs = qs;
    }

    copy() {
        const copyLists = lists => Object.fromEntries(
            Object.entries(lists).map(([zone, ids]) => [zone, [...ids]]));
        return new Placements(copyLists(this._panel), copyLists(this._qs));
    }

    equals(other) {
        return JSON.stringify([this._panel, this._qs]) ===
            JSON.stringify([other._panel, other._qs]);
    }

    get panel() {
        return this._panel;
    }

    get qs() {
        return this._qs;
    }

    zoneIds(zone) {
        return [...(this._panel[zone] ?? this._qs[zone] ?? [])];
    }

    placement(id) {
        return {
            panel: PANEL_ZONES.find(z => this._panel[z].includes(id)) ?? null,
            qs: QS_ZONES.find(z => this._qs[z].includes(id)) ?? null,
        };
    }

    // See ControlRegistry.place().
    place(id, zone, beforeId = null) {
        const lists = PANEL_ZONES.includes(zone) ? this._panel : this._qs;
        for (const z of Object.keys(lists))
            lists[z] = lists[z].filter(i => i !== id);
        const list = lists[zone];
        const index = beforeId ? list.indexOf(beforeId) : -1;
        if (index < 0)
            list.push(id);
        else
            list.splice(index, 0, id);
    }

    // kind: 'panel', 'qs' or 'all'
    remove(id, kind) {
        const kinds = {panel: [this._panel], qs: [this._qs], all: [this._panel, this._qs]};
        for (const lists of kinds[kind]) {
            for (const z of Object.keys(lists))
                lists[z] = lists[z].filter(i => i !== id);
        }
    }
}

export class ControlRegistry extends Signals.EventEmitter {
    constructor() {
        super();

        this._controls = new Map();
        this._draft = null; // a Placements that preview() lays out
        this._settings = new Gio.Settings({schema_id: SCHEMA_ID});
        this._settings.connectObject('changed', () => this._load(), this);
        this._loading = false;
        this._load();
    }

    get settings() {
        return this._settings;
    }

    /** @param {TurtleControl} control */
    register(control) {
        if (this._controls.has(control.id))
            throw new Error(`A control with id ${control.id} is already registered`);
        this._controls.set(control.id, control);
        this.emit('control-added', control);
        this.emit('changed');
    }

    unregister(id) {
        const control = this._controls.get(id);
        if (!control)
            return;
        this._controls.delete(id);
        this.emit('control-removed', control);
        this.emit('changed');
    }

    get(id) {
        return this._controls.get(id) ?? null;
    }

    get controls() {
        return [...this._controls.values()];
    }

    _load() {
        // Our own writes reload once they're all done.
        if (this._loading)
            return;
        let panel;
        try {
            panel = JSON.parse(this._settings.get_string('panel-layout'));
        } catch {
            panel = null;
        }
        const panelLists = {};
        for (const zone of PANEL_ZONES)
            panelLists[zone] = Array.isArray(panel?.[zone]) ? panel[zone].filter(i => typeof i === 'string') : [];
        const qsLists = {};
        for (const zone of QS_ZONES)
            qsLists[zone] = this._settings.get_strv(QS_KEYS[zone]);
        this._placements = new Placements(panelLists, qsLists);

        try {
            this._prefs = JSON.parse(this._settings.get_string('control-prefs')) ?? {};
            if (typeof this._prefs !== 'object' || Array.isArray(this._prefs))
                this._prefs = {};
        } catch {
            this._prefs = {};
        }

        this.emit('changed');
    }

    // --- Placements ---

    // What's laid out: the draft while an Edit Mode drag shows its drop.
    get _shown() {
        return this._draft ?? this._placements;
    }

    /**
     * @param {string} zone - a PANEL_ZONES or QS_ZONES name
     * @returns {string[]} the ids in that zone, in order (including ids of
     *   controls that aren't registered)
     */
    zoneIds(zone) {
        return this._shown.zoneIds(zone);
    }

    /**
     * @param {string} id
     * @returns {{panel: string|null, qs: string|null}} the zones holding it
     */
    placement(id) {
        return this._shown.placement(id);
    }

    isInPanel(id) {
        return this.placement(id).panel !== null;
    }

    /**
     * Places a control in a zone, before another id (or at the end), taking
     * it out of the other zone of the same kind (top bar or quick settings).
     *
     * @param {string} id
     * @param {string} zone
     * @param {string|null} beforeId
     */
    place(id, zone, beforeId = null) {
        this._placements.place(id, zone, beforeId);
        this._save(PANEL_ZONES.includes(zone) ? 'panel' : 'qs');
    }

    /**
     * @param {string} id
     * @param {string} kind - 'panel' or 'qs'
     */
    remove(id, kind) {
        this._placements.remove(id, kind);
        this._save(kind);
    }

    /**
     * Forgets a control for good (its extension was uninstalled): takes it
     * out of every zone and drops its display preferences. Disabling or
     * reloading an extension keeps both, so it comes back where it was.
     *
     * @param {string} id
     */
    forget(id) {
        this._placements.remove(id, 'all');
        const prefs = {...this._prefs};
        delete prefs[id];
        this._prefs = prefs;
        this._save('all');
    }

    /**
     * Lays out a change of the placements without saving it, or the saved
     * placements again (null).
     *
     * @param {Function|null} edit - gets a draft to change, with place()
     *   and remove()
     */
    preview(edit) {
        const shown = this._shown;
        let draft = null;
        if (edit) {
            draft = this._placements.copy();
            edit(draft);
        }
        this._draft = draft;
        if (!this._shown.equals(shown))
            this.emit('changed');
    }

    /** Saves what preview() shows. */
    commitPreview() {
        const draft = this._draft;
        if (!draft)
            return;
        this._draft = null;
        if (draft.equals(this._placements))
            return;
        this._placements = draft;
        this._save('layout');
    }

    // kind: 'panel', 'qs', 'layout' (both) or 'all' (and the preferences)
    _save(kind) {
        const {panel, qs} = this._placements;
        this._loading = true;
        try {
            if (kind !== 'qs')
                this._settings.set_string('panel-layout', JSON.stringify(panel));
            if (kind !== 'panel') {
                for (const zone of QS_ZONES)
                    this._settings.set_strv(QS_KEYS[zone], qs[zone]);
            }
            if (kind === 'all')
                this._settings.set_string('control-prefs', JSON.stringify(this._prefs));
        } finally {
            this._loading = false;
        }
        this._load();
    }

    /** Back to the default layout and display preferences. */
    reset() {
        this._loading = true;
        try {
            for (const key of ['panel-layout', 'qs-top-row', 'qs-grid', 'control-prefs'])
                this._settings.reset(key);
        } finally {
            this._loading = false;
        }
        this._load();
    }

    // --- Display preferences ---

    /**
     * @param {TurtleControl} control
     * @returns {object} its display preferences, defaults filled in
     */
    prefs(control) {
        const saved = this._prefs[control.id] ?? {};
        const prefs = {
            qsView: control.supportedViews[0] ?? View.SMALL,
            showIcon: true,
            showText: control.hasShortText && !!control.defaultShowText,
            statusIconMode: control.statusIconModes.includes(StatusIconMode.ACTIVE)
                ? StatusIconMode.ACTIVE : StatusIconMode.OFF,
            compactClick: control.defaultCompactClick ?? ClickAction.MENU,
            // The 2×1 tile's layout (tileLayout.js).
            largeClick: control.defaultLargeClick ?? ClickAction.TOGGLE,
            largeSplit: control.defaultLargeSplit !== false,
            ...saved,
        };
        if (!control.supportedViews.includes(prefs.qsView))
            prefs.qsView = control.supportedViews[0] ?? View.SMALL;
        if (!control.hasShortText)
            prefs.showText = false;
        // Never invisible in the top bar.
        if (!prefs.showIcon && !prefs.showText)
            prefs.showIcon = true;
        if (!control.statusIconModes.includes(prefs.statusIconMode))
            prefs.statusIconMode = StatusIconMode.OFF;
        if (!Object.values(ClickAction).includes(prefs.compactClick))
            prefs.compactClick = control.defaultCompactClick;
        if (!Object.values(ClickAction).includes(prefs.largeClick))
            prefs.largeClick = control.defaultLargeClick ?? ClickAction.TOGGLE;
        if (typeof prefs.largeSplit !== 'boolean')
            prefs.largeSplit = control.defaultLargeSplit !== false;
        return prefs;
    }

    /**
     * @param {TurtleControl} control
     * @param {string} key
     * @param {*} value
     */
    setPref(control, key, value) {
        const saved = {...this._prefs[control.id] ?? {}, [key]: value};
        // Keep the top bar view visible: turning off the last element turns
        // the other one on.
        if (key === 'showIcon' && !value)
            saved.showText = true;
        if (key === 'showText' && !value)
            saved.showIcon = true;
        this._prefs = {...this._prefs, [control.id]: saved};
        this._loading = true;
        try {
            this._settings.set_string('control-prefs', JSON.stringify(this._prefs));
        } finally {
            this._loading = false;
        }
        this._load();
    }

    destroy() {
        this._settings.disconnectObject(this);
    }
}
