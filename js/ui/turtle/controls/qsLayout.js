// turtle-shell: quick settings with Turtle controls.
//
// The grid gets 4 columns: 2×1 tiles span 2 (so the default layout looks
// like stock), 1×1 tiles 1, slider rows and the top row 4. Its items follow
// the qs-grid list; stock items that aren't controls (Background Apps, any
// other) keep their place after them. The top row (the stock system item)
// follows qs-top-row. Views of controls placed elsewhere wait in a hidden
// stash, so stock code can keep updating them.
//
// A control's menu opens below whichever view it has in quick settings
// (QuickToggleMenu.setSourceActor()). The grid only leaves room for a menu
// below a row with a child whose `menu` is open, and the top row is one
// child whose menu is the Power Off menu, so the system item reports the
// menu of any top row control that is open instead.
//
// Status icons: a control shown in the top bar, or whose status icon is
// turned off, hides its stock status icon (one SystemIndicator; the network
// one follows the primary connection's control). Turtle's own controls get
// their own status icon (views.js StatusIcon).

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from '../../main.js';

import {LockPolicy, StatusIconMode, View, Zone} from './control.js';
import {networkPrimaryControl} from './gnomeAdapters.js';
import {SPACER_ID} from './registry.js';
import {CompactTile, StatusIcon, createLargeTile, prepareMenu} from './views.js';

export const N_COLUMNS = 4;

const SPANS = {
    [View.LARGE]: 2,
    [View.SMALL]: 1,
    [View.SLIDER]: N_COLUMNS,
};

export class QsLayout {
    constructor(controls) {
        this._controls = controls;
        this._registry = controls.registry;
        this._qs = Main.panel.statusArea.quickSettings;
        this._menu = this._qs.menu;
        this._grid = this._menu._grid;
        this._placeholder = this._grid.layout_manager._overlay;

        // Hidden, but on the stage: stock code can keep updating (and
        // styling) what waits there, and it goes with the stage at shutdown.
        this._stash = new St.Widget({name: 'turtleControlsStash', visible: false});
        Main.uiGroup.add_child(this._stash);
        this._spacer = new Clutter.Actor({x_expand: true});
        this._compactTiles = new Map(); // `${id}:${topRow}` → CompactTile
        this._ownTiles = new Set();
        this._statusIcons = new Map(); // id → StatusIcon
        this._anchors = new Map(); // id → its view in quick settings
        this._ready = false;
        this._syncLaterId = 0;
    }

    /**
     * Takes over the grid once the stock items exist.
     *
     * @param {object} adapters - what gnomeAdapters.createAdapters() returned
     */
    adopt(adapters) {
        this._managed = adapters.managedItems;
        this._systemItem = adapters.systemItem;
        this._backgroundApps = adapters.backgroundAppsItems;
        this._grid.layout_manager.n_columns = N_COLUMNS;

        const shutdownMenu = this._systemItem.menu;
        Object.defineProperty(this._systemItem, 'menu', {
            configurable: true,
            get: () => this._openTopRowMenu() ?? shutdownMenu,
        });

        // Network._updateIcon() changes the primary indicator by setting its
        // GBindingGroup's source, which notifies with the group's mutex held:
        // reading the source back (networkPrimaryControl()) right away would
        // deadlock, so sync before the next frame instead.
        const network = this._qs._network;
        network?._primaryIndicator?.connectObject(
            'notify::icon-name', () => this._queueSyncStatusIcons(),
            'notify::visible', () => this._queueSyncStatusIcons(),
            this);

        this._ready = true;
        this._registry.controls.forEach(c => this.controlAdded(c));
    }

    /** @param {TurtleControl} control - a newly registered control */
    controlAdded(control) {
        if (!this._ready)
            return;
        // Turtle's own controls: their 2×1 tile carries their menu.
        if (!control.largeTile && !control.qsMenu && !control.stockTile &&
            (control.supportedViews.includes(View.LARGE) || control.hasMenu)) {
            const tile = createLargeTile(control, this._controls);
            this._ownTiles.add(tile);
            // Puts its menu in the grid's menu layer.
            this._menu.addItem(tile, SPANS[View.LARGE]);
            this._grid.remove_child(tile);
            this._stash.add_child(tile);
        }
        if (control.hasStatusIcon && !control.statusIndicator &&
            !this._statusIcons.has(control.id)) {
            const icon = new StatusIcon(control);
            this._statusIcons.set(control.id, icon);
            this._qs._indicators.insert_child_below(icon, this._qs._system ?? null);
        }
        control.connectObject(
            'notify::active', () => this._syncStatusIcons(),
            'notify::visible', () => this._syncStatusIcons(),
            this);
    }

