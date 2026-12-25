// turtle-shell: blur behind the shell's own surfaces, like the Blur my Shell
// extension (https://github.com/aunetx/blur-my-shell). Never behind app
// windows.
//
//  - Dock, menus and popovers (quick settings, the calendar, app, dock and
//    folder menus, the window picker, app indicator menus), notification
//    banners, Spotlight, OSDs, switchers, dialogs, dock labels, the window
//    drop strip, folder popups and the screenshot UI's panel: whatever is
//    behind them, live (windows too). Shell.BlurEffect in BACKGROUND mode,
//    which in this fork copies only what the stage repaints each frame and
//    rounds its corners (src/shell-blur-effect.c).
//  - The overview: the wallpaper, blurred once (only the wallpaper is behind
//    it), under the workspaces. The screenshot UI's window picker has the
//    same background (addWallpaper()).
//
// The dock and the popups look the same: their blur, background, border and
// shadow come from org.gnome.shell.turtle.blur (the dock-* keys). The
// overview's look is fixed (OVERVIEW_*). The colors and borders are a
// stylesheet written from the settings, with Blur my Shell's styles for the
// controls inside popups (blurPopupStyle.js): custom stylesheets override
// the theme (St counts them as extension stylesheets).
//
// Surfaces register themselves with track(). Their shadows are drawn outside
// their shape only (HollowShadowEffect): an St box-shadow is also drawn
// inside it, darkening a translucent surface's blur.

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

import {buildPopupCss} from './blurPopupStyle.js';
import * as DynamicColors from './dynamicColors.js';

const SCHEMA = 'org.gnome.shell.turtle.blur';
const TURTLE_SCHEMA = 'org.gnome.shell.turtle';

const BLUR_EFFECT = 'turtle-blur';
const SHADOW_EFFECT = 'turtle-blur-shadow';

// The overview's wallpaper: its blur radius (logical px), and the tint over
// it.
const OVERVIEW_BLUR_RADIUS = 60;
const OVERVIEW_TINT = new Cogl.Color({red: 0, green: 0, blue: 0, alpha: 153}); // 60%
// How far the overview's wallpaper reaches past each monitor edge (px).
const OVERVIEW_BLEED = 2;

