// turtle-shell: mounted drives and the trash at the end of the dock.
//
//  - A section inside the pinned folders section (dockFolders.js), after the
//    folders and their pin slot: one icon per mounted drive, then the trash.
//  - A click raises a Files window showing the drive or the trash (the most
//    recent one, found through org.freedesktop.FileManager1), or opens one.
//    No popup.
//  - Drives are the mounts of Gio.VolumeMonitor that can be ejected or
//    unmounted (not network shares). Right click: Open in Files, Eject (or
//    Unmount), Remove from Dock (until it is mounted again). Files dragged
//    from apps onto a drive go there like onto a folder (dockDrop.js).
//  - The trash shows whether it is empty. Files dragged from apps onto it
//    are moved to the trash (the dock helper, through Files). Dock icons
//    dragged onto it go: pinned apps and folders are unpinned, drives
//    ejected. While a drive is dragged the trash turns into an eject icon,
//    and the trash's label says what a drop does. Right click: Open in
//    Files, Empty Trash, Trash Settings… (Settings' File History & Trash)
//    and Hide Trash Icon.
//  - The trash can be hidden (dock-show-trash; also in the dock menu and
//    Settings' Desktop & Dock): then it is out of the dock and its drop
//    targets.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as AppFavorites from '../appFavorites.js';
import * as Dash from '../dash.js';
import * as DND from '../dnd.js';
import * as IconGrid from '../iconGrid.js';
import * as Main from '../main.js';
import * as PopupMenu from '../popupMenu.js';
import * as ShellMountOperation from '../shellMountOperation.js';
import {openSettingsPage} from './settingsPanels.js';

export const TRASH_URI = 'trash:///';

const SCHEMA = 'org.gnome.shell.turtle';
const SHOW_TRASH_KEY = 'dock-show-trash';

const FILE_MANAGER = 'org.freedesktop.FileManager1';
const FILE_MANAGER_PATH = '/org/freedesktop/FileManager1';
const FILE_MANAGER_TIMEOUT = 1000; // ms
const TRASH_UPDATE_DELAY = 200; // ms after the trash changes

/**
 * The time of the user's last click or key press, for launches and
 * activations: the event's own time during an event, else mutter's last
 * user time. Outside an event (a drop helper message, after a D-Bus round
 * trip) global.get_current_time() is 0, and a launch with 0 is older than
 * any click, so mutter refuses the app's activation: "is ready" instead of
 * the window (mutter-and-shell-pitfalls #15).
 *
 * @returns {number}
 */
export function userTime() {
    return global.get_current_time() || global.display.get_last_user_time();
}

/**
 * Opens a file or folder with its default app.
 *
 * @param {string} uri
 * @param {number} [time] - the click's time (see userTime())
 */
export function launchUri(uri, time = userTime()) {
    const context = global.create_app_launch_context(time, -1);
    Gio.AppInfo.launch_default_for_uri_async(uri, context, null, (_o, res) => {
        try {
            Gio.AppInfo.launch_default_for_uri_finish(res);
        } catch (e) {
            console.warn(`turtle-dock: could not open ${uri}: ${e.message}`);
        }
    });
}

const FILES_APP_ID = 'org.gnome.Nautilus.desktop';

// Empties the trash; Files asks first. (Also Spotlight's Empty Trash.)
export function emptyTrash() {
    Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
        'org.gnome.Nautilus.FileOperations2', 'EmptyTrash',
        new GLib.Variant('(ba{sv})', [true, {}]),
        null, Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
            try {
                conn.call_finish(res);
            } catch (e) {
                console.warn(`turtle-dock: could not empty the trash: ${e.message}`);
            }
        });
}

/**
 * Opens a folder (or the trash, or a drive) in a new Files window. (Opening
 * it with the default handler would show it in the current Files window.)
 *
 * @param {string} uri
 * @param {number} [time] - the click's time (see userTime())
 */