    /** @param {TurtleControl} control */
    controlRemoved(control) {
        control.disconnectObject(this);
        this._statusIcons.get(control.id)?.destroy();
        this._statusIcons.delete(control.id);
        for (const [key, tile] of this._compactTiles) {
            if (tile.control === control) {
                tile.destroy();
                this._compactTiles.delete(key);
            }
        }
    }

    _compactTile(control, topRow) {
        const key = `${control.id}:${topRow}`;
        let tile = this._compactTiles.get(key);
        if (!tile) {
            tile = new CompactTile(control, this._controls, {topRow});
            this._compactTiles.set(key, tile);
        }
        return tile;
    }

    _openTopRowMenu() {
        for (const control of this._registry.controls) {
            const menu = control.qsMenu;
            if (menu?.actor.visible && this._systemItem.contains(menu.sourceActor))
                return menu;
        }
        return null;
    }

    _hiddenWhileLocked(control) {
        return this._controls.locked && control.lockPolicy === LockPolicy.HIDDEN;
    }

    /**
     * @param {TurtleControl} control
     * @returns {[Clutter.Actor, number]} its grid view and span
     */
    _gridView(control) {
        const {qsView} = this._registry.prefs(control);
        if (qsView === View.SLIDER && control.sliderTile)
            return [control.sliderTile, SPANS[View.SLIDER]];
        if (qsView === View.LARGE && control.largeTile)
            return [control.largeTile, SPANS[View.LARGE]];
        if (qsView !== View.SMALL && control.sliderTile)
            return [control.sliderTile, SPANS[View.SLIDER]];
        return [this._compactTile(control, false), SPANS[View.SMALL]];
    }

    _topRowView(control) {
        return control.topRowActor ?? this._compactTile(control, true);
    }

    _isOurs(actor) {
        return this._managed.has(actor) || this._ownTiles.has(actor) ||
            actor instanceof CompactTile;
    }

    _stashActor(actor) {
        for (const control of this._registry.controls) {
            const menu = control.qsMenu;
            if (menu?.isOpen && menu.sourceActor === actor)
                menu.close({animate: false});
        }
        actor.get_parent()?.remove_child(actor);
        this._stash.add_child(actor);
    }

    _arrange(box, actors, keep = () => false) {
        for (const child of box.get_children()) {
            if (!actors.includes(child) && !keep(child))
                this._stashActor(child);
        }
        actors.forEach((actor, i) => {
            if (actor.get_parent() !== box) {
                actor.get_parent()?.remove_child(actor);
                box.insert_child_at_index(actor, i);
            } else {
                box.set_child_at_index(actor, i);
            }
        });
    }

    apply() {
        if (!this._ready)
            return;
        const registry = this._registry;
        this._anchors.clear();

        const placed = (id, zone) => {
            const control = registry.get(id);
            if (!control || !control.supportedZones.includes(zone) ||
                this._hiddenWhileLocked(control))
                return null;
            return control;
        };

        // The top row.
        const rowActors = [];
        for (const id of registry.zoneIds(Zone.QS_TOP_ROW)) {
            if (id === SPACER_ID) {
                rowActors.push(this._spacer);
                continue;
            }
            const control = placed(id, Zone.QS_TOP_ROW);
            if (!control || this._anchors.has(id))
                continue;
            const view = this._topRowView(control);
            this._anchors.set(id, view);
            rowActors.push(view);
        }
        this._arrange(this._systemItem.child, rowActors);

        // The grid.
        const items = [[this._systemItem, N_COLUMNS]];
        for (const id of registry.zoneIds(Zone.QS_GRID)) {
            const control = placed(id, Zone.QS_GRID);
            if (!control || this._anchors.has(id))
                continue;
            const [view, span] = this._gridView(control);
            this._anchors.set(id, view);
            items.push([view, span]);
        }
        for (const child of this._grid.get_children()) {
            if (child !== this._placeholder && !this._isOurs(child))
                items.push([child, null]);
        }
        for (const item of this._backgroundApps)
            items.push([item, N_COLUMNS]);

        const actors = items.map(([actor]) => actor);
        actors.push(this._placeholder);
        this._arrange(this._grid, actors);
        const layout = this._grid.layout_manager;
        for (const [actor, span] of items) {
            if (span !== null)
                layout.child_set_property(this._grid, actor, 'column-span', span);
        }

        // Menus open below the control's view.
        for (const control of registry.controls) {
            const menu = control.qsMenu;
            if (!menu)
                continue;
            prepareMenu(control);
            const anchor = this._anchors.get(control.id);
            if (anchor && !menu.isOpen && anchor !== menu.sourceActor)
                menu.setSourceActor(anchor);
        }

        this._syncStatusIcons();
    }

