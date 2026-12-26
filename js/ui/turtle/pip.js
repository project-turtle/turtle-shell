// turtle-shell: picture-in-picture windows (Firefox's and Chrome's video
// popouts) float above everything as a layer of their own instead of
// behaving like ordinary windows. Replaces the "PiP on top" extension.
//
// What makes a window a PiP: its title is one of the `titles` setting
// (Firefox "Picture-in-Picture", Chrome "Picture in picture"); the title is
// all a Wayland compositor learns about it.
//
// What a PiP gets (org.gnome.shell.turtle.pip, Turtle Settings →
// Picture-in-Picture, applied live):
//  - always on top (the core of a PiP; only turned off again if this
//    module turned it on), and with `all-workspaces` it tags along: on
//    every workspace of its monitor. The window menu (windowMenu.js) leaves
//    out Always on Top, and Tag Along while the setting decides it.
//  - not in the dock's dots or window picker (dockApps.js appWindows()),
//    not in Super+Tab / Alt+Tab, where with the focus on the PiP the first
//    press goes back to the window before it (altTab.js), and no workspace
//    strip when dragged (windowDrop.js).
//  - activating the app (a dock click, Spotlight) goes to one of its other
//    windows, never the PiP (which, being on every workspace, ShellApp
//    would otherwise prefer).
//  - the focus from a click on it until the pointer leaves it (or it leaves
//    the pointer): then the focus goes back to the last window used, so
//    typing goes on where it was. At once when mutter hands it the focus
//    otherwise (it opened, the focused window closed, it was activated).
//    An explicit choice (Main.activateWindow()) lets it keep the focus.
//  - the dock slides away when it covers the dock, as for any window.
//  - with `snap-to` it rests at the edges and corners of the screen (or
//    only the corners), glides there when let go of or thrown, and the top
//    bar pushes it (pipSnap.js).
//  - with `hover-action` it moves out of the pointer's way, or turns
//    see-through; its app only hears of the pointer while Super is held
//    (pipHover.js).
//  - in the overview, when it tags along, it has no window preview; a copy
//    of it floats above the overview, pushed into the nearest corner of its
//    monitor and smaller, following the overview 1:1. Clicks go through it
//    to what is underneath, and it turns see-through while the pointer is
//    over it (by as much as the overview is open). Its size there:
//    `overview-scale` of its own (default 1, as large as on the desktop),
//    capped at `overview-max-size` of the monitor (both development
//    settings). A PiP that doesn't tag
//    along is an ordinary window preview on its workspace.
//
// Log lines are prefixed with "turtle-pip:".

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from '../main.js';
import {PipHover, GHOST_OPACITY} from './pipHover.js';
import {PipSnap} from './pipSnap.js';
import * as SwitchProgress from './switchProgress.js';

const SCHEMA = 'org.gnome.shell.turtle.pip';

const PIP_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.UTILITY,
    Meta.WindowType.DIALOG,
];

const BUTTONS_MASK = Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;

// How often a click's release is checked for.
const RELEASE_POLL_MS = 30;
// In the overview's corner: gap to the screen's edges.
const CORNER_MARGIN = 24;
// Room left for the workspace strip at the top of a monitor in the overview
// (workspaceStrip.js MAX_THUMBNAIL_SCALE, plus its padding).
const STRIP_SCALE = 0.14;
const HOVER_TIME = 150;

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

// The PiPs floating over the overview. Not reactive: clicks go through to
// the overview underneath.
class OverviewLayer {
    constructor(manager) {
        this._manager = manager;
        this._actor = new St.Widget({
            name: 'turtlePipOverviewLayer',
            reactive: false,
            x: 0,
            y: 0,
        });
        const group = Main.layoutManager.overviewGroup;
        group.add_child(this._actor);
        // Above the views of the other monitors too, which the overview
        // makes again (in overviewGroup) when a swipe starts.
        group.connectObject('child-added', (_group, child) => {
            if (child !== this._actor)
                group.set_child_above_sibling(this._actor, null);
        }, this);
        // window -> {clone, rect: the frame's place on screen, hovered,
        // hover: St.Adjustment easing 0..1 with the pointer over it}
        this._clones = new Map();
        SwitchProgress.overviewAdjustment()?.connectObject('notify::value',
            () => this.layout(), this);
        global.stage.connectObject('captured-event', (_stage, event) => {
            if (event.type() === Clutter.EventType.MOTION)
                this._syncHover(...event.get_coords());
            return Clutter.EVENT_PROPAGATE;
        }, this);
        this.sync();
    }

    get actor() {
        return this._actor;
    }

