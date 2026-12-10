// turtle-shell: folders pinned to the dock, and their popups.
//
//  - The pinned folders are a section after Show Apps (Dash
//    setTrailingSection()): a separator and one icon per folder, sized like
//    the app icons. The list is the dock-folders key of
//    org.gnome.shell.turtle (default: Downloads).
//  - Click: a popup grid of the folder's files, newest first. Middle click:
//    a new Files window of the folder. Right click: "Open in Files" (raises
//    a Files window showing it, or opens one) and "Remove from Dock". Drag an icon along the section to reorder, or onto
//    the trash to unpin it.
//  - Mounted drives and the trash follow the folders (dockPlaces.js).
//  - Pinning: while folders from an app are dragged over the dock, a pin
//    slot appears at the end; dropping them there pins them (dockDrop.js).
//    Files dropped on a folder icon are copied or moved into it.
//  - The popup is a GTK window of the dock helper (see
//    data/turtle-dock-drop-helper.js), so its files are real drag sources
//    and it is a real drop target. Like the drop window it is adopted into
//    the chrome (a holder above the dock) and inhibit_mapped() while closed.
//    It takes the keyboard focus while open, and closes on Escape, on a
//    click outside (on shell chrome, or on a window: the focus moves away
//    and the button is released) and when the overview opens. A press in
//    another window that starts a drag keeps it open, so files can be
//    dragged into it from Files; after a drop into it, it gets the focus
//    back, after a drop elsewhere it closes.
//    It grows out of its icon as it opens and shrinks back into it as it
//    closes, like macOS stacks.
//    Without the helper, a click opens the folder in Files instead.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Dash from '../dash.js';
import * as DND from '../dnd.js';
import * as IconGrid from '../iconGrid.js';
import * as Main from '../main.js';
import * as PopupMenu from '../popupMenu.js';
import * as Blur from './blur.js';
import {launchUri, openFolder, PlacesSection} from './dockPlaces.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY = 'dock-folders';

const POPUP_GAP = 8; // px between the dash and the popup
const POPUP_MARGIN = 8; // px from the monitor edges
// The popup grows out of its icon and shrinks back into it (like macOS
// stacks): scaled about the icon's center, from the icon's size.
const POPUP_OPEN_TIME = 280; // ms
const POPUP_OPEN_FADE_TIME = 100; // ms
const POPUP_CLOSE_TIME = 180; // ms
const POPUP_RESIZE_TIMEOUT = 300; // ms to wait for the popup's new size
// The border radius of the helper's .turtle-popup-frame (the popup window).
const POPUP_CORNER_RADIUS = 24; // px
const PIN_SLOT_HIDE_DELAY = 400; // ms after folders stop being dragged over
const SUPPRESS_CLICK_TIME = 1000; // ms; see suppressClick()
const PRESS_POLL_INTERVAL = 50; // ms; see _onFocusLost()
const DROP_WAIT_TIME = 600; // ms after a drag for the popup's drop to arrive

/**
 * @returns {boolean} whether the settings schema is installed
 */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
}

/**
 * @param {string} entry - a dock-folders entry
 * @returns {string|null} its URI
 */
export function resolveEntry(entry) {
    const match = /^xdg:([A-Z_]+)$/.exec(entry);
    if (!match)
        return entry;
    const directory = GLib.UserDirectory[`DIRECTORY_${match[1]}`];
    const path = directory !== undefined ? GLib.get_user_special_dir(directory) : null;
    return path ? Gio.File.new_for_path(path).get_uri() : null;
}

