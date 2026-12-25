// turtle-shell: the parts the Tips app's pages are made of.

import GObject from 'gi://GObject';
import Gdk from 'gi://Gdk?version=4.0';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {escape, parseText, shortcuts} from './content.js';
import {TipPicture} from './tipPicture.js';

const NEEDS = {
    'touchpad': 'Touchpad',
    'second-monitor': 'Second monitor',
};

/** @returns {boolean} whether pictures may move by themselves */
export function mayAnimate() {
    const settings = Gtk.Settings.get_default();
    return settings.gtk_enable_animations &&
        settings.gtk_interface_reduced_motion !== Gtk.ReducedMotion.REDUCE;
}

// A space that keeps the words around it on one line.
const NBSP = '\u00a0';
const byteLength = text => new TextEncoder().encode(text).length;

// Text from tips.json, with its keys drawn as keycaps. Follows the user's
// shortcuts when they change.
export const TipText = GObject.registerClass({
    CssName: 'tip-text',
}, class TipText extends Gtk.Box {
    constructor(text, params = {}) {
        super(params);
        this._text = text;
        this._label = new Gtk.Label({
            use_markup: true, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
            xalign: 0, hexpand: true,
        });
        this.append(this._label);
        this._update();
    }

    _update() {
        let markup = '';
        let length = 0;
        this._keycaps = []; // where each keycap starts and ends in the text, in bytes
        const add = (text, attributes = '') => {
            markup += attributes ? `<span ${attributes}>${escape(text)}</span>` : escape(text);
            length += byteLength(text);
        };
        for (const {text, bold, keys} of parseText(this._text)) {
            if (!keys) {
                add(text, bold ? 'weight="bold"' : '');
                continue;
            }
            keys.forEach((key, i) => {
                if (i > 0)
                    add(NBSP, 'size="60%"');
                const start = length;
                add(`${NBSP}${key.replaceAll(' ', NBSP)}${NBSP}`, 'size="88%" weight="600"');
                this._keycaps.push([start, length]);
            });
        }
        this._label.label = markup;
    }

    vfunc_map() {
        this._update();
        this._shortcutsId = shortcuts.connect('changed', () => this._update());
        super.vfunc_map();
    }

    vfunc_unmap() {
        shortcuts.disconnect(this._shortcutsId);
        super.vfunc_unmap();
    }

    vfunc_snapshot(snapshot) {
        const layout = this._label.get_layout();
        const [left, top] = this._label.get_layout_offsets();
        const [, bounds] = this._label.compute_bounds(this);
        const paint = alpha => {
            const color = this.get_color();
            color.alpha *= alpha;
            return color;
        };
        const px = value => value / Pango.SCALE;
        for (const [start, end] of this._keycaps) {
            const [from, to] = [layout.index_to_pos(start), layout.index_to_pos(end)];
            // (a keycap at the end of a line ends where that line does)
            const right = to.y === from.y ? to.x : layout.get_line_readonly(
                layout.index_to_line_x(start, false)[0]).index_to_x(end, false);
            const rect = new Graphene.Rect().init(
                bounds.get_x() + left + px(from.x) + 1, bounds.get_y() + top + px(from.y) + 0.5,
                px(right - from.x) - 2, px(from.height));
            const outline = new Gsk.RoundedRect().init_from_rect(rect, 5);
            snapshot.push_rounded_clip(outline);
            snapshot.append_color(paint(0.07), rect);
            snapshot.pop();
            snapshot.append_border(outline, [1, 1, 2, 1], Array(4).fill(paint(0.18)));
        }
        super.vfunc_snapshot(snapshot);
    }
});

