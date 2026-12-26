// turtle-shell: the window picker for files dragged out of apps.
//
//  - Holding a dragged file (any app's drag-and-drop) over a dock icon opens
//    the app's window picker (dockApps.js). Dropping it on the icon still
//    opens it with the app (dockDrop.js).
//  - Holding it over a preview goes to that window (on its workspace,
//    unminimized, in front) and closes the picker, so it can be dropped
//    there. Near the picker's left or right end, a list too long to fit
//    scrolls.
//  - The picker goes away when the pointer leaves it and the icon, and when
//    the drag ends.
//
// The picker opens without a menu's grab: a grab in the shell would take
// the drag away from the windows. The shell gets no events during an app's
// drag (MetaDnd only reports Wayland drags' motion), so the pointer is
// polled while one runs.
//
// Drags that move a window along (a browser tab torn out into its own
// window) are window moves for mutter, and don't open it.

import GLib from 'gi://GLib';

import * as Main from '../main.js';
import {userTime} from './dockPlaces.js';

const POLL_INTERVAL = 16; // ms
const OPEN_DELAY = 400; // ms on an icon before its picker opens
const PICK_DELAY = 400; // ms on a preview before its window comes up
const LEAVE_TIME = 250; // ms outside the picker and icon before it closes
const KEEP_MARGIN = 12; // px around the picker that keep it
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

export class DockDragPicker {
    /** @param {DockApps} dockApps */
    constructor(dockApps) {
        this._dockApps = dockApps;
        this._dock = dockApps.dock;
        this._pollId = 0;
        this._picker = null;
        this._iconDwell = new Dwell();
        this._previewDwell = new Dwell();
        this._leaveSince = 0;

        global.backend.get_dnd().connectObject(
            'dnd-enter', () => this._begin(),
            'dnd-leave', () => this._end(), this);
        global.display.connectObject('grab-op-begin', () => this._end(), this);
    }

    _begin() {
        this._end();
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
        GLib.Source.set_name_by_id(this._pollId, '[gnome-shell] dockDragPicker poll');
    }

    _end() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        this._iconDwell.reset();
        this._closePicker();
    }

    _closePicker() {
        const picker = this._picker;
        this._picker = null;
        this._previewDwell.reset();
        this._leaveSince = 0;
        if (picker?.isOpen)
            picker.close();
    }

    _update() {
        if (this._picker && !this._picker.isOpen)
            this._closePicker(); // its last window or the overview closed it
        if (Main.overview.visible || Main.modalCount > 0) {
            this._iconDwell.reset();
            this._closePicker();
            return;
        }

        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        const over = this._dock.isShown && contains(this._dock.dashRect, x, y)
            ? this._dock.getAppItems().find(({rect}) => contains(rect, x, y)) : null;

        const app = over && over.app !== this._picker?.app &&
            this._dockApps.hasWindows(over.app) ? over.app : null;
        if (this._iconDwell.update(app, now, OPEN_DELAY)) {
            this._closePicker();
            this._picker = this._dockApps.openPicker(over.icon, {forDrag: true});
            this._iconDwell.reset();
        }

        if (this._picker)
            this._updatePicker(over, x, y, now);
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

        // The picker, down to the dock, and its icon.
        const keep = {...rect, height: Math.max(rect.height, this._dock.dashRect.y - rect.y)};
        if (onIcon || contains(keep, x, y, KEEP_MARGIN))
            this._leaveSince = 0;
        else if (!this._leaveSince)
            this._leaveSince = now;
        else if (now - this._leaveSince >= LEAVE_TIME)
            this._closePicker();
    }

    destroy() {
        this._end();
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
    }
}
