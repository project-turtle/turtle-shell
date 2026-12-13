#!/usr/bin/env python3
# Draws the Window Management page's illustrations: short looping videos that
# play while hovered, like the Mouse & Touchpad page's, and stills (an SVG,
# for a setting that has nothing to act out).
#
# Settings shows them through CcMaskPaintable: a .webm is a luminance mask
# over the accent color, so every frame is white on black and only
# brightness carries tone. Each frame is drawn as a one-color SVG (alpha
# carries tone; a window in front hides what is behind it by masking it out,
# not by painting over it), rendered with librsvg, turned into white on black
# and encoded with ffmpeg (VP9). Videos are drawn at twice the picture size
# and named "…@2x.webm", which CcMaskPaintable shows at half its pixel size.
# A still is the scene's SVG itself (an alpha mask for CcMaskPaintable).
#
# Needs python3-gobject with librsvg (gi Rsvg 2.0), pycairo and ffmpeg.
# Run from anywhere: python3 make-illustrations.py [name...] (writes next to
# itself; frames go to a temporary directory).

import math
import os
import subprocess
import sys
import tempfile

import cairo
import gi

gi.require_version('Rsvg', '2.0')
from gi.repository import Rsvg  # noqa: E402

W, H = 220, 130
SCALE = 2
FPS = 30
STROKE = 2


# ---- timing -------------------------------------------------------------------

def clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, v))


def ease(v):
    v = clamp(v)
    return v * v * (3 - 2 * v)


def seg(t, a, b):
    """0 before a, 1 after b, eased in between."""
    return ease((t - a) / (b - a))


def lerp(a, b, v):
    return a + (b - a) * v


def path(t, points):
    """Position along [(time, x, y), ...], eased between points."""
    if t <= points[0][0]:
        return points[0][1:]
    for (t0, x0, y0), (t1, x1, y1) in zip(points, points[1:]):
        if t <= t1:
            v = seg(t, t0, t1)
            return lerp(x0, x1, v), lerp(y0, y1, v)
    return points[-1][1:]


def between(t, a, b):
    return a <= t < b


# ---- shapes -------------------------------------------------------------------

class Layer:
    def __init__(self, body, occluder='', opacity=1.0, clip=None):
        self.body = body          # what this layer draws
        self.occluder = occluder  # black shapes it hides layers below with
        self.opacity = opacity
        self.clip = clip          # (x, y, w, h) it is drawn inside


def window(x, y, w, h, button=None, opacity=1.0, clip=None):
    """A window: frame, title bar with x, a text line, three blocks, button."""
    s = [
        f'<rect x="{x:.2f}" y="{y:.2f}" width="{w:.2f}" height="{h:.2f}" rx="3" fill="none" '
        f'stroke="#000" stroke-width="{STROKE}"/>',
        f'<line x1="{x:.2f}" y1="{y + 11:.2f}" x2="{x + w:.2f}" y2="{y + 11:.2f}" stroke="#000" stroke-width="1.5"/>',
        f'<path d="M{x + w - 9:.2f} {y + 3.5:.2f}l4 4m0 -4l-4 4" stroke="#000" stroke-width="1.5" fill="none"/>',
        f'<rect x="{x + 7:.2f}" y="{y + 18:.2f}" width="{w * 0.45:.2f}" height="4" fill="#000"/>',
    ]
    bw = (w - 14) / 3
    for i in range(3):
        s.append(f'<rect x="{x + 7 + i * bw:.2f}" y="{y + 28:.2f}" width="{bw - 4:.2f}" '
                 f'height="{h * 0.24:.2f}" fill="#000" fill-opacity=".55"/>')
    if button:
        bx, by, bwid = button_rect(x, y, w, h)
        fill = '#000' if button == 'pressed' else 'none'
        s.append(f'<rect x="{bx:.2f}" y="{by:.2f}" width="{bwid:.2f}" height="11" rx="3" fill="{fill}" '
                 f'stroke="#000" stroke-width="1.5"/>')
    occ = (f'<rect x="{x - STROKE:.2f}" y="{y - STROKE:.2f}" width="{w + 2 * STROKE:.2f}" '
           f'height="{h + 2 * STROKE:.2f}" rx="4" fill="#000"/>')
    return Layer(''.join(s), occ, opacity, clip)


