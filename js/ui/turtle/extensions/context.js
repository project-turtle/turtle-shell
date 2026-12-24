// turtle-shell: the API Turtle Extensions get (apiVersion "1.1").
//
// An extension's entry module exports a class with enable(ctx) / disable()
// (or enable / disable functions); enable may be async. ctx is an
// ExtensionContext. Everything an extension makes through it (controls,
// timers, stylesheets, store listeners) goes away by itself when it's
// disabled or reloaded, and every callback runs guarded: an exception is
// logged in the extension's log (Settings → Extensions → View Logs,
// `turtle-ext logs <id>`), never in the shell's way.
//
//   export default class {
//       enable(ctx) {
//           this._timer = ctx.registerControl({
//               id: 'timer', name: 'Pomodoro', icon: 'alarm-symbolic',
//               toggleable: true, hasMenu: true, hasShortText: true,
//               activate: () => ...,
//               buildMenu: menu => menu.addItem('Reset', () => ...),
//           });
//           this._timer.shortText = '25:00';
//       }
//       disable() {}
//   }
//
// A custom indicator (createIndicatorActor) gets the top bar's shadow from
// the shell, made from what it draws: it shouldn't draw one itself. Menu
// toggles and radio groups (and addItem(..., {keepOpen: true})) change in
// place: the menu stays open.
//
// ctx.meters (API 1.1) makes the shared top bar meters (bars, gauges,
// values, rings: meters.js) and menu.addMeter() a meter row in a menu, so
// extensions look alike. An extension that also runs on API 1.0 checks
// ctx.hasApi?.('1.1') (or ctx.meters) first.
//
// Controls get the id ext:<extension id>:<control id>. GObject classes
// defined by extensions (St.DrawingArea subclasses…) get a GType name of
// their own, also across reloads (registerClass wrapper below).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from '../../main.js';
import * as PopupMenu from '../../popupMenu.js';
import {Slider} from '../../slider.js';
import {settingsExecutable, showRunningSettingsPage} from '../settingsPanels.js';

import {
    ClickAction,
    LockPolicy,
    StatusIconMode,
    TurtleControl,
    View,
    Zone,
    toGicon
} from '../controls/control.js';
import {API_VERSION, ensureDir, isApiCompatible, paths, resolveInside} from './manifest.js';
import * as Meters from './meters.js';

const CONTROL_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * @param {string} extensionId
 * @param {string} controlId
 * @returns {string} the registry id of an extension's control
 */
export function controlId(extensionId, controlId) {
    return `ext:${extensionId}:${controlId}`;
}

/**
 * @param {string} id - a registry id
 * @returns {string|null} the extension it belongs to
 */
export function extensionIdOf(id) {
    const m = /^ext:([^:]+):/.exec(id ?? '');
    return m ? m[1] : null;
}

// --- Unique GType names for extension classes ---

let _gtypeCounter = 0;
let _registerClassInstalled = false;

function safeName(s) {
    return String(s).replace(/[^A-Za-z0-9]/g, '_');
}

// The frame that called GObject.registerClass() (through the wrapper):
// the first one outside this file and GJS's own modules.
const FRAME_RE = /@(.+:\/\/)?(.*\/)?(.+)\.js:\d+(:\d+)?$/;

function callerFrame(stack) {
    const self = import.meta.url;
    for (const line of stack.trim().split('\n')) {
        const m = line.match(FRAME_RE);
        if (!m)
            continue;
        const url = line.slice(line.indexOf('@') + 1).replace(/:\d+(:\d+)?$/, '');
        if (url === self)
            continue;
        if (m[2]?.startsWith('/org/gnome/gjs/'))
            continue;
        return {url, dir: m[2] ?? '', basename: m[3]};
    }
    return null;
}

/**
 * @param {string} url - a module URL
 * @returns {object|null} {id, revision, basename} when it's an extension's
 */
function extensionOf(url) {
    for (const root of [paths.extensions.get_uri(), paths.dev.get_uri()]) {
        if (!url.startsWith(`${root}/`))
            continue;
        const parts = url.slice(root.length + 1).split('/');
        if (parts.length < 3)
            return null;
        return {
            id: decodeURIComponent(parts[0]),
            revision: decodeURIComponent(parts[1]),
            basename: decodeURIComponent(parts.at(-1)).replace(/\.js$/, ''),
        };
    }
    return null;
}

