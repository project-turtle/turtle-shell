// turtle-shell: blur behind the shell's own surfaces, like the Blur my Shell
// extension (https://github.com/aunetx/blur-my-shell). Never behind app
// windows.
//
//  - Dock, menus and popovers (quick settings, the calendar, app, dock and
//    folder menus, the window picker, app indicator menus), notification
//    banners, Spotlight, OSDs, switchers, dialogs, dock labels, the window
//    drop strip and folder popups: whatever is behind them, live (windows
//    too). Shell.BlurEffect in BACKGROUND mode, which in this fork copies
//    only what the stage repaints each frame and rounds its corners
//    (src/shell-blur-effect.c).
//  - The overview: the wallpaper, blurred once (only the wallpaper is behind
//    it), under the workspaces.
//
// Each surface belongs to a group (dock, overview, popups = everything else)
// whose blur, background color and opacity (and for the dock, border and
// shadow) come from org.gnome.shell.turtle.blur. The colors, borders and
// shadows are a stylesheet written from the settings: custom stylesheets
// override the theme (St counts them as extension stylesheets).
//
// Surfaces register themselves with track(). Shadows of blurred surfaces are
// drawn outside their shape only (HollowShadowEffect): an St box-shadow is
// also drawn inside it, darkening a translucent surface's blur.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from '../background.js';
import * as Main from '../main.js';
import * as Signals from '../../misc/signals.js';

const SCHEMA = 'org.gnome.shell.turtle.blur';

const BLUR_EFFECT = 'turtle-blur';
const SHADOW_EFFECT = 'turtle-blur-shadow';

// How far the overview's wallpaper reaches past each monitor edge (px).
const OVERVIEW_BLEED = 2;

/** The settings group of a surface. */
export const Group = {
    DOCK: 'dock',
    OVERVIEW: 'overview',
    POPUPS: 'popups',
};

let manager = null;

/**
 * @returns {boolean} whether this session mode blurs (TURTLE_BLUR=1 turns it
 *   on in other modes, for tests)
 */
export function isEnabled() {
    return !!Main.sessionMode.blur || GLib.getenv('TURTLE_BLUR') === '1';
}

/** @returns {boolean} whether the settings schema is installed */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
}

/** @returns {BlurManager|null} the manager, if blur is on */
export function getManager() {
    return manager;
}

/**
 * Starts blurring (once the overview exists, before the surfaces that
 * register themselves at startup, e.g. the dock).
 *
 * @returns {BlurManager}
 */
export function enable() {
    manager ??= new BlurManager();
    return manager;
}

/**
 * Blurs what is behind a surface of the shell and gives it the background
 * of its group. Does nothing while blur is off; safe to call again for the
 * same actor (e.g. each time a popover opens; a shadow given again replaces
 * the one it has).
 *
 * @param {Clutter.Actor} actor - the actor painting the surface's background
 * @param {string} group - a Group
 * @param {object} [params]
 * @param {number} [params.cornerRadius] - else the actor's border radius
 * @param {object} [params.shadow] - a shadow drawn outside the surface, in
 *   logical pixels: {x, y, blur, spread, color: [r, g, b, a] (0-1)}, or
 *   'dock' (from the settings)
 */
export function track(actor, group, params = {}) {
    if (manager && actor)
        manager.track(actor, group, params);
}

/**
 * @param {string} string - a CSS color
 * @returns {Cogl.Color}
 */
function parseColor(string) {
    const [ok, color] = Cogl.Color.from_string(string);
    return ok ? color : new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 255});
}

/**
 * @param {Cogl.Color} color
 * @param {number} opacity - 0 to 1
 * @returns {string} CSS
 */
function cssColor(color, opacity) {
    const alpha = Math.clamp(opacity, 0, 1).toFixed(3);
    return `rgba(${color.red}, ${color.green}, ${color.blue}, ${alpha})`;
}

/**
 * @param {Cogl.Color} color
 * @param {number} amount - 0 to 1, how far towards white
 * @returns {Cogl.Color}
 */
function lighten(color, amount) {
    const mix = c => Math.round(c + (255 - c) * amount);
    return new Cogl.Color({
        red: mix(color.red),
        green: mix(color.green),
        blue: mix(color.blue),
        alpha: color.alpha,
    });
}

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

class BlurManager extends Signals.EventEmitter {
    constructor() {
        super();

        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._surfaces = new Map(); // actor -> Surface
        this._syncId = 0;

        const dir = GLib.get_user_runtime_dir() || GLib.get_tmp_dir();
        this._stylesheet = Gio.File.new_for_path(
            GLib.build_filenamev([dir, `turtle-shell-blur-${new Gio.Credentials().get_unix_pid()}.css`]));

        this._settings.connectObject('changed', () => this._queueSync(), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'notify::scale-factor', () => this._queueSync(), this);

        this._overview = new OverviewBackground(this);
        this._writeStylesheet();
    }

