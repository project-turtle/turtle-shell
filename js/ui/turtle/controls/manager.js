// turtle-shell: Turtle controls: the top bar and quick settings made of
// Controls the user places (control.js, registry.js).
//
// Session modes with "turtleControls" (turtle.json) turn it on, or
// TURTLE_CONTROLS=1 (tests); it needs the turtle panel layout. Turtle's own
// controls register right away; the stock ones (gnomeAdapters.js) once quick
// settings has built its items (it imports Network and Bluetooth first).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from '../../main.js';
import * as Signals from '../../../misc/signals.js';

import {BluetoothDevicesControl} from './builtin/bluetoothDevices.js';
import {CaffeineControl} from './builtin/caffeine.js';
import {NoiseControlControl} from './builtin/noiseControl.js';
import {TouchpadControl} from './builtin/touchpad.js';
import {VersionControl} from './builtin/version.js';
import {ClickAction, LockPolicy, Zone} from './control.js';
import {ContextMenus} from './contextMenu.js';
import {Editor} from './editMode.js';
import {AreaSettings} from './areaSettings.js';
import {createAdapters} from './gnomeAdapters.js';
import {PanelLayout} from './panelLayout.js';
import {QsLayout} from './qsLayout.js';
import {ControlRegistry, SCHEMA_ID} from './registry.js';
import {ControlButton, openQsMenu} from './views.js';
import * as TurtleExtensions from '../extensions/manager.js';
import * as TurtleBluetooth from '../bluetooth/store.js';

// Where Turtle's own controls go the first time they're there, after a
// control (null: at the end), when the saved layout doesn't have them yet
// (they came in an update). Never again after that (placed-builtins).
const BUILTIN_PLACEMENTS = [
    ['turtle.noise-control', Zone.QS_GRID, 'gnome.bluetooth'],
    ['turtle.bluetooth-devices', 'right', null],
];

/**
 * @returns {boolean} whether this session has Turtle controls
 */
export function isEnabled() {
    return !!Main.sessionMode.turtleControls ||
        GLib.getenv('TURTLE_CONTROLS') === '1';
}

/**
 * @returns {boolean} whether the settings schema is installed
 */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA_ID, true);
}

export class TurtleControls extends Signals.EventEmitter {
    constructor() {
        super();

        this.registry = new ControlRegistry();
        this.panelLayout = new PanelLayout(this);
        this.qsLayout = new QsLayout(this);
        this.contextMenus = new ContextMenus(this);
        this.editMode = new Editor(this);
        // The clock's and quick settings' own options, once quick settings exist.
        this.areaSettings = null;
        this._qsReady = false;

        this.registry.connectObject(
            'changed', () => this.apply(),
            'control-added', (_r, control) => this.qsLayout.controlAdded(control),
            'control-removed', (_r, control) => this._controlRemoved(control),
            this);
        // After the panel's own handler (Panel._updatePanel()).
        Main.sessionMode.connectObject('updated', () => this._sessionUpdated(), this);

        this.registry.register(new CaffeineControl(this.registry.settings));
        this.registry.register(new TouchpadControl());
        this.registry.register(new VersionControl());
        if (TurtleBluetooth.isEnabled() && TurtleBluetooth.isAvailable()) {
            const store = TurtleBluetooth.getStore();
            this.registry.register(new NoiseControlControl(store));
            this.registry.register(new BluetoothDevicesControl(store));
        }
        this._placeNewBuiltins();

        this._waitForQuickSettings();
        this.apply();

        // Turtle Extensions (installed plugins adding controls).
        this.extensions = null;
        if (TurtleExtensions.isAvailable()) {
            try {
                this.extensions = new TurtleExtensions.TurtleExtensionManager(this);
            } catch (e) {
                console.error(`turtle-extensions: can't start: ${e.message}`);
                logError(e);
            }
        }
    }

    _placeNewBuiltins() {
        const settings = this.registry.settings;
        const placed = settings.get_strv('placed-builtins');
        const added = [];
        for (const [id, zone, afterId] of BUILTIN_PLACEMENTS) {
            if (placed.includes(id) || !this.registry.get(id))
                continue;
            added.push(id);
            const where = this.registry.placement(id);
            if (where.panel || where.qs)
                continue;
            const ids = this.registry.zoneIds(zone);
            const after = afterId ? ids.indexOf(afterId) : -1;
            const beforeId = after >= 0 ? ids[after + 1] ?? null : null;
            this.registry.place(id, zone, beforeId);
        }
        if (added.length)
            settings.set_strv('placed-builtins', [...placed, ...added]);
    }

