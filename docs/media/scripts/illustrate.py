#!/usr/bin/env python3
"""Draws docs/media/windows.webp: Turtle Shell's macOS-style window and
pointer behaviors as a looping full-color illustration.

    docs/media/scripts/illustrate.py [--sheet] [--frames DIR]

In the spirit of turtle-settings/panels/turtle/assets/make-illustrations.py
(the same scenes, eased paths and click ripples), but painted in color with
pycairo on a dark rounded card, so it reads on GitHub's light and dark
themes. Three beats, each with a caption:

  1. Bring Forward: the first click on a covered window only raises it;
     the second presses its button.
  2. Drag from background: a file dragged out of a window behind lands in
     the window in front, and the window it came from stays behind.
  3. Picture-in-picture over the overview, then shake to find the pointer.

Writes docs/media/windows.webp, docs/media/masters/windows.webm (2x) and
_work/media/sheets/windows.png. Needs pycairo, Pillow and ffmpeg.
"""

import argparse
import math
import os
import shutil
import subprocess
import tempfile

import cairo
from PIL import Image, ImageDraw

ROOT = subprocess.run(['git', '-C', os.path.dirname(os.path.abspath(__file__)), 'rev-parse',
                       '--show-toplevel'], capture_output=True, text=True, check=True).stdout.strip()

W, H = 640, 400          # logical size (the README's)
SCALE = 2                # the master is drawn at 2x
FPS = 30
BEAT = 2.8               # seconds per beat
FADE = 0.3               # crossfade between beats
DURATION = 3 * BEAT
FONT = 'Adwaita Sans'

# Card and screen.
CARD_BG = (0.086, 0.090, 0.110)
SCREEN = (28, 58, 584, 318)   # x, y, w, h
ACCENT = (0.36, 0.61, 0.96)
PINK = (0.95, 0.45, 0.62)
WIN_BG = (0.15, 0.15, 0.17)
WIN_HEAD = (0.20, 0.20, 0.23)
WIN_LINE = (0.33, 0.33, 0.37)


# ---- timing -------------------------------------------------------------------

def clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, v))


def ease(v):
    v = clamp(v)
    return v * v * (3 - 2 * v)


def seg(t, a, b):
    return ease((t - a) / (b - a))


def lerp(a, b, v):
    return a + (b - a) * v


def path(t, points):
    if t <= points[0][0]:
        return points[0][1:]
    for (t0, x0, y0), (t1, x1, y1) in zip(points, points[1:]):
        if t <= t1:
            v = seg(t, t0, t1)
            return lerp(x0, x1, v), lerp(y0, y1, v)
    return points[-1][1:]


def between(t, a, b):
    return a <= t < b


# ---- drawing ------------------------------------------------------------------

def rrect(cr, x, y, w, h, r):
    r = min(r, w / 2, h / 2)
    cr.new_sub_path()
    cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    cr.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
    cr.close_path()


def text(cr, s, x, y, size, rgba=(1, 1, 1, 1), weight=cairo.FONT_WEIGHT_NORMAL, anchor='left'):
    cr.select_font_face(FONT, cairo.FONT_SLANT_NORMAL, weight)
    cr.set_font_size(size)
    ext = cr.text_extents(s)
    if anchor == 'center':
        x -= ext.x_advance / 2
    cr.set_source_rgba(*rgba)
    cr.move_to(x, y)
    cr.show_text(s)
    return ext.x_advance


def shadow(cr, x, y, w, h, r, strength=1.0):
    for i in range(8, 0, -1):
        cr.set_source_rgba(0, 0, 0, 0.035 * strength)
        rrect(cr, x - i, y - i + 3, w + 2 * i, h + 2 * i, r + i)
        cr.fill()


def wallpaper(cr, dim=0.0):
    x, y, w, h = SCREEN
    cr.save()
    rrect(cr, x, y, w, h, 12)
    cr.clip()
    g = cairo.LinearGradient(x, y, x + w, y + h)
    g.add_color_stop_rgb(0.0, 0.16, 0.20, 0.42)
    g.add_color_stop_rgb(0.55, 0.42, 0.25, 0.62)
    g.add_color_stop_rgb(1.0, 0.85, 0.42, 0.48)
    cr.set_source(g)
    cr.paint()
    # Soft shapes, like a GNOME wallpaper.
    for cx, cy, rad, col in [(x + w * 0.22, y + h * 0.95, 190, (0.30, 0.75, 0.80, 0.35)),
                             (x + w * 0.85, y + h * 0.10, 170, (1.0, 0.70, 0.45, 0.30)),
                             (x + w * 0.55, y + h * 0.55, 120, (0.55, 0.40, 0.95, 0.25))]:
        rg = cairo.RadialGradient(cx, cy, 0, cx, cy, rad)
        rg.add_color_stop_rgba(0, *col)
        rg.add_color_stop_rgba(1, col[0], col[1], col[2], 0)
        cr.set_source(rg)
        cr.paint()
    if dim:
        cr.set_source_rgba(0.05, 0.05, 0.08, 0.55 * dim)
        cr.paint()
    cr.restore()


