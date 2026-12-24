// turtle-shell: Material 3 / Material You wallpaper color extraction and
// dynamic shell tinting (js/ui/turtle/materialColor.js, blur.js).
//
// Watches the active desktop wallpaper (including picture-uri / picture-uri-dark,
// XML time-of-day slideshows, solid/gradient colors, and test overrides),
// extracts up to 4 diverse seed colors via Glycin + QuantizerCelebi + Score,
// publishes the display swatches to org.gnome.shell.turtle.tint (extracted-seeds)
// so Turtle Settings can show them without decoding wallpapers itself, and
// builds the HCT-tinted shell palette for the chosen Android 17 intensity style.

import Cogl from 'gi://Cogl';
import GDesktopEnums from 'gi://GDesktopEnums';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gly from 'gi://Gly';

import * as Main from '../main.js';
import * as Signals from '../../misc/signals.js';

import {
    FALLBACK_SEED,
    argbFromHex,
    argbFromRgb,
    blueFromArgb,
    buildShellPalette,
    extractSeedsFromPixels,
    greenFromArgb,
    hexFromArgb,
    redFromArgb,
    seedFromGnomeAccent,
    seedFromHue,
    surfaceAtTone,
    swatchFromSeed,
} from './materialColor.js';

const TINT_SCHEMA = 'org.gnome.shell.turtle.tint';
const BACKGROUND_SCHEMA = 'org.gnome.desktop.background';
const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';

const SAMPLE_SIZE = 128;
const MAX_CACHE_ENTRIES = 16;

