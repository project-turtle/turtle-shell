// turtle-shell: Material 3 / Material You color extraction and HCT palette
// engine (pure JS, no external dependencies).
//
// Implements Google's Material Color Utilities pipeline:
//   1. QuantizerWu + QuantizerWsmeans (= QuantizerCelebi) in RGB / CIE L*a*b*
//   2. Score.score() in HCT (CAM16 Hue & Chroma + CIE L* Tone) -> up to 4 seeds
//   3. HCT gamut-bounded solver & Android 17 intensity styles:
//      monochrome, neutral (Neutral), soft (TonalSpot), bright (Vibrant),
//      bold (Fidelity — keeps the seed's hue without Expressive's rotation).

// ---- ARGB / sRGB / CIE L*a*b* utilities ---------------------------------

export const FALLBACK_SEED = 0xff4285f4; // Google Blue (MCU Score fallback)

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

export function argbFromRgb(r, g, b) {
    return (0xff000000 |
        ((clamp(Math.round(r), 0, 255) & 0xff) << 16) |
        ((clamp(Math.round(g), 0, 255) & 0xff) << 8) |
        (clamp(Math.round(b), 0, 255) & 0xff)) >>> 0;
}

export function redFromArgb(argb) {
    return (argb >>> 16) & 0xff;
}

export function greenFromArgb(argb) {
    return (argb >>> 8) & 0xff;
}

export function blueFromArgb(argb) {
    return argb & 0xff;
}

export function hexFromArgb(argb) {
    const r = redFromArgb(argb).toString(16).padStart(2, '0');
    const g = greenFromArgb(argb).toString(16).padStart(2, '0');
    const b = blueFromArgb(argb).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
}

export function argbFromHex(hex) {
    if (typeof hex !== 'string')
        return null;
    const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
    if (!m)
        return null;
    return (0xff000000 | parseInt(m[1], 16)) >>> 0;
}

function sanitizeDegrees(deg) {
    let d = deg % 360.0;
    if (d < 0)
        d += 360.0;
    return d;
}

function differenceDegrees(a, b) {
    return 180.0 - Math.abs(Math.abs(a - b) - 180.0);
}

// sRGB component [0..255] -> linear [0..100]
function linearized(channel) {
    const n = channel / 255.0;
    if (n <= 0.040449936)
        return n / 12.92 * 100.0;
    return Math.pow((n + 0.055) / 1.055, 2.4) * 100.0;
}

// linear [0..100] -> sRGB component [0..255]
function delinearized(rgbComponent) {
    const n = rgbComponent / 100.0;
    let d;
    if (n <= 0.0031308)
        d = n * 12.92;
    else
        d = 1.055 * Math.pow(n, 1.0 / 2.4) - 0.055;
    return clamp(Math.round(d * 255.0), 0, 255);
}

// CIE L* [0..100] -> Y [0..100]
export function yFromLstar(lstar) {
    return 100.0 * labInvf((lstar + 16.0) / 116.0);
}

// Y [0..100] -> CIE L* [0..100]
export function lstarFromY(y) {
    return labF(y / 100.0) * 116.0 - 16.0;
}

function labF(t) {
    const e = 216.0 / 24389.0;
    const kappa = 24389.0 / 27.0;
    if (t > e)
        return Math.cbrt(t);
    return (kappa * t + 16.0) / 116.0;
}

function labInvf(ft) {
    const e = 216.0 / 24389.0;
    const kappa = 24389.0 / 27.0;
    const ft3 = ft * ft * ft;
    if (ft3 > e)
        return ft3;
    return (116.0 * ft - 16.0) / kappa;
}

// sRGB -> XYZ (D65, scale 0..100)
const SRGB_TO_XYZ = [
    [0.41233895, 0.35762064, 0.18051042],
    [0.2126, 0.7152, 0.0722],
    [0.01932141, 0.11916382, 0.95034478],
];

const WHITE_POINT_D65 = [95.047, 100.0, 108.883];

function xyzFromLinearRgb(r, g, b) {
    return [
        SRGB_TO_XYZ[0][0] * r + SRGB_TO_XYZ[0][1] * g + SRGB_TO_XYZ[0][2] * b,
        SRGB_TO_XYZ[1][0] * r + SRGB_TO_XYZ[1][1] * g + SRGB_TO_XYZ[1][2] * b,
        SRGB_TO_XYZ[2][0] * r + SRGB_TO_XYZ[2][1] * g + SRGB_TO_XYZ[2][2] * b,
    ];
}

function xyzFromArgb(argb) {
    return xyzFromLinearRgb(
        linearized(redFromArgb(argb)),
        linearized(greenFromArgb(argb)),
        linearized(blueFromArgb(argb)));
}

function labFromArgb(argb) {
    const [x, y, z] = xyzFromArgb(argb);
    const fx = labF(x / WHITE_POINT_D65[0]);
    const fy = labF(y / WHITE_POINT_D65[1]);
    const fz = labF(z / WHITE_POINT_D65[2]);
    return [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)];
}

export function lstarFromArgb(argb) {
    const y = SRGB_TO_XYZ[1][0] * linearized(redFromArgb(argb)) +
        SRGB_TO_XYZ[1][1] * linearized(greenFromArgb(argb)) +
        SRGB_TO_XYZ[1][2] * linearized(blueFromArgb(argb));
    return lstarFromY(y);
}

// ---- CAM16 & HCT (standard MCU sRGB viewing conditions) -----------------

const XYZ_TO_CAM16RGB = [
    [0.401288, 0.650173, -0.051461],
    [-0.250268, 1.204414, 0.045854],
    [-0.002079, 0.048952, 0.953127],
];

