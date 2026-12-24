// turtle-shell: arranging controls: Edit Mode, Super+drag and right clicks.
//
// Input: capture-phase gestures on the top bar, the quick settings grid and
// the Controls Palette claim the presses meant for us before the buttons
// under them see them (a recognizing gesture takes the press away from every
// other gesture and actor):
//  - secondary button: the context menu (contextMenu.js);
//  - Super + primary: drag a control to reorder it within the top bar or
//    within quick settings;
//  - in Edit Mode, any primary press or finger: drag (nothing gets
//    activated).
// App indicator icons keep their own right click (the app's menu); in Edit
// Mode the App Indicators box is dragged as a whole.
//
// Edit Mode (Edit Layout… in a context menu): quick settings opens and stays
// open (taken out of the panel's menu manager, whose grab would only let it
// get input), one modal grab covers the whole UI group (bar, quick settings
// and the palette), the bar is held shown and black (panelLook.holdReveal()),
// everything else is dimmed, the top bar's controls are highlighted and a
// floating, blurred Controls Palette lists every control in sections
// (categories.js), searchable; one an extension adds says which on hover.
// Placed controls that are hidden right now (no device, nothing
// recording…) show greyed out where they are. Hovering a top bar control,
// a top row button, a 1×1 tile or a slider row shows its name right away
// (2×1 tiles show it already; no tooltips while dragging). Dragging from the palette
// adds a control to the top bar or quick settings (keeping its other place),
// dragging between them moves it, and dropping it off them (on the palette
// or the desktop) removes it from where it came from. Over a place it can't
// go, the cursor says so and a tooltip says why. Escape, Done, the lock
// screen or a system modal dialog end it.
//
// A drag shows its drop as it goes: the top bar and quick settings are laid
// out as if it dropped there (registry.preview()), with the control dimmed
// where it would land, and the drop saves that. Drops are hit-tested
// geometrically against that layout (dnd.js picks with PickMode.ALL, which
// decorations would swallow), in the zone under the pointer; over the
// dimmed control, it stays. In a row (the top bar, quick settings' top row)
// it goes before the first other item whose middle the pointer is before.
// In the grid it takes the place of the item under the pointer (the items
// in between shift along by one), past the last item it goes last, and
// between items nothing changes. A new drop is only shown if, laid out,
// it's still the drop under the pointer: tiles of different widths (a
// slider row is a whole row) can wrap other items under the pointer, and
// the layout would flip back and forth under a still pointer.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from '../../main.js';
import * as Blur from '../blur.js';

import {CATEGORIES, categoryOf, rankOf} from './categories.js';
import {Zone} from './control.js';
import {eventButton, superHeld} from './contextMenu.js';
import {PANEL_ZONES, QS_ZONES, SPACER_ID, TRAY_ID} from './registry.js';
import {addTextTooltip, bindIcon, blockTooltips, setTooltipsInstant} from './views.js';

const HOLD_TOKEN = 'turtle-edit-mode';
const DRAG_OPACITY = 220;
const SOURCE_OPACITY = 90;
const PALETTE_COLUMNS = 6;
// Room left around the palette when it's as tall as the screen allows.
const PALETTE_MARGIN = 48;
const DIM_DURATION = 200;

/**
 * @param {Clutter.Actor} actor
 * @returns {{x: number, y: number, width: number, height: number}}
 */
function rectOf(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {x, y, width, height};
}

function contains(rect, x, y) {
    return x >= rect.x && x < rect.x + rect.width &&
        y >= rect.y && y < rect.y + rect.height;
}

/**
 * @param {Clutter.Gesture} gesture
 * @returns {[Clutter.Event, Clutter.Actor]} its press and the actor under it
 */
function pressOf(gesture) {
    const event = gesture.get_point_event(0);
    return [event, event ? global.stage.get_event_actor(event) : null];
}

/**
 * @param {{id: string, actor: Clutter.Actor}[]} views - a zone's views, in order
 * @param {string} id - the dragged control (skipped)
 * @param {Function} isBefore - whether the pointer is before a view's rect
 * @returns {string|null} the id of the first view the pointer is before, or
 *   null (the end of the zone)
 */
function beforeIdAt(views, id, isBefore) {
    return views.find(v => v.id !== id && isBefore(rectOf(v.actor)))?.id ?? null;
}

function sameTarget(a, b) {
    return a?.zone === b?.zone && a?.beforeId === b?.beforeId &&
        a?.remove === b?.remove && a?.invalid === b?.invalid;
}

/**
 * @param {object|null} target - what Editor.dropTarget() returned
 * @returns {boolean} whether dropping there changes the layout
 */
