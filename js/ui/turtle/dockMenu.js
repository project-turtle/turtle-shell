// turtle-shell: the dock's own menu, and resizing the dock by dragging its
// separators (dock.js).
//
//  - Right-clicking Show Apps, a separator or the dock's background (not
//    an icon) opens the dock menu above the dock: a "Dock" title, its
//    visibility (dock-hide-mode: Dodge Windows / Dodge Active Window /
//    Always Hide / Overview Only), the Apps Button switch
//    (dock-show-apps-button; with it off the menu is still on the
//    separators and the background), the Trash Icon switch
//    (dock-show-trash) and Dock Settings… (Turtle Settings' Desktop & Dock).
//  - Dragging a separator (the one between pinned and running apps, and
//    the one before the folders and the trash) up makes the dock bigger,
//    down smaller, like macOS: dock-icon-size follows the pointer 1:1, in
//    even sizes from 24 to 64, starting from the size shown (smaller on a
//    dock too full for its size). The pointer shows the resize cursor over
//    them. Each separator is a Dash.DashSeparator (dash.separatorHook).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from '../main.js';
import * as PopupMenu from '../popupMenu.js';
import {openTurtleSettings} from './spotlightItems.js';

const SCHEMA = 'org.gnome.shell.turtle';

const HIDE_MODES = [
    ['dodge-windows', () => _('Dodge Windows')],
    ['dodge-active', () => _('Dodge Active Window')],
    ['always-hide', () => _('Always Hide')],
    ['overview-only', () => _('Overview Only')],
];

export const MIN_ICON_SIZE = 24;
export const MAX_ICON_SIZE = 64;

// The dock-icon-size for a drag that moved dy px (up: negative) from a
// start size.
export function resizedIconSize(startSize, dy) {
    const size = Math.round((startSize - dy) / 2) * 2;
    return Math.max(MIN_ICON_SIZE, Math.min(MAX_ICON_SIZE, size));
}

export class DockMenu {
    constructor(dock) {
        this._dock = dock;
        this._dash = dock.dash;
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._resize = null; // {startSize, grab, stageCursor} while dragging a separator

        // Where the menu points: Show Apps, or the pointer, at the top of
        // the dock.
        this._anchor = new St.Widget({name: 'turtleDockMenuAnchor', width: 0, height: 0});
        Main.uiGroup.add_child(this._anchor);

        this._menu = new PopupMenu.PopupMenu(this._anchor, 0.5, St.Side.BOTTOM);
        this._menu.actor.add_style_class_name('turtle-dock-menu');
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();
        this._manager = new PopupMenu.PopupMenuManager(this._dash);
        this._manager.addMenu(this._menu);
        this._menu.connect('open-state-changed', (_menu, open) => {
            dock.hold('dock-menu', open);
            if (open)
                this._sync();
        });
        this._buildMenu();

        // Right clicks not taken by an icon come up to the dash.
        this._dash.connectObject('button-press-event',
            (_actor, event) => this._onButtonPress(event), this);
        this._dash.separatorHook = separator => this._setupSeparator(separator);
        const existing = this._dash._separator?.child;
        if (existing)
            this._setupSeparator(existing);
    }

    get menu() {
        return this._menu;
    }

    _buildMenu() {
        const title = new PopupMenu.PopupMenuItem(_('Dock'), {
            reactive: false,
            can_focus: false,
        });
        title.add_style_class_name('turtle-dock-menu-title');
        this._menu.addMenuItem(title);

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Visibility')));
        this._hideModeItems = new Map();
        for (const [mode, label] of HIDE_MODES) {
            const item = this._menu.addAction(label(),
                () => this._settings.set_string('dock-hide-mode', mode));
            this._hideModeItems.set(mode, item);
        }

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._appsButtonItem = new PopupMenu.PopupSwitchMenuItem(_('Apps Button'), true);
        this._appsButtonItem.connect('toggled', (_item, state) =>
            this._settings.set_boolean('dock-show-apps-button', state));
        this._menu.addMenuItem(this._appsButtonItem);
        this._trashItem = new PopupMenu.PopupSwitchMenuItem(_('Trash Icon'), true);
        this._trashItem.connect('toggled', (_item, state) =>
            this._settings.set_boolean('dock-show-trash', state));
        this._menu.addMenuItem(this._trashItem);

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._menu.addAction(_('Dock Settings…'), () => openTurtleSettings());
    }