def button_rect(x, y, w, h):
    return x + 7, y + h - 18, min(26, w * 0.3) + 8


def button_point(x, y, w, h):
    """Where the pointer's tip goes to click the window's button."""
    bx, by, bwid = button_rect(x, y, w, h)
    return bx + bwid / 2 - 2, by + 6


CURSOR = 'l0 15l4 -3.5l3 6.5l2.6 -1.2l-3 -6.3l5.2 -0.4z'


def cursor(x, y, opacity=1.0):
    # A fading pointer stops cutting out what is under it half way.
    occluder = (f'<path d="M{x:.2f} {y:.2f}{CURSOR}" fill="#000" stroke="#000" stroke-width="4" '
                f'stroke-linejoin="round"/>') if opacity >= 0.5 else ''
    return Layer(f'<path d="M{x:.2f} {y:.2f}{CURSOR}" fill="#000"/>', occluder, opacity)


def ripple(x, y, v):
    """A click's ring, v from 0 (the press) to 1 (gone)."""
    if v <= 0 or v >= 1:
        return Layer('')
    r = lerp(3, 13, v)
    return Layer(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{r:.2f}" fill="none" stroke="#000" stroke-width="1.5"/>',
                 opacity=1 - v)


def click_ripple(t, x, y, at, length=0.2):
    return ripple(x, y, (t - at) / length) if at <= t < at + length else Layer('')


def raw(body, occluder='', opacity=1.0):
    return Layer(body, occluder, opacity)


def svg(layers):
    """Layers bottom to top; each is masked by the occluders of those above."""
    defs, body = [], []
    for i, layer in enumerate(layers):
        if not layer.body:
            continue
        above = ''.join(l.occluder for l in layers[i + 1:])
        attrs = ''
        if above:
            defs.append(f'<mask id="m{i}" maskUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}">'
                        f'<rect width="{W}" height="{H}" fill="#fff"/>'
                        f'{above}</mask>')
            attrs += f' mask="url(#m{i})"'
        if layer.clip:
            cx, cy, cw, ch = layer.clip
            defs.append(f'<clipPath id="c{i}"><rect x="{cx}" y="{cy}" width="{cw}" height="{ch}" rx="3"/></clipPath>')
            attrs += f' clip-path="url(#c{i})"'
        if layer.opacity != 1.0:
            attrs += f' opacity="{clamp(layer.opacity):.3f}"'
        body.append(f'<g{attrs}>{layer.body}</g>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">'
            f'<defs>{"".join(defs)}</defs>{"".join(body)}</svg>\n')


# ---- scenes: t (0..1, looping) -> layers ------------------------------------------

def click_through(t):
    # The click goes straight into the window behind; it stays behind.
    back, front = (30, 18, 110, 80), (92, 38, 100, 76)
    bx, by = button_point(*back)
    home = (176, 108)
    x, y = path(t, [(0.08, *home), (0.38, bx, by), (0.72, bx, by), (0.95, *home)])
    pressed = between(t, 0.44, 0.58)
    return [window(*back, button='pressed' if pressed else 'idle'), window(*front),
            click_ripple(t, bx, by, 0.44), cursor(x, y)]


def bring_forward(t):
    # First click: the window behind only comes to the front (its button
    # isn't pressed). Second click: the button. Then a click on the other
    # window brings that one back to the front.
    a, b = (30, 18, 110, 80), (92, 38, 100, 76)
    ax, ay = button_point(*a)
    home = (178, 102)
    x, y = path(t, [(0.06, *home), (0.26, ax, ay), (0.74, ax, ay), (0.9, *home)])
    a_front = between(t, 0.32, 0.94)
    pressed = between(t, 0.58, 0.7)
    wa = window(*a, button='pressed' if pressed else 'idle')
    wb = window(*b)
    arrow = Layer('')
    if between(t, 0.32, 0.52):
        v = (t - 0.32) / 0.2
        arrow = raw(f'<path d="M78 {9 - 3 * v:.2f}l6 -6l6 6" fill="none" stroke="#000" stroke-width="2" '
                    f'stroke-linecap="round" stroke-linejoin="round"/>', opacity=1 - v)
    order = [wb, wa] if a_front else [wa, wb]
    return order + [arrow, click_ripple(t, ax, ay, 0.32), click_ripple(t, ax, ay, 0.58),
                    click_ripple(t, *home, 0.94, 0.06), cursor(x, y)]