    /**
     * @param {string} group - a Group
     * @returns {object} its settings
     */
    style(group) {
        const s = this._settings;
        const style = {
            blur: s.get_boolean(`${group}-blur`),
            radius: s.get_int(`${group}-blur-radius`),
            color: parseColor(s.get_string(`${group}-background-color`)),
            opacity: s.get_double(`${group}-background-opacity`),
        };
        if (group === Group.DOCK) {
            Object.assign(style, {
                border: s.get_boolean('dock-border'),
                borderColor: parseColor(s.get_string('dock-border-color')),
                borderOpacity: s.get_double('dock-border-opacity'),
                borderWidth: s.get_int('dock-border-width'),
                shadow: s.get_boolean('dock-shadow'),
                shadowOpacity: s.get_double('dock-shadow-opacity'),
                shadowSize: s.get_int('dock-shadow-size'),
            });
        }
        return style;
    }

    /**
     * @param {string} group - a Group
     * @returns {string} the background of its surfaces, as a CSS color
     */
    backgroundCss(group) {
        const {color, opacity} = this.style(group);
        return cssColor(color, opacity);
    }

    track(actor, group, params) {
        const surface = this._surfaces.get(actor);
        if (surface) {
            if (params.shadow !== undefined)
                surface.setShadow(params.shadow);
            return;
        }
        this._surfaces.set(actor, new Surface(this, actor, group, params));
        actor.connectObject('destroy', () => this._surfaces.delete(actor), this);
    }

    // Settings come in bursts (sliders): apply them once per frame.
    _queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._writeStylesheet();
            for (const surface of this._surfaces.values())
                surface.sync();
            this._overview.sync();
            this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    _css() {
        const popups = this.style(Group.POPUPS);
        const dock = this.style(Group.DOCK);
        const popupBg = cssColor(popups.color, popups.opacity);
        const popupHover = cssColor(lighten(popups.color, 0.08),
            Math.min(1, popups.opacity + 0.08));
        const border = dock.border
            ? `border: ${dock.borderWidth}px solid ${cssColor(dock.borderColor, dock.borderOpacity)};`
            : 'border-width: 0;';

        return `/* turtle-shell: generated by js/ui/turtle/blur.js */
.turtle-blur-popups { background-color: ${popupBg}; }
.turtle-blur-popups.message:hover,
.turtle-blur-popups.message:focus { background-color: ${popupHover}; }

/* Cards in a blurred popover: translucent, so the blur shows through. */
.turtle-blur-popups .message,
.turtle-blur-popups .events-button,
.turtle-blur-popups .world-clocks-button,
.turtle-blur-popups .weather-button {
  background-color: rgba(255, 255, 255, 0.06);
}
.turtle-blur-popups .message:hover,
.turtle-blur-popups .events-button:hover,
.turtle-blur-popups .world-clocks-button:hover,
.turtle-blur-popups .weather-button:hover {
  background-color: rgba(255, 255, 255, 0.1);
}

/* Shadows of blurred surfaces are drawn outside them (HollowShadowEffect). */
.turtle-blur-shadow { box-shadow: none; }
#dash .dash-background.turtle-blur-dock {
  background-color: ${cssColor(dock.color, dock.opacity)};
  ${border}
  box-shadow: none;
}
`;
    }

    _writeStylesheet() {
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        try {
            this._stylesheet.replace_contents(new TextEncoder().encode(this._css()),
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            // Reparsed only once unloaded.
            theme.unload_stylesheet(this._stylesheet);
            theme.load_stylesheet(this._stylesheet);
        } catch (e) {
            logError(e, 'turtle-blur: failed to load the stylesheet');
        }
    }
}

// A surface of the shell with the blur behind it.
class Surface {
    constructor(blurManager, actor, group, params) {
        this._manager = blurManager;
        this.actor = actor;
        this.group = group;
        this._cornerRadius = params.cornerRadius ?? null;
        this._shadowParams = null;
        this._shadow = null;

        if (actor instanceof St.Widget) {
            actor.add_style_class_name(`turtle-blur-${group}`);
            actor.connectObject('style-changed', () => this._syncCorners(), this);
        }

        this._effect = new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND});
        actor.add_effect_with_name(BLUR_EFFECT, this._effect);

        actor.connectObject('notify::mapped', () => {
            if (actor.mapped && this._effect.enabled)
                unredirectAncestors(actor);
        }, this);