    // A control went away at runtime (an extension was disabled, reloaded
    // or uninstalled). What may hold on to its views goes first: its
    // context menu, a drag of it, its top bar button (whose dropdown
    // borrows the quick settings menu), then its quick settings views.
    _controlRemoved(control) {
        this.contextMenus.controlRemoved(control);
        this.editMode.controlRemoved(control);
        this.panelLayout.controlRemoved(control);
        this.qsLayout.controlRemoved(control);
    }

    get locked() {
        return Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
    }

    get ready() {
        return this._qsReady;
    }

    _waitForQuickSettings() {
        const qs = Main.panel.statusArea.quickSettings;
        if (!qs) {
            console.warn('turtle-controls: no quick settings');
            return;
        }
        const ready = () => !!qs._system && !!qs._backgroundApps;
        if (ready()) {
            this._adoptQuickSettings(qs);
            return;
        }
        // _setupIndicators() adds the background apps item last.
        qs.menu._grid.connectObject('child-added', () => {
            if (!ready())
                return;
            qs.menu._grid.disconnectObject(this);
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._adoptQuickSettings(qs);
                return GLib.SOURCE_REMOVE;
            });
        }, this);
    }

    _adoptQuickSettings(qs) {
        if (this._qsReady || this._destroyed)
            return;
        const adapters = createAdapters(qs, this.registry.settings);
        this.areaSettings = new AreaSettings(this.registry.settings, qs);
        this._qsReady = true;
        for (const control of adapters.controls)
            this.registry.register(control);
        this.qsLayout.adopt(adapters);
        this.editMode.quickSettingsReady();
        this.apply();
        console.log(`turtle-controls: ${this.registry.controls.length} controls`);
        this.emit('ready');
    }

    apply() {
        if (this._destroyed)
            return;
        this.panelLayout.apply();
        this.qsLayout.apply();
    }

    _sessionUpdated() {
        if (this.locked) {
            this.editMode.exit();
            this.contextMenus.close();
        }
        this.apply();
    }

    /**
     * A click on a compact view (top bar button, 1×1 tile, top row button).
     * The primary button does the click action (open the menu, or toggle);
     * the middle one the other.
     *
     * @param {TurtleControl} control
     * @param {Clutter.Actor} view
     * @param {number} button
     */
    compactClick(control, view, button) {
        if (this.editMode.active)
            return;
        if (this.locked && control.lockPolicy !== LockPolicy.ALLOWED)
            return;
        const prefs = this.registry.prefs(control);
        const both = control.hasMenu && control.toggleable;
        let openMenu = control.hasMenu &&
            !(both && prefs.compactClick === ClickAction.TOGGLE);
        if (button === Clutter.BUTTON_MIDDLE) {
            if (!both)
                return;
            openMenu = !openMenu;
        }
        if (openMenu)
            this.openMenu(control, view);
        else
            control.activate();
    }

    /**
     * Opens a control's menu from one of its views.
     *
     * @param {TurtleControl} control
     * @param {Clutter.Actor} view - its top bar button or quick settings view
     */
    openMenu(control, view) {
        if (this.editMode.active || !control.hasMenu)
            return;
        if (view instanceof ControlButton)
            view.menu.open();
        else
            openQsMenu(control, view);
    }

    /** Closes the dropdowns of top bar controls (Panel.closeQuickSettings()). */
    closeControlMenus() {
        this.panelLayout.closeMenus();
    }

    destroy() {
        // Extensions first: their controls leave while the layouts still
        // exist.
        try {
            this.extensions?.destroy();
        } catch (e) {
            logError(e);
        }
        this.extensions = null;
        this._destroyed = true;
        Main.sessionMode.disconnectObject(this);
        Main.panel.statusArea.quickSettings?.menu._grid.disconnectObject(this);
        this.editMode.destroy();
        this.contextMenus.destroy();
        this.panelLayout.destroy();
        this.qsLayout.destroy();
        this.areaSettings?.destroy();
        this.areaSettings = null;
        for (const control of this.registry.controls)
            control.destroy();
        this.registry.disconnectObject(this);
        this.registry.destroy();
    }
}
