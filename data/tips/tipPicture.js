// turtle-shell: plays a Tips picture (pictures/*.svg, drawn by
// make-pictures.py) in a GTK app.
//
//   const picture = new TipPicture({picture: 'window-picker'});
//   picture.play();       // from where it is
//   picture.play(1);      // from the second step
//   picture.showStill();  // stop, on its most telling moment (how it starts)
//   picture.connect('notify::step', ...)   // -1 before the first step
//
// Gtk.Svg does the drawing. What it needs from us:
//  - Colors. The files only have class names, and a stylesheet counts only
//    when it is set before loading. So a new accent color, light or dark
//    loads the picture again.
//  - A place to start. Gtk.Svg can't jump to a time, but an animation with
//    begin="-2s" starts two seconds in. So playing, jumping to a step and
//    changing colors halfway are all the same thing: load it again from there.
//    (A picture is about 6 KB, so that takes no time.)
//  - A frame clock, also to show a still: without one it draws the start.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

const FOLDER = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('pictures');

// The theme's colors that pictures are painted with (libadwaita's names).
const THEME_COLORS = {
    ink: '--view-fg-color',
    surface: '--view-bg-color',
    accent: '--accent-bg-color',
    onAccent: '--accent-fg-color',
};

const readText = file => new TextDecoder().decode(file.load_contents(null)[1]);

let pictureTimes = null;

/** @returns {object} every picture's {length, still, steps}, in seconds */
export function getPictures() {
    pictureTimes ??= JSON.parse(readText(FOLDER.get_child('pictures.json')));
    return pictureTimes;
}