    _sync() {
        const mode = this._settings.get_string('dock-hide-mode');
        for (const [m, item] of this._hideModeItems)
            item.setOrnament(m === mode ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
        this._appsButtonItem.setToggleState(this._settings.get_boolean('dock-show-apps-button'));
        this._trashItem.setToggleState(this._settings.get_boolean('dock-show-trash'));
    }

    // Opens the menu pointing at x (stage), on top of the dock.
    open(x) {
        const [, top] = this._dash._background.get_transformed_position();
        this._anchor.set_position(Math.round(x), Math.round(top));
        this._menu.open(true);
    }

    _onButtonPress(event) {
        if (event.get_button() !== Clutter.BUTTON_SECONDARY || this._resize)
            return Clutter.EVENT_PROPAGATE;
        // Not on an icon (Show Apps aside), whose own right click wins.
        const showApps = this._dash.showAppsButton;
        for (let a = event.get_source(); a && a !== this._dash; a = a.get_parent()) {
            if (a === showApps) {
                const [x] = showApps.get_transformed_position();
                this.open(x + showApps.width / 2);
                return Clutter.EVENT_STOP;
            }
            if (a instanceof St.Button)
                return Clutter.EVENT_PROPAGATE;
        }
        const [x] = event.get_coords();
        this.open(x);
        return Clutter.EVENT_STOP;
    }

    _setupSeparator(separator) {
        separator.reactive = true;
        separator.cursor_type = Clutter.CursorType.NS_RESIZE;
        const pan = new Clutter.PanGesture({required_button: Clutter.BUTTON_PRIMARY});
        pan.set_begin_threshold(2);
        pan.connect('recognize', () => this._beginResize(separator));
        // (Moved since the press, the part before it was recognized too.)
        pan.connect('pan-update', () =>
            this._updateResize(pan.get_accumulated_delta_abs().get_y()));
        pan.connect('end', () => this._endResize());
        pan.connect('cancel', () => this._endResize());
        separator.add_action(pan);
    }

    // Whether a separator is being dragged (tests).
    get resizing() {
        return this._resize !== null;
    }

    _beginResize(separator) {
        this._menu.close();
        this._resize = {
            // From the size shown: smaller than the setting when the dock
            // is too full for it, and then 1:1 with the pointer too.
            startSize: Math.min(this._settings.get_int('dock-icon-size'),
                resizedIconSize(Math.floor(this._dash.iconSize / 2) * 2, 0)),
            grab: global.stage.grab(separator),
            stageCursor: global.stage.cursor_type,
        };
        // The cursor stays the resize one off the separator.
        global.stage.set_cursor_type(Clutter.CursorType.NS_RESIZE);
        this._dock.hold('dock-resize', true);
        console.log(`turtle-dock: resizing from ${this._resize.startSize}`);
    }

    _updateResize(dy) {
        if (!this._resize)
            return;
        const size = resizedIconSize(this._resize.startSize, dy);
        if (size !== this._settings.get_int('dock-icon-size'))
            this._settings.set_int('dock-icon-size', size);
    }

    _endResize() {
        if (!this._resize)
            return;
        this._resize.grab.dismiss();
        global.stage.set_cursor_type(this._resize.stageCursor);
        this._resize = null;
        this._dock.hold('dock-resize', false);
        console.log(`turtle-dock: resized to ${this._settings.get_int('dock-icon-size')}`);
    }

    destroy() {
        this._endResize();
        this._dash.disconnectObject(this);
        this._dash.separatorHook = null;
        this._menu.destroy();
        this._anchor.destroy();
    }
}