const FolderIcon = GObject.registerClass({
    Signals: {
        'menu-state-changed': {param_types: [GObject.TYPE_BOOLEAN]},
        'sync-tooltip': {},
    },
}, class FolderIcon extends St.Button {
    _init(section, entry, uri) {
        super._init({
            style_class: 'turtle-dock-folder',
            track_hover: true,
            can_focus: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE,
        });
        this._delegate = this;

        this.section = section;
        this.entry = entry;
        this.uri = uri;
        this.file = Gio.File.new_for_uri(uri);
        this.name = this.file.get_basename();
        this._gicon = new Gio.ThemedIcon({name: 'folder'});

        this.icon = new IconGrid.BaseIcon(this.name, {
            setSizeManually: true,
            showLabel: false,
            createIcon: size => new St.Icon({gicon: this._gicon, icon_size: size}),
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

        // No timeout threshold: that tells drags from swipes in the app
        // grid; the dock doesn't scroll.
        this._draggable = DND.makeDraggable(this);
        this._draggable.connect('drag-begin', () => section.onIconDragBegin(this));
        this._draggable.connect('drag-cancelled', () => section.onIconDragCancelled(this));
        this._draggable.connect('drag-end', () => section.onIconDragEnd(this));

        this._cancellable = new Gio.Cancellable();
        this.connect('destroy', () => this._cancellable.cancel());
        this._queryInfo();
    }

    _queryInfo() {
        this.file.query_info_async('standard::display-name,standard::icon',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable,
            (file, res) => {
                let info;
                try {
                    info = file.query_info_finish(res);
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    // Gone (or unmounted): keep it, dimmed.
                    this.missing = true;
                    this.opacity = 128;
                    this.emit('sync-tooltip');
                    return;
                }
                this.missing = false;
                this.opacity = 255;
                this.name = info.get_display_name();
                this._gicon = info.get_icon() ?? this._gicon;
                this.icon._createIconTexture(this.icon.iconSize);
                this.emit('sync-tooltip');
            });
    }

    get labelText() {
        return this.missing ? `${this.name} (not found)` : this.name;
    }

    // Dropped on the trash: unpinned.
    get trashAction() {
        return {label: 'Remove from Dock', run: () => this.section.unpin(this)};
    }

    vfunc_clicked(button) {
        if (button === Clutter.BUTTON_MIDDLE)
            this.section.openInNewWindow(this);
        else
            this.section.activate(this);
    }

    popupMenu() {
        this.section.closePopup();
        if (!this._menu) {
            this._menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.BOTTOM);
            this._menu.addAction('Open in Files', () => this.section.places.openInFiles(this.uri));
            this._menu.addAction('Remove from Dock', () => this.section.unpin(this));
            this._menu.connect('open-state-changed', (menu, open) => {
                this.set_hover(open || this.hover);
                this.emit('menu-state-changed', open);
                this.emit('sync-tooltip');
            });
            Main.uiGroup.add_child(this._menu.actor);
            this._menuManager.addMenu(this._menu);
            this.connect('destroy', () => this._menu.destroy());
        }
        this._menu.open(true);
        return Clutter.EVENT_STOP;
    }

    shouldShowTooltip() {
        return this.hover && !this._menu?.isOpen && !this.section.popupOpenFor(this);
    }

    getDragActor() {
        return new St.Icon({gicon: this._gicon, icon_size: this.icon.iconSize});
    }

    getDragActorSource() {
        return this.icon.icon;
    }

    handleDragOver(source, actor, x, y, time) {
        return this.section.handleDragOver(source, actor, x, y, time);
    }

    acceptDrop(source, actor, x, y, time) {
        return this.section.acceptDrop(source, actor, x, y, time);
    }
});

// Where dragged folders can be dropped to pin them.
const PinSlot = GObject.registerClass(
class PinSlot extends Dash.DashItemContainer {
    _init(iconSize) {
        super._init();
        const button = new St.Button({
            style_class: 'turtle-dock-folder turtle-dock-pin-slot',
            reactive: false,
        });
        button._delegate = button;
        button.icon = new IconGrid.BaseIcon('', {
            setSizeManually: true,
            showLabel: false,
            createIcon: size => new St.Icon({
                icon_name: 'folder-new-symbolic',
                icon_size: Math.round(size * 0.6),
                width: size,
                height: size,
            }),
        });
        button.icon.setIconSize(iconSize);
        button.child = button.icon;
        this.setChild(button);
        this.setLabelText('Pin to Dock');
    }
});

export const FolderSection = GObject.registerClass(
class FolderSection extends St.BoxLayout {
    /**
     * @param {Dock} dock
     */
    _init(dock) {
        super._init({
            name: 'turtleDockFolders',
            y_expand: true,
            reactive: true,
        });
        this._delegate = this;

        this._dock = dock;
        this._dash = dock.dash;
        this._items = new Map(); // entry -> FolderItem (DashItemContainer)
        this._pinSlot = null;
        this._pinSlotHideId = 0;
        this._dragHasFolders = false;
        this._drag = null;
        this._popup = null;

        this._separator = new St.Widget({
            style_class: 'dash-separator',
            y_align: Clutter.ActorAlign.CENTER,
            height: this._dash.iconSize,
        });
        this.add_child(this._separator);
        this._dash.connectObject('icon-size-changed', () => {
            this._separator.height = this._dash.iconSize;
        }, this);

        // Drives and the trash, after the folders.
        this.places = new PlacesSection(dock);
        this.add_child(this.places);

        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._settings.connectObject(`changed::${KEY}`, () => this._sync(), this);
        this.connect('destroy', () => this._onDestroy());
        this._sync();
    }

    // The FolderPopup that shows folder contents (null: open in Files).
    setPopup(popup) {
        this._popup = popup;
        this.places.setFolderPopup(popup);
    }

    _entries() {
        return this._settings.get_strv(KEY);
    }

    _sync() {
        const entries = this._entries();
        const animate = this._shownInitially;

        for (const [entry, item] of this._items) {
            if (!entries.includes(entry)) {
                this._items.delete(entry);
                if (this._popup?.openIcon === item.child)
                    this._popup.close();
                item.animateOutAndDestroy();
            }
        }

        let index = 1; // after the separator
        for (const entry of entries) {
            let item = this._items.get(entry);
            if (!item) {
                const uri = resolveEntry(entry);
                if (!uri || [...this._items.values()].some(i => i.child.uri === uri))
                    continue;
                item = new Dash.DashItemContainer();
                item.setChild(new FolderIcon(this, entry, uri));
                item.child.icon.setIconSize(this._dash.iconSize);
                item.child.connectObject(
                    'menu-state-changed', (_icon, open) =>
                        this._dash.emit('menu-state-changed', open),
                    'sync-tooltip', () => item.setLabelText(item.child.labelText),
                    this);
                item.setLabelText(item.child.labelText);
                this._dash.hookUpLabel(item, item.child);
                this._items.set(entry, item);
                this.insert_child_at_index(item, index);
                item.show(animate);
            }
            this.set_child_at_index(item, index);
            index++;
        }
        this._shownInitially = true;
        this._syncVisibility();
        this._dash.queueIconSizeUpdate();
    }

    _syncVisibility() {
        // The trash is always there.
        this.visible = true;
    }

    // Folder icons in their order on screen.
    getFolderItems() {
        const items = new Set(this._items.values());
        return this.get_children().filter(child => items.has(child) && !child.animatingOut);
    }

    // The folder icons (not the pin slot), then the drives and the trash
    // (for the dash's icon size).
    getIconItems() {
        return [...this.getFolderItems(), ...this.places.getIconItems()];
    }

    // For dockDrop.js; see Dock.getDropTargets().
    getDropTargets() {
        if (!this.visible || !this._dash.visible)
            return [];
        const targets = this.getFolderItems().map(item => ({
            kind: 'folder',
            uri: item.child.uri,
            item,
            icon: item.child,
            rect: this._dock.itemRect(item),
        }));
        if (this._pinSlot && !this._pinSlot.animatingOut) {
            targets.push({
                kind: 'pin',
                item: this._pinSlot,
                icon: this._pinSlot.child,
                rect: this._dock.itemRect(this._pinSlot),
            });
        }
        targets.push(...this.places.getDropTargets());
        return targets;
    }

    // Shows the pin slot while folders from an app are dragged over the dock.
    setDragHasFolders(hasFolders) {
        if (hasFolders) {
            if (this._pinSlotHideId) {
                GLib.source_remove(this._pinSlotHideId);
                this._pinSlotHideId = 0;
            }
            if (!this._pinSlot) {
                this._pinSlot = new PinSlot(this._dash.iconSize);
                this.insert_child_below(this._pinSlot, this.places);
                this._syncVisibility();
                this._pinSlot.show(true);
            }
        } else if (this._pinSlot && !this._pinSlotHideId) {
            this._pinSlotHideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                PIN_SLOT_HIDE_DELAY, () => {
                    this._pinSlotHideId = 0;
                    this._removePinSlot();
                    return GLib.SOURCE_REMOVE;
                });
        }
    }

    _removePinSlot() {
        const slot = this._pinSlot;
        if (!slot)
            return;
        this._pinSlot = null;
        slot.animateOutAndDestroy();
        slot.connect('destroy', () => this._syncVisibility());
    }

    /**
     * Pins folders at the end (those already pinned are skipped).
     *
     * @param {string[]} uris
     */
    pin(uris) {
        const entries = this._entries();
        const pinned = new Set(entries.map(resolveEntry));
        for (const uri of uris) {
            if (!pinned.has(uri)) {
                entries.push(uri);
                pinned.add(uri);
            }
        }
        this._settings.set_strv(KEY, entries);
        this._removePinSlot();
    }

    unpin(icon) {
        this._settings.set_strv(KEY, this._entries().filter(e => e !== icon.entry));
    }

    activate(icon) {
        const suppress = this._suppressClick;
        this._suppressClick = null;
        if (suppress?.icon === icon &&
            GLib.get_monotonic_time() - suppress.time < SUPPRESS_CLICK_TIME * 1000)
            return; // the press of this click closed the icon's popup
        if (this._popup?.available)
            this._popup.toggle(icon);
        else
            this.places.openInFiles(icon.uri);
    }

    closePopup() {
        this._popup?.close();
    }

    // Middle click: a new Files window of the folder.
    openInNewWindow(icon) {
        this.closePopup();
        console.log(`turtle-dock-folders: opening ${icon.uri} in a new window`);
        this._openFolder(icon.uri);
    }

    // Tests replace this.
    _openFolder(uri) {
        openFolder(uri);
    }

    popupOpenFor(icon) {
        return this._popup?.openIcon === icon;
    }

    // A press outside the popup closed it; ignore the click it ends in if
    // it was on the icon that opened it.
    suppressClick(icon) {
        this._suppressClick = {icon, time: GLib.get_monotonic_time()};
    }

    // Reordering by dragging icons along the section.

    onIconDragBegin(icon) {
        this.closePopup();
        const item = icon.get_parent();
        this._drag = {icon, item, index: this.get_children().indexOf(item)};
        item.opacity = 0; // the gap moves with the pointer
        this._dock.hold('folder-drag', true);
        this.places.beginDrag(icon);
    }

    onIconDragCancelled(icon) {
        if (this._drag?.icon !== icon)
            return;
        this.set_child_at_index(this._drag.item, this._drag.index);
        this._endIconDrag();
    }

    onIconDragEnd(icon) {
        if (this._drag?.icon === icon)
            this._endIconDrag();
    }

    _endIconDrag() {
        this.places.endDrag(this._drag.icon);
        if (this._drag.item.get_stage())
            this._drag.item.opacity = 255;
        this._drag = null;
        this._dock.hold('folder-drag', false);
    }

    handleDragOver(source, _actor, x, _y, _time) {
        if (!this._drag || source !== this._drag.icon)
            return DND.DragMotionResult.NO_DROP;

        // The gap goes before the first other icon whose middle is right of
        // the pointer. (x is relative to the actor below; use the stage.)
        const [stageX] = global.get_pointer();
        const others = this.getFolderItems().filter(item => item !== this._drag.item);
        let index = others.findIndex(item => {
            const [itemX] = item.get_transformed_position();
            const [itemWidth] = item.get_transformed_size();
            return stageX < itemX + itemWidth / 2;
        });
        if (index < 0)
            index = others.length;
        // +1: after the separator.
        if (this.get_children().indexOf(this._drag.item) !== index + 1)
            this.set_child_at_index(this._drag.item, index + 1);
        return DND.DragMotionResult.MOVE_DROP;
    }

    acceptDrop(source, _actor, _x, _y, _time) {
        if (!this._drag || source !== this._drag.icon)
            return false;
        const order = this.getFolderItems().map(item => item.child.entry);
        const entries = this._entries();
        this._settings.set_strv(KEY, [
            ...order.filter(e => entries.includes(e)),
            ...entries.filter(e => !order.includes(e)),
        ]);
        return true;
    }

    _onDestroy() {
        if (this._pinSlotHideId)
            GLib.source_remove(this._pinSlotHideId);
        this._pinSlotHideId = 0;
        this._settings.disconnectObject(this);
        this._popup?.destroy();
        this._popup = null;
    }
});

