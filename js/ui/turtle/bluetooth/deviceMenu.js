// turtle-shell: the Bluetooth devices in menus: the device list of the
// Bluetooth quick settings menu (js/ui/status/bluetooth.js hands its device
// section over in Turtle sessions) and of the Connected Devices control.
//
// Each device is a flat row (a background only on hover or while pressed,
// under its buttons too): its icon as a small round button (blue while
// connected: it disconnects), its name and, when connected, its battery. A
// connected device's row opens its card below (one card open per list; the
// row and the card then share one background); a disconnected device's row
// (icon included) connects it and has an Edit button on the right (its name
// and icon), shown while the row is hovered or Edit is open; a spinner takes
// Edit's place while (dis)connecting. Lists are sorted by the store
// (connected, then recently connected) while closed, and fold after 8
// devices behind "Show N More". The card:
//  - battery rings in equal columns when there are several (the left
//    earbud, the case and the right earbud with BudsLink; which is which
//    shows in a tooltip); a single level shows in the row only,
//  - BudsLink's buttons (Noise Control, Conversation Awareness…: with three
//    or more, only the chosen one shows its name) and its
//    extra box (a slider, check buttons or radio buttons),
//  - a tip about BudsLink for earbuds and headphones while it isn't
//    installed (closable for good),
//  - More Settings (BudsLink's own window for the device) and Customize:
//    the name and icon Turtle shows (store.js).
// A connected device with nothing but Customize to show opens straight
// into it. On the lock screen, cards keep the batteries and the buttons only.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from '../../main.js';
import * as PopupMenu from '../../popupMenu.js';
import {Spinner} from '../../animation.js';
import {Slider} from '../../slider.js';

import {BudsLinkClient} from './budsLink.js';
import {LOW_LEVEL, PICKABLE_ICONS, SoundDirection} from './store.js';

const ICON_COLUMNS = 6;
// How the card orders batteries: the case between the earbuds.
const BATTERY_ORDER = ['left', 'case', 'right', 'single'];

function isLocked() {
    return Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
}

function setPseudoClass(actor, name, on) {
    if (on)
        actor.add_style_pseudo_class(name);
    else
        actor.remove_style_pseudo_class(name);
}