// Precomputed ViewingConditions.DEFAULT (D65, L_A = 200/pi * Y(50)/100, Yb = Y(50), surround = 2.0)
const VC = (() => {
    const adaptingLuminance = 200.0 / Math.PI * yFromLstar(50.0) / 100.0;
    const backgroundLstar = 50.0;
    const surround = 2.0;
    const f = 0.8 + surround / 10.0;
    const c = 0.59 + (f - 0.9) * (0.69 - 0.59) / 0.1; // lerp(0.59, 0.69, (f-0.9)*10) for f=1.0 -> 0.69
    const nc = f;
    const [wx, wy, wz] = WHITE_POINT_D65;
    const rW = XYZ_TO_CAM16RGB[0][0] * wx + XYZ_TO_CAM16RGB[0][1] * wy + XYZ_TO_CAM16RGB[0][2] * wz;
    const gW = XYZ_TO_CAM16RGB[1][0] * wx + XYZ_TO_CAM16RGB[1][1] * wy + XYZ_TO_CAM16RGB[1][2] * wz;
    const bW = XYZ_TO_CAM16RGB[2][0] * wx + XYZ_TO_CAM16RGB[2][1] * wy + XYZ_TO_CAM16RGB[2][2] * wz;
    const d = clamp(
        f * (1.0 - (1.0 / 3.6) * Math.exp((-adaptingLuminance - 42.0) / 92.0)),
        0.0, 1.0);
    const rgbD = [
        d * (100.0 / rW) + 1.0 - d,
        d * (100.0 / gW) + 1.0 - d,
        d * (100.0 / bW) + 1.0 - d,
    ];
    const k = 1.0 / (5.0 * adaptingLuminance + 1.0);
    const k4 = k * k * k * k;
    const k4F = 1.0 - k4;
    const fl = k4 * adaptingLuminance + 0.1 * k4F * k4F * Math.cbrt(5.0 * adaptingLuminance);
    const n = yFromLstar(backgroundLstar) / wy;
    const z = 1.48 + Math.sqrt(n);
    const nbb = 0.725 / Math.pow(n, 0.2);
    const ncb = nbb;
    const rgbAFactors = [
        Math.pow(fl * rgbD[0] * rW / 100.0, 0.42),
        Math.pow(fl * rgbD[1] * gW / 100.0, 0.42),
        Math.pow(fl * rgbD[2] * bW / 100.0, 0.42),
    ];
    const rgbA = rgbAFactors.map(v => 400.0 * v / (v + 27.13));
    const aw = (2.0 * rgbA[0] + rgbA[1] + 0.05 * rgbA[2]) * nbb;
    return {c, nc, rgbD, fl, n, z, nbb, ncb, aw};
})();

function cam16FromLinearRgb(rLin, gLin, bLin) {
    const [x, y, z] = xyzFromLinearRgb(rLin, gLin, bLin);
    const rC = XYZ_TO_CAM16RGB[0][0] * x + XYZ_TO_CAM16RGB[0][1] * y + XYZ_TO_CAM16RGB[0][2] * z;
    const gC = XYZ_TO_CAM16RGB[1][0] * x + XYZ_TO_CAM16RGB[1][1] * y + XYZ_TO_CAM16RGB[1][2] * z;
    const bC = XYZ_TO_CAM16RGB[2][0] * x + XYZ_TO_CAM16RGB[2][1] * y + XYZ_TO_CAM16RGB[2][2] * z;

    const rD = VC.rgbD[0] * rC;
    const gD = VC.rgbD[1] * gC;
    const bD = VC.rgbD[2] * bC;

    const rAF = Math.pow(VC.fl * Math.abs(rD) / 100.0, 0.42);
    const gAF = Math.pow(VC.fl * Math.abs(gD) / 100.0, 0.42);
    const bAF = Math.pow(VC.fl * Math.abs(bD) / 100.0, 0.42);

    const rA = Math.sign(rD) * 400.0 * rAF / (rAF + 27.13);
    const gA = Math.sign(gD) * 400.0 * gAF / (gAF + 27.13);
    const bA = Math.sign(bD) * 400.0 * bAF / (bAF + 27.13);

    const a = (11.0 * rA + -12.0 * gA + bA) / 11.0;
    const b = (rA + gA - 2.0 * bA) / 9.0;
    const u = (20.0 * rA + 20.0 * gA + 21.0 * bA) / 20.0;
    const p2 = (40.0 * rA + 20.0 * gA + bA) / 20.0;

    const atan2 = Math.atan2(b, a);
    const atanDegrees = atan2 * 180.0 / Math.PI;
    const hue = sanitizeDegrees(atanDegrees);
    const hueRadians = hue * Math.PI / 180.0;

    const ac = p2 * VC.nbb;
    const j = 100.0 * Math.pow(Math.max(0.0, ac / VC.aw), VC.c * VC.z);
    const huePrime = hue < 20.14 ? hue + 360.0 : hue;
    const eHue = 0.25 * (Math.cos(huePrime * Math.PI / 180.0 + 2.0) + 3.8);
    const p1 = 50000.0 / 13.0 * eHue * VC.nc * VC.ncb;
    const t = p1 * Math.hypot(a, b) / (u + 0.305);
    const alpha = Math.pow(t, 0.9) * Math.pow(1.64 - Math.pow(0.29, VC.n), 0.73);
    const chroma = alpha * Math.sqrt(j / 100.0);

    return {hue, chroma, tone: lstarFromY(y), hueRadians};
}

/**
 * Converts an ARGB color to HCT {hue, chroma, tone}.
 *
 * @param {number} argb
 * @returns {{hue: number, chroma: number, tone: number}}
 */
export function hctFromArgb(argb) {
    const {hue, chroma, tone} = cam16FromLinearRgb(
        linearized(redFromArgb(argb)),
        linearized(greenFromArgb(argb)),
        linearized(blueFromArgb(argb)));
    return {hue, chroma, tone};
}

// Computes the ordered vertices of the convex polygon formed by intersecting
// the linear-sRGB cube [0, 100]^3 with the constant-luminance plane
// 0.2126*R + 0.7152*G + 0.0722*B = targetY.
const LUMA_R = SRGB_TO_XYZ[1][0];
const LUMA_G = SRGB_TO_XYZ[1][1];
const LUMA_B = SRGB_TO_XYZ[1][2];