    // The clone standing in for a window, if any.
    cloneOf(window) {
        return this._clones.get(window)?.clone ?? null;
    }

    // Adds a clone of each PiP on screen, drops the ones of PiPs gone.
    sync() {
        const windows = this._manager.overviewWindows();
        for (const [window, entry] of this._clones) {
            if (!windows.includes(window)) {
                entry.hover.remove_transition('value');
                entry.clone.destroy();
                this._clones.delete(window);
            }
        }
        for (const window of windows) {
            if (this._clones.has(window))
                continue;
            const actor = window.get_compositor_private();
            const clone = new Clutter.Clone({source: actor, reactive: false});
            this._actor.add_child(clone);
            const hover = new St.Adjustment({actor: clone, lower: 0, upper: 1, value: 0});
            const entry = {clone, rect: null, hovered: false, hover};
            hover.connect('notify::value', () => this._syncOpacity(entry));
            this._clones.set(window, entry);
            // See-through already on the desktop: stays so.
            if (this._manager.hover?.ghosts(window)) {
                entry.hovered = true;
                hover.value = 1;
            }
        }
        this._actor.get_parent()?.set_child_above_sibling(this._actor, null);
        this.layout();
    }

    // Where the window's actor goes when pushed into the nearest corner of
    // its monitor: {x, y, scale}.
    _cornerOf(window, actor) {
        const cornerScale = this._manager.settings.get_double('overview-scale');
        const maxSize = this._manager.settings.get_double('overview-max-size');
        const index = window.get_monitor();
        const monitor = Main.layoutManager.monitors[index];
        const frame = window.get_frame_rect();
        if (!monitor || frame.width <= 0 || frame.height <= 0)
            return {x: actor.x, y: actor.y, scale: 1};
        const scale = Math.min(cornerScale,
            monitor.width * maxSize / frame.width,
            monitor.height * maxSize / frame.height);
        let top = monitor.y + monitor.height * STRIP_SCALE;
        if (index === Main.layoutManager.primaryIndex)
            top += Main.panel.height;
        const width = frame.width * scale;
        const height = frame.height * scale;
        const left = frame.x + frame.width / 2 < monitor.x + monitor.width / 2;
        const upper = frame.y + frame.height / 2 < monitor.y + monitor.height / 2;
        const frameX = left
            ? monitor.x + CORNER_MARGIN : monitor.x + monitor.width - CORNER_MARGIN - width;
        const frameY = upper
            ? top + CORNER_MARGIN : monitor.y + monitor.height - CORNER_MARGIN - height;
        // The actor is larger than the frame (shadows, invisible borders).
        return {
            x: frameX - (frame.x - actor.x) * scale,
            y: frameY - (frame.y - actor.y) * scale,
            scale,
        };
    }