// The name GJS gives a class without a GTypeName (GObject.js
// _createGTypeName()), for the frame that defined it: the wrapper must not
// change it (GJS would take the wrapper's file for the caller).
function gjsTypeName(klass, frame) {
    let name = klass.name;
    if (GObject.gtypeNameBasedOnJSPath && frame) {
        const dir = frame.dir.replace(/^\/|\/$/g, '');
        const basename = dir ? `${dir.split('/').reverse()[0]}_${frame.basename}` : frame.basename;
        name = `${basename}_${name}`;
    }
    return `Gjs_${name}`.replace(/[^a-z0-9+_-]/gi, '_');
}

/**
 * GJS names a class's GType after the class (or its file's basename), so a
 * reloaded extension (same class, new revision) or two extensions with an
 * extension.js would register the same name twice ("already registered").
 * Classes defined in an extension without an explicit GTypeName get
 * TurtleExt_<id>_<revision>_<file>_<Class> instead. Every other class keeps
 * the name GJS would give it.
 */
export function installRegisterClassWrapper() {
    if (_registerClassInstalled)
        return;
    _registerClassInstalled = true;
    const original = GObject.registerClass;
    const wrapper = function (...args) {
        let [meta, klass] = args.length >= 2 ? args : [{}, args[0]];
        if (typeof klass === 'function' && klass.name && !('GTypeName' in meta) &&
            !Object.hasOwn(klass, GObject.GTypeName)) {
            const frame = callerFrame(new Error().stack ?? '');
            const ext = frame ? extensionOf(frame.url) : null;
            if (ext) {
                const base = ['TurtleExt', ext.id, ext.revision, ext.basename, klass.name]
                    .map(safeName).join('_');
                let name = base;
                while (GObject.type_from_name(name))
                    name = `${base}_${++_gtypeCounter}`;
                meta = {...meta, GTypeName: name};
            } else {
                meta = {...meta, GTypeName: gjsTypeName(klass, frame)};
            }
        }
        return original.call(this, meta, klass);
    };
    GObject.registerClass = wrapper;
}

// --- Menus ---

// A menu row with a slider (MenuBuilder.addSlider()), like stock Keyboard
// brightness's: arrow keys move the slider.
const MenuSliderItem = GObject.registerClass(
class TurtleExtensionMenuSliderItem extends PopupMenu.PopupBaseMenuItem {
    constructor(slider) {
        super({activate: false, style_class: 'turtle-extension-menu-slider'});
        this.slider = slider;
    }

    vfunc_navigate_focus(from, direction) {
        return this.slider.navigate_focus(from, direction, false);
    }
});

/**
 * What buildMenu(menu) gets: adds items to a control's menu (below its
 * header, and its slider).
 */
export class MenuBuilder {
    /**
     * @param {object} menu - a PopupMenuBase (QuickToggleMenu, submenu)
     * @param {Function} guard - wraps callbacks (errors are reported)
     * @param {Function} [resolveIcon] - an icon name or a path in the
     *   extension → Gio.Icon
     */
    constructor(menu, guard, resolveIcon = toGicon) {
        this._menu = menu;
        this._guard = guard;
        // A path outside the extension is a missing icon, not a menu cut
        // short.
        this._resolveIcon = icon => {
            try {
                return resolveIcon(icon);
            } catch {
                return toGicon(icon);
            }
        };
        this._footer = null;
    }

    _add(item) {
        // The footer stays last.
        if (this._footer && this._footer.item.get_parent())
            this._menu.addMenuItem(item, this._menu.numMenuItems - 2);
        else
            this._menu.addMenuItem(item);
        return item;
    }

