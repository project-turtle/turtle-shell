// turtle-shell: the actors that show Controls (control.js).
//
//  - CompactTile: the 1×1 quick settings tile ("Small") and the top row
//    button of controls without a stock top row button.
//  - GhostTile: what stands in, greyed out, for a hidden control (no
//    device, nothing recording…) in quick settings during Edit Mode.
//  - ControlButton: the top bar button, with its dropdown (ControlPopupMenu).
//  - createLargeTile(): the 2×1 tile of Turtle's own controls (stock
//    controls keep their stock tile).
//  - HeaderSwitch: the toggle switch at the far right of every control
//    menu's header (quick settings and top bar alike).
//  - InlineSlider: the slider shown under the header when a slider control's
//    menu opens from a compact view.
//  - StatusIcon: the quick settings status icon of Turtle's own controls.
//
// A control's menu is one quickSettings.js QuickToggleMenu, shown in one
// place at a time: inline in quick settings (setSourceActor() moves it under
// whichever view opened it) or in the dropdown of its top bar button, which
// borrows the menu's box while it's open (ControlPopupMenu).

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from '../../main.js';
import * as PanelMenu from '../../panelMenu.js';
import * as PopupMenu from '../../popupMenu.js';
import {
    QuickMenuToggle,
    QuickSettingsItem,
    QuickToggle,
    SystemIndicator
} from '../../quickSettings.js';
import {Slider} from '../../slider.js';

import {LockPolicy} from './control.js';
import {addSliderHeader} from './sliderLabel.js';

const SYNC = GObject.BindingFlags.SYNC_CREATE;
const TOOLTIP_DELAY = 400;
// Hidden controls shown in Edit Mode.
export const HIDDEN_OPACITY = 110;

/**
 * @param {TurtleControl} control
 * @returns {string} the tooltip of a hidden control shown in Edit Mode
 */
export function hiddenTooltip(control) {
    return `${control.name} · ${_('Hidden right now')}`;
}

/**
 * Shows the control's icon. Like stock quick settings buttons, every view
 * asks for its symbolic version: the top bar (.system-status-icon) and the
 * palette would otherwise draw an app icon (Settings) in full color.
 *
 * @param {TurtleControl} control
 * @param {St.Icon} icon
 */
export function bindIcon(control, icon) {
    icon.add_style_class_name('turtle-control-icon');
    control.bind_property('icon', icon, 'gicon', SYNC);
    control.bind_property('fallback-icon-name', icon, 'fallback-icon-name', SYNC);
}

/**
 * @param {Clutter.Event|null} event
 * @returns {number} its button, or 0
 */
function eventButton(event) {
    const type = event?.type();
    if (type === Clutter.EventType.BUTTON_PRESS ||
        type === Clutter.EventType.BUTTON_RELEASE)
        return event.get_button();
    return 0;
}

// --- Tooltip ---

let tooltip = null;
let tooltipTimeoutId = 0;
let tooltipsBlocked = false;
let tooltipsInstant = false;
let tooltipOwner = null; // the actor the tooltip is (or will be) for

// Hides the tooltip, or only if it's owner's: going from one actor to the
// next, the next can be hovered before the first one isn't.
function hideTooltip(owner = null) {
    if (owner && owner !== tooltipOwner)
        return;
    tooltipOwner = null;
    if (tooltipTimeoutId) {
        GLib.source_remove(tooltipTimeoutId);
        tooltipTimeoutId = 0;
    }
    tooltip?.hide();
}

/**
 * Hides the tooltip and shows none while blocked (an Edit Mode drag).
 *
 * @param {boolean} blocked
 */
export function blockTooltips(blocked) {
    tooltipsBlocked = blocked;
    hideTooltip();
}

/**
 * Tooltips show as soon as the pointer is on their actor (Edit Mode), or
 * after a moment.
 *
 * @param {boolean} instant
 */