function gamutPolygonForY(targetY) {
    // Intersect the plane with each of the 12 edges of [0, 100]^3.
    const pts = [];
    const eps = 1e-9;
    const add = (r, g, b) => {
        if (r < -eps || r > 100 + eps || g < -eps || g > 100 + eps || b < -eps || b > 100 + eps)
            return;
        const cr = clamp(r, 0, 100);
        const cg = clamp(g, 0, 100);
        const cb = clamp(b, 0, 100);
        for (const p of pts) {
            if (Math.abs(p[0] - cr) < 1e-5 && Math.abs(p[1] - cg) < 1e-5 && Math.abs(p[2] - cb) < 1e-5)
                return;
        }
        pts.push([cr, cg, cb]);
    };

    for (const a of [0, 100]) {
        for (const b of [0, 100]) {
            add((targetY - LUMA_G * a - LUMA_B * b) / LUMA_R, a, b);
            add(a, (targetY - LUMA_R * a - LUMA_B * b) / LUMA_G, b);
            add(a, b, (targetY - LUMA_R * a - LUMA_G * b) / LUMA_B);
        }
    }

    // Sort counter-clockwise by CAM16 hue so perimeter parameter s in [0, N)
    // maps monotonically to hue around [0, 360).
    const enriched = pts.map(p => ({
        rgb: p,
        hue: cam16FromLinearRgb(p[0], p[1], p[2]).hue,
    }));
    enriched.sort((a, b) => a.hue - b.hue);
    return enriched;
}

// Signed hue delta in (-180, 180]: positive when `target` is CCW ahead of `hue`.
function signedHueDelta(hue, target) {
    let d = (target - hue) % 360.0;
    if (d > 180.0)
        d -= 360.0;
    if (d <= -180.0)
        d += 360.0;
    return d;
}

// Finds the linear-RGB point on the constant-Y gamut boundary matching `targetHue`.
function gamutBoundaryAtHue(poly, targetHue) {
    const n = poly.length;
    if (n === 0)
        return null;

    // Locate the edge [i, (i+1)%n] that brackets targetHue.
    let edge = n - 1;
    for (let i = 0; i < n; i++) {
        const h0 = poly[i].hue;
        const h1 = poly[(i + 1) % n].hue;
        const span = sanitizeDegrees(h1 - h0);
        const rel = sanitizeDegrees(targetHue - h0);
        if (rel <= span) {
            edge = i;
            break;
        }
    }

    const p0 = poly[edge].rgb;
    const p1 = poly[(edge + 1) % n].rgb;
    let lo = 0.0;
    let hi = 1.0;
    let best = p0;
    for (let iter = 0; iter < 24; iter++) {
        const mid = 0.5 * (lo + hi);
        const r = p0[0] + (p1[0] - p0[0]) * mid;
        const g = p0[1] + (p1[1] - p0[1]) * mid;
        const b = p0[2] + (p1[2] - p0[2]) * mid;
        best = [r, g, b];
        const h = cam16FromLinearRgb(r, g, b).hue;
        if (signedHueDelta(h, targetHue) > 0)
            lo = mid;
        else
            hi = mid;
    }
    return best;
}

/**
 * Converts HCT (hue 0..360, chroma >= 0, tone 0..100) to the nearest sRGB
 * ARGB integer with exact tone and clamped-to-gamut chroma.
 *
 * @param {number} hueDegrees
 * @param {number} chroma
 * @param {number} tone
 * @returns {number} ARGB integer
 */
export function argbFromHct(hueDegrees, chroma, tone) {
    const t = clamp(tone, 0.0, 100.0);
    if (t <= 0.0001)
        return 0xff000000;
    if (t >= 99.9999)
        return 0xffffffff;

    const targetY = yFromLstar(t);
    if (chroma <= 0.0001) {
        const v = delinearized(targetY);
        return argbFromRgb(v, v, v);
    }

    const targetHue = sanitizeDegrees(hueDegrees);
    const poly = gamutPolygonForY(targetY);
    if (poly.length < 3) {
        const v = delinearized(targetY);
        return argbFromRgb(v, v, v);
    }

    // Refine boundary hue slightly to compensate for the tiny curvature of
    // constant-hue lines in linear RGB (Abney effect in CAM16).
    let searchHue = targetHue;
    let bestRgb = [targetY, targetY, targetY];

    for (let pass = 0; pass < 3; pass++) {
        const boundary = gamutBoundaryAtHue(poly, searchHue);
        if (!boundary)
            break;
        const maxCam = cam16FromLinearRgb(boundary[0], boundary[1], boundary[2]);
        if (chroma >= maxCam.chroma) {
            bestRgb = boundary;
            break;
        }

        // Bisect along the segment from achromatic (Y, Y, Y) to boundary.
        let lo = 0.0;
        let hi = 1.0;
        for (let iter = 0; iter < 20; iter++) {
            const mid = 0.5 * (lo + hi);
            const r = targetY + (boundary[0] - targetY) * mid;
            const g = targetY + (boundary[1] - targetY) * mid;
            const b = targetY + (boundary[2] - targetY) * mid;
            const cam = cam16FromLinearRgb(r, g, b);
            bestRgb = [r, g, b];
            if (cam.chroma < chroma)
                lo = mid;
            else
                hi = mid;
        }

        const actual = cam16FromLinearRgb(bestRgb[0], bestRgb[1], bestRgb[2]);
        const err = signedHueDelta(actual.hue, targetHue);
        if (Math.abs(err) < 0.05)
            break;
        searchHue = sanitizeDegrees(searchHue + err);
    }

    return argbFromRgb(
        delinearized(bestRgb[0]),
        delinearized(bestRgb[1]),
        delinearized(bestRgb[2]));
}

// ---- QuantizerWu (3D RGB variance-minimizing quantizer) -----------------

const INDEX_BITS = 5;
const SIDE_LENGTH = 33; // (1 << INDEX_BITS) + 1
const TOTAL_SIZE = SIDE_LENGTH * SIDE_LENGTH * SIDE_LENGTH;