    /**
     * @param {string} label
     * @param {Function} onClick
     * @param {object} [params]
     * @param {Gio.Icon|string} [params.icon]
     * @param {string} [params.subtitle]
     * @param {boolean} [params.sensitive]
     * @param {boolean} [params.keepOpen] - a click doesn't close the menu
     * @returns {object} the item ({setLabel, setSensitive, destroy})
     */
    addItem(label, onClick, {icon = null, subtitle = null, sensitive = true, keepOpen = false} = {}) {
        let item;
        if (icon) {
            item = new PopupMenu.PopupImageMenuItem(label, this._resolveIcon(icon));
        } else {
            item = new PopupMenu.PopupMenuItem(label);
        }
        if (subtitle) {
            const sub = new St.Label({
                text: subtitle,
                style_class: 'turtle-extension-menu-subtitle',
                x_expand: true,
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(sub);
        }
        if (keepOpen)
            stayOpen(item, () => this._guard(onClick)());
        else
            item.connect('activate', () => this._guard(onClick)());
        item.setSensitive(sensitive);
        this._add(item);
        return wrapItem(item, this._resolveIcon);
    }

    /**
     * A switch. Like radio groups, it's a setting: flipping it leaves the
     * menu open.
     *
     * @param {string} label
     * @param {boolean} value
     * @param {Function} onChange - (state)
     * @returns {object} the item ({setToggleState, setSensitive, destroy})
     */
    addToggle(label, value, onChange) {
        const item = new PopupMenu.PopupSwitchMenuItem(label, !!value);
        item.connect('toggled', (_i, state) => this._guard(onChange)(state));
        stayOpen(item, () => item.toggle());
        this._add(item);
        return {
            ...wrapItem(item, this._resolveIcon),
            setToggleState: state => item.setToggleState(state),
        };
    }

    /**
     * Choices, one of them dotted. Picking one leaves the menu open.
     *
     * @param {{value: *, label: string}[]} options
     * @param {*} activeValue
     * @param {Function} onChange - (value)
     * @returns {object} {setActive(value), destroy()}
     */
    addRadioGroup(options, activeValue, onChange) {
        const items = [];
        let current;
        const sync = active => {
            current = active;
            for (const {item, value} of items) {
                item.setOrnament(value === active
                    ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
            }
        };
        for (const {value, label, sensitive = true} of options ?? []) {
            const item = new PopupMenu.PopupMenuItem(label);
            stayOpen(item, () => {
                if (value === current)
                    return;
                sync(value);
                this._guard(onChange)(value);
            });
            item.setSensitive(sensitive);
            this._add(item);
            items.push({item, value});
        }
        sync(activeValue);
        return {
            setActive: sync,
            destroy: () => items.forEach(({item}) => item.destroy()),
        };
    }

    /**
     * A slider (like stock Keyboard brightness). Moving it leaves the menu
     * open.
     *
     * @param {number} value - from 0 to max
     * @param {Function} onChange - (value), while it moves
     * @param {object} [params]
     * @param {number} [params.max] - the right end (1 by default)
     * @param {Gio.Icon|string} [params.icon] - shown before it
     * @param {Function} [params.onIconClick] - makes the icon a button
     * @param {string} [params.accessibleName] - what screen readers say
     * @param {Function} [params.onDragBegin]
     * @param {Function} [params.onDragEnd]
     * @returns {object} the item ({setValue, setMaximum, setIcon,
     *   setSensitive, visible, destroy})
     */
    addSlider(value, onChange, params = {}) {
        const {max = 1, icon = null, onIconClick = null, accessibleName = null} = params;
        const slider = new Slider(0);
        slider.maximum_value = max;
        slider.value = value;
        slider.x_expand = true;
        if (accessibleName)
            slider.accessible_name = accessibleName;
        const item = new MenuSliderItem(slider);

        const iconActor = new St.Icon({
            style_class: 'popup-menu-icon',
            gicon: this._resolveIcon(icon),
            visible: !!icon,
        });
        if (onIconClick) {
            const button = new St.Button({
                style_class: 'icon-button flat',
                child: iconActor,
                can_focus: true,
                accessible_name: accessibleName,
            });
            button.connect('clicked', () => this._guard(onIconClick)());
            iconActor.bind_property('visible', button, 'visible',
                GObject.BindingFlags.SYNC_CREATE);
            item.add_child(button);
        } else {
            item.add_child(iconActor);
        }
        item.add_child(slider);

        let setting = false;
        slider.connect('notify::value', () => {
            if (!setting)
                this._guard(onChange)(slider.value);
        });
        if (params.onDragBegin)
            slider.connect('drag-begin', () => this._guard(params.onDragBegin)());
        if (params.onDragEnd)
            slider.connect('drag-end', () => this._guard(params.onDragEnd)());
        this._add(item);
        return {
            ...wrapItem(item, this._resolveIcon),
            setValue: v => {
                setting = true;
                slider.value = v;
                setting = false;
            },
            setMaximum: m => {
                slider.maximum_value = m;
            },
            setIcon: i => {
                iconActor.gicon = this._resolveIcon(i);
                iconActor.visible = !!i;
            },
        };
    }

    /** @param {string} [label] */
    addSeparator(label = '') {
        const item = new PopupMenu.PopupSeparatorMenuItem(label);
        this._add(item);
        return wrapItem(item, this._resolveIcon);
    }

    /**
     * @param {string} label
     * @param {Function} populate - (MenuBuilder of the submenu)
     * @param {object} [params]
     * @param {Gio.Icon|string} [params.icon]
     */
    addSubMenu(label, populate, {icon = null} = {}) {
        const item = new PopupMenu.PopupSubMenuMenuItem(label, !!icon);
        if (icon)
            item.icon.gicon = this._resolveIcon(icon);
        this._add(item);
        this._guard(populate)(new MenuBuilder(item.menu, this._guard, this._resolveIcon));
        return wrapItem(item, this._resolveIcon);
    }

    /**
     * A row holding any actor (meters, buttons…).
     *
     * @param {Clutter.Actor} actor
     * @param {object} [params]
     * @param {boolean} [params.reactive] - whether the row reacts (hover)
     */
    addWidget(actor, {reactive = false} = {}) {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive,
            can_focus: reactive,
            style_class: 'turtle-extension-menu-widget',
        });
        item.add_child(actor);
        actor.x_expand = true;
        this._add(item);
        return wrapItem(item, this._resolveIcon);
    }

    /**
     * A meter row (API 1.1): icon, title and value on top, a thin bar, a
     * subtitle under it ("Resets in 1 h 12 min").
     *
     * @param {object} spec - title, icon, iconColor, value (0..1), text
     *   (the percentage by default), subtitle, color, levels, colors, model
     *   (see meters.js MeterRow)
     * @returns {object} the item ({update(patch), setSensitive, visible,
     *   destroy})
     */
    addMeter(spec = {}) {
        // Reactive (a non-reactive item looks insensitive), but no click,
        // focus or hover: it only shows.
        const item = new PopupMenu.PopupBaseMenuItem({
            activate: false,
            can_focus: false,
            style_class: 'turtle-extension-menu-meter',
        });
        item.track_hover = false;
        const row = new Meters.MeterRow(spec, {guard: this._guard, resolveIcon: this._resolveIcon});
        item.add_child(row);
        this._add(item);
        // A rebuilt (or closed and destroyed) menu takes the row with it;
        // a later update() does nothing.
        let alive = true;
        row.connect('destroy', () => (alive = false));
        return {
            ...wrapItem(item, this._resolveIcon),
            update: patch => {
                if (alive)
                    row.update(patch);
            },
        };
    }

    /**
     * An action at the bottom (like stock "… Settings"), after a separator.
     *
     * @param {string} label
     * @param {Function} onClick
     */
    setFooterAction(label, onClick) {
        if (this._footer) {
            this._footer.separator.destroy();
            this._footer.item.destroy();
        }
        const separator = new PopupMenu.PopupSeparatorMenuItem();
        const item = new PopupMenu.PopupMenuItem(label);
        item.connect('activate', () => this._guard(onClick)());
        this._menu.addMenuItem(separator);
        this._menu.addMenuItem(item);
        this._footer = {separator, item};
    }

    clear() {
        this._menu.removeAll();
        this._footer = null;
    }
}

// Activating the item (click, Enter, Space) runs its action without the
// 'activate' signal, through which PopupMenuBase closes the whole menu
// (itemActivated()): settings change in place.
function stayOpen(item, action) {
    item.activate = () => action();
}

function wrapItem(item, resolveIcon) {
    return {
        setLabel: text => {
            if (item.label)
                item.label.text = text;
        },
        setIcon: icon => {
            if (item._icon)
                item._icon.gicon = resolveIcon(icon);
        },
        setSensitive: s => item.setSensitive(s),
        set visible(v) {
            item.visible = v;
        },
        get visible() {
            return item.visible;
        },
        destroy: () => item.destroy(),
    };
}

// --- Controls ---

// The descriptor fields a spec may set (control.js DESCRIPTOR_DEFAULTS).
const DESCRIPTOR_KEYS = [
    'name', 'supportedZones', 'supportedViews', 'hasShortText', 'defaultShowText',
    'hasStatusIcon', 'defaultCompactClick', 'defaultLargeClick', 'defaultLargeSplit',
    'hasSlider', 'headerSwitch', 'statusIconModes', 'category',
];

// Reactive fields: handle.<name> reads and writes the control's property.
const REACTIVE = {
    title: 'title',
    subtitle: 'subtitle',
    shortText: 'short-text',
    active: 'active',
    sensitive: 'sensitive',
    visible: 'visible',
    toggleable: 'toggleable',
    hasMenu: 'has-menu',
    sliderValue: 'slider-value',
    sliderMax: 'slider-max',
    sliderLabel: 'slider-label',
};

// One class for every extension's controls (defined by the shell, so
// reloads never register a type).
const ExtensionControl = GObject.registerClass(
class TurtleExtensionControl extends TurtleControl {
    constructor(descriptor, props, spec, guard, resolveIcon) {
        super(descriptor, props);
        this._spec = spec;
        this._guard = guard;
        this._resolveIcon = resolveIcon;
        this.handle = null;
    }

    _call(name, ...args) {
        const fn = this._spec[name];
        if (typeof fn !== 'function')
            return undefined;
        return this._guard(fn, `${name}()`).apply(this._spec, args);
    }

    // A function that makes an actor: anything else would break the bar or
    // the menu it's added to.
    _callForActor(name, ...args) {
        const fn = this._spec[name];
        if (typeof fn !== 'function')
            return null;
        const make = (...a) => {
            const actor = fn.apply(this._spec, a) ?? null;
            if (actor !== null && !(actor instanceof Clutter.Actor))
                throw new TypeError(`${name}() must return a Clutter.Actor`);
            return actor;
        };
        return this._guard(make, `${name}()`)(...args) ?? null;
    }

    activate() {
        this._call('activate');
    }

    onScroll(dx, dy) {
        return !!this._call('onScroll', dx, dy);
    }

    onSliderChanged(value) {
        this.sliderValue = value;
        this._call('onSliderChanged', value);
    }

    onSliderDragBegin() {
        this._call('onSliderDragBegin');
    }

    onSliderDragEnd() {
        this._call('onSliderDragEnd');
    }

    onSliderIconClick() {
        this._call('onSliderIconClick');
    }

    buildMenu(menu) {
        this._builder = new MenuBuilder(menu, this._guard, this._resolveIcon);
        this._call('buildMenu', this._builder, this.handle);
    }

    // Coalesced and after the current event: an item may ask for it from
    // its own activate handler (it gets destroyed).
    rebuildMenu() {
        if (this._rebuildId)
            return;
        this._rebuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._rebuildId = 0;
            if (!this.qsMenu || !this._builder)
                return GLib.SOURCE_REMOVE;
            // Items only: the header (and its switch) and an inline slider
            // aren't menu items.
            this._builder.clear();
            this._call('buildMenu', this._builder, this.handle);
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._rebuildId) {
            GLib.source_remove(this._rebuildId);
            this._rebuildId = 0;
        }
        super.destroy();
    }

    createHeaderSuffix() {
        return this._callForActor('createHeaderSuffix');
    }

    createIndicatorActor(params) {
        return this._callForActor('createIndicatorActor', params);
    }

    getContextSettings() {
        const entries = this._call('getContextSettings') ?? [];
        if (!Array.isArray(entries))
            return [];
        const guard = entry => {
            if (!entry || typeof entry !== 'object')
                return null;
            const e = {...entry};
            for (const key of ['onChange', 'onClick']) {
                if (typeof e[key] === 'function')
                    e[key] = this._guard(e[key], `context setting ${key}`);
            }
            if (e.type === 'submenu')
                e.entries = Array.isArray(e.entries) ? e.entries.map(guard).filter(Boolean) : [];
            return e;
        };
        return entries.map(guard).filter(Boolean);
    }
});