export function setTooltipsInstant(instant) {
    tooltipsInstant = instant;
}

/**
 * Shows the control's name below (or above) the actor on hover.
 *
 * @param {St.Widget} actor
 * @param {TurtleControl} control
 */
export function addTooltip(actor, control) {
    addTextTooltip(actor, () => control.subtitle && control.subtitle !== control.name
        ? `${control.name} · ${control.subtitle}` : control.name);
}

function showTooltip(actor, getText) {
    const text = actor.hover && actor.mapped && !tooltipsBlocked ? getText() : null;
    if (!text)
        return;
    if (!tooltip) {
        tooltip = new St.Label({style_class: 'dash-label turtle-control-tooltip'});
        Main.uiGroup.add_child(tooltip);
    }
    tooltip.text = text;
    Main.uiGroup.set_child_above_sibling(tooltip, null);
    tooltip.show();
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    const [, tipW] = tooltip.get_preferred_width(-1);
    const [, tipH] = tooltip.get_preferred_height(-1);
    const monitor = Main.layoutManager.findMonitorForActor(actor);
    let tipX = Math.round(x + (w - tipW) / 2);
    let tipY = Math.round(y + h + 6);
    if (monitor) {
        tipX = Math.clamp(tipX, monitor.x, monitor.x + monitor.width - tipW);
        if (tipY + tipH > monitor.y + monitor.height)
            tipY = Math.round(y - tipH - 6);
    }
    tooltip.set_position(tipX, tipY);
}

/**
 * Shows a tooltip below (or above) the actor on hover.
 *
 * @param {St.Widget} actor
 * @param {Function} getText - returns the text, or null for none
 */
export function addTextTooltip(actor, getText) {
    actor.track_hover = true;
    actor.connect('notify::hover', () => {
        if (!actor.hover) {
            hideTooltip(actor);
            return;
        }
        hideTooltip();
        tooltipOwner = actor;
        if (tooltipsInstant) {
            showTooltip(actor, getText);
            return;
        }
        tooltipTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY, () => {
            tooltipTimeoutId = 0;
            showTooltip(actor, getText);
            return GLib.SOURCE_REMOVE;
        });
    });
    actor.connect('destroy', () => hideTooltip(actor));
}

// --- Menu header switch ---

const HeaderSwitch = GObject.registerClass(
class HeaderSwitch extends St.Button {
    constructor(control) {
        const toggle = new PopupMenu.Switch(control.active);
        toggle.reactive = false;
        super({
            style_class: 'turtle-control-header-switch',
            child: toggle,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.END,
            accessible_name: control.name,
        });
        control.bind_property('active', toggle, 'state', SYNC);
        if (control.headerSwitch)
            control.bind_property('toggleable', this, 'visible', SYNC);
        else
            this.visible = false;
        control.bind_property('sensitive', this, 'reactive', SYNC);
        this.connect('clicked', () => control.activate());
    }
});

/**
 * Gives the control's menu the header switch (once).
 *
 * @param {TurtleControl} control
 */
export function prepareMenu(control) {
    const menu = control.qsMenu;
    if (!menu || control._headerSwitch)
        return;
    control._headerSwitch = new HeaderSwitch(control);
    menu.setHeaderEndActor(control._headerSwitch);
}

// --- Inline slider ---