function wuIndex(r, g, b) {
    return (r << (INDEX_BITS * 2)) + (r << (INDEX_BITS + 1)) + r +
        (g << INDEX_BITS) + g + b;
}

function quantizeWu(pixels, maxColors) {
    const weights = new Int32Array(TOTAL_SIZE);
    const momentsR = new Int32Array(TOTAL_SIZE);
    const momentsG = new Int32Array(TOTAL_SIZE);
    const momentsB = new Int32Array(TOTAL_SIZE);
    const moments = new Float64Array(TOTAL_SIZE);

    // Build 3D histogram.
    const counts = new Map();
    for (let i = 0; i < pixels.length; i++) {
        const p = pixels[i];
        if ((p >>> 24) < 0xff)
            continue;
        counts.set(p, (counts.get(p) ?? 0) + 1);
    }

    const bitsToRemove = 8 - INDEX_BITS;
    for (const [pixel, count] of counts.entries()) {
        const r = redFromArgb(pixel);
        const g = greenFromArgb(pixel);
        const b = blueFromArgb(pixel);
        const ir = (r >> bitsToRemove) + 1;
        const ig = (g >> bitsToRemove) + 1;
        const ib = (b >> bitsToRemove) + 1;
        const idx = wuIndex(ir, ig, ib);
        weights[idx] += count;
        momentsR[idx] += r * count;
        momentsG[idx] += g * count;
        momentsB[idx] += b * count;
        moments[idx] += count * (r * r + g * g + b * b);
    }

    // Cumulative 3D moments.
    for (let r = 1; r < SIDE_LENGTH; r++) {
        const area = new Int32Array(SIDE_LENGTH);
        const areaR = new Int32Array(SIDE_LENGTH);
        const areaG = new Int32Array(SIDE_LENGTH);
        const areaB = new Int32Array(SIDE_LENGTH);
        const area2 = new Float64Array(SIDE_LENGTH);
        for (let g = 1; g < SIDE_LENGTH; g++) {
            let line = 0;
            let lineR = 0;
            let lineG = 0;
            let lineB = 0;
            let line2 = 0.0;
            for (let b = 1; b < SIDE_LENGTH; b++) {
                const idx = wuIndex(r, g, b);
                line += weights[idx];
                lineR += momentsR[idx];
                lineG += momentsG[idx];
                lineB += momentsB[idx];
                line2 += moments[idx];

                area[b] += line;
                areaR[b] += lineR;
                areaG[b] += lineG;
                areaB[b] += lineB;
                area2[b] += line2;

                const prev = wuIndex(r - 1, g, b);
                weights[idx] = weights[prev] + area[b];
                momentsR[idx] = momentsR[prev] + areaR[b];
                momentsG[idx] = momentsG[prev] + areaG[b];
                momentsB[idx] = momentsB[prev] + areaB[b];
                moments[idx] = moments[prev] + area2[b];
            }
        }
    }

    const vol = (c, m) =>
        m[wuIndex(c.r1, c.g1, c.b1)] -
        m[wuIndex(c.r1, c.g1, c.b0)] -
        m[wuIndex(c.r1, c.g0, c.b1)] +
        m[wuIndex(c.r1, c.g0, c.b0)] -
        m[wuIndex(c.r0, c.g1, c.b1)] +
        m[wuIndex(c.r0, c.g1, c.b0)] +
        m[wuIndex(c.r0, c.g0, c.b1)] -
        m[wuIndex(c.r0, c.g0, c.b0)];

    const bottom = (c, dir, m) => {
        if (dir === 0) {
            return -m[wuIndex(c.r0, c.g1, c.b1)] + m[wuIndex(c.r0, c.g1, c.b0)] +
                m[wuIndex(c.r0, c.g0, c.b1)] - m[wuIndex(c.r0, c.g0, c.b0)];
        }
        if (dir === 1) {
            return -m[wuIndex(c.r1, c.g0, c.b1)] + m[wuIndex(c.r1, c.g0, c.b0)] +
                m[wuIndex(c.r0, c.g0, c.b1)] - m[wuIndex(c.r0, c.g0, c.b0)];
        }
        return -m[wuIndex(c.r1, c.g1, c.b0)] + m[wuIndex(c.r1, c.g0, c.b0)] +
            m[wuIndex(c.r0, c.g1, c.b0)] - m[wuIndex(c.r0, c.g0, c.b0)];
    };

    const top = (c, dir, pos, m) => {
        if (dir === 0) {
            return m[wuIndex(pos, c.g1, c.b1)] - m[wuIndex(pos, c.g1, c.b0)] -
                m[wuIndex(pos, c.g0, c.b1)] + m[wuIndex(pos, c.g0, c.b0)];
        }
        if (dir === 1) {
            return m[wuIndex(c.r1, pos, c.b1)] - m[wuIndex(c.r1, pos, c.b0)] -
                m[wuIndex(c.r0, pos, c.b1)] + m[wuIndex(c.r0, pos, c.b0)];
        }
        return m[wuIndex(c.r1, c.g1, pos)] - m[wuIndex(c.r1, c.g0, pos)] -
            m[wuIndex(c.r0, c.g1, pos)] + m[wuIndex(c.r0, c.g0, pos)];
    };

    const variance = c => {
        const dr = vol(c, momentsR);
        const dg = vol(c, momentsG);
        const db = vol(c, momentsB);
        const xx = vol(c, moments);
        const w = vol(c, weights);
        if (w === 0)
            return 0.0;
        return xx - (dr * dr + dg * dg + db * db) / w;
    };

    const maximize = (c, dir, first, last, wholeR, wholeG, wholeB, wholeW) => {
        const bR = bottom(c, dir, momentsR);
        const bG = bottom(c, dir, momentsG);
        const bB = bottom(c, dir, momentsB);
        const bW = bottom(c, dir, weights);

        let max = 0.0;
        let cut = -1;
        for (let i = first; i < last; i++) {
            const hR = bR + top(c, dir, i, momentsR);
            const hG = bG + top(c, dir, i, momentsG);
            const hB = bB + top(c, dir, i, momentsB);
            const hW = bW + top(c, dir, i, weights);
            if (hW === 0)
                continue;
            let temp = (hR * hR + hG * hG + hB * hB) / hW;

            const rR = wholeR - hR;
            const rG = wholeG - hG;
            const rB = wholeB - hB;
            const rW = wholeW - hW;
            if (rW === 0)
                continue;
            temp += (rR * rR + rG * rG + rB * rB) / rW;

            if (temp > max) {
                max = temp;
                cut = i;
            }
        }
        return {cut, max};
    };

    const cut = (one, two) => {
        const wholeR = vol(one, momentsR);
        const wholeG = vol(one, momentsG);
        const wholeB = vol(one, momentsB);
        const wholeW = vol(one, weights);

        const mr = maximize(one, 0, one.r0 + 1, one.r1, wholeR, wholeG, wholeB, wholeW);
        const mg = maximize(one, 1, one.g0 + 1, one.g1, wholeR, wholeG, wholeB, wholeW);
        const mb = maximize(one, 2, one.b0 + 1, one.b1, wholeR, wholeG, wholeB, wholeW);

        let dir;
        if (mr.max >= mg.max && mr.max >= mb.max) {
            if (mr.cut < 0)
                return false;
            dir = 0;
        } else if (mg.max >= mr.max && mg.max >= mb.max) {
            dir = 1;
        } else {
            dir = 2;
        }

        two.r1 = one.r1;
        two.g1 = one.g1;
        two.b1 = one.b1;
        if (dir === 0) {
            one.r1 = mr.cut;
            two.r0 = one.r1;
            two.g0 = one.g0;
            two.b0 = one.b0;
        } else if (dir === 1) {
            one.g1 = mg.cut;
            two.r0 = one.r0;
            two.g0 = one.g1;
            two.b0 = one.b0;
        } else {
            one.b1 = mb.cut;
            two.r0 = one.r0;
            two.g0 = one.g0;
            two.b0 = one.b1;
        }
        one.vol = (one.r1 - one.r0) * (one.g1 - one.g0) * (one.b1 - one.b0);
        two.vol = (two.r1 - two.r0) * (two.g1 - two.g0) * (two.b1 - two.b0);
        return true;
    };

    const cubes = Array.from({length: maxColors}, () => ({
        r0: 0, r1: 0, g0: 0, g1: 0, b0: 0, b1: 0, vol: 0,
    }));
    cubes[0] = {r0: 0, r1: SIDE_LENGTH - 1, g0: 0, g1: SIDE_LENGTH - 1, b0: 0, b1: SIDE_LENGTH - 1, vol: 0};
    const volumeVariance = new Float64Array(maxColors);

    let next = 0;
    let generated = maxColors;
    for (let i = 1; i < maxColors; i++) {
        if (cut(cubes[next], cubes[i])) {
            volumeVariance[next] = cubes[next].vol > 1 ? variance(cubes[next]) : 0.0;
            volumeVariance[i] = cubes[i].vol > 1 ? variance(cubes[i]) : 0.0;
        } else {
            volumeVariance[next] = 0.0;
            i--;
        }

        next = 0;
        let temp = volumeVariance[0];
        for (let j = 1; j <= i; j++) {
            if (volumeVariance[j] > temp) {
                temp = volumeVariance[j];
                next = j;
            }
        }
        if (temp <= 0.0) {
            generated = i + 1;
            break;
        }
    }

    const result = [];
    for (let i = 0; i < generated; i++) {
        const w = vol(cubes[i], weights);
        if (w > 0) {
            const r = Math.round(vol(cubes[i], momentsR) / w);
            const g = Math.round(vol(cubes[i], momentsG) / w);
            const b = Math.round(vol(cubes[i], momentsB) / w);
            result.push(argbFromRgb(r, g, b));
        }
    }
    return result;
}