export function openFolder(uri, time = userTime()) {
    let app = null;
    if (Gio.DesktopAppInfo.new(FILES_APP_ID)) {
        app = Gio.AppInfo.create_from_commandline('nautilus --new-window', 'Files',
            Gio.AppInfoCreateFlags.SUPPORTS_URIS |
            Gio.AppInfoCreateFlags.SUPPORTS_STARTUP_NOTIFICATION);
    } else {
        app = Gio.AppInfo.get_default_for_type('inode/directory', false);
    }
    if (!app) {
        launchUri(uri, time);
        return;
    }
    try {
        app.launch_uris([uri], global.create_app_launch_context(time, -1));
    } catch (e) {
        console.warn(`turtle-dock: could not open ${uri} in a new window: ${e.message}`);
    }
}

const normalize = uri => uri.replace(/\/+$/, '');

/**
 * Finds the file manager windows showing uri (most recently used first).
 * Doesn't start the file manager.
 *
 * @param {string} uri
 * @returns {Promise<Meta.Window[]>}
 */
export function findFilesWindows(uri) {
    return new Promise(resolve => {
        Gio.DBus.session.call(FILE_MANAGER, FILE_MANAGER_PATH,
            'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [FILE_MANAGER, 'OpenWindowsWithLocations']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NO_AUTO_START,
            FILE_MANAGER_TIMEOUT, null, (conn, res) => {
                let locations;
                try {
                    [locations] = conn.call_finish(res).recursiveUnpack();
                } catch {
                    resolve([]); // not running
                    return;
                }
                const wanted = normalize(uri);
                const paths = new Set(Object.entries(locations)
                    .filter(([, uris]) => uris.some(u => normalize(u) === wanted))
                    .map(([path]) => path));
                const windows = global.get_window_actors()
                    .map(a => a.meta_window)
                    .filter(w => paths.has(w.get_gtk_window_object_path()))
                    .sort((a, b) => b.get_user_time() - a.get_user_time());
                resolve(windows);
            });
    });
}

// What dropping a dragged dock icon on the trash does, or null.
function trashActionFor(source) {
    if (source?.trashAction)
        return source.trashAction;
    const app = Dash.Dash.getAppFromSource(source);
    if (!app || !global.settings.is_writable('favorite-apps'))
        return null;
    const favorites = AppFavorites.getAppFavorites();
    const id = app.get_id();
    if (!favorites.isFavorite(id))
        return null;
    return {label: 'Remove from Dock', run: () => favorites.removeFavorite(id)};
}

// A dock item whose label can say what a drop does.
const PlaceItem = GObject.registerClass(
class PlaceItem extends Dash.DashItemContainer {
    _init() {
        super._init();
        this.dragLabel = null;
    }

    // While something is dragged over the item: highlighted, with text
    // instead of its name in the label (null: back to normal).
    setDragLabel(text) {
        if (this.dragLabel === text)
            return;
        this.dragLabel = text;
        this.child.set_hover(!!text);
        if (text)
            this.showLabel();
        else
            this.hideLabel();
    }

    showLabel() {
        const name = this._labelText;
        if (this.dragLabel)
            this._labelText = this.dragLabel;
        super.showLabel();
        this._labelText = name;
    }
});