// The folder popup: the dock helper's popup window, placed above the icon
// that opened it.
export class FolderPopup {
    /**
     * @param {Dock} dock
     * @param {FolderSection} section
     * @param {DockDrop} dockDrop
     */
    constructor(dock, section, dockDrop) {
        this._dock = dock;
        this._section = section;
        this._dockDrop = dockDrop;
        this._window = null;
        this._shadow = null; // draws the popup window's shadow
        this._ready = false;
        this.openIcon = null;
        this._shown = false;
        // Set by _place() (see POPUP_OPEN_TIME).
        this._pivot = new Graphene.Point({x: 0.5, y: 1});
        this._iconScale = 1;
        this._resizeTimeoutId = 0;
        this._prevFocus = null;
        this._overviewHiddenTag = {};
        this._resizeTag = {};
        this._growTag = {};
        this._pressWatchId = 0;
        this._dropWaitId = 0;
        this._outsideDrag = false; // a drag from another window, popup open
        this._ownDrag = false; // a drag out of the popup
        this._droppedInto = false;

        this._dnd = global.backend.get_dnd();
        this._dndIds = [
            this._dnd.connect('dnd-enter', () => this._onDragBegin()),
            this._dnd.connect('dnd-leave', () => this._onDragEnd()),
        ];

        this._holder = new Clutter.Actor({name: 'turtleDockPopupHolder', visible: false});
        Main.layoutManager.uiGroup.insert_child_above(this._holder, dockDrop.holder);

        dockDrop.connectObject(
            'popup-window', (_d, window) => this._adopt(window),
            'helper-ready', () => this._initHelper(),
            'helper-message', (_d, message) => this._onMessage(message),
            this);
        if (dockDrop.ready)
            this._initHelper();
        // The popup's background follows the blur settings (blur.js).
        Blur.getManager()?.connectObject('changed', () => this._sendStyle(), this);

        Main.overview.connectObject('showing', () => this.close(), this);
        Main.sessionMode.connectObject('updated', () => {
            if (Main.sessionMode.isLocked)
                this.close();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(), this);
        global.workspace_manager.connectObject('active-workspace-changed',
            () => this.close(), this);
    }

    /** @returns {boolean} whether the popup can be shown */
    get available() {
        return this._ready && !!this._window;
    }

    /** @returns {Meta.Window|null} the popup window, once adopted */
    get window() {
        return this._window;
    }

    /** @returns {boolean} whether the popup is on screen (or opening) */
    get isOpen() {
        return !!this.openIcon;
    }

    // Per-monitor workspaces switch without real workspace switches.
    useVirtualWorkspaces(vws) {
        let actives = '';
        const snapshot = () => Main.layoutManager.monitors.map((_m, i) => vws.getActive(i)).join();
        actives = snapshot();
        vws.connectObject('changed', () => {
            const now = snapshot();
            if (now !== actives)
                this.close();
            actives = now;
        }, this);
    }

    _initHelper() {
        this._dockDrop.send({popupInit: true});
        this._sendStyle();
    }

    // With blur, the popup looks like the other popups: translucent, with
    // their border (its window gets the blur behind and the shadow,
    // _adopt()).
    _sendStyle() {
        const blur = Blur.getManager();
        if (blur)
            this._dockDrop.send({popupStyle: blur.surfaceCss()});
    }

    _adopt(window) {
        if (this._window) {
            console.warn('turtle-dock-folders: a second popup window; ignoring it');
            return;
        }
        // As the drop window: never focused on its own, never listed, on
        // every workspace, above the dock.
        window._turtleUnmanaged = true;
        window.set_type(Meta.WindowType.UTILITY);
        window.hide_from_window_list();
        window.stick();
        this._dock.ignoreWindow(window);

        const actor = window.get_compositor_private();
        actor.get_parent()?.remove_child(actor);
        this._holder.add_child(actor);
        this._holder.hide();
        // Blur behind it, rounded like its frame (the helper's
        // .turtle-popup-frame, which fills the window). Its shadow is drawn
        // by an actor behind it that follows it: drawn by the window actor
        // itself, the shell never went idle (turtleSession hung).
        const shadow = new Clutter.Actor({name: 'turtleDockPopupShadow'});
        shadow.add_constraint(new Clutter.BindConstraint({
            source: actor,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        for (const prop of ['visible', 'opacity', 'pivot-point', 'scale-x', 'scale-y'])
            actor.bind_property(prop, shadow, prop, GObject.BindingFlags.SYNC_CREATE);
        this._holder.insert_child_below(shadow, actor);
        this._shadow = shadow;
        Blur.track(actor, Blur.Group.POPUPS, {
            cornerRadius: POPUP_CORNER_RADIUS,
            shadowActor: shadow,
        });
        actor.connectObject('notify::visible', () => this._syncHolder(), this);

        this._window = window;
        this._ready = false;
        this._inhibited = false;
        window.connectObject(
            'shown', () => {
                if (this._ready)
                    return;
                // Only now is it in mutter's stack (raising it earlier fails
                // an assertion in meta_window_set_stack_position_no_sync).
                window.make_above();
                // Mapped once (it has a buffer); hidden until opened. Not
                // from inside 'shown': mutter would show it after that.
                this._ready = true;
                global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    if (this._window === window && !this._shown)
                        this._setInhibited(true);
                    this._syncHolder();
                    return GLib.SOURCE_REMOVE;
                });
                console.log('turtle-dock-folders: popup ready');
            },
            'unmanaged', () => {
                window.disconnectObject(this);
                if (this._window !== window)
                    return;
                this._shadow?.destroy();
                this._shadow = null;
                this.close(false);
                this._window = null;
                this._ready = false;
            },
            this);
    }

    _syncHolder() {
        if (!this._window)
            return;
        const {uiGroup} = Main.layoutManager;
        if (this._holder.get_previous_sibling() !== this._dockDrop.holder)
            uiGroup.set_child_above_sibling(this._holder, this._dockDrop.holder);
        // While hidden, keep the holder hidden until mutter has hidden the
        // window too, so an invisible popup never takes clicks.
        const actor = this._window.get_compositor_private();
        this._holder.visible = this._ready && (this._shown || !actor?.visible);
    }

    toggle(icon) {
        if (this.openIcon === icon)
            this.close();
        else
            this.open(icon);
    }

    open(icon) {
        if (!this.available)
            return;
        if (Main.overview.visible) {
            // The overview's modal grab would keep clicks from the popup.
            Main.overview.connectObject('hidden', () => {
                Main.overview.disconnectObject(this._overviewHiddenTag);
                this.open(icon);
            }, this._overviewHiddenTag);
            Main.overview.hide();
            return;
        }
        if (this.openIcon)
            this.close(false);

        this.openIcon = icon;
        icon.get_parent()?.hideLabel?.();
        icon.set_hover(true);
        this._dock.hold('folder-popup', true);

        const monitor = Main.layoutManager.primaryMonitor;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(
            Main.layoutManager.primaryIndex);
        const dash = this._dock.dashRect;
        this._dockDrop.send({
            popup: {
                uri: icon.uri,
                name: icon.name,
                maxWidth: monitor.width - 2 * POPUP_MARGIN,
                maxHeight: dash.y - POPUP_GAP - (workArea.y + POPUP_MARGIN),
            },
        });

        this._capturedEventId = global.stage.connect('captured-event',
            (_stage, event) => this._onCapturedEvent(event));
    }

    _onMessage(message) {
        switch (message.event) {
        case 'popup-size':
            if (this.openIcon && message.uri === this.openIcon.uri)
                this._place(message.width, message.height);
            break;
        case 'popup-open':
            console.log(`turtle-dock-folders: opening ${message.uri}`);
            this.close();
            this._launchUri(message.uri);
            break;
        case 'popup-close':
            if (message.reason === 'focus')
                this._onFocusLost();
            else
                this.close();
            break;
        case 'popup-drop':
            this._droppedInto = true;
            break;
        }
    }

    // Another window took the focus. A click closes the popup on release; a
    // drag keeps it open (files may be dragged into it).
    _onFocusLost() {
        // GTK deactivates the popup during its own drags.
        if (!this._shown || this._outsideDrag || this._ownDrag)
            return;
        const pressed = () => {
            const [, , mods] = global.get_pointer();
            return (mods & Clutter.ModifierType.BUTTON1_MASK) !== 0;
        };
        if (!pressed()) {
            this.close();
            return;
        }
        this._stopPressWatch();
        this._pressWatchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            PRESS_POLL_INTERVAL, () => {
                if (this._outsideDrag || !this._shown) {
                    this._pressWatchId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                if (pressed())
                    return GLib.SOURCE_CONTINUE;
                this._pressWatchId = 0;
                this.close();
                return GLib.SOURCE_REMOVE;
            });
    }

    _stopPressWatch() {
        if (this._pressWatchId) {
            GLib.source_remove(this._pressWatchId);
            this._pressWatchId = 0;
        }
    }

    _onDragBegin() {
        if (!this._shown)
            return;
        if (this._window?.has_focus()) {
            this._ownDrag = true;
            return;
        }
        this._stopPressWatch();
        this._stopDropWait();
        this._outsideDrag = true;
        this._droppedInto = false;
    }

    _onDragEnd() {
        if (this._ownDrag) {
            // Dragged out of the popup: it stays open, with the focus.
            this._ownDrag = false;
            if (this._shown)
                this._window.focus(global.get_current_time());
            return;
        }
        if (!this._outsideDrag)
            return;
        // The drop reaches the helper after dnd-leave.
        this._stopDropWait();
        this._dropWaitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DROP_WAIT_TIME, () => {
            this._dropWaitId = 0;
            this._outsideDrag = false;
            if (!this._shown)
                return GLib.SOURCE_REMOVE;
            if (this._droppedInto)
                this._window.focus(global.get_current_time());
            else
                this.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopDropWait() {
        if (this._dropWaitId) {
            GLib.source_remove(this._dropWaitId);
            this._dropWaitId = 0;
        }
    }

    // Tests replace this.
    _launchUri(uri) {
        launchUri(uri);
    }

    _place(width, height) {
        const icon = this.openIcon;
        const monitor = Main.layoutManager.primaryMonitor;
        const dash = this._dock.dashRect;
        const iconRect = this._dock.itemRect(icon);
        const iconCenter = iconRect.x + iconRect.width / 2;
        const x = Math.round(Math.clamp(iconCenter - width / 2,
            monitor.x + POPUP_MARGIN,
            monitor.x + monitor.width - POPUP_MARGIN - width));
        const y = Math.round(dash.y - POPUP_GAP - height);

        const window = this._window;
        window.move_resize_frame(false, x, y, width, height);
        // The icon's center, relative to the popup, and its size there.
        this._pivot = new Graphene.Point({
            x: (iconCenter - x) / width,
            y: (iconRect.y + iconRect.height / 2 - y) / height,
        });
        this._iconScale = Math.min(1, iconRect.width / width, iconRect.height / height);

        // Show it once the client drew the new size (or soon anyway).
        const matches = () => {
            const frame = window.get_frame_rect();
            return frame.width === width && frame.height === height;
        };
        if (matches()) {
            this._show();
            return;
        }
        window.connectObject('size-changed', () => {
            if (matches())
                this._show();
        }, this._resizeTag);
        this._resizeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            POPUP_RESIZE_TIMEOUT, () => {
                this._resizeTimeoutId = 0;
                this._show();
                return GLib.SOURCE_REMOVE;
            });
    }

    // inhibit_mapped() hides the popup window while closed; the calls
    // must pair up (a popup reopened while closing was never hidden).
    _setInhibited(inhibited) {
        if (!this._window || this._inhibited === inhibited)
            return;
        this._inhibited = inhibited;
        if (inhibited)
            this._window.inhibit_mapped();
        else
            this._window.uninhibit_mapped();
    }

    _stopWaitingForSize() {
        this._window?.disconnectObject(this._resizeTag);
        if (this._resizeTimeoutId) {
            GLib.source_remove(this._resizeTimeoutId);
            this._resizeTimeoutId = 0;
        }
    }

    _show() {
        this._stopWaitingForSize();
        if (!this.openIcon || this._shown || !this._window)
            return;
        this._shown = true;

        const window = this._window;
        const actor = window.get_compositor_private();
        actor.remove_all_transitions();
        actor.set({
            pivot_point: this._pivot,
            opacity: 0,
            scale_x: this._iconScale,
            scale_y: this._iconScale,
        });
        // (Still mapped if it was reopened while closing.)
        this._setInhibited(false);
        this._syncHolder();
        // Mutter maps it on its next showing pass, and unmapped actors
        // don't animate.
        const grow = () => {
            actor.ease({
                scale_x: 1,
                scale_y: 1,
                duration: POPUP_OPEN_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            actor.ease({
                opacity: 255,
                duration: POPUP_OPEN_FADE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        };
        actor.disconnectObject(this._growTag);
        if (actor.mapped) {
            grow();
        } else {
            actor.connectObject('notify::mapped', () => {
                if (!actor.mapped)
                    return;
                actor.disconnectObject(this._growTag);
                if (this._shown)
                    grow();
            }, this._growTag);
        }

        const focus = global.display.focus_window;
        this._prevFocus = focus !== window ? focus : null;
        window.focus(global.get_current_time());
        console.log(`turtle-dock-folders: popup shown for ${this.openIcon.uri}`);
    }

    /**
     * @param {boolean} [animate]
     */
    close(animate = true) {
        if (!this.openIcon)
            return;
        const icon = this.openIcon;
        this.openIcon = null;
        icon.set_hover(icon.hover);
        this._stopWaitingForSize();
        this._stopPressWatch();
        this._stopDropWait();
        this._outsideDrag = false;
        this._ownDrag = false;
        Main.overview.disconnectObject(this._overviewHiddenTag);
        if (this._capturedEventId) {
            global.stage.disconnect(this._capturedEventId);
            this._capturedEventId = 0;
        }
        this._dock.hold('folder-popup', false);
        this._dockDrop.send({popupClosed: true});

        const window = this._window;
        const wasShown = this._shown;
        this._shown = false;
        if (!window || !wasShown)
            return;

        // Give the focus back, unless a click already moved it.
        const time = global.get_current_time();
        const prev = this._prevFocus;
        this._prevFocus = null;
        if (global.display.focus_window === window) {
            if (prev?.get_compositor_private() && prev.showing_on_its_workspace())
                prev.focus(time);
            else
                global.display.focus_default_window(time);
        }

        const actor = window.get_compositor_private();
        actor.disconnectObject(this._growTag);
        const hide = () => {
            // Reopened meanwhile.
            if (this._shown)
                return;
            actor.remove_all_transitions();
            this._setInhibited(true);
            actor.set({opacity: 255, scale_x: 1, scale_y: 1});
            this._syncHolder();
        };
        if (!animate) {
            actor.remove_all_transitions();
            hide();
            return;
        }
        actor.pivot_point = this._pivot;
        actor.ease({
            opacity: 0,
            duration: POPUP_CLOSE_TIME,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
        });
        actor.ease({
            scale_x: this._iconScale,
            scale_y: this._iconScale,
            duration: POPUP_CLOSE_TIME,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: hide,
        });
    }

    _onCapturedEvent(event) {
        const type = event.type();
        if (type !== Clutter.EventType.BUTTON_PRESS &&
            type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        const frame = this._window?.get_frame_rect();
        if (this._shown && frame &&
            x >= frame.x && x < frame.x + frame.width &&
            y >= frame.y && y < frame.y + frame.height)
            return Clutter.EVENT_PROPAGATE;

        const icon = this.openIcon;
        const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        if (icon && target && icon.contains(target))
            this._section.suppressClick(icon);
        this.close();
        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        this.close(false);
        this._dndIds.forEach(id => this._dnd.disconnect(id));
        this._dockDrop.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.virtualWorkspaces?.disconnectObject(this);
        const window = this._window;
        this._window = null;
        if (window) {
            window.disconnectObject(this);
            const actor = window.get_compositor_private();
            if (actor?.get_parent() === this._holder) {
                this._holder.remove_child(actor);
                global.window_group.add_child(actor);
            }
        }
        this._holder.destroy();
    }
}