def top_bar(cr, opacity=1.0):
    x, y, w, _ = SCREEN
    text(cr, 'Dec 17   9:41', x + 12, y + 15, 9, (1, 1, 1, 0.85 * opacity), cairo.FONT_WEIGHT_BOLD)
    cr.set_source_rgba(1, 1, 1, 0.9 * opacity)
    rrect(cr, x + w / 2 - 12, y + 8, 16, 5, 2.5)
    cr.fill()
    for i in range(2):
        cr.arc(x + w / 2 + 10 + i * 7, y + 10.5, 2, 0, 2 * math.pi)
        cr.set_source_rgba(1, 1, 1, 0.5 * opacity)
        cr.fill()
    for i in range(3):
        cr.arc(x + w - 40 + i * 12, y + 10.5, 3.2, 0, 2 * math.pi)
        cr.set_source_rgba(1, 1, 1, 0.8 * opacity)
        cr.fill()


DOCK_COLORS = [(0.30, 0.55, 0.95), (0.98, 0.75, 0.25), (0.35, 0.80, 0.55), (0.92, 0.38, 0.40),
               (0.62, 0.45, 0.95)]


def dock(cr, opacity=1.0):
    x, y, w, h = SCREEN
    n = len(DOCK_COLORS)
    dw, dh = 26 + n * 30 + 34, 40
    dx, dy = x + w / 2 - dw / 2, y + h - dh - 8
    cr.push_group()
    cr.set_source_rgba(0.12, 0.12, 0.16, 0.62)
    rrect(cr, dx, dy, dw, dh, 13)
    cr.fill_preserve()
    cr.set_source_rgba(1, 1, 1, 0.12)
    cr.set_line_width(1)
    cr.stroke()
    for i, col in enumerate(DOCK_COLORS):
        ix = dx + 13 + i * 30
        g = cairo.LinearGradient(0, dy + 7, 0, dy + 33)
        g.add_color_stop_rgb(0, *[min(1, c + 0.15) for c in col])
        g.add_color_stop_rgb(1, *col)
        cr.set_source(g)
        rrect(cr, ix, dy + 7, 24, 24, 6)
        cr.fill()
    # A pinned folder.
    fx = dx + 13 + n * 30 + 6
    cr.set_source_rgba(0.45, 0.65, 0.95, 1)
    rrect(cr, fx, dy + 10, 24, 19, 3)
    cr.fill()
    cr.set_source_rgba(0.55, 0.75, 1.0, 1)
    rrect(cr, fx, dy + 13, 24, 16, 3)
    cr.fill()
    cr.pop_group_to_source()
    cr.paint_with_alpha(opacity)


def window(cr, x, y, w, h, title, kind='doc', active=False, pressed=False, files=None, faded=None):
    shadow(cr, x, y, w, h, 9, 1.3 if active else 0.8)
    cr.set_source_rgb(*WIN_BG)
    rrect(cr, x, y, w, h, 9)
    cr.fill()
    cr.save()
    rrect(cr, x, y, w, h, 9)
    cr.clip()
    cr.set_source_rgb(*(WIN_HEAD if active else (0.17, 0.17, 0.19)))
    cr.rectangle(x, y, w, 24)
    cr.fill()
    cr.restore()
    text(cr, title, x + w / 2, y + 16, 9, (1, 1, 1, 0.9 if active else 0.5),
         cairo.FONT_WEIGHT_BOLD, 'center')
    cr.arc(x + w - 13, y + 12, 6, 0, 2 * math.pi)
    cr.set_source_rgba(1, 1, 1, 0.12)
    cr.fill()
    cr.set_source_rgba(1, 1, 1, 0.7 if active else 0.4)
    cr.set_line_width(1.2)
    cr.move_to(x + w - 15.5, y + 9.5)
    cr.line_to(x + w - 10.5, y + 14.5)
    cr.move_to(x + w - 10.5, y + 9.5)
    cr.line_to(x + w - 15.5, y + 14.5)
    cr.stroke()
    if kind == 'doc':
        for i, lw in enumerate([0.55, 0.8, 0.7, 0.75, 0.45]):
            cr.set_source_rgb(*WIN_LINE)
            rrect(cr, x + 14, y + 38 + i * 13, (w - 28) * lw, 5, 2.5)
            cr.fill()
        bx, by, bw, bh = doc_button(x, y, w, h)
        if pressed:
            cr.set_source_rgb(*[c * 0.75 for c in ACCENT])
        else:
            cr.set_source_rgb(*ACCENT)
        rrect(cr, bx, by, bw, bh, 7)
        cr.fill()
        text(cr, 'Save', bx + bw / 2, by + 15, 9.5, (1, 1, 1, 0.95), cairo.FONT_WEIGHT_BOLD, 'center')
    elif kind == 'files':
        for f in files or []:
            if faded and f[2] == faded:
                file_icon(cr, f[0], f[1], f[2], 0.35)
            else:
                file_icon(cr, f[0], f[1], f[2])


