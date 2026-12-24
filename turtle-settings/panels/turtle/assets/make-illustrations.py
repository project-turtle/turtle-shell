#!/usr/bin/env python3
# Draws Turtle Settings' illustrations (Windows, Workspaces, Desktop & Dock,
# and Mouse & Touchpad's Shake to Find Pointer): short looping videos that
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
# itself, or to the panel listed in OUT_DIRS; frames go to a temporary
# directory). python3 make-illustrations.py --preview DIR [name...] writes
# eight stills per scene to look at first.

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


def window(x, y, w, h, button=None, opacity=1.0, clip=None, content=True, minimize=False):
    """A window: frame, title bar with x, a text line, three blocks, button.

    content=False leaves the body empty (for files drawn in it);
    minimize adds a minimize button left of the x."""
    s = [
        f'<rect x="{x:.2f}" y="{y:.2f}" width="{w:.2f}" height="{h:.2f}" rx="3" fill="none" '
        f'stroke="#000" stroke-width="{STROKE}"/>',
        f'<line x1="{x:.2f}" y1="{y + 11:.2f}" x2="{x + w:.2f}" y2="{y + 11:.2f}" stroke="#000" stroke-width="1.5"/>',
        f'<path d="M{x + w - 9:.2f} {y + 3.5:.2f}l4 4m0 -4l-4 4" stroke="#000" stroke-width="1.5" fill="none"/>',
    ]
    if minimize:
        s.append(f'<line x1="{x + w - 21:.2f}" y1="{y + 7.5:.2f}" x2="{x + w - 16:.2f}" y2="{y + 7.5:.2f}" '
                 f'stroke="#000" stroke-width="1.5"/>')
    if content:
        s.append(f'<rect x="{x + 7:.2f}" y="{y + 18:.2f}" width="{w * 0.45:.2f}" height="4" fill="#000"/>')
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


def cursor(x, y, opacity=1.0, scale=1.0):
    # A fading pointer stops cutting out what is under it half way.
    tr = f'translate({x:.2f} {y:.2f}) scale({scale:.3f})'
    occluder = (f'<path transform="{tr}" d="M0 0{CURSOR}" fill="#000" stroke="#000" '
                f'stroke-width="{4 / scale:.3f}" stroke-linejoin="round"/>') if opacity >= 0.5 else ''
    return Layer(f'<path transform="{tr}" d="M0 0{CURSOR}" fill="#000"/>', occluder, opacity)


def file_icon(x, y, opacity=1.0, scale=1.0):
    """A document with a folded corner, its top left at x, y (12 x 15)."""
    tr = f'translate({x:.2f} {y:.2f}) scale({scale:.3f})'
    body = (f'<path transform="{tr}" fill="#000" fill-rule="evenodd" d="M0 0h8l4 4v11h-12z '
            f'M1.6 1.6v11.8h8.8v-8.4h-3.6v-3.4z"/>'
            f'<path transform="{tr}" d="M3 8h6M3 10.5h6" stroke="#000" stroke-width="1.1"/>')
    occluder = (f'<rect transform="{tr}" x="-1.5" y="-1.5" width="15" height="18" rx="1.5" fill="#000"/>'
                if opacity >= 0.5 else '')
    return Layer(body, occluder, opacity)


def screen(x=14, y=8, w=192, h=114):
    return raw(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="5" fill="none" '
               f'stroke="#000" stroke-width="2"/>')


DOCK = (62, 102, 96, 16)   # x, y, w, h: a dock at the bottom of screen()
DOCK_ICONS = 4


def dock_icon(i):
    """The middle top of dock icon i."""
    x, y, w, h = DOCK
    return x + 8 + i * 22 + 7, y + 2