    layout() {
        const progress = SwitchProgress.overviewProgress();
        for (const [window, entry] of this._clones) {
            const actor = window.get_compositor_private();
            if (!actor)
                continue;
            const corner = this._cornerOf(window, actor);
            const x = lerp(actor.x, corner.x, progress);
            const y = lerp(actor.y, corner.y, progress);
            const scale = lerp(1, corner.scale, progress);
            entry.clone.set({x, y, scale_x: scale, scale_y: scale});
            const frame = window.get_frame_rect();
            entry.rect = {
                x: x + (frame.x - actor.x) * scale,
                y: y + (frame.y - actor.y) * scale,
                width: frame.width * scale,
                height: frame.height * scale,
            };
        }
        this._syncHover();
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the pointer is over the window's copy
     */
    isHovered(window) {
        return !!this._clones.get(window)?.hovered;
    }

    // See-through while the pointer is over it, as much as the overview is
    // open (so it fades in and out with the overview, 1:1). One that ghosts
    // is on the desktop too.
    _syncOpacity(entry) {
        const amount = entry.hover.value *
            (this._manager.hover?.mode === 'ghost' ? 1 : SwitchProgress.overviewProgress());
        entry.clone.opacity = Math.round(lerp(255, GHOST_OPACITY, amount));
    }

    _syncHover(px, py) {
        if (px === undefined)
            [px, py] = global.get_pointer();
        for (const entry of this._clones.values()) {
            const r = entry.rect;
            const hovered = !!r && px >= r.x && px < r.x + r.width &&
                py >= r.y && py < r.y + r.height;
            if (hovered !== entry.hovered) {
                entry.hovered = hovered;
                entry.hover.ease(hovered ? 1 : 0, {
                    duration: HOVER_TIME,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
            this._syncOpacity(entry);
        }
    }

    destroy() {
        SwitchProgress.overviewAdjustment()?.disconnectObject(this);
        global.stage.disconnectObject(this);
        Main.layoutManager.overviewGroup.disconnectObject(this);
        for (const entry of this._clones.values())
            entry.hover.remove_transition('value');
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
        this._gone = new WeakSet();
        // Windows mapped at least once (see _onMapped()).
        this._ready = new WeakSet();
        this._lastFocus = null;
        this._allowed = null;
        this._grabbed = null;
        // The clicked PiP that has the focus: {window, pollId}.
        this._held = null;
        this._refocusId = 0;
        this._overviewLayer = null;
        this._snap = null;
        this._hover = null;
        this._readSettings();
        this._syncBehavior();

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
    }

    _onSettingChanged(key) {
        this._readSettings();
        pipLog(`setting ${key} changed`);
        this._syncBehavior();
        // What a window is (and what was applied to it) may change.
        for (const window of this._windows)
            this._classify(window);
        this._syncOverview();
        this._overviewLayer?.layout();
    }

    // --- snapping to the edges, and what the pointer does -------------------

    _syncBehavior() {
        const snapTo = this._settings.get_string('snap-to');
        const hoverAction = this._settings.get_string('hover-action');

        if (this._hover && this._hover.mode !== hoverAction) {
            this._hover.destroy();
            this._hover = null;
        }

        // (What dodges is moved by it too.)
        if (snapTo === 'off' && hoverAction !== 'dodge') {
            this._snap?.destroy();
            this._snap = null;
        } else if (this._snap) {
            this._snap.setMode(snapTo);
            this._snap.syncGap();
        } else {
            this._snap = new PipSnap(this, snapTo);
            for (const window of this._pips.keys())
                this._snap.add(window);
        }

        if (!this._hover && hoverAction !== 'stay')
            this._hover = new PipHover(this, hoverAction);
    }

    /** @returns {Meta.Window[]} the PiPs */
    get windows() {
        return [...this._pips.keys()];
    }

    /** @returns {?PipHover} what they do with the pointer over them, if anything */
    get hover() {
        return this._hover;
    }

    /** @returns {?PipSnap} what snaps and moves the PiPs, while something does */
    get snap() {
        return this._snap;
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
        return !!window && this._pips.has(window);
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window is a PiP that tags along (on
     *   all workspaces): it floats above the overview instead of having a
     *   window preview, and stays out of the workspace strips
     */
    floatsAbove(window) {
        return this.isPip(window) && window.is_on_all_workspaces();
    }

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window is a PiP whose Tag Along the
     *   `all-workspaces` setting decides (left out of the window menu)
     */
    tagsAlongBySetting(window) {
        return this.isPip(window) && this._settings.get_boolean('all-workspaces');
    }

    _matches(window) {
        if (!this._enabled || window.is_override_redirect() ||
            !PIP_TYPES.includes(window.get_window_type()) || window._turtleUnmanaged)
            return false;
        return this._titles.has((window.get_title() ?? '').trim());
    }

    _track(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        window.connectObject(
            'notify::title', () => this._classify(window),
            'notify::fullscreen', () => this._classify(window),
            'notify::maximized-horizontally', () => this._classify(window),
            'notify::maximized-vertically', () => this._classify(window),
            'notify::on-all-workspaces', () => this._syncOverview(),
            'notify::minimized', () => this._onMinimized(window),
            'notify::mapped', () => this._onMapped(window),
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
        this._snap?.remove(window, {gone: true});
        this._hover?.remove(window, {gone: true});
        if (this._held?.window === window)
            this._stopHolding();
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
            this._snap?.add(window, {opened: true});
            this._hover?.sync();
        } else if (applied) {
            this._pips.delete(window);
            this._snap?.remove(window);
            this._hover?.remove(window);
            if (this._held?.window === window)
                this._stopHolding();
            pipLog(`${describe(window)} is no longer a PiP`);
            this._revert(window, applied);
        } else {
            return;
        }
        this._queueChromeUpdate();
        this._syncOverview();
    }

    _apply(window, state) {
        // Not while full screen or maximized (virtualWorkspaces.js
        // _onFillsScreen() turns both off); again once it leaves.
        if (window.is_fullscreen() || window.is_maximized())
            return;
        if (!window.is_above()) {
            window.make_above();
            state.above = true;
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

    // A PiP can't be hidden: with no dock icon or Super+Tab entry it
    // couldn't be brought back (window menu: no Hide; Super+H: nothing,
    // windowManager.js). Hidden anyway (the app, a titlebar button): shown
    // again.
    _onMinimized(window) {
        if (window.minimized && this.isPip(window))
            window.unminimize();
        this._syncOverview();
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
        if (app.get_state() !== Shell.AppState.RUNNING)
            return null;
        const windows = app.get_windows();
        if (windows.length === 0 || !this.isPip(windows[0]))
            return null;
        return windows.find(w => !this.isPip(w)) ?? null;
    }

    // --- focus --------------------------------------------------------------

    /**
     * @param {Meta.Window} window
     * @returns {boolean} whether the window's workspace shows
     */
    isShown(window) {
        const vws = Main.virtualWorkspaces;
        if (vws)
            return vws.isWindowShown(window);
        return window.located_on_workspace(global.workspace_manager.get_active_workspace());
    }

    /**
     * @param {Meta.Window} pip
     * @returns {?Meta.Window} the window the focus goes back to from a PiP:
     *   the last one used, if still on screen, else the most recent one on
     *   screen
     */
    focusTarget(pip) {
        const usable = w => w && w !== pip && !this._gone.has(w) && !this.isPip(w) &&
            !w.minimized && w.get_compositor_private() && this.isShown(w);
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
        if (!this.isPip(focus)) {
            this._lastFocus = focus;
            this._stopHolding();
            return;
        }
        if (this._held?.window === focus)
            return;
        if (this._allowed === focus) {
            this._allowed = null;
            return;
        }
        if (this._pressedOn(focus))
            this._holdFocus(focus);
        else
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
        const target = this.focusTarget(pip);
        const time = global.display.get_current_time_roundtrip();
        pipLog(`focus off ${describe(pip)} (${reason}) -> ${target ? describe(target) : 'none'}`);
        if (target)
            target.focus(time);
        else
            global.display.unset_input_focus(time);
    }

    // Clicked, it keeps the focus until the pointer leaves it.
    _holdFocus(window) {
        this._stopHolding();
        const held = this._held = {window, pollId: 0};
        const check = () => this._checkHeld();
        // (Shell event handlers never see the pointer over a window.)
        global.backend.get_cursor_tracker().connectObject(
            'position-invalidated', check, held);
        // It may leave the pointer, too: thrown, or smaller.
        window.connectObject(
            'position-changed', check,
            'size-changed', check,
            held);
        this._checkHeld();
    }

    _stopHolding() {
        const held = this._held;
        if (!held)
            return;
        this._held = null;
        if (held.pollId)
            GLib.source_remove(held.pollId);
        global.backend.get_cursor_tracker().disconnectObject(held);
        held.window.disconnectObject(held);
    }

    _checkHeld() {
        const held = this._held;
        if (!held)
            return;
        const {window} = held;
        const [px, py, mods] = global.get_pointer();
        if (mods & BUTTONS_MASK || this._grabbed === window) {
            // (Nothing tells of the release.)
            held.pollId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELEASE_POLL_MS, () => {
                const [, , now] = global.get_pointer();
                if (now & BUTTONS_MASK || this._grabbed === window)
                    return GLib.SOURCE_CONTINUE;
                held.pollId = 0;
                this._checkHeld();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        // (With a menu of the shell open: once it is closed.)
        if (Main.modalCount > 0 || this._isOver(window, px, py))
            return;
        this._stopHolding();
        this._queueRefocus(window, 'pointer left');
    }

    // Whether the pointer is over the window, or a menu or dialog of it.
    _isOver(window, px, py) {
        if (this._snap?.isTucked(window))
            return false;
        const contains = w => {
            const r = w.get_frame_rect();
            return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
        };
        let over = contains(window);
        window.foreach_transient(w => {
            over ||= !w.is_hidden() && contains(w);
            return !over;
        });
        return over;
    }

    _onGrabEnd(window) {
        if (this._grabbed === window)
            this._grabbed = null;
    }

    // --- overview -----------------------------------------------------------

    // The PiPs drawn over the overview.
    overviewWindows() {
        return [...this._pips.keys()].filter(w => !this._gone.has(w) &&
            w.is_on_all_workspaces() &&
            !w.minimized && w.get_compositor_private() && this.isShown(w));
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
        this._hover?.destroy();
        this._hover = null;
        this._snap?.destroy();
        this._snap = null;
        this._overviewLayer?.destroy();
        this._overviewLayer = null;
        this._stopHolding();
        if (this._refocusId)
            GLib.source_remove(this._refocusId);
        for (const window of this._windows) {
            const state = this._pips.get(window);
            if (state)
                this._revert(window, state);
            window.disconnectObject(this);
        }
        this._pips.clear();
        this._windows.clear();
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._settings.disconnectObject(this);
    }
}
