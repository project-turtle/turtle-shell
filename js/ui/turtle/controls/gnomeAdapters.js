// turtle-shell: GNOME adapters: Controls wrapping the stock quick settings
// items of js/ui/status/ (Wi-Fi, Bluetooth, Volume, Battery…).
//
// The stock code keeps doing all the work (NetworkManager, BlueZ, PulseAudio,
// UPower…); an adapter only mirrors its item's state into a TurtleControl and
// forwards actions to it. The stock 2×1 toggles and slider rows stay the
// quick settings views of their controls (so they look and behave exactly
// like stock), and their menus are the controls' menus.
//
// Primary actions: toggles in toggle mode (Night Light, Do Not Disturb) flip
// "checked" (bound to their setting); the others act on "clicked" (Dark
// Style reads "checked" there, St only flips it in its own click handler),
// so a synthetic click is emitted instead of setting "checked".

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

import {QuickMenuToggle, QuickSlider, QuickToggle} from '../../quickSettings.js';

import {
    ClickAction,
    LockPolicy,
    StatusIconMode,
    TurtleControl,
    View,
    Zone,
    toGicon,
} from './control.js';
import {PowerMenu} from './powerMenu.js';

const SYNC = GObject.BindingFlags.SYNC_CREATE;

const BATTERY_PERCENTAGE_KEY = 'show-battery-percentage';

const ADAPTER_STATUS_MODES = [StatusIconMode.OFF, StatusIconMode.ACTIVE];

class ItemAdapter extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {object} descriptor
     * @param {St.Button} item - the stock quick settings item
     * @param {object} [params]
     * @param {object} [params.statusIndicator] - its SystemIndicator
     * @param {object} [params.menuHeader] - {icon, title} for menus without one
     */
    constructor(descriptor, item, params = {}) {
        super({
            lockPolicy: LockPolicy.ALLOWED,
            statusIconModes: ADAPTER_STATUS_MODES,
            hasStatusIcon: !!params.statusIndicator,
            ...descriptor,
        });
        this.item = item;
        this.statusIndicator = params.statusIndicator ?? null;

        item.bind_property('visible', this, 'visible', SYNC);
        // A slider row itself never takes input; its slider does.
        (item instanceof QuickSlider ? item.slider : item)
            .bind_property('reactive', this, 'sensitive', SYNC);
        if (item instanceof QuickToggle || item instanceof QuickMenuToggle ||
            item instanceof QuickSlider) {
            // QuickMenuToggle forwards "gicon" and "icon-name" to its
            // contents separately: one set by name (Bluetooth, Power Mode,
            // Keyboard) leaves "gicon" null. The one set last wins. Without
            // a device, network toggles have no icon: the descriptor's
            // iconName stands in.
            const fallback = toGicon(descriptor.iconName ?? null);
            item.connectObject(
                'notify::gicon', () => {
                    this.icon = item.gicon ?? toGicon(item.iconName) ?? fallback;
                },
                'notify::icon-name', () => {
                    this.icon = toGicon(item.iconName) ?? item.gicon ?? fallback;
                },
                this);
            this.icon = item.gicon ?? toGicon(item.iconName) ?? fallback;
        } else {
            this.icon = toGicon(descriptor.iconName ?? item.child?.gicon ?? item.icon_name);
        }

        this.menuIcon = toGicon(descriptor.menuIconName ?? null);

        if (item.menu) {
            this._qsMenu = item.menu;
            this._menuOwner = item;
            if (params.menuHeader)
                item.menu.setHeader(params.menuHeader.icon, params.menuHeader.title);
        }
    }

    get stockTile() {
        return this.item;
    }

    activate() {
        if (!this.item.reactive)
            return;
        if (this.item.toggle_mode)
            this.item.checked = !this.item.checked;
        else
            this.item.emit('clicked', Clutter.BUTTON_PRIMARY);
    }
}

// A 2×1 toggle (QuickToggle or QuickMenuToggle).
class ToggleAdapter extends ItemAdapter {
    static {
        GObject.registerClass(this);
    }