// ---- QuantizerWsmeans (weighted K-means in CIE L*a*b*) ------------------

function quantizeWsmeans(pixels, startingClusters, maxColors) {
    const pixelToCount = new Map();
    const points = [];
    const uniquePixels = [];
    let pointCount = 0;

    for (let i = 0; i < pixels.length; i++) {
        const p = pixels[i];
        if ((p >>> 24) < 0xff)
            continue;
        const existing = pixelToCount.get(p);
        if (existing === undefined) {
            pointCount++;
            points.push(labFromArgb(p));
            uniquePixels.push(p);
            pixelToCount.set(p, 1);
        } else {
            pixelToCount.set(p, existing + 1);
        }
    }

    if (pointCount === 0)
        return new Map();

    const counts = new Int32Array(pointCount);
    for (let i = 0; i < pointCount; i++)
        counts[i] = pixelToCount.get(uniquePixels[i]);

    let clusterCount = Math.min(maxColors, pointCount);
    if (startingClusters.length > 0)
        clusterCount = Math.min(clusterCount, startingClusters.length);

    const clusters = [];
    for (let i = 0; i < clusterCount; i++)
        clusters.push(labFromArgb(startingClusters[i] ?? uniquePixels[i]));

    const clusterIndices = new Int32Array(pointCount);
    for (let i = 0; i < pointCount; i++)
        clusterIndices[i] = i % clusterCount;

    const indexMatrix = Array.from({length: clusterCount}, () => new Int32Array(clusterCount));
    const distanceToIndexMatrix = Array.from({length: clusterCount}, () =>
        Array.from({length: clusterCount}, () => ({index: -1, distance: -1})));
    const pixelCountSums = new Int32Array(clusterCount);

    const distSq = (a, b) => {
        const dl = a[0] - b[0];
        const da = a[1] - b[1];
        const db = a[2] - b[2];
        return dl * dl + da * da + db * db;
    };

    const MAX_ITERATIONS = 10;
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
        for (let i = 0; i < clusterCount; i++) {
            for (let j = i + 1; j < clusterCount; j++) {
                const d = distSq(clusters[i], clusters[j]);
                distanceToIndexMatrix[j][i].distance = d;
                distanceToIndexMatrix[j][i].index = i;
                distanceToIndexMatrix[i][j].distance = d;
                distanceToIndexMatrix[i][j].index = j;
            }
            distanceToIndexMatrix[i].sort((a, b) => a.distance - b.distance);
            for (let j = 0; j < clusterCount; j++)
                indexMatrix[i][j] = distanceToIndexMatrix[i][j].index;
        }

        let pointsMoved = 0;
        for (let i = 0; i < pointCount; i++) {
            const pt = points[i];
            const prevIdx = clusterIndices[i];
            const prevDist = distSq(pt, clusters[prevIdx]);
            let minDist = prevDist;
            let newIdx = -1;

            for (let j = 0; j < clusterCount; j++) {
                if (distanceToIndexMatrix[prevIdx][j].distance >= 4.0 * prevDist)
                    continue;
                const d = distSq(pt, clusters[j]);
                if (d < minDist) {
                    minDist = d;
                    newIdx = j;
                }
            }
            if (newIdx !== -1) {
                const distChange = Math.abs(Math.sqrt(minDist) - Math.sqrt(prevDist));
                if (distChange > 3.0) {
                    pointsMoved++;
                    clusterIndices[i] = newIdx;
                }
            }
        }

        if (pointsMoved === 0 && iteration !== 0)
            break;

        const sumL = new Float64Array(clusterCount);
        const sumA = new Float64Array(clusterCount);
        const sumB = new Float64Array(clusterCount);
        pixelCountSums.fill(0);

        for (let i = 0; i < pointCount; i++) {
            const ci = clusterIndices[i];
            const pt = points[i];
            const cnt = counts[i];
            pixelCountSums[ci] += cnt;
            sumL[ci] += pt[0] * cnt;
            sumA[ci] += pt[1] * cnt;
            sumB[ci] += pt[2] * cnt;
        }

        for (let i = 0; i < clusterCount; i++) {
            const cnt = pixelCountSums[i];
            if (cnt === 0)
                clusters[i] = [0, 0, 0];
            else
                clusters[i] = [sumL[i] / cnt, sumA[i] / cnt, sumB[i] / cnt];
        }
    }

    // Convert final Lab centroids back to ARGB.
    const XYZ_TO_SRGB = [
        [3.2413774792388685, -1.5376652402851851, -0.49885366846268053],
        [-0.9691452513005321, 1.8758853451067872, 0.04156585616912061],
        [0.05562093689691305, -0.20395524564742123, 1.0571799111220335],
    ];
    const argbFromLab = ([l, a, b]) => {
        const fy = (l + 16.0) / 116.0;
        const fx = a / 500.0 + fy;
        const fz = fy - b / 200.0;
        const x = labInvf(fx) * WHITE_POINT_D65[0];
        const y = labInvf(fy) * WHITE_POINT_D65[1];
        const z = labInvf(fz) * WHITE_POINT_D65[2];
        const rL = XYZ_TO_SRGB[0][0] * x + XYZ_TO_SRGB[0][1] * y + XYZ_TO_SRGB[0][2] * z;
        const gL = XYZ_TO_SRGB[1][0] * x + XYZ_TO_SRGB[1][1] * y + XYZ_TO_SRGB[1][2] * z;
        const bL = XYZ_TO_SRGB[2][0] * x + XYZ_TO_SRGB[2][1] * y + XYZ_TO_SRGB[2][2] * z;
        return argbFromRgb(delinearized(rL), delinearized(gL), delinearized(bL));
    };

    const argbToPopulation = new Map();
    for (let i = 0; i < clusterCount; i++) {
        const cnt = pixelCountSums[i];
        if (cnt === 0)
            continue;
        const argb = argbFromLab(clusters[i]);
        argbToPopulation.set(argb, (argbToPopulation.get(argb) ?? 0) + cnt);
    }
    return argbToPopulation;
}

