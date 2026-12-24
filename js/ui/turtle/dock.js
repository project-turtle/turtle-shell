// turtle-shell: a native dock (Dash to Dock style, "intellihide").
//
// Proof of concept. Design notes:
//  - Reuses the stock Dash widget (favorites + running apps, DND, app menus,
//    running-dot indicators) instead of copying dash-to-dock's code.
//  - The dock is a full-width, non-reactive strip along the bottom of the
//    primary monitor. Only the Dash's pill (DockDash) takes the pointer.
//  - It reserves no screen space (no strut): maximized windows use the full
//    height. On the desktop it slides away while a window overlaps it, and
//    comes back when the pointer pushes against the bottom edge
//    (PressureBarrier, like the hot corner) and while it is hovered. Where
//    another monitor is below, the pointer crosses there instead (no
//    barrier), and the dock doesn't slide onto that monitor.
//    In 'dodge-active' (dock-hide-mode) only the focused window (or the
//    window a focused dialog belongs to) pushes it away.
//  - Over a fullscreen window it is slid away (and hidden), and only the
//    edge push brings it back; then it keeps mutter compositing while shown
//    (_syncFullscreen()).
//  - Dodging windows, fullscreen and the overview follow workspace switches
//    of the primary monitor and the overview 1:1 (switchProgress.js): mid
//    swipe the dock is part-way between where the two workspaces want it,
//    and it slides in as the overview opens. Other changes ease over
//    dock-slide-duration (0: at once).
//  - It is always shown in the overview and replaces the overview's own
//    dash, which is hidden. ControlsManagerLayout keeps the dock's height
//    free (see overviewControls.js). Its "Show Apps" button drives the
//    overview's hidden one, so the overview's state machine is untouched.
//  - It lists every running app, wherever its windows are, with a dot per
//    window (up to 4), dimmed for windows not on screen (on other
//    workspaces of their monitors, or minimized); the focused app is
//    tinted, and clicking an app with several windows opens its window
//    picker (dockApps.js; dock-click-action picks when).
//    Windows minimize into their app's icon and unminimize out of it.
//  - Icons grow in and shrink out as apps are pinned, open or close, and the
//    dock's width follows (Dash animates outside the overview here). The
//    icons there at startup don't animate.
//  - Scrolling over it switches the primary monitor's workspace, like
//    scrolling over the workspace indicator (dock-scroll-workspaces).
//  - Right-clicking an app opens Turtle's app menu (appMenu.js).
//  - Its size (dock-icon-size) scales the whole dock, padding, corners and
//    spacing too (_syncSizeClass()). Too full for its size, the icons
//    shrink to fit and the dock looks like a dock made for their size,
//    whatever dock-icon-size is (Dash._fitStyle()).
//  - Right-clicking Show Apps, a separator or the background opens the
//    dock menu, and dragging a separator resizes the dock (dockMenu.js).
//    dock-show-apps-button hides Show Apps.
//  - Pinned folders (dockFolders.js) sit in a section after Show Apps,
//    followed by mounted drives and the trash (dockPlaces.js).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Dash from '../dash.js';
import * as Layout from '../layout.js';
import * as Main from '../main.js';
import {DockAppMenu} from './appMenu.js';
import * as Blur from './blur.js';
import * as DockApps from './dockApps.js';
import * as DockMenu from './dockMenu.js';
import * as SwitchProgress from './switchProgress.js';

const TURTLE_SCHEMA = 'org.gnome.shell.turtle';

// Limits the dock's height relative to the monitor height. Dash picks the
// largest icon size that fits.
const DOCK_MAX_HEIGHT_RATIO = 0.1;

const DEFAULT_SLIDE_DURATION = 200; // ms
const HIDE_DELAY = 500; // ms after the pointer leaves the dock
const REVEAL_TIMEOUT = 1500; // ms a revealed dock waits for the pointer

const PRESSURE_THRESHOLDS = {
    instant: 0,
    sensitive: 40,
    standard: 100,
    extra: 180,
};
const PRESSURE_TIMEOUT = 1000; // ms
const DEFAULT_ICON_SIZE = 48;
// The smallest .turtle-dock-size-N, for a full dock (below the smallest
// dock-icon-size, DockMenu.MIN_ICON_SIZE).
const MIN_STYLE_SIZE = 16;

