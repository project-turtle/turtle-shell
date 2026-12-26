// turtle-shell: dock popups for files dragged out of apps.
//
//  - Holding a dragged file (any app's drag-and-drop) over an app icon opens
//    the app's window picker (dockApps.js). Dropping it on the icon still
//    opens it with the app (dockDrop.js).
//  - Holding it over a preview goes to that window (on its workspace,
//    unminimized, in front) and closes the picker, so it can be dropped
//    there. Near the picker's left or right end, a list too long to fit
//    scrolls.
//  - Holding it over a pinned folder or a drive opens the folder's popup
//    (dockFolders.js), to drop it there or on a folder in it. Dropping it
//    on the icon still puts it in the folder.
//  - The picker and the popup go away when the pointer leaves them and
//    their icon, and when the drag ends.
//
// They open without a grab or the focus: a grab in the shell would take the
// drag away from the windows. The shell gets no events during an app's drag
// (MetaDnd only reports Wayland drags' motion), so the pointer is polled
// while one runs.
//
// Drags that move a window along (a browser tab torn out into its own
// window) are window moves for mutter, and don't open anything.

import GLib from 'gi://GLib';

import * as Main from '../main.js';
import {userTime} from './dockPlaces.js';

const POLL_INTERVAL = 16; // ms
const OPEN_DELAY = 400; // ms on an icon before it opens
const PICK_DELAY = 400; // ms on a preview before its window comes up
const LEAVE_TIME = 250; // ms outside the popup and icon before it closes
const KEEP_MARGIN = 12; // px around the popup that keep it
const SCROLL_EDGE = 40; // px at the picker's ends that scroll it
const SCROLL_STEP = 10; // px per poll

function contains(rect, x, y, margin = 0) {
    return x >= rect.x - margin && x < rect.x + rect.width + margin &&
        y >= rect.y - margin && y < rect.y + rect.height + margin;
}

// What the pointer rests on, and since when.
class Dwell {
    constructor() {
        this.reset();
    }

    reset() {
        this._on = null;
        this._since = 0;
    }

    // Whether the pointer has been on target (null: nothing) for delay ms.
    update(target, now, delay) {
        if (target !== this._on) {
            this._on = target;
            this._since = now;
        }
        return target !== null && now - this._since >= delay;
    }
}

export class DockDragHover {
    /** @param {DockApps} dockApps */
    constructor(dockApps) {
        this._dockApps = dockApps;
        this._dock = dockApps.dock;
        this._pollId = 0;
        this._picker = null;
        this._folder = null; // the FolderPopup, while open for a drag
        this._iconDwell = new Dwell();
        this._previewDwell = new Dwell();
        this._leaveSince = 0;

        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._begin(),
            'dnd-leave', () => this._end(), this);
        global.display.connectObject('grab-op-begin', () => this._end(), this);
    }

    /** @returns {boolean} whether a file opened a picker or folder popup */
    get isOpen() {
        return !!this._picker || !!this._folder;
    }

    _begin() {
        this._end();
        // (still open after the last drag)
        const folder = this._dock.folders?.popup;
        this._folder = folder?.isOpenForDrag ? folder : null;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
        GLib.Source.set_name_by_id(this._pollId, '[gnome-shell] dockDragHover poll');
    }

    _end() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        this._iconDwell.reset();
        this._closePicker();
        // It goes by itself: the drop only reaches it after the drag's end.
        this._folder = null;
    }

    _closePicker() {
        const picker = this._picker;
        this._picker = null;
        this._previewDwell.reset();
        this._leaveSince = 0;
        if (picker?.isOpen)
            picker.close();
    }

    _closeFolder() {
        const folder = this._folder;
        this._folder = null;
        this._leaveSince = 0;
        if (folder?.isOpenForDrag)
            folder.close();
    }

    _update() {
        // Closed by something else (its last window, a workspace switch).
        if (this._picker && !this._picker.isOpen)
            this._closePicker();
        if (this._folder && !this._folder.isOpenForDrag)
            this._closeFolder();
        if (Main.overview.visible || Main.modalCount > 0) {
            this._iconDwell.reset();
            this._closePicker();
            this._closeFolder();
            return;
        }

        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        const over = this._dock.isShown && contains(this._dock.dashRect, x, y)
            ? this._dock.getDropTargets().find(({rect}) => contains(rect, x, y)) : null;

        if (this._iconDwell.update(this._opens(over), now, OPEN_DELAY)) {
            this._iconDwell.reset();
            this._open(over);
        }

        if (this._picker)
            this._updatePicker(over, x, y, now);
        else if (this._folder)
            this._updateFolder(over, x, y, now);
    }

    // What holding a file on a dock item opens (its app, or its folder's
    // uri), or null: nothing, or it is open already.
    _opens(over) {
        if (over?.kind === 'app') {
            return over.app !== this._picker?.app && this._dockApps.hasWindows(over.app)
                ? over.app : null;
        }
        if (over?.kind === 'folder') {
            // Not for a file dragged out of the popup itself: showing
            // another folder would take the dragged item away.
            const folder = this._dock.folders?.popup;
            return folder?.available && !folder.ownDrag && folder.openIcon !== over.icon
                ? over.uri : null;
        }
        return null;
    }

    _open(over) {
        this._closePicker();
        this._closeFolder();
        const folder = this._dock.folders?.popup;
        if (over.kind === 'app') {
            // One opened by a click, or that the file is dragged out of,
            // makes room (the drag goes on).
            folder?.close();
            this._picker = this._dockApps.openPicker(over.icon, {forDrag: true});
        } else {
            folder.open(over.icon, {forDrag: true});
            this._folder = folder;
        }
    }

    // Whether the pointer has been off a popup (at rect; null: not on
    // screen yet) and its icon for long enough to close it.
    _left(rect, onIcon, x, y, now) {
        // The popup, down to the dock.
        const keep = rect &&
            {...rect, height: Math.max(rect.height, this._dock.dashRect.y - rect.y)};
        if (onIcon || (keep && contains(keep, x, y, KEEP_MARGIN))) {
            this._leaveSince = 0;
            return false;
        }
        this._leaveSince ||= now;
        return now - this._leaveSince >= LEAVE_TIME;
    }

    _updatePicker(over, x, y, now) {
        const picker = this._picker;
        const onIcon = over?.app === picker.app;
        // The drop target under the pointer (dockDrop.js) shows the icon's
        // name, which would cover the picker.
        if (onIcon)
            over.item.hideLabel();

        const {rect} = picker;
        const item = contains(rect, x, y) ? picker.itemAt(x, y) : null;
        picker.setDropItem(item);
        if (this._previewDwell.update(item, now, PICK_DELAY)) {
            picker.activateWindow(item.metaWindow, userTime()); // closes it
            this._closePicker();
            return;
        }

        if (contains(rect, x, y)) {
            if (x < rect.x + SCROLL_EDGE)
                picker.scrollBy(-SCROLL_STEP);
            else if (x >= rect.x + rect.width - SCROLL_EDGE)
                picker.scrollBy(SCROLL_STEP);
        }

        if (this._left(rect, onIcon, x, y, now))
            this._closePicker();
    }

    _updateFolder(over, x, y, now) {
        const onIcon = over?.icon === this._folder.openIcon;
        if (onIcon)
            over.item.hideLabel();
        if (this._left(this._folder.rect, onIcon, x, y, now))
            this._closeFolder();
    }

    destroy() {
        this._end();
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
    }
}