/**
 * QuantizerCelebi: Wu's 3D quantizer followed by Lab weighted K-means.
 *
 * @param {Uint32Array|number[]} pixels - opaque ARGB pixels
 * @param {number} [maxColors=128]
 * @returns {Map<number, number>} argb -> population
 */
export function quantizeCelebi(pixels, maxColors = 128) {
    const wuClusters = quantizeWu(pixels, maxColors);
    return quantizeWsmeans(pixels, wuClusters, maxColors);
}

// ---- Material 3 Score.score() -------------------------------------------

const TARGET_CHROMA = 48.0;
const WEIGHT_PROPORTION = 0.7;
const WEIGHT_CHROMA_ABOVE = 0.3;
const WEIGHT_CHROMA_BELOW = 0.1;
const CUTOFF_CHROMA = 5.0;
const CUTOFF_EXCITED_PROPORTION = 0.01;

/**
 * Ranks quantized colors by visual interest and returns up to `desired`
 * diverse seed colors (ARGB integers), matching MCU Score.score().
 *
 * @param {Map<number, number>} colorsToPopulation
 * @param {object} [options]
 * @param {number} [options.desired=4]
 * @param {number} [options.fallbackColor=FALLBACK_SEED]
 * @returns {number[]} up to `desired` ARGB seed colors
 */
