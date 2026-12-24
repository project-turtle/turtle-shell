// turtle-shell: the right-click menu of controls (and of the top bar).
//
// A control's options for where it was clicked:
//  - compact views (top bar, 1×1, top row) of controls that toggle and have
//    a menu, when a click toggles: Show Menu (first), and Click Action
//    (Open Menu / Toggle);
//  - 2×1 tiles of those: Click Action and Split Button (tileLayout.js), and
//    Show Menu first when the whole tile toggles;
//  - quick settings: Style (Large / Small / Slider, when it has several),
//    Top Bar Status Icon (Off / When Active / Always; not while it's in the
//    top bar), Remove from Quick Settings;
//  - top bar: Show Icon and Show Text (for controls with text; one always
//    stays on, and isn't offered while it's the only one), Remove from Top
//    Bar;
// then the control's own settings (getContextSettings(): toggle, radio,
// button, separator, and submenu: a row that expands in place to show its
// own entries, like the dock folders' Show All). What changes the layout (Style, Remove) is only
// offered in Edit Mode; outside it the menu ends with Edit Layout…, which
// is all the empty top bar offers. (In Edit Mode the empty bar has no
// menu, and Show Menu isn't offered: menus don't open then.) The clock and
// quick settings outside its controls have options too (areaSettings.js),
// offered outside Edit Mode only.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from '../../main.js';
import * as PopupMenu from '../../popupMenu.js';

import {ClickAction, StatusIconMode, View, Zone} from './control.js';
import {hasTileLayouts} from './tileLayout.js';

/**
 * Runs a context menu action once the menu's grab is gone.
 *
 * @param {Function} callback
 */
function afterMenu(callback) {
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
}

const VIEW_LABELS = {
    [View.LARGE]: () => _('Large'),
    [View.SMALL]: () => _('Small'),
    [View.SLIDER]: () => _('Slider'),
};

const STATUS_LABELS = {
    [StatusIconMode.OFF]: () => _('Off'),
    [StatusIconMode.ACTIVE]: () => _('When Active'),
    [StatusIconMode.ALWAYS]: () => _('Always'),
};

export class ContextMenus {
    constructor(controls) {
        this._controls = controls;
        this._registry = controls.registry;
        this._menu = null;
        this._manager = null;
        this._target = null;

        // The menu points at the clicked point.
        this._anchor = new St.Widget({width: 1, height: 1, opacity: 0, reactive: false});
        Main.uiGroup.add_child(this._anchor);
    }

    get menu() {
        return this._menu;
    }

    close() {
        this._menu?.close({animate: false});
    }

    /** @returns {TurtleControl|null} the control whose menu is open */
    get control() {
        return this._menu ? this._target?.control ?? null : null;
    }

    /**
     * A control was unregistered: its menu (if open) goes right away.
     *
     * @param {TurtleControl} control
     */
    controlRemoved(control) {
        if (this._target?.control === control)
            this._destroyMenu();
    }

    /**
     * The control's own settings changed (notifyContextSettingsChanged()):
     * an open menu of it is made again in place.
     *
     * @param {TurtleControl} control
     */
    refresh(control) {
        const target = this._target;
        if (!this._menu?.isOpen || target?.control !== control)
            return;
        const {x, y} = this._point;
        this.open(target, x, y);
    }