const PlaceIcon = GObject.registerClass({
    Signals: {
        'menu-state-changed': {param_types: [GObject.TYPE_BOOLEAN]},
        'sync-tooltip': {},
    },
}, class PlaceIcon extends St.Button {
    _init(places, name, gicon) {
        super._init({
            style_class: 'turtle-dock-folder',
            track_hover: true,
            can_focus: true,
        });
        this._delegate = this;

        this.places = places;
        this.name = name;
        this._gicon = gicon;

        this.icon = new IconGrid.BaseIcon(name, {
            setSizeManually: true,
            showLabel: false,
            createIcon: size => this._createIcon(size),
        });
        this.icon.y_align = Clutter.ActorAlign.CENTER;
        this.child = this.icon;

        this._menu = null;
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        const rightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY,
            recognize_on_press: true,
        });
        rightClick.connect('recognize', () => this.popupMenu());
        this.add_action(rightClick);
    }

    get uri() {
        throw new GObject.NotImplementedError();
    }

    get labelText() {
        return this.name;
    }

    _createIcon(size) {
        return new St.Icon({gicon: this._gicon, icon_size: size});
    }

    _syncIcon() {
        this.icon._createIconTexture(this.icon.iconSize);
    }

    setIcon(gicon) {
        if (this._gicon?.equal(gicon))
            return;
        this._gicon = gicon;
        this._syncIcon();
    }

    setName(name) {
        if (this.name === name)
            return;
        this.name = name;
        this.emit('sync-tooltip');
    }

    vfunc_clicked() {
        this.places.openInFiles(this.uri);
    }

    // Subclasses add their items.
    _fillMenu(_menu) {
    }

    // Before the menu opens (item sensitivity).
    _syncMenu(_menu) {
    }

    popupMenu() {
        this.places.closeFolderPopup();
        if (!this._menu) {
            this._menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.BOTTOM);
            this._fillMenu(this._menu);
            this._menu.connect('open-state-changed', (menu, open) => {
                this.set_hover(open || this.hover);
                this.emit('menu-state-changed', open);
                this.emit('sync-tooltip');
            });
            Main.uiGroup.add_child(this._menu.actor);
            this._menuManager.addMenu(this._menu);
            this.connect('destroy', () => this._menu.destroy());
        }
        this._syncMenu(this._menu);
        this._menu.open(true);
        return Clutter.EVENT_STOP;
    }

    shouldShowTooltip() {
        if (this.get_parent()?.dragLabel)
            return true;
        return this.hover && !this._menu?.isOpen && !this.places.dragging;
    }
});

