// turtle-shell: Spotlight, a search box with three views:
//
//  - Search (Super+Space, or typing in the overview): apps, system commands
//    (lock, log out, power off...), Turtle Shell commands, Settings pages
//    and the other two views (spotlightItems.js), as a list with each
//    item's keyboard shortcut, if it has one, on its right (its description
//    is a tooltip). Empty, it shows nothing. Math or a unit conversion
//    ("1+3", "300F to C") puts its answer first (spotlightCalc.js; off with
//    the spotlight-calculator key): Enter copies it, its menu copies the
//    equation or opens it in GNOME Calculator.
//  - Apps (Super+A, the dock's Show Apps button, a 3-finger swipe down on
//    the desktop, followed 1:1 by overview.js): a grid of the apps, all of
//    them (by name) while the search is empty, in a wider panel below the
//    search box, with category filters (a click on one filters, another
//    click on it shows all apps again). Unsearched and unfiltered, a row of
//    the apps launched most recently (recentApps.js; not those pinned to
//    the dock unless spotlight-recent-dock-apps is on; none with
//    spotlight-recent-apps off) comes first, above a line: an app can be
//    in both.
//  - Clipboard (Super+V): the clipboard history (clipboardHistory.js),
//    pinned items first (text without an icon, images as thumbnails).
//    Choosing an item makes it the clipboard's content (for the user to
//    paste). Its ⋯ button (shown on hover) or a right click pins, unpins or
//    deletes it; the ⋯ next to the search box pauses or resumes the
//    history, clears it, or opens its settings.
//
// In Apps and Clipboard the search box's icon is the view's, and its
// placeholder is the view's title ("Applications", "Clipboard").
//
// "a " or "v " typed at the start of a search switches to Apps or Clipboard,
// and Backspace in their empty search box goes back to Search. Each key
// shows its view, or closes Spotlight when it already shows it.
//
// Results are computed whole on each keystroke (everything searched is in
// memory) and shown at once, capped to the best ones: no result arrives
// later and moves the others. Up/Down/Tab (and Left/Right in the grid)
// choose a result (only the keyboard selects, in the accent color; the
// pointer only highlights, in a neutral one), Enter opens it (Ctrl+Enter
// opens a new window of an app), a click opens the one clicked. The first
// result is chosen as results show, except in the Apps view while its
// search is empty. Apps can be dragged out: onto the dock to pin them, or onto a
// workspace (the overview, the strip under the workspace indicator or a
// pill, or the desktop of a monitor) to open them there. Escape, a click
// outside or a 3-finger swipe up (followed 1:1) closes it; a swipe down
// on another monitor moves it there (_swipeBegin()). It fades in
// sliding down as it opens (and back up as it closes); in Apps and Clipboard
// the results grow out below the search box meanwhile, rather than the whole
// thing scaling.
//
// From the keyboard it shows on the monitor of the focused window; from the
// swipe or the dock, on the monitor with the pointer. Its search box sits a
// fifth of the way down, or higher on short monitors so that ~5.5 rows of
// apps fit below it (_layout()). The results scroll past ~5.5 rows (the
// list) or ~7.5 (the grid), or sooner when the monitor ends; scrollbars
// show only while scrolling or under the pointer.
//
// Right-clicking an app (list or grid), or Menu / Shift+F10 on the chosen
// one, opens its menu: Pin to Dock / Unpin from Dock, Set Shortcut… (and
// Remove Shortcut), Show Desktop File, Open in Software (appMenu.js).
// Commands with a keyboard shortcut (Log Out, Lock Screen...) get Set
// Shortcut… too. Set Shortcut… turns the box into a shortcut recorder:
// the next key combination becomes the shortcut (shortcuts.js; an app's
// is its Open launcher, launchers.js, and its row shows its Open
// launcher's shortcut, else its New Window one), Backspace removes it,
// Escape cancels;
// one already used elsewhere is named, and Enter replaces it. Shell and
// window manager shortcuts are off while it records.
//
// On in the turtle session mode ("spotlight": true) and in tests with
// TURTLE_SPOTLIGHT=1. Needs the org.gnome.shell.turtle schema for its
// keybindings; keyboard layouts then switch with Ctrl+Super+Space
// (status/keyboard.js) and the notification list opens with Super+N.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from '../appFavorites.js';
import * as DND from '../dnd.js';
import * as Main from '../main.js';
import * as ParentalControlsManager from '../../misc/parentalControlsManager.js';
import * as PopupMenu from '../popupMenu.js';
import * as ShellEntry from '../shellEntry.js';
import * as Util from '../../misc/util.js';
import * as SwipeTracker from '../swipeTracker.js';
import {ensureActorVisibleInScrollView} from '../../misc/animationUtils.js';
import {desktopFilePath, hasSoftware, openInSoftware, showDesktopFile} from './appMenu.js';
import * as Blur from './blur.js';
import * as Calc from './spotlightCalc.js';
import * as ClipboardHistory from './clipboardHistory.js';
import * as DockApps from './dockApps.js';
import {addKineticScrolling, autoHideScrollbar} from './kineticScroll.js';
import * as Items from './spotlightItems.js';
import * as Launchers from './launchers.js';
import {RecentApps} from './recentApps.js';
import * as Shortcuts from './shortcuts.js';

export const SCHEMA = 'org.gnome.shell.turtle';

export const Mode = {
    SEARCH: 'search',
    APPS: 'apps',
    CLIPBOARD: 'clipboard',
};

// Typed at the start of a search: switches to that view.
const PREFIXES = {
    'a ': Mode.APPS,
    'v ': Mode.CLIPBOARD,
};

// The search box's placeholder: in Apps and Clipboard, the view's title.
const HINTS = {
    [Mode.SEARCH]: 'Search',
    [Mode.APPS]: 'Applications',
    [Mode.CLIPBOARD]: 'Clipboard',
};

// The icon at the start of the search box.
const MODE_ICONS = {
    [Mode.SEARCH]: 'edit-find-symbolic',
    [Mode.APPS]: 'turtle-apps-symbolic',
    [Mode.CLIPBOARD]: 'edit-paste-symbolic',
};

// The Apps view's filters: freedesktop.org main categories, grouped. An app
// can be in several; apps in none show only unfiltered.
const CATEGORIES = [
    {id: 'productivity', name: 'Productivity', categories: ['Office']},
    {id: 'creativity', name: 'Creativity', categories: ['Graphics']},
    {id: 'media', name: 'Sound & Video', categories: ['AudioVideo', 'Audio', 'Video']},
    {id: 'internet', name: 'Internet', categories: ['Network']},
    {id: 'games', name: 'Games', categories: ['Game']},
    {id: 'development', name: 'Developer Tools', categories: ['Development']},
    {id: 'education', name: 'Education & Science', categories: ['Education', 'Science']},
    {id: 'utilities', name: 'Utilities', categories: ['Utility']},
    {id: 'system', name: 'System', categories: ['System', 'Settings']},
];

const MAX_RESULTS = 20; // in Search
export const GRID_COLUMNS = 7;
const LIST_ICON_SIZE = 32;
const CALCULATOR_ID = 'org.gnome.Calculator.desktop';
const GRID_ICON_SIZE = 56;
const CLIP_IMAGE_SIZE = 48;
const OPEN_TIME = 200;
const CLOSE_TIME = 120;
const SLIDE_DISTANCE = 32; // St px the frame slides down while it fades in
const TOP_RATIO = 0.2; // the box's top, as a fraction of the monitor height
const MIN_TOP = 44; // St px, at least, on short monitors (below the top bar)
const MARGIN = 24; // St px kept clear below the results
const LIST_ROWS = 5.5; // the list's max height, in results
const CLIPBOARD_HEIGHT_RATIO = 0.6; // the clipboard list's, of the monitor
// Seconds closed (or out of the view) before unloading the clipboard's image
// thumbnails and the cached app grid (rebuilt in a few ms when next shown).
const IDLE_UNLOAD_DELAY_S = 30;
const GRID_ROWS = 7.5; // the grid's max height, in rows
const GRID_ROWS_WANTED = 5.5; // rows that the box moves up to fit
const TOOLTIP_TIME = 500;

// Whether this session uses Spotlight (decided once, at startup).
export function isEnabled() {
    if (!Main.sessionMode.hasOverview)
        return false;
    if (!Main.sessionMode.spotlight && GLib.getenv('TURTLE_SPOTLIGHT') !== '1')
        return false;
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return !!schema?.has_key('toggle-spotlight');
}

// The settings with a shell keybinding that Turtle Shell rebinds (Super+V
// is the clipboard history's): org.gnome.shell.keybindings, relocated with
// Turtle's defaults in a Turtle session (build-turtle-keybinding-schemas.py),
// else (tests) the same key in org.gnome.shell.turtle while Spotlight is on.
export function shellKeybindingSettings(key) {
    const source = Gio.SettingsSchemaSource.get_default();
    const shell = source?.lookup('org.gnome.shell.keybindings', true);
    const relocated = !!shell?.get_path()?.startsWith('/org/gnome/shell/turtle/');
    if (!relocated && isEnabled() && source.lookup(SCHEMA, true)?.has_key(key))
        return new Gio.Settings({schema_id: SCHEMA});
    return new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
}