// Windows the dock gets out of the way of.
const DODGE_WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.UTILITY,
    Meta.WindowType.SPLASHSCREEN,
];

// The dock's Dash. It spans the monitor's width (to center the pill and
// give it room to grow), but only the pill, down to the screen's edge,
// takes the pointer: hovering, clicking or dropping beside it reaches the
// windows below and doesn't keep the dock up. (The pick context's mode is
// hidden from JS, so drags get the pill only too.)
const DockDash = GObject.registerClass(
class DockDash extends Dash.Dash {
    vfunc_pick(context) {
        if (this.reactive) {
            const pill = this._background.get_allocation_box();
            this.pick_box(context, new Clutter.ActorBox({
                x1: pill.x1,
                y1: pill.y1,
                x2: pill.x2,
                y2: this.height,
            }));
        }
        // Overriding pick() means picking the children ourselves.
        for (const child of this)
            child.pick(context);
    }
});

export const Dock = GObject.registerClass(
class Dock extends St.Bin {
    _init() {
        super._init({
            name: 'turtleDock',
            style_class: 'turtle-dock',
            reactive: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
        });

        this.dash = new DockDash();
        this.dash.animateOutsideOverview = true;
        // Right-clicking an app: Turtle's app menu (appMenu.js).
        this.dash.appMenuClass = DockAppMenu;
        this.dash.add_style_class_name('turtle-dock-dash');
        this.dash.set({reactive: true, track_hover: true});
        this.set_child(this.dash);
        // Blurred behind, with the shadow and border from the settings.
        Blur.track(this.dash._background, Blur.Group.DOCK, {shadow: 'dock'});

        // Fullscreen hides it here (_updateVisibility), following switches.
        Main.layoutManager.addChrome(this, {affectsStruts: false});
        // addChrome() stacks us at the top of the chrome, above the screen
        // shield. Sit just below it, like the overview, so the lock screen
        // covers the dock.
        Main.layoutManager.uiGroup.set_child_below_sibling(this,
            Main.layoutManager.screenShieldGroup);

        this._shown = true;
        this._hiddenTo = 0; // how far slid away (0..1), set or easing to
        this._fullscreen = 0; // how much the primary shows a fullscreen window (0..1)
        this._coversMonitor = 0; // how much a window covers the full primary monitor (direct scanout)
        this._unredirectDisabled = false;
        this._revealed = false;
        this._pushed = false; // revealed by the edge push until away again
        this._menuOpen = false;
        this._dragging = false;
        this._externalDrag = false; // files dragged over us (dockDrop.js)
        this._fileDrag = false; // a drag is in progress anywhere (dockDrop.js)
        this._ignoredWindows = new Set();
        this._holds = new Set(); // reasons to stay shown (hold())
        this._hideTimeoutId = 0;

        this._hideMode = 'dodge-windows';
        this._slideDuration = DEFAULT_SLIDE_DURATION;
        this._sensitivity = 'standard';
        this._pressureThreshold = PRESSURE_THRESHOLDS.standard;
        this._iconSize = DEFAULT_ICON_SIZE;
        this._clickAction = 'show-previews';
        this._scrollWorkspaces = true;
        this._sizeClass = null;
        // Styled for the size its icons fit at (see _syncSizeClass()).
        this.dash.setStyleForSize(size => this._syncSizeClass(size));
        this._settings = null;
        this._setupSettings();
        // Scrolling over it switches workspaces, as over the workspace
        // indicator (dock-scroll-workspaces).
        this.dash.connect('scroll-event', (_actor, event) => this._scrollWorkspaces
            ? Main.wm.handleWorkspaceScroll(event)
            : Clutter.EVENT_PROPAGATE);

        this._pressureBarrier = null;
        this._barriers = [];
        this._edgeTriggers = [];
        this._rebuildPressureBarrier();
        // Slid away, it stays off a monitor below.
        Layout.clipSlideToMonitor(this, () => Main.layoutManager.primaryMonitor);

        this._setupOverviewIntegration();
        this._setupIntellihide();
        // Running dots, the focused app's tint and the window picker.
        this.apps = new DockApps.DockApps(this);
        // The dock menu (right click) and resizing by the separators.
        this.menu = new DockMenu.DockMenu(this);

        // Height changes are notified during allocation; repositioning then
        // would queue a relayout mid-layout, so defer it to before redraw.
        this.connect('notify::height', () => this._queueUpdatePosition());
        this.connect('destroy', () => this._onDestroy());
        Main.layoutManager.connectObject('monitors-changed',
            () => this._updateGeometry(), this);
        Main.sessionMode.connectObject('updated',
            () => this._sync(), this);

        this._updateGeometry();
        this._sync();
    }

    // Height the overview keeps free at the bottom of the primary monitor.
    get reservedHeight() {
        return this.dash.visible ? this.height : 0;
    }

    // turtle-shell: API for dockDrop.js.

    // Whether the dock is shown (or sliding in), rather than slid away.
    get isShown() {
        return this._shown;
    }

    // Current edge-push pressure threshold in px (from dock-pressure-sensitivity).
    get pressureThreshold() {
        return this._pressureThreshold;
    }

    // What clicking a running app does (dock-click-action, see dockApps.js).
    get clickAction() {
        return this._clickAction;
    }

    _setupSettings() {
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(TURTLE_SCHEMA, true);
        if (!schema)
            return;
        this._settings = new Gio.Settings({schema_id: TURTLE_SCHEMA});
        if (schema.has_key('dock-hide-mode')) {
            this._hideMode = this._settings.get_string('dock-hide-mode');
            this._settings.connectObject('changed::dock-hide-mode', () => {
                this._hideMode = this._settings.get_string('dock-hide-mode');
                if (this._hideMode === 'overview-only') {
                    this._revealed = false;
                    this._pushed = false;
                    this._removeHideTimeout();
                }
                this._updateBarrier();
                this._updateVisibility();
            }, this);
        }
        if (schema.has_key('dock-pressure-sensitivity')) {
            const readSensitivity = () => {
                const mode = this._settings.get_string('dock-pressure-sensitivity');
                if (Object.hasOwn(PRESSURE_THRESHOLDS, mode))
                    return mode;
                return 'standard';
            };
            this._sensitivity = readSensitivity();
            this._pressureThreshold = PRESSURE_THRESHOLDS[this._sensitivity];
            this._settings.connectObject('changed::dock-pressure-sensitivity', () => {
                this._sensitivity = readSensitivity();
                this._pressureThreshold = PRESSURE_THRESHOLDS[this._sensitivity];
                this._rebuildPressureBarrier();
            }, this);
        }
        if (schema.has_key('dock-slide-duration')) {
            const read = () => {
                this._slideDuration = this._settings.get_int('dock-slide-duration');
            };
            read();
            this._settings.connectObject('changed::dock-slide-duration', read, this);
        }
        if (schema.has_key('dock-click-action')) {
            const read = () => {
                this._clickAction = this._settings.get_string('dock-click-action');
            };
            read();
            this._settings.connectObject('changed::dock-click-action', read, this);
        }
        if (schema.has_key('dock-scroll-workspaces')) {
            const read = () => {
                this._scrollWorkspaces = this._settings.get_boolean('dock-scroll-workspaces');
            };
            read();
            this._settings.connectObject('changed::dock-scroll-workspaces', read, this);
        }
        if (schema.has_key('dock-show-apps-button')) {
            const read = () => this.dash.setShowAppsVisible(
                this._settings.get_boolean('dock-show-apps-button'));
            read();
            this._settings.connectObject('changed::dock-show-apps-button', read, this);
        }
        if (schema.has_key('dock-icon-size')) {
            this._iconSize = this._settings.get_int('dock-icon-size');
            this._settings.connectObject('changed::dock-icon-size', () => {
                this._iconSize = this._settings.get_int('dock-icon-size');
                this._updateGeometry();
            }, this);
        }
    }

    _rebuildPressureBarrier() {
        this._removeBarriers();
        this._pressureBarrier?.destroy();
        this._pressureBarrier = new Layout.PressureBarrier(
            this._pressureThreshold, PRESSURE_TIMEOUT, Shell.ActionMode.NORMAL);
        this._pressureBarrier.connect('trigger', () => this._reveal());
        this._updateBarrier();
    }

    // Where the dash sits when the dock is shown, in stage coordinates.
    get dashRect() {
        return this._getDashRect();
    }

    // How far below its resting place an actor in the dock is drawn while
    // the dock slides (labels go above where it will rest).
    slideOffset(actor) {
        return this.contains(actor) ? this.translation_y : 0;
    }

    // An item's stage rect as if the dock were shown.
    itemRect(item) {
        const [x, y] = item.get_transformed_position();
        const [width, height] = item.get_transformed_size();
        return {x, y: y - this.translation_y, width, height};
    }

    // The dash's app icons, with stage rects as if the dock were shown.
    getAppItems() {
        const items = [];
        for (const item of this.dash._box.get_children()) {
            const app = item.child?._delegate?.app;
            if (!app || item.animatingOut || !item.visible)
                continue;
            items.push({app, item, icon: item.child, rect: this.itemRect(item)});
        }
        return items;
    }

    // Everything files can be dropped on: app icons ({kind: 'app', app}),
    // then pinned folders ({kind: 'folder', uri}), the pin slot
    // ({kind: 'pin'}), drives ({kind: 'folder', uri}) and the trash
    // ({kind: 'trash', dragLabel}), each with item, icon and rect.
    getDropTargets() {
        return [
            ...this.getAppItems().map(target => ({kind: 'app', ...target})),
            ...this.folders?.getDropTargets() ?? [],
        ];
    }

    // The pinned folders section (dockFolders.js).
    useFolders(folders) {
        this.folders = folders;
        folders.connectObject('destroy', () => {
            if (this.folders === folders)
                this.folders = null;
        }, this);
        this.dash.setTrailingSection(folders);
    }

    // Keeps the dock shown while a reason (any string) holds.
    hold(reason, active) {
        if (this._holds.has(reason) === active)
            return;
        if (active) {
            this._holds.add(reason);
            this._removeHideTimeout();
            this._updateVisibility();
        } else {
            this._holds.delete(reason);
            this._scheduleHide(HIDE_DELAY);
        }
    }

    // Keeps the dock shown while files are dragged over it.
    setExternalDrag(active) {
        if (this._externalDrag === active)
            return;
        this._externalDrag = active;
        if (active) {
            this._removeHideTimeout();
            this._updateVisibility();
        } else {
            this._scheduleHide(HIDE_DELAY);
        }
    }

    // Keeps the dock shown for a whole drag, so it is there to drop on
    // even when a window covers it.
    setFileDrag(active) {
        if (this._fileDrag === active)
            return;
        this._fileDrag = active;
        if (active) {
            this._removeHideTimeout();
            this._updateVisibility();
        } else {
            this._scheduleHide(HIDE_DELAY);
        }
    }

    // Reveals the dock as if the pointer pushed against the bottom edge.
    revealForDrag() {
        if (!this._shown)
            this._reveal();
    }

    // Whether an icon asking for attention may bounce into view
    // (dockApps.js): not over a fullscreen window, where the dock stays
    // away.
    get canBounce() {
        return this.dash.visible && this._fullscreen === 0;
    }

    // Dims the dots of windows not on screen (see the header). While a
    // monitor switches workspaces, its windows' dots follow the switch 1:1
    // (switchProgress.js), dimming and lighting with it.
    useVirtualWorkspaces(vws) {
        this.apps.useVirtualWorkspaces(vws);
        vws.connectObject(
            'changed', () => this._queueUpdateDots(),
            'progress', (_vws, monitor) => {
                this.dash.refreshRunningStyle();
                if (monitor === Main.layoutManager.primaryIndex)
                    this._updateVisibility();
            }, this);
    }

    // Windows intellihide never dodges (dockDrop.js's helper window).
    ignoreWindow(window) {
        this._ignoredWindows.add(window);
        window.connect('unmanaged', () => this._ignoredWindows.delete(window));
    }

    _setupOverviewIntegration() {
        // The overview's own dash is a hidden stand-in (overviewControls.js)
        // whose Show Apps button holds the overview's state.
        const overviewDash = Main.overview.dash;
        overviewDash.hide();

        const overviewButton = overviewDash.showAppsButton;
        const dockButton = this.dash.showAppsButton;

        // Mirror the overview state into the dock button...
        overviewButton.connectObject('notify::checked',
            () => (dockButton.checked = overviewButton.checked), this);

        // ...and translate user clicks on the dock button into overview
        // actions. St.Button only notifies 'checked' when it changes, so the
        // two buttons can't ping-pong.
        dockButton.connectObject('clicked', () => {
            // turtle-shell: with Spotlight, Show Apps opens it.
            if (Main.spotlight) {
                dockButton.checked = overviewButton.checked;
                Main.spotlight.open({atPointer: true, mode: 'apps'});
                return;
            }
            if (!dockButton.checked)
                Main.overview.hide();
            else if (Main.overview.visible)
                overviewButton.checked = true;
            else
                Main.overview.showApps();
        }, this);

        // Slides in and out with the overview's progress.
        SwitchProgress.overviewAdjustment()?.connectObject('notify::value',
            () => this._updateVisibility(), this);
        Main.overview.connectObject(
            'showing', () => this._updateVisibility(),
            'hidden', () => this._updateVisibility(),
            'item-drag-begin', () => {
                this._dragging = true;
                this._updateVisibility();
            },
            'item-drag-end', () => this._endDrag(),
            'item-drag-cancelled', () => this._endDrag(),
            this);
    }

    _setupIntellihide() {
        this.dash.connect('notify::hover', () => {
            if (this.dash.hover) {
                this._revealed = true;
                this._removeHideTimeout();
                this._updateVisibility();
            } else {
                this._scheduleHide(HIDE_DELAY);
            }
        });
        this.dash.connect('menu-state-changed', (dash, opened) => {
            this._menuOpen = opened;
            if (opened)
                this._updateVisibility();
            else
                this._scheduleHide(HIDE_DELAY);
        });

        const queue = () => this._queueUpdateVisibility();
        // The pill grows and shrinks with the apps on it.
        this.dash._background.connect('notify::width', queue);
        global.display.connectObject(
            'window-created', (display, window) => this._trackWindow(window),
            'restacked', queue,
            'notify::focus-window', queue,
            'in-fullscreen-changed', queue,
            'workareas-changed', queue,
            this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', queue, this);
        global.get_window_actors().forEach(a => this._trackWindow(a.meta_window));
    }

    _trackWindow(window) {
        const queue = () => this._queueUpdateVisibility();
        const queuePrimary = () => {
            if (window.get_monitor() === Main.layoutManager.primaryIndex)
                queue();
        };
        // Whether a window is on screen changes the app's dot.
        const queueAll = () => {
            queue();
            this._queueUpdateDots();
        };
        window.connectObject(
            'position-changed', queuePrimary,
            'size-changed', queuePrimary,
            'shown', queueAll,
            'workspace-changed', queueAll,
            'notify::minimized', () => {
                // Before mutter's (un)minimize effect: into the icon.
                this.apps?.updateIconGeometry(window);
                queueAll();
            },
            'notify::skip-taskbar', queueAll,
            'unmanaged', () => {
                window.disconnectObject(this);
                queueAll();
            },
            this);
        queueAll();
    }

    _queueUpdateDots() {
        if (this._updateDotsId)
            return;

        const laters = global.compositor.get_laters();
        this._updateDotsId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            delete this._updateDotsId;
            this.dash.refreshRunningStyle();
            return false;
        });
    }

    _endDrag() {
        this._dragging = false;
        this._scheduleHide(HIDE_DELAY);
    }

    _reveal() {
        if (this._hideMode === 'overview-only')
            return;
        this._revealed = true;
        this._pushed = true;
        this._updateVisibility();
        // If the pointer never reaches the dash, hide again.
        this._scheduleHide(REVEAL_TIMEOUT);
    }

    _scheduleHide(delay) {
        this._removeHideTimeout();
        this._hideTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hideTimeoutId = 0;
            if (!this.dash.hover)
                this._revealed = false;
            this._updateVisibility();
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeHideTimeout() {
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = 0;
        }
    }

    // Where the dash sits when the dock is shown, in stage coordinates.
    _getDashRect() {
        const box = this.dash.get_allocation_box();
        return {
            x: this.x + box.x1,
            y: this.y + box.y1,
            width: box.get_width(),
            height: box.get_height(),
        };
    }

    // The pill (the dash's background) when the dock is shown, down to the
    // screen's edge, in stage coordinates. The dash itself spans the
    // monitor's width.
    _getPillRect() {
        const dash = this._getDashRect();
        const box = this.dash._background.get_allocation_box();
        return {
            x: dash.x + box.x1,
            y: dash.y + box.y1,
            width: box.get_width(),
            height: dash.height - box.y1,
        };
    }

    // The windows 'dodge-active' dodges: the focused one and the windows
    // it is a dialog of.
    _activeWindows() {
        const windows = new Set();
        for (let w = global.display.focus_window; w && !windows.has(w); w = w.get_transient_for())
            windows.add(w);
        return windows;
    }

    // Whether a window covers the dock's pill on the primary monitor's
    // (index) workspace ws (in 'dodge-active', the focused window only).
    _windowOverlapsDash(index, ws, windows = global.display.list_all_windows()) {
        const dash = this._getPillRect();
        if (dash.width <= 0 || dash.height <= 0)
            return false;

        const active = this._hideMode === 'dodge-active' ? this._activeWindows() : null;
        return windows.some(window => {
            if (active?.has(window) === false ||
                this._ignoredWindows.has(window) ||
                window.is_override_redirect() ||
                !window.showing_on_its_workspace() ||
                !SwitchProgress.isWindowOn(window, index, ws) ||
                !DODGE_WINDOW_TYPES.includes(window.get_window_type()))
                return false;

            const f = window.get_frame_rect();
            return f.x < dash.x + dash.width && dash.x < f.x + f.width &&
                f.y < dash.y + dash.height && dash.y < f.y + f.height;
        });
    }

    // Whether any window covers the entire primary monitor (including a
    // maximized window when the top bar releases its strut), making mutter
    // eligible for direct scanout.
    _windowCoversMonitor(index, ws, windows = global.display.list_all_windows()) {
        const mon = Main.layoutManager.monitors[index];
        if (!mon)
            return false;

        return windows.some(window => {
            if (this._ignoredWindows.has(window) ||
                window.is_override_redirect() ||
                !window.showing_on_its_workspace() ||
                !SwitchProgress.isWindowOn(window, index, ws) ||
                !DODGE_WINDOW_TYPES.includes(window.get_window_type()))
                return false;

            const f = window.get_frame_rect();
            return f.x <= mon.x && f.y <= mon.y &&
                f.x + f.width >= mon.x + mon.width &&
                f.y + f.height >= mon.y + mon.height;
        });
    }

    _queueUpdateVisibility() {
        if (this._updateVisibilityId)
            return;

        const laters = global.compositor.get_laters();
        this._updateVisibilityId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            delete this._updateVisibilityId;
            this._updateVisibility();
            return false;
        });
    }

    // Slides the dock for the primary monitor's workspace (mixed while a
    // switch runs on it) and the overview's progress: away for a fullscreen
    // window, and for windows covering it unless something keeps it shown.
    // While a switch or the overview moves it follows directly; at rest
    // changes ease.
    _updateVisibility() {
        const index = Main.layoutManager.primaryIndex;
        if (index < 0)
            return;
        // A fullscreen window pushes it away: there only the edge push and
        // what follows from it (hover after a push, the menu, a drag from
        // the dock, a folder popup, files dragged onto it) keep it. A
        // pointer resting where the dock was, or a drag elsewhere in the
        // fullscreen app, doesn't.
        const used = this._menuOpen || this._dragging ||
            this._externalDrag || this._holds.size > 0;
        const lingering = this._revealed || this.dash.hover;
        const kept = used || (lingering && this._pushed);
        const keptOnDesktop = used || lingering || this._fileDrag;
        const fullscreenOn = ws => Main.sessionMode.hasWindows &&
            SwitchProgress.fullscreenOn(index, ws);
        const desktop = 1 - SwitchProgress.overviewProgress();
        const windows = desktop > 0 ? global.display.list_all_windows() : [];
        this._fullscreen = desktop * SwitchProgress.blend(index,
            ws => fullscreenOn(ws) ? 1 : 0);
        this._coversMonitor = desktop * SwitchProgress.blend(index,
            ws => (fullscreenOn(ws) || this._windowCoversMonitor(index, ws, windows)) ? 1 : 0);
        const hidden = desktop * SwitchProgress.blend(index, ws => {
            if (this._hideMode === 'overview-only')
                return 1;
            if (fullscreenOn(ws))
                return kept ? 0 : 1;
            if (keptOnDesktop)
                return 0;
            if (this._hideMode === 'always-hide')
                return 1;
            return this._windowOverlapsDash(index, ws, windows) ? 1 : 0;
        });
        // Shown before it slides in: unmapped actors don't animate.
        if (hidden < 1 && !this.visible)
            this.visible = true;
        this._setHidden(hidden, !SwitchProgress.driven(index));
        this._syncFullscreen();
    }

    // Slid away on a fullscreen window's workspace, the dock is hidden
    // outright, so it takes no input. Shown or sliding over any window that
    // covers the full monitor (fullscreen OR a maximized window when the top
    // bar hides and releases its strut), it keeps mutter compositing: mutter
    // scans a monitor-filling window out directly, skipping the stage, so the
    // dock wouldn't be drawn (or would flicker during animations and vanish at
    // rest). Mutter only allows this for all monitors at once (and VRR with
    // it), so only while shown or sliding.
    _syncFullscreen() {
        let inhibit = false;
        if (!this._destroyed) {
            const sliding = !!this.get_transition('translation-y');
            const visible = (this._fullscreen < 1 && this._hideMode !== 'overview-only') ||
                this._shown || sliding;
            if (this.visible !== visible)
                this.visible = visible;
            inhibit = (this._fullscreen > 0 || this._coversMonitor > 0) &&
                (this._shown || sliding);
            // Away again: hover needs a new push over a fullscreen window.
            if (!this._shown && !sliding)
                this._pushed = false;
            this._syncEdgeTriggers();
        }
        if (inhibit === this._unredirectDisabled)
            return;
        this._unredirectDisabled = inhibit;
        if (inhibit)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    // Slides the dock down by value (0..1) of its height.
    _setHidden(value, ease) {
        this._shown = value < 1;
        const target = value * this.height;
        if (ease && this._slideDuration > 0 && St.Settings.get().enable_animations) {
            if (value === this._hiddenTo)
                return;
            this._hiddenTo = value;
            this.ease({
                translation_y: target,
                duration: this._slideDuration,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: finished => {
                    // Translation doesn't notify allocation; refresh the
                    // X11 input region ourselves.
                    Main.layoutManager._queueUpdateRegions();
                    // When replaced, whoever replaced it syncs.
                    if (finished)
                        this._syncFullscreen();
                },
            });
            return;
        }
        this._hiddenTo = value;
        this.remove_transition('translation-y');
        if (this.translation_y !== target) {
            this.translation_y = target;
            Main.layoutManager._queueUpdateRegions();
        }
    }

    _updateGeometry() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const maxHeight = Math.min(
            Math.round(monitor.height * 0.2),
            Math.max(
                Math.round(monitor.height * DOCK_MAX_HEIGHT_RATIO),
                Math.round((this._iconSize + 48) * scaleFactor)
            )
        );
        this.width = monitor.width;
        this.dash.setMaxSize(monitor.width, maxHeight);
        this.dash.setMaxIconSize(this._iconSize);
        this._updatePosition();
        this._updateBarrier();
    }

    // The whole dock scales with its icon size: padding, radii and spacing
    // come from .turtle-dock-size-N (_turtle-dock.scss), N the icon size
    // setting, or when the dock is too full for that, the largest smaller
    // size whose padding and spacing leave room for icons that big
    // (picked by the dash, Dash._fitStyle()), down to 16.
    _syncSizeClass(size) {
        size = Math.max(MIN_STYLE_SIZE, Math.min(DockMenu.MAX_ICON_SIZE,
            Math.round(size / 2) * 2));
        const name = `turtle-dock-size-${size}`;
        if (name === this._sizeClass)
            return;
        if (this._sizeClass)
            this.dash.remove_style_class_name(this._sizeClass);
        this.dash.add_style_class_name(name);
        this._sizeClass = name;
    }

    // The dash's size style class (tests).
    get sizeClass() {
        return this._sizeClass;
    }

    _removeBarriers() {
        for (const barrier of this._barriers) {
            this._pressureBarrier.removeBarrier(barrier);
            barrier.destroy();
        }
        this._barriers = [];
        for (const trigger of this._edgeTriggers) {
            Main.layoutManager.removeChrome(trigger);
            trigger.destroy();
        }
        this._edgeTriggers = [];
    }

    _syncEdgeTriggers() {
        const active = !this._shown &&
            this._hideMode !== 'overview-only' &&
            this._sensitivity === 'instant' &&
            Main.sessionMode.hasOverview;
        for (const trigger of this._edgeTriggers)
            trigger.visible = active;
    }

    _updateBarrier() {
        this._removeBarriers();

        if (this._hideMode === 'overview-only')
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        // Along the bottom edge, blocking downward motion (as dash-to-dock),
        // but not where another monitor is below: the pointer goes there.
        this._barriers = Main.layoutManager.createEdgeBarriers(monitor,
            Meta.Side.BOTTOM, monitor.x, monitor.x + monitor.width);
        this._barriers.forEach(b => this._pressureBarrier.addBarrier(b));

        // Touch ('instant') mode: also catch a pointer resting on or gently
        // reaching the bottom pixel with zero push force.
        if (this._sensitivity === 'instant') {
            const spans = Main.layoutManager.getFreeEdgeSpans(monitor, Meta.Side.BOTTOM);
            const y = monitor.y + monitor.height - 1;
            for (const [x1, x2] of spans) {
                if (x2 <= x1)
                    continue;
                const trigger = new St.Widget({
                    name: 'turtleDockEdgeTrigger',
                    reactive: true,
                    x: x1,
                    y,
                    width: x2 - x1,
                    height: 1,
                });
                const onEdge = (_actor, event) => {
                    if (!(Main.actionMode & Shell.ActionMode.NORMAL))
                        return Clutter.EVENT_PROPAGATE;
                    const buttons = Clutter.ModifierType.BUTTON1_MASK |
                        Clutter.ModifierType.BUTTON2_MASK |
                        Clutter.ModifierType.BUTTON3_MASK;
                    if (event.get_state() & buttons)
                        return Clutter.EVENT_PROPAGATE;
                    if (!this._shown)
                        this._reveal();
                    return Clutter.EVENT_PROPAGATE;
                };
                trigger.connect('enter-event', onEdge);
                trigger.connect('motion-event', onEdge);
                Main.layoutManager.addChrome(trigger, {
                    affectsStruts: false,
                    trackFullscreen: false,
                });
                Main.layoutManager.uiGroup.set_child_below_sibling(trigger,
                    Main.layoutManager.screenShieldGroup);
                this._edgeTriggers.push(trigger);
            }
            this._syncEdgeTriggers();
        }
    }

    _queueUpdatePosition() {
        if (this._updatePositionId)
            return;

        const laters = global.compositor.get_laters();
        this._updatePositionId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            delete this._updatePositionId;
            this._updatePosition();
            return false;
        });
    }

    _updatePosition() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        this.set_position(monitor.x, monitor.y + monitor.height - this.height);
        if (!this.get_transition('translation-y'))
            this.translation_y = this._hiddenTo * this.height;

        // The overview reserves our height.
        Main.overview.dash.get_parent()?.queue_relayout();
        this._queueUpdateVisibility();
    }

    _sync() {
        // Session modes without an overview (lock screen, GDM greeter,
        // initial setup) don't get a dock. Toggle the Dash rather than the
        // dock itself: _updateVisibility() owns the dock's visibility.
        this.dash.visible = Main.sessionMode.hasOverview;
        Main.overview.dash.get_parent()?.queue_relayout();
    }

    _onDestroy() {
        this._destroyed = true;
        this.menu?.destroy();
        this.menu = null;
        this._syncFullscreen();
        SwitchProgress.overviewAdjustment()?.disconnectObject(this);
        const laters = global.compositor.get_laters();
        if (this._updatePositionId)
            laters.remove(this._updatePositionId);
        if (this._updateVisibilityId)
            laters.remove(this._updateVisibilityId);
        if (this._updateDotsId)
            laters.remove(this._updateDotsId);
        delete this._updatePositionId;
        delete this._updateVisibilityId;
        delete this._updateDotsId;
        this._removeHideTimeout();

        this._settings?.disconnectObject(this);
        this._settings = null;
        global.get_window_actors().forEach(a => a.meta_window.disconnectObject(this));
        this._removeBarriers();
        this._pressureBarrier.destroy();
    }
});