def dock(running=(), highlight=0.0):
    """The dock: a rounded bar with app icons, a dot under running ones."""
    x, y, w, h = DOCK
    s = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="#000" fill-opacity="{.18 + .22 * highlight:.3f}" '
         f'stroke="#000" stroke-width="1.5"/>']
    for i in range(DOCK_ICONS):
        ix = x + 8 + i * 22
        s.append(f'<rect x="{ix}" y="{y + 2.5}" width="14" height="10" rx="3" fill="#000"/>')
    for i, v in running:
        cx, _ = dock_icon(i)
        s.append(f'<circle cx="{cx}" cy="{y + h - 1.8}" r="1.1" fill="#000" fill-opacity="{clamp(v):.3f}"/>')
    occ = f'<rect x="{x - 2}" y="{y - 2}" width="{w + 4}" height="{h + 4}" rx="7" fill="#000"/>'
    return Layer(''.join(s), occ)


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


# What a picture-in-picture window does with the pointer over it: the screen,
# an app, and the video in the corner.

VIDEO = (56, 36)
VIDEO_BOTTOM = (144, 80)
VIDEO_TOP = (144, 14)


def video_window(x, y, opacity=1.0, clip=None):
    w, h = VIDEO
    body = (f'<path fill="#000" fill-rule="evenodd" d="M{x + 4:.2f} {y:.2f}h{w - 8}a4 4 0 0 1 4 4v{h - 8}'
            f'a4 4 0 0 1 -4 4h-{w - 8}a4 4 0 0 1 -4 -4v-{h - 8}a4 4 0 0 1 4 -4z '
            f'M{x + w / 2 - 4:.2f} {y + h / 2 - 8:.2f}v14l11 -7z"/>')
    occ = f'<rect x="{x - 3:.2f}" y="{y - 3:.2f}" width="{w + 6}" height="{h + 6}" rx="6" fill="#000"/>'
    # See-through, what is underneath shows.
    return Layer(body, occ if opacity > 0.99 and not clip else '', opacity, clip)


def pip_stay(t):
    # Clicked and dragged like any window.
    x0, y0 = VIDEO_BOTTOM
    x1, y1 = 74, 44
    grab = (30, 22)
    home = (54, 84)
    v = seg(t, 0.3, 0.5) - seg(t, 0.62, 0.82)
    vx, vy = lerp(x0, x1, v), lerp(y0, y1, v)
    if between(t, 0.24, 0.86):
        x, y = vx + grab[0], vy + grab[1]
    else:
        x, y = path(t, [(0.04, *home), (0.24, x0 + grab[0], y0 + grab[1]),
                        (0.86, x0 + grab[0], y0 + grab[1]), (0.98, *home)])
    return [screen(), video_window(vx, vy), click_ripple(t, x, y, 0.26, 0.1), cursor(x, y)]


def pip_dodge(t):
    # As the pointer comes it slides off the screen and in at the other side,
    # both ways.
    x0, y0 = VIDEO_BOTTOM
    sx, sw = 14, 192
    x1 = 2 * sx + sw - x0 - VIDEO[0]
    out_right, out_left = sx + sw + 4, sx - VIDEO[0] - 4
    home, right, left = (110, 44), (x0 + 22, y0 + 18), (x1 + 16, y0 + 18)
    if t < 0.36:
        vx = lerp(x0, out_right, seg(t, 0.26, 0.36))
    elif t < 0.66:
        vx = lerp(out_left, x1, seg(t, 0.36, 0.48))
    elif t < 0.76:
        vx = lerp(x1, out_left, seg(t, 0.66, 0.76))
    else:
        vx = lerp(out_right, x0, seg(t, 0.76, 0.88))
    x, y = path(t, [(0.04, *home), (0.28, *right), (0.46, *right), (0.68, *left), (0.8, *left), (0.98, *home)])
    return [screen(), video_window(vx, y0, clip=(sx + 1, 9, sw - 2, 112)), cursor(x, y)]


def pip_ghost(t):
    # See-through under the pointer; the click goes to the button below it.
    app = (72, 18, 126, 96)
    bx, by, bw, bh = 152, 92, 34, 12
    home = (44, 60)
    aim = (bx + 15, by + 5)
    x, y = path(t, [(0.06, *home), (0.32, *aim), (0.68, *aim), (0.94, *home)])
    faded = seg(t, 0.24, 0.32) - seg(t, 0.70, 0.78)
    pressed = between(t, 0.44, 0.58)
    button = raw(f'<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="3" '
                 f'fill="{"#000" if pressed else "none"}" stroke="#000" stroke-width="1.5"/>')
    return [screen(), window(*app), button,
            video_window(*VIDEO_BOTTOM, opacity=lerp(1, 0.25, faded)),
            click_ripple(t, *aim, 0.44), cursor(x, y)]