def doc_button(x, y, w, h):
    return x + 14, y + h - 36, 62, 22


FILE_COLORS = {'pdf': (0.92, 0.36, 0.36), 'img': (0.35, 0.72, 0.95), 'doc': (0.36, 0.61, 0.96),
               'zip': (0.95, 0.72, 0.30), 'mus': (0.65, 0.48, 0.95)}


def file_icon(cr, x, y, kind, alpha=1.0, label=True):
    col = FILE_COLORS[kind]
    cr.push_group()
    cr.set_source_rgb(0.93, 0.93, 0.95)
    cr.move_to(x, y)
    cr.line_to(x + 18, y)
    cr.line_to(x + 26, y + 8)
    cr.line_to(x + 26, y + 32)
    cr.line_to(x, y + 32)
    cr.close_path()
    cr.fill()
    cr.set_source_rgb(0.78, 0.78, 0.82)
    cr.move_to(x + 18, y)
    cr.line_to(x + 18, y + 8)
    cr.line_to(x + 26, y + 8)
    cr.close_path()
    cr.fill()
    cr.set_source_rgb(*col)
    rrect(cr, x + 4, y + 17, 18, 10, 2)
    cr.fill()
    if label:
        cr.set_source_rgba(1, 1, 1, 0.35)
        rrect(cr, x - 3, y + 37, 32, 4, 2)
        cr.fill()
    cr.pop_group_to_source()
    cr.paint_with_alpha(alpha)


CURSOR = [(0, 0), (0, 16.5), (4.2, 12.6), (7.0, 19.0), (9.6, 17.9), (6.9, 11.6), (12.2, 11.6)]


def cursor(cr, x, y, scale=1.0, alpha=1.0):
    cr.push_group()
    for dx, dy, col, lw in [(1, 2, (0, 0, 0, 0.35), 0), (0, 0, (1, 1, 1, 1), 3.2), (0, 0, (0.08, 0.08, 0.09, 1), 0)]:
        cr.new_path()
        for i, (px, py) in enumerate(CURSOR):
            fn = cr.move_to if i == 0 else cr.line_to
            fn(x + dx + px * scale, y + dy + py * scale)
        cr.close_path()
        cr.set_source_rgba(*col)
        if lw:
            cr.set_line_width(lw * scale / 1.6 + 0.6)
            cr.set_line_join(cairo.LINE_JOIN_ROUND)
            cr.stroke_preserve()
        cr.fill()
    cr.pop_group_to_source()
    cr.paint_with_alpha(alpha)


def ripple(cr, t, x, y, at, length=0.35):
    if not at <= t < at + length:
        return
    v = (t - at) / length
    cr.arc(x, y, lerp(4, 18, v), 0, 2 * math.pi)
    cr.set_source_rgba(1, 1, 1, 0.8 * (1 - v))
    cr.set_line_width(2)
    cr.stroke()


def caption(cr, title, subtitle, alpha):
    cr.push_group()
    cr.arc(36, 30, 5, 0, 2 * math.pi)
    cr.set_source_rgb(*ACCENT)
    cr.fill()
    adv = text(cr, title, 50, 35, 15, (1, 1, 1, 0.96), cairo.FONT_WEIGHT_BOLD)
    text(cr, subtitle, 50 + adv + 12, 35, 12, (1, 1, 1, 0.55))
    cr.pop_group_to_source()
    cr.paint_with_alpha(alpha)