export function scoreColors(colorsToPopulation, options = {}) {
    const desired = options.desired ?? 4;
    const fallbackColor = options.fallbackColor ?? FALLBACK_SEED;

    const colorsHct = [];
    const huePopulation = new Float64Array(360);
    let populationSum = 0;

    for (const [argb, population] of colorsToPopulation.entries()) {
        const hct = hctFromArgb(argb);
        colorsHct.push({argb, hct});
        const hue = Math.floor(hct.hue) % 360;
        huePopulation[hue] += population;
        populationSum += population;
    }

    if (populationSum === 0)
        return [fallbackColor];

    // Smooth hue proportions across a 30-degree window.
    const hueExcitedProportions = new Float64Array(360);
    for (let hue = 0; hue < 360; hue++) {
        const prop = huePopulation[hue] / populationSum;
        for (let i = hue - 14; i < hue + 16; i++) {
            const neighbor = ((i % 360) + 360) % 360;
            hueExcitedProportions[neighbor] += prop;
        }
    }

    // Score each candidate color.
    const scored = [];
    for (const {argb, hct} of colorsHct) {
        const hue = Math.round(hct.hue) % 360;
        const proportion = hueExcitedProportions[hue];
        if (hct.chroma < CUTOFF_CHROMA || proportion <= CUTOFF_EXCITED_PROPORTION)
            continue;
        const proportionScore = proportion * 100.0 * WEIGHT_PROPORTION;
        const chromaWeight = hct.chroma < TARGET_CHROMA ? WEIGHT_CHROMA_BELOW : WEIGHT_CHROMA_ABOVE;
        const chromaScore = (hct.chroma - TARGET_CHROMA) * chromaWeight;
        scored.push({argb, hct, score: proportionScore + chromaScore});
    }
    scored.sort((a, b) => b.score - a.score);

    // Pick diverse seeds, relaxing minimum hue distance from 90 down to 15 degrees.
    const chosen = [];
    for (let diff = 90; diff >= 15; diff--) {
        chosen.length = 0;
        for (const item of scored) {
            const duplicate = chosen.some(c => differenceDegrees(item.hct.hue, c.hct.hue) < diff);
            if (!duplicate)
                chosen.push(item);
            if (chosen.length >= desired)
                break;
        }
        if (chosen.length >= desired)
            break;
    }

    if (chosen.length === 0)
        return [fallbackColor];
    return chosen.map(c => c.argb);
}

/**
 * Extracts up to `desired` Material You seed colors from an ARGB pixel array.
 *
 * @param {Uint32Array|number[]} pixels
 * @param {number} [desired=4]
 * @returns {number[]} ARGB seed colors
 */
export function extractSeedsFromPixels(pixels, desired = 4) {
    const quantized = quantizeCelebi(pixels, 128);
    return scoreColors(quantized, {desired});
}

// ---- Android 17 Intensity Styles & Shell Surface Palette ----------------

/**
 * Android 17 intensity styles, ordered from least to most colorful:
 *  - monochrome: pure grayscale (MCU Monochrome)
 *  - neutral:    whisper of wallpaper hue (MCU SchemeNeutral)
 *  - soft:       Android default Material You (MCU SchemeTonalSpot)
 *  - bright:     vivid Material You (MCU SchemeVibrant)
 *  - bold:       keeps exact seed hue at rich chroma (MCU SchemeFidelity)
 */
export const INTENSITIES = ['monochrome', 'neutral', 'soft', 'bright', 'bold'];

function intensityChromas(intensity, seedChroma) {
    switch (intensity) {
    case 'monochrome':
        return {surface: 0, variant: 0, primary: 0};
    case 'neutral':
        return {surface: 2, variant: 3, primary: 12};
    case 'bright':
        return {surface: 10, variant: 14, primary: 200};
    case 'bold':
        // Fidelity keeps the seed's hue; at dark glass tones, rich chroma
        // clearly separates Bold from Bright while staying gamut-clamped.
        return {
            surface: Math.max(seedChroma * 0.35, 16),
            variant: Math.max(seedChroma * 0.5, 24),
            primary: Math.max(seedChroma, 48),
        };
    case 'soft':
    default:
        return {surface: 6, variant: 8, primary: 36};
    }
}

/**
 * Libadwaita's 9 stock GNOME accent colors (src/stylesheet/_colors.scss),
 * used as HCT seed colors when color-source is 'gnome'.
 */
export const GNOME_ACCENT_SEEDS = {
    blue: 0xff3584e4,
    teal: 0xff2190a4,
    green: 0xff3a944a,
    yellow: 0xffc88800,
    orange: 0xffed5b00,
    red: 0xffe62d42,
    pink: 0xffd56199,
    purple: 0xff9141ac,
    slate: 0xff6f8396,
};

/**
 * Returns the ARGB seed color for a stock GNOME accent name.
 *
 * @param {string} name - 'blue', 'teal', 'green', 'yellow', 'orange', 'red',
 *   'pink', 'purple', or 'slate'
 * @returns {number} ARGB integer
 */
export function seedFromGnomeAccent(name) {
    return GNOME_ACCENT_SEEDS[name] ?? GNOME_ACCENT_SEEDS.blue;
}

/**
 * Builds a canonical vivid seed color from a custom HCT hue angle (0–360°),
 * matching the chroma range of a rich extracted wallpaper seed.
 *
 * @param {number} hueDegrees
 * @returns {number} ARGB integer
 */
export function seedFromHue(hueDegrees) {
    return argbFromHct(sanitizeDegrees(hueDegrees), 56, 55);
}

/**
 * Normalizes a seed's tone into [50, 72] while preserving its hue and chroma
 * so swatch buttons in Settings are always legible on both light and dark UIs.
 *
 * @param {number} seedArgb
 * @returns {number} ARGB integer
 */
export function swatchFromSeed(seedArgb) {
    const hct = hctFromArgb(seedArgb);
    const tone = clamp(hct.tone, 50, 72);
    return argbFromHct(hct.hue, Math.max(hct.chroma, 18), tone);
}

/**
 * Computes the shell's Material 3 blurred-surface palette from a seed ARGB
 * color, Android 17 intensity preset, and per-surface development tones.
 *
 * @param {number} seedArgb
 * @param {object} [params]
 * @param {string} [params.intensity='soft']
 * @param {number} [params.dockTone=14] - HCT tone for the dock background
 * @param {number} [params.popupTone=14] - HCT tone for blurred popups
 * @param {number} [params.borderTone=80] - HCT tone for dock/popup borders
 * @param {number} [params.overviewTone=14] - HCT tone for the overview scrim
 * @returns {{
 *   seed: number,
 *   hue: number,
 *   surfaceChroma: number,
 *   dock: number,
 *   popup: number,
 *   border: number,
 *   overview: number,
 *   control: number,
 * }}
 */