# ---- Windows: dragging files ----------------------------------------------------

def drag_background(t):
    # A file dragged out of the window behind lands in the one in front; the
    # window it came from stays behind.
    back, front = (14, 14, 112, 88), (96, 34, 110, 84)
    fx, fy = 28, 50                      # the file in the back window
    grab = (fx + 6, fy + 8)
    drop = (156, 76)
    home = (60, 116)
    x, y = path(t, [(0.04, *home), (0.24, *grab), (0.32, *grab), (0.64, *drop), (0.72, *drop),
                    (0.92, *home)])
    dragging = between(t, 0.32, 0.68)
    dropped = seg(t, 0.68, 0.72) * (1 - seg(t, 0.9, 0.98))
    layers = [window(*back, content=False), file_icon(fx, fy, opacity=0.45 if dragging else 1.0),
              window(*front, content=False)]
    if dropped > 0:
        layers.append(file_icon(drop[0] - 6, drop[1] - 4, opacity=dropped))
    layers.append(click_ripple(t, *grab, 0.3))
    if dragging:
        layers.append(file_icon(x - 15, y - 17, opacity=0.9))
    layers.append(click_ripple(t, *drop, 0.68))
    layers.append(cursor(x, y))
    return layers


def raise_hover(t):
    # Holding a dragged file over the window behind brings it to the front;
    # the file is dropped in it.
    back, front = (14, 12, 124, 88), (64, 30, 142, 90)
    start = (24, 120)
    hover = (38, 66)
    drop = (98, 58)
    x, y = path(t, [(0.04, *start), (0.24, *hover), (0.5, *hover), (0.66, *drop), (0.92, *start)])
    raised = between(t, 0.46, 1.0)
    carrying = t < 0.7
    wb, wf = window(*back, content=False), window(*front)
    layers = [wf, wb] if raised else [wb, wf]
    wait = (t - 0.26) / 0.2
    if 0 < wait < 1:
        # The hover delay: a ring filling around the pointer.
        a = wait * 2 * math.pi
        ex, ey = hover[0] + 12 * math.sin(a), hover[1] - 12 * math.cos(a)
        large = 1 if wait > 0.5 else 0
        layers.append(raw(f'<path d="M{hover[0]} {hover[1] - 12}A12 12 0 {large} 1 {ex:.2f} {ey:.2f}" '
                          f'fill="none" stroke="#000" stroke-width="2" stroke-linecap="round"/>'))
    dropped = seg(t, 0.7, 0.74) * (1 - seg(t, 0.9, 0.98))
    if dropped > 0 and raised:
        layers.append(file_icon(drop[0] - 6, drop[1] - 8, opacity=dropped))
    if carrying:
        layers.append(file_icon(x - 15, y - 17, opacity=0.9))
    layers.append(click_ripple(t, *drop, 0.7))
    layers.append(cursor(x, y))
    return layers


# ---- Windows: minimize ----------------------------------------------------------

MIN_WINDOW = (48, 18, 124, 74)
MIN_ICON = 1  # the dock icon the window minimizes into


def genie_path(win, v):
    """The window funneling into its dock icon, v 0 (window) to 1 (icon).
    The edge facing the dock leads; the sides curve like a funnel."""
    x, y, w, h = win
    ix, iy = dock_icon(MIN_ICON)
    vb = ease(clamp(v / 0.6))            # bottom edge: first
    vt = ease(clamp((v - 0.3) / 0.7))    # top edge: last
    by = lerp(y + h, iy, vb)
    bl, br = lerp(x, ix - 6, vb), lerp(x + w, ix + 6, vb)
    ty = lerp(y, iy, vt)
    tl, tr = lerp(x, ix - 6, vt), lerp(x + w, ix + 6, vt)
    my = (ty + by) / 2
    return (f'M{tl:.2f} {ty:.2f}H{tr:.2f}C{tr:.2f} {my:.2f} {br:.2f} {my:.2f} {br:.2f} {by:.2f}'
            f'H{bl:.2f}C{bl:.2f} {my:.2f} {tl:.2f} {my:.2f} {tl:.2f} {ty:.2f}Z')


