// turtle-shell: Spotlight, a small search box for launching apps.
//
// Opened by Super+Space, a 3-finger swipe down on the desktop (followed 1:1,
// overview.js), Super+A and the dock's Show Apps button, or by typing in the
// overview (searchController.js). From the keyboard it shows on the monitor
// of the focused window; from the swipe or the dock, on the monitor with the
// pointer. Type to search apps; the top result is selected, Up/Down/Tab
// choose another (only the keyboard selects; the pointer doesn't), Enter
// opens it (Ctrl+Enter opens a new window), a click on a result opens that
// one. Escape, a click outside or a 3-finger swipe up (followed 1:1) closes
// it. Apps only for now.
//
// On in the turtle session mode ("spotlight": true) and in tests with
// TURTLE_SPOTLIGHT=1. Needs the org.gnome.shell.turtle schema for its
// keybindings; keyboard layouts then switch with Ctrl+Super+Space
// (status/keyboard.js).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from '../main.js';
import * as ParentalControlsManager from '../../misc/parentalControlsManager.js';
import * as ShellEntry from '../shellEntry.js';
import * as SwipeTracker from '../swipeTracker.js';
import * as Blur from './blur.js';

export const SCHEMA = 'org.gnome.shell.turtle';
const MAX_RESULTS = 8;
const OPEN_TIME = 150;
const CLOSE_TIME = 100;
const CLOSED_SCALE = 0.96;
const TOP_RATIO = 0.2; // the box's top, as a fraction of the monitor height

// Whether this session uses Spotlight (decided once, at startup).
export function isEnabled() {
    if (!Main.sessionMode.hasOverview)
        return false;
    if (!Main.sessionMode.spotlight && GLib.getenv('TURTLE_SPOTLIGHT') !== '1')
        return false;
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
    return !!schema?.has_key('toggle-spotlight');
}