    constructor(descriptor, item, params) {
        super({
            supportedViews: [View.LARGE, View.SMALL],
            ...descriptor,
        }, item, params);
        this._largeTile = item;
        this.toggleable = descriptor.toggleable ?? true;
        item.bind_property('title', this, 'title', SYNC);
        item.bind_property('subtitle', this, 'subtitle', SYNC);
        item.bind_property('checked', this, 'active', SYNC);
        if (item instanceof QuickMenuToggle)
            item.bind_property('menu-enabled', this, 'has-menu', SYNC);
    }
}

// A slider row (QuickSlider): Volume, Microphone, Brightness.
class SliderAdapter extends ItemAdapter {
    static {
        GObject.registerClass(this);
    }

    constructor(descriptor, item, params) {
        super({
            supportedViews: [View.SLIDER, View.SMALL],
            hasSlider: true,
            hasShortText: true,
            ...descriptor,
        }, item, params);
        this._sliderTile = item;
        this.title = descriptor.name;
        // The top bar's dropdown always has the slider, so always a menu.
        this.hasMenu = true;
        this.toggleable = false;

        const {slider} = item;
        slider.bind_property('maximum-value', this, 'slider-max', SYNC);
        slider.bind_property('value', this, 'slider-value',
            SYNC | GObject.BindingFlags.BIDIRECTIONAL);
        this.connect('notify::slider-value', () => this._syncShortText());
        this._syncShortText();
    }

    _syncShortText() {
        this.shortText = `${Math.round(this.sliderValue * 100)}%`;
    }

    onSliderDragBegin() {
        this.item.slider.emit('drag-begin');
    }

    onSliderDragEnd() {
        this.item.slider.emit('drag-end');
    }

    onSliderIconClick() {
        if (this.item.icon_reactive)
            this.item.emit('icon-clicked');
    }

    activate() {
        this.onSliderIconClick();
    }

    onScroll(_dx, dy) {
        if (!dy)
            return false;
        this.item.slider.step(-dy);
        if (!this.item.mapped)
            this.item.showOSD?.();
        return true;
    }
}

// A button of the stock top row (Battery, Screenshot, Settings, Lock, Power
// Off). Its top row view is the stock button.
class TopRowAdapter extends ItemAdapter {
    static {
        GObject.registerClass(this);
    }

    constructor(descriptor, item, params) {
        super({
            supportedViews: [View.SMALL],
            ...descriptor,
        }, item, params);
        this.title = descriptor.name;
        this.hasMenu = !!item.menu;
        this.toggleable = false;
    }

    get topRowActor() {
        return this.item;
    }
}

class BatteryAdapter extends TopRowAdapter {
    static {
        GObject.registerClass(this);
    }

    constructor(descriptor, item, params) {
        super({hasShortText: true, ...descriptor}, item, params);
        // (No icon without a battery.)
        const fallback = toGicon('battery-level-100-symbolic');
        item.connectObject('notify::gicon', () => {
            this.icon = item.gicon ?? fallback;
        }, this);
        this.icon = item.gicon ?? fallback;
        item.bind_property('fallback-icon-name', this, 'fallback-icon-name', SYNC);
        item.bind_property('title', this, 'short-text', SYNC);
        item.bind_property('title', this, 'subtitle', SYNC);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    }

    // The percentage next to the stock battery icon in the system menu. In
    // the top bar Show Text does that instead.
    getContextSettings({zone}) {
        if (zone === Zone.PANEL)
            return [];
        return [{
            type: 'toggle',
            label: _('Show Percentage'),
            value: this._interface.get_boolean(BATTERY_PERCENTAGE_KEY),
            onChange: value => this._interface.set_boolean(BATTERY_PERCENTAGE_KEY, value),
        }];
    }
}

// Power Off, whose right-click menu picks the items its menu shows
// (powerMenu.js).
class PowerAdapter extends TopRowAdapter {
    static {
        GObject.registerClass(this);
    }