def minimize_scene(t, shape):
    # Click the minimize button: the window goes into its dock icon; click
    # the icon: it comes back out.
    x, y, w, h = MIN_WINDOW
    mbx, mby = x + w - 18.5, y + 7.5
    ix, iy = dock_icon(MIN_ICON)
    icon = (ix, iy + 5)
    home = (mbx + 18, mby + 26)
    cx, cy = path(t, [(0.02, *home), (0.12, mbx, mby), (0.2, mbx, mby), (0.5, *icon), (0.6, *icon),
                      (0.9, *home)])
    v = seg(t, 0.2, 0.46) * (1 - seg(t, 0.62, 0.88))
    layers = [screen()]
    win_on = 1 - seg(v, 0, 0.12)
    if win_on > 0:
        layers.append(window(*MIN_WINDOW, minimize=True, opacity=win_on))
    if v > 0:
        layers.append(shape(v))
    layers.append(dock(running=[(MIN_ICON, 1.0)]))
    layers += [click_ripple(t, mbx, mby, 0.18), click_ripple(t, *icon, 0.6), cursor(cx, cy)]
    return layers


# The pictures start mid-minimize, so the Genie and Scale cards differ
# before they play.
MIN_PHASE = 0.33


def minimize_genie(t):
    t = (t + MIN_PHASE) % 1

    def shape(v):
        return raw(f'<path d="{genie_path(MIN_WINDOW, v)}" fill="#000" fill-opacity=".22" stroke="#000" '
                   f'stroke-width="{STROKE}" stroke-linejoin="round"/>', opacity=lerp(1, 0.6, v))
    return minimize_scene(t, shape)


def minimize_scale(t):
    t = (t + MIN_PHASE) % 1

    def shape(v):
        x, y, w, h = MIN_WINDOW
        ix, iy = dock_icon(MIN_ICON)
        e = ease(v)
        sw, sh = lerp(w, 14, e), lerp(h, 14 * h / w, e)
        cx, cy = lerp(x + w / 2, ix, e), lerp(y + h / 2, iy + 4, e)
        return raw(f'<rect x="{cx - sw / 2:.2f}" y="{cy - sh / 2:.2f}" width="{sw:.2f}" height="{sh:.2f}" '
                   f'rx="{lerp(3, 2, e):.2f}" fill="#000" fill-opacity=".22" stroke="#000" '
                   f'stroke-width="{STROKE}"/>', opacity=lerp(1, 0.5, v))
    return minimize_scene(t, shape)


# ---- Desktop & Dock: drag to minimize -------------------------------------------

def drag_minimize(t):
    # Drag a window by its title bar onto the dock: over the dock it turns
    # into a small mini window, and on release it minimizes into the app's
    # icon.
    win = (60, 16, 100, 62)
    gx, gy = win[0] + 40, win[1] + 6   # where it is held
    ix, iy = dock_icon(2)
    over = (ix, iy + 1)
    rest = (gx + 22, gy + 30)
    x, y = path(t, [(0.02, *rest), (0.12, gx, gy), (0.18, gx, gy), (0.52, *over),
                    (0.6, *over), (0.84, *rest)])
    dragging = between(t, 0.18, 0.58)
    mini = seg(t, 0.32, 0.44) if dragging else 0
    gone = seg(t, 0.58, 0.66)
    back = seg(t, 0.84, 0.98)
    layers = [screen()]
    hl = mini if dragging else (1 - gone if t >= 0.58 else 0)
    layers.append(dock(running=[(2, 1.0)], highlight=hl))
    if dragging:
        s = lerp(1, 0.34, mini)
        # Shrinks toward the pointer, holding the same spot of the title bar.
        wx, wy = x - (gx - win[0]) * s, y - (gy - win[1]) * s
        layers.append(window(wx, wy, win[2] * s, win[3] * s, content=mini < 0.5,
                             opacity=lerp(1, 0.75, mini)))
    elif t >= 0.58 and gone < 1:
        # Into the icon.
        s = lerp(0.34, 0.1, gone)
        ox, oy = lerp(x, ix, gone), lerp(y, iy + 4, gone)
        layers.append(window(ox - 40 * s, oy - 6 * s, win[2] * s, win[3] * s, content=False,
                             opacity=0.75 * (1 - gone)))
    elif t < 0.18 or back > 0:
        layers.append(window(*win, opacity=1 if t < 0.18 else back))
    layers += [click_ripple(t, gx, gy, 0.16), click_ripple(t, *over, 0.58), cursor(x, y)]
    return layers


