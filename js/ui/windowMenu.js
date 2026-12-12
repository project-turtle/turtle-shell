import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from './main.js';
import * as PopupMenu from './popupMenu.js';
import * as Screenshot from './screenshot.js';

export class WindowMenu extends PopupMenu.PopupMenu {
    constructor(window, sourceActor) {
        super(sourceActor, 0, St.Side.TOP);

        this.actor.add_style_class_name('window-menu');

        Main.layoutManager.uiGroup.add_child(this.actor);
        this.actor.hide();

        this._buildMenu(window);
    }

    _buildMenu(window) {
        const type = window.get_window_type();
        const isPip = !!Main.pip?.isPip(window);

        let item;

        // turtle-shell: Hide, Maximize and Always on Top as a row of icons.
        // (A picture-in-picture window is always on top, pip.js.)
        this._addButtonRow(window, type, isPip);

        // Translators: entry in the window right click menu.
        item = this.addAction(C_('window-menu', 'Take Screenshot'), async () => {
            try {
                const actor = window.get_compositor_private();
                const content = actor.paint_to_content(null);
                const texture = content.get_texture();

                await Screenshot.captureScreenshot(texture, null, 1, null);
            } catch (e) {
                logError(e, 'Error capturing screenshot');
            }
        });

        // turtle-shell: a tag-along window follows to whichever workspace
        // its monitor shows (on all workspaces). Not for a PiP that tags
        // along by its setting.
        if (Main.sessionMode.hasWorkspaces &&
            (!Meta.prefs_get_workspaces_only_on_primary() ||
             window.is_on_primary_monitor()) &&
            !(isPip && Main.pip.tagsAlongBySetting(window))) {
            const isSticky = window.is_on_all_workspaces();

            item = this.addAction(_('Tag Along'), () => {
                if (isSticky)
                    window.unstick();
                else
                    window.stick();
            });
            if (isSticky)
                item.setOrnament(PopupMenu.Ornament.CHECK);
            if (window.is_always_on_all_workspaces())
                item.setSensitive(false);
        }

        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        item = this.addAction(_('Close'), event => {
            window.delete(event.get_time());
        });
        if (!window.can_close())
            item.setSensitive(false);
    }

    _addButtonRow(window, type, isPip) {
        // (Not a menu item: a row that isn't reactive is drawn dimmed.)
        const box = new St.BoxLayout({
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            style_class: 'turtle-window-menu-buttons',
        });
        this.box.add_child(box);

        const addButton = (iconName, label, sensitive, callback) => {
            const button = new St.Button({
                style_class: 'icon-button',
                icon_name: iconName,
                accessible_name: label,
                // (Not reactive: also styled :insensitive.)
                can_focus: sensitive,
                reactive: sensitive,
            });
            button.connect('clicked', () => {
                callback();
                this.itemActivated();
            });
            box.add_child(button);
            return button;
        };

        addButton('window-minimize-symbolic', _('Hide'), window.can_minimize(),
            () => window.minimize());

        if (window.is_maximized()) {
            addButton('window-restore-symbolic', _('Restore'), window.can_maximize(),
                () => window.unmaximize());
        } else {
            addButton('window-maximize-symbolic', _('Maximize'), window.can_maximize(),
                () => window.maximize());
        }

        if (isPip)
            return;
        const above = window.is_above();
        const pin = addButton('view-pin-symbolic', _('Always on Top'),
            !(window.is_maximized() ||
              type === Meta.WindowType.DOCK ||
              type === Meta.WindowType.DESKTOP ||
              type === Meta.WindowType.SPLASHSCREEN),
            () => {
                if (window.is_above())
                    window.unmake_above();
                else
                    window.make_above();
            });
        pin.toggle_mode = true;
        pin.checked = above;
    }

    addAction(label, callback) {
        const item = super.addAction(label, callback);
        item.setOrnament(PopupMenu.Ornament.NONE);
        return item;
    }
}

export class WindowMenuManager {
    constructor() {
        this._manager = new PopupMenu.PopupMenuManager(Main.layoutManager.dummyCursor);

        this._sourceActor = new St.Widget({reactive: true, visible: false});

        this._clickGesture = new Clutter.ClickGesture();
        this._clickGesture.set_recognize_on_press(true);
        this._clickGesture.connect('recognize', () => {
            this._manager.activeMenu.toggle();
        });
        this._sourceActor.add_action(this._clickGesture);
        Main.uiGroup.add_child(this._sourceActor);
    }

    showWindowMenuForWindow(window, type, rect) {
        if (!Main.sessionMode.hasWmMenus)
            return;

        if (type !== Meta.WindowMenuType.WM)
            throw new Error('Unsupported window menu type');
        const menu = new WindowMenu(window, this._sourceActor);

        this._manager.addMenu(menu);

        menu.connect('activate', () => {
            window.check_alive(global.get_current_time());
        });
        const destroyId = window.connect('unmanaged', () => {
            menu.close({animate: false});
        });

        this._sourceActor.set_size(Math.max(1, rect.width), Math.max(1, rect.height));
        this._sourceActor.set_position(rect.x, rect.y);
        this._sourceActor.show();

        menu.open({fadeOnly: true});
        menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        menu.connect('open-state-changed', (menu_, isOpen) => {
            if (isOpen)
                return;

            this._sourceActor.hide();
            menu.destroy();
            window.disconnect(destroyId);
        });
    }
}