        if (params.shadow)
            this.setShadow(params.shadow);
        else
            this.sync();
    }

    setShadow(params) {
        this._shadowParams = params;
        if (params && !this._shadow) {
            // Painted before the blur (effects paint in the order they were
            // added): outside the surface, so not blurred.
            this._shadow = new HollowShadowEffect();
            if (this.actor instanceof St.Widget)
                this.actor.add_style_class_name('turtle-blur-shadow');
            this.actor.remove_effect(this._effect);
            this.actor.add_effect_with_name(SHADOW_EFFECT, this._shadow);
            this.actor.add_effect_with_name(BLUR_EFFECT, this._effect);
        }
        this.sync();
    }

    sync() {
        const style = this._manager.style(this.group);
        this._effect.radius = Math.round(style.radius * scaleFactor());
        this._effect.enabled = style.blur && style.radius > 0;
        if (this._effect.enabled && this.actor.mapped)
            unredirectAncestors(this.actor);
        this._syncCorners();
        this._syncShadow(style);
    }

    _syncCorners() {
        let radius = this._cornerRadius;
        if (radius === null) {
            const node = this.actor instanceof St.Widget
                ? this.actor.peek_theme_node() : null;
            radius = node?.get_border_radius(St.Corner.TOPLEFT) ?? 0;
        } else {
            radius *= scaleFactor();
        }
        this._effect.corner_radius = radius;
        this._shadow?.set({radius});
    }

    _syncShadow(style) {
        if (!this._shadow)
            return;
        let params = this._shadowParams ?? {x: 0, y: 0, blur: 0, color: [0, 0, 0, 0]};
        if (params === 'dock') {
            params = {
                x: 0,
                y: Math.round(style.shadowSize / 4),
                blur: style.shadowSize,
                spread: 0,
                color: [0, 0, 0, style.shadow ? style.shadowOpacity : 0],
            };
        }
        const scale = scaleFactor();
        this._shadow.set({
            x: params.x * scale,
            y: params.y * scale,
            blur: params.blur * scale,
            spread: (params.spread ?? 0) * scale,
            color: params.color,
        });
    }
}

// An actor painted offscreen all the time (offscreen redirect ALWAYS, e.g.
// popovers and the dash) keeps its last offscreen while only what is behind
// it changes, so its blur would stand still. Offscreen only while fading
// looks the same.
function unredirectAncestors(actor) {
    for (let a = actor; a; a = a.get_parent()) {
        if (a.offscreen_redirect & Clutter.OffscreenRedirect.ALWAYS)
            a.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
    }
}

const SHADOW_DECLARATIONS = `
uniform vec4 turtle_shape;
uniform vec2 turtle_offset;
uniform float turtle_radius;
uniform float turtle_blur;
uniform float turtle_spread;
uniform vec4 turtle_color;

float turtle_rounded_box (vec2 p, vec2 half_size, float r)
{
  r = clamp (r, 0.0, min (half_size.x, half_size.y));
  vec2 q = abs (p) - half_size + vec2 (r);
  return length (max (q, 0.0)) + min (max (q.x, q.y), 0.0) - r;
}
`;

// Texture coordinates are the actor's coordinates.
const SHADOW_SOURCE = `
vec2 p = cogl_tex_coord_in[0].st;
vec2 half_size = turtle_shape.zw * 0.5;
vec2 center = turtle_shape.xy + half_size;
float outside = clamp (turtle_rounded_box (p - center, half_size, turtle_radius) + 0.5, 0.0, 1.0);
float blur = max (turtle_blur, 0.5);
float d = turtle_rounded_box (p - center - turtle_offset,
                              half_size + vec2 (turtle_spread),
                              turtle_radius + turtle_spread);
cogl_color_out = turtle_color * ((1.0 - smoothstep (-blur, blur, d)) * outside);
`;

let shadowPipeline = null;

/**
 * Paints a rounded box shadow around its actor, outside it only, before the
 * actor (and its other effects). Computed per pixel from the actor's shape
 * at any size.
 */
