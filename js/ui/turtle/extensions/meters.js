// turtle-shell: meters Turtle Extensions share (ctx.meters, API 1.1), so
// every extension's gauges, bars and values look alike. Drawn with Cairo
// (from System Vitals' top bar blocks), compact and crisp:
//
//  - Meter, one of these styles:
//    - 'bar': the label's letters stacked ("C" over "P" over "U") or an
//      icon, a capsule that fills up (and slim bars after it), then a dot;
//    - 'gauge': an arc with a needle, the label (or icon) under its pivot;
//    - 'value': the label (or icon) over the value ("CPU" over "7% 40°");
//    - 'lines': lines of text after a prefix ("↑66Kb" over "↓754Kb");
//    - 'ring': a circle that fills clockwise from the top (a timer), with
//      a dot, an icon or a short label in the middle, or rings inside it;
//    - 'empty': a + in a circle (an indicator with nothing to show).
//  - MeterRow: a menu row: icon, title and value, a thin bar, a subtitle
//    ("Resets in 1 h 12 min").
//  - MeterGraph: a row of mini bars (per-core usage).
//
// Each takes a spec (a style and its data); update(patch) merges a patch
// into it and redraws. A spec's model() (optional) returns more data, read
// again on every update(). How full something is goes from 0 to 1.
//
// Colors follow the theme's foreground (white on the top bar). A fill is
// the alert color its levels give (yellow, then red), else its own color,
// else blue; with colors: false, the foreground. The shell draws the top
// bar's shadow under the whole indicator (views.js IndicatorShadow).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';

import {toGicon} from '../controls/control.js';

// The meter palette: light tones that read on the top bar and in menus.
export const Colors = Object.freeze({
    blue: '#99c1f1',
    teal: '#6fd3c8',
    green: '#57e389',
    yellow: '#f8d42e',
    orange: '#ffa348',
    red: '#ed4545',
    purple: '#c397d8',
    pink: '#f396c4',
    gray: '#c0bfbc',
});

// Where a fill turns yellow (warning) and red (critical), as fractions of
// full.
export const Levels = Object.freeze({
    // CPU and GPU usage, quotas.
    usage: Object.freeze({warning: 0.6, critical: 0.85}),
    // Memory and swap in use (not counting cache): a desktop with a
    // browser open often sits past half.
    memory: Object.freeze({warning: 0.75, critical: 0.9}),
    // Load per core: red once there are as many tasks as cores.
    load: Object.freeze({warning: 0.7, critical: 1}),
});

export const STYLES = ['bar', 'gauge', 'value', 'lines', 'ring', 'empty'];

// What a style is called in menus (styleOptions()).
const STYLE_LABELS = {
    off: 'Off', bar: 'Bar', gauge: 'Gauge', value: 'Value', lines: 'Lines', ring: 'Ring',
};

/**
 * @param {*} color - a palette name ('orange'), '#rrggbb', or [r, g, b]
 *   from 0 to 1
 * @returns {number[]|null} [r, g, b] from 0 to 1, null for none
 */
export function resolveColor(color) {
    if (!color)
        return null;
    if (Array.isArray(color) && color.length >= 3 && color.every(c => typeof c === 'number'))
        return color.slice(0, 3).map(c => Math.min(1, Math.max(0, c)));
    if (typeof color !== 'string')
        return null;
    const hex = Colors[color] ?? color;
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    return m ? [1, 2, 3].map(i => parseInt(m[i], 16) / 255) : null;
}

/**
 * @param {*} levels - a preset name ('usage'), {warning, critical}, or none
 * @returns {{warning: number, critical: number}|null}
 */
export function resolveLevels(levels) {
    if (!levels)
        return null;
    if (typeof levels === 'string')
        return Levels[levels] ?? null;
    if (typeof levels !== 'object')
        return null;
    const warning = Number(levels.warning ?? Infinity);
    const critical = Number(levels.critical ?? Infinity);
    return Number.isNaN(warning) || Number.isNaN(critical) ? null : {warning, critical};
}

/**
 * @param {number} fraction - 0..1
 * @param {*} levels - see resolveLevels()
 * @returns {number[]|null} red or yellow when it's that high, else null
 */
export function alertColor(fraction, levels) {
    const l = resolveLevels(levels);
    if (!l || typeof fraction !== 'number')
        return null;
    if (fraction >= l.critical)
        return resolveColor('red');
    if (fraction >= l.warning)
        return resolveColor('yellow');
    return null;
}

/**
 * The color a fill gets.
 *
 * @param {number} fraction
 * @param {object} params
 * @param {*} [params.color] - its own color
 * @param {*} [params.levels]
 * @param {boolean} [params.colors] - false: the foreground (null)
 * @returns {number[]|null}
 */