// The numbered steps under a picture. The one being shown lights up, and
// clicking one plays the picture from there.
export const TipSteps = GObject.registerClass(class TipSteps extends Gtk.Box {
    constructor(steps, picture) {
        super({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
        const buttons = steps.map((text, i) => {
            const row = new Gtk.Box({spacing: 12});
            row.append(new Gtk.Label({label: `${i + 1}`, valign: Gtk.Align.START, css_classes: ['tip-number']}));
            row.append(new TipText(text, {valign: Gtk.Align.CENTER, hexpand: true}));
            const button = new Gtk.Button({child: row, css_classes: ['flat', 'tip-step']});
            button.connect('clicked', () => picture.play(i));
            this.append(button);
            return button;
        });
        const light = () => buttons.forEach((button, i) =>
            button[i === Math.max(picture.step, 0) ? 'add_css_class' : 'remove_css_class']('current'));
        picture.connect('notify::step', light);
        light();
    }
});

// A tip without a picture: an icon for what it does, how to do it, and an
// arrow when its row opens a setting.
export const QuickTip = GObject.registerClass(class QuickTip extends Gtk.Box {
    constructor({icon, title, text, list = [], opens}) {
        super({spacing: 14});
        this.append(new Gtk.Image({
            icon_name: icon, pixel_size: 20, valign: Gtk.Align.START, css_classes: ['tip-icon'],
            accessible_role: Gtk.AccessibleRole.PRESENTATION,
        }));
        const words = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 3, hexpand: true});
        words.append(new Gtk.Label({label: title, xalign: 0, wrap: true, css_classes: ['heading']}));
        if (text)
            words.append(new TipText(text, {css_classes: ['dimmed']}));
        for (const item of list) {
            const row = new Gtk.Box({spacing: 8, css_classes: ['dimmed']});
            row.append(new Gtk.Label({label: '•', valign: Gtk.Align.START}));
            row.append(new TipText(item));
            words.append(row);
        }
        if (opens)
            words.append(new Gtk.Label({label: opens.where, xalign: 0, wrap: true, css_classes: ['caption', 'accent']}));
        this.append(words);
        if (opens)
            this.append(new Gtk.Image({icon_name: 'go-next-symbolic', accessible_role: Gtk.AccessibleRole.PRESENTATION}));
    }
});

// A picture with a button to pause it.
export const TipPlayer = GObject.registerClass(class TipPlayer extends Gtk.Overlay {
    constructor(name) {
        super({overflow: Gtk.Overflow.HIDDEN, css_classes: ['card']});
        this.picture = new TipPicture({picture: name});
        this.child = this.picture;
        const button = new Gtk.Button({
            halign: Gtk.Align.END, valign: Gtk.Align.END, margin_end: 9, margin_bottom: 9,
            css_classes: ['circular', 'osd'],
        });
        const update = () => {
            const {playing} = this.picture;
            button.icon_name = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            button.tooltip_text = playing ? 'Pause' : 'Play';
        };
        button.connect('clicked', () => (this.picture.playing ? this.picture.pause() : this.picture.play()));
        this.picture.connect('notify::playing', update);
        update();
        this.add_overlay(button);
        if (mayAnimate())
            this.picture.play(0);
    }
});

/** @returns {Gtk.Label} a small label for a tip that needs hardware */
export function needsLabel(tip) {
    return new Gtk.Label({label: NEEDS[tip.needs], halign: Gtk.Align.START, css_classes: ['tip-needs', 'caption']});
}