export function buildShellPalette(seedArgb, params = {}) {
    const intensity = params.intensity ?? 'soft';
    const dockTone = clamp(params.dockTone ?? 14, 0, 100);
    const popupTone = clamp(params.popupTone ?? 14, 0, 100);
    const borderTone = clamp(params.borderTone ?? 80, 0, 100);
    const overviewTone = clamp(params.overviewTone ?? 14, 0, 100);

    const hct = hctFromArgb(seedArgb);
    const chromas = intensityChromas(intensity, hct.chroma);

    return {
        seed: seedArgb,
        hue: hct.hue,
        surfaceChroma: chromas.surface,
        dock: argbFromHct(hct.hue, chromas.surface, dockTone),
        popup: argbFromHct(hct.hue, chromas.surface, popupTone),
        border: argbFromHct(hct.hue, chromas.variant, borderTone),
        overview: argbFromHct(hct.hue, chromas.surface, overviewTone),
        control: argbFromHct(hct.hue, chromas.variant, 92),
    };
}

/**
 * The palette's surface color at any tone: the color of the tinted surfaces
 * (same hue and chroma), lighter or darker. Used for the wallpaper tint of
 * dimmed windows (dim-tone) and the workspace seam (seam-tone).
 *
 * @param {object} palette from buildShellPalette()
 * @param {number} tone HCT tone (0..100)
 * @returns {number} ARGB integer
 */
export function surfaceAtTone(palette, tone) {
    return argbFromHct(palette.hue, palette.surfaceChroma, clamp(tone, 0, 100));
}

// ---- App colors (js/ui/turtle/appTint.js) --------------------------------

// libadwaita 1.10's opaque surface colors (src/stylesheet/_colors.scss), by
// CSS variable. Translucent ones (dark cards, the dark active toggle) are
// left alone: they pick up the tinted surface below them.
const ADW_SURFACES = {
    light: {
        'window-bg-color': '#fafafb',
        'view-bg-color': '#ffffff',
        'headerbar-bg-color': '#ffffff',
        'headerbar-backdrop-color': '#fafafb',
        'sidebar-bg-color': '#ebebed',
        'sidebar-backdrop-color': '#f2f2f4',
        'secondary-sidebar-bg-color': '#f3f3f5',
        'secondary-sidebar-backdrop-color': '#f6f6fa',
        'card-bg-color': '#ffffff',
        'dialog-bg-color': '#fafafb',
        'popover-bg-color': '#ffffff',
        'thumbnail-bg-color': '#ffffff',
        'overview-bg-color': '#f3f3f5',
        'active-toggle-bg-color': '#ffffff',
    },
    dark: {
        'window-bg-color': '#222226',
        'view-bg-color': '#1d1d20',
        'headerbar-bg-color': '#2e2e32',
        'headerbar-backdrop-color': '#222226',
        'sidebar-bg-color': '#2e2e32',
        'sidebar-backdrop-color': '#28282c',
        'secondary-sidebar-bg-color': '#28282c',
        'secondary-sidebar-backdrop-color': '#252529',
        'dialog-bg-color': '#36363a',
        'popover-bg-color': '#36363a',
        'thumbnail-bg-color': '#39393d',
        'overview-bg-color': '#28282c',
    },
};

// Accent tone: white text on it stays readable (about 4.5:1), like
// libadwaita's own accents, which use white text in light and dark styles.
const APP_ACCENT_TONE = 50;

/**
 * Computes the app colors for libadwaita apps: the accent, and each stock
 * surface color re-hued to the seed at the same lightness (tone), so
 * libadwaita's light/dark hierarchy is kept. Light surfaces are 1 tone darker
 * so that white surfaces can carry a tint too.
 *
 * @param {number} seedArgb
 * @param {object} [params]
 * @param {string} [params.intensity='soft']
 * @returns {{
 *   accent: number,
 *   light: Object<string, number>,
 *   dark: Object<string, number>,
 * }} ARGB colors; light/dark are keyed by libadwaita CSS variable name
 */
export function buildAppPalette(seedArgb, params = {}) {
    const hct = hctFromArgb(seedArgb);
    const chromas = intensityChromas(params.intensity ?? 'soft', hct.chroma);
    const surfaces = (stock, toneShift) => Object.fromEntries(
        Object.entries(stock).map(([name, hex]) => {
            const tone = clamp(lstarFromArgb(argbFromHex(hex)) + toneShift, 0, 100);
            return [name, argbFromHct(hct.hue, chromas.surface, tone)];
        }));

    return {
        accent: argbFromHct(hct.hue, chromas.primary, APP_ACCENT_TONE),
        light: surfaces(ADW_SURFACES.light, -1),
        dark: surfaces(ADW_SURFACES.dark, 0),
    };
}

// sRGB [0..255] -> OKLCH (L 0..1, C, H degrees), as libadwaita's
// adw_rgb_to_oklch() (src/adw-color-utils.c).
function oklchFromArgb(argb) {
    const lin = c => linearized(c) / 100.0;
    const r = lin(redFromArgb(argb));
    const g = lin(greenFromArgb(argb));
    const b = lin(blueFromArgb(argb));

    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;

    return {l: L, c: Math.hypot(A, B), h: sanitizeDegrees(Math.atan2(B, A) * 180.0 / Math.PI)};
}

/**
 * The GNOME accent color (org.gnome.desktop.interface accent-color) closest
 * to a color, with libadwaita's own rule (adw_accent_color_nearest_from_rgba()
 * in src/adw-accent-color.c), so the shell, GTK and libadwaita agree.
 *
 * @param {number} argb
 * @returns {string} 'blue', 'teal', 'green', 'yellow', 'orange', 'red',
 *   'pink', 'purple' or 'slate'
 */
export function nearestGnomeAccent(argb) {
    const {c, h} = oklchFromArgb(argb);

    if (c < 0.04)
        return 'slate';
    if (h > 345)
        return 'pink';
    if (h > 280)
        return 'purple';
    if (h > 230)
        return 'blue';
    if (h > 175)
        return 'teal';
    if (h > 115)
        return 'green';
    if (h > 75.5)
        return 'yellow';
    if (h > 35)
        return 'orange';
    if (h > 10)
        return 'red';
    return 'pink';
}
