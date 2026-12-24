// turtle-shell: Screen Off: turns every monitor off without locking.
// Any key, click, touch, scroll or a real pointer move turns them back on,
// with no password.
//
//  - Started by the turn-off-screen shortcut (Ctrl+Super+L) or the Power Off
//    menu's Screen Off (controls/powerMenu.js, off by default).
//  - The monitors go off the way automatic blanking does it: Mutter's
//    PowerSaveMode D-Bus property (there is no JS API for it). Unlike with
//    blanking, gsd-power doesn't know, so this turns them back on itself.
//  - An invisible actor holds a modal grab meanwhile, so the key or click
//    that wakes the screen doesn't also reach an app. Letting go of the
//    shortcut (releases, auto-repeat) doesn't wake it, nor does input from
//    before it that arrives late (the shortcut's own Ctrl, when its keys
//    come at once), nor nudging the mouse: moves count only past
//    MOVE_DISTANCE, and only after SETTLE_MS (the hand leaving the mouse
//    after clicking the menu item).
//  - Automatic locking still works: the session goes idle as usual. The lock
//    screen (or any other dialog) then takes the input, which this sees as
//    losing the key focus to another grab. It lets go of its own and turns
//    the screen on at the next activity of any kind instead.
//  - Something else can turn the monitors on (gsd-power after a suspend):
//    power-save-mode-changed then ends it, so the grab never outlives the
//    dark screen.
//  - On in the Turtle session (sessionMode.screenOff), or with
//    TURTLE_SCREEN_OFF=1 (tests).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from '../main.js';

const SCHEMA = 'org.gnome.shell.turtle';
const KEY = 'turn-off-screen';

const DISPLAY_CONFIG = 'org.gnome.Mutter.DisplayConfig';
const DISPLAY_CONFIG_PATH = '/org/gnome/Mutter/DisplayConfig';

// MetaPowerSave
const POWER_ON = 0;
const POWER_OFF = 3;

const SETTLE_MS = 1000;
const MOVE_DISTANCE = 30;
// A pause this long starts a new pointer move.
const MOVE_PAUSE_MS = 500;

const msSince = time => (GLib.get_monotonic_time() - time) / 1000;

/** @returns {boolean} */
export function isEnabled() {
    return !!Main.sessionMode.screenOff ||
        GLib.getenv('TURTLE_SCREEN_OFF') === '1';
}

function setPowerSaveMode(mode) {
    return Gio.DBus.session.call(DISPLAY_CONFIG, DISPLAY_CONFIG_PATH,
        'org.freedesktop.DBus.Properties', 'Set',
        new GLib.Variant('(ssv)', [DISPLAY_CONFIG, 'PowerSaveMode', new GLib.Variant('i', mode)]),
        null, Gio.DBusCallFlags.NONE, -1, null);
}

export class ScreenOff {
    constructor() {
        this._monitorManager = global.backend.get_monitor_manager();
        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._active = false;
        this._isOff = false;
        this._actor = null;
        this._grab = null;
        this._activeWatchId = 0;
        this._turningOn = null; // a promise, once turned on

        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
        if (schema?.has_key(KEY)) {
            this._settings = new Gio.Settings({settings_schema: schema});
            Main.wm.addKeybinding(KEY,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
                () => this.turnOff());
        }
    }

    // Not on the lock screen, which turns the screen off by itself.
    get available() {
        return !Main.sessionMode.isLocked && !Main.sessionMode.isGreeter;
    }

    get active() {
        return this._active;
    }

    turnOff() {
        if (this._active || !this.available)
            return;
        this._active = true;
        this._isOff = false;
        this._startTime = GLib.get_monotonic_time();
        this._move = null;

        this._monitorManager.connectObject('power-save-mode-changed', () => {
            // The first change is this one's own; the next is something
            // else turning the monitors on.
            if (this._isOff)
                this._finish();
            else
                this._isOff = true;
        }, this);

        this._actor = new Clutter.Actor({reactive: true});
        this._actor.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        this._actor.connect('captured-event', (_actor, event) => this._onEvent(event));
        this._actor.connect('key-focus-out', () => this._onKeyFocusOut());
        Main.uiGroup.add_child(this._actor);
        this._grab = Main.pushModal(this._actor);

        this._requestOff().catch(logError);
    }

    async _requestOff() {
        const actor = this._actor;
        // Turned on just before: that request must land first, or it would
        // look like something else waking the screen.
        await this._turningOn;
        if (this._actor !== actor)
            return;
        // (That one's change isn't this one's.)
        this._isOff = false;
        try {
            await setPowerSaveMode(POWER_OFF);
        } catch (e) {
            console.log(`turtle-screen-off: can't turn the screen off: ${e.message}`);
        }
        // Failed, or the monitors can't be turned off: don't keep the input.
        // (this._actor differs once woken, even if started again since.)
        if (this._active && this._actor === actor && !this._isOff)
            this._finish();
    }

    turnOn() {
        if (!this._active)
            return;
        this._finish();
        this._turningOn = setPowerSaveMode(POWER_ON).catch(logError);
    }

    _finish() {
        this._active = false;
        this._monitorManager.disconnectObject(this);
        if (this._activeWatchId) {
            this._idleMonitor.remove_watch(this._activeWatchId);
            this._activeWatchId = 0;
        }
        this._releaseInput();
        this._actor.destroy();
        this._actor = null;
    }

    _releaseInput() {
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        Main.popModal(grab);
    }

    // The lock screen or a dialog took the input: see the header.
    _onKeyFocusOut() {
        if (!this._grab || global.stage.get_grab_actor() === this._actor)
            return;
        this._activeWatchId = this._idleMonitor.add_user_active_watch(() => {
            this._activeWatchId = 0;
            this.turnOn();
        });
        this._releaseInput();
    }

    _onEvent(event) {
        // (Clutter doesn't allow stopping these)
        const type = event.type();
        if (type === Clutter.EventType.ENTER || type === Clutter.EventType.LEAVE)
            return Clutter.EVENT_PROPAGATE;
        if (this._grab && this._isWaking(event))
            this.turnOn();
        return Clutter.EVENT_STOP;
    }

    _isWaking(event) {
        const time = event.get_time_us();
        if (time && time < this._startTime)
            return false;
        switch (event.type()) {
        case Clutter.EventType.KEY_PRESS:
            // (the held shortcut repeats)
            return !(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED);
        case Clutter.EventType.BUTTON_PRESS:
        case Clutter.EventType.TOUCH_BEGIN:
        case Clutter.EventType.PAD_BUTTON_PRESS:
            return true;
        case Clutter.EventType.SCROLL:
        case Clutter.EventType.TOUCHPAD_SWIPE:
        case Clutter.EventType.TOUCHPAD_PINCH:
            return this._settled;
        case Clutter.EventType.MOTION:
            return this._settled && this._isRealMove(event);
        default:
            return false;
        }
    }

    get _settled() {
        return msSince(this._startTime) >= SETTLE_MS;
    }

    _isRealMove(event) {
        const [x, y] = event.get_coords();
        if (!this._move || msSince(this._move.time) > MOVE_PAUSE_MS)
            this._move = {x, y};
        this._move.time = GLib.get_monotonic_time();
        return Math.hypot(x - this._move.x, y - this._move.y) >= MOVE_DISTANCE;
    }
}