const HollowShadowEffect = GObject.registerClass(
class HollowShadowEffect extends Clutter.Effect {
    _init() {
        super._init();
        this._params = {x: 0, y: 0, blur: 0, spread: 0, radius: 0, color: [0, 0, 0, 0]};
        this._pipeline = null;
        this._box = new Clutter.ActorBox();
    }

    set(params) {
        Object.assign(this._params, params);
        this.queue_repaint();
    }

    // How far the shadow reaches outside the actor.
    _extents() {
        const {x, y, blur, spread, color} = this._params;
        const [width, height] = this.get_actor().get_size();
        if (color[3] <= 0 || width <= 0 || height <= 0)
            return null;
        const reach = blur + spread + 1;
        return {
            x1: Math.min(0, x - reach),
            y1: Math.min(0, y - reach),
            x2: Math.max(width, width + x + reach),
            y2: Math.max(height, height + y + reach),
            width,
            height,
        };
    }

    vfunc_modify_paint_volume(volume) {
        const extents = this._extents();
        if (extents) {
            const {x1, y1, x2, y2} = extents;
            volume.union_box(new Clutter.ActorBox({x1, y1, x2, y2}));
        }
        return true;
    }

    _ensurePipeline(paintContext) {
        if (this._pipeline)
            return;
        if (!shadowPipeline) {
            const context = paintContext.get_framebuffer().get_context();
            shadowPipeline = Cogl.Pipeline.new(context);
            shadowPipeline.set_layer_null_texture(0);
            // Unused by the snippet, but translucent: else cogl takes the
            // pipeline for opaque and draws it without blending.
            shadowPipeline.set_color(new Cogl.Color({red: 255, green: 255, blue: 255, alpha: 128}));
            shadowPipeline.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
                SHADOW_DECLARATIONS, SHADOW_SOURCE));
        }
        this._pipeline = shadowPipeline.copy();
        this._uniforms = {};
        for (const name of ['shape', 'offset', 'radius', 'blur', 'spread', 'color'])
            this._uniforms[name] = this._pipeline.get_uniform_location(`turtle_${name}`);
    }

    vfunc_paint_node(node, paintContext) {
        const actor = this.get_actor();
        const extents = this._extents();
        if (extents) {
            this._ensurePipeline(paintContext);
            const {x, y, blur, spread, radius, color} = this._params;
            const opacity = actor.get_paint_opacity() / 255 * color[3];
            const u = this._uniforms;
            const pipeline = this._pipeline;
            pipeline.set_uniform_float(u.shape, 4, 1, [0, 0, extents.width, extents.height]);
            pipeline.set_uniform_float(u.offset, 2, 1, [x, y]);
            pipeline.set_uniform_1f(u.radius, radius);
            pipeline.set_uniform_1f(u.blur, blur);
            pipeline.set_uniform_1f(u.spread, spread);
            pipeline.set_uniform_float(u.color, 4, 1,
                [color[0] * opacity, color[1] * opacity, color[2] * opacity, opacity]);

            const shadowNode = new Clutter.PipelineNode(pipeline);
            shadowNode.set_name('TurtleHollowShadow');
            node.add_child(shadowNode);
            const {x1, y1, x2, y2} = extents;
            this._box.init(x1, y1, x2, y2);
            shadowNode.add_texture_rectangle(this._box, x1, y1, x2, y2);
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});

// The overview's background: each monitor's wallpaper, blurred, under a
// tint (the workspaces' own wallpapers shrink in over it).
class OverviewBackground {
    constructor(blurManager) {
        this._manager = blurManager;
        this._monitors = []; // {widget, bgManager, effect, tint}
        Main.layoutManager.connectObject('monitors-changed',
            () => this._rebuild(), this);
        this._rebuild();
    }

    _rebuild() {
        for (const {widget, bgManager} of this._monitors) {
            bgManager.destroy();
            widget.destroy();
        }
        this._monitors = [];

        const {overviewGroup} = Main.layoutManager;
        Main.layoutManager.monitors.forEach((monitor, monitorIndex) => {
            const widget = new St.Widget({
                name: 'turtleOverviewBackground',
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
                clip_to_allocation: true,
                layout_manager: new Clutter.BinLayout(),
            });
            // The wallpaper reaches a little past the monitor's edges: a
            // background actor drawn where the stage is (no transform) draws
            // only the stage's redraw clip, and the blur would keep that
            // part only (MetaBackgroundContent's "untransformed" case, e.g.
            // on the monitor at 0,0 whenever only part of it is repainted).
            const holder = new St.Widget({x_expand: true, y_expand: true});
            const group = new Meta.BackgroundGroup({
                layout_manager: new Clutter.BinLayout(),
                x: -OVERVIEW_BLEED,
                y: -OVERVIEW_BLEED,
                width: monitor.width + 2 * OVERVIEW_BLEED,
                height: monitor.height + 2 * OVERVIEW_BLEED,
            });
            const effect = new Shell.BlurEffect({name: BLUR_EFFECT});
            group.add_effect(effect);
            holder.add_child(group);
            widget.add_child(holder);
            const bgManager = new Background.BackgroundManager({
                container: group,
                monitorIndex,
                controlPosition: false,
                useContentSize: false,
            });
            const tint = new St.Widget({x_expand: true, y_expand: true});
            widget.add_child(tint);
            overviewGroup.insert_child_at_index(widget, 0);
            this._monitors.push({widget, bgManager, effect, tint});
        });
        this.sync();
    }

    sync() {
        const style = this._manager.style(Group.OVERVIEW);
        const color = new Cogl.Color({
            red: style.color.red,
            green: style.color.green,
            blue: style.color.blue,
            alpha: Math.round(Math.clamp(style.opacity, 0, 1) * 255),
        });
        for (const {effect, tint} of this._monitors) {
            effect.radius = Math.round(style.radius * scaleFactor());
            effect.enabled = style.blur && style.radius > 0;
            tint.background_color = color;
        }
    }
}