const ICON_KEYS = {icon: 'icon', menuIcon: 'menu-icon'};

/**
 * What ctx.registerControl() returns: the control's reactive state, and
 * rebuildMenu() / notifyContextSettingsChanged() / destroy().
 */
export class ControlHandle {
    constructor(context, control) {
        this._context = context;
        this._control = control;
        control.handle = this;
        for (const [key, prop] of Object.entries(REACTIVE)) {
            Object.defineProperty(this, key, {
                get: () => this._control?.[camel(prop)] ?? null,
                set: value => {
                    if (!this._control)
                        return;
                    if (key === 'hasMenu' && !control.qsMenu && value)
                        console.log(`turtle-extensions: ${context.id}: hasMenu can only turn on if the control was registered with hasMenu: true`);
                    this._control[camel(prop)] = value;
                },
                enumerable: true,
            });
        }
        for (const [key, prop] of Object.entries(ICON_KEYS)) {
            Object.defineProperty(this, key, {
                get: () => this._control?.[camel(prop)] ?? null,
                set: value => {
                    if (this._control)
                        this._control[camel(prop)] = context.icon(value);
                },
                enumerable: true,
            });
        }
    }

    /** @returns {string} the registry id (ext:<extension>:<control>) */
    get id() {
        return this._control?.id ?? null;
    }