function isDrop(target) {
    return !!target && !target.invalid;
}

/**
 * @param {Clutter.Event} event
 * @returns {number|null} the finger it's from (null for the pointer)
 */
function fingerOf(event) {
    return event.get_event_sequence()?.get_slot() ?? null;
}

// --- Dragging ---

class Drag {
    /**
     * @param {object} editor - the Editor
     * @param {object} params
     * @param {string} params.id - the control (or TRAY_ID)
     * @param {string} params.from - the zone it comes from, or 'palette'
     * @param {Clutter.Actor} params.actor - what is dragged
     * @param {number} params.x - pointer x
     * @param {number} params.y - pointer y
     * @param {number|null} params.finger - the finger dragging it (null: the
     *   pointer)
     */
    constructor(editor, {id, from, actor, x, y, finger}) {
        this._editor = editor;
        this._finger = finger;
        this.id = id;
        this.from = from;
        this._source = actor;
        this._target = null;
        this._dimmed = new Map(); // actor → its own opacity
        // Where it would land: to begin with, where it is.
        this._placeholder = from === 'palette' ? null : actor;

        const rect = rectOf(actor);
        this._offsetX = x - rect.x;
        this._offsetY = y - rect.y;
        // A clone paints its source even when it's hidden (a top bar button
        // moved to quick settings waits in a stash).
        this._clone = new Clutter.Clone({
            source: actor,
            opacity: DRAG_OPACITY,
            width: rect.width,
            height: rect.height,
            reactive: false,
        });
        Main.uiGroup.add_child(this._clone);
        Main.uiGroup.set_child_above_sibling(this._clone, null);
        this._syncDimmed();

        // Why it can't go where it is.
        this._reason = new St.Label({
            style_class: 'dash-label turtle-controls-drop-reason',
            visible: false,
        });
        Main.uiGroup.add_child(this._reason);

        // Everything goes to us until the button or finger is released.
        this._grabActor = new Clutter.Actor({reactive: true});
        Main.uiGroup.add_child(this._grabActor);
        this._grabActor.connect('event', (_a, event) => this._onEvent(event));
        this._grab = global.stage.grab(this._grabActor);
        this._move(x, y);
    }

    _onEvent(event) {
        // Only what started it moves and ends it: not another finger, or the
        // pointer during a touch.
        switch (event.type()) {
        case Clutter.EventType.MOTION:
        case Clutter.EventType.TOUCH_UPDATE:
            if (fingerOf(event) === this._finger)
                this._move(...event.get_coords());
            return Clutter.EVENT_STOP;
        case Clutter.EventType.BUTTON_RELEASE:
        case Clutter.EventType.TOUCH_END:
            if (fingerOf(event) === this._finger &&
                eventButton(event) === Clutter.BUTTON_PRIMARY)
                this._end(true);
            return Clutter.EVENT_STOP;
        case Clutter.EventType.TOUCH_CANCEL:
            if (fingerOf(event) === this._finger)
                this._end(false);
            return Clutter.EVENT_STOP;
        case Clutter.EventType.KEY_PRESS:
            if (event.get_key_symbol() === Clutter.KEY_Escape)
                this._end(false);
            return Clutter.EVENT_STOP;
        default:
            // Crossing events must propagate.
            return Clutter.EVENT_PROPAGATE;
        }
    }

    get reason() {
        return this._reason.visible ? this._reason.text : null;
    }

    /** @returns {object|null} where it drops (Editor.dropTarget()) */
    get target() {
        return this._target;
    }

    /** @returns {Clutter.Actor|null} its view where it would land */
    get placeholder() {
        return this._placeholder;
    }

    /** @param {Clutter.Actor|null} actor - its view where it would land */
    set placeholder(actor) {
        this._placeholder = actor;
        this._syncDimmed();
    }

    // The palette item it comes from and its view where it would land are
    // dimmed.
    _syncDimmed() {
        const dimmed = this._ended ? [] : [this._placeholder];
        if (this.from === 'palette' && !this._ended)
            dimmed.push(this._source);
        for (const [actor, opacity] of this._dimmed) {
            if (!dimmed.includes(actor)) {
                actor.disconnectObject(this);
                actor.opacity = opacity;
                this._dimmed.delete(actor);
            }
        }
        for (const actor of dimmed) {
            if (!actor || this._dimmed.has(actor))
                continue;
            this._dimmed.set(actor, actor.opacity);
            actor.opacity = SOURCE_OPACITY;
            actor.connectObject('destroy', () => this._dimmed.delete(actor), this);
        }
    }