def when_covered(t):
    # Side by side: the click goes in right away.
    left, right = (16, 22, 92, 88), (114, 22, 92, 88)
    bx, by = button_point(*left)
    home = (168, 72)
    x, y = path(t, [(0.08, *home), (0.38, bx, by), (0.72, bx, by), (0.95, *home)])
    pressed = between(t, 0.44, 0.58)
    return [window(*left, button='pressed' if pressed else 'idle'), window(*right),
            click_ripple(t, bx, by, 0.44), cursor(x, y)]


def dim_background(t):
    # Clicking a dimmed window brightens it and dims the one before.
    a, b, c = (30, 18, 110, 80), (4, 60, 60, 60), (92, 38, 100, 76)
    home, target = (176, 104), (30, 104)
    x, y = path(t, [(0.06, *home), (0.28, *target), (0.56, *target), (0.78, *home)])
    b_on = seg(t, 0.32, 0.42) * (1 - seg(t, 0.84, 0.94))
    c_on = 1 - b_on
    wa = window(*a, opacity=0.4)
    wb = window(*b, opacity=lerp(0.4, 1, b_on))
    wc = window(*c, opacity=lerp(0.4, 1, c_on))
    order = [wa, wc, wb] if between(t, 0.32, 0.84) else [wa, wb, wc]
    return order + [click_ripple(t, *target, 0.32), click_ripple(t, *home, 0.84), cursor(x, y)]


def edge_tiling(t):
    # Drag a window to the right edge: a preview, then it fills that half.
    screen = (20, 14, 180, 104)
    start, tiled = (52, 38, 84, 64), (111, 18, 85, 96)
    grab = 46  # how far right of the window's left edge it is held
    sx, sy = start[0] + grab, start[1] + 5
    ex, ey = 196, 54
    x, y = path(t, [(0.1, sx, sy), (0.46, ex, ey)])
    snap = seg(t, 0.6, 0.72)
    if snap > 0:
        wx, wy = lerp(ex - grab, tiled[0], snap), lerp(ey - 5, tiled[1], snap)
        ww, wh = lerp(start[2], tiled[2], snap), lerp(start[3], tiled[3], snap)
    else:
        wx, wy, ww, wh = x - grab, y - 5, start[2], start[3]
    preview = seg(t, 0.46, 0.54) * (1 - seg(t, 0.6, 0.68))
    layers = [
        raw(f'<rect x="{screen[0]}" y="{screen[1]}" width="{screen[2]}" height="{screen[3]}" rx="4" '
            f'fill="none" stroke="#000" stroke-width="2"/>'),
        raw(f'<rect x="{tiled[0]}" y="{tiled[1]}" width="{tiled[2]}" height="{tiled[3]}" rx="3" fill="#000" '
            f'fill-opacity=".2" stroke="#000" stroke-width="1.5" stroke-dasharray="4 3"/>', opacity=preview),
        window(wx, wy, ww, wh, clip=(screen[0] + 2, screen[1] + 2, screen[2] - 4, screen[3] - 4)),
    ]
    if t < 0.6:
        layers.append(cursor(x, y))
    else:
        layers.append(cursor(ex, ey, opacity=1 - seg(t, 0.62, 0.7)))
    return layers


def switcher(count, dim_from, x0, t):
    # The app switcher; the selection steps from app to app.
    width = 12 + count * 33
    panel = (f'<rect x="{x0}" y="40" width="{width}" height="50" rx="8" fill="#000" fill-opacity=".2" '
             f'stroke="#000" stroke-width="1.5"/>')
    steps = count
    pos = t * steps
    i, frac = int(pos) % steps, pos - int(pos)
    sel = i + seg(frac, 0.7, 0.95) * (1 if i + 1 < steps else -(steps - 1))
    hx = x0 + 6 + sel * 33
    highlight = (f'<rect x="{hx:.2f}" y="46" width="33" height="38" rx="7" fill="#000" fill-opacity=".35"/>')
    icons = ''.join(f'<rect x="{x0 + 10 + k * 33}" y="50" width="25" height="25" rx="6" fill="#000" '
                    f'fill-opacity="{1 if k < dim_from else .45}"/>' for k in range(count))
    return [raw(panel), raw(highlight), raw(icons)]