    get name() {
        return this._control?.name ?? null;
    }

    /** Builds the control's menu again (its header and slider stay). */
    rebuildMenu() {
        this._control?.rebuildMenu();
    }

    /** getContextSettings() changed: an open right-click menu updates. */
    notifyContextSettingsChanged() {
        if (!this._control)
            return;
        this._control.emit('context-settings-changed');
        Main.turtleControls?.contextMenus.refresh(this._control);
    }

    destroy() {
        this._context._destroyControl(this);
    }
}

function camel(prop) {
    return prop.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
}

// --- The context ---

export class ExtensionContext {
    /**
     * @param {object} manager - the TurtleExtensionManager
     * @param {object} extension - its record
     * @param {Gio.File} dir - the folder the revision was loaded from
     */
    constructor(manager, extension, dir) {
        this._manager = manager;
        this._extension = extension;
        this._dir = dir;
        this._handles = new Set();
        this._sources = new Set();
        this._stylesheets = [];
        this._storeDisconnects = [];
        this._destroyed = false;
        this._meters = null;
        // "1.1" (a string since 1.1; 1.0 had the number 1).
        this.apiVersion = API_VERSION;
    }

    /**
     * @param {string} version - "1.1"
     * @returns {boolean} whether this shell has that API (or a newer
     *   compatible one)
     */
    hasApi(version) {
        return isApiCompatible(version);
    }

