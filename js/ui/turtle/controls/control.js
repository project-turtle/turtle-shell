// turtle-shell: a Control: the model behind one item of the top bar and quick
// settings (Wi-Fi, Volume, Caffeine…).
//
// A Control holds state and behavior only. Turtle Shell builds the actors
// (views) for every place it is shown (views.js), so the same Control can sit
// in quick settings and the top bar at the same time, or nowhere.
//
// What a Control declares:
//  1. Base state: icon (dynamic, follows the state), menuIcon (the menu
//     header's icon, defaults to icon), title, subtitle, shortText (e.g.
//     "84%", "24m", shown next to the icon in the top bar), active (the accent
//     "on" look), toggleable (click toggles; a toggle switch in the menu
//     header unless the descriptor says headerSwitch: false, e.g. Power
//     Mode, which isn't on/off), hasMenu, visible (e.g. follows hardware
//     presence).
//  2. Optional slider: sliderValue in 0..sliderMax, sliderLabel (on the
//     right of the slider row's header line, e.g. what it controls; with a
//     menu it opens it), sliderTitle (the header's title when not title or
//     name), onSliderChanged(), onSliderDragBegin/End(),
//     onSliderIconClick().
//  3. Optional custom indicator: createIndicatorActor({surface}) for top bar
//     or status icon drawings that aren't a plain icon.
// Plus getContextSettings() for its own entries in the right-click menu.
//
// GNOME's stock quick settings items are wrapped by gnomeAdapters.js;
// Turtle's own Controls live in builtin/.

import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

export const Zone = {
    PANEL: 'panel',
    QS_GRID: 'qs-grid',
    QS_TOP_ROW: 'qs-top-row',
};

// How a Control looks in the quick settings grid.
export const View = {
    LARGE: 'large', // 2×1 pill
    SMALL: 'small', // 1×1 icon button
    SLIDER: 'slider', // 4×1 slider row
};

export const StatusIconMode = {
    OFF: 'off',
    ACTIVE: 'active',
    ALWAYS: 'always',
};

export const ClickAction = {
    MENU: 'menu',
    TOGGLE: 'toggle',
};

export const LockPolicy = {
    HIDDEN: 'hidden',
    READ_ONLY: 'read-only',
    ALLOWED: 'allowed',
};

/**
 * @param {Gio.Icon|string|null} icon
 * @returns {Gio.Icon|null}
 */
export function toGicon(icon) {
    if (!icon)
        return null;
    if (icon instanceof Gio.Icon)
        return icon;
    return new Gio.ThemedIcon({name: icon});
}

const DESCRIPTOR_DEFAULTS = {
    id: null,
    name: null,
    supportedZones: [Zone.PANEL, Zone.QS_GRID, Zone.QS_TOP_ROW],
    supportedViews: [View.LARGE, View.SMALL],
    hasShortText: false,
    defaultShowText: false,
    hasStatusIcon: false,
    defaultCompactClick: ClickAction.MENU,
    // What a click on its 2×1 tile does, and whether the tile is split
    // (tileLayout.js; toggleable controls with a menu).
    defaultLargeClick: ClickAction.TOGGLE,
    defaultLargeSplit: true,
    lockPolicy: LockPolicy.HIDDEN,
    hasSlider: false,
    // A toggleable control's menu header has a switch.
    headerSwitch: true,
    // Its section of the Controls Palette (categories.js), or null.
    category: null,
    // Adapters (whose status icon is upstream's) offer Off / When Active only.
    statusIconModes: [StatusIconMode.OFF, StatusIconMode.ACTIVE, StatusIconMode.ALWAYS],
};

