// turtle-shell: Turtle controls in the top bar.
//
// Zones: "left" (after the clock), "centerBefore" / "centerAfter" (around the
// workspace indicator, which stays centered: CenterGroup gives both sides
// the width of the wider one) and "right" (before the stock indicators and
// the system menu). The clock, the workspace indicator and the system menu
// stay where they are. App indicators live in their own box ("turtle-tray",
// placed like a control) instead of a fixed index of the right box.
//
// Every control button is a PanelMenu.Button in Main.panel.statusArea
// ("turtle-control-<id>"), so its dropdown is in the panel's menu manager
// (hover switches menus, panelLook keeps the bar shown). Moving it between
// zones moves its container.
//
// Panel._updatePanel() puts the stock items back at the end of their boxes
// on every session mode change (e.g. unlocking), so the layout is applied
// again after it (our 'updated' handler runs after the panel's). On the lock
// screen the control buttons and the tray are hidden.
//
// In Edit Mode a button taken out of the top bar waits in the stash until
// Edit Mode ends: a drag shows its drop as it goes, so the button it drags
// (and draws) can leave the bar and come back.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from '../../main.js';

import {Zone} from './control.js';
import {PANEL_ZONES, TRAY_ID} from './registry.js';
import {ControlButton, addTextTooltip} from './views.js';

const ROLE_PREFIX = 'turtle-control-';

// The workspace indicator with the center zones on both sides, centered.
const CenterGroup = GObject.registerClass(
class CenterGroup extends St.Widget {
    constructor() {
        super({name: 'turtleCenterGroup', y_expand: true});
        this.before = new St.BoxLayout({name: 'turtleCenterBefore', y_expand: true});
        this.after = new St.BoxLayout({name: 'turtleCenterAfter', y_expand: true});
        this.add_child(this.before);
        this.add_child(this.after);
        this.center = null;
    }

    setCenter(actor) {
        if (this.center === actor && actor?.get_parent() === this)
            return;
        this.center = actor;
        if (actor) {
            actor.get_parent()?.remove_child(actor);
            this.insert_child_at_index(actor, 1);
        }
    }

    _widths(forHeight) {
        const [, before] = this.before.get_preferred_width(forHeight);
        const [, after] = this.after.get_preferred_width(forHeight);
        const [, center] = this.center?.get_parent() === this
            ? this.center.get_preferred_width(forHeight) : [0, 0];
        return {before, after, center, side: Math.max(before, after)};
    }

    vfunc_get_preferred_width(forHeight) {
        const {center, side} = this._widths(forHeight);
        const width = center + 2 * side;
        return [width, width];
    }

    vfunc_get_preferred_height(forWidth) {
        let [min, nat] = [0, 0];
        for (const child of this) {
            const [cMin, cNat] = child.get_preferred_height(forWidth);
            min = Math.max(min, cMin);
            nat = Math.max(nat, cNat);
        }
        return [min, nat];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const height = box.get_height();
        const {before, after, center} = this._widths(height);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const centerX = Math.round((box.get_width() - center) / 2);
        const [left, right] = rtl ? [this.after, this.before] : [this.before, this.after];
        const [leftW, rightW] = rtl ? [after, before] : [before, after];
        const child = new Clutter.ActorBox();
        child.set_origin(centerX - leftW, 0);
        child.set_size(leftW, height);
        left.allocate(child);
        if (this.center?.get_parent() === this) {
            child.set_origin(centerX, 0);
            child.set_size(center, height);
            this.center.allocate(child);
        }
        child.set_origin(centerX + center, 0);
        child.set_size(rightW, height);
        right.allocate(child);
    }
});

// The app indicators' box.
class Tray {
    constructor() {
        // As tall as the bar, so its buttons' hover pills are too.
        this.box = new St.BoxLayout({name: 'turtleTray', style_class: 'turtle-tray', y_expand: true});
        this.container = new St.Bin({child: this.box, y_expand: true});
        // In Edit Mode an empty tray shows a placeholder, so it can be
        // seen and moved.
        this._placeholder = new St.Icon({
            style_class: 'system-status-icon turtle-tray-placeholder',
            icon_name: 'view-app-grid-symbolic',
            visible: false,
        });
        this._placeholderButton = new St.Bin({
            style_class: 'panel-button turtle-tray-placeholder-button',
            child: this._placeholder,
            visible: false,
            y_expand: true,
        });
        this.box.add_child(this._placeholderButton);
        this.box.connectObject(
            'child-added', () => this._syncPlaceholder(),
            'child-removed', () => this._syncPlaceholder(),
            this);
        this._editing = false;
        // In Edit Mode, its name shows on hover, like a control's.
        addTextTooltip(this.box, () => this._editing ? _('App Indicators') : null);
        this.box.track_hover = false; // until Edit Mode
    }