    /**
     * The shared meters (API 1.1): create(spec) a top bar meter,
     * createRow(meters, {tight}) to line them up, createGraph(spec) mini
     * bars, colors, levels, alertColor()/fillColor(), styleOptions(). See
     * meters.js for the specs.
     */
    get meters() {
        if (this._meters)
            return this._meters;
        const params = () => ({
            guard: (fn, where) => this.guard(fn, where),
            resolveIcon: i => this.icon(i),
        });
        this._meters = Object.freeze({
            colors: Meters.Colors,
            levels: Meters.Levels,
            styles: Object.freeze([...Meters.STYLES]),
            create: (spec = {}) => new Meters.Meter(spec, params()),
            createRow: (children = [], opts = {}) => Meters.createRow(children, opts),
            createGraph: (spec = {}) => new Meters.MeterGraph(spec, params()),
            createMenuRow: (spec = {}) => new Meters.MeterRow(spec, params()),
            alertColor: (fraction, levels) => Meters.alertColor(fraction, levels),
            fillColor: (fraction, opts) => Meters.fillColor(fraction, opts),
            resolveColor: color => Meters.resolveColor(color),
            styleOptions: (styles, opts) => Meters.styleOptions(styles, opts),
        });
        return this._meters;
    }

    get id() {
        return this._extension.id;
    }

    get metadata() {
        return {...this._extension.metadata};
    }

    // The folder the extension runs from (its assets: icons, schemas…).
    get dir() {
        return this._dir;
    }

    // A folder for the extension's own data and caches (kept until it's
    // uninstalled).
    get dataDir() {
        const dir = paths.data.get_child(this.id);
        ensureDir(dir);
        return dir;
    }

    get store() {
        const store = this._extension.store;
        const disconnects = this._storeDisconnects;
        return {
            get: (key, fallback) => store.get(key, fallback),
            set: (key, value) => store.set(key, value),
            delete: key => store.delete(key),
            keys: () => store.keys(),
            onChanged: (key, callback) => {
                const off = store.onChanged(key, this.guard(callback, 'store.onChanged'));
                disconnects.push(off);
                return off;
            },
        };
    }

    // --- Errors and logs ---

    /**
     * Wraps a callback: exceptions are logged, not thrown.
     *
     * @param {Function} fn
     * @param {string} [where]
     * @returns {Function}
     */
    guard(fn, where = 'callback') {
        if (typeof fn !== 'function')
            return () => undefined;
        const manager = this._manager;
        const extension = this._extension;
        return function (...args) {
            try {
                const result = fn.apply(this, args);
                if (result instanceof Promise)
                    result.catch(e => manager.reportError(extension, e, where));
                return result;
            } catch (e) {
                manager.reportError(extension, e, where);
                return undefined;
            }
        };
    }

    log(...args) {
        this._manager.appendLog(this._extension, 'info', args.map(String).join(' '));
    }

    warn(...args) {
        this._manager.appendLog(this._extension, 'warning', args.map(String).join(' '));
    }

    error(...args) {
        this._manager.appendLog(this._extension, 'error', args.map(a =>
            a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : String(a)).join(' '));
    }

    // --- Controls ---