# ---- Workspaces -----------------------------------------------------------------

def slide_wallpaper(t):
    # Switching workspaces: the wallpaper slides along with the windows.
    sx, sy, sw, sh = 14, 8, 192, 114
    off = (seg(t, 0.18, 0.44) - seg(t, 0.62, 0.88)) * sw
    clip = (sx + 1, sy + 1, sw - 2, sh - 2)
    layers = []
    windows = []
    for ws in range(2):
        ox = sx + ws * sw - off
        hills = (f'<path d="M{ox:.2f} {sy + 92}L{ox + 40:.2f} {sy + 58}L{ox + 70:.2f} {sy + 80}'
                 f'L{ox + 112:.2f} {sy + 44}L{ox + 160:.2f} {sy + 86}L{ox + sw:.2f} {sy + 66}'
                 f'V{sy + sh}H{ox:.2f}Z" fill="#000" fill-opacity=".3"/>'
                 f'<circle cx="{ox + 150:.2f}" cy="{sy + 26}" r="10" fill="#000" fill-opacity=".3"/>')
        layers.append(Layer(hills, clip=clip))
        if ws == 0:
            windows.append(window(ox + 22, sy + 16, 92, 62, clip=clip))
        else:
            windows.append(window(ox + 78, sy + 30, 96, 66, clip=clip))
    layers += windows
    active = seg(t, 0.18, 0.44) - seg(t, 0.62, 0.88)
    dots = ''.join(
        f'<circle cx="{110 + (i - 0.5) * 12}" cy="{sy + sh + 4.5}" r="2.2" fill="#000" '
        f'fill-opacity="{lerp(0.35, 1, 1 - abs(active - i)):.3f}"/>' for i in range(2))
    return layers + [screen(sx, sy, sw, sh), raw(dots)]


# How the windows change over (Workspaces → Switching → Animation): the same two workspaces.

SWITCH_SCREEN = (14, 8, 192, 114)


def switch_scene(t, draw):
    sx, sy, sw, sh = SWITCH_SCREEN
    # Starts halfway: at rest the pictures show the first frame, which has to
    # tell them apart.
    t = (t + 0.29) % 1
    active = seg(t, 0.14, 0.44) - seg(t, 0.62, 0.92)
    clip = (sx + 1, sy + 1, sw - 2, sh - 2)

    def workspace(ws, dx=0.0, **kwargs):
        x, y, w, h = ((22, 16, 92, 62), (78, 34, 96, 66))[ws]
        return window(sx + x + dx, sy + y, w, h, **{'clip': clip, **kwargs})
    dots = ''.join(
        f'<circle cx="{110 + (i - 0.5) * 12}" cy="{sy + sh + 4.5}" r="2.2" fill="#000" '
        f'fill-opacity="{lerp(0.35, 1, 1 - abs(active - i)):.3f}"/>' for i in range(2))
    return draw(active, workspace) + [screen(*SWITCH_SCREEN), raw(dots)]


def switch_slide(t):
    sw = SWITCH_SCREEN[2]
    return switch_scene(t, lambda v, workspace: [
        workspace(0, -v * sw), workspace(1, (1 - v) * sw)])