// A tip on a page: its picture, title and what it's for. The picture plays
// while the pointer or the keyboard focus is on it.
export const TipCard = GObject.registerClass(class TipCard extends Gtk.Button {
    constructor(tip, {about = true} = {}) {
        super({overflow: Gtk.Overflow.HIDDEN, css_classes: ['card', 'tip-card']});
        this.tip = tip;
        const picture = new TipPicture({picture: tip.id});

        const words = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 3, css_classes: ['tip-words']});
        words.append(new Gtk.Label({label: tip.title, xalign: 0, wrap: true, css_classes: ['heading']}));
        if (about && tip.about)
            words.append(new Gtk.Label({label: tip.about, xalign: 0, wrap: true, css_classes: ['dimmed']}));
        if (about && tip.needs) {
            const needs = needsLabel(tip);
            needs.margin_top = 4;
            words.append(needs);
        }
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        box.append(picture);
        box.append(words);
        this.child = box;

        const play = () => {
            if (mayAnimate())
                picture.play(0);
        };
        const motion = new Gtk.EventControllerMotion();
        motion.connect('enter', play);
        motion.connect('leave', () => picture.showStill());
        this.add_controller(motion);
        const focus = new Gtk.EventControllerFocus();
        focus.connect('enter', () => {
            if (this.get_root().focus_visible)
                play();
        });
        focus.connect('leave', () => picture.showStill());
        this.add_controller(focus);
    }
});

const GAP = 12;
const COLUMN_WIDTH = 220;

// Two columns, or one when there's no room. With an odd number, the first
// one gets a row to itself.
const CardLayout = GObject.registerClass(class CardLayout extends Gtk.LayoutManager {
    // Each row's children, for a width.
    _rows(widget, width) {
        const children = [...widget];
        if (width < 2 * COLUMN_WIDTH + GAP)
            return children.map(child => [child]);
        const rows = children.length % 2 ? [[children.shift()]] : [];
        while (children.length)
            rows.push(children.splice(0, 2));
        return rows;
    }

    _measureRow(row, width) {
        const each = Math.floor((width - GAP * (row.length - 1)) / row.length);
        return [each, Math.max(...row.map(child => child.measure(Gtk.Orientation.VERTICAL, each)[1]))];
    }

    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(widget, orientation, forSize) {
        if (orientation === Gtk.Orientation.HORIZONTAL)
            return [COLUMN_WIDTH, 3 * COLUMN_WIDTH, -1, -1];
        const width = forSize < 0 ? 3 * COLUMN_WIDTH : forSize;
        const height = this._rows(widget, width)
            .reduce((sum, row) => sum + this._measureRow(row, width)[1] + GAP, -GAP);
        return [height, height, -1, -1];
    }

    vfunc_allocate(widget, width, _height, _baseline) {
        let y = 0;
        for (const row of this._rows(widget, width)) {
            const [each, height] = this._measureRow(row, width);
            row.forEach((child, i) => {
                const area = new Gdk.Rectangle({x: i * (each + GAP), y, width: each, height});
                child.size_allocate(area, -1);
            });
            y += height + GAP;
        }
    }
});

/**
 * @param {object[]} tips - tips from tips.json
 * @param {Function} open - called with the tip that was clicked
 * @returns {Gtk.Widget} their cards
 */
export function cardGrid(tips, open) {
    const grid = new Gtk.Box({layout_manager: new CardLayout()});
    for (const tip of tips) {
        const card = new TipCard(tip);
        card.connect('clicked', () => open(tip));
        grid.append(card);
    }
    return grid;
}

/**
 * @param {Gtk.Widget[]} rows - what is in each row
 * @returns {Gtk.ListBox} a list of them
 */
export function plainList(rows) {
    const list = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
    for (const child of rows)
        list.append(new Gtk.ListBoxRow({child, activatable: false, focusable: false, css_classes: ['tip-row']}));
    return list;
}

/**
 * @param {object[]} tips - quick tips from tips.json
 * @param {Function} open - called with the tip whose row was clicked
 * @returns {Gtk.ListBox} a list of them; the ones with a setting can be clicked
 */
export function quickList(tips, open) {
    const list = plainList(tips.map(tip => new QuickTip(tip)));
    tips.forEach(({title, opens}, i) => {
        if (!opens)
            return;
        const row = list.get_row_at_index(i);
        row.activatable = row.focusable = true;
        row.update_property([Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.DESCRIPTION], [title, opens.where]);
    });
    list.connect('row-activated', (_list, row) => open(tips[row.get_index()]));
    return list;
}