function installCss() {
    if (installCss.done)
        return;
    installCss.done = true;
    const provider = new Gtk.CssProvider();
    provider.load_from_string(Object.entries(THEME_COLORS)
        .map(([name, variable]) => `tip-color.${name} { color: var(${variable}); }`).join('\n'));
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

// GTK can't read a CSS variable from code. This empty widget takes one as its
// text color, and says when it changes. (Never set visible to false: GTK
// doesn't tell hidden widgets about new colors.)
const ThemeColor = GObject.registerClass({
    CssName: 'tip-color',
    Signals: {'changed': {}},
}, class ThemeColor extends Gtk.Widget {
    vfunc_css_changed(change) {
        super.vfunc_css_changed(change);
        this.emit('changed');
    }
});

// `share` of color b over color a, as [red, green, blue] (0..1).
const mix = (a, b, share) => a.map((v, i) => v + (b[i] - v) * share);
const rgb = color => [color.red, color.green, color.blue];
const css = color => `rgb(${color.map(v => Math.round(v * 255)).join(',')})`;

/**
 * @param {object} colors - Gdk.RGBA for each of THEME_COLORS
 * @returns {string} the CSS for make-pictures.py's color classes
 */
function stylesheet(colors) {
    const surface = rgb(colors.surface);
    // (a little softer than text: pure white outlines glare on dark)
    const inkColor = mix(surface, rgb(colors.ink), Math.min(colors.ink.alpha, 0.88));
    const [ink, soft] = [inkColor, mix(surface, inkColor, 0.26)].map(css);
    const [paper, accent, onAccent] = [surface, rgb(colors.accent), rgb(colors.onAccent)].map(css);
    return `
        .canvas, .surface { fill: ${paper}; }
        .box { fill: ${paper}; stroke: ${ink}; }
        .line { fill: none; stroke: ${ink}; }
        .ink, .text, .pointer { fill: ${ink}; }
        .soft { fill: ${soft}; }
        .hot { fill: ${accent}; }
        .hot-line { fill: none; stroke: ${accent}; }
        .on-hot { fill: ${onAccent}; }
        .on-hot-line { fill: none; stroke: ${onAccent}; }
        .off { fill: rgb(17,17,19); }
        .pointer-edge { fill: ${ink}; stroke: ${paper}; }`;
}

// As wide as there is room, and always 16:9. (A Gtk.Picture that may shrink
// says it needs no height at all, so it can't keep its shape by itself.)
const WideLayout = GObject.registerClass(class WideLayout extends Gtk.LayoutManager {
    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(_widget, orientation, forSize) {
        if (orientation === Gtk.Orientation.HORIZONTAL)
            return [160, 320, -1, -1];
        const height = Math.round((forSize < 0 ? 320 : forSize) * 9 / 16);
        return [height, height, -1, -1];
    }

    vfunc_allocate(widget, width, height, _baseline) {
        for (const child of widget)
            child.size_allocate(new Gdk.Rectangle({width, height}), -1);
    }
});

export const TipPicture = GObject.registerClass({
    Properties: {
        'picture': GObject.ParamSpec.string('picture', null, null,
            GObject.ParamFlags.READWRITE | GObject.ParamFlags.CONSTRUCT_ONLY, null),
        // Whether it plays. (It rests by itself while it isn't on screen.)
        'playing': GObject.ParamSpec.boolean('playing', null, null,
            GObject.ParamFlags.READABLE, false),
        // The step being shown, from 0, or -1.
        'step': GObject.ParamSpec.int('step', null, null,
            GObject.ParamFlags.READABLE, -1, 100, -1),
    },
}, class TipPicture extends Gtk.Box {
    constructor(params) {
        super({layout_manager: new WideLayout(), ...params});
        installCss();

        const times = getPictures()[this.picture];
        if (!times)
            throw new Error(`No Tips picture named ${this.picture}`);
        this._length = times.length;
        this._steps = times.steps;
        this._svgText = readText(FOLDER.get_child(`${this.picture}.svg`));
        this._still = times.still;
        this._position = this._still;
        this._playing = false;
        this._step = this._stepAt(this._position);

        this._view = new Gtk.Picture({can_shrink: true});
        this.append(this._view);
        this._colors = {};
        for (const name in THEME_COLORS) {
            const color = new ThemeColor({css_classes: [name], can_target: false});
            color.connect('changed', () => this._queueRepaint());
            this._colors[name] = color;
            this.append(color);
        }
    }

    get playing() {
        return this._playing;
    }

    get step() {
        return this._step;
    }

    /** @returns {number} where the picture is, in seconds */
    get position() {
        if (this._startedAt === undefined)
            return this._position;
        const passed = (this.get_frame_clock().get_frame_time() - this._startedAt) / GLib.USEC_PER_SEC;
        return (this._position + passed) % this._length;
    }

    /** @param {number|null} step - where to start, or null to go on from here */
    play(step = null) {
        this._rest();
        if (step !== null)
            this._position = this._steps[step];
        this._setPlaying(true);
        this._start();
    }

    /** Stops where it is. */
    pause() {
        this._rest();
        this._setPlaying(false);
    }

    /** Stops, on the most telling moment. */
    showStill() {
        if (!this._playing && this._position === this._still)
            return;
        this._rest();
        this._position = this._still;
        this._setPlaying(false);
        this._start();
    }

    _setPlaying(playing) {
        if (this._playing === playing)
            return;
        this._playing = playing;
        this.notify('playing');
    }

    _stepAt(position) {
        return this._steps.findLastIndex(start => position >= start);
    }

    _updateStep() {
        const step = this._stepAt(this.position);
        if (this._step === step)
            return;
        this._step = step;
        this.notify('step');
    }

    _currentStylesheet() {
        return stylesheet(Object.fromEntries(Object.entries(this._colors)
            .map(([name, widget]) => [name, widget.get_color()])));
    }

    // Loads the picture at its position, and moves if it should.
    _start() {
        this._updateStep();
        if (!this.get_realized())
            return;
        this._stylesheet = this._currentStylesheet();

        const encoder = new TextEncoder();
        const svg = new Gtk.Svg();
        svg.connect('error', (_svg, error) =>
            console.warn(`Tips picture ${this.picture}: ${error.message}`));
        svg.set_stylesheet(new GLib.Bytes(encoder.encode(this._stylesheet)));
        svg.load_from_bytes(new GLib.Bytes(encoder.encode(
            this._svgText.replaceAll('begin="0s"', `begin="-${this._position.toFixed(3)}s"`))));
        svg.set_frame_clock(this.get_frame_clock());
        this._svg = svg;
        this._view.paintable = svg;

        if (this._playing && this.get_mapped()) {
            this._startedAt = this.get_frame_clock().get_frame_time();
            svg.play();
            this._tickId = this.add_tick_callback(() => {
                this._updateStep();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    // Stops moving and remembers where, whether or not it goes on later.
    _rest() {
        if (this._startedAt === undefined)
            return;
        this._position = this.position;
        this._startedAt = undefined;
        this._svg.pause();
        this.remove_tick_callback(this._tickId);
    }

    // The four colors change one after the other, so wait for all of them.
    _queueRepaint() {
        if (!this.get_realized() || this._repaintId)
            return;
        this._repaintId = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._repaintId = 0;
            if (this._currentStylesheet() !== this._stylesheet) {
                this._rest();
                this._start();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_realize() {
        super.vfunc_realize();
        if (!this._playing) // (or else it starts when mapped)
            this._start();
    }

    vfunc_unrealize() {
        this._rest();
        if (this._repaintId)
            GLib.source_remove(this._repaintId);
        this._repaintId = 0;
        super.vfunc_unrealize();
    }

    vfunc_map() {
        super.vfunc_map();
        if (this._playing)
            this._start();
    }

    vfunc_unmap() {
        this._rest();
        super.vfunc_unmap();
    }
});