    /**
     * @param {object|null} target - {control, zone, actor}, {settings}
     *   (declarative entries of something that isn't a control: the clock,
     *   quick settings outside its controls) or null for the top bar itself
     * @param {number} x - stage x of the click
     * @param {number} y - stage y of the click
     */
    open(target, x, y) {
        this._destroyMenu();
        if (this._controls.locked)
            return;
        const editing = this._controls.editMode.active;
        // In Edit Mode only controls have options.
        if (editing && !target?.control)
            return;

        this._target = target;
        this._point = {x, y};
        const sourceActor = target?.actor ?? this._anchor;
        if (!target?.actor) {
            this._anchor.set_position(Math.round(x), Math.round(y));
            Main.uiGroup.set_child_above_sibling(this._anchor, null);
        }

        const menu = new PopupMenu.PopupMenu(sourceActor, 0.5, St.Side.TOP);
        menu.actor.add_style_class_name('turtle-control-context-menu');
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._menu = menu;
        this._manager = new PopupMenu.PopupMenuManager(sourceActor);
        this._manager.addMenu(menu);

        if (target?.control)
            this._fillControl(menu, target, editing);
        for (const entry of target?.settings ?? [])
            this._addSetting(menu, entry);
        if (!editing) {
            if (target)
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(_('Edit Layout…'),
                () => afterMenu(() => this._controls.editMode.enter()));
        }

        menu.connect('open-state-changed', (_m, isOpen) => {
            if (!isOpen) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    if (this._menu === menu)
                        this._destroyMenu();
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        menu.open();
    }

    _destroyMenu() {
        const menu = this._menu;
        if (!menu)
            return;
        this._menu = null;
        this._target = null;
        // Closed first: removeMenu() leaves an open menu the active one.
        if (menu.isOpen)
            menu.close({animate: false});
        this._manager?.removeMenu(menu);
        this._manager = null;
        menu.destroy();
    }

    _section(menu, title) {
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(title));
    }

    _radio(menu, options, current, onChange) {
        for (const {value, label, sensitive = true} of options) {
            const item = menu.addAction(label, () => onChange(value));
            item.setOrnament(value === current ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
            item.setSensitive(sensitive);
        }
    }

    // The view a control's menu opens from.
    _menuView({control, zone, actor}) {
        if (zone === Zone.PANEL)
            return this._controls.panelLayout.button(control.id);
        return actor;
    }

    _fillControl(menu, target, editing) {
        const {control, zone, compact} = target;
        const registry = this._registry;
        const prefs = registry.prefs(control);
        const set = (key, value) => registry.setPref(control, key, value);
        const inPanel = zone === Zone.PANEL;
        const clickMenu = (inPanel || compact) && control.toggleable && control.hasMenu;
        // A 2×1 tile that toggles and has a menu (tileLayout.js).
        const largeLayouts = zone === Zone.QS_GRID && !compact &&
            hasTileLayouts(control) && control.hasMenu;

        this._section(menu, control.name);

        // A click toggles it: its menu is here (a 2×1 tile: unless the
        // arrow is there).
        const toggles = (clickMenu && prefs.compactClick === ClickAction.TOGGLE) ||
            (largeLayouts && prefs.largeClick === ClickAction.TOGGLE && !prefs.largeSplit);
        if (!editing && toggles) {
            const view = this._menuView(target);
            if (view) {
                menu.addAction(_('Show Menu'),
                    () => afterMenu(() => this._controls.openMenu(control, view)));
            }
        }

        if (editing && zone === Zone.QS_GRID && control.supportedViews.length > 1) {
            this._section(menu, _('Style'));
            this._radio(menu, control.supportedViews.map(v => ({
                value: v,
                label: VIEW_LABELS[v](),
            })), prefs.qsView, v => set('qsView', v));
        }

        if (largeLayouts) {
            this._section(menu, _('Click Action'));
            this._radio(menu, [
                {value: ClickAction.MENU, label: _('Open Menu')},
                {value: ClickAction.TOGGLE, label: _('Toggle')},
            ], prefs.largeClick, a => set('largeClick', a));
            const split = new PopupMenu.PopupSwitchMenuItem(_('Split Button'), prefs.largeSplit);
            split.connect('toggled', (_i, state) => set('largeSplit', state));
            menu.addMenuItem(split);
        }

        // Options that can't change right now aren't shown: the status
        // icon while it's in the top bar (shown there instead), Show Icon
        // without text to show instead, and whichever of Show Icon and Show
        // Text is the only one on.
        if (!inPanel && control.hasStatusIcon && !registry.isInPanel(control.id)) {
            this._section(menu, _('Top Bar Status Icon'));
            this._radio(menu, control.statusIconModes.map(m => ({
                value: m,
                label: STATUS_LABELS[m](),
            })), prefs.statusIconMode, m => set('statusIconMode', m));
        }

        if (inPanel && control.hasShortText) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            // One of them always stays on.
            if (prefs.showText) {
                const showIcon = new PopupMenu.PopupSwitchMenuItem(_('Show Icon'), prefs.showIcon);
                showIcon.connect('toggled', (_i, state) => set('showIcon', state));
                menu.addMenuItem(showIcon);
            }
            if (prefs.showIcon) {
                const showText = new PopupMenu.PopupSwitchMenuItem(_('Show Text'), prefs.showText);
                showText.connect('toggled', (_i, state) => set('showText', state));
                menu.addMenuItem(showText);
            }
        }

        if (clickMenu) {
            this._section(menu, _('Click Action'));
            this._radio(menu, [
                {value: ClickAction.MENU, label: _('Open Menu')},
                {value: ClickAction.TOGGLE, label: _('Toggle')},
            ], prefs.compactClick, a => set('compactClick', a));
        }

        if (editing) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            if (inPanel) {
                menu.addAction(_('Remove from Top Bar'),
                    () => registry.remove(control.id, 'panel'));
            } else {
                menu.addAction(_('Remove from Quick Settings'),
                    () => registry.remove(control.id, 'qs'));
            }
        }

        let settings = [];
        try {
            settings = control.getContextSettings({zone}) ?? [];
        } catch (e) {
            // An extension's bug doesn't take the menu with it.
            this._controls.extensions?.reportError(control, e);
        }
        if (settings.length > 0)
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        for (const entry of settings)
            this._addSetting(menu, entry);

        // Controls of an extension linked from a folder (being developed).
        const extensions = this._controls.extensions;
        const ext = extensions?.extensionForControl(control);
        if (ext?.isLocal && !editing) {
            this._section(menu, ext.name);
            menu.addAction(_('Reload Extension'), () => afterMenu(() => {
                // Its controls (this menu's among them) go away.
                this._destroyMenu();
                // Failures are in the extension's log.
                extensions.reload(ext.id).catch(() => {});
            }));
        }
    }