    constructor(descriptor, item, params, settings) {
        super(descriptor, item, params);
        this._powerMenu = new PowerMenu(item, settings);
    }

    getContextSettings() {
        return this._powerMenu.getContextSettings();
    }

    destroy() {
        this._powerMenu.destroy();
        super.destroy();
    }
}

/**
 * Puts the connected profile's name ("Home", "Wired connection 1") as the
 * Ethernet toggle's subtitle. Stock shows the device's name there, and with one
 * device leaves it out (it's the title). With several connected it keeps
 * "2 connected". Every connection change re-runs the stock subtitle binding
 * (NMToggle._itemActiveChanged()), so replacing its transform is enough.
 *
 * @param {object} toggle - the stock NMWiredToggle
 */
function nameWiredProfile(toggle) {
    const stock = toggle._transformSubtitle.bind(toggle);
    toggle._transformSubtitle = name => {
        const active = [...toggle._getActiveItems()];
        const profile = active.length === 1
            ? active[0]._device?.active_connection?.id : null;
        return profile || stock(name);
    };
    toggle._itemBinding.source?.notify('name');
}

/**
 * Wraps the stock quick settings items once they all exist.
 *
 * @param {object} qs - Main.panel.statusArea.quickSettings
 * @param {Gio.Settings} settings - org.gnome.shell.turtle.controls
 * @returns {{controls: TurtleControl[], managedItems: Set<Clutter.Actor>,
 *   systemItem: object, backgroundAppsItems: Clutter.Actor[]}}
 */
