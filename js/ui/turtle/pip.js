// turtle-shell: picture-in-picture windows (Firefox's and Chrome's video
// popouts) float above everything as a layer of their own instead of
// behaving like ordinary windows. Replaces the "PiP on top" extension.
//
// What makes a window a PiP: its title is one of the `titles` setting
// (Firefox "Picture-in-Picture", Chrome "Picture in picture"); the title is
// all a Wayland compositor learns about it. With `other-sticky` set to
// 'like-pip', windows the user put on all workspaces get the same treatment
// (isPipLike()); by default those stay ordinary windows, apart from showing
// in the overview on the workspace their monitor shows (workspace.js).
//
// Every behavior below is a key of org.gnome.shell.turtle.pip (development
// settings, Turtle Settings → Picture-in-Picture), applied live:
//  - always-on-top / all-workspaces: the window is made "Always on Top" and
//    "Always on Visible Workspace" (it stays on every workspace of its
//    monitor). Only what this module turned on is turned off again.
//  - hide-from-dock: no dot for it in the dock, not in the window picker
//    (dockApps.js appWindows()).
//  - skip-on-app-activate: activating the app (a dock click, Spotlight)
//    goes to one of its other windows, never the PiP (which, being on
//    every workspace, ShellApp would otherwise prefer).
//  - hide-from-switcher: not in Super+Tab / Alt+Tab; with the focus on the
//    PiP, the first press goes back to the window before it (altTab.js).
//  - focus-guard: the PiP takes the focus only when clicked. When mutter
//    hands it the focus otherwise (it opened, the focused window closed,
//    it was activated), the focus goes back to the last window used.
//  - click-focus: after a click on the PiP the focus goes back to that
//    window as soon as the button is released ('return'), or the PiP keeps
//    it so its keys work, Space to pause etc. ('keep').
//  - overview: the PiP floats above the overview: 'corner' (pushed into the
//    nearest corner of its monitor, smaller, following the overview 1:1),
//    'float' (stays where it is), or 'hide' (fades out). overview-click: a
//    click on it there brings it back to its place / pushes it away again
//    ('toggle'), closes the overview ('close'), or does nothing.
//  - dock: 'dodge' (the dock slides away when the PiP covers it, like for
//    any window), 'dock-over' (the dock ignores it and is drawn over it),
//    'pip-over' (the dock ignores it and the PiP is drawn over the dock and
//    the rest of the shell's chrome: its actor is lifted into the top
//    window group), 'pip-avoids' (the PiP is moved up out of the dock's
//    place whenever it lands there).
//  - drop-strip: dragging the PiP over the workspace indicator or a pill
//    drops the workspace strip like for other windows (windowDrop.js).
//
// Log lines are prefixed with "turtle-pip:".

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from '../main.js';
import * as SwitchProgress from './switchProgress.js';

const SCHEMA = 'org.gnome.shell.turtle.pip';

const PIP_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.UTILITY,
    Meta.WindowType.DIALOG,
];

const BUTTONS_MASK = Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;

// How often a click's release is checked for (click-focus 'return').
const RELEASE_POLL_MS = 30;
// Gives up waiting for the release after this long.
const RELEASE_TIMEOUT_MS = 60000;
// Gap between a PiP pushed out of the dock's place and the dock.
const DOCK_GAP = 12;
// The overview's PiP brought back or pushed away again.
const TUCK_TIME = 250;
// Room left for the workspace strip at the top of a monitor in the overview
// (workspaceStrip.js MAX_THUMBNAIL_SCALE, plus its padding).
const STRIP_SCALE = 0.14;

/** @returns {boolean} whether PiP handling is on (turtle mode or TURTLE_PIP=1) */
export function isEnabled() {
    return !!Main.sessionMode.pip || GLib.getenv('TURTLE_PIP') === '1';
}

/** @returns {boolean} whether the settings schema is installed */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
}

function pipLog(message) {
    console.log(`turtle-pip: ${message}`);
}