function setStyleClass(actor, name, on) {
    if (on)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

/**
 * @param {object} battery - {kind, …}
 * @returns {string} what it is, for its tooltip
 */
function batteryLabel(battery) {
    switch (battery.kind) {
    case 'left':
        return _('Left Earbud');
    case 'right':
        return _('Right Earbud');
    case 'case':
        return _('Case');
    default:
        return _('Battery');
    }
}

// --- Battery ring ---

const Ring = GObject.registerClass(
class TurtleBtRing extends St.DrawingArea {
    constructor(size) {
        super({
            style_class: 'turtle-bt-ring',
            width: size,
            height: size,
        });
        this._level = 0;
        this._charging = false;
    }

    set level(level) {
        if (this._level === level)
            return;
        this._level = level;
        this.queue_repaint();
    }

    set charging(charging) {
        if (this._charging === charging)
            return;
        this._charging = charging;
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const color = this.get_theme_node().get_foreground_color();
        const thickness = Math.max(1.5, Math.round(Math.min(w, h) / 12));
        const r = Math.min(w, h) / 2 - thickness / 2 - 0.5;
        const [red, green, blue] = [color.red / 255, color.green / 255, color.blue / 255];
        cr.translate(w / 2, h / 2);
        cr.setLineWidth(thickness);
        cr.setSourceRGBA(red, green, blue, 0.25);
        cr.arc(0, 0, r, 0, 2 * Math.PI);
        cr.stroke();
        if (this._level > 0) {
            cr.setLineCap(1); // ROUND
            cr.setSourceRGBA(red, green, blue, color.alpha / 255);
            const start = -Math.PI / 2;
            cr.arc(0, 0, r, start, start + 2 * Math.PI * Math.min(1, this._level / 100));
            cr.stroke();
        }
        if (this._charging && w >= 32)
            this._drawBolt(cr, r, [red, green, blue, color.alpha / 255]);
        cr.$dispose();
    }

    // A bolt in a dot (the ring's color) on the ring's lower right.
    _drawBolt(cr, r, rgba) {
        const size = Math.round(r * 0.85);
        const at = r * Math.SQRT1_2;
        cr.setSourceRGBA(...rgba);
        cr.arc(at, at, size / 2, 0, 2 * Math.PI);
        cr.fill();
        // The bolt, on a 16 px grid scaled to the dot.
        cr.translate(at - size / 2, at - size / 2);
        cr.scale(size / 16, size / 16);
        cr.setSourceRGBA(0, 0, 0, 0.8);
        cr.moveTo(9, 2.5);
        for (const [x, y] of [[4, 9], [7.4, 9], [6.6, 13.5], [12, 7], [8.6, 7]])
            cr.lineTo(x, y);
        cr.closePath();
        cr.fill();
    }
});

/**
 * An icon in a battery ring: the ring fills with the level, amber when low,
 * green with a bolt while charging.
 */
export const BatteryRing = GObject.registerClass(
class TurtleBtBatteryRing extends St.Widget {
    /**
     * @param {object} params
     * @param {number} params.size - the ring's size in pixels
     * @param {number} params.iconSize
     */
    constructor({size, iconSize}) {
        super({
            style_class: 'turtle-bt-battery-ring',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._ring = new Ring(size);
        this.add_child(this._ring);
        this._icon = new St.Icon({
            style_class: 'turtle-bt-ring-icon',
            icon_size: iconSize,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            fallback_icon_name: 'bluetooth-active-symbolic',
        });
        this.add_child(this._icon);
    }

    /**
     * @param {object} battery - {icon, level, charging}
     */
    update({icon, level, charging}) {
        this._icon.icon_name = icon;
        this._ring.level = level;
        this._ring.charging = !!charging;
        const low = !charging && level <= LOW_LEVEL;
        for (const [name, on] of [['low', low], ['charging', charging]]) {
            if (on)
                this._ring.add_style_class_name(name);
            else
                this._ring.remove_style_class_name(name);
        }
    }
});

// --- Tooltip ---

const TOOLTIP_DELAY = 300; // ms
const TOOLTIP_GAP = 6; // px above the actor

/**
 * Shows a small label above a reactive actor while the pointer is on it.
 *
 * @param {Clutter.Actor} actor - with track_hover
 * @param {Function} getText - returns the text
 */
function addTooltip(actor, getText) {
    let label = null;
    let timeoutId = 0;
    const hide = () => {
        if (timeoutId)
            GLib.source_remove(timeoutId);
        timeoutId = 0;
        label?.destroy();
        label = null;
    };
    const show = () => {
        timeoutId = 0;
        const text = getText();
        if (!actor.mapped || !actor.hover || !text)
            return GLib.SOURCE_REMOVE;
        label = new St.Label({style_class: 'turtle-bt-tooltip', text, opacity: 0});
        Main.layoutManager.uiGroup.add_child(label);
        const [x, y] = actor.get_transformed_position();
        const [width] = actor.get_transformed_size();
        const [, labelWidth] = label.get_preferred_width(-1);
        const [, labelHeight] = label.get_preferred_height(-1);
        const monitor = Main.layoutManager.findMonitorForActor(actor);
        let left = Math.round(x + (width - labelWidth) / 2);
        if (monitor)
            left = Math.clamp(left, monitor.x, monitor.x + monitor.width - labelWidth);
        label.set_position(left, Math.round(y - labelHeight - TOOLTIP_GAP));
        label.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        return GLib.SOURCE_REMOVE;
    };
    actor.connect('notify::hover', () => {
        hide();
        if (actor.hover)
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY, show);
    });
    actor.connect('notify::mapped', () => {
        if (!actor.mapped)
            hide();
    });
    actor.connect('destroy', hide);
    // A click (Disconnect) answers it.
    if (actor instanceof St.Button)
        actor.connect('clicked', hide);
}

// --- Card parts ---

function iconButton(iconName, accessibleName, styleClass = '') {
    return new St.Button({
        style_class: `turtle-bt-icon-button ${styleClass}`,
        child: new St.Icon({icon_name: iconName}),
        can_focus: true,
        y_align: Clutter.ActorAlign.CENTER,
        accessible_name: accessibleName,
    });
}

function textButton(label, styleClass = '') {
    const button = new St.Button({
        style_class: `turtle-bt-text-button ${styleClass}`,
        label,
        can_focus: true,
        x_expand: true,
    });
    button.get_child()?.clutter_text?.set({ellipsize: Pango.EllipsizeMode.END});
    return button;
}

function sectionLabel(text) {
    const label = new St.Label({style_class: 'turtle-bt-section-label', text});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

/**
 * A row of buttons where one is on (BudsLink's toggles, radio buttons).
 * With three or more choices that all have icons, only the chosen one shows
 * its name and stretches to fill the row; the others are equal icon-only
 * buttons. Otherwise every button shows its name and they share the row
 * equally.
 *
 * @param {object[]} buttons - {index, name, icon?}
 * @param {Function} onClick - gets the index
 * @returns {St.BoxLayout} with update(value)
 */
function segmented(buttons, onClick) {
    const compact = buttons.length >= 3 && buttons.every(b => b.icon);
    const box = new St.BoxLayout({style_class: 'turtle-bt-segmented', x_expand: true});
    if (compact)
        box.add_style_class_name('compact');
    else
        box.layout_manager.homogeneous = true;
    const items = buttons.map(({index, name, icon}) => {
        const content = new St.BoxLayout({
            style_class: 'turtle-bt-segment-box',
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (icon) {
            content.add_child(new St.Icon({
                icon_name: icon,
                style_class: 'turtle-bt-segment-icon',
                fallback_icon_name: 'emblem-system-symbolic',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        const label = new St.Label({
            text: name,
            style_class: 'turtle-bt-segment-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(label);
        const button = new St.Button({
            style_class: 'turtle-bt-segment',
            child: content,
            toggle_mode: false,
            can_focus: true,
            x_expand: !compact,
            accessible_name: name,
        });
        button.connect('clicked', () => onClick(index));
        box.add_child(button);
        return {index, button, label};
    });
    box.update = value => {
        for (const {index, button, label} of items) {
            const on = index === value;
            button.checked = on;
            if (compact) {
                button.x_expand = on;
                label.visible = on;
            }
        }
    };
    return box;
}

/**
 * A section of the card: its title close above what it's about.
 *
 * @param {string} title - '' for none
 * @param {Clutter.Actor[]} children
 * @returns {St.BoxLayout}
 */
function group(title, ...children) {
    const box = new St.BoxLayout({
        style_class: 'turtle-bt-group',
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
    });
    if (title)
        box.add_child(sectionLabel(title));
    for (const child of children)
        box.add_child(child);
    return box;
}

// --- BudsLink's controls ---

/**
 * A device's BudsLink buttons (Noise Control, Conversation Awareness…) and
 * its extra box (a slider, check buttons or radio buttons): in its card,
 * and in the Noise Control control's menu.
 */
export const BudsLinkControls = GObject.registerClass(
class TurtleBtBudsLinkControls extends St.BoxLayout {
    /**
     * @param {Function} getDevice - returns the BtDevice shown now, or null
     * @param {object} [params]
     * @param {number} [params.untitled] - a button set shown without its
     *   title (the Noise Control menu's own header names it)
     */
    constructor(getDevice, params = {}) {
        super({
            style_class: 'turtle-bt-controls',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._getDevice = getDevice;
        this._untitled = params.untitled ?? null;
        this._layoutKey = null;
        this._updaters = [];
        this._sliderDragging = false;
    }

    get device() {
        return this._getDevice();
    }

    /** @returns {boolean} whether there's anything to show */
    get hasContent() {
        const budsLink = this.device?.budsLink;
        return !!budsLink && (budsLink.toggles.length > 0 || !!budsLink.optionsBox);
    }

    _computeLayoutKey() {
        const budsLink = this.device?.budsLink;
        const box = budsLink?.optionsBox;
        return JSON.stringify({
            toggles: budsLink?.toggles.map(t => [t.id, t.title, t.buttons]) ?? [],
            box: box ? [box.id, box.type, box.title, box.checks?.map(c => c.label),
                box.options] : null,
        });
    }

    sync() {
        const key = this._computeLayoutKey();
        if (key !== this._layoutKey) {
            this._layoutKey = key;
            this._rebuild();
        }
        for (const update of this._updaters)
            update();
    }

    _rebuild() {
        this.destroy_all_children();
        this._updaters = [];
        const budsLink = this.device?.budsLink;
        for (const toggle of budsLink?.toggles ?? []) {
            const id = toggle.id;
            const row = segmented(toggle.buttons, index => this.device?.budsLink?.setToggle(id, index));
            this.add_child(group(id === this._untitled ? '' : toggle.title, row));
            this._updaters.push(() => {
                const current = this.device?.budsLink?.toggles.find(t => t.id === id);
                row.update(current?.value ?? 0);
            });
        }
        const box = budsLink?.optionsBox;
        if (box)
            this._buildOptionsBox(box);
    }

    _buildOptionsBox(box) {
        const {id, type} = box;
        const section = group(box.title);
        this.add_child(section);
        if (type === 'slider') {
            const slider = new Slider(box.value / 100);
            slider.accessible_name = box.title || _('Level');
            const bin = new St.Bin({
                style_class: 'turtle-bt-slider',
                child: slider,
                x_expand: true,
            });
            section.add_child(bin);
            slider.connect('drag-begin', () => {
                this._sliderDragging = true;
                this.device?.budsLink?.setSliderDragging(id, true);
            });
            slider.connect('drag-end', () => {
                this._sliderDragging = false;
                this.device?.budsLink?.setSliderDragging(id, false);
                this.device?.budsLink?.setSlider(id, slider.value * 100);
            });
            slider.connect('notify::value', () => {
                if (!this._syncingSlider)
                    this.device?.budsLink?.setSlider(id, slider.value * 100);
            });
            this._updaters.push(() => {
                const current = this.device?.budsLink?.optionsBox;
                if (this._sliderDragging || current?.type !== 'slider')
                    return;
                this._syncingSlider = true;
                slider.value = current.value / 100;
                this._syncingSlider = false;
            });
        } else if (type === 'check-button') {
            const switches = box.checks.map(({index, label}) => {
                const toggle = new PopupMenu.Switch(false);
                const row = new St.BoxLayout({style_class: 'turtle-bt-switch-row'});
                const text = new St.Label({
                    text: label,
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                text.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                row.add_child(text);
                row.add_child(toggle);
                const button = new St.Button({
                    style_class: 'turtle-bt-switch-button',
                    child: row,
                    can_focus: true,
                    x_expand: true,
                    accessible_name: label,
                });
                button.connect('clicked', () =>
                    this.device?.budsLink?.setCheck(id, index, !toggle.state));
                section.add_child(button);
                return {index, toggle};
            });
            this._updaters.push(() => {
                const checks = this.device?.budsLink?.optionsBox?.checks ?? [];
                for (const {index, toggle} of switches)
                    toggle.state = !!checks.find(c => c.index === index)?.active;
            });
        } else if (type === 'radio-button') {
            const row = segmented(box.options.map(o => ({index: o.index, name: o.label})),
                index => this.device?.budsLink?.setRadio(id, index));
            section.add_child(row);
            this._updaters.push(() => row.update(this.device?.budsLink?.optionsBox?.value ?? 0));
        }
    }

});

// --- Device card ---

/**
 * Rings only for several batteries (earbuds and their case): a single level
 * is in the row already.
 *
 * @param {object} device
 * @returns {boolean}
 */
function showsRings(device) {
    return device.batteries.length > 1;
}

/**
 * @param {object|null} device - a BtDevice
 * @param {BtSound} sound
 * @param {string} direction - SoundDirection.OUTPUT or INPUT
 * @returns {string} what its Output (Microphone) button does
 */
function soundAction(device, sound, direction) {
    if (!device)
        return '';
    const output = direction === SoundDirection.OUTPUT;
    if (device.soundActive(direction)) {
        const fallback = sound?.fallback(direction);
        if (!fallback)
            return output ? _('Sound Plays Here') : _('Microphone in Use');
        /* Translators: %s is a sound output or input, like "Speakers" */
        return output ? _('Play on %s').format(fallback.name) : _('Use %s').format(fallback.name);
    }
    return output ? _('Play Sound Here') : _('Use This Microphone');
}

function soundTooltip(device, sound, direction) {
    return soundAction(device, sound, direction);
}

const DeviceCard = GObject.registerClass(
class TurtleBtDeviceCard extends St.BoxLayout {
    constructor(item) {
        super({
            style_class: 'turtle-bt-device-card',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._item = item;
        this._layoutKey = null;
        this._updaters = [];
        this._customizing = false;
    }

    get device() {
        return this._item.device;
    }

    // What decides which widgets the card has (not their values).
    _computeLayoutKey() {
        const device = this.device;
        if (!device)
            return 'none';
        // Nothing moves while the name and icon are edited (the name typed
        // so far stays).
        if (this._customizing && !isLocked())
            return 'customizing';
        const budsLink = device.budsLink;
        const box = budsLink?.optionsBox;
        return JSON.stringify({
            connected: device.connected,
            batteries: device.batteries.map(b => b.kind),
            toggles: budsLink?.toggles.map(t => [t.id, t.title, t.buttons]) ?? [],
            box: box ? [box.id, box.type, box.title, box.checks?.map(c => c.label),
                box.options] : null,
            budsLink: !!budsLink,
            tip: device.showsBudsLinkTip,
            sound: [device.hasSound(SoundDirection.OUTPUT), device.hasSound(SoundDirection.INPUT)],
            locked: isLocked(),
        });
    }

    /** @returns {boolean} whether the card shows anything */
    get hasContent() {
        const device = this.device;
        if (!device)
            return false;
        if (!isLocked())
            return true;
        return showsRings(device) || !!device.budsLink;
    }

    /** @returns {boolean} whether Customize is all the card has */
    get editOnly() {
        const device = this.device;
        if (!device || isLocked())
            return false;
        return !showsRings(device) && !device.budsLink && !device.showsBudsLinkTip &&
            !device.hasSound(SoundDirection.OUTPUT);
    }

    sync() {
        const key = this._computeLayoutKey();
        if (key !== this._layoutKey) {
            this._layoutKey = key;
            this._rebuild();
        }
        for (const update of this._updaters)
            update();
    }

    _rebuild() {
        this.destroy_all_children();
        this._updaters = [];
        const device = this.device;
        if (!device)
            return;

        if (this._customizing && !isLocked()) {
            this._buildCustomize(device);
            return;
        }

        if (showsRings(device))
            this._buildBatteries();

        if (device.hasSound(SoundDirection.OUTPUT) && !isLocked())
            this._buildSound(device);

        if (device.budsLink) {
            const controls = new BudsLinkControls(() => this.device);
            this.add_child(controls);
            this._updaters.push(() => controls.sync());
        }

        if (device.showsBudsLinkTip && !isLocked())
            this._buildTip();

        if (!isLocked())
            this._buildFooter(device);
    }

    _buildBatteries() {
        // Equal columns close together in the middle, the case between the
        // earbuds.
        const row = new St.BoxLayout({
            style_class: 'turtle-bt-batteries',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        row.layout_manager.homogeneous = true;
        this.add_child(row);
        const cells = [];
        this._updaters.push(() => {
            const batteries = [...this.device?.batteries ?? []]
                .sort((a, b) => BATTERY_ORDER.indexOf(a.kind) - BATTERY_ORDER.indexOf(b.kind));
            batteries.forEach((battery, i) => {
                let cell = cells[i];
                if (!cell) {
                    const ring = new BatteryRing({size: 40, iconSize: 18});
                    ring.x_align = Clutter.ActorAlign.CENTER;
                    const level = new St.Label({
                        style_class: 'turtle-bt-battery-level',
                        x_align: Clutter.ActorAlign.CENTER,
                    });
                    // Which battery it is shows in a tooltip on the ring.
                    const box = new St.BoxLayout({
                        style_class: 'turtle-bt-battery',
                        orientation: Clutter.Orientation.VERTICAL,
                        reactive: true,
                        track_hover: true,
                    });
                    box.add_child(ring);
                    box.add_child(level);
                    row.add_child(box);
                    cell = cells[i] = {box, ring, level, tip: ''};
                    addTooltip(box, () => cell.tip);
                }
                cell.ring.update(battery);
                cell.level.text = _('%d%%').format(battery.level);
                cell.tip = battery.charging
                    /* Translators: a battery's tooltip, e.g. "Case · Charging" */
                    ? _('%s · Charging').format(batteryLabel(battery))
                    : batteryLabel(battery);
                cell.box.accessible_name = `${cell.tip} ${cell.level.text}`;
            });
        });
    }

    // Output and Microphone: blue while in use; a click uses it, or goes
    // back to the laptop's (the last output or mic that wasn't Bluetooth).
    _buildSound(device) {
        const row = new St.BoxLayout({style_class: 'turtle-bt-sound', x_expand: true});
        row.layout_manager.homogeneous = true;
        const sound = this._item.store.sound;
        const make = (direction, icon, label) => {
            const content = new St.BoxLayout({
                style_class: 'turtle-bt-sound-box',
                x_align: Clutter.ActorAlign.CENTER,
            });
            content.add_child(new St.Icon({
                icon_name: icon,
                style_class: 'turtle-bt-sound-icon',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const text = new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER});
            text.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            content.add_child(text);
            const button = new St.Button({
                style_class: 'turtle-bt-sound-button',
                child: content,
                can_focus: true,
                x_expand: true,
            });
            button.connect('clicked', () => this.device?.toggleSound(direction));
            addTooltip(button, () => soundTooltip(this.device, sound, direction));
            row.add_child(button);
            return button;
        };
        const output = make(SoundDirection.OUTPUT, 'audio-volume-high-symbolic', _('Output'));
        const input = device.hasSound(SoundDirection.INPUT)
            ? make(SoundDirection.INPUT, 'audio-input-microphone-symbolic', _('Microphone'))
            : null;
        const note = new St.Label({
            style_class: 'turtle-bt-sound-note',
            text: _('Call quality while the microphone is in use'),
        });
        note.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
        this.add_child(group(_('Sound'), row, note));
        this._updaters.push(() => {
            const current = this.device;
            output.checked = !!current?.soundActive(SoundDirection.OUTPUT);
            output.accessible_name = soundAction(current, sound, SoundDirection.OUTPUT);
            if (input) {
                input.checked = !!current?.soundActive(SoundDirection.INPUT);
                input.accessible_name = soundAction(current, sound, SoundDirection.INPUT);
            }
            note.visible = !!input?.checked;
        });
    }

    _buildTip() {
        const tip = new St.BoxLayout({style_class: 'turtle-bt-tip', x_expand: true});
        tip.add_child(new St.Icon({
            icon_name: 'dialog-information-symbolic',
            style_class: 'turtle-bt-tip-icon',
            y_align: Clutter.ActorAlign.START,
        }));
        const text = new St.Label({
            style_class: 'turtle-bt-tip-text',
            text: _('More with BudsLink: each earbud’s battery and noise control for supported earbuds and headphones.'),
            x_expand: true,
        });
        text.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
        tip.add_child(text);
        const close = iconButton('window-close-symbolic', _('Don’t Show Again'), 'turtle-bt-tip-close');
        close.connect('clicked', () => this._item.store.dismissBudsLinkTip());
        tip.add_child(close);
        this.add_child(tip);

        const get = textButton(_('Get BudsLink'));
        get.connect('clicked', () => {
            this._item.closeMenu();
            BudsLinkClient.openStorePage();
        });
        const row = new St.BoxLayout({style_class: 'turtle-bt-footer', x_expand: true});
        row.add_child(get);
        this.add_child(row);
    }

    _buildFooter(device) {
        const row = new St.BoxLayout({style_class: 'turtle-bt-footer', x_expand: true});
        const budsLink = device.budsLink;
        if (budsLink) {
            const more = textButton(_('More Settings'));
            more.connect('clicked', () => {
                const current = this.device?.budsLink;
                this._item.closeMenu();
                if (current?.hasSettingsButton)
                    current.openSettings();
                else
                    this._item.store.budsLink.launchApp();
            });
            row.add_child(more);
        } else {
            row.add_child(new St.Widget({x_expand: true}));
        }
        const customize = iconButton('document-edit-symbolic', _('Customize'));
        customize.connect('clicked', () => this.startCustomize());
        row.add_child(customize);
        this.add_child(row);
    }

    _buildCustomize(device) {
        const entry = new St.Entry({
            style_class: 'turtle-bt-name-entry',
            text: device.customization.name,
            hint_text: device.originalName,
            can_focus: true,
            x_expand: true,
        });
        entry.clutter_text.connect('activate', () => this._finishCustomize());
        this._entry = entry;
        this.add_child(group(_('Name'), entry));

        const grid = new St.Widget({
            style_class: 'turtle-bt-icon-grid',
            layout_manager: new Clutter.GridLayout({
                column_homogeneous: true,
                row_homogeneous: true,
            }),
            x_expand: true,
        });
        const layout = grid.layout_manager;
        const icons = [null, ...PICKABLE_ICONS];
        const buttons = icons.map((icon, i) => {
            const button = new St.Button({
                style_class: 'turtle-bt-icon-choice',
                can_focus: true,
                x_expand: true,
                accessible_name: icon ? icon.replace(/^bbm-|-symbolic$/g, '') : _('Automatic'),
            });
            if (icon) {
                button.child = new St.Icon({icon_name: icon, style_class: 'turtle-bt-choice-icon'});
            } else {
                button.label = _('Auto');
                button.add_style_class_name('turtle-bt-icon-auto');
            }
            button.connect('clicked', () => this.device?.setCustomization({icon: icon ?? ''}));
            layout.attach(button, i % ICON_COLUMNS, Math.floor(i / ICON_COLUMNS), 1, 1);
            return {icon, button};
        });
        this.add_child(group(_('Icon'), grid));
        this._updaters.push(() => {
            const chosen = this.device?.customization.icon || null;
            for (const {icon, button} of buttons)
                button.checked = icon === chosen;
        });

        const row = new St.BoxLayout({style_class: 'turtle-bt-footer', x_expand: true});
        const reset = textButton(_('Reset'));
        reset.connect('clicked', () => {
            this.device?.setCustomization({name: '', icon: ''});
            entry.text = '';
        });
        row.add_child(reset);
        const done = textButton(_('Done'), 'default');
        done.connect('clicked', () => this._finishCustomize());
        row.add_child(done);
        this.add_child(row);
    }

    /** @returns {boolean} whether the name and icon are being edited */
    get customizing() {
        return this._customizing;
    }

    /** Shows the name and icon to edit. */
    startCustomize() {
        this._customizing = true;
        this.sync();
        this.focusName();
    }

    focusName() {
        if (this._entry?.mapped)
            this._entry.grab_key_focus();
    }

    _finishCustomize() {
        if (this._entry)
            this.device?.setCustomization({name: this._entry.text});
        this._entry = null;
        this._customizing = false;
        // A card that's only for editing closes with it.
        if (!this.device?.connected || this.editOnly)
            this._item.setExpanded(false);
        this.sync();
    }

    /** Leaves Customize (saving the name), e.g. when the card closes. */
    endCustomize() {
        if (this._customizing)
            this._finishCustomize();
    }
});

// --- Device item ---

/**
 * One device of a list: its row and, when open, its card.
 *
 * The row: the device's icon as a small round button (blue while
 * connected: it disconnects, with a "Disconnect" tooltip; flat and part of
 * the row while disconnected), the name and battery, and on the right Edit
 * (disconnected devices), an arrow (connected ones whose row opens a card;
 * it turns down while the card is open) or a spinner while (dis)connecting,
 * all in one fixed spot. The whole row
 * lights up on hover and while pressed, under Edit too.
 */
export const DeviceItem = GObject.registerClass(
class TurtleBtDeviceItem extends PopupMenu.PopupBaseMenuItem {
    /**
     * @param {BtDeviceStore} store
     * @param {string} path - the device's BlueZ object path
     */
    constructor(store, path) {
        super({
            reactive: false,
            can_focus: false,
            style_class: 'turtle-bt-device-item',
        });
        this.store = store;
        this.path = path;
        this._expanded = false;
        this._folded = false;
        this._busy = false;

        // The row and the card, one background while the card is open.
        const content = new St.BoxLayout({
            style_class: 'turtle-bt-device-frame',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this.add_child(content);
        this._frame = content;

        const row = new St.BoxLayout({
            style_class: 'turtle-bt-device',
            x_expand: true,
            reactive: true,
            track_hover: true,
        });
        row.connect('notify::hover', () => this._syncSide());
        content.add_child(row);
        this._row = row;

        this._iconButton = new St.Button({
            style_class: 'turtle-bt-device-icon-button',
            child: new St.Icon({
                style_class: 'turtle-bt-device-icon',
                fallback_icon_name: 'bluetooth-active-symbolic',
            }),
            y_align: Clutter.ActorAlign.CENTER,
            track_hover: true,
        });
        this._icon = this._iconButton.child;
        this._iconButton.connect('clicked', () => this._activateIcon());
        addTooltip(this._iconButton,
            () => this.device?.connected ? _('Disconnect') : '');
        row.add_child(this._iconButton);

        const labels = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._name = new St.Label({style_class: 'turtle-bt-device-name'});
        this._name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._status = new St.Label({style_class: 'turtle-bt-device-status'});
        this._status.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        labels.add_child(this._name);
        labels.add_child(this._status);
        this._main = new St.Button({
            style_class: 'turtle-bt-device-main',
            child: labels,
            can_focus: true,
            x_expand: true,
        });
        this._main.connect('clicked', () => this._activateMain());
        row.add_child(this._main);

        // Edit (disconnected devices), the arrow (connected ones with a
        // card) or the spinner, in the same place. Edit always keeps its
        // space (hidden: see-through), so the row never shifts or grows.
        const sideSlot = new St.Widget({
            style_class: 'turtle-bt-device-side-slot',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._side = new St.Button({
            style_class: 'turtle-bt-device-side',
            child: new St.Icon({icon_name: 'document-edit-symbolic'}),
            can_focus: true,
            opacity: 0,
        });
        this._side.connect('clicked', () => this._activateSide());
        sideSlot.add_child(this._side);
        // Sound devices: the speaker button instead of the arrow, lit while
        // the sound plays here (always shown then), on hover otherwise.
        this._soundButton = new St.Button({
            style_class: 'turtle-bt-device-sound',
            child: new St.Icon({icon_name: 'audio-volume-high-symbolic'}),
            can_focus: false,
            reactive: false,
            opacity: 0,
            visible: false,
        });
        this._soundButton.connect('clicked',
            () => this.device?.toggleSound(SoundDirection.OUTPUT));
        addTooltip(this._soundButton,
            () => soundTooltip(this.device, this.store.sound, SoundDirection.OUTPUT));
        sideSlot.add_child(this._soundButton);
        this._arrow = new St.Icon({
            style_class: 'turtle-bt-device-arrow',
            icon_name: 'go-next-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            visible: false,
        });
        sideSlot.add_child(this._arrow);
        this._spinner = new Spinner(16, {hideOnStop: true});
        this._spinner.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        sideSlot.add_child(this._spinner);
        row.add_child(sideSlot);
        this._sideSlot = sideSlot;

        // The row shows the press, focus and hover of its buttons (Edit
        // lights up on its own on top).
        for (const button of [this._iconButton, this._main, this._side, this._soundButton]) {
            button.connect('key-focus-in', () => this._syncRow());
            button.connect('key-focus-out', () => this._syncRow());
        }
        for (const button of [this._iconButton, this._main])
            button.connect('notify::pressed', () => this._syncRow());

        // The rest of the row (the arrow's spot, Edit's while hidden, the
        // edges and gaps) acts like the name: the whole row is one target.
        this._rowClick = new Clutter.ClickGesture();
        this._rowClick.connect('may-recognize', () => this._onRowItself());
        this._rowClick.connect('recognize', () => this._activateMain());
        this._rowClick.connect('notify::pressed', () => this._syncRow());
        row.add_action(this._rowClick);

        this._card = new DeviceCard(this);
        this._card.visible = false;
        content.add_child(this._card);

        store.connectObject('changed', () => this.sync(), this);
        Main.sessionMode.connectObject('updated', () => this.sync(), this);
        this.connect('destroy', () => {
            this._spinner = null;
            store.disconnectObject(this);
            Main.sessionMode.disconnectObject(this);
        });
        this.sync();
    }

    get device() {
        return this.store.getDevice(this.path);
    }

    get expanded() {
        return this._expanded;
    }

    /** @returns {boolean} whether "Show More" hides it */
    get folded() {
        return this._folded;
    }

    setFolded(folded) {
        this._folded = folded;
        if (folded)
            this.setExpanded(false);
        this.sync();
    }

    setExpanded(expanded) {
        if (expanded && !this._card.hasContent)
            expanded = false;
        if (this._expanded === expanded)
            return;
        if (!expanded)
            this._card.endCustomize();
        this._expanded = expanded;
        // One card open per list.
        if (expanded) {
            for (const item of this._parent?._getMenuItems?.() ?? []) {
                if (item !== this && item instanceof DeviceItem)
                    item.setExpanded(false);
            }
        }
        this.sync();
    }

    closeMenu() {
        Main.panel.closeQuickSettings();
    }

    /** @returns {boolean} whether the row opens a card with more than Customize */
    get hasDetails() {
        return this._card.hasContent && !this._card.editOnly;
    }

    // Connected: open or close the card, or Customize when that's all it
    // has (disconnect when there's nothing to show, e.g. on the lock
    // screen). Disconnected: connect, or close Edit while it's open.
    _activateMain() {
        const device = this.device;
        if (!device)
            return;
        const editOnly = !device.connected || this._card.editOnly;
        if (editOnly && this._card.customizing)
            this._card.endCustomize();
        else if (device.connected && this._card.editOnly)
            this._edit();
        else if (device.connected && this._card.hasContent)
            this.setExpanded(!this._expanded);
        else
            this._toggleConnected().catch(logError);
    }

    // The blue icon disconnects; a disconnected device's icon is part of
    // the row.
    _activateIcon() {
        if (this.device?.connected)
            this._toggleConnected().catch(logError);
        else
            this._activateMain();
    }

    /**
     * @param {object} device
     * @returns {string} what the row does, with %s for the name
     */
    _mainAction(device) {
        // Translators (all): %s is a device name like "MyPhone"
        if (!device.connected)
            return this._card.customizing ? _('Done editing %s') : _('Connect to %s');
        if (!this._card.hasContent)
            return _('Disconnect %s');
        if (this._card.editOnly)
            return this._card.customizing ? _('Done editing %s') : _('Edit %s');
        return this._expanded ? _('Hide details of %s') : _('Show details of %s');
    }

    _edit() {
        this._card.startCustomize();
        this.setExpanded(true);
        this._card.focusName();
    }

    _activateSide() {
        const device = this.device;
        if (!device || device.connected)
            return;
        if (this._card.customizing)
            this._card.endCustomize();
        else if (!isLocked())
            this._edit();
    }

    async _toggleConnected() {
        const device = this.device;
        if (!device)
            return;
        this._busy = true;
        this._spinner?.play();
        this._syncSide();
        this._syncArrow();
        try {
            await device.toggleConnected();
        } finally {
            this._busy = false;
            this._spinner?.stop();
            if (this._spinner) {
                this._syncSide();
                this._syncArrow();
            }
        }
    }

    /** @returns {boolean} whether (dis)connecting is under way */
    get busy() {
        return this._busy;
    }

    /** @returns {boolean} whether Edit shows now */
    get sideShown() {
        return this._sideWanted && !this._busy && (this._row.hover || this._expanded ||
            this._main.has_key_focus() || this._side.has_key_focus());
    }

    /** @returns {boolean} whether the arrow shows: the row opens a card */
    get arrowShown() {
        return this._arrow.visible;
    }

    _syncArrow() {
        const device = this.device;
        this._arrow.visible = !!device?.connected && !this._busy && this._card.hasContent &&
            !this._soundWanted;
        // Points down while the card is open, like a submenu's.
        const rtl = this._arrow.get_text_direction() === Clutter.TextDirection.RTL;
        const angle = this._expanded ? (rtl ? -90 : 90) : 0;
        if (this._arrow.rotation_angle_z === angle)
            return;
        if (this._arrow.mapped) {
            this._arrow.ease({
                rotation_angle_z: angle,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._arrow.remove_all_transitions();
            this._arrow.rotation_angle_z = angle;
        }
    }

    /** @returns {boolean} whether the speaker button shows now */
    get soundShown() {
        return !!this._soundWanted && !this._busy && (this._soundButton.checked ||
            this._row.hover || this._expanded || this._main.has_key_focus() ||
            this._soundButton.has_key_focus());
    }

    _syncSide() {
        const shown = this.sideShown;
        this._side.reactive = shown;
        this._side.ease({
            opacity: shown ? 255 : 0,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        const soundShown = this.soundShown;
        this._soundButton.reactive = soundShown;
        this._soundButton.ease({
            opacity: soundShown ? 255 : 0,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // Whether the row's own click is on the row, not on one of its buttons.
    _onRowItself() {
        if (this._rowClick.get_n_points() < 1)
            return false;
        const event = this._rowClick.get_point_event(0);
        if (!event)
            return false;
        const type = event.type();
        if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE) &&
            event.get_button() !== Clutter.BUTTON_PRIMARY)
            return false;
        return global.stage.get_event_actor(event) === this._row;
    }

    _syncRow() {
        const connected = !!this.device?.connected;
        const rowPressed = !!this._rowClick?.pressed && this._onRowItself();
        const pressed = this._main.pressed || rowPressed ||
            (!connected && this._iconButton.pressed);
        const focused = [this._iconButton, this._main, this._side, this._soundButton]
            .some(b => b.has_key_focus());
        setPseudoClass(this._row, 'active', pressed);
        setPseudoClass(this._row, 'focus', this._main.has_key_focus());
        if (focused !== this._focused) {
            this._focused = focused;
            this._syncSide();
        }
    }

    sync() {
        const device = this.device;
        if (!device)
            return;
        this.visible = device.connectable && !this._folded;
        this._icon.icon_name = device.iconName;
        this._name.text = device.name;
        // Connected: the battery (or "Connected"); disconnected: the name only.
        this._status.text = device.batteryText || _('Connected');
        this._status.visible = device.connected;
        setStyleClass(this._status, 'low',
            device.connected && device.level >= 0 && device.level <= LOW_LEVEL);

        // A disconnected device's card (or one with nothing else) is only for
        // editing its name and icon.
        if (this._expanded && !this._card.customizing &&
            (!device.connected || this._card.editOnly))
            this._expanded = false;
        this._card.sync();
        if (!this._card.hasContent)
            this._expanded = false;
        this._card.visible = this._expanded;

        this._main.accessible_name = this._mainAction(device).format(device.name);

        // The icon: a button while connected, part of the row otherwise.
        setStyleClass(this._iconButton, 'connected', device.connected);
        this._iconButton.can_focus = device.connected;
        this._iconButton.accessible_name = device.connected
            // Translators: %s is a device name like "MyPhone"
            ? _('Disconnect %s').format(device.name) : '';

        this._sideWanted = !device.connected && !isLocked();
        // Translators: %s is a device name like "MyPhone"
        this._side.accessible_name = _('Edit %s').format(device.name);
        this._side.can_focus = this._sideWanted;
        if (!this._sideWanted && this._side.has_key_focus())
            this._main.grab_key_focus();

        this._soundWanted = device.hasSound(SoundDirection.OUTPUT) && !isLocked();
        this._soundButton.visible = this._soundWanted;
        this._soundButton.can_focus = this._soundWanted;
        this._soundButton.checked = this._soundWanted && device.soundActive(SoundDirection.OUTPUT);
        this._soundButton.accessible_name =
            soundAction(device, this.store.sound, SoundDirection.OUTPUT);
        if (!this._soundWanted && this._soundButton.has_key_focus())
            this._main.grab_key_focus();
        this._syncSide();
        this._syncArrow();
        this._syncRow();

        for (const actor of [this._frame, this._row, this._side])
            setPseudoClass(actor, 'expanded', this._expanded);
    }
});

// --- Device list ---

// Longer lists show FOLDED_SHOWN devices (and every connected one) and
// "Show N More": never "Show 1 More".
const FOLD_AFTER = 8;
const FOLDED_SHOWN = 6;

/**
 * "Show N More" at the end of a long device list.
 */
const ShowMoreItem = GObject.registerClass({
    Signals: {'show-more': {}},
}, class TurtleBtShowMoreItem extends PopupMenu.PopupBaseMenuItem {
    constructor() {
        super({style_class: 'turtle-bt-show-more'});
        this.add_child(new St.Icon({
            icon_name: 'pan-down-symbolic',
            style_class: 'turtle-bt-show-more-icon',
        }));
        this._label = new St.Label({
            style_class: 'turtle-bt-show-more-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._label);
    }

    setCount(count) {
        /* Translators: shows the rest of a long list of Bluetooth devices */
        this._label.text = ngettext('Show %d More', 'Show %d More', count).format(count);
    }

    // Shows the rest without closing the menu.
    activate(_event) {
        this.emit('show-more');
    }
});

/**
 * The devices of the store as DeviceItems: every paired one (the
 * Bluetooth menu) or the connected ones (the Connected Devices control).
 * Connected first, then the most recently connected; the order changes only
 * while the menu is closed, so rows don't move under the pointer. With
 * more than FOLD_AFTER devices, the rest waits behind "Show N More" (never
 * a connected one). Hidden while it has none (the Bluetooth menu's
 * placeholder shows then).
 */
export class DeviceSection extends PopupMenu.PopupMenuSection {
    /**
     * @param {BtDeviceStore} store
     * @param {object} [params]
     * @param {boolean} [params.connectedOnly]
     */
    constructor(store, params = {}) {
        super();
        this._store = store;
        this._connectedOnly = !!params.connectedOnly;
        this._items = new Map();
        this._isOpen = false;
        this._showAll = false;
        this.actor.add_style_class_name('turtle-bt-device-section');

        this._showMore = new ShowMoreItem();
        this._showMore.connect('show-more', () => {
            this._showAll = true;
            this._fold();
        });
        this.addMenuItem(this._showMore);

        this.connect('open-state-changed', (_section, open) => {
            this._isOpen = open;
            if (open) {
                // The connected devices: a single one opens its card.
                const items = this.items.filter(item => item.visible);
                if (this._connectedOnly && items.length === 1 && items[0].hasDetails)
                    items[0].setExpanded(true);
            } else {
                // Closed: back in order and folded.
                this._showAll = false;
                this.reorder();
            }
        });
        store.connectObject('devices-changed', () => this._sync(), this);
        this.connect('destroy', () => store.disconnectObject(this));
        this._sync();
    }

    _wanted() {
        const devices = this._connectedOnly
            ? this._store.connectedDevices : this._store.devices;
        return devices.filter(d => d.connectable);
    }

    _sync() {
        const wanted = this._wanted();
        const paths = new Set(wanted.map(d => d.path));
        for (const [path, item] of this._items) {
            if (paths.has(path))
                continue;
            item.destroy();
            this._items.delete(path);
        }
        for (const device of wanted) {
            if (this._items.has(device.path))
                continue;
            const item = new DeviceItem(this._store, device.path);
            // Before "Show More"; reorder() puts it in its place.
            this.addMenuItem(item, this._items.size);
            this._items.set(device.path, item);
        }
        // Not while the list is shown: items would jump under the pointer.
        if (!this._isOpen)
            this.reorder();
        else
            this._fold();
        this.actor.visible = this._items.size > 0;
        this.emit('visibility-changed');
    }

    /** Puts the items in the store's order and folds a long list. */
    reorder() {
        this._wanted().forEach((device, i) => {
            const item = this._items.get(device.path);
            if (item)
                this.moveMenuItem(item, i);
        });
        this._fold();
    }

    // Hides what's past the fold, unless shown; while the menu is open, only
    // to show more (rows never vanish under the pointer).
    _fold() {
        const items = this._getMenuItems().filter(i => i instanceof DeviceItem);
        const connected = items.filter(i => i.device?.connected).length;
        const fold = !this._showAll && items.length > FOLD_AFTER;
        const shown = fold ? Math.max(FOLDED_SHOWN, connected) : items.length;
        let hidden = 0;
        items.forEach((item, i) => {
            const folded = i >= shown;
            if (folded && this._isOpen && !item.folded)
                return; // stays shown until the menu closes
            if (folded !== item.folded)
                item.setFolded(folded);
            if (item.folded)
                hidden++;
        });
        this._showMore.setCount(hidden);
        this._showMore.visible = hidden > 0;
    }

    /** @returns {DeviceItem[]} */
    get items() {
        return [...this._items.values()];
    }
}

/**
 * The Bluetooth quick settings toggle's subtitle: the connected device's
 * name and battery, or how many are connected.
 *
 * @param {BtDeviceStore} store
 * @returns {string|null}
 */
export function toggleSubtitle(store) {
    const connected = store.connectedDevices;
    if (connected.length === 0)
        return null;
    if (connected.length > 1) {
        /* Translators: This is the number of connected bluetooth devices */
        return ngettext('%d Connected', '%d Connected', connected.length).format(connected.length);
    }
    const [device] = connected;
    const level = device.level;
    return level >= 0
        /* Translators: a device name and its battery level */
        ? _('%s · %d%%').format(device.name, level)
        : device.name;
}
