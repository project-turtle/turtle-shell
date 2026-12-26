import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Config from '../misc/config.js';
import * as CtrlAltTab from './ctrlAltTab.js';
import * as DND from './dnd.js';
import * as PopupMenu from './popupMenu.js';
import * as PanelMenu from './panelMenu.js';
import {QuickSettingsMenu, SystemIndicator} from './quickSettings.js';
import * as Main from './main.js';
import * as Util from '../misc/util.js';

import * as RemoteAccessStatus from './status/remoteAccess.js';
import * as PowerProfileStatus from './status/powerProfiles.js';
import * as RFKillStatus from './status/rfkill.js';
import * as CameraStatus from './status/camera.js';
import * as VolumeStatus from './status/volume.js';
import * as BrightnessStatus from './status/brightness.js';
import * as SystemStatus from './status/system.js';
import * as LocationStatus from './status/location.js';
import * as NightLightStatus from './status/nightLight.js';
import * as DarkModeStatus from './status/darkMode.js';
import * as DoNotDisturb from './status/doNotDisturb.js';
import * as BacklightStatus from './status/backlight.js';
import * as ThunderboltStatus from './status/thunderbolt.js';
import * as AutoRotateStatus from './status/autoRotate.js';
import * as BackgroundAppsStatus from './status/backgroundApps.js';

import {DateMenuButton} from './dateMenu.js';
import {ATIndicator} from './status/accessibility.js';
import {InputSourceIndicator} from './status/keyboard.js';
import {DwellClickIndicator} from './status/dwellClick.js';
import {ScreenRecordingIndicator, ScreenSharingIndicator} from './status/remoteAccess.js';

const BUTTON_DND_ACTIVATION_TIMEOUT = 250;

const N_QUICK_SETTINGS_COLUMNS = 2;

const INACTIVE_WORKSPACE_DOT_SCALE = 0.75;

// turtle-shell: dots coming and going grow and shrink their width (and the
// gap before them) along with their scale, so the dots beside them slide
// over and the centered indicator resizes smoothly instead of jumping.
const WORKSPACE_DOT_ANIMATION_TIME = 400; // ms