const formatSize = size => size >= 1 << 20
    ? `${(size / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;

// "PNG image", from its MIME type.
const imageTitle = item =>
    `${item.mimetype?.replace(/^image\//, '').toUpperCase() ?? ''} image`.trim();

// Gives actor a menu property that makes its menu (make()) the first time
// it is read: most results never open theirs. Reading _menu doesn't make it.
function defineLazyMenu(actor, make) {
    actor._menu = null;
    Object.defineProperty(actor, 'menu', {
        get: () => (actor._menu ??= make()),
        configurable: true,
    });
}

// What an app result gives a drag (as the dock's icons do): the dock pins
// it (dash.js getAppFromSource()), workspaces open a new window of it.
class AppDragSource {
    constructor(spotlight, actor, app, iconActor) {
        this.app = app;
        this.isTurtleAppSource = true;
        this._iconActor = iconActor;
        actor._delegate = this;
        const draggable = DND.makeDraggable(actor, {restoreOnSuccess: false});
        draggable.connect('drag-begin', () => spotlight._dragBegin(this, draggable));
        draggable.connect('drag-cancelled', () => Main.overview.cancelledItemDrag(this));
        draggable.connect('drag-end', (_draggable, _time, dropped) =>
            spotlight._dragEnd(this, dropped));
    }

    getDragActor() {
        return this.app.create_icon_texture(Main.dock?.dash?.iconSize ?? 64);
    }

    getDragActorSource() {
        return this._iconActor;
    }
}

// A row of the list: a button (icon, name, description, the shortcut), and
// for clipboard items a ⋯ button with their menu. params.tooltip shows on
// hover (Spotlight._syncTooltip()).
const Result = GObject.registerClass(
class SpotlightResult extends St.BoxLayout {
    constructor(params) {
        super({
            style_class: params.calc
                ? 'turtle-spotlight-result turtle-spotlight-calc' : 'turtle-spotlight-result',
            x_expand: true,
            reactive: true,
            // Hover only highlights (:hover, neutral): only the keyboard
            // selects (Spotlight._select()), so a result appearing under a
            // resting pointer doesn't take the selection.
            track_hover: true,
        });
        this.app = params.app ?? null;
        this.item = params.item ?? null;
        this.calc = params.calc ?? null; // (a calculator answer)
        this.tooltip = params.tooltip || null;

        this.button = new St.Button({
            style_class: 'turtle-spotlight-result-button',
            x_expand: true,
            can_focus: false,
        });
        this.add_child(this.button);
        const box = new St.BoxLayout({
            style_class: 'turtle-spotlight-result-box',
            x_expand: true,
        });
        this._icon = params.icon ?? null;
        if (this._icon)
            box.add_child(this._icon);
        const labels = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        const name = new St.Label({
            style_class: 'turtle-spotlight-name',
            text: params.name,
        });
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        labels.add_child(name);
        if (params.description) {
            labels.add_child(new St.Label({
                style_class: 'turtle-spotlight-description',
                text: params.description,
            }));
        }
        box.add_child(labels);
        // (a calculator answer: how the query was read, muted)
        if (params.detail) {
            const detail = new St.Label({
                style_class: 'turtle-spotlight-calc-detail',
                text: params.detail,
                y_align: Clutter.ActorAlign.CENTER,
            });
            detail.clutter_text.ellipsize = Pango.EllipsizeMode.START;
            box.add_child(detail);
        }
        if (params.shortcut) {
            this.shortcut = new St.Label({
                style_class: 'turtle-spotlight-shortcut',
                text: params.shortcut,
                y_align: Clutter.ActorAlign.CENTER,
            });
            box.add_child(this.shortcut);
        }
        if (params.pinned) {
            box.add_child(new St.Icon({
                style_class: 'turtle-spotlight-pin',
                icon_name: 'view-pin-symbolic',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this.button.set_child(box);

        if (params.menu) {
            this.moreButton = new St.Button({
                style_class: 'turtle-spotlight-more',
                child: new St.Icon({icon_name: 'view-more-symbolic'}),
                y_align: Clutter.ActorAlign.CENTER,
                can_focus: false,
                opacity: 0,
                reactive: false,
            });
            this.add_child(this.moreButton);
            this.connect('notify::hover', () => this._syncMore());
        }
    }

    get iconActor() {
        return this._icon;
    }

    set selected(selected) {
        if (selected)
            this.add_style_pseudo_class('selected');
        else
            this.remove_style_pseudo_class('selected');
    }

    _syncMore() {
        // (_menu: reading menu would make the lazy menu, defineLazyMenu())
        const shown = this.hover || !!this._menu?.isOpen;
        this.moreButton.opacity = shown ? 255 : 0;
        this.moreButton.reactive = shown;
    }
});

// An app in the grid (or a stand-in without one).
const GridItem = GObject.registerClass(
class SpotlightGridItem extends St.Button {
    constructor(app) {
        super({
            style_class: 'turtle-spotlight-grid-item',
            can_focus: false,
            track_hover: true, // (highlights only, as list rows)
        });
        this.app = app;
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        // (without an app: a stand-in, measured by Spotlight._measure())
        this._icon = app?.create_icon_texture(GRID_ICON_SIZE) ??
            new St.Icon({icon_size: GRID_ICON_SIZE, icon_name: 'application-x-executable'});
        this._icon.x_align = Clutter.ActorAlign.CENTER;
        box.add_child(this._icon);
        const label = new St.Label({
            style_class: 'turtle-spotlight-grid-label',
            text: app?.get_name() ?? 'X',
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(label);
        this.set_child(box);
    }

    get iconActor() {
        return this._icon;
    }

    set selected(selected) {
        if (selected)
            this.add_style_pseudo_class('selected');
        else
            this.remove_style_pseudo_class('selected');
    }
});

// The box, with its shadow around it.
//
// Not a CSS box-shadow on the box: St draws that from the box's actual
// shape only while the box is smaller than 2 × (border radius + blur) + 1
// (97 px here); taller, it 9-slices a shadow prerendered at that minimum
// size, laying the slices out for 1.5 × the blur around the box while the
// texture holds 1 × (st-theme-node-drawing.c, st-private.c): a wider,
// heavier shadow, so it changed as soon as results made the box taller.
// Here it is always made from the box's actual shape (StShadowHelper, as
// St does for text and icon shadows), whatever its size. The frame's
// padding (_spotlight.scss) holds the shadow, so its allocation, and so its
// paint volume, covers it.
//
// With blur (blur.js) the box is translucent, and a shadow painted under it
// would darken its blur: blur.js paints its own shadow (the dock's) outside
// it only.
//
// The frame stacks its boxes, centered: the search box, and below it the
// Apps view's panel (wider) while it shows.
const Frame = GObject.registerClass(
class SpotlightFrame extends St.BoxLayout {
    constructor(boxes) {
        super({
            style_class: 'turtle-spotlight-frame',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._boxes = boxes;
        this._shadowHelpers = [];
        for (const box of boxes) {
            box.x_align = Clutter.ActorAlign.CENTER;
            this.add_child(box);
        }
    }

    vfunc_style_changed() {
        super.vfunc_style_changed();
        const shadow = this.get_theme_node().get_shadow('-turtle-box-shadow');
        this._shadowHelpers = [];
        if (Blur.getManager())
            this._boxes.forEach(box => Blur.track(box, Blur.Group.POPUPS));
        else if (shadow)
            this._shadowHelpers = this._boxes.map(() => St.ShadowHelper.new(shadow));
    }

    vfunc_paint_node(node, paintContext) {
        this._boxes.forEach((box, i) => {
            const helper = this._shadowHelpers[i];
            if (!helper || !box.visible || !box.has_allocation())
                return;
            helper.update(box, paintContext);
            helper.paint(node, box.get_allocation_box(), this.get_paint_opacity());
        });
        super.vfunc_paint_node(node, paintContext);
    }
});

export const Spotlight = GObject.registerClass({
    Signals: {
        'opened': {},
        'closed': {},
    },
}, class Spotlight extends St.Widget {
    constructor() {
        super({
            name: 'turtleSpotlight',
            reactive: true,
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        // Covers the whole stage, so clicks outside the box close it.
        this.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        Main.layoutManager.modalDialogGroup.add_child(this);

        this._appSystem = Shell.AppSystem.get_default();
        this._parentalControls = ParentalControlsManager.getDefault();
        this._mode = Mode.SEARCH;
        this._results = [];
        this._selected = -1;
        this._grab = null;
        this._gesture = false;
        this._move = null; // a swipe down on another monitor (_swipeBegin())
        this._drag = null;
        this._gridItems = null; // app id -> GridItem, built on first use
        this._recentItems = null; // the same, for the row of recent apps
        this._gridRows = []; // [first result index, length] of each grid row
        this._recentApps = new RecentApps();
        this._appCategories = null; // app id -> Set of CATEGORIES ids
        this._category = null; // the Apps view's filter
        this._settingText = false;
        this._monitorRect = null;
        this._idleUnloadId = 0;

        this.clipboard = null;
        if (ClipboardHistory.isAvailable()) {
            try {
                this.clipboard = new ClipboardHistory.ClipboardHistory();
                this.clipboard.connect('changed', () => this._queueRefresh());
            } catch (e) {
                logError(e, 'turtle-clipboard: disabled');
            }
        }
        this._items = new Items.Items(this);
        this._capture = null; // recording a shortcut (_startCapture())
        // (an app's shortcut shows on its row)
        Main.launchers?.connect('changed', () => this._refreshResults());

        this._appSystem.connect('installed-changed', () => {
            this._destroyGrid();
            if (this.visible && this._mode === Mode.APPS)
                this._search();
        });

        this._box = new St.BoxLayout({
            style_class: 'turtle-spotlight',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        // The Apps view's results: a wider panel below the search box, with
        // category filters above the grid.
        this._appsPanel = new St.BoxLayout({
            style_class: 'turtle-spotlight-apps',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            visible: false,
        });
        // The frame (the boxes and their shadows) fades and moves.
        this._frame = new Frame([this._box, this._appsPanel]);
        this.add_child(this._frame);
        // Opening, from 0 (closed) to 1 (open), eased or following a swipe
        // 1:1: the frame fades in and slides down, and in Apps and Clipboard
        // the results grow out below the search box (_startReveal()).
        this._progress = new St.Adjustment({actor: this, lower: 0, upper: 1});
        this._progress.connect('notify::value', () => this._syncProgress());
        this._reveal = null; // {scroll, height}: the results growing

        this._openMenu = null; // (_makeMenu())

        this._buildHeader();

        this._notice = new St.Label({
            style_class: 'turtle-spotlight-notice',
            visible: false,
        });
        this._box.add_child(this._notice);
        this._buildCapturePanel();

        this._list = new St.BoxLayout({
            style_class: 'turtle-spotlight-results',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._buildAppsPanel();

        this._scroll = new St.ScrollView({
            style_class: 'turtle-spotlight-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            visible: false,
            child: this._list,
        });
        this._box.add_child(this._scroll);
        // (not for the jump back to the top on a new search)
        for (const view of [this._scroll, this._gridScroll])
            autoHideScrollbar(view, {skip: () => this._resettingScroll});
        this._kinetic = [
            addKineticScrolling(this._scroll),
            addKineticScrolling(this._gridScroll),
        ];

        // A result's description, on hover.
        this._tooltip = new St.Label({
            style_class: 'turtle-spotlight-tooltip',
            visible: false,
        });
        this._tooltip.clutter_text.line_wrap = true;
        this._tooltipTarget = null;
        this._tooltipId = 0;
        this.add_child(this._tooltip);

        // A 3-finger swipe up closes it, following the fingers. Spotlight's
        // grab keeps touchpad events from reaching the stage, and its
        // action mode (POPUP) from the overview's swipe tracker (overview.js),
        // so the swipe can't open the overview as well.
        const swipeTracker = new SwipeTracker.SwipeTracker(this,
            Clutter.Orientation.VERTICAL,
            Shell.ActionMode.POPUP,
            {allowDrag: false, allowScroll: false, name: 'Spotlight swipe tracker'});
        swipeTracker.connect('begin', this._swipeBegin.bind(this));
        swipeTracker.connect('update', this._swipeUpdate.bind(this));
        swipeTracker.connect('end', this._swipeEnd.bind(this));
        this._swipeTracker = swipeTracker;

        this.connect('button-press-event', (_actor, event) => this._onOutsidePress(event));
        this.connect('touch-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                return this._onOutsidePress(event);
            return Clutter.EVENT_PROPAGATE;
        });

        this._settings = new Gio.Settings({schema_id: SCHEMA});
        const schema = this._settings.settings_schema;
        const readSwipeAction = () => {
            if (schema.has_key('spotlight-swipe-action')) {
                const action = this._settings.get_string('spotlight-swipe-action');
                if (action === 'none' || action === 'apps' || action === 'search')
                    return action;
            }
            if (schema.has_key('spotlight-swipe-enabled') &&
                !this._settings.get_boolean('spotlight-swipe-enabled'))
                return 'none';
            return 'apps';
        };
        this._swipeAction = readSwipeAction();
        if (schema.has_key('spotlight-swipe-action')) {
            this._settings.connectObject('changed::spotlight-swipe-action', () => {
                this._swipeAction = readSwipeAction();
            }, this);
        }
        if (schema.has_key('spotlight-swipe-enabled')) {
            this._settings.connectObject('changed::spotlight-swipe-enabled', () => {
                const enabled = this._settings.get_boolean('spotlight-swipe-enabled');
                if (!enabled)
                    this._swipeAction = 'none';
                else if (this._swipeAction === 'none')
                    this._swipeAction = 'apps';
            }, this);
        }

        // The calculator (spotlightCalc.js), on unless turned off.
        this._calculator = true;
        if (schema.has_key('spotlight-calculator')) {
            const sync = () => {
                this._calculator = this._settings.get_boolean('spotlight-calculator');
            };
            sync();
            this._settings.connectObject('changed::spotlight-calculator', () => {
                sync();
                this._refreshResults();
            }, this);
        }

        // Refresh open search results if result category toggles change.
        for (const key of [
            'spotlight-search-settings',
            'spotlight-search-system-actions',
            'spotlight-search-shell-actions',
        ]) {
            if (schema.has_key(key)) {
                this._settings.connectObject(`changed::${key}`, () => {
                    if (this._mode === Mode.SEARCH)
                        this._refreshResults();
                }, this);
            }
        }

        // The Apps view's row of recent apps.
        this._showRecents = true;
        this._recentDockApps = false;
        const syncRecents = () => {
            if (schema.has_key('spotlight-recent-apps'))
                this._showRecents = this._settings.get_boolean('spotlight-recent-apps');
            if (schema.has_key('spotlight-recent-dock-apps'))
                this._recentDockApps = this._settings.get_boolean('spotlight-recent-dock-apps');
            if (this._mode === Mode.APPS)
                this._refreshResults();
        };
        syncRecents();
        this._settings.connectObject(
            'changed::spotlight-recent-apps', syncRecents,
            'changed::spotlight-recent-dock-apps', syncRecents, this);
        AppFavorites.getAppFavorites().connectObject('changed', () => {
            if (this._mode === Mode.APPS)
                this._refreshResults();
        }, this);

        // What Super alone opens, when not the overview (overviewControls.js).
        this._superKeyMode = null;
        if (schema.has_key('super-key-action')) {
            const syncSuperKey = () => {
                const action = this._settings.get_string('super-key-action');
                this._superKeyMode =
                    action === Mode.SEARCH || action === Mode.APPS ? action : null;
            };
            syncSuperKey();
            this._settings.connectObject('changed::super-key-action', syncSuperKey, this);
        }

        this._addKeybinding('toggle-spotlight', Mode.SEARCH);
        if (this.clipboard && schema.has_key('toggle-clipboard'))
            this._addKeybinding('toggle-clipboard', Mode.CLIPBOARD);

        Main.sessionMode.connect('updated', () => {
            if (!Main.sessionMode.hasOverview)
                this.close(false);
        });
        Main.layoutManager.connect('monitors-changed', () => this.close(false));
        this._rowHeights = null; // (_measure())
        St.ThemeContext.get_for_stage(global.stage).connect('changed',
            () => (this._rowHeights = null));
    }

    _addKeybinding(name, mode) {
        Main.wm.addKeybinding(name,
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this.keyToggle(mode));
    }

    // The view that Super alone opens (super-key-action), or null for the
    // overview.
    get superKeyMode() {
        return this._superKeyMode;
    }

    // A view's key: toggles it on the desktop, in the overview and over
    // Spotlight itself (not over other popups).
    keyToggle(mode) {
        if (this.isOpen ||
            Main.actionMode & (Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW))
            this.toggle({mode});
    }

    _buildHeader() {
        const header = new St.BoxLayout({style_class: 'turtle-spotlight-header'});
        this._box.add_child(header);
        this._header = header;

        // The search icon; in Apps and Clipboard the view's.
        this._modeIcon = new St.Icon({
            style_class: 'turtle-spotlight-entry-icon',
            icon_name: MODE_ICONS[Mode.SEARCH],
        });

        this._entry = new St.Entry({
            style_class: 'turtle-spotlight-entry',
            hint_text: HINTS[Mode.SEARCH],
            can_focus: true,
            x_expand: true,
            primary_icon: this._modeIcon,
        });
        ShellEntry.addContextMenu(this._entry);
        header.add_child(this._entry);
        this._text = this._entry.clutter_text;
        this._text.connect('text-changed', () => this._onTextChanged());
        this._text.connect('activate', () => this._activateSelected(false));
        this._setupCaretBlink();

        // Before the text: Backspace in an empty box, Left/Right in the grid.
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._onKeyPress(keys));
        this._text.add_action_full('spotlight-keys', Clutter.EventPhase.CAPTURE, keys);

        // Clipboard: pause/resume, clear, settings.
        this._moreButton = new St.Button({
            style_class: 'turtle-spotlight-more turtle-spotlight-header-more',
            child: new St.Icon({icon_name: 'view-more-symbolic'}),
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: false,
            visible: false,
        });
        header.add_child(this._moreButton);
        defineLazyMenu(this._moreButton, () => this._makeMenu(this._moreButton, menu => {
            const clipboard = this.clipboard;
            if (clipboard.enabled) {
                menu.addAction(clipboard.paused ? 'Resume' : 'Pause',
                    () => (clipboard.paused = !clipboard.paused));
                menu.addAction('Clear All', () => clipboard.clear());
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            }
            menu.addAction('Settings…', () => {
                this._closeAndLeaveOverview();
                Items.openTurtleSettings('clipboard');
            });
        }));
        this._moreButton.connect('clicked', () => this._moreMenu.toggle());
    }

    // The header's ⋯ menu (made the first time it is used).
    get _moreMenu() {
        return this._moreButton.menu;
    }

    _buildAppsPanel() {
        // Category filters: a row that scrolls sideways when too long (by
        // touchpad, or by the mouse wheel here), without a scrollbar.
        this._categoryBox = new St.BoxLayout({style_class: 'turtle-spotlight-categories'});
        this._categoryScroll = new St.ScrollView({
            style_class: 'turtle-spotlight-category-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            child: this._categoryBox,
        });
        this._categoryScroll.connect('scroll-event', (_actor, event) => {
            const adjustment = this._categoryScroll.hadjustment;
            switch (event.get_scroll_direction()) {
            case Clutter.ScrollDirection.UP:
                adjustment.adjust_for_scroll_event(-1);
                return Clutter.EVENT_STOP;
            case Clutter.ScrollDirection.DOWN:
                adjustment.adjust_for_scroll_event(1);
                return Clutter.EVENT_STOP;
            case Clutter.ScrollDirection.SMOOTH: {
                const [dx, dy] = event.get_scroll_delta();
                adjustment.adjust_for_scroll_event(Math.abs(dx) >= Math.abs(dy) ? dx : dy);
                return Clutter.EVENT_STOP;
            }
            default:
                return Clutter.EVENT_PROPAGATE;
            }
        });
        this._appsPanel.add_child(this._categoryScroll);
        this._categoryButtons = new Map();

        this._grid = new St.BoxLayout({
            style_class: 'turtle-spotlight-grid',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._gridScroll = new St.ScrollView({
            style_class: 'turtle-spotlight-grid-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            child: this._grid,
        });
        this._appsPanel.add_child(this._gridScroll);
        this._gridEmpty = new St.Label({
            style_class: 'turtle-spotlight-grid-empty',
            text: 'No matching apps',
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._appsPanel.add_child(this._gridEmpty);
    }

    // The filters with apps in them.
    _syncCategories() {
        this._categoryBox.destroy_all_children();
        this._categoryButtons.clear();
        for (const category of CATEGORIES) {
            const used = this._allApps.some(app =>
                this._appCategories.get(app.get_id()).has(category.id));
            if (!used)
                continue;
            // Whole names: the row scrolls instead (its viewport lays its
            // children out at their minimum width, so an ellipsizing label
            // would shrink).
            const label = new St.Label({text: category.name});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const button = new St.Button({
                style_class: 'turtle-spotlight-category',
                child: label,
                can_focus: false,
            });
            button.connect('clicked', () => this.setCategory(
                this._category === category.id ? null : category.id));
            this._categoryBox.add_child(button);
            this._categoryButtons.set(category.id, button);
        }
        if (this._category && !this._categoryButtons.has(this._category))
            this._category = null;
        this._syncCategoryButtons();
    }

    _syncCategoryButtons() {
        for (const [id, button] of this._categoryButtons)
            button.checked = id === this._category;
    }

    // Filters the Apps view by a category (CATEGORIES id), or not (null).
    setCategory(id) {
        this._category = id;
        this._syncCategoryButtons();
        if (this.visible && this._mode === Mode.APPS)
            this._search();
    }

    // A menu that fills itself (fill(menu)) each time it opens. Each has
    // its own manager, like the dock's: an open menu stays put instead of
    // jumping to the next result the pointer passes (as the top bar's
    // menus do). While it is open, highlight (the result it is for) keeps
    // its hover background.
    _makeMenu(sourceActor, fill, highlight = sourceActor) {
        const menu = new PopupMenu.PopupMenu(sourceActor, 0.5, St.Side.TOP);
        menu.actor.add_style_class_name('turtle-spotlight-menu');
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        const manager = new PopupMenu.PopupMenuManager(this,
            {actionMode: Shell.ActionMode.POPUP});
        manager.addMenu(menu);
        const open = menu.open.bind(menu);
        menu.open = animate => {
            menu.removeAll();
            fill(menu);
            open(animate);
        };
        menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                if (this._openMenu !== menu)
                    this._openMenu?.close(false);
                this._openMenu = menu;
            } else if (this._openMenu === menu) {
                this._openMenu = null;
            }
            if (isOpen) {
                highlight._turtleTrackHover ??= highlight.track_hover;
                highlight.set({track_hover: false, hover: true});
            } else {
                highlight.track_hover = highlight._turtleTrackHover ?? false;
                delete highlight._turtleTrackHover;
                if (highlight.track_hover)
                    highlight.sync_hover();
                else
                    highlight.hover = false;
            }
            if (!isOpen && this.isOpen)
                this._entry.grab_key_focus();
        });
        sourceActor.connect('destroy', () => menu.destroy());
        return menu;
    }

    // --- tooltips, scrollbars, the caret ------------------------------------

    // A hovered result's description, after a moment, below it (or above,
    // at the monitor's bottom) where the pointer is.
    _syncTooltip(row) {
        if (row.hover && row.tooltip && !this._drag && !row._menu?.isOpen) {
            this._hideTooltip();
            this._tooltipTarget = row;
            this._tooltipId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOOLTIP_TIME, () => {
                this._tooltipId = 0;
                this._showTooltip(row);
                return GLib.SOURCE_REMOVE;
            });
        } else if (this._tooltipTarget === row) {
            this._hideTooltip();
        }
    }

    _showTooltip(row) {
        const monitor = this._monitorRect;
        if (!monitor || !row.get_stage() || !row.hover)
            return;
        const tooltip = this._tooltip;
        tooltip.text = row.tooltip;
        tooltip.opacity = 0;
        tooltip.show();
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const gap = 6 * scaleFactor;
        const [width, height] = tooltip.get_size();
        const [x] = global.get_pointer();
        const [, rowY] = row.get_transformed_position();
        let y = rowY + row.height + gap;
        if (y + height > monitor.y + monitor.height)
            y = Math.max(monitor.y, rowY - height - gap);
        tooltip.set_position(
            Math.round(Math.clamp(x - width / 2, monitor.x, monitor.x + monitor.width - width)),
            Math.round(y));
        tooltip.ease({
            opacity: 255,
            duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hideTooltip() {
        if (this._tooltipId) {
            GLib.source_remove(this._tooltipId);
            this._tooltipId = 0;
        }
        this._tooltipTarget = null;
        this._tooltip.remove_all_transitions();
        this._tooltip.hide();
    }

    // St entries don't blink their caret; this one blinks as GTK's do
    // (org.gnome.desktop.interface cursor-blink, cursor-blink-time and
    // cursor-blink-timeout), shown steadily again on each edit or move.
    // It hides by turning transparent: ClutterText's cursor-visible would
    // also hide the selection and stop scrolling the text to the caret.
    _setupCaretBlink() {
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._blinkId = 0;
        const restart = () => this._restartBlink();
        this._text.connect('cursor-changed', restart);
        this._text.connect('text-changed', restart);
        this._text.connect('key-focus-in', restart);
        this._text.connect('key-focus-out', () => this._stopBlink());
        this._text.connect('destroy', () => {
            this._stopBlink();
            this._cancelIdleUnload();
        });
    }

    _restartBlink() {
        this._stopBlink();
        const settings = this._interfaceSettings;
        if (!this._text.has_key_focus() || !settings.get_boolean('cursor-blink'))
            return;
        const half = Math.max(50, settings.get_int('cursor-blink-time') / 2);
        const timeout = settings.get_int('cursor-blink-timeout') * 1000;
        let elapsed = 0;
        let shown = true;
        this._blinkId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, half, () => {
            elapsed += half;
            shown = !shown;
            this._showCaret(shown);
            if (shown && elapsed >= timeout) {
                this._blinkId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopBlink() {
        if (this._blinkId) {
            GLib.source_remove(this._blinkId);
            this._blinkId = 0;
        }
        this._showCaret(true);
    }

    _showCaret(shown) {
        if (!this._entry.get_stage())
            return;
        const [found, color] = this._entry.get_theme_node().lookup_color('caret-color', true);
        if (!found)
            return;
        if (!shown)
            color.alpha = 0;
        this._text.cursor_color = color;
    }

    get isOpen() {
        return this._grab !== null;
    }

    get mode() {
        return this._mode;
    }

    get swipeEnabled() {
        return this._swipeAction !== 'none';
    }

    get swipeAction() {
        return this._swipeAction;
    }

    // Shows the view (params.mode, Search by default), or closes Spotlight
    // when it already shows it.
    toggle(params = {}) {
        const {mode = Mode.SEARCH, atPointer = false} = params;
        if (this.isOpen && this._mode === mode)
            this.close();
        else if (this.isOpen)
            this.setMode(mode);
        else
            this.open({mode, atPointer});
    }

    // params.mode: the view (Search by default).
    // params.text: text to start with (typing in the overview).
    // params.atPointer: open on the monitor with the pointer (a click),
    // instead of the one with the focused window (the keyboard).
    open(params = {}) {
        const {text = '', atPointer = false, mode = Mode.SEARCH} = params;
        if (this.isOpen) {
            if (mode !== this._mode)
                this.setMode(mode, text);
            else if (text)
                this._setText(text);
            return true;
        }
        if (!this._prepare(atPointer, mode, text))
            return false;
        if (!this._takeGrab()) {
            this._finishClose();
            return false;
        }
        this._animateTo(1, OPEN_TIME);
        return true;
    }

    close(animate = true) {
        if (this._gesture) {
            this._gesture = false;
            this._finishClose();
            return;
        }
        if (!this.isOpen)
            return;
        this._endCapture();
        this._openMenu?.close(false);
        Main.popModal(this._grab);
        this._grab = null;
        if (animate && St.Settings.get().enable_animations)
            this._animateTo(0, CLOSE_TIME, () => this._finishClose());
        else
            this._finishClose();
    }

    // Shows another view, starting with text.
    setMode(mode, text = '') {
        if (mode === Mode.CLIPBOARD && !this.clipboard)
            return;
        const wasClipboard = this._mode === Mode.CLIPBOARD;
        this._mode = mode;
        if (mode === Mode.CLIPBOARD)
            this._cancelIdleUnload();
        else if (wasClipboard)
            this._scheduleIdleUnload();
        this._entry.hint_text = HINTS[mode];
        this._modeIcon.icon_name = MODE_ICONS[mode];
        this._moreButton.visible = mode === Mode.CLIPBOARD;
        this._appsPanel.visible = mode === Mode.APPS;
        if (mode === Mode.APPS)
            this._setList([]);
        this._setText(text);
        this._layout();
        this._refreshReveal();
    }

    // --- 1:1 swipe (overview.js) -------------------------------------------

    // progress: 0 (closed) .. 1 (open). Opens the configured swipe view.
    gestureProgress(progress) {
        if (!this._gesture) {
            if (this._swipeAction === 'none')
                return;
            const mode = this._swipeAction === 'search' ? Mode.SEARCH : Mode.APPS;
            if (this.isOpen || progress <= 0 || !this._prepare(true, mode, ''))
                return;
            this._gesture = true;
        }
        this._setProgress(progress);
    }

    gestureEnd(open, duration) {
        if (!this._gesture)
            return;
        this._gesture = false;
        if (!open) {
            this._animateTo(0, duration, () => this._finishClose());
            return;
        }
        if (!this._takeGrab()) {
            this._finishClose();
            return;
        }
        this._animateTo(1, duration);
    }

    // A swipe up while open: progress -1 (open) .. 0 (closed), the overview
    // gesture's scale (overviewControls.js gestureBegin(): Spotlight is -1).
    //
    // A swipe on another monitor (the pointer's) can also go down, to move
    // it there: progress -1 (open there) .. 0 .. 1 (closed). Going down, it
    // fades out where it is (CLOSE_TIME), then opens again on that monitor
    // in the swipe view, following the fingers from where they are by then;
    // the grab stays meanwhile. Spotlight is one actor, so it never shows
    // on both monitors at once.
    _swipeBegin(tracker) {
        this._move = null;
        if (!this.isOpen)
            return;
        this._progress.remove_transition('value');
        if (!this._reveal)
            this._startReveal();
        const monitor = this._monitor(true);
        if (this._swipeAction !== 'none' && !this._capture && !this._drag &&
            monitor !== this._monitorRect) {
            this._move = {state: 'start', from: this._progress.value, progress: 0, end: null};
            tracker.confirmSwipe(global.screen_height, [-1, 0, 1], 0, 0);
            return;
        }
        tracker.confirmSwipe(global.screen_height, [-1, 0],
            -this._progress.value, -1);
    }

    _swipeUpdate(_tracker, progress) {
        if (!this.isOpen)
            return;
        const move = this._move;
        if (!move) {
            this._setProgress(-progress);
            return;
        }
        move.progress = Math.max(-progress, 0);
        if (move.state === 'moved')
            this._setProgress(move.progress);
        else if (move.state === 'start' && progress > 0)
            this._setProgress(move.from * (1 - progress));
        else if (move.state === 'start' && progress < 0)
            this._startMove(move);
    }

    _startMove(move) {
        move.state = 'fading';
        this._openMenu?.close(false);
        this._animateTo(0, CLOSE_TIME, () => {
            if (this._move !== move || !this.isOpen)
                return;
            const mode = this._swipeAction === 'search' ? Mode.SEARCH : Mode.APPS;
            this._resetView();
            this._prepare(true, mode, '');
            move.state = 'moved';
            this._setProgress(move.progress);
            if (move.end) {
                this._move = null;
                this._endSwipe(move.end.endProgress < 0, move.end.duration);
            }
        });
    }

    _swipeEnd(_tracker, duration, endProgress) {
        const move = this._move;
        // Closed some other way meanwhile (Escape): close() took over.
        if (!this.isOpen) {
            this._move = null;
            return;
        }
        // Still fading out where it was: ends once it opened on the other
        // monitor (_startMove()).
        if (move?.state === 'fading') {
            move.end = {duration, endProgress};
            return;
        }
        this._move = null;
        this._endSwipe(move?.state === 'start' ? endProgress <= 0 : endProgress < 0, duration);
    }

    // Eases open, or closes (giving up the grab).
    _endSwipe(open, duration) {
        if (open) {
            this._animateTo(1, duration);
            return;
        }
        Main.popModal(this._grab);
        this._grab = null;
        this._animateTo(0, duration, () => this._finishClose());
    }

    // --- opening and closing ---------------------------------------------

    // With atPointer, the monitor with the pointer (swipes and clicks).
    // Otherwise the monitor of the focused window (the one the keyboard works
    // on), else the one with the pointer.
    _monitor(atPointer) {
        const focus = atPointer ? null : global.display.focus_window;
        const shown = focus && (Main.virtualWorkspaces?.isWindowShown(focus) ?? true);
        let index;
        if (shown && focus.get_monitor() >= 0) {
            index = focus.get_monitor();
        } else {
            const [x, y] = global.get_pointer();
            index = Main.layoutManager.monitors.findIndex(m =>
                x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
        }
        return Main.layoutManager.monitors[index] ?? Main.layoutManager.primaryMonitor;
    }

    _prepare(atPointer, mode, text) {
        const monitor = this._monitor(atPointer);
        if (!monitor)
            return false;
        this._progress.remove_transition('value');
        this._cancelIdleUnload();
        this.get_parent().set_child_above_sibling(this, null);
        this.show();
        this._monitorRect = monitor;
        this.setMode(mode, text);
        this._startReveal();
        this._setProgress(0);
        return true;
    }

    // Places the frame, centered, and caps the results' heights for the
    // monitor. The search box's top sits at TOP_RATIO of the monitor's
    // height, or higher (up to MIN_TOP) where GRID_ROWS_WANTED rows
    // of apps wouldn't fit below it: it depends on the monitor only, so it
    // stays put when the view changes. The results scroll past LIST_ROWS
    // results (Search), GRID_ROWS rows (Apps) or CLIPBOARD_HEIGHT_RATIO of
    // the monitor (Clipboard), or sooner, MARGIN above the monitor's bottom.
    _layout() {
        const monitor = this._monitorRect;
        if (!monitor || !this.visible)
            return;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const m = this._measure();
        const margin = MARGIN * scaleFactor;
        const apps = m.spacing + m.panel + GRID_ROWS_WANTED * m.gridRow - m.gridSpacing;
        const top = Math.round(Math.max(MIN_TOP * scaleFactor,
            Math.min(monitor.height * TOP_RATIO,
                monitor.height - margin - m.header - apps)));
        const room = monitor.height - margin - top - m.header;

        const listMax = this._mode === Mode.CLIPBOARD
            ? monitor.height * CLIPBOARD_HEIGHT_RATIO - m.notice
            : LIST_ROWS * m.listRow;
        const listRoom = room - m.list - (this._mode === Mode.CLIPBOARD ? m.notice : 0);
        const gridMax = GRID_ROWS * m.gridRow;
        const gridRoom = room - m.spacing - m.panel;
        // (max-height: in St px, the scroll views' content heights)
        const px = height => Math.max(0, Math.floor(height / scaleFactor));
        this._scroll.style = `max-height: ${px(Math.min(listMax, listRoom))}px;`;
        this._gridScroll.style = `max-height: ${px(Math.min(gridMax, gridRoom))}px;`;

        const [, width] = this._frame.get_preferred_width(-1);
        this._frame.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            monitor.y + top - this._frame.get_theme_node().get_padding(St.Side.TOP));
    }

    // The heights (stage px) _layout() works with, from the theme: the
    // search box without results, the list's and the Apps panel's own
    // (padding, borders, margins, the categories), a list result and a
    // grid row (each with its spacing). The rows' are measured on stand-ins
    // once (again after the theme changes).
    _measure() {
        const height = actor => actor.get_preferred_height(-1)[1];
        const chrome = actor => {
            const node = actor.get_theme_node();
            return node.get_vertical_padding() +
                node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM) +
                actor.margin_top + actor.margin_bottom;
        };
        const spacing = actor => actor.get_theme_node().get_length('spacing');
        if (!this._rowHeights) {
            const result = new Result({
                icon: new St.Icon({
                    icon_size: LIST_ICON_SIZE,
                    icon_name: 'application-x-executable',
                }),
                name: 'X',
            });
            this._list.add_child(result);
            const gridItem = new GridItem(null);
            this._grid.add_child(gridItem);
            // Styled now: St styles only mapped widgets (an icon has no size
            // until styled), and these stay hidden.
            const ensureStyle = actor => {
                if (actor instanceof St.Widget)
                    actor.ensure_style();
                actor.get_children().forEach(ensureStyle);
            };
            ensureStyle(result);
            ensureStyle(gridItem);
            this._rowHeights = {list: height(result), grid: height(gridItem)};
            console.log(`turtle-spotlight: rows ${this._rowHeights.list}px (list), ` +
                `${this._rowHeights.grid}px (grid)`);
            result.destroy();
            gridItem.destroy();
        }
        const gridSpacing = spacing(this._grid);
        return {
            header: chrome(this._box) + height(this._header),
            notice: height(this._notice),
            list: chrome(this._scroll),
            listRow: this._rowHeights.list + spacing(this._list),
            spacing: spacing(this._frame),
            panel: chrome(this._appsPanel) + height(this._categoryScroll),
            gridRow: this._rowHeights.grid + gridSpacing,
            gridSpacing,
        };
    }

    _takeGrab() {
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        this._entry.grab_key_focus();
        this.emit('opened');
        return true;
    }

    _setProgress(progress) {
        this._progress.remove_transition('value');
        this._progress.value = Math.clamp(progress, 0, 1);
        this._syncProgress(); // (also when the value was already that)
    }

    _animateTo(progress, duration, onComplete) {
        if (!this._reveal)
            this._startReveal();
        this._progress.ease(progress, {
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: finished => {
                if (!finished)
                    return;
                if (progress === 1)
                    this._endReveal();
                onComplete?.();
            },
        });
    }

    _syncProgress() {
        const progress = this._progress.value;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        this._frame.opacity = Math.round(255 * progress);
        this._frame.translation_y = -Math.round(SLIDE_DISTANCE * scaleFactor * (1 - progress));
        if (this._reveal)
            this._reveal.scroll.height = Math.round(this._reveal.height * progress);
    }

    // In Apps and Clipboard, the results' scroll view grows from nothing to
    // its height with the opening (and shrinks back with the closing): it
    // gets a fixed height, a share of its own, until it is fully open.
    _startReveal() {
        this._endReveal();
        const scroll = {
            [Mode.APPS]: this._gridScroll,
            [Mode.CLIPBOARD]: this._scroll,
        }[this._mode];
        if (!scroll?.visible)
            return;
        this._reveal = {scroll, height: scroll.get_preferred_height(-1)[1]};
    }

    _endReveal() {
        if (this._reveal)
            this._reveal.scroll.height = -1;
        this._reveal = null;
    }

    // The results changed (or the view) while they grow: grow to their new
    // height.
    _refreshReveal() {
        if (!this._reveal)
            return;
        this._startReveal();
        this._syncProgress();
    }

    _finishClose() {
        this._move = null;
        this._stopBlink();
        // Hidden first: then _search() doesn't run for the emptied text.
        this.hide();
        this._resetView();
        this._scheduleIdleUnload();
        Shell.util_queue_trim_heap();
        this.emit('closed');
    }

    // Back to an empty Search view (closing, or moving to another monitor).
    _resetView() {
        this._progress.remove_transition('value');
        this._endReveal();
        this._hideTooltip();
        this._mode = Mode.SEARCH;
        this._category = null;
        this._syncCategoryButtons();
        this._setText('');
        // Free the list's rows (and their thumbnails) now: hidden,
        // _search() doesn't run. The grid's items stay cached a while.
        this._setList([]);
        this._selected = -1;
        this._scroll.visible = false;
        this._notice.visible = false;
    }

    _cancelIdleUnload() {
        if (this._idleUnloadId) {
            GLib.source_remove(this._idleUnloadId);
            this._idleUnloadId = 0;
        }
    }

    // A while after closing (or leaving the Clipboard view): unload the
    // clipboard's image thumbnails and the app grid, unless shown again.
    _scheduleIdleUnload() {
        if (this._idleUnloadId)
            return;
        this._idleUnloadId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW,
            IDLE_UNLOAD_DELAY_S, () => {
                this._idleUnloadId = 0;
                if (!this.visible || this._mode !== Mode.CLIPBOARD)
                    this.clipboard?.clearThumbnails();
                if (this._gridItems && !this._drag &&
                    (!this.visible || this._mode !== Mode.APPS)) {
                    this._destroyGrid();
                    this._allApps = null;
                    this._appCategories = null;
                    Shell.util_queue_trim_heap();
                }
                return GLib.SOURCE_REMOVE;
            });
        GLib.Source.set_name_by_id(this._idleUnloadId, '[gnome-shell] turtle-spotlight idle-unload');
    }

    _closeAndLeaveOverview() {
        this.close(false);
        if (Main.overview.visible)
            Main.overview.hide();
    }

    // --- searching -------------------------------------------------------

    _setText(text) {
        this._settingText = true;
        this._text.text = text;
        this._settingText = false;
        this._text.set_selection(text.length, text.length);
        this._search();
    }

    _onTextChanged() {
        if (this._settingText)
            return;
        const text = this._text.text;
        if (this._mode === Mode.SEARCH) {
            const prefix = Object.keys(PREFIXES).find(p => text.toLowerCase().startsWith(p));
            const mode = PREFIXES[prefix];
            if (mode && (mode !== Mode.CLIPBOARD || this.clipboard)) {
                this.setMode(mode, text.slice(prefix.length));
                return;
            }
        }
        this._search();
    }

    _search() {
        if (!this.visible)
            return;
        const query = this._text.text.trim();
        this._resettingScroll = true;
        this._kinetic.forEach(kinetic => kinetic.stop());
        this._scroll.vadjustment.value = 0;
        this._gridScroll.vadjustment.value = 0;
        this._resettingScroll = false;
        this._notice.visible = false; // (the Clipboard view's)
        switch (this._mode) {
        case Mode.APPS:
            this._showGrid(query);
            break;
        case Mode.CLIPBOARD:
            this._showClipboard(query);
            break;
        default:
            this._showSearch(query);
        }
        this._scroll.visible = this._mode !== Mode.APPS && this._results.length > 0;
        this._selected = -1;
        this._hideTooltip();
        // (the whole grid, unsearched: nothing chosen yet)
        const browsing = this._mode === Mode.APPS && !query;
        this._select(this._results.length > 0 && !browsing ? 0 : -1);
        this._refreshReveal();
    }

    _setList(rows) {
        this._list.destroy_all_children();
        for (const row of rows)
            this._list.add_child(row);
        this._results = rows;
    }

    // Apps matching the query, best first: by how well their name matches
    // (Items.matchTier(); a match on keywords or the like comes after the
    // name matches), then by GLib's grouping, then by use.
    _findApps(query, prepared) {
        const usage = Shell.AppUsage.get_default();
        const seen = new Set();
        const found = [];
        Shell.AppSystem.search(query).forEach((group, groupIndex) => {
            for (const id of group) {
                if (!id || seen.has(id))
                    continue;
                seen.add(id);
                const app = this._appSystem.lookup_app(id);
                if (!app || !this._parentalControls.shouldShowApp(app.app_info))
                    continue;
                let tier = Items.matchTier(app.get_name(), [], prepared);
                if (tier < 0)
                    tier = 2;
                found.push({app, tier, groupIndex});
            }
        });
        return found.sort((a, b) => a.tier - b.tier || a.groupIndex - b.groupIndex ||
            usage.compare(a.app.get_id(), b.app.get_id()));
    }

    _showSearch(query) {
        if (!query) {
            this._setList([]);
            return;
        }
        // A calculation's answer comes first.
        const answer = this._calculator ? Calc.evaluate(query) : null;
        const prepared = Items.prepareQuery(query);
        const apps = this._findApps(query, prepared).map(r => ({...r, kind: 0}));
        const items = this._items.all().map((item, order) => ({
            item,
            order,
            kind: 1,
            tier: Items.matchTier(item.name, item.keywords, prepared),
        })).filter(r => r.tier >= 0);
        // Apps first within a tier (sorted already), then the other items.
        const results = [...apps, ...items]
            .sort((a, b) => a.tier - b.tier || a.kind - b.kind)
            .slice(0, answer ? MAX_RESULTS - 1 : MAX_RESULTS);
        const rows = results.map(r => r.app ? this._appRow(r.app) : this._itemRow(r.item));
        if (answer)
            rows.unshift(this._calcRow(answer));
        this._setList(rows);
    }

    _calcRow(answer) {
        const row = new Result({
            calc: answer,
            icon: new St.Icon({
                style_class: 'turtle-spotlight-item-icon',
                icon_size: LIST_ICON_SIZE,
                icon_name: answer.conversion
                    ? 'turtle-convert-symbolic' : 'turtle-calculator-symbolic',
            }),
            name: answer.text,
            detail: answer.expression,
            tooltip: 'Copy to Clipboard',
        });
        row.button.connect('clicked', () => this._activate(row, false));
        row.connect('notify::hover', () => this._syncTooltip(row));
        this._addContextMenu(row, menu => this._fillCalcMenu(menu, answer));
        return row;
    }

    // Copy Result, Copy Equation, Open in Calculator.
    _fillCalcMenu(menu, answer) {
        menu.addAction('Copy Result', () => this._copyAnswer(answer.copy));
        menu.addAction('Copy Equation', () => this._copyAnswer(answer.equation));
        const calculator = this._appSystem.lookup_app(CALCULATOR_ID);
        if (!calculator)
            return;
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction('Open in Calculator', () => {
            this._closeAndLeaveOverview();
            this._openInCalculator(calculator, answer.input);
        });
    }

    _copyAnswer(text) {
        console.log('turtle-spotlight: copied a calculator answer');
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        this.close();
    }

    // Starts GNOME Calculator with the math (--equation), or just opens it.
    _openInCalculator(calculator, input) {
        const commandLine = calculator.app_info.get_commandline();
        if (input && commandLine) {
            try {
                const [, argv] = GLib.shell_parse_argv(commandLine.replace(/\s%[a-zA-Z]/g, ''));
                Util.spawn([...argv, `--equation=${input}`]);
                return;
            } catch (e) {
                logError(e, 'turtle-spotlight: opening Calculator');
            }
        }
        calculator.activate();
    }

    // An app's launcher shortcut: its Open one, else its New Window one.
    _appShortcut(app) {
        const launchers = Main.launchers;
        return launchers?.getAccel(app.get_id(), Launchers.OPEN) ??
            launchers?.getAccel(app.get_id(), Launchers.NEW_WINDOW) ?? null;
    }

    _appRow(app) {
        const row = new Result({
            app,
            icon: app.create_icon_texture(LIST_ICON_SIZE),
            name: app.get_name(),
            tooltip: app.get_description(),
            shortcut: Items.formatAccelerator(this._appShortcut(app)),
        });
        row.button.connect('clicked', () => this._activate(row, false));
        row.connect('notify::hover', () => this._syncTooltip(row));
        new AppDragSource(this, row.button, app, row.iconActor);
        this._addContextMenu(row, menu => this._fillAppMenu(menu, app));
        return row;
    }

    _itemRow(item) {
        const row = new Result({
            item,
            // (icon_name makes a gicon: setting both would clear it)
            icon: new St.Icon({
                style_class: 'turtle-spotlight-item-icon',
                icon_size: LIST_ICON_SIZE,
                ...item.gicon ? {gicon: item.gicon} : {icon_name: item.iconName},
            }),
            name: item.name,
            tooltip: item.description,
            shortcut: item.shortcut(),
        });
        row.button.connect('clicked', () => this._activate(row, false));
        row.connect('notify::hover', () => this._syncTooltip(row));
        if (item.binding?.available)
            this._addContextMenu(row, menu => this._fillShortcutItems(menu, this._itemTarget(item)));
        return row;
    }

    // --- context menus -------------------------------------------------

    // A menu (filled as it opens) on right click, or Menu / Shift+F10
    // while the result is chosen (_onKeyPress()).
    _addContextMenu(actor, fill) {
        defineLazyMenu(actor, () => this._makeMenu(actor, fill));
        const rightClick = new Clutter.ClickGesture();
        rightClick.set_recognize_on_press(true);
        rightClick.set_required_button(Clutter.BUTTON_SECONDARY);
        rightClick.connect('recognize', () => {
            this._hideTooltip();
            actor.menu.open(true);
        });
        actor.add_action(rightClick);
    }

    _fillAppMenu(menu, app) {
        const id = app.get_id();
        const favorites = AppFavorites.getAppFavorites();
        if (global.settings.is_writable('favorite-apps') &&
            this._parentalControls.shouldShowApp(app.app_info)) {
            const pinned = favorites.isFavorite(id);
            menu.addAction(pinned ? 'Unpin from Dock' : 'Pin to Dock', () => {
                if (pinned)
                    favorites.removeFavorite(id);
                else
                    favorites.addFavorite(id);
            });
        }
        this._fillShortcutItems(menu, {
            name: app.get_name(),
            gicon: app.get_icon(),
            // (Set Shortcut… sets its Open launcher)
            binding: Main.launchers?.binding(id, Launchers.OPEN) ?? null,
        });
        const showFile = !!desktopFilePath(app);
        const software = hasSoftware();
        if (showFile || software)
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (showFile) {
            menu.addAction('Show Desktop File', () => {
                this._closeAndLeaveOverview();
                showDesktopFile(app);
            });
        }
        if (software) {
            menu.addAction('Open in Software', () => {
                this._closeAndLeaveOverview();
                openInSoftware(app);
            });
        }
    }

    _itemTarget(item) {
        return {
            name: item.name,
            ...item.gicon ? {gicon: item.gicon} : {iconName: item.iconName},
            binding: item.binding,
        };
    }

    // Set Shortcut… (or Change Shortcut…) and Remove Shortcut.
    _fillShortcutItems(menu, target) {
        if (!target.binding?.available)
            return;
        const current = target.binding.get();
        // (once the menu has closed and given its grab back)
        menu.addAction(current ? 'Change Shortcut…' : 'Set Shortcut…',
            () => global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._startCapture(target);
                return GLib.SOURCE_REMOVE;
            }));
        if (current) {
            menu.addAction('Remove Shortcut', () => {
                console.log(`turtle-spotlight: removed the shortcut of ${target.name}`);
                target.binding.set(null);
                this._refreshResults();
            });
        }
    }

    // Rebuilds the results after a shortcut changed (not from inside a
    // menu's activation), keeping the text and the choice.
    _refreshResults() {
        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (!this.visible || this._capture || this._drag || this._mode === Mode.CLIPBOARD)
                return GLib.SOURCE_REMOVE;
            const selected = this._selected;
            this._search();
            if (selected >= 0 && selected < this._results.length)
                this._select(selected);
            return GLib.SOURCE_REMOVE;
        });
    }

    // --- recording a shortcut (Set Shortcut…) --------------------------

    _buildCapturePanel() {
        this._capturePanel = new St.BoxLayout({
            style_class: 'turtle-spotlight-capture',
            orientation: Clutter.Orientation.VERTICAL,
            visible: false,
        });
        this._captureKeys = new St.Label({
            style_class: 'turtle-spotlight-capture-keys',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._captureHint = new St.Label({
            style_class: 'turtle-spotlight-capture-hint',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._captureHint.clutter_text.line_wrap = true;
        this._capturePanel.add_child(this._captureKeys);
        this._capturePanel.add_child(this._captureHint);
        this._box.add_child(this._capturePanel);
    }

    // Whether Spotlight is recording a shortcut (tests).
    get capturing() {
        return this._capture !== null;
    }

    // target: {name, gicon | iconName, binding (shortcuts.js)}.
    _startCapture(target) {
        if (!this.isOpen || this._capture)
            return;
        console.log(`turtle-spotlight: recording a shortcut for ${target.name}`);
        this._hideTooltip();
        this._capture = {
            target,
            mode: this._mode,
            text: this._text.text,
            pending: null, // {accel, conflict}: waiting for Enter
            // No shell or window manager shortcut while recording: they'd
            // run instead of being recorded.
            grab: Main.pushModal(this, {actionMode: Shell.ActionMode.NONE}),
        };
        this._entry.grab_key_focus();
        this._settingText = true;
        this._text.text = '';
        this._settingText = false;
        this._entry.hint_text = `Shortcut for ${target.name}`;
        if (target.gicon)
            this._modeIcon.gicon = target.gicon;
        else
            this._modeIcon.icon_name = target.iconName ?? 'preferences-desktop-keyboard-shortcuts-symbolic';
        this._moreButton.visible = false;
        this._appsPanel.visible = false;
        this._scroll.visible = false;
        this._notice.visible = false;
        this._capturePanel.visible = true;
        this._showCapture(Items.formatAccelerator(target.binding.get()) ?? 'No Shortcut',
            'Press the new shortcut · Backspace removes it · Esc cancels');
        this._layout();
    }

    _showCapture(keys, hint) {
        this._captureKeys.text = keys;
        this._captureHint.text = hint;
    }

    // Ends recording, back to the results (as they were).
    _endCapture() {
        const capture = this._capture;
        if (!capture)
            return;
        this._capture = null;
        Main.popModal(capture.grab);
        this._capturePanel.visible = false;
        this._modeIcon.gicon = null;
        if (this.isOpen) {
            this._entry.grab_key_focus();
            this.setMode(capture.mode, capture.text);
        }
    }

    _setCaptured(accel, conflict = null) {
        const {target} = this._capture;
        conflict?.remove();
        target.binding.set(accel);
        console.log(`turtle-spotlight: shortcut of ${target.name}: ${accel ?? 'none'}${
            conflict ? ` (replacing ${conflict.name}'s)` : ''}`);
        this._endCapture();
    }

    _captureKey(keys) {
        const [, symbol, keycode] = keys.get_key();
        const [, pressed, latched] = keys.get_state();
        const mods = Shortcuts.shortcutModifiers(pressed | latched);
        const capture = this._capture;
        if (Shortcuts.isModifierKey(symbol)) {
            this._showCapture(Shortcuts.heldLabel(symbol, mods), this._captureHint.text);
            return Clutter.EVENT_STOP;
        }
        if (mods === 0) {
            switch (symbol) {
            case Clutter.KEY_Escape:
                this._endCapture();
                return Clutter.EVENT_STOP;
            case Clutter.KEY_BackSpace:
                this._setCaptured(null);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_Return:
            case Clutter.KEY_KP_Enter:
            case Clutter.KEY_ISO_Enter:
                if (capture.pending)
                    this._setCaptured(capture.pending.accel, capture.pending.conflict);
                return Clutter.EVENT_STOP;
            }
        }
        capture.pending = null;
        const accel = Shortcuts.acceleratorFor(symbol, mods);
        const label = Items.formatAccelerator(accel) ?? '';
        if (!accel || !Shortcuts.isValidShortcut(symbol, mods)) {
            this._showCapture(label, 'Use Ctrl, Alt or Super with the key · Esc cancels');
            return Clutter.EVENT_STOP;
        }
        const conflict = Shortcuts.findConflict(accel, capture.target.binding, keycode);
        if (conflict) {
            capture.pending = {accel, conflict};
            this._showCapture(label,
                `Already used by ${conflict.name} · Enter replaces it · Esc cancels`);
            return Clutter.EVENT_STOP;
        }
        this._setCaptured(accel);
        return Clutter.EVENT_STOP;
    }

    // --- the app grid ----------------------------------------------------

    _ensureGrid() {
        if (this._gridItems)
            return;
        this._gridItems = new Map();
        this._recentItems = new Map();
        this._appCategories = new Map();
        const apps = this._appSystem.get_installed()
            .filter(info => this._parentalControls.shouldShowApp(info))
            .map(info => this._appSystem.lookup_app(info.get_id()))
            .filter(app => app);
        this._allApps = apps.sort((a, b) => a.get_name().localeCompare(b.get_name()));
        for (const app of apps) {
            this._gridItem(app);
            const categories = (app.app_info.get_categories() ?? '').split(';');
            this._appCategories.set(app.get_id(), new Set(CATEGORIES
                .filter(c => c.categories.some(name => categories.includes(name)))
                .map(c => c.id)));
        }
        this._syncCategories();
    }

    // The app's item in the grid (cache: this._gridItems), or in the row of
    // recent apps (this._recentItems; an app can show in both).
    _gridItem(app, cache = this._gridItems) {
        let item = cache.get(app.get_id());
        if (!item) {
            item = new GridItem(app);
            item.connect('clicked', () => this._activate(item, false));
            new AppDragSource(this, item, app, item.iconActor);
            this._addContextMenu(item, menu => this._fillAppMenu(menu, app));
            cache.set(app.get_id(), item);
        }
        return item;
    }

    // The row of recent apps: the latest launched first, a row's worth,
    // without the apps pinned to the dock unless asked.
    _recentRow() {
        if (!this._showRecents)
            return [];
        const favorites = AppFavorites.getAppFavorites();
        const apps = [];
        for (const id of this._recentApps.ids) {
            if (apps.length === GRID_COLUMNS)
                break;
            if (!this._recentDockApps && favorites.isFavorite(id))
                continue;
            const app = this._appSystem.lookup_app(id);
            if (app && this._gridItems.has(id))
                apps.push(app);
        }
        return apps;
    }

    _destroyGrid() {
        this._clearGridRows();
        if (this._results.some(r => r instanceof GridItem)) {
            this._results = [];
            this._selected = -1;
        }
        for (const item of this._gridItems?.values() ?? [])
            item.destroy();
        for (const item of this._recentItems?.values() ?? [])
            item.destroy();
        this._gridItems = null;
        this._recentItems = null;
    }

    // Empties the rows, keeping the (cached) items.
    _clearGridRows() {
        for (const row of this._grid.get_children())
            row.remove_all_children();
        this._grid.destroy_all_children();
    }

    _showGrid(query) {
        this._ensureGrid();
        let apps = query
            ? this._findApps(query, Items.prepareQuery(query)).map(r => r.app)
            : this._allApps;
        if (this._category) {
            apps = apps.filter(app =>
                this._appCategories.get(app.get_id())?.has(this._category));
        }
        this._clearGridRows();
        this._gridRows = [];
        const results = [];
        const addRow = (items, styleClass = 'turtle-spotlight-grid-row') => {
            const row = new St.BoxLayout({style_class: styleClass});
            for (const item of items) {
                item.selected = false;
                row.add_child(item);
            }
            this._grid.add_child(row);
            this._gridRows.push([results.length, items.length]);
            results.push(...items);
        };
        const recents = !query && !this._category && apps.length > 0
            ? this._recentRow() : [];
        if (recents.length > 0) {
            addRow(recents.map(app => this._gridItem(app, this._recentItems)),
                'turtle-spotlight-grid-row turtle-spotlight-recents');
            this._grid.add_child(new St.Widget({style_class: 'turtle-spotlight-grid-divider'}));
        }
        const items = apps.map(app => this._gridItem(app));
        for (let i = 0; i < items.length; i += GRID_COLUMNS)
            addRow(items.slice(i, i + GRID_COLUMNS));
        this._results = results;
        this._gridScroll.visible = results.length > 0;
        this._gridEmpty.visible = results.length === 0;
    }

    // The grid result above or below (down) result index, in the same
    // column or the row's last; the first or the last result past the
    // grid's top or bottom.
    _gridStep(index, down) {
        const rows = this._gridRows;
        const r = rows.findIndex(([first, length]) => index < first + length);
        const target = rows[r + (down ? 1 : -1)];
        if (r < 0 || !target)
            return down ? this._results.length - 1 : 0;
        const [first, length] = target;
        return first + Math.min(index - rows[r][0], length - 1);
    }

    // --- the clipboard ---------------------------------------------------

    _showClipboard(query) {
        const clipboard = this.clipboard;
        const folded = Items.fold(query);
        const items = clipboard.enabled || clipboard.items.length > 0
            ? clipboard.items.filter(item => !folded ||
                Items.fold(item.isImage ? imageTitle(item) : item.text).includes(folded))
            : [];
        this._setList(items.map(item => this._clipRow(item)));

        let notice = null;
        if (!clipboard.enabled)
            notice = 'Clipboard history is off';
        else if (clipboard.paused)
            notice = 'Paused: new copies aren’t saved';
        else if (clipboard.items.length === 0)
            notice = 'Copied text shows here';
        this._notice.text = notice ?? '';
        this._notice.visible = !!notice;
    }

    _clipRow(item) {
        let icon, name, description;
        if (item.isImage) {
            icon = this._clipImage(item);
            name = imageTitle(item);
            description = [
                item.width ? `${item.width} × ${item.height}` : null,
                item.size ? formatSize(item.size) : null,
            ].filter(s => s).join(' · ');
        } else {
            icon = null; // (text needs no icon)
            // (every kind of line break: a label would show it)
            const lines = item.text.split(/\r\n|[\n\r\v\f\x85\u2028\u2029]/);
            name = (lines.find(l => l.trim()) ?? '').trim().slice(0, 200);
            description = lines.length > 1 ? `${lines.length} lines` : null;
        }
        const row = new Result({item, icon, name, description, pinned: item.pinned, menu: true});
        row.button.connect('clicked', () => this._activate(row, false));

        // (destroyed with moreButton, _makeMenu())
        defineLazyMenu(row, () => {
            const menu = this._makeMenu(row.moreButton, m => {
                m.addAction(item.pinned ? 'Unpin' : 'Pin',
                    () => this.clipboard.setPinned(item, !item.pinned));
                m.addAction('Delete', () => this.clipboard.remove(item));
            }, row);
            menu.connect('open-state-changed', () => row._syncMore());
            return menu;
        });
        row.moreButton.connect('clicked', () => row.menu.toggle());
        const rightClick = new Clutter.ClickGesture();
        rightClick.set_recognize_on_press(true);
        rightClick.set_required_button(Clutter.BUTTON_SECONDARY);
        rightClick.connect('recognize', () => row.menu.open(true));
        row.add_action(rightClick);
        return row;
    }

    // An image item's thumbnail (a generic icon if it can't be read).
    _clipImage(item) {
        const image = new St.Bin({style_class: 'turtle-spotlight-clip-image'});
        image.set_content_gravity(Clutter.ContentGravity.RESIZE_ASPECT);
        let destroyed = false;
        image.connect('destroy', () => (destroyed = true));
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        item.loadThumbnail(CLIP_IMAGE_SIZE * scaleFactor, content => {
            if (destroyed)
                return;
            if (content) {
                image.set_content(content);
            } else {
                image.set_child(new St.Icon({
                    icon_name: 'image-x-generic-symbolic',
                    icon_size: CLIP_IMAGE_SIZE / 2,
                }));
            }
        });
        return image;
    }

    // Rebuilds the clipboard list after the history changed (not from
    // inside a menu's activation), keeping the selection's place.
    _queueRefresh() {
        if (this._refreshQueued)
            return;
        this._refreshQueued = true;
        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._refreshQueued = false;
            if (!this.visible || this._mode !== Mode.CLIPBOARD || this._drag)
                return GLib.SOURCE_REMOVE;
            const selected = this._selected;
            const item = this._results[selected]?.item;
            this._showClipboard(this._text.text.trim());
            this._scroll.visible = this._results.length > 0;
            this._selected = -1;
            // The same item, wherever it is now; else what took its place.
            const index = this._results.findIndex(r => item && r.item === item);
            this._select(index >= 0 ? index
                : Math.min(Math.max(selected, 0), this._results.length - 1));
            return GLib.SOURCE_REMOVE;
        });
    }

    // --- choosing ----------------------------------------------------------

    _select(index) {
        if (this._selected >= 0)
            this._results[this._selected].selected = false;
        this._selected = index;
        if (index < 0)
            return;
        const result = this._results[index];
        result.selected = true;
        if (result.has_allocation() && result.get_parent()?.has_allocation()) {
            ensureActorVisibleInScrollView(
                this._mode === Mode.APPS ? this._gridScroll : this._scroll, result);
        }
    }

    _activateSelected(newWindow) {
        const result = this._results[this._selected];
        if (result)
            this._activate(result, newWindow);
    }

    _activate(result, newWindow) {
        if (result.app) {
            const {app} = result;
            console.log(`turtle-spotlight: open ${app.get_id()}` +
                `${newWindow ? ' (new window)' : ''}, ${app.get_n_windows()} windows`);
            this._closeAndLeaveOverview();
            if (newWindow && app.can_open_new_window())
                app.open_new_window(-1);
            else
                app.activate();
        } else if (result.calc) {
            this._copyAnswer(result.calc.copy);
        } else if (this._mode === Mode.CLIPBOARD) {
            this.clipboard.select(result.item);
            this.close();
        } else {
            const {item} = result;
            console.log(`turtle-spotlight: ${item.id}`);
            if (item.keepOpen) {
                item.activate();
                return;
            }
            this.close(false);
            item.activate();
        }
    }

    _onKeyPress(keys) {
        this._hideTooltip();
        if (this._capture)
            return this._captureKey(keys);
        const [, symbol] = keys.get_key();
        const [, pressed, latched, locked] = keys.get_state();
        const ctrl = (pressed | latched | locked) & Clutter.ModifierType.CONTROL_MASK;
        const n = this._results.length;
        const grid = this._mode === Mode.APPS;
        // (delta: ±1, or ±GRID_COLUMNS for a grid row up or down)
        const move = delta => {
            if (n > 0 && this._selected < 0)
                this._select(delta > 0 || grid ? 0 : n - 1);
            else if (n > 0)
                this._select(grid && Math.abs(delta) > 1
                    ? this._gridStep(this._selected, delta > 0)
                    : (this._selected + delta + n) % n);
            return Clutter.EVENT_STOP;
        };
        switch (symbol) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_BackSpace:
            if (this._mode !== Mode.SEARCH && this._text.text === '') {
                this.setMode(Mode.SEARCH);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        case Clutter.KEY_Up:
        case Clutter.KEY_KP_Up:
            return move(grid ? -GRID_COLUMNS : -1);
        case Clutter.KEY_Down:
        case Clutter.KEY_KP_Down:
            return move(grid ? GRID_COLUMNS : 1);
        case Clutter.KEY_ISO_Left_Tab:
            return move(-1);
        case Clutter.KEY_Tab:
            return move(1);
        case Clutter.KEY_Left:
        case Clutter.KEY_KP_Left:
            return grid ? move(-1) : Clutter.EVENT_PROPAGATE;
        case Clutter.KEY_Right:
        case Clutter.KEY_KP_Right:
            return grid ? move(1) : Clutter.EVENT_PROPAGATE;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_ISO_Enter:
            this._activateSelected(!!ctrl);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Menu:
        case Clutter.KEY_F10: {
            const shift = (pressed | latched | locked) & Clutter.ModifierType.SHIFT_MASK;
            const menu = this._results[this._selected]?.menu;
            if ((symbol === Clutter.KEY_F10 && !shift) || !menu)
                return Clutter.EVENT_PROPAGATE;
            menu.open(true);
            menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
            return Clutter.EVENT_STOP;
        }
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    _onOutsidePress(event) {
        if (!this.isOpen)
            return Clutter.EVENT_PROPAGATE;
        const point = new Graphene.Point({x: event.get_coords()[0], y: event.get_coords()[1]});
        if ([this._box, this._appsPanel].some(box =>
            box.visible && box.get_transformed_extents().contains_point(point)))
            return Clutter.EVENT_PROPAGATE;
        this.close();
        return Clutter.EVENT_STOP;
    }

    // --- dragging apps out (AppDragSource) ---------------------------------

    // Spotlight gets out of the way: the dock comes up (item-drag-begin),
    // the workspace indicator and pills drop their strip for it
    // (windowDrop.js), and the desktop takes it outside the overview.
    _dragBegin(source, draggable) {
        console.log(`turtle-spotlight: dragging ${source.app.get_id()}`);
        this._drag = {source};
        this._hideTooltip();
        this._openMenu?.close(false);
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        Main.overview.beginItemDrag(source);
        if (!Main.overview.visible) {
            this._drag.desktop = new DockApps.DesktopDropTarget();
            Main.windowDrop?.beginShellDrag(null, () => draggable._dragActor);
        }
        // After DND has placed its drag actor over the source's icon.
        global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (this._drag?.source === source)
                this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Dropped: Spotlight is done; else it comes back.
    _dragEnd(source, dropped) {
        if (this._drag?.source !== source)
            return;
        Main.overview.endItemDrag(source);
        Main.windowDrop?.endShellDrag(dropped);
        this._drag.desktop?.destroy();
        this._drag = null;
        console.log(`turtle-spotlight: drag ${dropped ? 'dropped' : 'cancelled'}`);
        // (nor back over the lock screen)
        if (dropped || !Main.sessionMode.hasOverview) {
            this._finishClose();
            return;
        }
        this.show();
        this._setProgress(1);
        this._takeGrab();
        // The results went meanwhile (apps changed, _refreshResults()).
        if (this._results.length === 0)
            this._search();
    }
});