/** The kind of a surface (the dock's background has its own selectors). */
export const Group = {
    DOCK: 'dock',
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
 * Blurs what is behind a surface of the shell and gives it the background,
 * border and shadow from the settings. Does nothing while blur is off; safe
 * to call again for the same actor (e.g. each time a popover opens).
 *
 * @param {Clutter.Actor} actor - the actor painting the surface's background
 * @param {string} group - a Group
 * @param {object} [params]
 * @param {number} [params.cornerRadius] - else the actor's border radius
 * @param {Clutter.Actor} [params.shadowActor] - draws the shadow instead of
 *   the actor (an actor of the same size and place, behind it)
 */
export function track(actor, group, params = {}) {
    if (manager && actor)
        manager.track(actor, group, params);
}

/**
 * Gives a tracked surface an arrow pointing down from its bottom edge: the
 * blur and the shadow follow the box and the arrow as one shape. The arrow is
 * inside the actor, so the box ends that much above the actor's bottom. The
 * actor draws the background and border of that shape itself. Does nothing
 * while blur is off.
 *
 * @param {Clutter.Actor} actor - a tracked surface
 * @param {number} x - the arrow's middle, in the actor's coordinates
 * @param {number} width
 * @param {number} height
 */
export function setArrow(actor, x, width, height) {
    manager?.setArrow(actor, x, width, height);
}

/**
 * Puts a monitor's wallpaper, blurred and tinted like the overview's, at the
 * back of a container covering that monitor (e.g. the screenshot UI's window
 * picker), and gives the container the turtle-blur-wallpaper style class
 * (no background of its own). Does nothing while blur is off.
 *
 * @param {Clutter.Actor} container - a BinLayout actor the size of the monitor
 * @param {number} monitorIndex
 * @returns {Clutter.Actor|null} the wallpaper
 */
export function addWallpaper(container, monitorIndex) {
    return manager?.addWallpaper(container, monitorIndex) ?? null;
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
 * @param {{r: number, g: number, b: number}} rgb
 * @param {number} amount - 0 (color) to 1 (rgb)
 * @returns {Cogl.Color} color with rgb mixed in (its alpha kept)
 */
function mixColor(color, rgb, amount) {
    const mix = (a, b) => Math.round(a + (b - a) * amount);
    return new Cogl.Color({
        red: mix(color.red, rgb.r),
        green: mix(color.green, rgb.g),
        blue: mix(color.blue, rgb.b),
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
        const turtleSchema = Gio.SettingsSchemaSource.get_default()?.lookup(TURTLE_SCHEMA, true);
        this._turtleSettings = turtleSchema?.has_key('transparent-ui')
            ? new Gio.Settings({schema_id: TURTLE_SCHEMA})
            : null;
        this._surfaces = new Map(); // actor -> Surface
        this._wallpapers = new Set(); // BlurredWallpaper (besides the overview's)
        this._syncId = 0;

        const dir = GLib.get_user_runtime_dir() || GLib.get_tmp_dir();
        this._stylesheet = Gio.File.new_for_path(
            GLib.build_filenamev([dir, `turtle-shell-blur-${new Gio.Credentials().get_unix_pid()}.css`]));

        this._settings.connectObject('changed', () => this._queueSync(), this);
        this._turtleSettings?.connectObject('changed::transparent-ui', () => this._queueSync(), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'notify::scale-factor', () => this._queueSync(), this);

        this._dynamicColors = DynamicColors.enable();
        this._dynamicColors?.connectObject('changed', () => this._queueSync(), this);

        this._overview = new OverviewBackground(this);
        this._writeStylesheet();
    }

    /** @returns {object} the look of the dock and the popups */
    style() {
        const s = this._settings;
        const transparent = this._turtleSettings?.get_boolean('transparent-ui') ?? true;
        const tint = this._dynamicColors?.getShellColors() ?? null;
        const manualBg = parseColor(s.get_string('dock-background-color'));
        const baseOverviewTint = tint?.overview ?? OVERVIEW_TINT;
        const overviewTint = transparent
            ? baseOverviewTint
            : new Cogl.Color({
                red: baseOverviewTint.red,
                green: baseOverviewTint.green,
                blue: baseOverviewTint.blue,
                alpha: 255,
            });
        return {
            transparent,
            blur: transparent && s.get_boolean('dock-blur'),
            overviewBlur: transparent,
            radius: s.get_int('dock-blur-radius'),
            color: tint?.dock ?? manualBg,
            popupColor: tint?.popup ?? manualBg,
            opacity: transparent ? s.get_double('dock-background-opacity') : 1.0,
            border: s.get_boolean('dock-border'),
            borderColor: tint?.border ?? parseColor(s.get_string('dock-border-color')),
            borderOpacity: s.get_double('dock-border-opacity'),
            borderWidth: s.get_int('dock-border-width'),
            shadow: s.get_boolean('dock-shadow'),
            shadowOpacity: s.get_double('dock-shadow-opacity'),
            shadowSize: s.get_int('dock-shadow-size'),
            overviewTint,
            controlRgb: tint?.controlRgb ?? null,
        };
    }

    /**
     * @returns {{background: string, border: string}} the background (a CSS
     *   color) and border (a CSS border, or 'none') of popup surfaces
     */
    surfaceCss() {
        const style = this.style();
        return {
            background: cssColor(style.popupColor, style.opacity),
            border: style.border
                ? `${style.borderWidth}px solid ${cssColor(style.borderColor, style.borderOpacity)}`
                : 'none',
        };
    }

    track(actor, group, params) {
        if (this._surfaces.has(actor))
            return;
        this._surfaces.set(actor, new Surface(this, actor, group, params));
        actor.connectObject('destroy', () => this._surfaces.delete(actor), this);
    }

    setArrow(actor, x, width, height) {
        this._surfaces.get(actor)?.setArrow(x, width, height);
    }

    addWallpaper(container, monitorIndex) {
        const wallpaper = new BlurredWallpaper(this, monitorIndex, 'turtleBlurredWallpaper');
        wallpaper.actor.set({x_expand: true, y_expand: true});
        this._wallpapers.add(wallpaper);
        wallpaper.actor.connect('destroy', () => this._wallpapers.delete(wallpaper));
        container.insert_child_at_index(wallpaper.actor, 0);
        container.add_style_class_name('turtle-blur-wallpaper');
        return wallpaper.actor;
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
            for (const wallpaper of this._wallpapers)
                wallpaper.sync();
            this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    _css() {
        const style = this.style();
        const {background: popupBackground, border} = this.surfaceCss();
        const dockBackground = cssColor(style.color, style.opacity);
        const borderCss = border === 'none' ? 'border-width: 0;' : `border: ${border};`;
        const controlRgb = style.controlRgb ?? {r: 255, g: 255, b: 255};

        return `/* turtle-shell: generated by js/ui/turtle/blur.js */
${buildPopupCss(style.controlRgb)}
/* The dock and the popups. Their shadows are drawn outside them
   (HollowShadowEffect). */
.turtle-blur-popups {
  background: ${popupBackground} !important;
  ${borderCss}
  box-shadow: none;
}
/* The dock's labels draw these themselves, with their arrow (dockLabel.js). */
.turtle-dock-label.turtle-blur-popups {
  background: transparent !important;
  border-color: transparent;
  -arrow-background-color: ${popupBackground};
  -arrow-border-color: ${cssColor(style.borderColor, style.borderOpacity)};
}
/* Over a blurred wallpaper (addWallpaper()). */
.turtle-blur-wallpaper {
  background-color: transparent !important;
}
/* Floating over windows and wallpaper, without a blur of their own: the
   close buttons (window previews in the overview, the window picker, the
   screenshot UI) and tooltips (window titles in the overview, the screenshot
   UI, Spotlight). The popups' background; a hovered or pressed close button
   mixes in the popup controls' color, like a translucent control over it. */
.window-close,
.screenshot-ui-close-button,
.window-caption,
.screenshot-ui-tooltip,
.turtle-spotlight-tooltip {
  background-color: ${popupBackground} !important;
}
.window-caption,
.screenshot-ui-tooltip,
.turtle-spotlight-tooltip {
  ${borderCss}
}
.window-close:hover,
.screenshot-ui-close-button:hover {
  background-color: ${cssColor(mixColor(style.popupColor, controlRgb, 0.15), style.opacity)} !important;
}
.window-close:active,
.screenshot-ui-close-button:active {
  background-color: ${cssColor(mixColor(style.popupColor, controlRgb, 0.3), style.opacity)} !important;
}
#dash .dash-background.turtle-blur-dock {
  background: ${dockBackground} !important;
  ${borderCss}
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

        if (actor instanceof St.Widget) {
            actor.add_style_class_name(`turtle-blur-${group}`);
            actor.connectObject('style-changed', () => this._syncCorners(), this);
        }

        // The shadow first: effects paint in the order they were added, so it
        // is painted before the blur (outside the surface, so not blurred).
        this._shadow = new HollowShadowEffect();
        (params.shadowActor ?? actor).add_effect_with_name(SHADOW_EFFECT, this._shadow);
        this._effect = new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND});
        actor.add_effect_with_name(BLUR_EFFECT, this._effect);

        actor.connectObject('notify::mapped', () => {
            if (actor.mapped && this._effect.enabled)
                unredirectAncestors(actor);
        }, this);

        this.sync();
    }

    sync() {
        const style = this._manager.style();
        this._effect.radius = Math.round(style.radius * scaleFactor());
        this._effect.enabled = style.blur && style.radius > 0;
        if (this._effect.enabled && this.actor.mapped)
            unredirectAncestors(this.actor);
        this._syncCorners();
        this._syncShadow(style);
    }

    setArrow(x, width, height) {
        this._effect.set_arrow(x, width, height);
        this._shadow.set({arrow: [x, width, height]});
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
        this._shadow.set({radius});
    }

    _syncShadow(style) {
        const scale = scaleFactor();
        // Off, it paints nothing and adds nothing to the paint volume.
        this._shadow.enabled = Boolean(style.shadow && style.shadowOpacity > 0);
        this._shadow.set({
            x: 0,
            y: Math.round(style.shadowSize / 4) * scale,
            blur: style.shadowSize * scale,
            spread: 0,
            color: [0, 0, 0, style.shadow ? style.shadowOpacity : 0],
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
uniform vec3 turtle_arrow;

float turtle_rounded_box (vec2 p, vec2 half_size, float r)
{
  r = clamp (r, 0.0, min (half_size.x, half_size.y));
  vec2 q = abs (p) - half_size + vec2 (r);
  return length (max (q, 0.0)) + min (max (q.x, q.y), 0.0) - r;
}

// The box, with the arrow (if any) under it: p from the box's middle.
float turtle_distance (vec2 p, vec2 half_size, float r, float spread)
{
  float d = turtle_rounded_box (p, half_size + vec2 (spread), r + spread);
  if (turtle_arrow.z > 0.0)
    {
      vec2 q = vec2 (abs (p.x + half_size.x - turtle_arrow.x) - turtle_arrow.y * 0.5,
                     p.y - half_size.y);
      float edge = dot (q, normalize (vec2 (turtle_arrow.z, turtle_arrow.y * 0.5)));
      d = min (d, max (edge - spread, -q.y - 1.0));
    }
  return d;
}
`;

// Texture coordinates are the actor's coordinates.
const SHADOW_SOURCE = `
vec2 p = cogl_tex_coord_in[0].st;
vec2 half_size = vec2 (turtle_shape.z, turtle_shape.w - turtle_arrow.z) * 0.5;
vec2 center = turtle_shape.xy + half_size;
float outside = clamp (turtle_distance (p - center, half_size, turtle_radius, 0.0) + 0.5, 0.0, 1.0);
float blur = max (turtle_blur, 0.5);
float d = turtle_distance (p - center - turtle_offset, half_size, turtle_radius,
                           turtle_spread);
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
        this._params = {
            x: 0, y: 0, blur: 0, spread: 0, radius: 0,
            color: [0, 0, 0, 0],
            arrow: [0, 0, 0],
        };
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
        for (const name of ['shape', 'offset', 'radius', 'blur', 'spread', 'color', 'arrow'])
            this._uniforms[name] = this._pipeline.get_uniform_location(`turtle_${name}`);
    }

    vfunc_paint_node(node, paintContext) {
        const actor = this.get_actor();
        const extents = this._extents();
        if (extents) {
            this._ensurePipeline(paintContext);
            const {x, y, blur, spread, radius, color, arrow} = this._params;
            const opacity = actor.get_paint_opacity() / 255 * color[3];
            const u = this._uniforms;
            const pipeline = this._pipeline;
            pipeline.set_uniform_float(u.shape, 4, 1, [0, 0, extents.width, extents.height]);
            pipeline.set_uniform_float(u.offset, 2, 1, [x, y]);
            pipeline.set_uniform_1f(u.radius, radius);
            pipeline.set_uniform_float(u.arrow, 3, 1, arrow);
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

// A monitor's wallpaper, blurred, under the overview's tint: behind the
// overview's workspaces and the screenshot UI's window picker.
class BlurredWallpaper {
    constructor(blurManager, monitorIndex, name) {
        this._manager = blurManager;
        const monitor = Main.layoutManager.monitors[monitorIndex];
        this.actor = new St.Widget({
            name,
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
        this._effect = new Shell.BlurEffect({name: BLUR_EFFECT});
        group.add_effect(this._effect);
        holder.add_child(group);
        this.actor.add_child(holder);
        this._bgManager = new Background.BackgroundManager({
            container: group,
            monitorIndex,
            controlPosition: false,
            useContentSize: false,
        });
        this._tint = new St.Widget({x_expand: true, y_expand: true});
        this.actor.add_child(this._tint);
        this.actor.connect('destroy', () => {
            this._bgManager.destroy();
            this._bgManager = null;
        });
        this.sync();
    }

    get destroyed() {
        return !this._bgManager;
    }

    sync() {
        if (this.destroyed)
            return;
        const style = this._manager.style();
        const radius = Math.round(OVERVIEW_BLUR_RADIUS * scaleFactor());
        this._effect.radius = radius;
        this._effect.enabled = style.overviewBlur && radius > 0;
        this._tint.background_color = style.overviewTint;
    }
}

// The overview's background: each monitor's wallpaper, blurred, under a
// tint (the workspaces' own wallpapers shrink in over it).
class OverviewBackground {
    constructor(blurManager) {
        this._manager = blurManager;
        this._wallpapers = [];
        Main.layoutManager.connectObject('monitors-changed',
            () => this._rebuild(), this);
        this._rebuild();
    }

    _rebuild() {
        for (const wallpaper of this._wallpapers)
            wallpaper.actor.destroy();

        const {overviewGroup} = Main.layoutManager;
        this._wallpapers = Main.layoutManager.monitors.map((monitor, monitorIndex) => {
            const wallpaper = new BlurredWallpaper(this._manager, monitorIndex,
                'turtleOverviewBackground');
            wallpaper.actor.set_position(monitor.x, monitor.y);
            overviewGroup.insert_child_at_index(wallpaper.actor, 0);
            return wallpaper;
        });
    }

    sync() {
        for (const wallpaper of this._wallpapers)
            wallpaper.sync();
    }
}