const TrashIcon = GObject.registerClass(
class TrashIcon extends PlaceIcon {
    _init(places) {
        super._init(places, 'Trash', new Gio.ThemedIcon({name: 'user-trash'}));
        this.add_style_class_name('turtle-dock-trash');
        this.itemCount = 0;
        this._eject = false;

        this._file = Gio.File.new_for_uri(TRASH_URI);
        this._cancellable = new Gio.Cancellable();
        this._updateId = 0;
        try {
            this._monitor = this._file.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connect('changed', () => this._queueUpdate());
        } catch (e) {
            // No gvfs (e.g. in tests): it stays an empty trash.
            console.log(`turtle-dock: can't watch the trash: ${e.message}`);
        }
        this.connect('destroy', () => {
            this._cancellable.cancel();
            this._monitor?.cancel();
            if (this._updateId)
                GLib.source_remove(this._updateId);
            this._updateId = 0;
        });
        this._update();
    }

    get uri() {
        return TRASH_URI;
    }

    get isEject() {
        return this._eject;
    }

    _createIcon(size) {
        // Like the pin slot: a symbolic icon on a tile.
        if (this._eject) {
            return new St.Icon({
                icon_name: 'media-eject-symbolic',
                icon_size: Math.round(size * 0.6),
                width: size,
                height: size,
            });
        }
        return super._createIcon(size);
    }

    // While a drive is dragged it is an eject icon.
    setEject(eject) {
        if (this._eject === eject)
            return;
        this._eject = eject;
        if (eject)
            this.add_style_class_name('turtle-dock-eject');
        else
            this.remove_style_class_name('turtle-dock-eject');
        this._syncIcon();
    }

    _queueUpdate() {
        if (this._updateId)
            return;
        this._updateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TRASH_UPDATE_DELAY, () => {
            this._updateId = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _update() {
        this._file.query_info_async('trash::item-count', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, this._cancellable, (file, res) => {
                let info;
                try {
                    info = file.query_info_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.log(`turtle-dock: can't read the trash: ${e.message}`);
                    return;
                }
                this.itemCount = info.get_attribute_uint32('trash::item-count');
                this.setIcon(new Gio.ThemedIcon({
                    name: this.itemCount > 0 ? 'user-trash-full' : 'user-trash',
                }));
            });
    }

    _fillMenu(menu) {
        menu.addAction('Open in Files', () => this.places.openInFiles(this.uri));
        this._emptyItem = menu.addAction('Empty Trash…', () => this.places.emptyTrash());
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction(_('Trash Settings…'), () => this.places.openTrashSettings());
        menu.addAction(_('Hide Trash Icon'), () => this.places.setTrashShown(false));
    }

    _syncMenu() {
        this._emptyItem.setSensitive(this.itemCount > 0);
    }

    handleDragOver(source) {
        return this.places.trashActionFor(source)
            ? DND.DragMotionResult.MOVE_DROP
            : DND.DragMotionResult.NO_DROP;
    }

    acceptDrop(source) {
        return this.places.dropOnTrash(source);
    }
});

const DriveIcon = GObject.registerClass(
class DriveIcon extends PlaceIcon {
    _init(places, mount) {
        super._init(places, mount.get_name(), mount.get_icon());
        this.mount = mount;
        this.rootUri = mount.get_default_location().get_uri();

        this._draggable = DND.makeDraggable(this);
        this._draggable.connect('drag-begin', () => places.beginDrag(this));
        this._draggable.connect('drag-cancelled', () => places.endDrag(this));
        this._draggable.connect('drag-end', () => places.endDrag(this));
    }

    get uri() {
        return this.rootUri;
    }

    get canEject() {
        return this.mount.can_eject();
    }

    // Dropped on the trash: ejected.
    get trashAction() {
        return {
            label: this.canEject ? 'Eject' : 'Unmount',
            eject: true,
            run: () => this.places.eject(this.mount),
        };
    }

    sync() {
        this.setName(this.mount.get_name());
        this.setIcon(this.mount.get_icon());
    }

    _fillMenu(menu) {
        menu.addAction('Open in Files', () => this.places.openInFiles(this.uri));
        this._ejectItem = menu.addAction('Eject', () => this.places.eject(this.mount));
        menu.addAction('Remove from Dock', () => this.places.hideDrive(this));
    }

    _syncMenu() {
        this._ejectItem.label.text = this.canEject ? 'Eject' : 'Unmount';
    }

    getDragActor() {
        return new St.Icon({gicon: this._gicon, icon_size: this.icon.iconSize});
    }

    getDragActorSource() {
        return this.icon.icon;
    }
});

export const PlacesSection = GObject.registerClass({
    Signals: {
        // Its items changed (FolderSection hides its separator when empty).
        'changed': {},
    },
}, class PlacesSection extends St.BoxLayout {
    /**
     * @param {Dock} dock
     * @param {object} [params]
     * @param {Gio.VolumeMonitor} [params.volumeMonitor] - for tests
     */
    _init(dock, params = {}) {
        super._init({
            name: 'turtleDockPlaces',
            y_expand: true,
        });

        this._dock = dock;
        this._dash = dock.dash;
        this._drives = new Map(); // Gio.Mount -> PlaceItem
        this._hidden = new Set(); // root URIs of drives removed until unmounted
        this._drag = null; // {source, action} while a dock icon is dragged
        this._dragMonitor = null;
        this._folderPopup = null;

        this.trash = new TrashIcon(this);
        this._trashItem = this._addItem(this.trash, false);
        this._trashShown = true;
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
        this._settings = schema?.has_key(SHOW_TRASH_KEY)
            ? new Gio.Settings({schema_id: SCHEMA}) : null;
        this._settings?.connectObject(`changed::${SHOW_TRASH_KEY}`,
            () => this._syncTrash(true), this);
        this._syncTrash(false);
        // (Drives go once they have animated out.)
        this.connect('child-removed', () => this.emit('changed'));

        this._volumeMonitor = params.volumeMonitor ?? Gio.VolumeMonitor.get();
        this._volumeMonitor.connectObject(
            'mount-added', (_m, mount) => this.addMount(mount),
            'mount-removed', (_m, mount) => this.removeMount(mount),
            'mount-changed', (_m, mount) => this._drives.get(mount)?.child.sync(),
            this);
        for (const mount of this._volumeMonitor.get_mounts())
            this.addMount(mount, false);

        // App icons (Main.overview.beginItemDrag()).
        Main.overview.connectObject(
            'item-drag-begin', (_o, source) => this.beginDrag(source),
            'item-drag-end', (_o, source) => this.endDrag(source),
            'item-drag-cancelled', (_o, source) => this.endDrag(source),
            this);

        this.connect('destroy', () => this._onDestroy());
    }

    // For FolderPopup: closed when a menu opens.
    setFolderPopup(popup) {
        this._folderPopup = popup;
    }

    closeFolderPopup() {
        this._folderPopup?.close();
    }

    _addItem(icon, animate) {
        const item = new PlaceItem();
        item.setChild(icon);
        icon.icon.setIconSize(this._dash.iconSize);
        icon.connectObject(
            'menu-state-changed', (_icon, open) =>
                this._dash.emit('menu-state-changed', open),
            'sync-tooltip', () => item.setLabelText(icon.labelText),
            this);
        item.setLabelText(icon.labelText);
        this._dash.hookUpLabel(item, icon);
        if (this._trashItem)
            this.insert_child_below(item, this._trashItem);
        else
            this.add_child(item);
        item.show(animate);
        this._dash.queueIconSizeUpdate();
        this.emit('changed');
        return item;
    }

    // Shows or hides the trash (dock-show-trash), shrinking it away like
    // an unpinned icon.
    _syncTrash(animate) {
        const show = this._settings?.get_boolean(SHOW_TRASH_KEY) ?? true;
        if (show === this._trashShown)
            return;
        this._trashShown = show;
        const item = this._trashItem;
        item.remove_all_transitions();
        if (show) {
            item.visible = true;
            item.show(animate);
        } else {
            item.hideLabel();
            const hidden = () => {
                item.visible = false;
                this.emit('changed');
            };
            if (animate) {
                item.ease({
                    scale_x: 0,
                    scale_y: 0,
                    opacity: 0,
                    duration: Dash.DASH_ANIMATION_TIME,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: hidden,
                });
            } else {
                item.set({scale_x: 0, scale_y: 0, opacity: 0});
                hidden();
            }
        }
        console.log(`turtle-dock: trash ${show ? 'shown' : 'hidden'}`);
        this._dash.queueIconSizeUpdate();
        this.emit('changed');
    }

    get trashShown() {
        return this._trashShown;
    }

    setTrashShown(show) {
        if (this._settings)
            this._settings.set_boolean(SHOW_TRASH_KEY, show);
    }

    // Whether anything is in it (or still animating out).
    get hasItems() {
        return this.get_children().some(child => child.visible);
    }

    // The drives, then the trash (for the dash's icon size).
    getIconItems() {
        return this.get_children().filter(child => !child.animatingOut &&
            (child !== this._trashItem || this._trashShown));
    }

    // For dockDrop.js; see Dock.getDropTargets(). Drives take files like
    // folders.
    getDropTargets() {
        return this.getIconItems().map(item => ({
            ...item === this._trashItem
                ? {kind: 'trash', dragLabel: 'Move to Trash'}
                : {kind: 'folder', uri: item.child.uri},
            item,
            icon: item.child,
            rect: this._dock.itemRect(item),
        }));
    }

    getDriveIcons() {
        return [...this._drives.values()].map(item => item.child);
    }

    _shouldShow(mount) {
        if (mount.is_shadowed() || (!mount.can_eject() && !mount.can_unmount()))
            return false;
        // Network shares have no volume (or a network one).
        const volume = mount.get_volume();
        return !!volume && volume.get_identifier('class') !== 'network';
    }

    addMount(mount, animate = true) {
        if (this._drives.has(mount) || !this._shouldShow(mount))
            return;
        const icon = new DriveIcon(this, mount);
        if (this._hidden.has(icon.rootUri)) {
            icon.destroy();
            return;
        }
        console.log(`turtle-dock: drive ${icon.name} (${icon.rootUri})`);
        this._drives.set(mount, this._addItem(icon, animate));
    }

    removeMount(mount) {
        const root = mount.get_default_location().get_uri();
        this._hidden.delete(root);
        const item = this._drives.get(mount);
        if (!item)
            return;
        this._drives.delete(mount);
        if (this._drag?.source === item.child)
            this.endDrag(item.child);
        item.animateOutAndDestroy();
        this._dash.queueIconSizeUpdate();
    }

    // "Remove from Dock": until the drive is mounted again.
    hideDrive(icon) {
        this._hidden.add(icon.rootUri);
        const item = this._drives.get(icon.mount);
        if (!item)
            return;
        this._drives.delete(icon.mount);
        item.animateOutAndDestroy();
        this._dash.queueIconSizeUpdate();
    }

    /**
     * Raises the most recent Files window showing uri, or opens one.
     *
     * @param {string} uri
     */
    async openInFiles(uri) {
        // The click's time: after the D-Bus round trip there's no event.
        const time = userTime();
        try {
            const [window] = await this._findFilesWindows(uri);
            if (window) {
                console.log(`turtle-dock: raising the Files window of ${uri}`);
                this._activateWindow(window, time);
            } else {
                console.log(`turtle-dock: opening ${uri} in Files`);
                this._openFolder(uri, time);
            }
        } catch (e) {
            logError(e, `turtle-dock: could not open ${uri}`);
        }
    }

    // Tests replace these.
    _findFilesWindows(uri) {
        return findFilesWindows(uri);
    }

    _activateWindow(window, time) {
        Main.activateWindow(window, time);
    }

    _openFolder(uri, time) {
        openFolder(uri, time);
    }

    eject(mount) {
        const operation = new ShellMountOperation.ShellMountOperation(mount);
        const name = mount.get_name();
        const ejecting = mount.can_eject();
        const done = (m, res) => {
            operation.close();
            try {
                if (ejecting)
                    m.eject_with_operation_finish(res);
                else
                    m.unmount_with_operation_finish(res);
                console.log(`turtle-dock: ejected ${name}`);
            } catch (e) {
                if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) ||
                    e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED))
                    return;
                console.warn(`turtle-dock: could not eject ${name}: ${e.message}`);
                Main.notifyError(`Unable to eject “${name}”`, e.message);
            }
        };
        if (ejecting) {
            mount.eject_with_operation(Gio.MountUnmountFlags.NONE,
                operation.mountOp, null, done);
        } else {
            mount.unmount_with_operation(Gio.MountUnmountFlags.NONE,
                operation.mountOp, null, done);
        }
    }

    emptyTrash() {
        emptyTrash();
    }

    // Settings' Privacy → File History & Trash.
    openTrashSettings() {
        console.log('turtle-dock: opening the trash settings');
        this._openSettingsPage('privacy', ['usage']);
    }

    // Tests replace this.
    _openSettingsPage(page, args) {
        openSettingsPage(page, args);
    }

    // Dragging dock icons onto the trash.

    get dragging() {
        return !!this._drag;
    }

    trashActionFor(source) {
        return this._drag?.source === source ? this._drag.action : trashActionFor(source);
    }

    // A dock icon (an app, a folder or a drive) started a drag.
    beginDrag(source) {
        const action = trashActionFor(source);
        if (!action)
            return;
        if (this._drag)
            this.endDrag(this._drag.source);
        this._drag = {source, action, over: false};
        this.trash.setEject(!!action.eject);
        this._dock.hold('place-drag', true);
        this._dragMonitor = {
            dragMotion: event => {
                this._setTrashHover(this._trashItem.contains(event.targetActor));
                return DND.DragMotionResult.CONTINUE;
            },
        };
        DND.addDragMonitor(this._dragMonitor);
    }

    endDrag(source) {
        if (!this._drag || this._drag.source !== source)
            return;
        this._setTrashHover(false);
        DND.removeDragMonitor(this._dragMonitor);
        this._dragMonitor = null;
        this._drag = null;
        this.trash.setEject(false);
        this._dock.hold('place-drag', false);
    }

    _setTrashHover(over) {
        if (!this._drag || this._drag.over === over)
            return;
        this._drag.over = over;
        this._trashItem.setDragLabel(over ? this._drag.action.label : null);
    }

    dropOnTrash(source) {
        const action = this.trashActionFor(source);
        if (!action)
            return false;
        console.log(`turtle-dock: ${action.label} (dropped on the trash)`);
        // Not from inside the drop: the source may go away.
        global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            action.run();
            return GLib.SOURCE_REMOVE;
        });
        this.endDrag(source);
        return true;
    }

    _onDestroy() {
        if (this._dragMonitor)
            DND.removeDragMonitor(this._dragMonitor);
        this._dragMonitor = null;
        this._drag = null;
        this._volumeMonitor.disconnectObject(this);
        this._settings?.disconnectObject(this);
        Main.overview.disconnectObject(this);
    }
});
