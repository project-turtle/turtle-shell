// turtle-shell: the four layouts of a 2×1 quick settings tile that toggles
// and has a menu (a quickSettings.js QuickMenuToggle: stock tiles and
// Turtle's own alike), picked per control with right-click → Click Action
// and Split Button:
//
//  - Toggle, split (default): stock. The tile toggles, the arrow opens the
//    menu.
//  - Open Menu, split: the icon, in a round badge lit when on, toggles; the
//    rest of the tile opens the menu (no arrow).
//  - Toggle, not split: the whole tile toggles (no arrow).
//  - Open Menu, not split: the whole tile opens the menu, with a faint
//    chevron at its end; the menu header's switch toggles.
//
// In the three layouts of ours the middle button does the other action.
// Without a menu right now (menu-enabled off: no device) every layout is
// the stock one, which then only toggles.
//
// The stock layout is the tile's own child. The others swap in a child of
// ours, bound to the control (stock code only sets the tile's properties,
// never its children), and the stock one is put back for the stock layout.
// Toggling replays what the stock child does: flip "checked" in toggle mode,
// then emit the tile's "clicked".

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {QuickMenuToggle} from '../../quickSettings.js';

import {ClickAction} from './control.js';
import {bindIcon} from './views.js';

const SYNC = GObject.BindingFlags.SYNC_CREATE;
const BUTTONS = St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE;

/**
 * @param {TurtleControl} control
 * @returns {boolean} whether its 2×1 tile has the layouts
 */
export function hasTileLayouts(control) {
    return control.toggleable && control.largeTile instanceof QuickMenuToggle;
}

class TileLayout {
    /**
     * @param {QuickMenuToggle} tile
     * @param {TurtleControl} control
     * @param {object} controls - the TurtleControls manager
     */
    constructor(tile, control, controls) {
        this._tile = tile;
        this._control = control;
        this._controls = controls;
        this._stockChild = tile.child;
        this._clickMenu = false;
        this._split = true;
        this._child = null;

        control.connectObject('notify::has-menu', () => this._sync(), tile);
        tile.connect('destroy', () => {
            // Whichever child isn't the tile's.
            if (this._stockChild.get_parent() !== tile)
                this._stockChild.destroy();
            if (this._child && this._child.get_parent() !== tile)
                this._child.destroy();
        });
    }

    /**
     * @param {boolean} clickMenu - a click opens the menu (else toggles)
     * @param {boolean} split - the other action has its own target
     */
    set(clickMenu, split) {
        this._clickMenu = clickMenu;
        this._split = split;
        this._sync();
    }

    _sync() {
        const stock = !this._control.hasMenu || (!this._clickMenu && this._split);
        if (stock) {
            if (this._tile.child !== this._stockChild)
                this._tile.set_child(this._stockChild);
            return;
        }
        this._child ??= this._build();
        this._badge.visible = this._split;
        this._icon.visible = !this._split;
        this._chevron.visible = this._clickMenu && !this._split;
        if (this._split)
            this._body.add_style_class_name('turtle-tile-split');
        else
            this._body.remove_style_class_name('turtle-tile-split');
        this._syncChecked();
        this._body.accessible_role = this._clickMenu ? Atk.Role.PUSH_BUTTON : Atk.Role.TOGGLE_BUTTON;
        if (this._tile.child !== this._child)
            this._tile.set_child(this._child);
    }

    _syncChecked() {
        if (!this._child)
            return;
        const {checked} = this._tile;
        // Split: only the badge is lit (it's what toggles).
        this._body.checked = !this._split && checked;
        this._badge.checked = checked;
    }

    _build() {
        const control = this._control;
        const tile = this._tile;

        // The body fills the tile; the badge lies on top of its start (a
        // sibling, not a child, so a press on it is only its own).
        const child = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });

        this._body = new St.Button({
            style_class: 'quick-toggle button turtle-tile-body',
            can_focus: true,
            button_mask: BUTTONS,
            accessible_name: control.name,
            x_expand: true,
            y_expand: true,
        });
        child.add_child(this._body);

        const box = new St.BoxLayout({x_expand: true});
        this._body.set_child(box);

        // Keeps the text clear of the badge.
        this._badgeSpace = new St.Widget({style_class: 'turtle-tile-badge-space'});
        box.add_child(this._badgeSpace);

        this._icon = new St.Icon({style_class: 'quick-toggle-icon', x_expand: false});
        bindIcon(control, this._icon);
        box.add_child(this._icon);

        const titleBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
        });
        const title = new St.Label({
            style_class: 'quick-toggle-title',
            x_align: Clutter.ActorAlign.START,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const subtitle = new St.Label({
            style_class: 'quick-toggle-subtitle',
            x_align: Clutter.ActorAlign.START,
        });
        subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        control.bind_property('title', title, 'text', SYNC);
        control.bind_property('subtitle', subtitle, 'text', SYNC);
        control.bind_property_full('subtitle', subtitle, 'visible', SYNC,
            (_b, value) => [true, !!value], null);
        titleBox.add_child(title);
        titleBox.add_child(subtitle);
        box.add_child(titleBox);
        this._body.label_actor = title;

        this._chevron = new St.Icon({
            style_class: 'turtle-tile-chevron',
            icon_name: 'go-next-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._chevron);

        const badgeIcon = new St.Icon({style_class: 'quick-toggle-icon'});
        bindIcon(control, badgeIcon);
        this._badge = new St.Button({
            style_class: 'turtle-tile-badge',
            child: badgeIcon,
            can_focus: true,
            button_mask: BUTTONS,
            accessible_name: control.name,
            accessible_role: Atk.Role.TOGGLE_BUTTON,
            // (A BinLayout only aligns children that expand.)
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        child.add_child(this._badge);
        this._badge.bind_property('visible', this._badgeSpace, 'visible', SYNC);

        for (const button of [this._body, this._badge])
            tile.bind_property('reactive', button, 'reactive', SYNC);
        tile.connectObject('notify::checked', () => this._syncChecked(), child);

        this._body.connect('clicked', (_b, button) => {
            const menu = this._clickMenu !== (button === Clutter.BUTTON_MIDDLE);
            if (menu)
                this._openMenu();
            else
                this._toggle();
        });
        this._badge.connect('clicked', (_b, button) => {
            if (button === Clutter.BUTTON_MIDDLE)
                this._openMenu();
            else
                this._toggle();
        });
        this._body.connect('popup-menu', () => this._openMenu());
        this._badge.connect('popup-menu', () => this._openMenu());
        return child;
    }

    // What the stock child does on a click.
    _toggle() {
        const tile = this._tile;
        if (tile.toggle_mode)
            tile.checked = !tile.checked;
        tile.emit('clicked', Clutter.BUTTON_PRIMARY);
    }

    _openMenu() {
        if (this._control.hasMenu)
            this._controls.openMenu(this._control, this._tile);
    }
}

/**
 * Lays out a control's 2×1 tile for its Click Action and Split Button.
 *
 * @param {TurtleControl} control - one with hasTileLayouts()
 * @param {object} controls - the TurtleControls manager
 * @param {object} prefs - its registry prefs
 */
export function applyTileLayout(control, controls, prefs) {
    const tile = control.largeTile;
    tile._turtleLayout ??= new TileLayout(tile, control, controls);
    tile._turtleLayout.set(prefs.largeClick === ClickAction.MENU, prefs.largeSplit);
}