const Result = GObject.registerClass(
class SpotlightResult extends St.Button {
    constructor(app) {
        super({
            style_class: 'turtle-spotlight-result',
            x_expand: true,
            can_focus: false,
            // Only the keyboard selects (Spotlight._select()): a result
            // appearing under a resting pointer must not take the selection.
            track_hover: false,
        });
        this.app = app;

        const box = new St.BoxLayout({
            style_class: 'turtle-spotlight-result-box',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        box.add_child(app.create_icon_texture(32));
        const labels = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        labels.add_child(new St.Label({
            style_class: 'turtle-spotlight-name',
            text: app.get_name(),
        }));
        const description = app.get_description();
        if (description) {
            labels.add_child(new St.Label({
                style_class: 'turtle-spotlight-description',
                text: description,
            }));
        }
        box.add_child(labels);
        this.set_child(box);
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
// heavier shadow, so it changed as soon as results made the box taller. Here it is always made from the box's actual shape
// (StShadowHelper, as St does for text and icon shadows), whatever its
// size. The frame's padding (_spotlight.scss) holds the shadow, so its
// allocation, and so its paint volume, covers it.
//
// With blur (blur.js) the box is translucent, and a shadow painted under it
// would darken its blur: blur.js paints the same shadow outside it only.
const Frame = GObject.registerClass(
class SpotlightFrame extends St.Widget {
    constructor(box) {
        super({
            style_class: 'turtle-spotlight-frame',
            layout_manager: new Clutter.BinLayout(),
        });
        this._shadowBox = box;
        this._shadowHelper = null;
        this.add_child(box);
    }

    vfunc_style_changed() {
        super.vfunc_style_changed();
        const shadow = this.get_theme_node().get_shadow('-turtle-box-shadow');
        this._shadowHelper = null;
        if (Blur.getManager()) {
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            const {color} = shadow ?? {};
            Blur.track(this._shadowBox, Blur.Group.POPUPS, {
                shadow: shadow ? {
                    x: shadow.xoffset / scaleFactor,
                    y: shadow.yoffset / scaleFactor,
                    blur: shadow.blur / scaleFactor,
                    spread: shadow.spread / scaleFactor,
                    color: [color.red / 255, color.green / 255,
                        color.blue / 255, color.alpha / 255],
                } : null,
            });
        } else if (shadow) {
            this._shadowHelper = St.ShadowHelper.new(shadow);
        }
    }

    vfunc_paint_node(node, paintContext) {
        const box = this._shadowBox;
        if (this._shadowHelper && box.has_allocation()) {
            this._shadowHelper.update(box, paintContext);
            this._shadowHelper.paint(node, box.get_allocation_box(),
                this.get_paint_opacity());
        }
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
        this._results = [];
        this._selected = -1;
        this._grab = null;
        this._gesture = false;
        this._opening = false;

        this._box = new St.BoxLayout({
            style_class: 'turtle-spotlight',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        // The frame (the box and its shadow) fades, scales and moves.
        this._frame = new Frame(this._box);
        this._frame.set_pivot_point(0.5, 0);
        this.add_child(this._frame);

        this._entry = new St.Entry({
            style_class: 'turtle-spotlight-entry',
            hint_text: _('Search apps'),
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({
                style_class: 'turtle-spotlight-entry-icon',
                icon_name: 'edit-find-symbolic',
            }),
        });
        ShellEntry.addContextMenu(this._entry);
        this._box.add_child(this._entry);
        this._text = this._entry.clutter_text;
        this._text.connect('text-changed', () => this._search());
        this._text.connect('activate', () => this._activateSelected(false));

        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._onKeyPress(keys));
        this._text.add_action(keys);

        this._list = new St.BoxLayout({
            style_class: 'turtle-spotlight-results',
            orientation: Clutter.Orientation.VERTICAL,
            visible: false,
        });
        this._box.add_child(this._list);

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
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
        this._swipeEnabled = schema?.has_key('spotlight-swipe-enabled')
            ? this._settings.get_boolean('spotlight-swipe-enabled')
            : true;
        if (schema?.has_key('spotlight-swipe-enabled')) {
            this._settings.connectObject('changed::spotlight-swipe-enabled', () => {
                this._swipeEnabled = this._settings.get_boolean('spotlight-swipe-enabled');
            }, this);
        }

        Main.wm.addKeybinding('toggle-spotlight',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => {
                if (this.isOpen)
                    this.close();
                else if (Main.actionMode & (Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW))
                    this.open();
            });

        Main.sessionMode.connect('updated', () => {
            if (!Main.sessionMode.hasOverview)
                this.close(false);
        });
        Main.layoutManager.connect('monitors-changed', () => this.close(false));
    }

    get isOpen() {
        return this._grab !== null;
    }

    get swipeEnabled() {
        return this._swipeEnabled;
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    // params.text: text to start with (typing in the overview).
    // params.atPointer: open on the monitor with the pointer (a click),
    // instead of the one with the focused window (the keyboard).
    open(params = {}) {
        const {text = '', atPointer = false} = params;
        if (this.isOpen) {
            if (text)
                this._setText(text);
            return true;
        }
        if (!this._prepare(atPointer))
            return false;
        if (!this._takeGrab()) {
            this._finishClose();
            return false;
        }
        this._setText(text);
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
        Main.popModal(this._grab);
        this._grab = null;
        if (animate && St.Settings.get().enable_animations)
            this._animateTo(0, CLOSE_TIME, () => this._finishClose());
        else
            this._finishClose();
    }

    // --- 1:1 swipe (overview.js) -------------------------------------------

    // progress: 0 (closed) .. 1 (open).
    gestureProgress(progress) {
        if (!this._gesture) {
            if (this.isOpen || progress <= 0 || !this._prepare(true))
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
        this._setText('');
        this._animateTo(1, duration);
    }

    // A swipe up while open: progress -1 (open) .. 0 (closed), the overview
    // gesture's scale (overviewControls.js gestureBegin(): Spotlight is -1).
    _swipeBegin(tracker) {
        if (!this.isOpen)
            return;
        this._frame.remove_all_transitions();
        tracker.confirmSwipe(global.screen_height, [-1, 0],
            -this._frame.opacity / 255, -1);
    }

    _swipeUpdate(_tracker, progress) {
        if (this.isOpen)
            this._setProgress(-progress);
    }

    _swipeEnd(_tracker, duration, endProgress) {
        // Closed some other way meanwhile (Escape): close() took over.
        if (!this.isOpen)
            return;
        if (endProgress < 0) {
            this._animateTo(1, duration);
            return;
        }
        Main.popModal(this._grab);
        this._grab = null;
        this._animateTo(0, duration, () => this._finishClose());
    }

    // --- internals ---------------------------------------------------------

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

    _prepare(atPointer = false) {
        const monitor = this._monitor(atPointer);
        if (!monitor)
            return false;
        this._frame.remove_all_transitions();
        this.get_parent().set_child_above_sibling(this, null);
        this.show();
        // The frame's padding around the box holds its shadow.
        const node = this._frame.get_theme_node();
        const left = node.get_padding(St.Side.LEFT);
        const top = node.get_padding(St.Side.TOP);
        const [, width] = this._box.get_preferred_width(-1);
        this._frame.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2 - left),
            Math.round(monitor.y + monitor.height * TOP_RATIO) - top);
        this._setProgress(0);
        return true;
    }

    _takeGrab() {
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        this._entry.grab_key_focus();
        this.emit('opened');
        return true;
    }

    _setProgress(progress) {
        this._frame.opacity = Math.round(255 * Math.clamp(progress, 0, 1));
        const scale = CLOSED_SCALE + (1 - CLOSED_SCALE) * Math.clamp(progress, 0, 1);
        this._frame.set_scale(scale, scale);
    }

    _animateTo(progress, duration, onComplete) {
        const scale = CLOSED_SCALE + (1 - CLOSED_SCALE) * progress;
        this._frame.ease({
            opacity: Math.round(255 * progress),
            scale_x: scale,
            scale_y: scale,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: finished => {
                if (finished)
                    onComplete?.();
            },
        });
    }

    _finishClose() {
        this._frame.remove_all_transitions();
        this.hide();
        this._setText('');
        this.emit('closed');
    }

    _setText(text) {
        this._text.text = text;
        this._text.set_selection(text.length, text.length);
        this._search();
    }

    _search() {
        const query = this._text.text.trim();
        const apps = query ? this._findApps(query) : [];
        this._list.destroy_all_children();
        this._results = apps.map(app => {
            const row = new Result(app);
            row.connect('clicked', () => this._activate(app, false));
            this._list.add_child(row);
            return row;
        });
        this._list.visible = this._results.length > 0;
        this._selected = -1;
        this._select(this._results.length > 0 ? 0 : -1);
    }

    // As the overview's app search (appDisplay.js AppSearchProvider):
    // groups by match quality, each sorted by use.
    _findApps(query) {
        const usage = Shell.AppUsage.get_default();
        const ids = [];
        for (const group of Shell.AppSystem.search(query)) {
            ids.push(...group.filter(id => {
                const app = this._appSystem.lookup_app(id);
                return app && this._parentalControls.shouldShowApp(app.app_info);
            }).sort((a, b) => usage.compare(a, b)));
            if (ids.length >= MAX_RESULTS)
                break;
        }
        return ids.slice(0, MAX_RESULTS).map(id => this._appSystem.lookup_app(id));
    }

    _select(index) {
        if (this._selected >= 0)
            this._results[this._selected].selected = false;
        this._selected = index;
        if (index >= 0)
            this._results[index].selected = true;
    }

    _activateSelected(newWindow) {
        const row = this._results[this._selected];
        if (row)
            this._activate(row.app, newWindow);
    }

    _activate(app, newWindow) {
        console.log(`turtle-spotlight: open ${app.get_id()}` +
            `${newWindow ? ' (new window)' : ''}, ${app.get_n_windows()} windows`);
        this.close(false);
        if (Main.overview.visible)
            Main.overview.hide();
        if (newWindow && app.can_open_new_window())
            app.open_new_window(-1);
        else
            app.activate();
    }

    _onKeyPress(keys) {
        const [, symbol] = keys.get_key();
        const [, pressed, latched, locked] = keys.get_state();
        const ctrl = (pressed | latched | locked) & Clutter.ModifierType.CONTROL_MASK;
        const n = this._results.length;
        switch (symbol) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_KP_Up:
        case Clutter.KEY_ISO_Left_Tab:
            if (n > 0)
                this._select((this._selected - 1 + n) % n);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_KP_Down:
        case Clutter.KEY_Tab:
            if (n > 0)
                this._select((this._selected + 1) % n);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_ISO_Enter:
            this._activateSelected(!!ctrl);
            return Clutter.EVENT_STOP;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    _onOutsidePress(event) {
        if (!this.isOpen)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const box = this._box.get_transformed_extents();
        if (box.contains_point(new Graphene.Point({x, y})))
            return Clutter.EVENT_PROPAGATE;
        this.close();
        return Clutter.EVENT_STOP;
    }
});