export function fillColor(fraction, {color = null, levels = null, colors = true} = {}) {
    if (colors === false)
        return null;
    return alertColor(fraction, levels) ?? resolveColor(color) ?? resolveColor('blue');
}

/**
 * Choices for a style menu (MenuBuilder.addRadioGroup()).
 *
 * @param {string[]} [styles]
 * @param {object} [params]
 * @param {boolean} [params.off] - starts with Off
 * @returns {{value: string, label: string}[]}
 */
export function styleOptions(styles = ['bar', 'gauge', 'value'], {off = false} = {}) {
    return [...off ? ['off'] : [], ...styles]
        .map(value => ({value, label: STYLE_LABELS[value] ?? value}));
}

function font(actor, factor, bold) {
    const desc = actor.get_theme_node().get_font().copy();
    const size = desc.get_size();
    if (desc.get_size_is_absolute())
        desc.set_absolute_size(size * factor);
    else
        desc.set_size(Math.round(size * factor));
    desc.set_weight(bold ? Pango.Weight.BOLD : Pango.Weight.NORMAL);
    return desc;
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

const clamp = v => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

function fgOf(actor) {
    const fg = actor.get_theme_node().get_foreground_color();
    return {rgb: [fg.red / 255, fg.green / 255, fg.blue / 255], alpha: fg.alpha / 255};
}

function cssColor(rgb) {
    return rgb ? `color: rgb(${rgb.map(c => Math.round(c * 255)).join(',')});` : '';
}

// The data a spec (and its model) gives now.
function currentData(spec, guard) {
    const model = typeof spec.model === 'function' ? guard(spec.model, 'meter model()') : null;
    const extra = model ? model() : null;
    return extra && typeof extra === 'object' ? {...spec, ...extra} : {...spec};
}

const identity = fn => fn;

// --- Sizes ---

const LETTER_SIZE = 0.5;
const LETTER_GAP = 1;
const DOT = 6;
const GAP = 4;
const CAPSULE = {width: 10, line: 1.5, inset: 2.5, maxHeight: 22};
const SLIM = {width: 4, gap: 2};
const GAUGE = {radius: 11, line: 3, below: 0.3, hub: 2.4, dotHub: 3.2, labelGap: 1.5};
const CAPTION_SIZE = 0.5;
const VALUE_SIZE = 1.0;
const CAPTION_GAP = 2.5;
const LINES_SIZE = 0.78;
const LINE_GAP = 3;
// Small: about an icon's size (nothing or a dot inside); large: room for
// an icon, a short label or more rings inside.
const RING = {
    small: {size: 16, line: 2, dot: 2.2, icon: 8},
    large: {size: 22, line: 2.5, dot: 3, icon: 10},
    gap: 1.5,
    labelSize: 0.55,
};
// An icon in place of the label, per style.
const ICON_SIZE = {bar: 16, gauge: 10, value: 10};
const ICON_GAP = 3;

/**
 * A top bar meter. Its spec: style ('bar', 'gauge', 'value', 'lines',
 * 'ring' or 'empty'), and
 *  - label: 'CPU' (stacked letters in a bar, under a gauge's pivot, over a
 *    value), labelSize (relative, 0.5 by default), or icon (a Gio.Icon,
 *    icon name or path in the extension) and iconColor in its place;
 *  - value: how full (0..1), color: its own fill color, levels: where it
 *    turns yellow and red ('usage', 'memory', 'load' or {warning,
 *    critical}), colors: false for the foreground everywhere;
 *  - bar: extra: [{value, color}] slim bars after the capsule, or bars:
 *    [{value, slim, width, color}] and gap for all of them;
 *  - dot: a color, or true for the foreground (after a bar, a gauge's
 *    pivot, before a value, in a ring's middle);
 *  - value style: text ('42%') and template (its widest text, so the
 *    width stays put), textColor ('level': yellow or red by value and
 *    levels), or text: [{text, template, color}] for more numbers in a
 *    line; align: 'end' (the default) or 'center';
 *  - lines style: lines: [{prefix, text}], template, prefixGap;
 *  - ring style: value, color, levels as above; label (up to 3
 *    characters) or icon in the middle; extra: [{value, color}] rings
 *    inside it (then only a dot fits in the middle); size: 'small' (16 px)
 *    or 'large' (22 px), by default large when it holds an icon, a label
 *    or more rings;
 *  - model: () → more data, read on every update().
 */
export const Meter = GObject.registerClass({
    GTypeName: 'TurtleMeter',
}, class TurtleMeter extends St.DrawingArea {
    /**
     * @param {object} spec
     * @param {object} [params]
     * @param {Function} [params.guard] - wraps the model (errors reported)
     * @param {Function} [params.resolveIcon] - name or path → Gio.Icon
     */
    constructor(spec = {}, {guard = identity, resolveIcon = toGicon} = {}) {
        super({
            style_class: 'turtle-meter',
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });
        this._spec = {...spec};
        this._guard = guard;
        this._resolveIcon = resolveIcon;
        this._layouts = new Map();
        this._shape = null;
        this._data = null;
        this._iconActor = null;
        this._iconKey = null;
        this.connect('notify::mapped', () => this.update());
    }

    /** @returns {object} the spec (a copy) */
    get spec() {
        return {...this._spec};
    }

    /** @returns {string} its style now */
    get meterStyle() {
        return STYLES.includes(this._spec.style) ? this._spec.style : 'bar';
    }

    /**
     * New data: merges patch into the spec, then repaints (and resizes when
     * the shape changed). Without a patch, reads the model again.
     *
     * @param {object} [patch]
     */
    update(patch = null) {
        if (patch && typeof patch === 'object')
            Object.assign(this._spec, patch);
        if (!this.mapped)
            return;
        this._data = this._normalize(currentData(this._spec, this._guard));
        this._syncIcon(this._data);
        const shape = JSON.stringify(this._shapeOf(this._data));
        if (shape !== this._shape) {
            this._shape = shape;
            this.width = Math.ceil(this._measure(this._data));
            this.queue_relayout();
        }
        const name = this._accessibleText(this._data);
        if (this.accessible_name !== name)
            this.accessible_name = name;
        this.queue_repaint();
    }

    vfunc_style_changed() {
        super.vfunc_style_changed();
        this._layouts.clear();
        this._shape = null;
        this.update();
    }

    _normalize(data) {
        const style = STYLES.includes(data.style) ? data.style : 'bar';
        const d = {...data, style};
        d.levels = resolveLevels(data.levels);
        d.colors = data.colors !== false;
        d.dot = data.dot === true ? true : resolveColor(data.dot);
        if (style === 'bar') {
            const bars = Array.isArray(data.bars) ? data.bars : [
                {value: data.value, color: data.color},
                ...(Array.isArray(data.extra) ? data.extra : []).map(e => ({...e, slim: true})),
            ];
            d.bars = bars.map(b => ({...b, value: clamp(b?.value), color: b?.color ?? null}));
        } else if (style === 'value') {
            const parts = Array.isArray(data.text) ? data.text : [{
                text: data.text, template: data.template, color: data.textColor,
            }];
            d.parts = parts.map(p => {
                const text = String(p?.text ?? '');
                const color = p?.color === 'level'
                    ? (d.colors ? alertColor(data.value, d.levels) : null)
                    : resolveColor(p?.color);
                return {text, template: String(p?.template ?? text), color};
            });
            if (d.parts.length === 0)
                d.parts = [{text: '', template: '', color: null}];
        } else if (style === 'lines') {
            d.lines = (Array.isArray(data.lines) ? data.lines : [])
                .map(l => ({prefix: String(l?.prefix ?? ''), text: String(l?.text ?? '')}));
            d.template = String(data.template ?? '');
        } else if (style === 'ring') {
            const extra = Array.isArray(data.extra) ? data.extra : [];
            d.rings = [{value: data.value, color: data.color}, ...extra]
                .map(r => ({value: clamp(r?.value), color: r?.color ?? null}));
            const full = !!data.icon || (data.label ?? '') !== '' || extra.length > 0;
            d.ringSize = ['small', 'large'].includes(data.size) ? data.size
                : full ? 'large' : 'small';
        }
        d.label = data.label === null || data.label === undefined ? '' : String(data.label);
        return d;
    }

    _accessibleText(d) {
        const label = d.label;
        switch (d.style) {
        case 'value':
            return [label, ...d.parts.map(p => p.text)].filter(Boolean).join(' ');
        case 'lines':
            return d.lines.map(l => `${l.prefix} ${l.text}`).join(', ');
        case 'empty':
            return '';
        case 'ring':
            return [label, ...d.rings.map(r => `${Math.round(r.value * 100)}%`)]
                .filter(Boolean).join(' ');
        default: {
            const v = d.style === 'bar' ? d.bars[0]?.value : clamp(d.value);
            return `${label} ${Math.round((v ?? 0) * 100)}%`.trim();
        }
        }
    }

    // --- The icon in place of the label ---

    _iconSize(d) {
        if (d.style === 'ring')
            return RING[d.ringSize].icon;
        return ICON_SIZE[d.style] ?? 0;
    }

    _hasIcon(d) {
        if (d.style === 'ring')
            return !!d.icon && d.rings.length === 1;
        return !!d.icon && !!ICON_SIZE[d.style];
    }

    _syncIcon(d) {
        if (!this._hasIcon(d)) {
            if (this._iconActor)
                this._iconActor.visible = false;
            return;
        }
        if (!this._iconActor) {
            this._iconActor = new St.Icon({style_class: 'turtle-meter-icon'});
            this.add_child(this._iconActor);
        }
        const key = d.icon instanceof Gio.Icon ? d.icon : String(d.icon);
        if (key !== this._iconKey) {
            this._iconKey = key;
            let gicon = null;
            try {
                gicon = d.icon instanceof Gio.Icon ? d.icon : this._resolveIcon(d.icon);
            } catch (e) {
                console.log(`turtle-meters: ${e.message}`);
            }
            this._iconActor.gicon = gicon;
        }
        this._iconActor.icon_size = this._iconSize(d);
        this._iconActor.style = cssColor(resolveColor(d.iconColor));
        this._iconActor.visible = true;
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        const icon = this._iconActor;
        const d = this._data;
        if (!icon?.visible || !d)
            return;
        const [x, y] = this._iconPosition(d, box.get_width(), box.get_height());
        const size = this._iconSize(d);
        const child = new Clutter.ActorBox();
        child.set_origin(Math.round(x), Math.round(y));
        child.set_size(size, size);
        icon.allocate(child);
    }

    // --- Text ---

    // A Pango layout of the given relative size (cached per key).
    _text(key, factor, bold, text) {
        let layout = this._layouts.get(key);
        if (!layout) {
            layout = this.create_pango_layout('');
            layout.set_font_description(font(this, factor, bold));
            this._layouts.set(key, layout);
        }
        layout.set_text(text, -1);
        return layout;
    }

    // [ink, logical] extents of a text, in pixels.
    _extents(key, factor, bold, text) {
        return this._text(key, factor, bold, text).get_pixel_extents();
    }

    // The ink box of a digit: lines are placed by it, so they sit the same
    // whatever the text.
    _digit(factor) {
        return this._extents(`digit${factor}`, factor, true, '8')[0];
    }

    // Draws a text with its ink's left edge at x and a digit's top at top.
    _show(cr, layout, x, top, digit) {
        const [ink] = layout.get_pixel_extents();
        cr.moveTo(x - ink.x, top - digit.y);
        PangoCairo.show_layout(cr, layout);
    }

    // --- Per style ---

    _shapeOf(d) {
        switch (d.style) {
        case 'bar':
            return ['bar', d.label, d.labelSize, this._hasIcon(d), !!d.dot, d.gap,
                d.bars.map(b => (b.slim ? b.width ?? SLIM.width : b.width ?? 'w'))];
        case 'gauge':
            return ['gauge', d.label, d.labelSize, this._hasIcon(d)];
        case 'value':
            return ['value', d.label, this._hasIcon(d), !!d.dot, d.align,
                d.parts.map(p => [p.template, p.text.length])];
        case 'lines':
            return ['lines', d.template, d.prefixGap, d.lines.map(l => [l.prefix, l.text.length])];
        case 'ring':
            return ['ring', d.ringSize, this._hasIcon(d)];
        default:
            return 'empty';
        }
    }

    _measure(d) {
        switch (d.style) {
        case 'bar': {
            const bars = this._barLayout(d, this._barLabelWidth(d) + 3);
            const last = bars.at(-1);
            return (last ? last.x + last.width : 0) + (d.dot ? GAP + DOT : 0);
        }
        case 'gauge': {
            // (The arc's round ends stick out by half its line each side.)
            const label = this._hasIcon(d) ? this._iconSize(d)
                : this._gaugeLabel(d).get_pixel_extents()[0].width;
            return Math.max(2 * GAUGE.radius + 2 * GAUGE.line, label + 2);
        }
        case 'value':
            return this._valueParts(d).width;
        case 'lines': {
            const text = Math.max(0, ...[d.template, ...d.lines.map(l => l.text)].map(t =>
                this._extents('m', LINES_SIZE, true, t)[0].width));
            return this._prefixWidth(d) + text + 1;
        }
        case 'ring':
            return RING[d.ringSize].size;
        default:
            return 18;
        }
    }

    _iconPosition(d, w, h) {
        const size = this._iconSize(d);
        switch (d.style) {
        case 'bar':
            return [0, (h - size) / 2];
        case 'gauge': {
            const {cx, cy} = this._gaugeGeometry(d, w, h);
            return [cx - size / 2, cy + GAUGE.dotHub + GAUGE.labelGap];
        }
        case 'value': {
            const {top, center} = this._valueGeometry(d, w, h);
            return [center - size / 2, top];
        }
        case 'ring':
            return [(w - size) / 2, (h - size) / 2];
        default:
            return [0, 0];
        }
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const fg = fgOf(this);
        const d = this._data ?? this._normalize(currentData(this._spec, this._guard));
        // A color [r, g, b], or the foreground (null, or true for a dot).
        const source = (rgb, alpha = 1) => Array.isArray(rgb)
            ? cr.setSourceRGBA(...rgb, alpha)
            : cr.setSourceRGBA(...fg.rgb, fg.alpha * alpha);
        try {
            switch (d.style) {
            case 'bar':
                this._drawBar(cr, w, h, d, source);
                break;
            case 'gauge':
                this._drawGauge(cr, w, h, d, source);
                break;
            case 'value':
                this._drawValue(cr, w, h, d, source);
                break;
            case 'lines':
                this._drawLines(cr, w, h, d, source);
                break;
            case 'ring':
                this._drawRing(cr, w, h, d, source);
                break;
            default:
                this._drawEmpty(cr, w, h, source);
            }
        } finally {
            cr.$dispose();
        }
    }

    // --- Bar: "CPU" + capsules ---

    _letters(label, size = LETTER_SIZE) {
        return [...label].map((ch, i) => ({
            key: `l${i}@${size}`,
            ch,
            ink: this._extents(`l${i}@${size}`, size, true, ch)[0],
        }));
    }

    _barLabelWidth(d) {
        if (this._hasIcon(d))
            return this._iconSize(d);
        return Math.max(0, ...this._letters(d.label, d.labelSize).map(l => l.ink.width));
    }

    _drawLetters(cr, h, d, source) {
        const size = d.labelSize ?? LETTER_SIZE;
        const letters = this._letters(d.label, size);
        const width = this._barLabelWidth(d);
        const textH = letters.reduce((sum, l) => sum + l.ink.height, 0) +
            LETTER_GAP * Math.max(0, letters.length - 1);
        let y = (h - textH) / 2;
        source(null);
        for (const l of letters) {
            const layout = this._text(l.key, size, true, l.ch);
            cr.moveTo((width - l.ink.width) / 2 - l.ink.x, y - l.ink.y);
            PangoCairo.show_layout(cr, layout);
            y += l.ink.height + LETTER_GAP;
        }
    }

    _barLayout(d, x) {
        return d.bars.map((bar, i) => {
            const width = bar.width ?? (bar.slim ? SLIM.width : CAPSULE.width);
            const at = x + (i === 0 ? 0 : d.gap ?? SLIM.gap);
            x = at + width;
            return {...bar, x: at, width};
        });
    }

    _drawBar(cr, w, h, d, source) {
        if (!this._hasIcon(d))
            this._drawLetters(cr, h, d, source);
        const bars = this._barLayout(d, this._barLabelWidth(d) + 3);
        const capH = Math.min(h - 6, CAPSULE.maxHeight);
        const top = Math.round((h - capH) / 2);
        for (const bar of bars) {
            const value = bar.value;
            const color = fillColor(value, {color: bar.color, levels: d.levels, colors: d.colors});
            if (bar.slim) {
                // A track with a pill filling it from the bottom.
                source(null, 0.3);
                roundedRect(cr, bar.x, top, bar.width, capH, bar.width / 2);
                cr.fill();
                if (value > 0.005) {
                    const fh = bar.width + value * (capH - bar.width);
                    source(color);
                    roundedRect(cr, bar.x, top + capH - fh, bar.width, fh, bar.width / 2);
                    cr.fill();
                }
                continue;
            }
            // An outlined capsule with a pill inside.
            const {line, inset} = CAPSULE;
            source(null);
            cr.setLineWidth(line);
            roundedRect(cr, bar.x + line / 2, top + line / 2, bar.width - line, capH - line,
                (bar.width - line) / 2);
            cr.stroke();
            if (value > 0.005) {
                const iw = bar.width - 2 * inset;
                const ih = capH - 2 * inset;
                const fh = iw + value * (ih - iw);
                source(color);
                roundedRect(cr, bar.x + inset, top + inset + ih - fh, iw, fh, iw / 2);
                cr.fill();
            }
        }
        if (d.dot) {
            const last = bars.at(-1);
            source(d.dot);
            cr.arc((last ? last.x + last.width : 0) + GAP + DOT / 2, h / 2, DOT / 2, 0, 2 * Math.PI);
            cr.fill();
        }
    }

    // --- Gauge: an arc, a needle, the label under its pivot ---

    _gaugeLabel(d) {
        const size = d.labelSize ?? LETTER_SIZE;
        return this._text(`c${size}`, size, true, d.label);
    }

    _gaugeGeometry(d, w, h) {
        const labelH = this._hasIcon(d) ? this._iconSize(d)
            : this._gaugeLabel(d).get_pixel_extents()[0].height;
        // From the arc's top to the label's bottom, centered.
        const total = GAUGE.line / 2 + GAUGE.radius + GAUGE.dotHub + GAUGE.labelGap + labelH;
        return {cx: w / 2, cy: (h - total) / 2 + GAUGE.line / 2 + GAUGE.radius};
    }

    _drawGauge(cr, w, h, d, source) {
        const {radius: r, line, below, labelGap} = GAUGE;
        const value = clamp(d.value);
        const {cx, cy} = this._gaugeGeometry(d, w, h);
        const hub = d.dot ? GAUGE.dotHub : GAUGE.hub;

        // From a bit below the left, over the top, to a bit below the right.
        const start = Math.PI - below;
        const sweep = Math.PI + 2 * below;
        cr.setLineWidth(line);
        cr.setLineCap(1); // ROUND
        source(null, 0.3);
        cr.arc(cx, cy, r, start, start + sweep);
        cr.stroke();
        const angle = start + sweep * value;
        if (value > 0.005) {
            source(fillColor(value, d));
            cr.arc(cx, cy, r, start, angle);
            cr.stroke();
        }

        // The needle, its pivot (the dot, if any), and the label under it.
        source(null);
        cr.setLineWidth(1.6);
        cr.moveTo(cx, cy);
        cr.lineTo(cx + Math.cos(angle) * (r - 1), cy + Math.sin(angle) * (r - 1));
        cr.stroke();
        source(d.dot);
        cr.arc(cx, cy, hub, 0, 2 * Math.PI);
        cr.fill();
        if (!this._hasIcon(d)) {
            const label = this._gaugeLabel(d);
            const [ink] = label.get_pixel_extents();
            source(null);
            cr.moveTo(cx - ink.width / 2 - ink.x, cy + GAUGE.dotHub + labelGap - ink.y);
            PangoCairo.show_layout(cr, label);
        }
    }

    // --- Value: "CPU" over "7% 40°" ---

    _valueParts(d) {
        const widths = d.parts.map((p, i) => Math.max(...[p.template, p.text].map(t =>
            this._extents(`v${i}`, VALUE_SIZE, true, t)[0].width)));
        const space = this._digit(VALUE_SIZE).width * 0.6;
        // The label is centered over the values; the dot hangs to the left
        // of the first one.
        const mainW = widths.reduce((a, b) => a + b, 0) + space * (widths.length - 1);
        const labelW = this._hasIcon(d) ? this._iconSize(d)
            : this._extents('c', CAPTION_SIZE, true, d.label)[0].width;
        const dotW = d.dot ? DOT + space : 0;
        const width = dotW + Math.max(mainW, labelW) + 1;
        return {widths, space, mainW, dotW, width};
    }

    _valueGeometry(d, w, h) {
        const {dotW} = this._valueParts(d);
        const labelH = this._hasIcon(d) ? this._iconSize(d)
            : d.label ? this._digit(CAPTION_SIZE).height : 0;
        const gap = labelH ? (this._hasIcon(d) ? ICON_GAP : CAPTION_GAP) : 0;
        const digit = this._digit(VALUE_SIZE);
        const top = (h - (labelH + gap + digit.height)) / 2;
        return {top, lineTop: top + labelH + gap, center: dotW + (w - dotW) / 2};
    }

    _drawValue(cr, w, h, d, source) {
        const {widths, space, mainW} = this._valueParts(d);
        const {top, lineTop, center} = this._valueGeometry(d, w, h);
        const digit = this._digit(VALUE_SIZE);
        if (d.label && !this._hasIcon(d)) {
            const captionDigit = this._digit(CAPTION_SIZE);
            const caption = this._text('c', CAPTION_SIZE, true, d.label);
            source(null, 0.85);
            this._show(cr, caption, center - caption.get_pixel_extents()[0].width / 2, top, captionDigit);
        }
        let x = center - mainW / 2;
        d.parts.forEach((part, i) => {
            const layout = this._text(`v${i}`, VALUE_SIZE, true, part.text);
            const textW = layout.get_pixel_extents()[0].width;
            // The first value ends at its slot's right edge, later ones
            // start at theirs (steady while they change); centered, each
            // sits in the middle of its slot.
            let tx;
            if (d.align === 'center')
                tx = x + (widths[i] - textW) / 2;
            else
                tx = i === 0 ? x + widths[i] - textW : x;
            if (i === 0 && d.dot) {
                source(d.dot);
                cr.arc(tx - space - DOT / 2, lineTop + digit.height / 2, DOT / 2, 0, 2 * Math.PI);
                cr.fill();
            }
            source(part.color);
            this._show(cr, layout, tx, lineTop, digit);
            x += widths[i] + space;
        });
    }

    // --- Lines: "↑66Kb" over "↓754Kb" ---

    _prefixWidth(d) {
        return Math.max(0, ...d.lines.map((l, i) =>
            this._extents(`p${i}`, LINES_SIZE, true, l.prefix)[0].width)) + (d.prefixGap ?? 1);
    }

    _drawLines(cr, w, h, d, source) {
        const digit = this._digit(LINES_SIZE);
        const n = d.lines.length;
        const total = digit.height * n + LINE_GAP * Math.max(0, n - 1);
        const top = (h - total) / 2;
        const textX = this._prefixWidth(d);
        source(null);
        d.lines.forEach(({prefix, text}, i) => {
            const y = top + i * (digit.height + LINE_GAP);
            const p = this._text(`p${i}`, LINES_SIZE, true, prefix);
            // Prefixes centered in their column.
            const pw = p.get_pixel_extents()[0].width;
            this._show(cr, p, (textX - (d.prefixGap ?? 1) - pw) / 2, y, digit);
            this._show(cr, this._text(`r${i}`, LINES_SIZE, true, text), textX, y, digit);
        });
    }

    // --- Ring: fills clockwise from the top ---

    _drawRing(cr, w, h, d, source) {
        const {line, dot} = RING[d.ringSize];
        const cx = w / 2, cy = h / 2;
        const start = -Math.PI / 2;
        let r = RING[d.ringSize].size / 2 - line / 2;
        cr.setLineWidth(line);
        cr.setLineCap(1); // ROUND
        for (const ring of d.rings) {
            source(null, 0.3);
            cr.newSubPath();
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
            if (ring.value > 0.005) {
                source(fillColor(ring.value, {...d, color: ring.color}));
                cr.newSubPath();
                if (ring.value >= 0.999)
                    cr.arc(cx, cy, r, 0, 2 * Math.PI);
                else
                    cr.arc(cx, cy, r, start, start + 2 * Math.PI * ring.value);
                cr.stroke();
            }
            r -= line + RING.gap;
        }
        // What's in the middle: a label (the icon is a child actor), and a
        // dot over it, as big as the room left allows.
        if (d.label && !this._hasIcon(d) && d.rings.length === 1) {
            const digit = this._digit(RING.labelSize);
            const label = this._text('ring', RING.labelSize, true, d.label);
            const [ink] = label.get_pixel_extents();
            source(null);
            this._show(cr, label, cx - ink.width / 2, cy - digit.height / 2, digit);
        }
        if (d.dot) {
            const room = r + line / 2 + RING.gap - 0.5;
            source(d.dot);
            cr.newSubPath();
            cr.arc(cx, cy, Math.max(1, Math.min(dot, room)), 0, 2 * Math.PI);
            cr.fill();
        }
    }

    // --- Nothing to show: a + in a circle ---

    _drawEmpty(cr, w, h, source) {
        const r = 7.5;
        const cx = w / 2, cy = h / 2;
        source(null);
        cr.setLineWidth(1.5);
        cr.arc(cx, cy, r, 0, 2 * Math.PI);
        cr.stroke();
        cr.setLineWidth(2);
        cr.setLineCap(1); // ROUND
        cr.moveTo(cx - 3.5, cy);
        cr.lineTo(cx + 3.5, cy);
        cr.moveTo(cx, cy - 3.5);
        cr.lineTo(cx, cy + 3.5);
        cr.stroke();
    }
});

/**
 * Meters side by side in the top bar, evenly spaced (or close together:
 * tight, for readings that belong together).
 *
 * @param {Clutter.Actor[]} [children]
 * @param {object} [params]
 * @param {boolean} [params.tight]
 * @returns {St.BoxLayout}
 */
export function createRow(children = [], {tight = false} = {}) {
    const row = new St.BoxLayout({
        style_class: tight ? 'turtle-meter-group' : 'turtle-meter-row',
        y_expand: true,
        y_align: Clutter.ActorAlign.FILL,
    });
    for (const child of children)
        row.add_child(child);
    return row;
}

// The thin bar of a MeterRow.
const MeterTrack = GObject.registerClass({
    GTypeName: 'TurtleMeterTrack',
}, class TurtleMeterTrack extends St.DrawingArea {
    constructor() {
        super({style_class: 'turtle-meter-track', x_expand: true});
        this._value = 0;
        this._color = null;
    }

    set(value, color) {
        this._value = clamp(value);
        this._color = color;
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const fg = fgOf(this);
        try {
            cr.setSourceRGBA(...fg.rgb, 0.15 * fg.alpha);
            roundedRect(cr, 0, 0, w, h, h / 2);
            cr.fill();
            if (this._value > 0.002) {
                cr.setSourceRGBA(...this._color ?? fg.rgb, this._color ? 1 : fg.alpha);
                roundedRect(cr, 0, 0, Math.max(h, this._value * w), h, h / 2);
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    }
});

/**
 * A menu row: icon, title and value text on top, a thin bar, a subtitle
 * under it. Its spec: title, icon, iconColor, value (0..1), text (the
 * percentage by default), subtitle, color, levels, colors, model.
 */
export const MeterRow = GObject.registerClass({
    GTypeName: 'TurtleMeterRow',
}, class TurtleMeterRow extends St.BoxLayout {
    constructor(spec = {}, {guard = identity, resolveIcon = toGicon} = {}) {
        super({
            style_class: 'turtle-meter-menu-row',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._spec = {...spec};
        this._guard = guard;
        this._resolveIcon = resolveIcon;
        this._iconKey = null;

        const header = new St.BoxLayout({style_class: 'turtle-meter-menu-header', x_expand: true});
        this._icon = new St.Icon({style_class: 'turtle-meter-menu-icon', visible: false,
            y_align: Clutter.ActorAlign.CENTER});
        this._title = new St.Label({style_class: 'turtle-meter-menu-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        this._value = new St.Label({style_class: 'turtle-meter-menu-value',
            y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._icon);
        header.add_child(this._title);
        header.add_child(this._value);
        this._track = new MeterTrack();
        this._subtitle = new St.Label({style_class: 'turtle-meter-menu-subtitle', visible: false});
        this.add_child(header);
        this.add_child(this._track);
        this.add_child(this._subtitle);
        this.update();
    }

    /** @returns {object} the spec (a copy) */
    get spec() {
        return {...this._spec};
    }

    /** @param {object} [patch] - merged into the spec */
    update(patch = null) {
        if (patch && typeof patch === 'object')
            Object.assign(this._spec, patch);
        const d = currentData(this._spec, this._guard);
        const value = Number.isFinite(d.value) ? d.value : null;
        this._title.text = String(d.title ?? '');
        const text = d.text ?? (value === null ? '' : `${Math.round(clamp(value) * 100)}%`);
        this._value.text = String(text);
        this._subtitle.text = String(d.subtitle ?? '');
        this._subtitle.visible = !!d.subtitle;
        this._track.set(value ?? 0, fillColor(clamp(value), d));
        if (d.icon) {
            const key = d.icon instanceof Gio.Icon ? d.icon : String(d.icon);
            if (key !== this._iconKey) {
                this._iconKey = key;
                try {
                    this._icon.gicon = d.icon instanceof Gio.Icon ? d.icon : this._resolveIcon(d.icon);
                } catch (e) {
                    console.log(`turtle-meters: ${e.message}`);
                }
            }
            this._icon.style = cssColor(resolveColor(d.iconColor));
        }
        this._icon.visible = !!d.icon;
        this.accessible_name = [d.title, text, d.subtitle].filter(Boolean).join(', ');
    }
});

/**
 * A row of mini bars (per-core usage), as wide as it can be. Its spec:
 * values (fractions), color, levels, colors, height (32 by default),
 * model.
 */
export const MeterGraph = GObject.registerClass({
    GTypeName: 'TurtleMeterGraph',
}, class TurtleMeterGraph extends St.DrawingArea {
    constructor(spec = {}, {guard = identity} = {}) {
        super({style_class: 'turtle-meter-graph', x_expand: true, height: spec.height ?? 32});
        this._spec = {...spec};
        this._guard = guard;
    }

    /** @param {object} [patch] - merged into the spec */
    update(patch = null) {
        if (patch && typeof patch === 'object') {
            Object.assign(this._spec, patch);
            if (patch.height)
                this.height = patch.height;
        }
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const fg = fgOf(this);
        const d = currentData(this._spec, this._guard);
        const values = Array.isArray(d.values) ? d.values : [];
        try {
            const n = Math.max(1, values.length);
            const gap = n > 24 ? 1 : 2;
            const bw = Math.max(2, (w - gap * (n - 1)) / n);
            values.forEach((v, i) => {
                const x = i * (bw + gap);
                cr.setSourceRGBA(...fg.rgb, 0.15 * fg.alpha);
                roundedRect(cr, x, 0, bw, h, Math.min(3, bw / 2));
                cr.fill();
                const fh = clamp(v) * h;
                if (fh > 0.5) {
                    const color = fillColor(clamp(v), d);
                    cr.setSourceRGBA(...color ?? fg.rgb, color ? 1 : fg.alpha);
                    roundedRect(cr, x, h - fh, bw, fh, Math.min(3, bw / 2));
                    cr.fill();
                }
            });
        } finally {
            cr.$dispose();
        }
    }
});