def progress_dots(cr, t):
    for i in range(3):
        active = int(t // BEAT) % 3 == i
        cr.set_source_rgba(1, 1, 1, 0.85 if active else 0.25)
        rrect(cr, W - 36 - (2 - i) * 16 - (10 if active else 0), 27, 20 if active else 8, 6, 3)
        cr.fill()


# ---- beats (u: seconds into the beat) -------------------------------------------

def beat_bring_forward(cr, u):
    wallpaper(cr)
    top_bar(cr)
    dock(cr)
    a = (78, 104, 250, 190)     # behind, its Save button uncovered
    b = (250, 128, 290, 190)
    bx, by, bw, bh = doc_button(*a)
    target = (bx + 22, by + 12)
    home = (470, 330)
    x, y = path(u, [(0.15, *home), (0.75, *target), (2.0, *target), (2.5, *home)])
    raised = u >= 0.95
    pressed = between(u, 1.55, 1.8)
    wa = lambda: window(cr, *a, 'Notes', 'doc', active=raised, pressed=pressed)
    wb = lambda: window(cr, *b, 'Report.pdf', 'doc', active=not raised)
    if raised:
        wb()
        wa()
    else:
        wa()
        wb()
    # "Raised, not clicked": an up arrow over the window.
    if between(u, 0.95, 1.45):
        v = (u - 0.95) / 0.5
        cr.set_source_rgba(1, 1, 1, 0.9 * (1 - v))
        cr.set_line_width(2.5)
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        ax, ay = a[0] + a[2] / 2, a[1] - 8 - 10 * v
        cr.move_to(ax - 8, ay + 6)
        cr.line_to(ax, ay - 2)
        cr.line_to(ax + 8, ay + 6)
        cr.stroke()
    ripple(cr, u, *target, 0.95)
    ripple(cr, u, *target, 1.55)
    cursor(cr, x, y)


FILES_BACK = [(118, 150, 'img'), (160, 150, 'pdf'), (202, 150, 'doc'), (118, 205, 'zip'), (160, 205, 'mus')]


def beat_drag(cr, u):
    wallpaper(cr)
    top_bar(cr)
    dock(cr)
    back = (96, 100, 240, 190)
    front = (262, 120, 280, 200)
    grab_file = FILES_BACK[0]
    grab = (grab_file[0] + 13, grab_file[1] + 16)
    drop = (420, 200)
    home = (480, 335)
    x, y = path(u, [(0.1, *home), (0.6, *grab), (0.8, *grab), (1.7, *drop), (1.95, *drop), (2.5, *home)])
    dragging = between(u, 0.8, 1.85)
    landed = u >= 1.85
    window(cr, *back, 'Downloads', 'files', active=False, files=FILES_BACK,
           faded='img' if dragging else None)
    front_files = [(300, 160, 'doc'), (342, 160, 'pdf')]
    if landed:
        front_files.append((drop[0] - 13, 160 + 0 * seg(u, 1.85, 2.1), 'img'))
    window(cr, *front, 'Project', 'files', active=True, files=[])
    for fx, fy, k in front_files:
        alpha = seg(u, 1.85, 2.05) if (k == 'img') else 1.0
        file_icon(cr, fx, fy, k, alpha)
    if dragging or between(u, 1.85, 1.95):
        # Drop target highlight on the front window.
        hl = seg(u, 1.2, 1.5) * (1 - seg(u, 1.85, 2.0))
        cr.set_source_rgba(*ACCENT, 0.9 * hl)
        cr.set_line_width(2)
        rrect(cr, front[0] + 1, front[1] + 1, front[2] - 2, front[3] - 2, 9)
        cr.stroke()
    if dragging:
        file_icon(cr, x - 20, y - 22, 'img', 0.92, label=False)
        # A small "+" badge.
        cr.arc(x + 10, y - 22, 6, 0, 2 * math.pi)
        cr.set_source_rgb(*ACCENT)
        cr.fill()
        cr.set_source_rgb(1, 1, 1)
        cr.set_line_width(1.6)
        cr.move_to(x + 7, y - 22)
        cr.line_to(x + 13, y - 22)
        cr.move_to(x + 10, y - 25)
        cr.line_to(x + 10, y - 19)
        cr.stroke()
    ripple(cr, u, *grab, 0.8)
    ripple(cr, u, *drop, 1.85)
    cursor(cr, x, y)


def video(cr, x, y, w, h, u):
    shadow(cr, x, y, w, h, 10, 1.6)
    cr.save()
    rrect(cr, x, y, w, h, 10)
    cr.clip()
    g = cairo.LinearGradient(x, y, x, y + h)
    g.add_color_stop_rgb(0, 0.98, 0.66, 0.42)
    g.add_color_stop_rgb(0.55, 0.88, 0.40, 0.50)
    g.add_color_stop_rgb(1, 0.25, 0.18, 0.40)
    cr.set_source(g)
    cr.paint()
    cr.arc(x + w * 0.68, y + h * 0.42, h * 0.16, 0, 2 * math.pi)
    cr.set_source_rgba(1, 0.92, 0.7, 0.95)
    cr.fill()
    for k, (hh, col) in enumerate([(0.55, (0.35, 0.22, 0.45)), (0.7, (0.2, 0.14, 0.3))]):
        cr.move_to(x, y + h)
        for i in range(7):
            px = x + w * i / 6
            py = y + h * (hh + 0.12 * math.sin(i * 1.7 + k * 2 + u * 0.6))
            cr.line_to(px, py)
        cr.line_to(x + w, y + h)
        cr.close_path()
        cr.set_source_rgb(*col)
        cr.fill()
    cr.set_source_rgba(1, 1, 1, 0.3)
    rrect(cr, x + 10, y + h - 12, w - 20, 3, 1.5)
    cr.fill()
    cr.set_source_rgba(1, 1, 1, 0.95)
    rrect(cr, x + 10, y + h - 12, (w - 20) * (0.3 + 0.1 * u / BEAT), 3, 1.5)
    cr.fill()
    cr.restore()


def beat_pip_shake(cr, u):
    ov = seg(u, 0.15, 0.6) * (1 - seg(u, 1.35, 1.75))
    wallpaper(cr, dim=ov)
    top_bar(cr, 1 - 0.6 * ov)
    sx, sy, sw, sh = SCREEN
    # Workspace strip.
    if ov > 0:
        for i in range(3):
            tw, th = 64, 36
            tx = sx + sw / 2 - (3 * tw + 2 * 10) / 2 + i * (tw + 10)
            ty = sy + 26 - 8 * (1 - ov)
            cr.set_source_rgba(1, 1, 1, (0.20 if i else 0.32) * ov)
            rrect(cr, tx, ty, tw, th, 5)
            cr.fill()
            if i == 0:
                cr.set_source_rgba(*ACCENT, 0.9 * ov)
                cr.set_line_width(1.5)
                rrect(cr, tx - 1, ty - 1, tw + 2, th + 2, 6)
                cr.stroke()
    # Two windows that shrink into the overview.
    s = lerp(1.0, 0.72, ov)
    cx, cy = sx + sw / 2, sy + sh / 2 + 14 * ov
    for (x, y, w, h, title, kind) in [(92, 108, 250, 180, 'Notes', 'doc'), (300, 124, 250, 180, 'Downloads', 'files')]:
        wx = cx + (x - cx) * s + (-14 if x < cx else 14) * ov
        wy = cy + (y - cy) * s
        window(cr, wx, wy, w * s, h * s, title, kind, active=kind == 'files',
               files=[(wx + 22 * s + i * 42 * s, wy + 44 * s, k) for i, k in enumerate(['img', 'pdf', 'doc'])]
               if kind == 'files' else None)
    dock(cr)
    # The PiP video floats above all of it, overview included.
    vw, vh = 150, 86
    video(cr, sx + sw - vw - 18, sy + 30 + 24 * ov, vw, vh, u)
    # Shake to find the pointer.
    base = (372, 300)
    shake = seg(u, 1.75, 1.85) * (1 - seg(u, 2.3, 2.45))
    if u < 1.75:
        x, y = path(u, [(0.0, 470, 330), (1.6, *base)])
    else:
        k = clamp((u - 1.75) / 0.55)
        amp = 46 * math.sin(math.pi * k) if u < 2.3 else 0
        x = base[0] + amp * math.sin(k * 2 * math.pi * 3.2)
        y = base[1] + amp * 0.25 * math.sin(k * 2 * math.pi * 6.4)
        x, y = path(u, [(2.3, x, y), (2.75, 470, 330)]) if u >= 2.3 else (x, y)
    big = 1 + 2.4 * seg(u, 1.95, 2.15) * (1 - seg(u, 2.3, 2.6))
    del shake
    cursor(cr, x, y, scale=big)


BEATS = [
    (beat_bring_forward, 'Bring Forward', 'first click raises, second click acts'),
    (beat_drag, 'Drag from background', 'the source window stays behind'),
    (beat_pip_shake, 'Picture-in-picture', 'floats over the overview · shake to find'),
]


def draw_beat(cr, i, u):
    cr.save()
    rrect(cr, *SCREEN, 12)
    cr.clip()
    BEATS[i][0](cr, u)
    cr.restore()


def frame(t):
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W * SCALE, H * SCALE)
    cr = cairo.Context(surf)
    cr.scale(SCALE, SCALE)
    # Card.
    rrect(cr, 0, 0, W, H, 22)
    g = cairo.LinearGradient(0, 0, 0, H)
    g.add_color_stop_rgb(0, 0.11, 0.115, 0.14)
    g.add_color_stop_rgb(1, *CARD_BG)
    cr.set_source(g)
    cr.fill()
    i = int(t // BEAT) % 3
    u = t - i * BEAT
    cr.push_group()
    draw_beat(cr, i, u)
    cur = cr.pop_group()
    # Crossfade into the next beat at the end of this one.
    if u > BEAT - FADE:
        nxt_i = (i + 1) % 3
        cr.push_group()
        draw_beat(cr, nxt_i, 0)
        nxt = cr.pop_group()
        v = ease((u - (BEAT - FADE)) / FADE)
        cr.set_source(cur)
        cr.paint_with_alpha(1 - v)
        cr.set_source(nxt)
        cr.paint_with_alpha(v)
    else:
        cr.set_source(cur)
        cr.paint()
    # Screen bezel.
    cr.set_source_rgba(1, 1, 1, 0.10)
    cr.set_line_width(1)
    rrect(cr, SCREEN[0] - 0.5, SCREEN[1] - 0.5, SCREEN[2] + 1, SCREEN[3] + 1, 12.5)
    cr.stroke()
    # Captions: the old one fades out, then the new one fades in.
    if u > BEAT - FADE:
        v = (u - (BEAT - FADE)) / FADE
        if v < 0.5:
            caption(cr, *BEATS[i][1:], 1 - 2 * v)
        else:
            caption(cr, *BEATS[(i + 1) % 3][1:], 2 * v - 1)
    else:
        caption(cr, *BEATS[i][1:], 1.0)
    progress_dots(cr, t)
    return surf


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--quality', type=int, default=82)
    args = ap.parse_args()
    out = os.path.join(ROOT, 'docs/media')
    os.makedirs(os.path.join(out, 'masters'), exist_ok=True)
    os.makedirs(os.path.join(ROOT, '_work/media/sheets'), exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='turtle-windows-', dir=os.path.join(ROOT, '_work/media'))
    n = int(DURATION * FPS)
    for k in range(n):
        frame(k / FPS).write_to_png(os.path.join(tmp, f'{k:05d}.png'))
    ff = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-framerate', str(FPS),
          '-i', os.path.join(tmp, '%05d.png')]
    master = os.path.join(out, 'masters', 'windows.webm')
    webp = os.path.join(out, 'windows.webp')
    # The card's corners are transparent: keep alpha in both.
    subprocess.run(ff + ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', '24', '-b:v', '0',
                         '-row-mt', '1', '-auto-alt-ref', '0', master], check=True)
    subprocess.run(ff + ['-vf', f'scale={W}:-2:flags=lanczos', '-c:v', 'libwebp_anim', '-lossless', '0',
                         '-quality', str(args.quality), '-compression_level', '6', '-loop', '0',
                         '-pix_fmt', 'yuva420p', webp], check=True)
    picks = [int(i * (n - 1) / 7) for i in range(8)]
    thumbs = [Image.open(os.path.join(tmp, f'{i:05d}.png')).convert('RGBA').resize((480, 300), Image.LANCZOS)
              for i in picks]
    sheet = Image.new('RGB', (4 * 484 + 4, 2 * 304 + 4), (240, 240, 240))
    for j, th in enumerate(thumbs):
        sheet.paste(th, (4 + (j % 4) * 484, 4 + (j // 4) * 304), th)
        ImageDraw.Draw(sheet).text((8 + (j % 4) * 484, 6 + (j // 4) * 304), f'{picks[j] / FPS:.1f}s',
                                   fill=(255, 0, 0))
    sheet.save(os.path.join(ROOT, '_work/media/sheets/windows.png'))
    shutil.rmtree(tmp)
    print(f'windows: {n / FPS:.1f}s, {webp} ({os.path.getsize(webp) / 1e6:.2f} MB), '
          f'{master} ({os.path.getsize(master) / 1e6:.2f} MB)')


if __name__ == '__main__':
    main()