    /** @param {boolean} editing - whether Edit Mode is on */
    setEditing(editing) {
        this._editing = editing;
        // Pressed (to drag it, even empty) and hovered as a whole, like a
        // control (its icons don't light up).
        this.box.reactive = editing;
        this.box.track_hover = editing;
        if (!editing)
            this.box.hover = false;
        this._syncPlaceholder();
    }

    get icons() {
        return this.box.get_children().filter(c => c !== this._placeholderButton);
    }

    _syncPlaceholder() {
        const show = this._editing && !this.icons.some(c => c.visible);
        this._placeholder.visible = show;
        this._placeholderButton.visible = show;
    }

    // Called by the app indicators after adding an icon to the panel
    // (appIndicators/indicatorStatusIcon.js addIconToPanel()).
    adopt(statusIcon) {
        const {container} = statusIcon;
        if (container.get_parent() === this.box)
            return;
        container.get_parent()?.remove_child(container);
        this.box.add_child(container);
        container.connectObject('notify::visible', () => this._syncPlaceholder(), this);
    }

    destroy() {
        this.box.disconnectObject(this);
        // Give the icons back to the right box.
        for (const container of this.icons) {
            container.disconnectObject(this);
            this.box.remove_child(container);
            Main.panel._rightBox.insert_child_at_index(container, 0);
        }
        this.container.destroy();
    }
}

export class PanelLayout {
    constructor(controls) {
        this._controls = controls;
        this._registry = controls.registry;
        this._panel = Main.panel;
        this._buttons = new Map(); // id → ControlButton
        this._center = new CenterGroup();
        this._tray = new Tray();
        // Where the tray (and in Edit Mode, buttons) wait while they're in
        // no zone (hidden, on the stage).
        this._stash = new St.Widget({name: 'turtlePanelStash', visible: false});
        Main.uiGroup.add_child(this._stash);
        this._panel.turtleTray = this._tray;
        this._editing = false;
    }

    /**
     * In Edit Mode the controls of the top bar (and the tray) are
     * highlighted, hidden controls show greyed out, and an empty tray shows
     * a placeholder.
     *
     * @param {boolean} editing
     */
    setEditing(editing) {
        this._editing = editing;
        this._tray.setEditing(editing);
        this.apply();
    }

    _syncHighlights() {
        const highlight = (actor, on) => {
            if (on)
                actor.add_style_class_name('turtle-control-editing');
            else
                actor.remove_style_class_name('turtle-control-editing');
        };
        for (const button of this._buttons.values()) {
            highlight(button, this._editing);
            button.setEditing(this._editing);
        }
        highlight(this._tray.box, this._editing);
    }

    /** @param {string} id - a control id or TRAY_ID */
    button(id) {
        return this._buttons.get(id) ?? null;
    }

    get buttons() {
        return [...this._buttons.values()];
    }

    _ensureButton(control) {
        let button = this._buttons.get(control.id);
        if (!button) {
            button = new ControlButton(control, this._controls);
            this._buttons.set(control.id, button);
            this._panel.addToStatusArea(`${ROLE_PREFIX}${control.id}`, button, 0, 'right');
            button.connect('destroy', () => {
                if (this._buttons.get(control.id) === button)
                    this._buttons.delete(control.id);
            });
        }
        button.setPrefs(this._registry.prefs(control));
        return button;
    }

    /**
     * A control was unregistered (an extension reloaded or went away): its
     * button goes right away, before quick settings destroys the views its
     * dropdown may be borrowing (ControlPopupMenu gives the menu box back
     * when it's destroyed).
     *
     * @param {TurtleControl} control
     */
    controlRemoved(control) {
        const button = this._buttons.get(control.id);
        if (!button)
            return;
        this._buttons.delete(control.id);
        button.menu.close({animate: false});
        button.destroy();
    }