function describe(window) {
    return `${window.get_wm_class() ?? '?'}:"${(window.get_title() ?? '').slice(0, 30)}"`;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

// The PiPs (and PiP-like windows) floating over the overview.
class OverviewLayer {
    constructor(manager) {
        this._manager = manager;
        this._actor = new St.Widget({
            name: 'turtlePipOverviewLayer',
            reactive: false,
            x: 0,
            y: 0,
        });
        Main.layoutManager.overviewGroup.add_child(this._actor);
        this._tuck = new St.Adjustment({
            actor: this._actor,
            value: 1,
            lower: 0,
            upper: 1,
        });
        this._tuck.connect('notify::value', () => this.layout());
        this._clones = new Map();
        SwitchProgress.overviewAdjustment()?.connectObject('notify::value',
            () => this.layout(), this);
        this.sync();
    }

    get actor() {
        return this._actor;
    }

    // 1 while pushed into the corner, 0 brought back to its place.
    get tuck() {
        return this._tuck.value;
    }

    toggle() {
        const target = this._tuck.value > 0.5 ? 0 : 1;
        this._tuck.ease(target, {
            duration: TUCK_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // The clone standing in for a window, if any.
    cloneOf(window) {
        return this._clones.get(window) ?? null;
    }

    // Adds a clone of each PiP on screen, drops the ones of PiPs gone.
    sync() {
        const windows = this._manager.overviewWindows();
        for (const [window, clone] of this._clones) {
            if (!windows.includes(window)) {
                clone.destroy();
                this._clones.delete(window);
            }
        }
        for (const window of windows) {
            if (this._clones.has(window))
                continue;
            const actor = window.get_compositor_private();
            const clone = new Clutter.Clone({source: actor, reactive: true});
            const click = new Clutter.ClickGesture({
                required_button: Clutter.BUTTON_PRIMARY,
            });
            click.connect('recognize', () => this._onClicked(window));
            clone.add_action(click);
            this._actor.add_child(clone);
            this._clones.set(window, clone);
        }
        this._actor.get_parent()?.set_child_above_sibling(this._actor, null);
        this.layout();
    }

    _onClicked(window) {
        const action = this._manager.settings.get_string('overview-click');
        pipLog(`${describe(window)} clicked in the overview (${action})`);
        if (action === 'toggle' && this._manager.settings.get_string('overview') === 'corner')
            this.toggle();
        else if (action === 'close')
            Main.overview.hide();
    }

    // Where the window's actor goes when pushed into the nearest corner of
    // its monitor: {x, y, scale}.
    _cornerOf(window, actor) {
        const settings = this._manager.settings;
        const scale = settings.get_double('overview-corner-scale');
        const margin = settings.get_int('overview-corner-margin');
        const index = window.get_monitor();
        const monitor = Main.layoutManager.monitors[index];
        const frame = window.get_frame_rect();
        if (!monitor)
            return {x: actor.x, y: actor.y, scale: 1};
        let top = monitor.y + monitor.height * STRIP_SCALE;
        if (index === Main.layoutManager.primaryIndex)
            top += Main.panel.height;
        const width = frame.width * scale;
        const height = frame.height * scale;
        const left = frame.x + frame.width / 2 < monitor.x + monitor.width / 2;
        const upper = frame.y + frame.height / 2 < monitor.y + monitor.height / 2;
        const frameX = left ? monitor.x + margin : monitor.x + monitor.width - margin - width;
        const frameY = upper ? top + margin : monitor.y + monitor.height - margin - height;
        // The actor is larger than the frame (shadows, invisible borders).
        return {
            x: frameX - (frame.x - actor.x) * scale,
            y: frameY - (frame.y - actor.y) * scale,
            scale,
        };
    }

    layout() {
        const progress = SwitchProgress.overviewProgress();
        const mode = this._manager.settings.get_string('overview');
        for (const [window, clone] of this._clones) {
            const actor = window.get_compositor_private();
            if (!actor)
                continue;
            let x = actor.x, y = actor.y, scale = 1, opacity = 255;
            if (mode === 'corner') {
                const corner = this._cornerOf(window, actor);
                const t = progress * this._tuck.value;
                x = lerp(actor.x, corner.x, t);
                y = lerp(actor.y, corner.y, t);
                scale = lerp(1, corner.scale, t);
            } else if (mode === 'hide') {
                opacity = Math.round(255 * (1 - progress));
            }
            clone.set({x, y, scale_x: scale, scale_y: scale, opacity});
            clone.reactive = mode !== 'hide';
        }
    }

    destroy() {
        SwitchProgress.overviewAdjustment()?.disconnectObject(this);
        this._actor.destroy();
        this._clones.clear();
    }
}

export class PipManager {
    constructor() {
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        // window -> what this module turned on: {above, stick}
        this._pips = new Map();
        this._windows = new Set();
        this._lifted = new Set();
        this._gone = new WeakSet();
        // Windows mapped at least once (see _onMapped()).
        this._ready = new WeakSet();
        this._lastFocus = null;
        this._allowed = null;
        this._grabbed = null;
        this._releaseId = 0;
        this._refocusId = 0;
        this._avoidIds = new Map();
        this._overviewLayer = null;
        this._readSettings();

        this._settings.connectObject('changed', (_s, key) => this._onSettingChanged(key), this);
        global.display.connectObject(
            'window-created', (_d, window) => this._track(window),
            'notify::focus-window', () => this._onFocusChanged(),
            'grab-op-begin', (_d, window) => (this._grabbed = window),
            'grab-op-end', (_d, window) => this._onGrabEnd(window),
            this);
        Main.overview.connectObject(
            'showing', () => this._syncOverview(),
            'hidden', () => this._syncOverview(),
            this);
        for (const actor of global.get_window_actors())
            this._track(actor.meta_window);

        this._injectAppActivation();
    }

    get settings() {
        return this._settings;
    }

    _readSettings() {
        const s = this._settings;
        this._enabled = s.get_boolean('enabled');
        this._titles = new Set(s.get_strv('titles').map(t => t.trim()).filter(Boolean));
        this._otherSticky = s.get_string('other-sticky') === 'like-pip';
        this._dockMode = s.get_string('dock');
    }

    _onSettingChanged(key) {
        this._readSettings();
        pipLog(`setting ${key} changed`);
        // What a window is (and what was applied to it) may change.
        for (const window of this._windows)
            this._classify(window);
        if (key === 'dock' || key === 'other-sticky') {
            for (const window of this._windows)
                this._syncLift(window);
            for (const window of this._windows)
                this._queueAvoidDock(window);
        }
        this._queueChromeUpdate();
        this._syncOverview();
    }

    // The dock and the pills check again what covers them; the overview's
    // previews and strips which windows they show.
    _queueChromeUpdate() {
        Main.virtualWorkspaces?._queueChanged?.();
        Main.dock?._queueUpdateVisibility?.();
        Main.dock?._queueUpdateDots?.();
        Main.workspacePills?._queueUpdate?.();
    }

    // --- what is a PiP ------------------------------------------------------

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window is a picture-in-picture window
     */
    isPip(window) {
        return this._pips.has(window);
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window is treated as a PiP: a PiP, or
     *   (with other-sticky 'like-pip') any window on all workspaces
     */
    isPipLike(window) {
        if (!window)
            return false;
        if (this._pips.has(window))
            return true;
        return this._enabled && this._otherSticky && this._isStickyWindow(window);
    }

    // A window of the user's on all workspaces (not the shell's own helper
    // surfaces, like the dock's drop target, which are stuck too).
    _isStickyWindow(window) {
        return !window.is_override_redirect() && window.is_on_all_workspaces() &&
            PIP_TYPES.includes(window.get_window_type()) && !window.get_transient_for() &&
            !window.is_skip_taskbar() && !window._turtleUnmanaged;
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the overview shows the window on every
     *   workspace (in strips) / the one shown (big view): a window of the
     *   user's on all workspaces that isn't treated as a PiP
     */
    showsOnAllWorkspaces(window) {
        return this._isStickyWindow(window) && !this.isPipLike(window);
    }

    _matches(window) {
        if (!this._enabled || window.is_override_redirect() ||
            !PIP_TYPES.includes(window.get_window_type()) || window._turtleUnmanaged)
            return false;
        return this._titles.has((window.get_title() ?? '').trim());
    }

    /** @returns {boolean} whether to leave the window out of the dock */
    hiddenFromDock(window) {
        return this._settings.get_boolean('hide-from-dock') && this.isPipLike(window);
    }

    /** @returns {boolean} whether to leave the window out of Super+Tab */
    hiddenFromSwitcher(window) {
        return this._settings.get_boolean('hide-from-switcher') && this.isPipLike(window);
    }

    /** @returns {boolean} whether the dock (and the pills) ignore the window */
    chromeIgnores(window) {
        return this._dockMode !== 'dodge' && this.isPipLike(window);
    }

    /** @returns {boolean} whether dragging the window drops the workspace strip */
    allowsDropStrip(window) {
        return this._settings.get_boolean('drop-strip') || !this.isPipLike(window);
    }

    /** @returns {boolean} whether the overview leaves the window's preview out */
    hiddenFromOverview(window) {
        return this.isPipLike(window);
    }

    _track(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        window.connectObject(
            'notify::title', () => this._classify(window),
            'notify::on-all-workspaces', () => this._onStickyChanged(window),
            'notify::minimized', () => this._syncOverview(),
            'shown', () => this._syncLift(window),
            'notify::mapped', () => this._onMapped(window),
            'position-changed', () => this._queueAvoidDock(window),
            'size-changed', () => this._queueAvoidDock(window),
            'unmanaging', () => this._gone.add(window),
            'unmanaged', () => this._untrack(window),
            this);
        if (window.mapped)
            this._ready.add(window);
        this._classify(window);
    }

    _untrack(window) {
        window.disconnectObject(this);
        this._windows.delete(window);
        this._pips.delete(window);
        this._lifted.delete(window);
        const id = this._avoidIds.get(window);
        if (id)
            GLib.source_remove(id);
        this._avoidIds.delete(window);
        if (this._lastFocus === window)
            this._lastFocus = null;
        if (this._grabbed === window)
            this._grabbed = null;
        this._syncOverview();
    }

    // Waits for the first map to apply anything: mutter can't restack a
    // window before it is in the stack (make_above() then trips
    // meta_window_set_stack_position_no_sync()), and the per-monitor
    // workspaces place a new window at its first map.
    _onMapped(window) {
        if (!window.mapped || this._ready.has(window))
            return;
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (this._windows.has(window)) {
                this._ready.add(window);
                this._classify(window);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _onStickyChanged(window) {
        if (this._otherSticky) {
            this._syncLift(window);
            this._queueChromeUpdate();
        }
        this._syncOverview();
    }

    // Applies or takes back what a PiP gets, as the window's title or the
    // settings change.
    _classify(window) {
        const matches = this._matches(window) && this._ready.has(window);
        const applied = this._pips.get(window);
        if (matches) {
            const state = applied ?? {above: false, stick: false};
            if (!applied) {
                this._pips.set(window, state);
                pipLog(`${describe(window)} is a PiP`);
                // mutter focused it when it opened, before it was known.
                if (this._lastFocus === window)
                    this._lastFocus = null;
                if (global.display.focus_window === window)
                    this._onFocusChanged();
            }
            this._apply(window, state);
        } else if (applied) {
            this._pips.delete(window);
            pipLog(`${describe(window)} is no longer a PiP`);
            this._revert(window, applied);
        } else {
            return;
        }
        this._syncLift(window);
        this._queueAvoidDock(window);
        this._queueChromeUpdate();
        this._syncOverview();
    }

    _apply(window, state) {
        const above = this._settings.get_boolean('always-on-top');
        if (above && !window.is_above()) {
            window.make_above();
            state.above = true;
        } else if (!above && state.above) {
            window.unmake_above();
            state.above = false;
        }
        const stick = this._settings.get_boolean('all-workspaces');
        if (stick && !window.is_on_all_workspaces()) {
            window.stick();
            state.stick = true;
        } else if (!stick && state.stick) {
            window.unstick();
            state.stick = false;
        }
    }

    _revert(window, state) {
        if (state.above && window.is_above())
            window.unmake_above();
        if (state.stick && window.is_on_all_workspaces())
            window.unstick();
    }

    // --- app activation -----------------------------------------------------

    // ShellApp activates its first window, and a window on all workspaces
    // sorts first (it is on the active workspace): activate another window
    // of the app instead, wherever it is.
    _injectAppActivation() {
        const manager = this;
        const proto = Shell.App.prototype;
        this._origActivateFull = proto.activate_full;
        this._origActivate = proto.activate;
        const origActivateFull = this._origActivateFull;
        proto.activate_full = function (workspace, timestamp) {
            const target = manager._activationTarget(this);
            if (target) {
                pipLog(`activating ${this.get_id()}: ${describe(target)} instead of its PiP`);
                this.activate_window(target, timestamp || global.get_current_time());
                return;
            }
            origActivateFull.call(this, workspace, timestamp);
        };
        proto.activate = function () {
            this.activate_full(-1, 0);
        };
    }

    _activationTarget(app) {
        if (!this._settings.get_boolean('skip-on-app-activate') ||
            app.get_state() !== Shell.AppState.RUNNING)
            return null;
        const windows = app.get_windows();
        if (windows.length === 0 || !this.isPipLike(windows[0]))
            return null;
        return windows.find(w => !this.isPipLike(w)) ?? null;
    }

    // --- focus --------------------------------------------------------------

    _isShown(window) {
        const vws = Main.virtualWorkspaces;
        if (vws)
            return vws.isWindowShown(window);
        return window.located_on_workspace(global.workspace_manager.get_active_workspace());
    }

    // The window the focus goes back to from a PiP: the last one used, if
    // still on screen, else the most recent one on screen.
    _focusTarget(pip) {
        const usable = w => w && w !== pip && !this._gone.has(w) && !this.isPipLike(w) &&
            !w.minimized && w.get_compositor_private() && this._isShown(w);
        if (usable(this._lastFocus))
            return this._lastFocus;
        return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).find(usable) ?? null;
    }

    /**
     * Lets the window take the focus once, as a click would (it was chosen
     * explicitly: Main.activateWindow()).
     *
     * @param {Meta.Window} window
     */
    allowFocus(window) {
        this._allowed = window;
        GLib.idle_add(GLib.PRIORITY_LOW, () => {
            if (this._allowed === window)
                this._allowed = null;
            return GLib.SOURCE_REMOVE;
        });
    }

    _pressedOn(window) {
        if (this._grabbed === window)
            return true;
        const [x, y, mods] = global.get_pointer();
        if (!(mods & BUTTONS_MASK))
            return false;
        const r = window.get_frame_rect();
        return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
    }

    _onFocusChanged() {
        const focus = global.display.focus_window;
        if (!focus)
            return;
        if (!this.isPipLike(focus)) {
            this._lastFocus = focus;
            return;
        }
        if (this._allowed === focus) {
            this._allowed = null;
            return;
        }
        if (this._pressedOn(focus)) {
            if (this._settings.get_string('click-focus') === 'return')
                this._returnAfterRelease(focus);
            return;
        }
        if (this._settings.get_boolean('focus-guard'))
            this._queueRefocus(focus, 'not clicked');
    }

    // Moves the focus off the PiP (outside of mutter's focus change).
    _queueRefocus(pip, reason) {
        if (this._refocusId)
            GLib.source_remove(this._refocusId);
        this._refocusId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this._refocusId = 0;
            this._refocus(pip, reason);
            return GLib.SOURCE_REMOVE;
        });
    }

    _refocus(pip, reason) {
        if (global.display.focus_window !== pip)
            return;
        const target = this._focusTarget(pip);
        const time = global.display.get_current_time_roundtrip();
        pipLog(`focus off ${describe(pip)} (${reason}) -> ${target ? describe(target) : 'none'}`);
        if (target)
            target.focus(time);
        else
            global.display.unset_input_focus(time);
    }

    _returnAfterRelease(pip) {
        if (this._releaseId)
            GLib.source_remove(this._releaseId);
        const until = GLib.get_monotonic_time() + RELEASE_TIMEOUT_MS * 1000;
        this._releaseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELEASE_POLL_MS, () => {
            const [, , mods] = global.get_pointer();
            if ((mods & BUTTONS_MASK || this._grabbed === pip) &&
                GLib.get_monotonic_time() < until)
                return GLib.SOURCE_CONTINUE;
            this._releaseId = 0;
            if (!this._gone.has(pip))
                this._refocus(pip, 'click released');
            return GLib.SOURCE_REMOVE;
        });
    }

    _onGrabEnd(window) {
        if (this._grabbed === window)
            this._grabbed = null;
        if (window)
            this._queueAvoidDock(window);
    }

    // --- dock ---------------------------------------------------------------

    // pip-over: the PiP's actor goes into the top window group, above the
    // shell's chrome (mutter restacks window actors wherever they are, see
    // sync_actor_stacking()).
    _syncLift(window) {
        const actor = window.get_compositor_private();
        if (!actor || this._gone.has(window))
            return;
        const lift = this._dockMode === 'pip-over' && this.isPipLike(window);
        const parent = actor.get_parent();
        if (lift && parent === global.window_group) {
            parent.remove_child(actor);
            global.top_window_group.add_child(actor);
            this._lifted.add(window);
            pipLog(`${describe(window)} lifted above the chrome`);
        } else if (!lift && this._lifted.has(window)) {
            this._lifted.delete(window);
            if (parent === global.top_window_group) {
                parent.remove_child(actor);
                global.window_group.add_child(actor);
            }
            pipLog(`${describe(window)} back among the windows`);
        }
    }

    /** @returns {boolean} whether the window's actor is above the chrome */
    isLifted(window) {
        return this._lifted.has(window);
    }

    _queueAvoidDock(window) {
        if (this._dockMode !== 'pip-avoids' || this._avoidIds.has(window) ||
            !this.isPipLike(window))
            return;
        this._avoidIds.set(window, GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._avoidIds.delete(window);
            this._avoidDock(window);
            return GLib.SOURCE_REMOVE;
        }));
    }

    // pip-avoids: a PiP over the dock's place moves up above it.
    _avoidDock(window) {
        const dock = Main.dock;
        if (!dock || this._gone.has(window) || this._grabbed === window ||
            this._dockMode !== 'pip-avoids' || !this.isPipLike(window) ||
            window.minimized || window.get_monitor() !== Main.layoutManager.primaryIndex)
            return;
        const dash = dock.dashRect;
        const f = window.get_frame_rect();
        if (dash.width <= 0 || dash.height <= 0 ||
            f.x >= dash.x + dash.width || dash.x >= f.x + f.width ||
            f.y >= dash.y + dash.height || dash.y >= f.y + f.height)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(window.get_monitor());
        const y = Math.max(area.y, Math.round(dash.y - DOCK_GAP - f.height));
        pipLog(`${describe(window)} moved out of the dock's place (y ${f.y} -> ${y})`);
        window.move_frame(true, f.x, y);
    }

    // --- overview -----------------------------------------------------------

    // The PiPs drawn over the overview.
    overviewWindows() {
        return [...this._windows].filter(w => this.isPipLike(w) && !this._gone.has(w) &&
            !w.minimized && w.get_compositor_private() && this._isShown(w));
    }

    /** @returns {?OverviewLayer} the PiPs over the overview, while it shows */
    get overviewLayer() {
        return this._overviewLayer;
    }

    _syncOverview() {
        if (Main.overview.visible && this.overviewWindows().length > 0) {
            if (this._overviewLayer)
                this._overviewLayer.sync();
            else
                this._overviewLayer = new OverviewLayer(this);
        } else if (this._overviewLayer) {
            this._overviewLayer.destroy();
            this._overviewLayer = null;
        }
    }

    destroy() {
        const proto = Shell.App.prototype;
        proto.activate_full = this._origActivateFull;
        proto.activate = this._origActivate;
        this._overviewLayer?.destroy();
        this._overviewLayer = null;
        if (this._releaseId)
            GLib.source_remove(this._releaseId);
        if (this._refocusId)
            GLib.source_remove(this._refocusId);
        for (const id of this._avoidIds.values())
            GLib.source_remove(id);
        this._avoidIds.clear();
        const dockMode = this._dockMode;
        this._dockMode = 'dodge';
        for (const window of this._windows) {
            this._syncLift(window);
            const state = this._pips.get(window);
            if (state)
                this._revert(window, state);
            window.disconnectObject(this);
        }
        this._dockMode = dockMode;
        this._pips.clear();
        this._windows.clear();
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._settings.disconnectObject(this);
    }
}
