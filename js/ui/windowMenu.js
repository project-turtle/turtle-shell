import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from './main.js';
import * as PopupMenu from './popupMenu.js';
import * as Screenshot from './screenshot.js';
import {captureUndimmed} from './turtle/backgroundClick.js';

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

        // Translators: entry in the window right click menu.
        item = this.addAction(C_('window-menu', 'Take Screenshot'), async () => {
            try {
                const actor = window.get_compositor_private();
                const content = captureUndimmed(actor); // turtle-shell
                const texture = content.get_texture();

                await Screenshot.captureScreenshot(texture, null, 1, null);
            } catch (e) {
                logError(e, 'Error capturing screenshot');
            }
        });

        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // turtle-shell: Hide, Maximize, Full Screen, Pin to Top, Tag Along.
        // (A picture-in-picture window can't be hidden, pip.js.)
        if (!isPip) {
            item = this.addAction(_('Hide'), () => {
                window.minimize();
            });
            if (!window.can_minimize())
                item.setSensitive(false);
        }

        if (window.is_maximized()) {
            item = this.addAction(_('Restore'), () => {
                window.unmaximize();
            });
        } else {
            item = this.addAction(_('Maximize'), () => {
                window.maximize();
            });
        }
        if (!window.can_maximize())
            item.setSensitive(false);

        // As Super+F (mutter's toggle-fullscreen).
        const isFullscreen = window.is_fullscreen();
        item = this.addAction(_('Full Screen'), () => {
            if (isFullscreen)
                window.unmake_fullscreen();
            else
                window.make_fullscreen();
        });
        if (isFullscreen)
            item.setOrnament(PopupMenu.Ornament.CHECK);
        else if (!window.allows_resize())
            item.setSensitive(false);

        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // (A picture-in-picture window is always on top, pip.js. Neither
        // while full screen or maximized: going so turns both off,
        // virtualWorkspaces.js _onFillsScreen().)
        const fillsScreen = isFullscreen || window.is_maximized();
        if (!isPip) {
            const isAbove = window.is_above();
            item = this.addAction(_('Pin to Top'), () => {
                if (isAbove)
                    window.unmake_above();
                else
                    window.make_above();
            });
            if (isAbove)
                item.setOrnament(PopupMenu.Ornament.CHECK);
            if (fillsScreen ||
                type === Meta.WindowType.DOCK ||
                type === Meta.WindowType.DESKTOP ||
                type === Meta.WindowType.SPLASHSCREEN)
                item.setSensitive(false);
        }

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
            if (window.is_always_on_all_workspaces() || fillsScreen)
                item.setSensitive(false);
        }

        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        item = this.addAction(_('Close'), event => {
            window.delete(event.get_time());
        });
        if (!window.can_close())
            item.setSensitive(false);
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