const WorkspaceDot = GObject.registerClass({
    Properties: {
        'expansion': GObject.ParamSpec.double('expansion', null, null,
            GObject.ParamFlags.READWRITE,
            0.0, 1.0, 0.0),
        'width-multiplier': GObject.ParamSpec.double(
            'width-multiplier', null, null,
            GObject.ParamFlags.READWRITE,
            1.0, 10.0, 1.0),
        // turtle-shell: how far the dot is in (0: gone, 1: there).
        'presence': GObject.ParamSpec.double(
            'presence', null, null,
            GObject.ParamFlags.READWRITE,
            0.0, 1.0, 1.0),
    },
}, class WorkspaceDot extends Clutter.Actor {
    constructor(params = {}) {
        super({
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            ...params,
        });

        this._dot = new St.Widget({
            style_class: 'workspace-dot',
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            request_mode: Clutter.RequestMode.WIDTH_FOR_HEIGHT,
        });
        this.add_child(this._dot);

        // turtle-shell: the box's spacing, kept before every dot but the
        // first (setGap(), from WorkspaceIndicators; _getGap()).
        this._gap = 0;
        this._widthMultiplierTo = null;
        this._following = false;

        this.connect('notify::width-multiplier', () => this.queue_relayout());
        this.connect('notify::expansion', () => {
            this._updateVisuals();
            this.queue_relayout();
        });
        this.connect('notify::presence', () => {
            this._updateVisuals();
            this.queue_relayout();
            // Their gaps follow this dot's presence (_getGap()).
            for (let next = this.get_next_sibling(); next; next = next.get_next_sibling())
                next.queue_relayout();
        });
        this._updateVisuals();

        this._destroying = false;
    }

    // turtle-shell
    setGap(gap) {
        if (this._gap === gap)
            return;
        this._gap = gap;
        this.queue_relayout();
    }

    // turtle-shell: the gap before this dot, if any dot is before it. It
    // comes and goes with the dots before it too: the gap after a first dot
    // that comes or goes (it has none before it) comes and goes with that
    // dot.
    _getGap() {
        let before = 0;
        for (let prev = this.get_previous_sibling(); prev; prev = prev.get_previous_sibling())
            before = Math.max(before, prev.presence);
        return this._gap * before;
    }

    // turtle-shell: eases when the number of dots changes the active dot's
    // width.
    setWidthMultiplier(value, animate) {
        if (this._widthMultiplierTo === value)
            return;
        this._widthMultiplierTo = value;
        if (animate) {
            this.ease_property('width-multiplier', value, {
                duration: WORKSPACE_DOT_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this.remove_transition('width-multiplier');
            this.widthMultiplier = value;
        }
    }

    _updateVisuals() {
        const {expansion, presence} = this;
        const scale =
            Util.lerp(INACTIVE_WORKSPACE_DOT_SCALE, 1.0, expansion) * presence;

        this._dot.set({
            opacity: Util.lerp(0.50, 1.0, expansion) * 255,
            scaleX: scale,
            scaleY: scale,
        });
    }

    _getDotWidths(forHeight) {
        const factor = Util.lerp(1.0, this.widthMultiplier, this.expansion);
        return this._dot.get_preferred_width(forHeight).map(v => v * factor);
    }

    // turtle-shell: the gap before the dot and the dot itself come and go
    // with its presence.
    vfunc_get_preferred_width(forHeight) {
        const gap = this._getGap();
        return this._getDotWidths(forHeight).map(v =>
            Math.round((v + gap) * this.presence));
    }

    vfunc_get_preferred_height(forWidth) {
        return this._dot.get_preferred_height(forWidth);
    }

    // turtle-shell: the dot keeps its full size, centered in what is left
    // after the gap, and scales down with the presence (_updateVisuals()).
    vfunc_allocate(box) {
        this.set_allocation(box);

        const [width, height] = box.get_size();
        const gap = this._getGap() * this.presence;
        const [, dotWidth] = this._getDotWidths(height);
        box.set_origin(gap + (width - gap - dotWidth) / 2, 0);
        box.set_size(dotWidth, height);
        this._dot.allocate(box);
    }

    // turtle-shell: sets the presence as a switch away from the dot's
    // workspace moves (it goes once left), or brings it back to 1. Leaves
    // a dot coming in (scaleIn()) alone.
    followPresence(value) {
        if (value >= 1 && !this._following)
            return;
        this._following = value < 1;
        this.remove_transition('presence');
        this.presence = value;
    }

    get following() {
        return this._following;
    }

    scaleIn() {
        this._following = false;
        this.presence = 0;
        this.ease_property('presence', 1.0, {
            duration: WORKSPACE_DOT_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    scaleOutAndDestroy() {
        this._destroying = true;

        this.ease_property('presence', 0.0, {
            duration: WORKSPACE_DOT_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: () => this.destroy(),
        });
    }

    get destroying() {
        return this._destroying;
    }
});

const WorkspaceIndicators = GObject.registerClass(
class WorkspaceIndicators extends St.BoxLayout {
    // turtle-shell: per-monitor groups pass their own adjustment.
    constructor(adjustment = null) {
        super();

        this._dotGap = 0;
        this._renumbering = false;
        this._workspacesAdjustment = adjustment ?? Main.createWorkspacesAdjustment(this);
        this._workspacesAdjustment.connectObject(
            'notify::value', () => this._updateExpansion(),
            'notify::upper', () => this._recalculateDots(),
            this);

        for (let i = 0; i < this._workspacesAdjustment.upper; i++)
            this.insert_child_at_index(new WorkspaceDot(), i);
        this._updateExpansion();
    }

    // turtle-shell: the theme's spacing goes into the dots (the gap before
    // each but the first), so it comes and goes with them.
    vfunc_style_changed() {
        super.vfunc_style_changed();
        this._dotGap = this.get_theme_node().get_length('spacing');
        this.layout_manager.spacing = 0;
        this._updateExpansion();
    }

    _getActiveIndicators() {
        return [...this].filter(i => !i.destroying);
    }

    _recalculateDots() {
        const activeIndicators = this._getActiveIndicators();
        const nIndicators = activeIndicators.length;
        const targetIndicators = this._workspacesAdjustment.upper;

        let remaining = Math.abs(nIndicators - targetIndicators);
        while (remaining--) {
            if (nIndicators < targetIndicators) {
                // turtle-shell: after the last dot staying (not after dots
                // going away there).
                const indicator = new WorkspaceDot();
                this.insert_child_above(indicator,
                    this._getActiveIndicators().at(-1) ?? null);
                indicator.scaleIn();
            } else {
                const indicator = activeIndicators[nIndicators - remaining - 1];
                indicator.scaleOutAndDestroy();
            }
        }

        this._updateExpansion();
    }

    _updateExpansion() {
        // turtle-shell: see renumber().
        if (this._renumbering)
            return;
        const indicators = this._getActiveIndicators();
        const activeWorkspace = this._workspacesAdjustment.value;

        const multiplierFor = nIndicators => {
            if (nIndicators <= 2)
                return 3.625;
            else if (nIndicators <= 5)
                return 3.25;
            else
                return 2.75;
        };
        // turtle-shell: dots following a switch away (followPresences())
        // count by their presence, so the width moves along with them.
        const following = indicators.filter(i => i.following);
        const n = indicators.length -
            following.reduce((sum, i) => sum + 1 - i.presence, 0);
        const fewer = Math.floor(n);
        const widthMultiplier = Util.lerp(multiplierFor(fewer),
            multiplierFor(fewer + 1), n - fewer);

        // turtle-shell: dots going away (anywhere, renumber()) keep their
        // look and take no index.
        indicators.forEach((indicator, index) => {
            const distance = Math.abs(index - activeWorkspace);
            indicator.expansion = Math.clamp(1 - distance, 0, 1);
            // turtle-shell: eased, except for dots just coming in and while
            // dots follow a switch.
            indicator.setWidthMultiplier(widthMultiplier,
                following.length === 0 && !indicator.get_transition('presence'));
        });
        for (const indicator of this)
            indicator.setGap(this._dotGap);
    }

    // turtle-shell: workspaces were removed or inserted (the 'renumbered'
    // signal of virtualWorkspaces.js; map[old index] is the new index or
    // -1): the dots of removed workspaces go where they are, and new ones
    // come in where theirs were inserted, instead of dots going or coming
    // at the end. syncAdjustment then moves the adjustment along (count and
    // shown workspace), the dots updating once for both. Returns false if
    // the dots don't match the map.
    renumber(map, count, syncAdjustment) {
        const dots = this._getActiveIndicators();
        if (dots.length !== map.length)
            return false;
        const kept = new Array(count).fill(null);
        map.forEach((to, from) => {
            if (to < 0 || to >= count || kept[to])
                dots[from].scaleOutAndDestroy();
            else
                kept[to] = dots[from];
        });
        let prev = null;
        for (let i = 0; i < count; i++) {
            if (!kept[i]) {
                kept[i] = new WorkspaceDot();
                if (prev)
                    this.insert_child_above(kept[i], prev);
                else
                    this.insert_child_at_index(kept[i], 0);
                kept[i].scaleIn();
            }
            prev = kept[i];
        }
        this._renumbering = true;
        try {
            syncAdjustment();
        } finally {
            this._renumbering = false;
        }
        this._updateExpansion();
        return true;
    }

    // turtle-shell: presenceOf(index) for each dot staying
    // (WorkspaceDot.followPresence()).
    followPresences(presenceOf) {
        this._getActiveIndicators().forEach((dot, index) =>
            dot.followPresence(presenceOf(index)));
        this._updateExpansion();
    }
});

// turtle-shell: with per-monitor workspaces, one group of dots per monitor,
// ordered like the monitors (left to right, then top to bottom). The dots
// follow switch animations and swipes. `only` limits them to one monitor:
// 'primary', or a monitor index (the pills on other monitors,
// workspacePills.js).
const VirtualWorkspaceIndicators = GObject.registerClass(
class VirtualWorkspaceIndicators extends St.BoxLayout {
    constructor(vws, only = null) {
        super({style: 'spacing: 12px;'});

        this._vws = vws;
        this._only = only;
        this._groups = [];
        this._rebuild();

        vws.connectObject(
            'changed', () => this._sync(true),
            'progress', (_vws, monitor) => this._syncProgress(monitor),
            'renumbered', (_vws, monitor, map) => this._renumber(monitor, map),
            this);
        Main.layoutManager.connectObject('monitors-changed',
            () => this._rebuild(), this);
    }

    _rebuild() {
        this._groups?.forEach(({adjustment}) => adjustment.remove_transition('value'));
        this.destroy_all_children();
        const monitors = Main.layoutManager.monitors;
        let order;
        if (this._only === null) {
            order = [...monitors.keys()].sort((a, b) =>
                monitors[a].x - monitors[b].x || monitors[a].y - monitors[b].y);
        } else {
            const only = this._only === 'primary'
                ? Main.layoutManager.primaryIndex : this._only;
            order = [only].filter(i => monitors[i]);
        }
        this._groups = order.map(monitor => {
            const adjustment = new St.Adjustment({
                actor: this,
                value: this._vws.getProgress(monitor),
                lower: 0,
                page_increment: 1,
                page_size: 1,
                step_increment: 0,
                upper: this._vws.getCount(monitor),
            });
            const indicators = new WorkspaceIndicators(adjustment);
            indicators.name = `turtleWorkspaceDots${monitor}`;
            this.add_child(indicators);
            const group = {monitor, adjustment, indicators};
            adjustment.connect('notify::value', () => this._followSwitch(group));
            return group;
        });
    }

    // The dot of an empty workspace that goes once left (not the one at the
    // end) shrinks as the shown workspace moves away from it, 1:1 with a
    // swipe or switch animation, so it is already gone when the workspace
    // is removed (_renumber()) and the dots beside it have slid over.
    _followSwitch({monitor, adjustment, indicators}) {
        const value = Math.clamp(adjustment.value, 0, adjustment.upper - 1);
        indicators.followPresences(ws => this._vws.isDroppedWhenLeft(monitor, ws)
            ? Math.clamp(1 - Math.abs(value - ws), 0, 1)
            : 1);
    }

    _sync(animate) {
        for (const group of this._groups)
            this._syncGroup(group, animate);
    }

    // Workspaces removed or inserted: the dots of those go or come where
    // they are (WorkspaceIndicators.renumber()), and the dot of the shown
    // workspace stays the bright one (no easing over).
    _renumber(monitor, map) {
        const group = this._groups.find(g => g.monitor === monitor);
        // An inserted workspace counts before a window moves into it.
        const count = Math.max(this._vws.getCount(monitor), ...map.map(i => i + 1));
        group?.indicators.renumber(map, count,
            () => this._syncGroup(group, false, count));
    }

    _syncGroup(group, animate, upper = this._vws.getCount(group.monitor)) {
        const {monitor, adjustment} = group;
        // Grow first: the value is clamped to the range.
        if (upper > adjustment.upper)
            adjustment.upper = upper;
        const value = this._vws.getProgress(monitor);
        if (Math.abs(adjustment.value - value) > 0.001) {
            adjustment.remove_transition('value');
            if (animate && St.Settings.get().enable_animations) {
                adjustment.ease(value, {
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else {
                adjustment.value = value;
            }
        }
        if (upper < adjustment.upper)
            adjustment.upper = upper;
        this._followSwitch(group);
    }

    _syncProgress(monitor) {
        const group = this._groups.find(g => g.monitor === monitor);
        if (!group)
            return;
        group.adjustment.remove_transition('value');
        group.adjustment.value = this._vws.getProgress(monitor);
    }

    getMonitorGroup(monitor) {
        return this._groups.find(g => g.monitor === monitor) ?? null;
    }
});

class ActivitiesButton extends PanelMenu.Button {
    static {
        GObject.registerClass(this);

        const bindingPool = this.get_binding_pool();

        bindingPool.install_closure(
            'toggle', Clutter.KEY_Return, Clutter.RELEASE_MASK,
            obj => {
                obj._toggleAction();
                return Clutter.EVENT_STOP;
            });
        bindingPool.install_closure(
            'toggle', Clutter.KEY_space, Clutter.RELEASE_MASK,
            obj => {
                obj._toggleAction();
                return Clutter.EVENT_STOP;
            });
    }

    _init() {
        super._init(0.0, null, true);

        this.set({
            name: 'panelActivities',
            accessible_role: Atk.Role.TOGGLE_BUTTON,
            /* Translators: If there is no suitable word for "Activities"
               in your language, you can use the word for "Overview". */
            accessible_name: _('Activities'),
        });

        this._workspaceIndicators = new WorkspaceIndicators();
        this.add_child(this._workspaceIndicators);
        if (Main.virtualWorkspaces)
            this.useVirtualWorkspaces(Main.virtualWorkspaces);

        Main.overview.connectObject('showing',
            () => this.add_style_pseudo_class('checked'),
            this);
        Main.overview.connectObject('hiding',
            () => this.remove_style_pseudo_class('checked'),
            this);

        this._xdndTimeOut = 0;

        this._clickGesture = new Clutter.ClickGesture();
        this._clickGesture.connect('recognize', () => {
            if (Main.overview.shouldToggleByCornerOrButton())
                Main.overview.toggle();
        });
        this.add_action(this._clickGesture);
    }

    // turtle-shell: per-monitor dots instead of the global workspaces.
    useVirtualWorkspaces(vws) {
        if (this._workspaceIndicators instanceof VirtualWorkspaceIndicators)
            return;
        this._workspaceIndicators.destroy();
        this._workspaceIndicators =
            new VirtualWorkspaceIndicators(vws, this._dotsMonitor);
        this.add_child(this._workspaceIndicators);
    }

    // Whose workspaces the dots show (see VirtualWorkspaceIndicators).
    get _dotsMonitor() {
        return null;
    }

    handleDragOver(source, _actor, _x, _y, _time) {
        if (source !== Main.xdndHandler)
            return DND.DragMotionResult.CONTINUE;

        if (this._xdndTimeOut !== 0)
            GLib.source_remove(this._xdndTimeOut);
        this._xdndTimeOut = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, BUTTON_DND_ACTIVATION_TIMEOUT, () => {
            this._xdndToggleOverview();
        });
        GLib.Source.set_name_by_id(this._xdndTimeOut, '[gnome-shell] this._xdndToggleOverview');

        return DND.DragMotionResult.CONTINUE;
    }

    vfunc_scroll_event(event) {
        return Main.wm.handleWorkspaceScroll(event);
    }

    _toggleAction() {
        if (Main.overview.shouldToggleByCornerOrButton()) {
            Main.overview.toggle();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _xdndToggleOverview() {
        const [x, y] = global.get_pointer();
        const pickedActor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);

        if (pickedActor === this && Main.overview.shouldToggleByCornerOrButton())
            Main.overview.toggle();

        GLib.source_remove(this._xdndTimeOut);
        this._xdndTimeOut = 0;
    }
}

// turtle-shell: the workspace indicator in the center of the turtle panel.
// The Activities button without its corner: the primary monitor's
// workspaces, and a click anywhere on it toggles the overview. Scrolling
// switches the primary monitor's workspace (WindowManager.
// handleWorkspaceScroll uses the monitor under the pointer).
class WorkspaceIndicatorButton extends ActivitiesButton {
    static {
        GObject.registerClass(this);
    }

    _init() {
        super._init();
        this.name = 'panelWorkspaces';
    }

    get _dotsMonitor() {
        return 'primary';
    }

    // A file held here drops the workspace strip (turtle/windowDrop.js)
    // instead of opening the overview.
    handleDragOver(source, ...args) {
        if (Main.windowDrop?.draggingFile && !Main.overview.visible)
            return DND.DragMotionResult.CONTINUE;
        return super.handleDragOver(source, ...args);
    }
}

// turtle-shell: the dots of one monitor's workspaces (workspacePills.js).
export function createMonitorDots(vws, monitor) {
    return new VirtualWorkspaceIndicators(vws, monitor);
}

const UnsafeModeIndicator = GObject.registerClass(
class UnsafeModeIndicator extends SystemIndicator {
    _init() {
        super._init();

        this._indicator = this._addIndicator();
        this._indicator.icon_name = 'channel-insecure-symbolic';

        global.context.bind_property('unsafe-mode',
            this._indicator, 'visible',
            GObject.BindingFlags.SYNC_CREATE);
    }
});

const QuickSettings = GObject.registerClass(
class QuickSettings extends PanelMenu.Button {
    constructor() {
        super(0.0, C_('System menu in the top bar', 'System'), true);

        this._indicators = new St.BoxLayout({
            style_class: 'panel-status-indicators-box',
        });
        this.add_child(this._indicators);

        this.setMenu(new QuickSettingsMenu(this, N_QUICK_SETTINGS_COLUMNS));

        this._setupIndicators().catch(error =>
            logError(error, 'Failed to setup quick settings'));
    }

    async _setupIndicators() {
        if (Config.HAVE_NETWORKMANAGER) {
            /** @type {import('./status/network.js')} */
            const NetworkStatus = await import('./status/network.js');

            this._network = new NetworkStatus.Indicator();
        } else {
            this._network = null;
        }

        if (Config.HAVE_BLUETOOTH) {
            /** @type {import('./status/bluetooth.js')} */
            const BluetoothStatus = await import('./status/bluetooth.js');

            this._bluetooth = new BluetoothStatus.Indicator();
        } else {
            this._bluetooth = null;
        }

        this._system = new SystemStatus.Indicator();
        this._camera = new CameraStatus.Indicator();
        this._volumeOutput = new VolumeStatus.OutputIndicator();
        this._volumeInput = new VolumeStatus.InputIndicator();
        this._brightness = new BrightnessStatus.Indicator();
        this._remoteAccess = new RemoteAccessStatus.RemoteAccessApplet();
        this._location = new LocationStatus.Indicator();
        this._thunderbolt = new ThunderboltStatus.Indicator();
        this._nightLight = new NightLightStatus.Indicator();
        this._darkMode = new DarkModeStatus.Indicator();
        this._doNotDisturb = new DoNotDisturb.Indicator();
        this._backlight = new BacklightStatus.Indicator();
        this._powerProfiles = new PowerProfileStatus.Indicator();
        this._rfkill = new RFKillStatus.Indicator();
        this._autoRotate = new AutoRotateStatus.Indicator();
        this._unsafeMode = new UnsafeModeIndicator();
        this._backgroundApps = new BackgroundAppsStatus.Indicator();

        // add privacy-related indicators before any external indicators
        let pos = 0;
        this._indicators.insert_child_at_index(this._remoteAccess, pos++);
        this._indicators.insert_child_at_index(this._camera, pos++);
        this._indicators.insert_child_at_index(this._volumeInput, pos++);
        this._indicators.insert_child_at_index(this._location, pos++);

        // append all other indicators
        this._indicators.add_child(this._brightness);
        this._indicators.add_child(this._thunderbolt);
        this._indicators.add_child(this._nightLight);
        if (this._network)
            this._indicators.add_child(this._network);
        this._indicators.add_child(this._darkMode);
        this._indicators.add_child(this._doNotDisturb);
        this._indicators.add_child(this._backlight);
        if (this._bluetooth)
            this._indicators.add_child(this._bluetooth);
        this._indicators.add_child(this._rfkill);
        this._indicators.add_child(this._autoRotate);
        this._indicators.add_child(this._volumeOutput);
        this._indicators.add_child(this._unsafeMode);
        this._indicators.add_child(this._powerProfiles);
        this._indicators.add_child(this._system);

        // add our quick settings items before any external ones
        const sibling = this.menu.getFirstItem();
        this._addItemsBefore(this._system.quickSettingsItems,
            sibling, N_QUICK_SETTINGS_COLUMNS);
        this._addItemsBefore(this._volumeOutput.quickSettingsItems,
            sibling, N_QUICK_SETTINGS_COLUMNS);
        this._addItemsBefore(this._volumeInput.quickSettingsItems,
            sibling, N_QUICK_SETTINGS_COLUMNS);
        this._addItemsBefore(this._brightness.quickSettingsItems,
            sibling, N_QUICK_SETTINGS_COLUMNS);

        this._addItemsBefore(this._camera.quickSettingsItems, sibling);
        this._addItemsBefore(this._remoteAccess.quickSettingsItems, sibling);
        this._addItemsBefore(this._thunderbolt.quickSettingsItems, sibling);
        this._addItemsBefore(this._location.quickSettingsItems, sibling);
        if (this._network)
            this._addItemsBefore(this._network.quickSettingsItems, sibling);
        if (this._bluetooth)
            this._addItemsBefore(this._bluetooth.quickSettingsItems, sibling);
        this._addItemsBefore(this._powerProfiles.quickSettingsItems, sibling);
        this._addItemsBefore(this._nightLight.quickSettingsItems, sibling);
        this._addItemsBefore(this._darkMode.quickSettingsItems, sibling);
        this._addItemsBefore(this._doNotDisturb.quickSettingsItems, sibling);
        this._addItemsBefore(this._backlight.quickSettingsItems, sibling);
        this._addItemsBefore(this._rfkill.quickSettingsItems, sibling);
        this._addItemsBefore(this._autoRotate.quickSettingsItems, sibling);
        this._addItemsBefore(this._unsafeMode.quickSettingsItems, sibling);

        // append background apps
        this._backgroundApps.quickSettingsItems.forEach(
            item => this.menu.addItem(item, N_QUICK_SETTINGS_COLUMNS));
    }

    _addItemsBefore(items, sibling, colSpan = 1) {
        items.forEach(item => this.menu.insertItemBefore(item, sibling, colSpan));
    }

    /**
     * Insert indicator and quick settings items at
     * appropriate positions
     *
     * @param {SystemIndicator} indicator
     * @param {number=} colSpan
     */
    addExternalIndicator(indicator, colSpan = 1) {
        // Insert before first non-privacy indicator if it exists
        let sibling = this._brightness ?? null;
        this._indicators.insert_child_below(indicator, sibling);

        // Insert before background apps if it exists
        sibling = this._backgroundApps?.quickSettingsItems?.at(-1) ?? null;
        this._addItemsBefore(indicator.quickSettingsItems, sibling, colSpan);
    }
});

const PANEL_ITEM_IMPLEMENTATIONS = {
    'activities': ActivitiesButton,
    'workspaceIndicator': WorkspaceIndicatorButton,
    'quickSettings': QuickSettings,
    'dateMenu': DateMenuButton,
    'a11y': ATIndicator,
    'keyboard': InputSourceIndicator,
    'dwellClick': DwellClickIndicator,
    'screenRecording': ScreenRecordingIndicator,
    'screenSharing': ScreenSharingIndicator,
};

export class Panel extends St.Widget {
    static {
        GObject.registerClass(this);

        const bindingPool = this.get_binding_pool();

        bindingPool.install_closure(
            'unfocus', Clutter.KEY_Escape, 0,
            () => {
                global.display.focus_default_window(Clutter.CURRENT_TIME);
                return Clutter.EVENT_STOP;
            }
        );
    }

    _init() {
        super._init({
            name: 'panel',
            reactive: true,
        });

        this.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);

        this._sessionStyle = null;

        this.statusArea = {};

        this.menuManager = new PopupMenu.PopupMenuManager(this);

        this._leftBox = new St.BoxLayout({name: 'panelLeft'});
        this.add_child(this._leftBox);
        this._centerBox = new St.BoxLayout({name: 'panelCenter'});
        this.add_child(this._centerBox);
        this._rightBox = new St.BoxLayout({name: 'panelRight'});
        this.add_child(this._rightBox);

        this._clickGesture = new Clutter.ClickGesture({
            recognize_on_press: true,
        });
        this._clickGesture.connect(
            'recognize', this._onWindowDragGestureRecognize.bind(this));
        this.add_action_full(
            'window-drag', Clutter.EventPhase.TARGET, this._clickGesture);

        Main.overview.connectObject('showing',
            () => this.add_style_pseudo_class('overview'),
            this);
        Main.overview.connectObject('hiding',
            () => this.remove_style_pseudo_class('overview'),
            this);

        Main.layoutManager.panelBox.add_child(this);
        Main.ctrlAltTabManager.addGroup(this,
            _('Top Bar'), 'shell-focus-top-bar-symbolic',
            {sortGroup: CtrlAltTab.SortGroup.TOP});

        Main.sessionMode.connectObject('updated',
            this._updatePanel.bind(this),
            this);

        global.display.connectObject('workareas-changed',
            () => this.queue_relayout(),
            this);
        this._updatePanel();
    }

    vfunc_get_preferred_width(_forHeight) {
        const primaryMonitor = Main.layoutManager.primaryMonitor;

        if (primaryMonitor)
            return [0, primaryMonitor.width];

        return [0,  0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        const allocWidth = box.x2 - box.x1;
        const allocHeight = box.y2 - box.y1;

        const [, leftNaturalWidth] = this._leftBox.get_preferred_width(-1);
        const [, centerNaturalWidth] = this._centerBox.get_preferred_width(-1);
        const [, rightNaturalWidth] = this._rightBox.get_preferred_width(-1);

        const centerWidth = centerNaturalWidth;

        // get workspace area and center date entry relative to it
        const monitor = Main.layoutManager.findMonitorForActor(this);
        let centerOffset = 0;
        if (monitor) {
            const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            centerOffset = 2 * (workArea.x - monitor.x) + workArea.width - monitor.width;
        }

        const sideWidth = Math.max(0, (allocWidth - centerWidth + centerOffset) / 2);

        const childBox = new Clutter.ActorBox();

        childBox.y1 = 0;
        childBox.y2 = allocHeight;
        if (this.get_text_direction() === Clutter.TextDirection.RTL) {
            childBox.x1 = Math.max(
                allocWidth - Math.min(Math.floor(sideWidth), leftNaturalWidth),
                0);
            childBox.x2 = allocWidth;
        } else {
            childBox.x1 = 0;
            childBox.x2 = Math.min(Math.floor(sideWidth), leftNaturalWidth);
        }
        this._leftBox.allocate(childBox);

        childBox.x1 = Math.ceil(sideWidth);
        childBox.y1 = 0;
        childBox.x2 = childBox.x1 + centerWidth;
        childBox.y2 = allocHeight;
        this._centerBox.allocate(childBox);

        childBox.y1 = 0;
        childBox.y2 = allocHeight;
        if (this.get_text_direction() === Clutter.TextDirection.RTL) {
            childBox.x1 = 0;
            childBox.x2 = Math.min(Math.floor(sideWidth), rightNaturalWidth);
        } else {
            childBox.x1 = Math.max(
                allocWidth - Math.min(Math.floor(sideWidth), rightNaturalWidth),
                0);
            childBox.x2 = allocWidth;
        }
        this._rightBox.allocate(childBox);

        // turtle-shell: the top bar's shadow (turtle/panelLook.js) fills it.
        this.turtleShadow?.allocate(new Clutter.ActorBox({x2: allocWidth, y2: allocHeight}));
    }

    _onWindowDragGestureRecognize() {
        if (Main.modalCount > 0)
            return;

        const event = this._clickGesture.get_point_event(0);
        const backend = global.stage.get_context().get_backend();
        const sprite = backend.get_sprite(global.stage, event);

        const coords = this._clickGesture.get_coords_abs();
        const dragWindow = this._getDraggableWindowForPosition(coords.x);

        if (!dragWindow)
            return;

        dragWindow.begin_grab_op(
            Meta.GrabOp.MOVING,
            sprite,
            event.get_time(),
            coords);
    }

    _toggleMenu(indicator) {
        if (!indicator || !indicator.mapped)
            return; // menu not supported by current session mode

        const menu = indicator.menu;
        if (!indicator.reactive)
            return;

        menu.toggle();
        if (menu.isOpen)
            menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }

    _closeMenu(indicator) {
        if (!indicator || !indicator.mapped)
            return; // menu not supported by current session mode

        if (!indicator.reactive)
            return;

        indicator.menu.close();
    }

    toggleCalendar() {
        this._toggleMenu(this.statusArea.dateMenu);
    }

    toggleQuickSettings() {
        this._toggleMenu(this.statusArea.quickSettings);
    }

    closeCalendar() {
        this._closeMenu(this.statusArea.dateMenu);
    }

    closeQuickSettings() {
        this._closeMenu(this.statusArea.quickSettings);
        // turtle-shell: and the dropdowns of top bar controls showing quick
        // settings menus (js/ui/turtle/controls/)
        Main.turtleControls?.closeControlMenus();
    }

    set boxOpacity(value) {
        const isReactive = value > 0;

        this._leftBox.opacity = value;
        this._leftBox.reactive = isReactive;
        this._centerBox.opacity = value;
        this._centerBox.reactive = isReactive;
        this._rightBox.opacity = value;
        this._rightBox.reactive = isReactive;
    }

    get boxOpacity() {
        return this._leftBox.opacity;
    }

    _updatePanel() {
        const panel = Main.sessionMode.panel;
        this._hideIndicators();
        this._updateBox(panel.left, this._leftBox);
        this._updateBox(panel.center, this._centerBox);
        this._updateBox(panel.right, this._rightBox);

        this.statusArea.dateMenu?.setCentered(panel.center.includes('dateMenu'));

        if (panel.left.includes('dateMenu'))
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.START;
        else if (panel.right.includes('dateMenu'))
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;
        // Default to center if there is no dateMenu
        else
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.CENTER;

        if (this._sessionStyle)
            this.remove_style_class_name(this._sessionStyle);

        this._sessionStyle = Main.sessionMode.panelStyle;
        if (this._sessionStyle)
            this.add_style_class_name(this._sessionStyle);
    }

    _hideIndicators() {
        for (const role in PANEL_ITEM_IMPLEMENTATIONS) {
            const indicator = this.statusArea[role];
            if (!indicator)
                continue;
            indicator.container.hide();
        }
    }

    _ensureIndicator(role) {
        let indicator = this.statusArea[role];
        if (!indicator) {
            const constructor = PANEL_ITEM_IMPLEMENTATIONS[role];
            if (!constructor) {
                // This icon is not implemented (this is a bug)
                return null;
            }
            indicator = new constructor(this);
            this.statusArea[role] = indicator;
        }
        return indicator;
    }

    _updateBox(elements, box) {
        const nChildren = box.get_n_children();

        for (let i = 0; i < elements.length; i++) {
            const role = elements[i];
            const indicator = this._ensureIndicator(role);
            if (indicator == null)
                continue;

            this._addToPanelBox(role, indicator, i + nChildren, box);
        }
    }

    _addToPanelBox(role, indicator, position, box) {
        const container = indicator.container;
        container.show();

        const parent = container.get_parent();
        if (parent)
            parent.remove_child(container);


        box.insert_child_at_index(container, position);
        this.statusArea[role] = indicator;
        const destroyId = indicator.connect('destroy', emitter => {
            delete this.statusArea[role];
            emitter.disconnect(destroyId);
        });
        indicator.connect('menu-set', this._onMenuSet.bind(this));
        this._onMenuSet(indicator);
    }

    addToStatusArea(role, indicator, position, box) {
        if (this.statusArea[role])
            throw new Error(`Extension point conflict: there is already a status indicator for role ${role}`);

        if (!(indicator instanceof PanelMenu.Button))
            throw new TypeError('Status indicator must be an instance of PanelMenu.Button');

        position ??= 0;
        const boxes = {
            left: this._leftBox,
            center: this._centerBox,
            right: this._rightBox,
        };
        const boxContainer = boxes[box] || this._rightBox;
        this.statusArea[role] = indicator;
        this._addToPanelBox(role, indicator, position, boxContainer);
        return indicator;
    }

    _onMenuSet(indicator) {
        if (!indicator.menu || indicator.menu._openChangedConnected)
            return;

        this.menuManager.addMenu(indicator.menu);

        indicator.menu._openChangedConnected = true;
        indicator.menu.connectObject('open-state-changed',
            (menu, isOpen) => {
                let boxAlignment;
                if (this._leftBox.contains(indicator.container))
                    boxAlignment = Clutter.ActorAlign.START;
                else if (this._centerBox.contains(indicator.container))
                    boxAlignment = Clutter.ActorAlign.CENTER;
                else if (this._rightBox.contains(indicator.container))
                    boxAlignment = Clutter.ActorAlign.END;

                if (boxAlignment === Main.messageTray.bannerAlignment)
                    Main.messageTray.bannerBlocked = isOpen;
            }, this);
    }

    _getDraggableWindowForPosition(stageX) {
        const workspaceManager = global.workspace_manager;
        const windows = workspaceManager.get_active_workspace().list_windows();
        const allWindowsByStacking =
            global.display.sort_windows_by_stacking(windows).reverse();

        return allWindowsByStacking.find(metaWindow => {
            const rect = metaWindow.get_frame_rect();
            return metaWindow.is_on_primary_monitor() &&
                   metaWindow.showing_on_its_workspace() &&
                   metaWindow.get_window_type() !== Meta.WindowType.DESKTOP &&
                   metaWindow.maximized_vertically &&
                   stageX > rect.x && stageX < rect.x + rect.width;
        });
    }
}