    _syncStatusIcons() {
        if (!this._ready)
            return;
        const registry = this._registry;
        const locked = this._controls.locked;
        const network = this._qs._network;
        const byId = new Map(registry.controls.map(c => [c.id, c]));
        const primary = network ? networkPrimaryControl(network, byId) : null;

        const suppressed = new Map();
        for (const control of registry.controls) {
            const indicator = control.statusIndicator;
            if (indicator) {
                if (indicator === network && control !== primary)
                    continue;
                const {statusIconMode} = registry.prefs(control);
                const hide = registry.isInPanel(control.id) ||
                    statusIconMode === StatusIconMode.OFF;
                suppressed.set(indicator, (suppressed.get(indicator) ?? false) || hide);
            }

            const icon = this._statusIcons.get(control.id);
            if (icon) {
                const {statusIconMode} = registry.prefs(control);
                icon.setShown(control.visible && !this._hiddenWhileLocked(control) &&
                    !(locked && control.lockPolicy !== LockPolicy.ALLOWED) &&
                    !registry.isInPanel(control.id) &&
                    (statusIconMode === StatusIconMode.ALWAYS ||
                     (statusIconMode === StatusIconMode.ACTIVE && control.active)));
            }
        }
        if (network && !suppressed.has(network))
            suppressed.set(network, false);
        for (const [indicator, hide] of suppressed)
            this._setSuppressed(indicator, hide);
    }

    // Stock indicators set their own visibility (bindings, _sync()), so a
    // hidden one is hidden again whenever it shows.
    _setSuppressed(indicator, suppressed) {
        if (!indicator._turtleGuarded) {
            indicator._turtleGuarded = true;
            indicator.connect('notify::visible', () => {
                if (indicator._turtleSuppressed && indicator.visible)
                    indicator.visible = false;
            });
        }
        if (!!indicator._turtleSuppressed === suppressed)
            return;
        indicator._turtleSuppressed = suppressed;
        if (suppressed)
            indicator.visible = false;
        else
            indicator._syncIndicatorsVisible();
    }

    // --- For edit mode ---

    /**
     * @param {string} zone - Zone.QS_GRID or Zone.QS_TOP_ROW
     * @returns {{id: string, actor: Clutter.Actor}[]} the shown views, in order
     */
    views(zone) {
        if (!this._ready)
            return [];
        const box = zone === Zone.QS_TOP_ROW ? this._systemItem.child : this._grid;
        const result = [];
        for (const [id, actor] of this._anchors) {
            if (actor.get_parent() === box && actor.visible && actor.mapped)
                result.push({id, actor});
        }
        return result;
    }

    get gridActor() {
        return this._grid;
    }

    get topRowActor() {
        return this._systemItem?.child ?? null;
    }

    get menu() {
        return this._menu;
    }

    viewFor(id) {
        return this._anchors.get(id) ?? null;
    }

    _queueSyncStatusIcons() {
        if (this._syncLaterId)
            return;
        this._syncLaterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._syncLaterId = 0;
                this._syncStatusIcons();
                return false;
            });
    }

    destroy() {
        if (this._syncLaterId) {
            global.compositor.get_laters().remove(this._syncLaterId);
            this._syncLaterId = 0;
        }
        this._qs._network?._primaryIndicator?.disconnectObject(this);
        for (const control of this._registry.controls)
            control.disconnectObject(this);
        this._statusIcons.forEach(icon => icon.destroy());
        this._compactTiles.forEach(tile => tile.destroy());
        if (!this._stash.is_finalized?.())
            this._stash.destroy();
    }
}