    /**
     * Adds a control (shown in quick settings the first time).
     *
     * @param {object} spec - id, name, icon, menuIcon, title, subtitle,
     *   shortText, active, toggleable, hasMenu, visible, sensitive,
     *   hasShortText, defaultShowText (the top bar shows shortText next to
     *   the icon until the user says otherwise), hasStatusIcon, hasSlider,
     *   sliderValue, sliderMax, sliderLabel (on the right of the slider
     *   row's header line, after its icon and title, e.g. the device it
     *   controls; with a menu it opens it, in place of the row's arrow),
     *   supportedZones, supportedViews,
     *   defaultCompactClick ('menu'/'toggle': a click in the top bar or on
     *   a 1×1 tile), defaultLargeClick ('menu'/'toggle': a click on the 2×1
     *   tile) and defaultLargeSplit (true: the tile is split in two, the
     *   icon or an arrow doing the other action; both for toggleable
     *   controls with a menu, the user can change them), headerSwitch,
     *   category (its section of the Controls Palette:
     *   'connectivity', 'sound-display', 'system', 'utilities', 'fun' or
     *   'other'; by default the manifest's first category), placement
     *   ('qs', 'panel', 'both', 'none'), and the
     *   callbacks activate(), onScroll(dx, dy), onSliderChanged(value),
     *   onSliderDragBegin/End(), onSliderIconClick(), buildMenu(menu,
     *   handle), createHeaderSuffix(), createIndicatorActor({surface}),
     *   getContextSettings()
     * @returns {ControlHandle}
     */
    registerControl(spec) {
        this._checkAlive();
        if (!spec || typeof spec !== 'object')
            throw new TypeError('registerControl() takes a spec object');
        if (typeof spec.id !== 'string' || !CONTROL_ID_RE.test(spec.id) || spec.id.includes(':'))
            throw new TypeError(`"${spec.id}" isn't a valid control id (lowercase letters, digits, ".", "_", "-"; no ":")`);
        const id = controlId(this.id, spec.id);
        if ([...this._handles].some(h => h.id === id))
            throw new Error(`The control ${spec.id} is already registered`);

        const descriptor = {id};
        for (const key of DESCRIPTOR_KEYS) {
            if (spec[key] !== undefined)
                descriptor[key] = spec[key];
        }
        descriptor.name ??= this._extension.metadata.name;
        // Extension controls never show on the lock screen.
        descriptor.lockPolicy = LockPolicy.HIDDEN;
        if (descriptor.supportedZones) {
            descriptor.supportedZones = descriptor.supportedZones
                .filter(z => Object.values(Zone).includes(z));
        }
        if (descriptor.supportedViews) {
            descriptor.supportedViews = descriptor.supportedViews
                .filter(v => Object.values(View).includes(v));
            if (descriptor.supportedViews.length === 0)
                delete descriptor.supportedViews;
        } else if (spec.hasSlider) {
            descriptor.supportedViews = [View.SLIDER, View.LARGE, View.SMALL];
        }
        for (const key of ['defaultCompactClick', 'defaultLargeClick']) {
            if (descriptor[key] && !Object.values(ClickAction).includes(descriptor[key]))
                delete descriptor[key];
        }
        for (const key of ['defaultShowText', 'defaultLargeSplit', 'hasShortText',
            'hasStatusIcon', 'hasSlider', 'headerSwitch']) {
            if (key in descriptor)
                descriptor[key] = !!descriptor[key];
        }
        if (descriptor.statusIconModes) {
            descriptor.statusIconModes = descriptor.statusIconModes
                .filter(m => Object.values(StatusIconMode).includes(m));
        }

        const props = {
            title: spec.title ?? descriptor.name,
            toggleable: !!spec.toggleable,
            hasMenu: !!spec.hasMenu,
        };
        for (const key of ['subtitle', 'shortText', 'active', 'sensitive', 'visible', 'sliderValue',
            'sliderMax', 'sliderLabel']) {
            if (spec[key] !== undefined)
                props[key] = spec[key];
        }
        const control = new ExtensionControl(descriptor, props, spec,
            (fn, where) => this.guard(fn, `${spec.id}: ${where}`), i => this.icon(i));
        control.extensionId = this.id;
        control.icon = this.icon(spec.icon ?? 'application-x-addon-symbolic');
        if (spec.menuIcon)
            control.menuIcon = this.icon(spec.menuIcon);

        const handle = new ControlHandle(this, control);
        this._handles.add(handle);
        this._manager.controlRegistered(this._extension, control, spec.placement ?? 'qs');
        return handle;
    }

    _destroyControl(handle) {
        if (!this._handles.delete(handle))
            return;
        const control = handle._control;
        handle._control = null;
        this._manager.controlUnregistered(this._extension, control);
        control.handle = null;
        control.destroy();
    }

    // --- Assets ---