    // inSubmenu: no submenus in a submenu (one level, as in the dock's
    // folder menus).
    _addSetting(menu, entry, inSubmenu = false) {
        switch (entry.type) {
        case 'separator':
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(entry.label ?? ''));
            break;
        case 'toggle': {
            const item = new PopupMenu.PopupSwitchMenuItem(entry.label, !!entry.value);
            item.connect('toggled', (_i, state) => entry.onChange?.(state));
            if (entry.sensitive === false)
                item.setSensitive(false);
            menu.addMenuItem(item);
            break;
        }
        case 'radio':
            if (entry.label)
                this._section(menu, entry.label);
            this._radio(menu, entry.options ?? [], entry.value,
                value => entry.onChange?.(value));
            break;
        case 'button': {
            const item = menu.addAction(entry.label, () => entry.onClick?.());
            if (entry.sensitive === false)
                item.setSensitive(false);
            break;
        }
        case 'submenu': {
            const entries = Array.isArray(entry.entries) ? entry.entries : [];
            if (inSubmenu) {
                console.warn('turtle-controls: a context setting submenu can\'t hold another submenu');
                break;
            }
            if (entries.length === 0)
                break;
            const item = new PopupMenu.PopupSubMenuMenuItem(entry.label ?? '');
            for (const child of entries)
                this._addSetting(item.menu, child, true);
            if (entry.sensitive === false)
                item.setSensitive(false);
            menu.addMenuItem(item);
            break;
        }
        default:
            console.warn(`turtle-controls: unknown context setting type ${entry.type}`);
        }
    }

    destroy() {
        this._destroyMenu();
        this._anchor.destroy();
    }
}

/**
 * @param {Clutter.Event|null} event
 * @returns {number} its button (a finger is the primary one, 0 for other
 *   events)
 */
export function eventButton(event) {
    const type = event?.type();
    if (type === Clutter.EventType.BUTTON_PRESS ||
        type === Clutter.EventType.BUTTON_RELEASE)
        return event.get_button();
    if (type === Clutter.EventType.TOUCH_BEGIN ||
        type === Clutter.EventType.TOUCH_END)
        return Clutter.BUTTON_PRIMARY;
    return 0;
}

/**
 * @param {Clutter.Event} event
 * @returns {boolean} whether Super is held
 */
export function superHeld(event) {
    const state = event?.get_state() ?? 0;
    return (state & (Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK)) !== 0;
}