const InlineSlider = GObject.registerClass(
class InlineSlider extends St.BoxLayout {
    constructor(control) {
        super({style_class: 'turtle-control-inline-slider'});

        const icon = new St.Icon();
        bindIcon(control, icon);
        const iconButton = new St.Button({
            style_class: 'icon-button flat',
            child: icon,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: control.name,
        });
        iconButton.connect('clicked', () => control.onSliderIconClick());
        this.add_child(iconButton);

        this.slider = new Slider(control.sliderValue);
        this.slider.accessible_name = control.name;
        const bin = new St.Bin({
            style_class: 'slider-bin',
            child: this.slider,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(bin);

        control.bind_property('slider-max', this.slider, 'maximum-value', SYNC);
        control.bind_property('slider-value', this.slider, 'value', SYNC);
        this.slider.connect('notify::value', () => {
            if (control.sliderValue !== this.slider.value)
                control.onSliderChanged(this.slider.value);
        });
        this.slider.connect('drag-begin', () => control.onSliderDragBegin());
        this.slider.connect('drag-end', () => control.onSliderDragEnd());
    }
});

/**
 * @param {TurtleControl} control
 * @returns {InlineSlider}
 */
export function inlineSlider(control) {
    control._inlineSlider ??= new InlineSlider(control);
    return control._inlineSlider;
}

/**
 * Opens a control's menu inline in quick settings, below a compact view.
 * Slider controls get the slider under the header.
 *
 * @param {TurtleControl} control
 * @param {Clutter.Actor} view
 */
export function openQsMenu(control, view) {
    const menu = control.qsMenu;
    if (!menu)
        return;
    prepareMenu(control);
    menu.setSourceActor(view);
    if (control.hasSlider && view !== control.sliderTile) {
        const slider = inlineSlider(control);
        slider.get_parent()?.remove_child(slider);
        menu.box.insert_child_at_index(slider, 1);
        if (!control._inlineSliderCloseId) {
            control._inlineSliderCloseId = menu.connect('menu-closed', () => {
                if (control._inlineSlider?.get_parent() === menu.box && !menu.isOpen)
                    menu.box.remove_child(control._inlineSlider);
            });
        }
    }
    menu.open();
}

// --- 2×1 tile of Turtle's own controls ---

/**
 * Builds the 2×1 tile (and so the menu) of a Turtle control.
 *
 * @param {TurtleControl} control
 * @returns {QuickToggle|QuickMenuToggle}
 */
export function createLargeTile(control, controls) {
    const Tile = control.hasMenu ? QuickMenuToggle : QuickToggle;
    const tile = new Tile({
        title: control.title,
        gicon: control.icon,
        toggle_mode: false,
        accessible_name: control.name,
    });
    control.bind_property('title', tile, 'title', SYNC);
    control.bind_property('subtitle', tile, 'subtitle', SYNC);
    control.bind_property('active', tile, 'checked', SYNC);
    control.bind_property('icon', tile, 'gicon', SYNC);
    control.bind_property('visible', tile, 'visible', SYNC);
    control.bind_property('sensitive', tile, 'reactive', SYNC);
    tile.connect('clicked', () => {
        if (controls?.locked && control.lockPolicy !== LockPolicy.ALLOWED)
            return;
        control.activate();
    });

    if (tile.menu) {
        control.bind_property('has-menu', tile, 'menu-enabled', SYNC);
        const syncHeader = () => tile.menu.setHeader(
            control.menuIcon ?? control.icon, control.title, control.subtitle ?? '');
        control.connectObject(
            'notify::menu-icon', syncHeader,
            'notify::icon', syncHeader,
            'notify::title', syncHeader,
            'notify::subtitle', syncHeader,
            tile);
        syncHeader();
        const suffix = control.createHeaderSuffix();
        if (suffix)
            tile.menu.addHeaderSuffix(suffix);
        control.buildMenu(tile.menu);
        control._qsMenu = tile.menu;
        control._menuOwner = tile;
    }
    control._largeTile = tile;
    return tile;
}

// --- 4×1 slider row of Turtle's own controls ---

// Looks like a stock QuickSlider as Turtle lays it out (a header line over
// the slider, sliderLabel.js), but its menu is the control's (made by its
// 2×1 tile), shown below it when it's the control's view in the grid.
const SliderTile = GObject.registerClass(
class TurtleSliderTile extends QuickSettingsItem {
    constructor(control, controls) {
        super({
            style_class: 'quick-slider',
            can_focus: false,
            reactive: false,
            accessible_name: control.name,
        });
        this.control = control;

        const box = new St.BoxLayout({x_expand: true});
        this.set_child(box);

        const icon = new St.Icon();
        bindIcon(control, icon);
        const iconButton = new St.Button({
            style_class: 'icon-button flat',
            child: icon,
            can_focus: true,
            y_expand: true,
            accessible_name: control.name,
        });
        iconButton.connect('clicked', () => control.onSliderIconClick());
        box.add_child(iconButton);

        this.slider = new Slider(control.sliderValue);
        this.slider.accessible_name = control.name;
        box.add_child(new St.Bin({
            style_class: 'slider-bin',
            child: this.slider,
            reactive: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        control.bind_property('slider-max', this.slider, 'maximum-value', SYNC);
        control.bind_property('slider-value', this.slider, 'value', SYNC);
        this.slider.connect('notify::value', () => {
            if (control.sliderValue !== this.slider.value)
                control.onSliderChanged(this.slider.value);
        });
        this.slider.connect('drag-begin', () => control.onSliderDragBegin());
        this.slider.connect('drag-end', () => control.onSliderDragEnd());

        const menuButton = new St.Button({
            style_class: 'icon-button flat',
            child: new St.Icon({icon_name: 'go-next-symbolic'}),
            can_focus: true,
            y_expand: true,
            accessible_name: _('Open menu'),
        });
        control.bind_property('has-menu', menuButton, 'visible', SYNC);
        menuButton.connect('clicked', () => controls.openMenu(control, this));
        box.add_child(menuButton);

        // A header line with its title and sliderLabel over the slider.
        const {button: labelButton, setText} = addSliderHeader(box, {
            iconButton,
            sliderBin: this.slider.get_parent(),
            title: control.sliderTitle || control.title || control.name,
            menuButton,
            menuSource: control,
            menuProp: 'has-menu',
            openMenu: () => controls.openMenu(control, this),
            accessibleName: _('Open menu'),
        });
        this.labelButton = labelButton;
        this.menuButton = menuButton;
        control.connectObject('notify::slider-label',
            () => setText(control.sliderLabel), this);
        setText(control.sliderLabel);

        control.bind_property('visible', this, 'visible', SYNC);
    }

    // The control's menu while it opens below this row (the grid leaves
    // room for it).
    get menu() {
        const menu = this.control.qsMenu;
        return menu?.sourceActor === this ? menu : null;
    }
});

/**
 * Builds the 4×1 slider row of a Turtle control with a slider.
 *
 * @param {TurtleControl} control
 * @param {object} controls - the TurtleControls manager
 * @returns {St.Widget}
 */
export function createSliderTile(control, controls) {
    const tile = new SliderTile(control, controls);
    control._sliderTile = tile;
    return tile;
}

/**
 * Takes down the menu parts views.js gave a control (header switch, inline
 * slider) so it can be unregistered.
 *
 * @param {TurtleControl} control
 */
export function releaseMenuParts(control) {
    const menu = control.qsMenu;
    if (control._inlineSliderCloseId) {
        menu?.disconnect(control._inlineSliderCloseId);
        control._inlineSliderCloseId = 0;
    }
    const slider = control._inlineSlider;
    if (slider) {
        slider.get_parent()?.remove_child(slider);
        slider.destroy();
        control._inlineSlider = null;
    }
    if (control._headerSwitch) {
        menu?.setHeaderEndActor(null);
        control._headerSwitch.destroy();
        control._headerSwitch = null;
    }
}

// --- 1×1 tile / top row button ---

export const CompactTile = GObject.registerClass(
class CompactTile extends St.Button {
    /**
     * @param {TurtleControl} control
     * @param {object} controls - the TurtleControls manager
     * @param {object} params
     * @param {boolean} params.topRow - styled as a top row button
     */
    constructor(control, controls, {topRow}) {
        super({
            style_class: topRow
                ? 'icon-button turtle-control-top-row'
                : 'quick-toggle button turtle-quick-toggle-small',
            can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE,
            accessible_name: control.name,
            x_expand: !topRow,
        });
        this.control = control;
        this._topRow = topRow;

        const icon = new St.Icon({
            style_class: topRow ? null : 'quick-toggle-icon',
            x_align: Clutter.ActorAlign.CENTER,
        });
        bindIcon(control, icon);
        this.set_child(icon);

        control.bind_property('active', this, 'checked', SYNC);
        control.bind_property('visible', this, 'visible', SYNC);
        control.bind_property('sensitive', this, 'reactive', SYNC);

        this.connect('clicked', (_b, button) =>
            controls.compactClick(control, this, button));
        addTooltip(this, control);
    }

    // The menu that opens below it in the quick settings grid (the grid
    // leaves room for it).
    get menu() {
        const menu = this.control.qsMenu;
        return menu?.sourceActor === this ? menu : null;
    }

    get topRow() {
        return this._topRow;
    }
});

// --- Stand-in for a hidden control in Edit Mode ---

export const GhostTile = GObject.registerClass(
class GhostTile extends St.Button {
    /**
     * @param {TurtleControl} control
     * @param {string} shape - 'small', 'large', 'slider' or 'top-row'
     */
    constructor(control, shape) {
        const styles = {
            'small': 'quick-toggle button turtle-quick-toggle-small',
            'large': 'quick-toggle button',
            'slider': 'quick-slider',
            'top-row': 'icon-button turtle-control-top-row',
        };
        super({
            style_class: `${styles[shape]} turtle-control-ghost`,
            accessible_name: control.name,
            x_expand: shape !== 'top-row',
            opacity: HIDDEN_OPACITY,
        });
        this.control = control;
        this.shape = shape;

        const icon = new St.Icon({
            style_class: shape === 'top-row' ? null : 'quick-toggle-icon',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        bindIcon(control, icon);
        if (shape === 'small' || shape === 'top-row') {
            this.set_child(icon);
        } else if (shape === 'slider') {
            // Looks like the slider row it stands in for (its header line
            // with icon and title, sliderLabel.js; nothing on the right:
            // there's nothing to open), but takes no input.
            const box = new St.BoxLayout({
                style_class: 'turtle-slider-column',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });
            const header = new St.BoxLayout({style_class: 'turtle-slider-header'});
            header.add_child(new St.Bin({style_class: 'icon-button flat', child: icon}));
            const title = new St.Label({
                style_class: 'turtle-slider-title',
                text: control.sliderTitle || control.title || control.name,
                y_align: Clutter.ActorAlign.CENTER,
            });
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            header.add_child(title);
            box.add_child(header);
            const slider = new Slider(0);
            slider.set({reactive: false, can_focus: false});
            control.bind_property('slider-max', slider, 'maximum-value', SYNC);
            control.bind_property('slider-value', slider, 'value', SYNC);
            box.add_child(new St.Bin({
                style_class: 'slider-bin',
                child: slider,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            this.set_child(box);
        } else {
            const box = new St.BoxLayout({x_expand: true});
            box.add_child(icon);
            const label = new St.Label({
                style_class: 'quick-toggle-title',
                text: control.name,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(label);
            this.set_child(box);
        }
        addTextTooltip(this, () => hiddenTooltip(control));
    }
});

// --- Top bar button and dropdown ---

// Tells a borrowed menu's own listeners (Wi-Fi scanning, Bluetooth device
// order) that it opened or closed, without quick settings dimming itself
// for it or taking it for its open submenu: it isn't shown there. (Quick
// settings closes its open submenu when it closes: gliding from the system
// menu to a control would close the dropdown that's opening, mid-grab.)
function emitOpenState(menu, open) {
    const qsMenu = Main.panel.statusArea.quickSettings?.menu;
    const hadOwn = qsMenu && Object.hasOwn(qsMenu, '_setDimmed');
    const activeMenu = qsMenu?._activeMenu;
    if (qsMenu)
        qsMenu._setDimmed = () => {};
    try {
        menu.emit('open-state-changed', open);
    } finally {
        if (qsMenu) {
            if (!hadOwn)
                delete qsMenu._setDimmed;
            qsMenu._activeMenu = activeMenu;
        }
    }
}

// A widget's left and right padding and border.
function horizontalChrome(widget) {
    const node = widget.get_theme_node();
    return node.get_horizontal_padding() +
        node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT);
}

// How wide a control menu's contents are in quick settings: the grid's
// width (QuickSettingsLayout gives an open menu all of it, whatever its
// contents), less the menu card's padding and border. -1 without quick
// settings.
function qsMenuContentWidth() {
    const grid = Main.panel.statusArea.quickSettings?.menu._grid;
    if (!grid?.get_stage())
        return -1;
    // .quick-toggle-menu is styled the same wherever it is.
    const probe = new St.Widget({style_class: 'quick-toggle-menu', visible: false});
    Main.uiGroup.add_child(probe);
    const chrome = horizontalChrome(probe);
    probe.destroy();
    const [, gridWidth] = grid.get_preferred_width(-1);
    return Math.max(0, gridWidth - chrome);
}

// The top bar dropdown of a control. Its contents get the width they have
// in quick settings, so every dropdown is the same width, and one doesn't
// change width with what it shows (Bluetooth's "Turn on Bluetooth…" line).
class ControlPopupMenu extends PopupMenu.PopupMenu {
    constructor(button, control, controls) {
        super(button, 0.5, St.Side.TOP);
        this._button = button;
        this._control = control;
        this._controls = controls;
        this._hosted = null;
        this.actor.add_style_class_name('turtle-control-popup');

        // (Not when it opened again while fading out.)
        this.connect('menu-closed', () => {
            if (!this.isOpen)
                this._detach();
        });
        this.connect('open-state-changed', (_m, open) => {
            if (!open && !this._boxPointer.visible)
                this._detach();
        });
    }

    isEmpty() {
        return !this._control.qsMenu && !this._control.hasSlider;
    }

    // A click on the button (or Enter): the click action decides.
    toggle() {
        if (this.isOpen)
            this.close();
        else
            this._controls.compactClick(this._control, this._button, Clutter.BUTTON_PRIMARY);
    }

    open(params) {
        if (this.isOpen)
            return false;
        this._attach();
        if (!super.open(params)) {
            this._detach();
            return false;
        }
        return true;
    }

    // Borrows the control's quick settings menu (its header with the switch,
    // and its items) while open. Items that close "their" menu close this
    // dropdown, and the menu's own manager (which would grab) is left out.
    _attach() {
        if (this._hosted)
            return;
        const control = this._control;
        const menu = control.qsMenu;
        const hosted = {menu, manager: null};
        if (menu) {
            prepareMenu(control);
            if (menu.isOpen)
                menu.close({animate: false});
            hosted.manager = control._menuOwner?._menuManager ?? null;
            hosted.manager?.removeMenu(menu);
            menu.box.get_parent()?.remove_child(menu.box);
            this.box.add_child(menu.box);
            menu.box.opacity = 255;
            menu._getTopMenu = () => this;
            menu.close = params => this.close(params);
            menu.open = params => {
                this.close({animate: false});
                this._detach();
                return menu.open(params);
            };
            menu.isOpen = true;
            emitOpenState(menu, true);
        }
        if (control.hasSlider) {
            const slider = inlineSlider(control);
            slider.get_parent()?.remove_child(slider);
            if (menu)
                menu.box.insert_child_at_index(slider, 1);
            else
                this.box.add_child(slider);
        }
        // The menu, or a lone slider, gets that width.
        const width = qsMenuContentWidth();
        const top = menu?.box ?? control._inlineSlider;
        if (top && width >= 0)
            top.width = width + horizontalChrome(top);
        this._hosted = hosted;
    }

    _detach() {
        const hosted = this._hosted;
        if (!hosted)
            return;
        this._hosted = null;
        const slider = this._control._inlineSlider;
        slider?.get_parent()?.remove_child(slider);
        if (slider)
            slider.width = -1;
        const {menu} = hosted;
        if (!menu)
            return;
        menu.box.width = -1;
        delete menu._getTopMenu;
        delete menu.close;
        delete menu.open;
        menu.box.get_parent()?.remove_child(menu.box);
        menu.actor.add_child(menu.box);
        menu.box.opacity = 0;
        menu.isOpen = false;
        emitOpenState(menu, false);
        hosted.manager?.addMenu(menu);
    }

    destroy() {
        this._detach();
        super.destroy();
    }
}

// Caches the StShadowHelper behind an IndicatorShadow, rebuilding it only
// when the actor or its child actually redrew (ACTOR_DIRTY) or its size or
// theme changed. That way an unrelated top-bar paint (the clock ticking,
// another button hovering) reuses the cached shadow texture instead of
// rendering and blurring the custom indicator offscreen every frame.
const IndicatorShadowEffect = GObject.registerClass(
class IndicatorShadowEffect extends Clutter.Effect {
    constructor() {
        super();
        this._helper = null;
    }

    invalidate() {
        this._helper = null;
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        const box = actor?._shadowSource();
        if (box) {
            const dirty = (flags & Clutter.EffectPaintFlags.ACTOR_DIRTY) !== 0;
            if (!this._helper || dirty)
                this._helper = St.ShadowHelper.new(actor._shadow);
            this._helper.update(actor.child, paintContext);
            this._helper.paint(node, box, actor.get_paint_opacity());
        }
        super.vfunc_paint_node(node, paintContext, flags);
    }
});

// An extension's custom indicator (createIndicatorActor()) with the shadow
// the bar gives its labels and icons (its text-shadow: on the clear bar),
// made from what the indicator draws, as St does for text and icons
// (StShadowHelper). St's own shadows inside it are turned off
// (_turtle-controls.scss), so nothing gets two.
//
// A horizontal box, like the button's own: the indicator is laid out as if
// it were in it (y_align FILL takes the bar's height).
const IndicatorShadow = GObject.registerClass(
class IndicatorShadow extends St.BoxLayout {
    constructor(child) {
        super({
            style_class: 'turtle-control-custom-indicator',
            y_align: Clutter.ActorAlign.FILL,
        });
        this.child = child;
        this.add_child(child);
        this._shadow = null;
        this._shadowEffect = new IndicatorShadowEffect();
        this._shadowEffect.enabled = false;
        this.add_effect(this._shadowEffect);
        this.connect('notify::mapped', () => {
            if (!this.mapped)
                this._shadowEffect.invalidate();
        });
        this.connect('destroy', () => this._shadowEffect.invalidate());
    }

    vfunc_style_changed() {
        super.vfunc_style_changed();
        this._shadow = this.get_theme_node().get_text_shadow();
        this._shadowEffect.invalidate();
        this._shadowEffect.enabled = !!this._shadow;
        this.queue_redraw();
    }

    _shadowSource() {
        const {child} = this;
        if (!this._shadow || !child?.visible || !child.has_allocation())
            return null;
        const box = child.get_allocation_box();
        return box.get_width() >= 1 && box.get_height() >= 1 ? box : null;
    }

    vfunc_get_paint_volume(volume) {
        if (!super.vfunc_get_paint_volume(volume))
            return false;
        const box = this._shadowSource();
        if (box) {
            const shadowBox = new Clutter.ActorBox();
            this._shadow.get_box(box, shadowBox);
            volume.union_box(shadowBox);
        }
        return true;
    }
});

export const ControlButton = GObject.registerClass(
class ControlButton extends PanelMenu.Button {
    constructor(control, controls) {
        super(0.5, control.name, false);
        this.control = control;
        this._controls = controls;
        this.add_style_class_name('turtle-control-button');

        const box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this.add_child(box);

        this._custom = control.createIndicatorActor({surface: 'panel'});
        if (this._custom) {
            this._icon = new IndicatorShadow(this._custom);
        } else {
            this._icon = new St.Icon({style_class: 'system-status-icon'});
            bindIcon(control, this._icon);
        }
        box.add_child(this._icon);

        this._label = new St.Label({
            style_class: 'turtle-control-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(this._label);

        // Hidden while the control is, except in Edit Mode (greyed out).
        // In Edit Mode, its name shows on hover.
        this._editing = false;
        control.connectObject(
            'notify::short-text', () => this._syncLabel(),
            'notify::visible', () => this._syncVisible(),
            this);
        this._syncVisible();
        addTextTooltip(this, () => {
            if (!this._editing)
                return null;
            return control.visible ? control.name : hiddenTooltip(control);
        });

        this.setMenu(new ControlPopupMenu(this, control, controls));

        // Only the primary button opens the dropdown; the middle button does
        // the other action (toggle or open), the secondary one the context
        // menu (contextMenu.js).
        this._clickGesture.connect('may-recognize', () =>
            eventButton(this._clickGesture.get_point_event(0)) <= Clutter.BUTTON_PRIMARY);
        const middle = new Clutter.ClickGesture();
        middle.connect('may-recognize', () =>
            eventButton(middle.get_point_event(0)) === Clutter.BUTTON_MIDDLE);
        middle.connect('recognize', () =>
            controls.compactClick(control, this, Clutter.BUTTON_MIDDLE));
        this.add_action(middle);

        const scroll = new Clutter.ScrollController({
            flags: Clutter.ScrollControllerFlags.SCROLL_VERTICAL |
                Clutter.ScrollControllerFlags.PHYSICAL_DIRECTION,
        });
        scroll.connect('scroll', (_c, _sprite, _source, dx, dy) => {
            control.onScroll(dx, dy);
        });
        this.add_action(scroll);

        this._showIcon = true;
        this._showText = false;
        this._syncLabel();
    }

    /** @param {boolean} editing - whether Edit Mode is on */
    setEditing(editing) {
        this._editing = editing;
        this._syncVisible();
    }

    _syncVisible() {
        const {visible} = this.control;
        this.visible = visible || this._editing;
        this.opacity = visible ? 255 : HIDDEN_OPACITY;
    }

    /**
     * @param {object} prefs - the control's display preferences
     */
    setPrefs(prefs) {
        this._showIcon = prefs.showIcon;
        this._showText = prefs.showText;
        this._syncLabel();
    }

    _syncLabel() {
        const text = this.control.shortText ?? '';
        this._label.text = text;
        const showText = this._showText && this.control.hasShortText && !!text;
        this._label.visible = showText;
        this._icon.visible = this._showIcon || !showText;
    }
});

// --- Status icon of Turtle's own controls ---

export const StatusIcon = GObject.registerClass(
class StatusIcon extends SystemIndicator {
    constructor(control) {
        super();
        this.control = control;
        const custom = control.createIndicatorActor({surface: 'status-cluster'});
        if (custom) {
            this._indicator = new IndicatorShadow(custom);
            this.add_child(this._indicator);
            this._indicator.connect('notify::visible', () => this._syncIndicatorsVisible());
        } else {
            this._indicator = this._addIndicator();
            bindIcon(control, this._indicator);
        }
        this._indicator.visible = false;
        this._syncIndicatorsVisible();
    }

    setShown(shown) {
        this._indicator.visible = shown;
    }
});