    /**
     * @param {Gio.Icon|string|null} nameOrPath - an icon name, or a path
     *   inside the extension ("icons/foo-symbolic.svg")
     * @returns {Gio.Icon|null}
     */
    icon(nameOrPath) {
        if (!nameOrPath)
            return null;
        if (nameOrPath instanceof Gio.Icon)
            return nameOrPath;
        if (/\.(svg|png)$/i.test(nameOrPath))
            return new Gio.FileIcon({file: resolveInside(this._dir, nameOrPath)});
        return toGicon(nameOrPath);
    }

    /**
     * Settings with a schema compiled in the extension's schemas/ folder.
     *
     * @param {string} schemaId
     * @returns {Gio.Settings}
     */
    getGSettings(schemaId) {
        const dir = this._dir.get_child('schemas');
        const source = Gio.SettingsSchemaSource.new_from_directory(dir.get_path(),
            Gio.SettingsSchemaSource.get_default(), false);
        const schema = source.lookup(schemaId, false);
        if (!schema)
            throw new Error(`No schema ${schemaId} in ${dir.get_path()} (compile it with glib-compile-schemas)`);
        return new Gio.Settings({settings_schema: schema});
    }

    /**
     * Loads a stylesheet of the extension into the shell's theme (until it's
     * disabled).
     *
     * @param {string} relPath
     */
    loadStylesheet(relPath) {
        this._checkAlive();
        const file = resolveInside(this._dir, relPath);
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        theme.load_stylesheet(file);
        this._stylesheets.push(file);
    }

    // --- Timers ---

    /**
     * @param {number} ms
     * @param {Function} callback - called once
     * @returns {number} its id (for removeTimeout())
     */
    addTimeout(ms, callback) {
        this._checkAlive();
        const guarded = this.guard(callback, 'timeout');
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(0, ms), () => {
            this._sources.delete(id);
            guarded();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    /**
     * @param {number} ms
     * @param {Function} callback - called every ms until it returns false
     * @returns {number} its id (for removeTimeout())
     */
    addInterval(ms, callback) {
        this._checkAlive();
        const guarded = this.guard(callback, 'interval');
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, ms), () => {
            if (guarded() === false) {
                this._sources.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
        this._sources.add(id);
        return id;
    }

    removeTimeout(id) {
        if (this._sources.delete(id))
            GLib.source_remove(id);
    }

    // --- Classes ---

    /**
     * GObject.registerClass() with a GType name unique to this extension and
     * revision (plain GObject.registerClass() in extension files does the
     * same).
     *
     * @param {object|Function} meta
     * @param {Function} [klass]
     * @returns {Function}
     */
    registerClass(meta, klass) {
        if (!klass) {
            klass = meta;
            meta = {};
        }
        if (!('GTypeName' in meta)) {
            const base = ['TurtleExt', this.id, this._dir.get_basename(), klass.name]
                .map(safeName).join('_');
            let name = base;
            while (GObject.type_from_name(name))
                name = `${base}_${++_gtypeCounter}`;
            meta = {...meta, GTypeName: name};
        }
        return GObject.registerClass(meta, klass);
    }

    // --- Elsewhere ---

    /**
     * Opens a Settings page.
     *
     * @param {string} panel - e.g. 'turtle', 'sound'
     * @param {string[]} [args]
     */
    openSettings(panel, args = []) {
        const exe = settingsExecutable();
        if (showRunningSettingsPage(panel, args, {exe}))
            return;
        GLib.spawn_async(null, [exe, panel, ...args], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    }

    /**
     * Runs a program of the extension (a preferences window…), from its
     * folder.
     *
     * @param {string[]} argv
     */
    spawnPrefs(argv) {
        GLib.spawn_async(this._dir.get_path(), argv, null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    }

    /**
     * Shows a notification.
     *
     * @param {string} title
     * @param {string} [body]
     */
    notify(title, body = '') {
        Main.notify(title, body);
    }

    // --- Lifetime ---

    _checkAlive() {
        if (this._destroyed)
            throw new Error(`${this.id} was disabled: its context can't be used anymore`);
    }

    get destroyed() {
        return this._destroyed;
    }

    // Everything the extension made through it goes (after its disable()).
    _destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        for (const handle of [...this._handles])
            this._destroyControl(handle);
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._storeDisconnects.forEach(off => off());
        this._storeDisconnects = [];
        this.unloadStylesheets();
    }

    // From the theme in use now (Main.loadTheme() makes a new one with the
    // same custom stylesheets), before the revision's files are deleted.
    unloadStylesheets() {
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        for (const file of this._stylesheets)
            theme.unload_stylesheet(file);
        this._stylesheets = [];
    }
}