def switcher_all(t):
    return switcher(4, 2, 38, t)


def switcher_current(t):
    return switcher(2, 2, 71, t)


def pip(t):
    # A still: the video floats above two windows. It is its own window:
    # down and right of the app, partly outside it.
    main = (10, 8, 176, 100)
    px, py, pw, ph = 146, 78, 66, 44
    nx = 30
    progress = 0.45
    video = (f'<path fill="#000" fill-rule="evenodd" d="M{px + 4} {py}h{pw - 8}a4 4 0 0 1 4 4v{ph - 8}'
             f'a4 4 0 0 1 -4 4h-{pw - 8}a4 4 0 0 1 -4 -4v-{ph - 8}a4 4 0 0 1 4 -4z '
             f'M{px + pw / 2 - 5} {py + ph / 2 - 10}v16l12 -8z '
             f'M{px + 6} {py + ph - 7}h{(pw - 12) * progress:.2f}v2h-{(pw - 12) * progress:.2f}z"/>')
    return [window(*main), window(nx, 30, 116, 88),
            raw(video, f'<rect x="{px - 3}" y="{py - 3}" width="{pw + 6}" height="{ph + 6}" rx="6" fill="#000"/>')]


SCENES = {
    'click-through': (click_through, 3.0),
    'bring-forward': (bring_forward, 4.0),
    'when-covered': (when_covered, 3.0),
    'dim-background': (dim_background, 3.6),
    'edge-tiling': (edge_tiling, 3.2),
    'switcher-all': (switcher_all, 3.2),
    'switcher-current': (switcher_current, 2.4),
    'pip': (pip, None),  # a still
}


# ---- rendering ----------------------------------------------------------------

def render_frame(layers, out_png):
    data = svg(layers).encode()
    handle = Rsvg.Handle.new_from_data(data)
    alpha = cairo.ImageSurface(cairo.FORMAT_ARGB32, W * SCALE, H * SCALE)
    cr = cairo.Context(alpha)
    rect = Rsvg.Rectangle()
    rect.x, rect.y, rect.width, rect.height = 0, 0, W * SCALE, H * SCALE
    handle.render_document(cr, rect)
    alpha.flush()

    # White where the drawing is, black elsewhere (a luminance mask).
    frame = cairo.ImageSurface(cairo.FORMAT_RGB24, W * SCALE, H * SCALE)
    cr = cairo.Context(frame)
    cr.set_source_rgb(0, 0, 0)
    cr.paint()
    cr.set_source_rgb(1, 1, 1)
    cr.mask_surface(alpha, 0, 0)
    frame.write_to_png(out_png)


def make(name, here):
    scene, seconds = SCENES[name]
    if seconds is None:
        out = os.path.join(here, f'{name}.svg')
        with open(out, 'w') as f:
            f.write(svg(scene(0)))
        print(f'{name}.svg (still)')
        return
    frames = round(seconds * FPS)
    with tempfile.TemporaryDirectory() as tmp:
        for n in range(frames):
            render_frame(scene(n / frames), os.path.join(tmp, f'{n:04d}.png'))
        out = os.path.join(here, f'{name}@2x.webm')
        subprocess.run([
            'ffmpeg', '-v', 'error', '-y', '-framerate', str(FPS), '-i', os.path.join(tmp, '%04d.png'),
            '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
            '-c:v', 'libvpx-vp9', '-crf', '18', '-b:v', '0', '-row-mt', '1',
            '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
            '-color_range', 'tv', '-an', out,
        ], check=True)
    print(f'{name}@2x.webm ({frames} frames, {os.path.getsize(out) // 1024} KiB)')


def preview(name, here, times):
    """Stills of a scene at the given times, for checking a drawing."""
    scene, seconds = SCENES[name]
    for t in (times if seconds else [0]):
        render_frame(scene(t), os.path.join(here, f'{name}-{t:.2f}.png'))


if __name__ == '__main__':
    here = os.path.dirname(os.path.abspath(__file__))
    args = sys.argv[1:]
    if args and args[0] == '--preview':
        out = args[1]
        os.makedirs(out, exist_ok=True)
        for name in args[2:] or SCENES:
            preview(name, out, [i / 8 for i in range(8)])
        sys.exit(0)
    for name in args or SCENES:
        make(name, here)