    // The containers of a zone, in order.
    _zone(zone, shown) {
        const containers = [];
        for (const id of this._registry.zoneIds(zone)) {
            if (id === TRAY_ID) {
                containers.push(this._tray.container);
                continue;
            }
            const control = this._registry.get(id);
            if (!control || !control.supportedZones.includes(Zone.PANEL) || shown.has(id))
                continue;
            shown.add(id);
            containers.push(this._ensureButton(control).container);
        }
        return containers;
    }

    apply() {
        const shown = new Set();
        const zones = {};
        for (const zone of PANEL_ZONES)
            zones[zone] = this._zone(zone, shown);

        for (const [id, button] of this._buttons) {
            if (shown.has(id))
                continue;
            if (this._editing) {
                button.menu.close({animate: false});
                this._toStash(button.container);
            } else {
                this._buttons.delete(id);
                button.destroy();
            }
        }

        this._syncHighlights();

        const usable = !this._controls.locked && Main.sessionMode.usesTurtlePanel;
        for (const button of this._buttons.values())
            button.container.visible = usable;
        this._tray.container.visible = usable;
        this._center.visible = usable;
        if (!usable) {
            for (const button of this._buttons.values())
                button.menu.close({animate: false});
            return;
        }

        const {statusArea} = this._panel;
        const leftBox = this._panel._leftBox;
        const centerBox = this._panel._centerBox;
        const rightBox = this._panel._rightBox;
        const placed = new Set([
            ...PANEL_ZONES.flatMap(z => zones[z]),
            this._center,
            this._tray.container,
        ]);
        const others = box => box.get_children().filter(a => !placed.has(a) &&
            a !== statusArea.dateMenu?.container &&
            a !== statusArea.workspaceIndicator?.container &&
            a !== statusArea.quickSettings?.container);

        if (!PANEL_ZONES.some(z => zones[z].includes(this._tray.container)))
            this._toStash(this._tray.container);

        const clock = statusArea.dateMenu?.container;
        this._order(leftBox, [clock, ...zones.left, ...others(leftBox)]);

        this._center.setCenter(statusArea.workspaceIndicator?.container ?? null);
        this._order(this._center.before, zones.centerBefore);
        this._order(this._center.after, zones.centerAfter);
        this._order(centerBox, [this._center, ...others(centerBox)]);

        const system = statusArea.quickSettings?.container;
        this._order(rightBox, [...zones.right, ...others(rightBox), system]);
    }

    _toStash(actor) {
        if (actor.get_parent() === this._stash)
            return;
        actor.get_parent()?.remove_child(actor);
        this._stash.add_child(actor);
    }

    _order(box, actors) {
        actors.filter(a => !!a).forEach((actor, i) => {
            if (actor.get_parent() !== box) {
                actor.get_parent()?.remove_child(actor);
                box.insert_child_at_index(actor, i);
            } else {
                box.set_child_at_index(actor, i);
            }
        });
    }

    // --- For edit mode ---

    /**
     * @param {string} zone - one of PANEL_ZONES
     * @returns {{id: string, actor: Clutter.Actor}[]} the shown items, in order
     */
    views(zone) {
        const result = [];
        for (const id of this._registry.zoneIds(zone)) {
            const actor = id === TRAY_ID ? this._tray.container : this._buttons.get(id)?.container;
            if (actor?.visible && actor.mapped && actor.width > 0)
                result.push({id, actor});
        }
        return result;
    }

    /**
     * @param {string} id - a control id or TRAY_ID
     * @returns {Clutter.Actor|null} its item in the top bar (or the stash)
     */
    viewFor(id) {
        if (id === TRAY_ID)
            return this._tray.container;
        return this._buttons.get(id)?.container ?? null;
    }

    // The box a zone's items go in.
    zoneBox(zone) {
        return {
            left: this._panel._leftBox,
            centerBefore: this._center.before,
            centerAfter: this._center.after,
            right: this._panel._rightBox,
        }[zone];
    }

    get center() {
        return this._center;
    }

    closeMenus() {
        for (const button of this._buttons.values())
            button.menu.close();
    }

    destroy() {
        for (const button of this._buttons.values())
            button.destroy();
        this._buttons.clear();
        const indicator = Main.panel.statusArea.workspaceIndicator?.container;
        if (indicator?.get_parent() === this._center) {
            this._center.remove_child(indicator);
            Main.panel._centerBox.add_child(indicator);
        }
        this._center.destroy();
        this._tray.destroy();
        this._stash.destroy();
        delete this._panel.turtleTray;
    }
}