// Promisify Glycin and Gio methods used for off-main-thread wallpaper decoding.
Gio._promisify(Gio.File.prototype, 'read_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gly.Loader.prototype, 'load_async');
Gio._promisify(Gly.Image.prototype, 'get_specific_frame_async');

let manager = null;

/** @returns {boolean} whether the tint settings schema is installed */
export function isAvailable() {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(TINT_SCHEMA, true);
}

/** @returns {DynamicColorsManager|null} */
export function getManager() {
    return manager;
}

/**
 * Starts wallpaper tracking and palette generation. Safe to call repeatedly.
 *
 * @returns {DynamicColorsManager|null}
 */
export function enable() {
    if (!isAvailable())
        return null;
    manager ??= new DynamicColorsManager();
    return manager;
}

function coglColorFromArgb(argb, alpha = 255) {
    return new Cogl.Color({
        red: redFromArgb(argb),
        green: greenFromArgb(argb),
        blue: blueFromArgb(argb),
        alpha,
    });
}

function rgbFromArgb(argb) {
    return {
        r: redFromArgb(argb),
        g: greenFromArgb(argb),
        b: blueFromArgb(argb),
    };
}

function parseCoglStringToArgb(str) {
    const [ok, color] = Cogl.Color.from_string(str);
    if (!ok)
        return null;
    return argbFromRgb(color.red, color.green, color.blue);
}

// Stride-samples an R8G8B8A8 Glycin frame into a SAMPLE_SIZE x SAMPLE_SIZE
// opaque ARGB Uint32Array (compositing translucent pixels over dark gray so
// transparent SVGs still yield valid colors).
function sampleFrameToArgb(frame) {
    const width = frame.get_width();
    const height = frame.get_height();
    const stride = frame.get_stride();
    const data = frame.get_buf_bytes().get_data();
    if (!data || width <= 0 || height <= 0)
        return new Uint32Array(0);

    const outW = Math.min(SAMPLE_SIZE, width);
    const outH = Math.min(SAMPLE_SIZE, height);
    const pixels = new Uint32Array(outW * outH);
    let idx = 0;

    for (let y = 0; y < outH; y++) {
        const sy = Math.min(height - 1, Math.floor((y + 0.5) * height / outH));
        const rowOff = sy * stride;
        for (let x = 0; x < outW; x++) {
            const sx = Math.min(width - 1, Math.floor((x + 0.5) * width / outW));
            const off = rowOff + sx * 4;
            const a = data[off + 3];
            let r = data[off];
            let g = data[off + 1];
            let b = data[off + 2];
            if (a < 255) {
                const bg = 32; // #202020
                const alpha = a / 255;
                r = Math.round(r * alpha + bg * (1 - alpha));
                g = Math.round(g * alpha + bg * (1 - alpha));
                b = Math.round(b * alpha + bg * (1 - alpha));
            }
            pixels[idx++] = (0xff000000 | (r << 16) | (g << 8) | b) >>> 0;
        }
    }
    return pixels;
}

class DynamicColorsManager extends Signals.EventEmitter {
    constructor() {
        super();

        this._settings = new Gio.Settings({schema_id: TINT_SCHEMA});
        this._bgSettings = new Gio.Settings({schema_id: BACKGROUND_SCHEMA});
        this._interfaceSettings = new Gio.Settings({schema_id: INTERFACE_SCHEMA});

        this._cache = new Map(); // cacheKey -> number[] (raw ARGB seeds)
        this._rawSeeds = [];
        this._swatchHexes = [];
        this._palette = null;
        // The wallpaper settings seen last, and what was read for light and
        // for dark: {uris, keys: {scheme: key}}.
        this._lastWallpaper = null;
        this._writingSeeds = false;
        this._cancellable = null;
        this._refreshId = 0;
        this._primaryBgManager = null;

        // Seed initial state from any previously published swatches so startup
        // paints tinted immediately before async Glycin decoding finishes.
        const stored = this._settings.get_strv('extracted-seeds');
        for (const hex of stored) {
            const argb = argbFromHex(hex);
            if (argb !== null)
                this._rawSeeds.push(argb);
        }
        if (this._rawSeeds.length === 0)
            this._rawSeeds = [FALLBACK_SEED];
        this._swatchHexes = this._rawSeeds.map(s => hexFromArgb(swatchFromSeed(s)));

        this._settings.connectObject('changed', (_s, key) => {
            if (this._writingSeeds && (key === 'extracted-seeds' || key === 'seed-index'))
                return;
            this._recomputePalette(true);
        }, this);

        this._bgSettings.connectObject('changed', () => this._queueRefresh(), this);
        this._interfaceSettings.connectObject(
            'changed::color-scheme', () => this._queueRefresh(),
            'changed::accent-color', () => {
                if (this._settings.get_string('color-source') === 'gnome')
                    this._recomputePalette(true);
            },
            this);
        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._watchPrimaryBackground();
                this._queueRefresh();
            },
            'startup-complete', () => {
                this._watchPrimaryBackground();
                this._queueRefresh();
            },
            this);

        this._recomputePalette(false);
        this._watchPrimaryBackground();
        this._queueRefresh();
    }

    /** @returns {boolean} whether wallpaper tinting is enabled */
    get enabled() {
        return this._settings.get_boolean('enabled');
    }

    /** @returns {string[]} extracted seed swatch hex strings (up to 4) */
    get seeds() {
        return [...this._swatchHexes];
    }

    /** @returns {string} active color source ('wallpaper', 'gnome', or 'custom') */
    get colorSource() {
        return this._settings.get_string('color-source');
    }

    /** @returns {number} active seed ARGB integer */
    get activeSeed() {
        const source = this._settings.get_string('color-source');
        if (source === 'custom')
            return seedFromHue(this._settings.get_int('custom-hue'));
        if (source === 'gnome')
            return seedFromGnomeAccent(this._interfaceSettings.get_string('accent-color'));
        const idx = Math.clamp(
            this._settings.get_int('seed-index'),
            0, Math.max(0, this._rawSeeds.length - 1));
        return this._rawSeeds[idx] ?? FALLBACK_SEED;
    }

    /** @returns {string} active intensity preset */
    get effectiveIntensity() {
        return this._settings.get_string('intensity');
    }

    /** @returns {object|null} last computed HCT shell palette */
    get palette() {
        return this._palette;
    }

    /**
     * Returns the M3-driven shell surface colors for blur.js, or null while
     * shell tinting is disabled.
     *
     * @returns {{
     *   dock: Cogl.Color,
     *   popup: Cogl.Color,
     *   border: Cogl.Color|null,
     *   overview: Cogl.Color,
     *   controlRgb: {r: number, g: number, b: number}|null,
     * }|null}
     */
    getShellColors() {
        if (!this.enabled || !this._palette)
            return null;

        const s = this._settings;
        const p = this._palette;
        const overviewOpacity = Math.clamp(s.get_double('overview-opacity'), 0, 1);

        return {
            dock: coglColorFromArgb(p.dock),
            popup: coglColorFromArgb(p.popup),
            border: s.get_boolean('tint-border') ? coglColorFromArgb(p.border) : null,
            overview: coglColorFromArgb(p.overview, Math.round(overviewOpacity * 255)),
            controlRgb: s.get_boolean('tint-popup-controls')
                ? rgbFromArgb(p.control)
                : null,
        };
    }

    /**
     * The wallpaper palette's surface color at `tone`, whether or not shell
     * tinting is enabled: the "Wallpaper Tint" of dimmed background windows
     * (backgroundClick.js, dim-tone) and of the workspace switch seam
     * (switchSeam.js, seam-tone). Follows the chosen wallpaper color (or
     * custom color) and intensity; 'changed' fires when it may differ.
     *
     * @param {number} tone HCT tone (0..100)
     * @returns {number} opaque ARGB integer
     */
    toneColor(tone) {
        return surfaceAtTone(this._palette, tone);
    }

    /**
     * @param {number} tone HCT tone (0..100)
     * @returns {Cogl.Color} toneColor() as an opaque Cogl.Color
     */
    toneCoglColor(tone) {
        return coglColorFromArgb(this.toneColor(tone));
    }

    _watchPrimaryBackground() {
        const primaryIndex = Main.layoutManager.primaryIndex;
        const bgManager = Main.layoutManager._bgManagers?.[primaryIndex] ??
            Main.layoutManager._bgManagers?.[0] ?? null;
        if (bgManager === this._primaryBgManager)
            return;

        if (this._primaryBgManager) {
            this._primaryBgManager.disconnectObject(this);
            this._primaryBgManager = null;
        }

        if (!bgManager)
            return;

        this._primaryBgManager = bgManager;
        bgManager.connectObject(
            'loaded', () => this._queueRefresh(),
            'changed', () => this._queueRefresh(),
            this);
    }

    _queueRefresh() {
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            this._refreshWallpaper().catch(e => {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    logError(e, 'turtle-dynamic-colors: failed to extract wallpaper colors');
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    // Resolves the currently active wallpaper: either a Gio.File image, or
    // solid/gradient color seeds when picture-options is 'none'.
    _resolveActiveWallpaper() {
        // Re-bind if layoutManager replaced _bgManagers (e.g. during startup).
        this._watchPrimaryBackground();

        const bg = this._primaryBgManager?.backgroundActor?.content?.background ?? null;
        if (bg) {
            const keyFrame = bg._animation?.keyFrameFiles?.[0];
            if (keyFrame)
                return {kind: 'file', file: keyFrame};
            if (bg._file) {
                const name = bg._file.get_basename() ?? '';
                // XML slideshow still loading: wait for its 'loaded'/'changed' signal.
                if (name.endsWith('.xml'))
                    return {kind: 'pending'};
                return {kind: 'file', file: bg._file};
            }
            // Background exists with no image file -> solid/gradient pattern.
            return {kind: 'pattern'};
        }

        const override = GLib.getenv('SHELL_BACKGROUND_IMAGE');
        if (override)
            return {kind: 'file', file: Gio.File.new_for_path(override)};

        const style = this._bgSettings.get_enum('picture-options');
        if (style === GDesktopEnums.BackgroundStyle.NONE)
            return {kind: 'pattern'};

        const scheme = this._interfaceSettings.get_enum('color-scheme');
        const uri = this._bgSettings.get_string(
            scheme === GDesktopEnums.ColorScheme.PREFER_DARK
                ? 'picture-uri-dark'
                : 'picture-uri');
        if (!uri)
            return {kind: 'pattern'};

        const file = Gio.File.new_for_commandline_arg(uri);
        if (file.get_basename()?.endsWith('.xml'))
            return {kind: 'pending'};
        return {kind: 'file', file};
    }

    async _refreshWallpaper() {
        const source = this._resolveActiveWallpaper();
        const scheme = this._interfaceSettings.get_enum('color-scheme') ===
            GDesktopEnums.ColorScheme.PREFER_DARK ? 'dark' : 'light';
        if (source.kind === 'pending')
            return;

        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        if (source.kind === 'pattern') {
            const p1 = this._bgSettings.get_string('primary-color');
            const p2 = this._bgSettings.get_string('secondary-color');
            const shading = this._bgSettings.get_enum('color-shading-type');
            const key = `pattern:${shading}:${p1}:${p2}`;
            const seeds = [];
            const c1 = parseCoglStringToArgb(p1);
            if (c1 !== null)
                seeds.push(c1);
            if (shading !== GDesktopEnums.BackgroundShading.SOLID) {
                const c2 = parseCoglStringToArgb(p2);
                if (c2 !== null && c2 !== c1)
                    seeds.push(c2);
            }
            if (seeds.length === 0)
                seeds.push(FALLBACK_SEED);
            this._applyExtractedSeeds(scheme, key, seeds);
            return;
        }

        const {file} = source;
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        let mtime = 0;
        let contentType = '';
        try {
            const info = await file.query_info_async(
                `${Gio.FILE_ATTRIBUTE_TIME_MODIFIED},${Gio.FILE_ATTRIBUTE_STANDARD_CONTENT_TYPE}`,
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable);
            mtime = info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_TIME_MODIFIED);
            contentType = info.get_content_type() ?? '';
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            console.warn(`turtle-dynamic-colors: query_info failed for ${file.get_uri()}: ${e.message}`);
            return;
        }

        if (contentType === 'application/xml')
            return;

        const uri = file.get_uri();
        const cacheKey = `${uri}|${mtime}`;
        const cached = this._cache.get(cacheKey);
        if (cached) {
            this._applyExtractedSeeds(scheme, cacheKey, cached);
            return;
        }

        const stream = await file.read_async(GLib.PRIORITY_DEFAULT, cancellable);
        const loader = Gly.Loader.new_for_stream(stream);
        loader.set_accepted_memory_formats(Gly.MemoryFormatSelection.R8G8B8A8);
        const image = await loader.load_async(cancellable);
        const req = Gly.FrameRequest.new();
        req.set_scale(SAMPLE_SIZE, SAMPLE_SIZE);
        const frame = await image.get_specific_frame_async(req, cancellable);

        if (cancellable.is_cancelled())
            return;

        const pixels = sampleFrameToArgb(frame);
        const seeds = pixels.length > 0
            ? extractSeedsFromPixels(pixels, 4)
            : [FALLBACK_SEED];

        if (this._cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = this._cache.keys().next().value;
            this._cache.delete(oldest);
        }
        this._cache.set(cacheKey, seeds);

        this._applyExtractedSeeds(scheme, cacheKey, seeds);
    }

    _applyExtractedSeeds(scheme, wallpaperKey, rawSeeds) {
        // Only a new wallpaper for the same style picks its first color:
        // Dark Style switching to its own keeps the color picked, and so
        // does changing the one of the style that isn't used.
        const uris = ['picture-uri', 'picture-uri-dark']
            .map(key => this._bgSettings.get_string(key)).join('\n');
        const last = this._lastWallpaper;
        const wallpaperChanged = !!last && scheme in last.keys &&
            last.keys[scheme] !== wallpaperKey;
        const keys = last?.uris === uris ? last.keys : {};
        this._lastWallpaper = {uris, keys: {...keys, [scheme]: wallpaperKey}};
        this._rawSeeds = rawSeeds.length > 0 ? rawSeeds : [FALLBACK_SEED];
        this._swatchHexes = this._rawSeeds.map(s => hexFromArgb(swatchFromSeed(s)));

        const prevPublished = this._settings.get_strv('extracted-seeds');
        const seedsChanged = prevPublished.length !== this._swatchHexes.length ||
            prevPublished.some((v, i) => v !== this._swatchHexes[i]);

        this._writingSeeds = true;
        try {
            if (seedsChanged)
                this._settings.set_strv('extracted-seeds', this._swatchHexes);
            if (wallpaperChanged && this._settings.get_int('seed-index') !== 0)
                this._settings.set_int('seed-index', 0);
        } finally {
            this._writingSeeds = false;
        }

        this._recomputePalette(true);
    }

    _recomputePalette(notify) {
        const s = this._settings;
        this._palette = buildShellPalette(this.activeSeed, {
            intensity: this.effectiveIntensity,
            dockTone: s.get_int('dock-tone'),
            popupTone: s.get_int('popup-tone'),
            borderTone: s.get_int('border-tone'),
            overviewTone: s.get_int('overview-tone'),
        });
        if (notify)
            this.emit('changed');
    }

    destroy() {
        if (this._refreshId) {
            GLib.source_remove(this._refreshId);
            this._refreshId = 0;
        }
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        this._primaryBgManager?.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._bgSettings.disconnectObject(this);
        this._interfaceSettings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
    }
}