    _move(x, y) {
        this._clone.set_position(Math.round(x - this._offsetX), Math.round(y - this._offsetY));
        const target = this._editor.dropTarget(this, x, y);
        if (!sameTarget(target, this._target)) {
            const shown = this._target;
            this._target = target;
            this._editor.preview(this);
            // Laid out there, the pointer would drop elsewhere: it stays.
            if (!sameTarget(this._editor.dropTarget(this, x, y), target)) {
                this._target = shown;
                this._editor.preview(this);
            }
        }
        const reason = this._target?.invalid ?? null;
        this._grabActor.set_cursor_type(reason
            ? Clutter.CursorType.NOT_ALLOWED : Clutter.CursorType.DEFAULT);
        this._reason.visible = !!reason;
        if (reason) {
            this._reason.text = reason;
            const [, width] = this._reason.get_preferred_width(-1);
            const monitor = Main.layoutManager.findMonitorForPoint(x, y);
            let rx = Math.round(x + 12);
            if (monitor)
                rx = Math.min(rx, monitor.x + monitor.width - width);
            this._reason.set_position(rx, Math.round(y + 24));
            Main.uiGroup.set_child_above_sibling(this._reason, null);
        }
    }

    _end(drop) {
        if (this._ended)
            return;
        this._ended = true;
        this._grab?.dismiss();
        this._grab = null;
        this._grabActor.destroy();
        this._clone.destroy();
        this._reason.destroy();
        this._syncDimmed();
        this._editor.dragEnded(this, drop);
    }

    cancel() {
        this._end(false);
    }
}

// --- The Controls Palette ---

const PaletteItem = GObject.registerClass(
class PaletteItem extends St.BoxLayout {
    /**
     * @param {object} entry
     * @param {string} entry.id - the control's id (or TRAY_ID)
     * @param {string} entry.name
     * @param {TurtleControl|null} entry.control
     * @param {string|null} entry.extension - its extension's name
     */
    constructor({id, name, control, extension}) {
        super({
            style_class: 'turtle-controls-palette-item',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
            accessible_name: name,
        });
        this.itemId = id;
        const icon = new St.Icon({
            style_class: 'turtle-controls-palette-icon',
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (control)
            bindIcon(control, icon);
        else
            icon.icon_name = 'view-app-grid-symbolic';
        this.add_child(icon);
        // Up to two lines: every item is as tall, so the grid stays even.
        const label = new St.Label({
            style_class: 'turtle-controls-palette-name',
            text: name,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });
        label.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END,
            line_alignment: Pango.Alignment.CENTER,
        });
        this.add_child(label);
        // Where a control comes from, when an extension adds it.
        if (extension)
            addTextTooltip(this, () => _('From %s').format(extension));
    }
});