export const TurtleControl = GObject.registerClass({
    Properties: {
        'title': GObject.ParamSpec.string('title', null, null,
            GObject.ParamFlags.READWRITE, ''),
        'subtitle': GObject.ParamSpec.string('subtitle', null, null,
            GObject.ParamFlags.READWRITE, null),
        'short-text': GObject.ParamSpec.string('short-text', null, null,
            GObject.ParamFlags.READWRITE, null),
        'active': GObject.ParamSpec.boolean('active', null, null,
            GObject.ParamFlags.READWRITE, false),
        'sensitive': GObject.ParamSpec.boolean('sensitive', null, null,
            GObject.ParamFlags.READWRITE, true),
        'visible': GObject.ParamSpec.boolean('visible', null, null,
            GObject.ParamFlags.READWRITE, true),
        'toggleable': GObject.ParamSpec.boolean('toggleable', null, null,
            GObject.ParamFlags.READWRITE, false),
        'has-menu': GObject.ParamSpec.boolean('has-menu', null, null,
            GObject.ParamFlags.READWRITE, false),
        'icon': GObject.ParamSpec.object('icon', null, null,
            GObject.ParamFlags.READWRITE, Gio.Icon),
        'fallback-icon-name': GObject.ParamSpec.string('fallback-icon-name', null, null,
            GObject.ParamFlags.READWRITE, null),
        'menu-icon': GObject.ParamSpec.object('menu-icon', null, null,
            GObject.ParamFlags.READWRITE, Gio.Icon),
        'status-icon-visible': GObject.ParamSpec.boolean('status-icon-visible', null, null,
            GObject.ParamFlags.READWRITE, false),
        'slider-value': GObject.ParamSpec.double('slider-value', null, null,
            GObject.ParamFlags.READWRITE, 0, Number.MAX_VALUE, 0),
        'slider-max': GObject.ParamSpec.double('slider-max', null, null,
            GObject.ParamFlags.READWRITE, 0, Number.MAX_VALUE, 1),
        'slider-label': GObject.ParamSpec.string('slider-label', null, null,
            GObject.ParamFlags.READWRITE, null),
    },
    Signals: {
        // The control's context settings changed (rebuild open menus).
        'context-settings-changed': {},
        'destroy': {},
    },
}, class TurtleControl extends GObject.Object {
    /**
     * @param {object} descriptor - static metadata (see DESCRIPTOR_DEFAULTS)
     * @param {object} [props] - initial property values
     */
    constructor(descriptor, props = {}) {
        super(props);
        Object.assign(this, DESCRIPTOR_DEFAULTS, descriptor);
        if (!this.id)
            throw new Error('A control needs an id');
        this.name ??= this.id;
        if (!this.hasSlider)
            this.supportedViews = this.supportedViews.filter(v => v !== View.SLIDER);
    }

    // The quick settings menu (a quickSettings.js QuickToggleMenu) the
    // views show, set by views.js (Turtle controls) or the adapter.
    get qsMenu() {
        return this._qsMenu ?? null;
    }

    // The 2×1 tile of the grid, or null (views.js builds one for Turtle
    // controls).
    get largeTile() {
        return this._largeTile ?? null;
    }

    // The 4×1 slider row, or null.
    get sliderTile() {
        return this._sliderTile ?? null;
    }

    // The control's stock top row actor (adapters of the system row only).
    get topRowActor() {
        return null;
    }

    /** The primary action: toggle, or the button's action. */
    activate() {
    }

    // eslint-disable-next-line no-unused-vars
    onScroll(dx, dy) {
        return false;
    }

    onSliderChanged(value) {
        this.sliderValue = value;
    }

    onSliderDragBegin() {
    }

    onSliderDragEnd() {
    }

    onSliderIconClick() {
    }

    /**
     * Fills the control's menu (Turtle controls; adapters already have one).
     *
     * @param {object} _menu - a quickSettings.js QuickToggleMenu
     */
    buildMenu(_menu) {
    }

    /** @returns {Clutter.Actor|null} an actor shown after the menu title */
    createHeaderSuffix() {
        return null;
    }

    /**
     * @param {object} _params
     * @param {string} _params.surface - 'panel' or 'status-cluster'
     * @returns {Clutter.Actor|null} a custom drawing replacing the icon
     */
    createIndicatorActor(_params) {
        return null;
    }

    /**
     * Declarative entries for the control's right-click menu:
     * {type: 'toggle', label, value, onChange(bool)},
     * {type: 'radio', label, value, options: [{value, label}], onChange(value)},
     * {type: 'button', label, onClick()}, {type: 'separator'},
     * {type: 'submenu', label, entries: [...]} (a row that expands in place
     * to show the other kinds of entries; label can name the current
     * choice, e.g. "Show 20 Newest")
     *
     * @param {object} _where
     * @param {string} _where.zone - where it was right-clicked (Zone)
     * @returns {object[]}
     */
    getContextSettings(_where) {
        return [];
    }

    destroy() {
        this.emit('destroy');
    }
});