def switch_fade(t):
    def draw(v, workspace):
        layers = [workspace(0, opacity=1 - v), workspace(1, opacity=v)]
        # See-through: neither cuts the other out.
        for layer in layers:
            if layer.opacity < 1:
                layer.occluder = ''
        return layers
    return switch_scene(t, draw)


def switch_wipe(t):
    sx, sy, sw, sh = SWITCH_SCREEN

    def draw(v, workspace):
        edge = sx + sw * (1 - v)
        bar = min(12, sw * v, sw * (1 - v))
        left = sx + (sw - bar) * (1 - v)
        old = workspace(0, clip=(sx + 1, sy + 1, max(edge - sx - 1, 0), sh - 2))
        new = workspace(1, clip=(edge, sy + 1, max(sx + sw - 1 - edge, 0), sh - 2))
        # Each only on its own side of the edge.
        old.occluder = new.occluder = ''
        seam = raw(f'<rect x="{left:.2f}" y="{sy}" width="{bar:.2f}" height="{sh}" fill="#000" fill-opacity=".6"/>',
                   f'<rect x="{left:.2f}" y="{sy}" width="{bar:.2f}" height="{sh}" fill="#000"/>')
        return [old, new, seam]
    return switch_scene(t, draw)


# ---- Mouse & Touchpad -----------------------------------------------------------

def shake_pointer(t):
    # Shaking the pointer makes it big for a moment.
    cx, cy = 104, 56
    shake = between(t, 0.08, 0.42)
    dx = 0.0
    if shake:
        k = (t - 0.08) / 0.34
        dx = 22 * math.sin(k * 5 * 2 * math.pi) * math.sin(k * math.pi)
    grow = seg(t, 0.4, 0.5) * (1 - seg(t, 0.78, 0.9))
    scale = lerp(1.4, 3.6, grow)
    layers = [window(50, 16, 120, 96, opacity=0.35)]
    if shake:
        trail = ''.join(f'<path d="M{cx - 30 + 4 * i} {cy + 6 + 7 * i}h{60 - 8 * i}" stroke="#000" '
                        f'stroke-width="1.5" stroke-linecap="round" stroke-dasharray="3 4"/>' for i in range(3))
        layers.append(raw(trail, opacity=0.6))
    # Grows from its tip.
    layers.append(cursor(cx + dx, cy - 8 * grow, scale=scale))
    return layers


SCENES = {
    'click-through': (click_through, 3.0),
    'bring-forward': (bring_forward, 4.0),
    'when-covered': (when_covered, 3.0),
    'dim-background': (dim_background, 3.6),
    'edge-tiling': (edge_tiling, 3.2),
    'switcher-all': (switcher_all, 3.2),
    'switcher-current': (switcher_current, 2.4),
    'pip': (pip, None),  # a still
    'pip-stay': (pip_stay, 3.4),
    'pip-dodge': (pip_dodge, 3.6),
    'pip-ghost': (pip_ghost, 3.2),
    'drag-background': (drag_background, 3.6),
    'raise-hover': (raise_hover, 3.6),
    'minimize-genie': (minimize_genie, 3.4),
    'minimize-scale': (minimize_scale, 3.4),
    'slide-wallpaper': (slide_wallpaper, 3.2),
    'switch-slide': (switch_slide, 3.0),
    'switch-fade': (switch_fade, 3.0),
    'switch-wipe': (switch_wipe, 3.0),
    'drag-minimize': (drag_minimize, 3.6),
    'shake-pointer': (shake_pointer, 3.0),
}

# Scenes another panel shows: where they go (relative to this folder) and
# their size in logical pixels (Mouse & Touchpad's pictures are square).
OUT_DIRS = {
    'shake-pointer': '../../mouse/assets',
}
SIZES = {}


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


def use_size(name):
    global W, H
    W, H = SIZES.get(name, (220, 130))


def make(name, here):
    use_size(name)
    here = os.path.normpath(os.path.join(here, OUT_DIRS.get(name, '.')))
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
    use_size(name)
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