const Palette = GObject.registerClass(
class Palette extends St.BoxLayout {
    constructor(editor) {
        super({
            style_class: 'turtle-controls-palette',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._editor = editor;

        const header = new St.BoxLayout({style_class: 'turtle-controls-palette-header'});
        this.searchEntry = new St.Entry({
            style_class: 'turtle-controls-palette-search',
            hint_text: _('Search controls…'),
            can_focus: true,
            track_hover: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            primary_icon: new St.Icon({
                style_class: 'turtle-controls-palette-search-icon',
                icon_name: 'edit-find-symbolic',
            }),
        });
        this.searchEntry.clutter_text.connect('text-changed', () => this._rebuild());
        header.add_child(this.searchEntry);
        const reset = new St.Button({
            style_class: 'button turtle-controls-palette-button',
            label: _('Reset'),
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        reset.connect('clicked', () => editor.reset());
        header.add_child(reset);
        const done = new St.Button({
            style_class: 'button turtle-controls-palette-button turtle-controls-palette-done',
            label: _('Done'),
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        done.connect('clicked', () => editor.exit());
        header.add_child(done);
        this.add_child(header);

        // The sections, scrolled when they don't fit on the screen.
        this._sections = new St.BoxLayout({
            style_class: 'turtle-controls-palette-sections',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scroll = new St.ScrollView({
            style_class: 'turtle-controls-palette-scroll vfade',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
            child: this._sections,
        });
        this.add_child(this._scroll);
        this._empty = new St.Label({
            style_class: 'turtle-controls-palette-empty',
            text: _('No Controls Found'),
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this.add_child(this._empty);

        this.extensionsButton = new St.Button({
            style_class: 'button turtle-controls-palette-extensions',
            label: _('Manage Extensions…'),
            can_focus: true,
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this.extensionsButton.connect('clicked', () => editor.manageExtensions());
        this.add_child(this.extensionsButton);

        this.doneButton = done;
        this.resetButton = reset;
        this._entries = [];
    }

    /** @param {object[]} entries - {id, name, control, category, extension} */
    setItems(entries) {
        this._entries = entries;
        this._rebuild();
    }

    clear() {
        this._entries = [];
        this._sections.destroy_all_children();
        this._empty.visible = false;
        this._scroll.visible = true;
    }

    clearSearch() {
        this.searchEntry.text = '';
    }

    get searching() {
        return this.searchEntry.text !== '';
    }

    _rebuild() {
        const query = this.searchEntry.text.trim().toLocaleLowerCase();
        const entries = this._entries.filter(({name}) =>
            !query || name.toLocaleLowerCase().includes(query));
        this._sections.destroy_all_children();
        this._empty.visible = entries.length === 0;
        this._scroll.visible = !this._empty.visible;
        for (const category of CATEGORIES) {
            const inSection = entries.filter(e => e.category === category.id);
            if (inSection.length === 0)
                continue;
            const section = new St.BoxLayout({
                style_class: 'turtle-controls-palette-section',
                orientation: Clutter.Orientation.VERTICAL,
            });
            section.add_child(new St.Label({
                style_class: 'turtle-controls-palette-section-title',
                text: category.name(),
            }));
            let row = null;
            inSection.forEach((entry, i) => {
                if (i % PALETTE_COLUMNS === 0) {
                    row = new St.BoxLayout({style_class: 'turtle-controls-palette-row'});
                    section.add_child(row);
                }
                row.add_child(new PaletteItem(entry));
            });
            this._sections.add_child(section);
        }
    }

    get items() {
        return this._sections.get_children().flatMap(section =>
            section.get_children().flatMap(row =>
                row instanceof St.Label ? [] : row.get_children()));
    }

    /** @returns {string[]} the titles of the sections shown */
    get sectionTitles() {
        return this._sections.get_children().map(section => section.get_first_child().text);
    }

    itemAt(actor) {
        while (actor && actor !== this) {
            if (actor instanceof PaletteItem)
                return actor;
            actor = actor.get_parent();
        }
        return null;
    }
});

// --- The editor ---

export class Editor {
    constructor(controls) {
        this._controls = controls;
        this._registry = controls.registry;
        this._active = false;
        this._drag = null;
        this._grab = null;

        this._dim = new St.Widget({
            style_class: 'turtle-controls-dim',
            // Clicks on the dimmed screen reach nothing.
            reactive: true,
            opacity: 0,
            visible: false,
            constraints: new Clutter.BindConstraint({
                source: Main.uiGroup,
                coordinate: Clutter.BindCoordinate.SIZE,
            }),
        });
        Main.uiGroup.add_child(this._dim);
        this._raised = null;

        this._palette = new Palette(this);
        Main.uiGroup.add_child(this._palette);
        Blur.track(this._palette, Blur.Group.POPUPS);
        this._palette.connect('key-press-event', (_a, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                if (this._palette.searching)
                    this._palette.clearSearch();
                else
                    this.exit();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._gestures = [];
        this._addGesture(Main.panel, press => this._panelPress(press));
        this._addGesture(this._palette, press => this._palettePress(press));

        // (Not on 'changed': a drag changes the layout as it goes, and may
        // be dragging a palette item.)
        const syncPalette = () => {
            if (this._active)
                this._syncPalette();
        };
        this._registry.connectObject(
            'control-added', syncPalette,
            'control-removed', syncPalette,
            this);
        Main.layoutManager.connectObject(
            'system-modal-opened', () => {
                this._drag?.cancel(); // (Super+drag: without Edit Mode)
                this.exit();
            },
            'monitors-changed', () => {
                if (this._active)
                    this._placePalette();
            }, this);
    }

    get active() {
        return this._active;
    }

    get palette() {
        return this._palette;
    }

    get dragging() {
        return this._drag !== null;
    }

    /**
     * A control was unregistered: a drag of it ends (the palette follows
     * the registry's 'control-removed').
     *
     * @param {TurtleControl} control
     */
    controlRemoved(control) {
        if (this._drag?.id === control.id)
            this._drag.cancel();
    }

    // Manage Extensions…: Settings opens once Edit Mode (and its grab) is
    // gone, or it would open under it.
    manageExtensions() {
        this.exit();
        this._controls.extensions?.openSettings();
    }

    /** Quick settings exist: route its presses too. */
    quickSettingsReady() {
        // Actions only see events on reactive actors: the menu's, not the
        // grid's.
        this._addGesture(this._controls.qsLayout.menu.actor, press => this._qsPress(press));
    }

    // A capture-phase gesture on actor; handler(press) returns an action to
    // run when the press is ours (it then never reaches what's under it),
    // or null.
    _addGesture(actor, handler) {
        const gesture = new Clutter.ClickGesture({recognize_on_press: true});
        let pending = null;
        gesture.connect('may-recognize', () => {
            pending = null;
            if (this._controls.locked || this._drag)
                return false;
            const [event, target] = pressOf(gesture);
            if (!event || !target)
                return false;
            const [x, y] = event.get_coords();
            pending = handler({
                event, target, x, y,
                button: eventButton(event),
                finger: fingerOf(event),
            });
            return pending !== null;
        });
        gesture.connect('recognize', () => {
            const action = pending;
            pending = null;
            action?.();
        });
        actor.add_action_full('turtle-controls', Clutter.EventPhase.CAPTURE, gesture);
        this._gestures.push([actor, gesture]);
    }

    // --- Presses ---

    _panelTarget(target) {
        const layout = this._controls.panelLayout;
        for (let actor = target; actor && actor !== Main.panel; actor = actor.get_parent()) {
            if (actor.name === 'turtleTray') {
                // Dragged as a whole (when it's placed).
                for (const zone of PANEL_ZONES) {
                    const view = layout.views(zone).find(v => v.id === TRAY_ID);
                    if (view)
                        return {tray: true, id: TRAY_ID, zone, actor: view.actor};
                }
                return {tray: true};
            }
            for (const zone of PANEL_ZONES) {
                for (const view of layout.views(zone)) {
                    if (view.actor === actor)
                        return {id: view.id, zone, actor};
                }
            }
        }
        return {};
    }

    _panelPress({event, target, x, y, button, finger}) {
        const hit = this._panelTarget(target);
        if (button === Clutter.BUTTON_SECONDARY) {
            if (hit.tray) // the app's own menu; the box has no options
                return this._active ? () => {} : null;
            if (!hit.id && !this._active && this._controls.areaSettings && this._inClock(target)) {
                const settings = this._controls.areaSettings.clockSettings();
                return () => this._openContextMenu({settings}, x, y);
            }
            return () => this._openContextMenu(hit.id ? {...hit, zone: Zone.PANEL} : null, x, y);
        }
        if (button !== Clutter.BUTTON_PRIMARY)
            return this._active ? () => {} : null;
        if (this._active) {
            if (hit.id)
                return () => this._startDrag({id: hit.id, from: hit.zone, actor: hit.actor, x, y, finger});
            return () => {}; // nothing gets activated while editing
        }
        if (hit.id && superHeld(event))
            return () => this._startDrag({id: hit.id, from: hit.zone, actor: hit.actor, x, y, finger});
        return null;
    }

    _qsTarget(target) {
        const layout = this._controls.qsLayout;
        for (let actor = target; actor; actor = actor.get_parent()) {
            if (actor === layout.menu.actor)
                break;
            for (const zone of QS_ZONES) {
                for (const view of layout.views(zone)) {
                    if (view.actor === actor && view.id !== SPACER_ID)
                        return {id: view.id, zone, actor};
                }
            }
        }
        return {};
    }

    _qsPress({event, target, x, y, button, finger}) {
        const hit = this._qsTarget(target);
        if (button === Clutter.BUTTON_SECONDARY) {
            if (!hit.id && !this._active && this._qsBackground(target)) {
                const settings = this._controls.areaSettings.quickSettingsAreaSettings();
                return () => this._openContextMenu({settings}, x, y);
            }
            if (!hit.id)
                return this._active ? () => {} : null;
            const control = this._registry.get(hit.id);
            if (!control)
                return null;
            const compact = hit.zone === Zone.QS_TOP_ROW ||
                this._registry.prefs(control).qsView === 'small';
            return () => this._openContextMenu({...hit, control, compact}, x, y);
        }
        if (button !== Clutter.BUTTON_PRIMARY)
            return this._active ? () => {} : null;
        if (this._active) {
            if (hit.id)
                return () => this._startDrag({id: hit.id, from: hit.zone, actor: hit.actor, x, y, finger});
            return () => {};
        }
        if (hit.id && superHeld(event))
            return () => this._startDrag({id: hit.id, from: hit.zone, actor: hit.actor, x, y, finger});
        return null;
    }

    _inClock(target) {
        const clock = Main.panel.statusArea.dateMenu?.container;
        return !!clock && clock.contains(target);
    }

    // The Background Apps row, or a spot of quick settings outside any
    // widget (areaSettings.js).
    _qsBackground(target) {
        const layout = this._controls.qsLayout;
        const menu = layout.menu;
        const {backgroundAppsItems} = this._controls.areaSettings;
        // What holds the grid (the box, its scroll view: popupScroll.js).
        const passive = [];
        for (let a = layout.gridActor; a && a !== menu.actor; a = a.get_parent())
            passive.push(a);
        for (let actor = target; actor; actor = actor.get_parent()) {
            if (backgroundAppsItems.includes(actor))
                return true;
            if (actor === menu.actor)
                return true;
            if (actor.reactive && !passive.includes(actor))
                return false;
        }
        return false;
    }

    _palettePress({target, x, y, button, finger}) {
        if (!this._active || button !== Clutter.BUTTON_PRIMARY)
            return null;
        const item = this._palette.itemAt(target);
        if (!item)
            return null;
        return () => this._startDrag({id: item.itemId, from: 'palette', actor: item, x, y, finger});
    }

    _openContextMenu(target, x, y) {
        if (target?.id && !target.control) {
            const control = this._registry.get(target.id);
            if (!control)
                return;
            target = {...target, control, compact: true};
        }
        this._controls.contextMenus.open(target, x, y);
    }

    // --- Dragging ---

    _startDrag(params) {
        blockTooltips(true);
        this._drag = new Drag(this, params);
    }

    // Where a drop at (x, y) goes: {zone, beforeId} or {remove}, {invalid:
    // why} (a place it can't go) or null (nothing happens).
    dropTarget(drag, x, y) {
        // Hit tests need what a preview changed laid out: asking an actor
        // that is due a relayout for its allocation lays out everything due.
        // (Not the stage: the UI group doesn't pass relayouts up to it.)
        Main.panel.get_allocation_box();
        this._controls.qsLayout.gridActor.get_allocation_box();

        // Over where it would land: it stays there.
        const {target, placeholder} = drag;
        if ((target === null || target.zone) && placeholder?.mapped &&
            contains(rectOf(placeholder), x, y))
            return target;

        const control = this._registry.get(drag.id);
        const supports = zone => drag.id === TRAY_ID
            ? PANEL_ZONES.includes(zone)
            : !!control?.supportedZones.includes(PANEL_ZONES.includes(zone) ? Zone.PANEL : zone);
        const fromPanel = PANEL_ZONES.includes(drag.from);
        const fromQs = QS_ZONES.includes(drag.from);

        const panelRect = rectOf(Main.panel);
        if (contains(panelRect, x, y)) {
            if (!this._active && !fromPanel)
                return null;
            if (!PANEL_ZONES.some(supports))
                return {invalid: _('Can’t be placed in the Top Bar')};
            return this._panelDrop(drag, x, supports);
        }

        const qsLayout = this._controls.qsLayout;
        const qsMenu = qsLayout.menu;
        if (qsMenu?.isOpen && qsLayout.gridActor.mapped) {
            const qsRect = rectOf(qsMenu._boxPointer);
            if (contains(qsRect, x, y)) {
                if (!this._active && !fromQs)
                    return null;
                return this._qsDrop(drag, x, y, supports);
            }
        }

        if (!this._active || drag.from === 'palette')
            return null;
        // Dropped off: removed from where it came from.
        return {remove: true};
    }

    // The zone nearest the pointer (each zone spans its items, or is a
    // point where it's empty).
    _panelDrop(drag, x, supports) {
        const layout = this._controls.panelLayout;
        const {statusArea} = Main.panel;
        const shown = actor => actor?.mapped ? rectOf(actor) : null;
        const clock = shown(statusArea.dateMenu?.container);
        const indicator = shown(statusArea.workspaceIndicator?.container);
        const system = shown(statusArea.quickSettings?.container);
        const empty = {
            left: clock ? clock.x + clock.width : rectOf(Main.panel).x,
            centerBefore: indicator?.x,
            centerAfter: indicator ? indicator.x + indicator.width : undefined,
            right: system?.x,
        };

        let best = null;
        for (const zone of PANEL_ZONES) {
            if (!supports(zone))
                continue;
            const views = layout.views(zone);
            const first = views.length ? rectOf(views[0].actor) : null;
            const last = views.length ? rectOf(views.at(-1).actor) : null;
            const start = first?.x ?? empty[zone];
            const end = last ? last.x + last.width : empty[zone];
            if (start === undefined)
                continue;
            const distance = Math.max(start - x, x - end, 0);
            if (!best || distance < best.distance)
                best = {zone, views, distance};
        }
        if (!best)
            return null;
        return {
            zone: best.zone,
            beforeId: beforeIdAt(best.views, drag.id, r => x < r.x + r.width / 2),
        };
    }

    _qsDrop(drag, x, y, supports) {
        const layout = this._controls.qsLayout;
        const rowBox = layout.topRowActor;
        const rowRect = rowBox?.mapped ? rectOf(rowBox) : null;
        const zone = rowRect && y < rowRect.y + rowRect.height + 4
            ? Zone.QS_TOP_ROW : Zone.QS_GRID;
        if (!supports(zone)) {
            return {
                invalid: QS_ZONES.some(supports)
                    ? _('Can’t be placed in this row')
                    : _('Can’t be placed in Quick Settings'),
            };
        }
        if (zone === Zone.QS_TOP_ROW) {
            return {
                zone,
                beforeId: beforeIdAt(layout.views(zone), drag.id, r => x < r.x + r.width / 2),
            };
        }
        return this._gridDrop(drag, layout.views(zone), x, y);
    }

    // In the grid: the place of the item under the pointer, last past the
    // last item, and between items, where it is now.
    _gridDrop(drag, views, x, y) {
        const zone = Zone.QS_GRID;
        const rects = views.map(v => rectOf(v.actor));
        const last = rects.at(-1);
        if (!last || y >= last.y + last.height ||
            (y >= last.y && x >= last.x + last.width))
            return {zone, beforeId: null};

        let k = rects.findIndex(r => contains(r, x, y));
        if (k < 0) {
            const {target} = drag;
            if (target?.zone === zone || (target === null && drag.from === zone))
                return target;
            // Coming in between items: the nearest one.
            const distance = r => Math.hypot(
                Math.max(r.x - x, x - r.x - r.width, 0),
                Math.max(r.y - y, y - r.y - r.height, 0));
            k = rects.reduce((best, r, i) =>
                distance(r) < distance(rects[best]) ? i : best, 0);
        }
        // Taking item k's place: before it coming back (or in), after it
        // going on (k moves back into its place).
        const at = views.findIndex(v => v.id === drag.id);
        const after = at >= 0 && at <= k;
        return {zone, beforeId: views[after ? k + 1 : k]?.id ?? null};
    }

    // What dropping on target does to the placements.
    _drop(placements, drag, target) {
        const kind = zone => PANEL_ZONES.includes(zone) ? 'panel' : 'qs';
        if (target.remove) {
            if (drag.from !== 'palette')
                placements.remove(drag.id, kind(drag.from));
            return;
        }
        const fromKind = drag.from === 'palette' ? null : kind(drag.from);
        placements.place(drag.id, target.zone, target.beforeId);
        // Between the top bar and quick settings it moves.
        if (fromKind && fromKind !== kind(target.zone))
            placements.remove(drag.id, fromKind);
    }

    /**
     * Lays out the top bar and quick settings as if the drag dropped where
     * it is now.
     *
     * @param {Drag} drag
     */
    preview(drag) {
        const {target} = drag;
        this._registry.preview(isDrop(target)
            ? placements => this._drop(placements, drag, target) : null);
        let zone = drag.from;
        if (target?.remove)
            zone = null;
        else if (isDrop(target))
            zone = target.zone;
        drag.placeholder = this._viewOf(drag.id, zone);
    }

    // A control's view in a zone's layout.
    _viewOf(id, zone) {
        if (PANEL_ZONES.includes(zone))
            return this._controls.panelLayout.viewFor(id);
        if (QS_ZONES.includes(zone))
            return this._controls.qsLayout.viewFor(id);
        return null;
    }

    dragEnded(drag, drop) {
        this._drag = null;
        blockTooltips(false);
        if (drop && isDrop(drag.target))
            this._registry.commitPreview();
        else
            this._registry.preview(null);
    }

    // --- Edit Mode ---

    enter() {
        if (this._active || this._controls.locked)
            return;
        this._controls.contextMenus.close();
        if (Main.overview.visible)
            Main.overview.hide();
        if (Main.spotlight?.isOpen)
            Main.spotlight.close(false);
        Main.panel.menuManager.activeMenu?.close({animate: false});

        const qs = Main.panel.statusArea.quickSettings;
        if (!qs?.menu || !qs.mapped)
            return;
        this._active = true;
        console.log('turtle-controls: edit mode');

        qs.menu._activeMenu?.close({animate: false});
        qs.menu.open();
        // Its grab would keep the palette from getting input. (removeMenu()
        // drops the grab but leaves it the active menu.)
        Main.panel.menuManager.removeMenu(qs.menu);
        Main.panel.menuManager.activeMenu = null;
        qs.menu.connectObject('open-state-changed', (_m, isOpen) => {
            if (!isOpen)
                this.exit();
        }, this);

        Main.panelLook?.holdReveal(HOLD_TOKEN, {solid: true});
        setTooltipsInstant(true);
        this._controls.panelLayout.setEditing(true);
        this._controls.qsLayout.setEditing(true);

        this._grab = Main.pushModal(Main.uiGroup, {actionMode: Shell.ActionMode.POPUP});

        this._showDim(qs.menu.actor);
        this._palette.clearSearch();
        this._palette.extensionsButton.visible = !!this._controls.extensions;
        this._syncPalette();
        this._palette.show();
        Main.uiGroup.set_child_above_sibling(this._palette, null);
        this._placePalette();
        global.stage.set_key_focus(this._palette.searchEntry);
        this._controls.emit('edit-mode-changed', true);
    }

    // Dims everything but the top bar, quick settings and the palette: the
    // dim goes on top of the UI group, and they go above it (the bar and
    // quick settings go back to their place afterwards).
    _showDim(qsActor) {
        const uiGroup = Main.uiGroup;
        const {panelBox} = Main.layoutManager;
        // Their places, by index: a sibling could be destroyed meanwhile.
        const children = uiGroup.get_children();
        this._raised = [panelBox, qsActor]
            .map(actor => ({actor, index: children.indexOf(actor)}))
            .sort((a, b) => a.index - b.index);
        uiGroup.set_child_above_sibling(this._dim, null);
        for (const {actor} of this._raised)
            uiGroup.set_child_above_sibling(actor, null);
        this._dim.show();
        this._dim.ease({
            opacity: 255,
            duration: DIM_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hideDim() {
        const uiGroup = Main.uiGroup;
        for (const {actor, index} of this._raised ?? []) {
            if (actor.get_parent() === uiGroup && index >= 0)
                uiGroup.set_child_at_index(actor, Math.min(index, uiGroup.get_n_children() - 1));
        }
        this._raised = null;
        this._dim.ease({
            opacity: 0,
            duration: DIM_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (!this._active)
                    this._dim.hide();
            },
        });
    }

    exit() {
        if (!this._active)
            return;
        this._active = false;
        console.log('turtle-controls: edit mode ended');
        this._drag?.cancel();
        this._controls.contextMenus.close();
        this._palette.hide();
        this._palette.clear();
        Shell.util_queue_trim_heap();
        this._hideDim();
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        const qs = Main.panel.statusArea.quickSettings;
        qs.menu.disconnectObject(this);
        qs.menu.close();
        Main.panel.menuManager.addMenu(qs.menu);
        this._controls.panelLayout.setEditing(false);
        this._controls.qsLayout.setEditing(false);
        setTooltipsInstant(false);
        Main.panelLook?.releaseReveal(HOLD_TOKEN);
        this._controls.emit('edit-mode-changed', false);
    }

    reset() {
        this._registry.reset();
    }

    _placePalette() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        // Sized for every control: searching doesn't change its size. As
        // tall as they need, up to the screen (they scroll then).
        this._palette.set_size(-1, -1);
        const [, width] = this._palette.get_preferred_width(-1);
        const [, natural] = this._palette.get_preferred_height(width);
        const height = Math.min(natural, monitor.height - 2 * PALETTE_MARGIN);
        this._palette.set_size(width, height);
        // Centered, left of quick settings when they'd overlap.
        let x = monitor.x + Math.round((monitor.width - width) / 2);
        const qsBox = Main.panel.statusArea.quickSettings?.menu?._boxPointer;
        if (qsBox?.mapped) {
            const qsRect = rectOf(qsBox);
            if (x + width > qsRect.x - 16)
                x = Math.max(monitor.x + 16, qsRect.x - 16 - width);
        }
        x = Math.max(x, monitor.x);
        const y = monitor.y + Math.round((monitor.height - height) / 2);
        this._palette.set_position(x, y);
    }

    _syncPalette() {
        const entries = [{
            id: TRAY_ID,
            name: _('App Indicators'),
            control: null,
            category: categoryOf(TRAY_ID),
            extension: null,
        }];
        const extensions = this._controls.extensions;
        for (const control of this._registry.controls) {
            const ext = extensions?.extensionForControl(control) ?? null;
            entries.push({
                id: control.id,
                name: control.name,
                control,
                category: categoryOf(control.id, [control.category, ...ext?.categories ?? []]),
                extension: ext?.name ?? null,
            });
        }
        // (A stable sort: extensions' controls keep their order.)
        entries.sort((a, b) => rankOf(a.id) - rankOf(b.id));
        this._palette.setItems(entries);
    }

    destroy() {
        this.exit();
        for (const [actor, gesture] of this._gestures)
            actor.remove_action(gesture);
        this._gestures = [];
        this._registry.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._palette.destroy();
        this._dim.destroy();
    }
}