export function createAdapters(qs, settings) {
    const controls = [];
    const managedItems = new Set();

    const add = control => {
        controls.push(control);
        return control;
    };

    // The top row.
    const systemItem = qs._system.quickSettingsItems[0];
    managedItems.add(systemItem);
    const {powerToggle} = systemItem;
    const {screenshotItem, settingsItem, lockItem, shutdownItem} = systemItem.turtleItems;
    const topRowZones = [Zone.PANEL, Zone.QS_TOP_ROW, Zone.QS_GRID];
    add(new BatteryAdapter({
        id: 'gnome.battery',
        name: _('Battery'),
        supportedZones: topRowZones,
    }, powerToggle, {statusIndicator: qs._system}));
    add(new TopRowAdapter({
        id: 'gnome.screenshot',
        name: _('Take Screenshot'),
        iconName: 'screenshooter-symbolic',
        supportedZones: topRowZones,
    }, screenshotItem));
    add(new TopRowAdapter({
        id: 'gnome.settings',
        name: _('Settings'),
        supportedZones: topRowZones,
    }, settingsItem));
    add(new TopRowAdapter({
        id: 'gnome.lock',
        name: C_('action', 'Lock Screen'),
        iconName: 'system-lock-screen-symbolic',
        supportedZones: topRowZones,
    }, lockItem));
    add(new PowerAdapter({
        id: 'gnome.power',
        name: C_('title', 'Power Off'),
        iconName: 'system-shutdown-symbolic',
        menuIconName: 'system-shutdown-symbolic',
        supportedZones: topRowZones,
        defaultCompactClick: ClickAction.MENU,
    }, shutdownItem, {}, settings));

    // Sliders.
    // (sliderTitle: the title over the slider, when not the name;
    // deviceSignal: the sound device is named next to it, sliderDevice.js.)
    const sliders = [
        ['gnome.volume-output', _('Volume'), qs._volumeOutput, true, 'audio-volume-high-symbolic', {
            sliderTitle: _('Sound'), deviceSignal: 'active-output-update',
        }],
        ['gnome.volume-input', _('Microphone'), qs._volumeInput, false,
            'audio-input-microphone-high-symbolic', {deviceSignal: 'active-input-update'}],
        ['gnome.brightness', _('Brightness'), qs._brightness, false, 'display-brightness-symbolic'],
    ];
    for (const [id, name, indicator, hasStatusIcon, iconName, extra = {}] of sliders) {
        const item = indicator?.quickSettingsItems[0];
        if (!item)
            continue;
        managedItems.add(item);
        add(new SliderAdapter({id, name, iconName, ...extra}, item,
            {statusIndicator: hasStatusIcon ? indicator : null}));
    }

    // Toggles. (Wi-Fi, Ethernet, Bluetooth and Power Mode are opened more
    // often than turned off: a click on their 2×1 tile opens the menu.)
    const network = qs._network;
    const menuFirst = {defaultLargeClick: ClickAction.MENU};
    // (With the icon they show without a device.)
    const networkToggles = [
        ['gnome.wired', _('Ethernet'), '_wiredToggle', 'network-wired-symbolic', menuFirst],
        ['gnome.wifi', _('Wi–Fi'), '_wirelessToggle', 'network-wireless-symbolic', menuFirst],
        ['gnome.modem', _('Mobile Broadband'), '_modemToggle',
            'network-cellular-signal-excellent-symbolic'],
        ['gnome.nm-bluetooth', _('Bluetooth Tethering'), '_btToggle', 'bluetooth-active-symbolic'],
        ['gnome.vpn', _('VPN'), '_vpnToggle', 'network-vpn-symbolic'],
    ];
    const toggles = [];
    if (network) {
        for (const [id, name, field, iconName, extra = {}] of networkToggles)
            toggles.push([id, name, network[field], network, null, {iconName, ...extra}]);
        if (network._wiredToggle)
            nameWiredProfile(network._wiredToggle);
    }
    const first = indicator => indicator?.quickSettingsItems[0];
    // Stock draws Keyboard with the screen's brightness icon.
    const keyboard = first(qs._backlight);
    if (keyboard)
        keyboard.iconName = 'keyboard-brightness-symbolic';
    toggles.push(
        ['gnome.bluetooth', _('Bluetooth'), first(qs._bluetooth), qs._bluetooth,
            null, menuFirst],
        // Its profiles aren't on/off: no switch in its menu header.
        ['gnome.power-mode', _('Power Mode'), first(qs._powerProfiles), qs._powerProfiles,
            null, {headerSwitch: false, iconName: 'power-profile-balanced-symbolic', ...menuFirst}],
        ['gnome.night-light', _('Night Light'), first(qs._nightLight), qs._nightLight],
        ['gnome.dark-mode', _('Dark Style'), first(qs._darkMode), null],
        ['gnome.dnd', _('Do Not Disturb'), first(qs._doNotDisturb), qs._doNotDisturb],
        ['gnome.keyboard-backlight', _('Keyboard'), first(qs._backlight), null, {
            icon: 'keyboard-brightness-symbolic',
            title: _('Keyboard Brightness'),
        }, {iconName: 'keyboard-brightness-symbolic'}],
        ['gnome.airplane', _('Airplane Mode'), first(qs._rfkill), qs._rfkill],
        ['gnome.auto-rotate', _('Auto Rotate'), first(qs._autoRotate), null]);
    for (const [id, name, item, statusIndicator, menuHeader, extra = {}] of toggles) {
        if (!item)
            continue;
        managedItems.add(item);
        add(new ToggleAdapter({id, name, ...extra}, item, {statusIndicator, menuHeader}));
    }

    const backgroundAppsItems = qs._backgroundApps?.quickSettingsItems ?? [];
    backgroundAppsItems.forEach(item => managedItems.add(item));

    return {controls, managedItems, systemItem, backgroundAppsItems};
}

/**
 * The control whose state the network indicator's main icon shows (the
 * primary connection's device), or null.
 *
 * @param {object} network - the stock network indicator
 * @param {Map<string, TurtleControl>} controls
 * @returns {TurtleControl|null}
 */
export function networkPrimaryControl(network, controls) {
    const toggle = network?._primaryIndicatorBinding?.source ?? null;
    if (!toggle)
        return null;
    return [...controls.values()].find(c => c.item === toggle) ?? null;
}
