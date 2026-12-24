#!/usr/bin/env python3
# Draws the Tips pictures: one animated SVG per tip, played by the Tips app
# (tipPicture.js, Gtk.Svg) and by turtleos.org (the browser).
#
# Style ("Spot"): gray outlines, flat, few details, and the accent color only
# on the one thing to look at right now.
#
# The files hold no colors, only class names (see COLOR CLASSES), so the app
# paints them with the user's accent color and light or dark, and the website
# with its own CSS. GTK plays a subset of SVG, so keep to what is used here:
#  - movement is <animate> and <animateTransform>, never CSS;
#  - no <style> in the file (it would win over the app's colors);
#  - begin="0s" on every animation: the player rewrites it to start partway;
#  - no aria-* or data-* attributes (GTK reports them as errors). Lengths and
#    step times go to pictures.json instead.
#
# To add a picture, write a function with @picture. `steps` are the seconds
# where each of the tip's numbered steps starts, `still` the most telling
# moment, shown while the picture isn't playing. All times are in seconds.
#
#   python3 make-pictures.py                    draw them all, next to this file
#   gjs -m view-pictures.js [name...]           look at them in a GTK window
#
# Needs only Python. Commit the generated files along with this script.

import json
import sys
from pathlib import Path

W, H = 320, 180
STROKE = 2
FONT = 'Adwaita Sans, Inter, Cantarell, sans-serif'
EASE = '.4 0 .2 1'

# COLOR CLASSES
#   canvas        behind everything
#   box           a window or popup: surface inside, ink outline
#   surface       hides what is behind it
#   line          an ink outline with nothing inside
#   ink, soft     solid shapes, dark and light gray
#   text          words
#   hot           the thing to look at, in the accent color
#   hot-line      an outline in the accent color
#   on-hot, on-hot-line      a shape or an outline on top of hot
#   off           a screen that is off
#   pointer, pointer-edge    the mouse pointer and the gap around it

PICTURES = {}


def picture(name, *, steps, still, length=6):
    def register(draw):
        PICTURES[name] = {'draw': draw, 'length': length, 'still': still, 'steps': steps}
        return draw
    return register


def num(value):
    """A number as short as it gets: 2.50 is 2.5, 3.00 is 3."""
    return f'{value:.2f}'.rstrip('0').rstrip('.') if value else '0'


def pair(point):
    return ' '.join(num(v) for v in point) if isinstance(point, tuple) else num(point)


# ---- shapes that don't move -----------------------------------------------

def rect(x, y, w, h, radius, cls, more='', inside=''):
    attrs = f'x="{num(x)}" y="{num(y)}" width="{num(w)}" height="{num(h)}" rx="{num(radius)}" class="{cls}"{more}'
    return f'<rect {attrs}>{inside}</rect>' if inside else f'<rect {attrs}/>'


def box(x, y, w, h, radius):
    return rect(x, y, w, h, radius, 'box', f' stroke-width="{STROKE}"')


def bar(x, y, w, h, cls='ink'):
    """A line of text, or a block when it is tall."""
    return rect(x, y, w, h, min(1, h / 2), cls)


def line(d, width=STROKE, cls='line'):
    return f'<path d="{d}" class="{cls}" stroke-width="{num(width)}"/>'


def shape(d, cls):
    return f'<path d="{d}" class="{cls}"/>'


def circle(x, y, r, cls):
    return f'<circle cx="{num(x)}" cy="{num(y)}" r="{num(r)}" class="{cls}"/>'


def words(x, y, size, text, cls='text', anchor=None):
    place = f' text-anchor="{anchor}"' if anchor else ''
    return f'<text x="{num(x)}" y="{num(y)}" font-size="{num(size)}"{place} class="{cls}">{text}</text>'


def at(x, y, *body):
    return f'<g transform="translate({num(x)} {num(y)})">{"".join(body)}</g>'


def window(w, h, content='blocks'):
    """A window at 0, 0 with blocks, a photo, a chart or text in it."""
    title = min(12, h * 0.17)
    x, inner = w * 0.07, w * 0.86
    y, tall = title + (h - title) * 0.14, (h - title) * 0.72
    s = [box(0, 0, w, h, 5),
         line(f'M0 {num(title)}h{num(w)}', STROKE * 0.7),
         line(f'M{num(w - 9)} {num(title / 2 - 2)}l4 4m0 -4l-4 4', STROKE * 0.7)]
    if content == 'blocks':
        s.append(bar(x, y, inner * 0.5, max(3, tall * 0.09)))
        for i in range(3):
            s.append(rect(x + i * (inner + 5) / 3, y + tall * 0.27, (inner - 10) / 3, tall * 0.62, 2, 'soft'))
    elif content == 'photo':
        s.append(circle(x + inner * 0.76, y + tall * 0.2, tall * 0.11, 'soft'))
        s.append(shape(f'M{num(x)} {num(y + tall)}l{num(inner * 0.32)} {num(-tall * 0.68)}'
                       f'l{num(inner * 0.22)} {num(tall * 0.4)}l{num(inner * 0.15)} {num(-tall * 0.2)}'
                       f'l{num(inner * 0.31)} {num(tall * 0.48)}z', 'hot'))
    elif content == 'chart':
        for i, share in enumerate((0.5, 0.8, 0.62, 1)):
            s.append(rect(x + i * inner / 4, y + tall * (1 - share), inner * 0.17, tall * share, 1.5, 'soft'))
    elif content == 'text':
        s.append(bar(x, y, inner * 0.5, 5))
        s += [bar(x, y + 14 + i * 9, inner * share, 4, 'soft') for i, share in enumerate((1, 0.8))]
    return ''.join(s)


def dock(running=(0, 3, 1, 0, 0), hot=1):
    """The dock: five apps, `running` windows (dots) each."""
    s = [box(0, 0, 138, 30, 8)]
    for i, count in enumerate(running):
        x = 11 + i * 25
        s.append(rect(x, 6, 16, 16, 3.5, 'hot' if i == hot else 'soft'))
        s += [circle(x + 8 + (j - (count - 1) / 2) * 4, 26, 1.2, 'ink') for j in range(count)]
    return ''.join(s)


# ---- movement ---------------------------------------------------------------

class Scene:
    """Movement for one picture. Tracks are [(second, value), ...], eased.

    A value is a number, or (x, y) for a move. A track holds its first value
    before it starts and its last value until the picture repeats."""

    def __init__(self, name, length):
        self.name = name
        self.length = length
        self.clips = 0

    def _timing(self, track):
        track = list(track)
        if track[0][0] > 0:
            track.insert(0, (0, track[0][1]))
        if track[-1][0] < self.length:
            track.append((self.length, track[-1][1]))
        times = [f'{t / self.length:.4f}'.rstrip('0').rstrip('.') if t else '0' for t, _ in track]
        return (f'begin="0s" dur="{num(self.length)}s" repeatCount="indefinite" calcMode="spline" '
                f'keyTimes="{";".join(times)}" values="{";".join(pair(v) for _, v in track)}" '
                f'keySplines="{";".join([EASE] * (len(track) - 1))}"')

    def animate(self, attribute, *track):
        """Changes an attribute of the shape it is put inside of."""
        return f'<animate attributeName="{attribute}" {self._timing(track)}/>'

    def _transform(self, kind, track, body):
        return (f'<g transform="{kind}({pair(track[0][1])})">'
                f'<animateTransform attributeName="transform" type="{kind}" {self._timing(track)}/>'
                f'{"".join(body)}</g>')

    def move(self, track, *body):
        return self._transform('translate', track, body)

    def scale(self, track, *body):
        return self._transform('scale', track, body)

    def fade(self, track, *body):
        return f'<g opacity="{pair(track[0][1])}">{self.animate("opacity", *track)}{"".join(body)}</g>'

    def shown(self, start, end, *body, fade=0.2):
        """Visible from start to end, faded in and out."""
        return self.fade([(0, 0), (start, 0), (start + fade, 1), (end, 1), (end + fade, 0)], *body)

    def popup(self, start, end, *body):
        """Shown, rising into place a little."""
        return self.shown(start, end, self.move([(0, (0, 6)), (start, (0, 6)), (start + 0.3, (0, 0))], *body))

    def clip(self, x, y, w, h, radius, *body):
        """Cuts body off at a rounded rectangle. (The id carries the
        picture's name: the website puts several in one page.)"""
        self.clips += 1
        name = f'{self.name}-clip{self.clips}'
        return (f'<clipPath id="{name}"><rect x="{num(x)}" y="{num(y)}" width="{num(w)}" '
                f'height="{num(h)}" rx="{num(radius)}"/></clipPath>'
                f'<g clip-path="url(#{name})">{"".join(body)}</g>')

    def typed(self, x, y, size, stages, start, end, every=0.2):
        """Words being typed: `stages` are what is there after each key."""
        s = []
        for i, text in enumerate(stages):
            on = start + i * every
            off = on + every if i < len(stages) - 1 else end
            s.append(self.fade([(0, 0), (on, 0), (on + 0.02, 1), (off, 1), (off + 0.02, 0)],
                               words(x, y, size, text)))
        return ''.join(s)

    def pointer(self, *track):
        d = 'M0 0v16.5l4.4 -3.85l3.3 7.15l2.9 -1.3l-3.3 -6.95l5.7 -.45z'
        return self.move(track, line(d, 4, 'pointer-edge'), shape(d, 'pointer'))

    def click(self, x, y, time):
        """A ring that grows from where the pointer clicked."""
        return (f'<circle cx="{num(x)}" cy="{num(y)}" r="3" class="hot-line" stroke-width="{STROKE}" opacity="0">'
                + self.animate('r', (0, 3), (time, 3), (time + 0.45, 15), (time + 0.47, 3))
                + self.animate('opacity', (0, 0), (time - 0.02, 0), (time, 0.9), (time + 0.45, 0))
                + '</circle>')

    def keycap(self, x, y, w, label, time):
        """A key, pressed at `time`."""
        glow = self.animate('opacity', (0, 0), (time, 0), (time + 0.12, 1), (time + 0.4, 1), (time + 0.65, 0))
        return at(x, y, self.move(
            [(0, (0, 0)), (time, (0, 0)), (time + 0.12, (0, 2.5)), (time + 0.35, (0, 2.5)), (time + 0.5, (0, 0))],
            box(0, 0, w, 21, 4.5),
            rect(0, 0, w, 21, 4.5, 'hot', ' opacity="0"', glow),
            words(w / 2, 14.5, 10.5, label, anchor='middle')))

    def fingers(self, start, came_from, went_to):
        """Three fingers on the touchpad, moving by (x, y) offsets."""
        tips = ''.join(circle(145 + x, 148 + y, 6, 'hot') for x, y in ((0, 6), (15, 0), (30, 4)))
        return self.fade([(0, 0), (start, 0), (start + 0.2, 1), (start + 1.3, 1), (start + 1.55, 0)],
                         self.move([(0, came_from), (start + 0.4, came_from), (start + 1.2, went_to)], tips))


SCREEN = (62, 12, 196, 102)
TOUCHPAD = box(108, 124, 104, 48, 7)


def on_screen(s, *body):
    x, y, w, h = SCREEN
    return box(x, y, w, h, 7) + s.clip(x + 2, y + 2, w - 4, h - 4, 5, *body)


def search_box(s, start, end):
    """Spotlight's search field."""
    return s.popup(start, end, box(76, 24, 168, 30, 8),
                   line('M94 37.5a5 5 0 1 0 0 .1M92.5 41.5l4 4', STROKE * 0.9))


# ---- the pictures -------------------------------------------------------------

@picture('window-picker', steps=[0.2, 1.9], still=2.7)
def window_picker(s):
    return [
        at(176, 24, window(116, 82, 'text')),
        s.fade([(0, 0), (3.2, 0), (3.35, 1), (5.4, 1), (5.7, 0)],
               s.move([(0, (135, 88)), (3.2, (135, 88)), (3.75, (50, 16))],
                      s.scale([(0, 0.32), (3.2, 0.32), (3.75, 1)], window(166, 112, 'photo')))),
        s.shown(1.3, 3.1, s.move(
            [(0, (0, 8)), (1.3, (0, 8)), (1.6, (0, 0))],
            at(62, 82, box(0, 0, 196, 54, 8),
               rect(66, 5, 64, 44, 6, 'soft', ' opacity="0"', s.animate('opacity', (0, 0), (2.4, 0), (2.6, 1))),
               at(10, 11, window(50, 33, 'chart')),
               at(73, 11, window(50, 33, 'photo')),
               at(136, 11, window(50, 33, 'chart'))))),
        at(91, 143, dock()),
        s.click(135, 157, 1.2),
        s.click(160, 112, 3),
        s.pointer((0, (262, 118)), (0.4, (262, 118)), (1.05, (135, 157)), (1.9, (135, 157)),
                  (2.5, (160, 112)), (3.6, (160, 112)), (5, (262, 118))),
    ]


@picture('window-pull-out', steps=[0.2, 1.9, 3.9], still=3.35, length=6.5)
def window_pull_out(s):
    return [
        s.shown(1.3, 4.1, s.move(
            [(0, (0, 8)), (1.3, (0, 8)), (1.6, (0, 0))],
            at(62, 82, box(0, 0, 196, 54, 8),
               at(10, 11, window(50, 33, 'chart')),
               s.fade([(0, 1), (2.75, 1), (2.9, 0)], at(73, 11, window(50, 33, 'photo'))),
               at(136, 11, window(50, 33, 'chart'))))),
        at(91, 143, dock()),
        s.fade([(0, 0), (2.7, 0), (2.8, 1), (5.9, 1), (6.2, 0)],
               s.move([(0, (135, 93)), (2.75, (135, 93)), (3.8, (85, 14))],
                      s.scale([(0, 0.33), (2.75, 0.33), (3.8, 1)], window(150, 100, 'photo')))),
        s.click(135, 157, 1.2),
        s.click(160, 112, 2.55),
        s.pointer((0, (262, 118)), (0.4, (262, 118)), (1.05, (135, 157)), (1.8, (135, 157)),
                  (2.45, (160, 112)), (2.75, (160, 112)), (3.8, (160, 70)), (4.3, (160, 70)), (5.5, (262, 118))),
    ]


@picture('search', steps=[0.2, 1.3, 2.8], still=2.4)
def search(s):
    return [
        s.fade([(0, 0), (3.3, 0), (3.5, 1), (5.4, 1), (5.7, 0)],
               s.move([(0, (110, 60)), (3.3, (110, 60)), (3.8, (88, 16))],
                      s.scale([(0, 0.7), (3.3, 0.7), (3.8, 1)], window(144, 108, 'chart')))),
        search_box(s, 0.9, 3.2),
        s.typed(104, 44, 14, ['c', 'ca', 'cal'], 1.4, 3.3, every=0.25),
        s.shown(1.5, 3.2,
                box(76, 62, 168, 58, 8),
                rect(82, 68, 156, 22, 6, 'hot'),
                rect(89, 73, 12, 12, 3, 'ink'), bar(110, 76.5, 62, 5),
                rect(89, 99, 12, 12, 3, 'soft'), bar(110, 102.5, 48, 5, 'soft')),
        s.shown(0.25, 2, s.keycap(100, 146, 50, 'Super', 0.6), s.keycap(158, 146, 62, 'Space', 0.7)),
        s.shown(2.4, 4.4, s.keycap(134, 146, 52, 'Enter', 2.8)),
    ]


@picture('math', steps=[0.2, 2.6, 4.9], still=1.95, length=7)
def math(s):
    def answer(start, end, text, *more):
        return s.shown(
            start, end,
            box(76, 62, 168, 58, 8),
            rect(82, 68, 156, 22, 6, 'hot'),
            # a calculator: a frame, its display and two rows of keys
            line('M89.5 73.5h11v11h-11zM92 76.5h6M92 80h0M95 80h0M98 80h0M92 82.3h0M95 82.3h0M98 82.3h0', 1.4),
            words(110, 84, 14, text), *more,
            rect(89, 99, 12, 12, 3, 'soft'), bar(110, 102.5, 48, 5, 'soft'))

    return [
        search_box(s, 0.2, 5.6),
        s.typed(104, 44, 14, ['1', '15', '15%', '15% of', '15% of 8', '15% of 80'], 0.6, 2.6, every=0.15),
        s.typed(104, 44, 14, ['5', '5k', '5km', '5km t', '5km to', '5km to m', '5km to mi'], 2.8, 5.6, every=0.13),
        answer(1.4, 2.6, '12'),
        answer(3.7, 5.6, '3.10686 mi', s.shown(5.3, 5.6, line('M220 79l4 4l7 -8'), fade=0.1)),
        s.shown(4.8, 6, s.keycap(134, 146, 52, 'Enter', 5.15)),
    ]


@picture('clipboard', steps=[0.2, 1.7, 3.3], still=2.3)
def clipboard(s):
    return [
        at(40, 10, window(240, 124, 'text')),
        s.fade([(0, 0), (4.1, 0), (4.35, 1), (5.5, 1), (5.8, 0)],
               shape('M57 122l26 -38l17 22l11 -12l24 28z', 'hot')),
        s.popup(0.9, 3, at(
            100, 34, box(0, 0, 120, 88, 7), bar(11, 9, 38, 5), line('M0 22h120', STROKE * 0.7),
            rect(6, 27, 108, 18, 5, 'hot', '', s.animate('y', (0, 27), (1.8, 27), (2.1, 46))),
            bar(13, 33.5, 70, 5),
            shape('M13 61l8 -10l5 6l3 -3l6 7z', 'ink'), bar(43, 52.5, 44, 5),
            bar(13, 72, 56, 5))),
        s.shown(0.25, 1.7, s.keycap(116, 146, 50, 'Super', 0.6), s.keycap(174, 146, 26, 'V', 0.7)),
        s.shown(2, 3.1, s.keycap(134, 146, 52, 'Enter', 2.6)),
        s.shown(3.4, 5.4, s.keycap(120, 146, 42, 'Ctrl', 3.8), s.keycap(170, 146, 26, 'V', 3.9)),
    ]


def workspace_dots(s, there, back):
    """The top bar's workspace dots, on the second one between two times."""
    def width(on, off):
        return s.animate('width', (0, on), (there, on), (there + 0.8, off), (back, off), (back + 0.8, on))
    slide = s.animate('x', (0, 20), (there, 20), (there + 0.8, 10), (back, 10), (back + 0.8, 20))
    return at(146, 0,
              rect(0, 20, 15, 5, 2.5, 'ink', '', width(15, 5)),
              rect(20, 20, 5, 5, 2.5, 'ink', '', slide + width(5, 15)))


@picture('workspaces', steps=[0.2, 3.2], still=1.15)
def workspaces(s):
    slide = [(0, (0, 0)), (0.9, (0, 0)), (1.7, (-196, 0)), (3.7, (-196, 0)), (4.5, (0, 0))]
    return [
        on_screen(s, s.move(slide,
                            at(84, 34, window(92, 62)),
                            at(150, 46, window(84, 54, 'chart')),
                            at(306, 34, window(114, 66, 'photo')))),
        workspace_dots(s, 0.9, 3.7),
        TOUCHPAD,
        s.fingers(0.4, (14, 0), (-24, 0)),
        s.fingers(3.2, (-24, 0), (14, 0)),
    ]


@picture('gestures', steps=[0.2, 3.2, 6.2], still=1.55, length=9.5)
def gestures(s):
    # Up: the windows shrink side by side, under a strip of workspaces.
    def overview(desktop, moved, size):
        spread = [(0, desktop), (0.9, desktop), (1.5, moved), (2.4, moved), (2.9, desktop)]
        shrink = [(0, 1), (0.9, 1), (1.5, size), (2.4, size), (2.9, 1)]
        return lambda body: s.move(spread, s.scale(shrink, body))

    slide = [(0, (0, 0)), (6.9, (0, 0)), (7.6, (-196, 0)), (8.4, (-196, 0)), (9.1, (0, 0))]
    apps = ''.join(rect(102 + col * 26, 40 + row * 20, 12, 12, 3, 'soft') for row in range(3) for col in range(5))
    return [
        on_screen(s,
                  s.move(slide,
                         overview((84, 34), (76, 44), 0.84)(window(92, 62)),
                         overview((150, 46), (168, 46), 0.92)(window(84, 54, 'chart')),
                         at(306, 34, window(114, 66, 'photo'))),
                  s.shown(1.1, 2.4, *(box(x, 19, 24, 14, 3) for x in (118, 148, 178)), fade=0.3),
                  s.popup(3.9, 5.5, box(92, 32, 136, 68, 7), apps)),
        s.fade([(0, 1), (0.9, 1), (1.1, 0), (2.7, 0), (2.9, 1)], workspace_dots(s, 6.9, 8.4)),
        TOUCHPAD,
        s.fingers(0.3, (0, 8), (0, -16)),
        s.fingers(3.3, (0, -16), (0, 8)),
        s.fingers(6.3, (14, 0), (-24, 0)),
    ]


@picture('pip-snap', steps=[0.2, 2.1], still=1.9)
def pip_snap(s):
    return [
        at(34, 16, window(210, 128, 'text')),
        s.move([(0, (60, 34)), (1, (60, 34)), (2.1, (142, 74)), (2.75, (222, 124)), (4.6, (222, 124)), (5.4, (60, 34))],
               box(0, 0, 82, 48, 6), rect(4, 4, 74, 40, 4, 'hot'), shape('M36 17l12 7l-12 7z', 'on-hot')),
        s.pointer((0, (150, 120)), (0.3, (150, 120)), (0.95, (102, 62)), (1, (102, 62)),
                  (2.1, (184, 102)), (3.2, (184, 102)), (4.4, (150, 120))),
    ]


# The Turtle Shell logo.
TURTLE = (
    'M3 1C1.34315 1 0 2.34315 0 4V10C0 11.6569 1.34315 13 3 13V15H5V13H8V15H10V13H13C14.6569 13 16 11.6569 16 '
    '10V8C16 6.34315 14.6569 5 13 5H11V4C11 2.34315 9.65685 1 8 1H3ZM14 10C14 10.5523 13.5523 11 13 11H3C2.44772 '
    '11 2 10.5523 2 10V4C2 3.44772 2.44772 3 3 3H8C8.55228 3 9 3.44772 9 4V7C9 7.55228 8.55229 8 8 8H6C5.44772 8 '
    '5 7.55228 5 7V6.5C5 6.22386 5.22386 6 5.5 6C5.77614 6 6 6.22386 6 6.5V7H8V6.5C8 5.11929 6.88071 4 5.5 '
    '4C4.11929 4 3 5.11929 3 6.5V7C3 8.65685 4.34315 10 6 10H8C9.65685 10 11 8.65685 11 7H13C13.5523 7 14 7.44772 '
    '14 8V10Z')


@picture('welcome', steps=[0], still=3)
def welcome(s):
    """The turtle walks along the dock, hops, and walks off."""
    walk = [(i * 0.3, (-70 + i * 23.75, 63 if i % 2 else 66)) for i in range(9)]
    walk += [(2.9, (120, 66)), (3.1, (120, 48)), (3.35, (120, 66)), (4, (120, 66))]
    walk += [(4 + i * 0.27, (120 + i * 30, 63 if i % 2 else 66)) for i in range(1, 8)]
    return [
        '<g transform="translate(-23 -14) scale(1.15)">', at(91, 137, dock((1, 2, 1, 0, 1), hot=None)), '</g>',
        s.move(walk, '<g transform="scale(5)">', shape('M1 2h9v5h5v5h-14z', 'surface'), shape(TURTLE, 'hot'), '</g>'),
    ]


# ---- more shapes ---------------------------------------------------------------

def page(x, y, cls='soft'):
    """A file, 14 x 18."""
    return at(x, y, shape('M2 0h7l5 5v11a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z', cls))


def folder(x, y, cls='soft'):
    """A folder, 18 x 15."""
    return at(x, y, shape('M2 0h5l2 2.5h7a2 2 0 0 1 2 2v8.500a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2z', cls))


def trash(x, y, cls='soft'):
    """The trash, 16 x 17."""
    return at(x, y, rect(0, 0, 16, 3, 1.5, cls),
              shape('M1.500 4.500h13l-1 10.500a2 2 0 0 1 -2 2h-7a2 2 0 0 1 -2 -2z', cls))


def speaker(x, y, cls='ink'):
    """A speaker playing sound, 14 x 12."""
    wave = {'ink': 'line', 'on-hot': 'on-hot-line'}[cls]
    return at(x, y, shape('M0 3.500h3l4.500 -3.500v12l-4.500 -3.500h-3z', cls), line('M10.500 3q2.500 3 0 6', 1.6, wave))


def headphones(x, y, cls='line'):
    """Headphones, 14 x 13."""
    solid = {'line': 'ink', 'on-hot-line': 'on-hot'}[cls]
    return at(x, y, line('M1.500 9v-2a5.500 5.500 0 0 1 11 0v2', 1.8, cls),
              rect(0, 7, 4, 6, 1.5, solid), rect(10, 7, 4, 6, 1.5, solid))


def cup(x, y, cls='line'):
    """A cup of coffee, 14 x 12."""
    return at(x, y, line('M1 4h9v4a3 3 0 0 1 -3 3h-3a3 3 0 0 1 -3 -3zM10 5h1.500a1.500 1.500 0 0 1 0 3h-1.500M4 0v1.500M7 0v1.500', 1.6, cls))


def dots(x, y, active=0, count=3):
    """Workspace dots that don't move."""
    s = []
    for i in range(count):
        w = 15 if i == active else 5
        s.append(rect(x, y, w, 5, 2.5, 'ink'))
        x += w + 5
    return ''.join(s)


def file_dock():
    """A dock of 144 x 30: three apps, a line, a folder and the trash."""
    return ''.join([box(0, 0, 144, 30, 8), *(rect(x, 7, 16, 16, 3.5, 'soft') for x in (11, 36, 61)),
                    line('M86 7v16', 1.6), folder(95, 7.5), trash(121, 6.5)])


def menu(w, *rows, hot=None):
    """A menu. A row is its words, or a width for a gray line."""
    s = [box(0, 0, w, len(rows) * 18 + 8, 6)]
    for i, row in enumerate(rows):
        y = 4 + i * 18
        if i == hot:
            s.append(rect(4, y, w - 8, 18, 4, 'hot'))
        s.append(words(11, y + 12.8, 10.5, row) if isinstance(row, str) else bar(11, y + 7, row, 4, 'soft'))
    return ''.join(s)


# ---- the dock ------------------------------------------------------------------

@picture('minimize-drag', steps=[0.2, 2, 3.7], still=2.35, length=7)
def minimize_drag(s):
    app = (160, 156)
    return [
        at(91, 143, dock((1, 0, 1, 0, 0), hot=None)),
        s.fade([(0, 0), (1.9, 0), (2.1, 1), (2.9, 1), (3.2, 0)], rect(148, 146, 24, 24, 6, 'hot')),
        s.fade([(0, 0), (4.6, 0), (4.7, 1), (5.2, 1), (5.4, 0)], rect(152, 149, 16, 16, 3.5, 'hot')),
        s.fade([(0, 1), (2.95, 1), (3.1, 0), (4.75, 0), (4.85, 1)],
               s.move([(0, (92, 20)), (1.05, (92, 20)), (1.7, (118, 82)), (2.1, (139, 118)), (2.75, (139, 118)),
                       (3.05, app), (4.7, app), (5.2, (92, 20))],
                      s.scale([(0, 1), (1.05, 1), (1.4, 0.95), (2.1, 0.3), (2.75, 0.3), (3.05, 0.06), (4.7, 0.06), (5.2, 1)],
                              window(136, 94, 'text')))),
        s.click(*app, 4.6),
        s.pointer((0, (262, 118)), (0.3, (262, 118)), (0.95, (160, 27)), (1.05, (160, 27)), (1.7, (166, 92)),
                  (2.1, app), (2.9, app), (3.6, (200, 122)), (3.9, (200, 122)), (4.45, app), (5.1, app), (6.2, (262, 118))),
    ]


def widening_dock(s, opens, closes, width, room, *items):
    """A dock in the middle that makes room for one more thing."""
    def wide(one, more):
        return (0, one), (opens, one), (opens + 0.3, more), (closes, more), (closes + 0.3, one)
    x = 160 - width / 2
    return (rect(x, 143, width, 30, 8, 'box', f' stroke-width="{STROKE}"',
                 s.animate('x', *wide(x, x - room / 2)) + s.animate('width', *wide(width, width + room)))
            + s.move(wide((x, 143), (x - room / 2, 143)), *items))


@picture('dock-folder', steps=[0.2, 3.2], still=2.2, length=6.8)
def dock_folder(s):
    slot = (193, 159)
    return [
        at(24, 12, window(150, 92, 'none'), *(folder(18 + (i % 4) * 32, 26 + i // 4 * 30) for i in range(8) if i != 1)),
        s.fade([(0, 1), (1, 1), (1.1, 0.25), (6.3, 0.25), (6.6, 1)], folder(74, 38)),
        widening_dock(s, 1.3, 6.2, 119, 25,
                      *(rect(x, 7, 16, 16, 3.5, 'soft') for x in (11, 36, 61)), line('M86 7v16', 1.6)),
        s.move([(0, (196.5, 149.5)), (1.3, (196.5, 149.5)), (1.6, (209, 149.5)), (6.2, (209, 149.5)), (6.5, (196.5, 149.5))], trash(0, 0)),
        s.shown(1.5, 2.8, line('M181 146h22v24h-22z', STROKE, 'hot-line'),
                box(150, 116, 84, 20, 6), words(192, 129.8, 10.5, 'Pin to Dock', anchor='middle')),
        s.popup(3.9, 5.8, box(142, 66, 100, 68, 7), bar(153, 75, 34, 4),
                *(page(154 + (i % 3) * 31, 86 + i // 3 * 22) for i in range(6))),
        s.fade([(0, 0), (1, 0), (1.1, 1), (6.1, 1), (6.3, 0)],
               s.move([(0, (74, 38)), (1.1, (74, 38)), (2.3, (183, 150.5)), (6.4, (183, 150.5)), (6.5, (74, 38))], folder(0, 0, 'hot'))),
        s.click(*slot, 3.8),
        s.pointer((0, (262, 100)), (0.2, (262, 100)), (0.95, (84, 47)), (1.1, (84, 47)), (2.3, slot), (4.3, slot),
                  (5, (166, 98)), (5.6, (166, 98)), (6.6, (262, 100))),
    ]


@picture('dock-resize', steps=[0.2, 1.6], still=2.5, length=6.2)
def dock_resize(s):
    size = [(0, 1), (1.7, 1), (2.4, 1.5), (3, 1.5), (4, 0.72), (4.5, 0.72), (5.1, 1)]
    def up(at_one):  # the pointer keeps to the line
        return [(t, (163, 173 - 15 * v)) for t, v in size[1:]]
    arrows = 'M0 -11l4.500 5h-3v12h3l-4.500 5l-4.500 -5h3v-12h-3z'
    over = [(0, 0), (1.1, 0), (1.2, 1), (5.4, 1), (5.5, 0)]
    return [
        at(82, 10, window(156, 98, 'chart')),
        s.move([(0, (160, 173))], s.scale(size, at(-72, -30, file_dock(), s.fade(over, rect(84.2, 5, 3.6, 20, 1.8, 'ink'))))),
        s.fade([(t, 1 - v) for t, v in over],
               s.pointer((0, (262, 118)), (0.4, (262, 118)), (1.15, (174, 158)), (5.4, (174, 158)), (6.1, (262, 118)))),
        s.fade(over, s.move([(0, (174, 158)), (1.7, (174, 158)), (2.4, (181, 150.5)), (3, (181, 150.5)), (4, (170, 162)),
                             (4.5, (170, 162)), (5.1, (174, 158))],
                            line(arrows, 4, 'pointer-edge'), shape(arrows, 'hot'))),
    ]


@picture('dock-drop', steps=[0.2, 2.8, 5.3], still=1.95, length=8.2)
def dock_drop(s):
    spots = [(58, 44), (90, 44), (122, 44)]
    targets = [(132, 158), (192, 158), (217, 158)]
    out = []
    path = [(0, (262, 118))]
    for i, ((x, y), (tx, ty)) in enumerate(zip(spots, targets)):
        start = 0.3 + i * 2.55
        grab, there, drop = start + 0.7, start + 1.55, start + 1.85
        out.append(s.fade([(0, 1), (drop, 1), (drop + 0.15, 0), (7.6, 0), (7.9, 1)],
                          s.move([(0, (x, y)), (grab, (x, y)), (there, (tx - 7, ty - 9)), (7.5, (tx - 7, ty - 9)), (7.6, (x, y))],
                                 page(0, 0), s.fade([(0, 0), (grab - 0.1, 0), (grab, 1), (drop, 1), (drop + 0.2, 0)], page(0, 0, 'hot')))))
        out.append(s.click(tx, ty, drop))
        path += [(start, path[-1][1]), (grab - 0.05, (x + 8, y + 10)), (grab, (x + 8, y + 10)), (there, (tx, ty)), (drop + 0.2, (tx, ty))]
    path += [(8, (262, 118))]
    return [
        at(36, 14, window(128, 76, 'none'), *(bar(18 + i * 32, 54, 22, 4, 'soft') for i in range(3))),
        at(88, 143, file_dock()),
        s.fade([(0, 0), (2.25, 0), (2.5, 1), (7.6, 1), (7.9, 0)],
               s.move([(0, (132, 158)), (2.25, (132, 158)), (2.7, (182, 22))],
                      s.scale([(0, 0.1), (2.25, 0.1), (2.7, 1)], window(104, 82, 'text')))),
        *out, s.pointer(*path),
    ]


# ---- Spotlight -------------------------------------------------------------------

@picture('app-shortcut', steps=[0.2, 1.7, 3.4], still=2.45, length=6.8)
def app_shortcut(s):
    def app(y, w, cls):
        return rect(89, y, 12, 12, 3, cls) + bar(110, y + 3.5, w, 5, cls)
    return [
        search_box(s, 0.1, 6),
        s.shown(0.1, 3.2, words(104, 44, 14, 'mu')),
        s.shown(3.3, 4.5, words(104, 43.5, 12, 'Press a shortcut…')),
        s.shown(4.55, 6, words(104, 44, 14, 'Super+M')),
        s.shown(0.1, 6, box(76, 62, 168, 58, 8), app(73, 62, 'ink'), app(99, 48, 'soft')),
        s.shown(1.35, 3, at(142, 84, menu(108, 48, 'Set Shortcut…', 40),
                            s.shown(1.9, 3, rect(4, 22, 100, 18, 4, 'hot'), words(11, 34.8, 10.5, 'Set Shortcut…'), fade=0.12))),
        s.shown(3.5, 5.8, s.keycap(116, 146, 50, 'Super', 4.2), s.keycap(174, 146, 28, 'M', 4.3)),
        s.click(140, 80, 1.2), s.click(234, 117, 2.8),
        s.pointer((0, (262, 128)), (0.4, (262, 128)), (1.05, (140, 80)), (1.6, (140, 80)), (2.2, (234, 117)),
                  (3, (234, 117)), (3.9, (262, 128))),
    ]


@picture('app-drag', steps=[0.2, 2], still=1.75, length=7.6)
def app_drag(s):
    """Twice: to the dock, then to the desktop."""
    def grid(start, end):
        return s.popup(start, end, box(82, 20, 156, 92, 9),
                       *(rect(97 + col * 30, 33 + row * 26, 16, 16, 3.5, 'soft') for row in range(3) for col in range(5)))
    def icon(shown, *track):
        return s.fade([(0, 0), (shown[0], 0), (shown[0] + 0.05, 1), (shown[1], 1), (shown[1] + 0.15, 0)],
                      s.move(track, rect(0, 0, 16, 16, 3.5, 'hot')))
    return [
        at(36, 16, window(144, 104, 'chart')),
        widening_dock(s, 1.4, 7, 113, 25, *(rect(x, 6, 16, 16, 3.5, 'soft') for x in (11, 36, 61, 86))),
        grid(0.05, 1.05), grid(3.1, 4.55),
        icon((0.95, 6.8), (0, (157, 59)), (1, (157, 59)), (2, (202, 149))),
        icon((4.45, 5.6), (0, (187, 33)), (4.5, (187, 33)), (5.3, (210, 54))),
        s.fade([(0, 0), (5.6, 0), (5.75, 1), (6.9, 1), (7.2, 0)],
               s.move([(0, (218, 62)), (5.6, (218, 62)), (6.1, (148, 26))],
                      s.scale([(0, 0.15), (5.6, 0.15), (6.1, 1)], window(136, 100, 'text')))),
        s.pointer((0, (262, 118)), (0.3, (262, 118)), (0.9, (165, 68)), (1, (165, 68)), (2, (210, 158)), (2.6, (210, 158)),
                  (3.3, (240, 124)), (3.7, (240, 124)), (4.4, (195, 42)), (4.5, (195, 42)), (5.3, (218, 63)), (5.8, (218, 63)),
                  (7, (262, 118))),
    ]


# ---- workspaces ------------------------------------------------------------------

def workspace_strip(*inside):
    """Small workspaces, 48 x 28 each and 10 apart, with small windows in them."""
    return ''.join(at(i * 58, 0, box(0, 0, 48, 28, 4), body) for i, body in enumerate(inside))


def small(x, y, w=18, h=12, cls='soft'):
    return rect(x, y, w, h, 2, cls)


@picture('overview', steps=[0.2, 2.1], still=1.8, length=7.4)
def overview(s):
    def spread(desktop, moved, size, end=(5.1, 5.6)):
        return ([(0, desktop), (1, desktop), (1.6, moved), (end[0], moved), (end[1], desktop)],
                [(0, 1), (1, 1), (1.6, size), (end[0], size), (end[1], 1)])
    a_move, a_size = spread((40, 24), (52, 72), 0.76)
    photo = window(116, 86, 'photo')
    return [
        s.shown(1.1, 5.1, at(81, 14, workspace_strip(small(6, 7) + small(26, 11, 16), small(14, 8, 20), '')), fade=0.35),
        s.fade([(0, 0), (2.9, 0), (3, 1), (3.55, 1), (3.7, 0)], rect(135, 10, 56, 36, 7, 'hot-line', f' stroke-width="{STROKE}"')),
        s.fade([(0, 0), (3.45, 0), (3.6, 1), (5.1, 1), (5.4, 0)], small(159, 27, 22, 12, 'hot')),
        # the window that is clicked, and grows back
        s.move(a_move, s.scale(a_size, window(128, 92, 'text'))),
        # the one that is dragged to the second workspace
        s.fade([(0, 1), (3.45, 1), (3.55, 0), (6.8, 0), (7.1, 1)],
               s.move([(0, (160, 44)), (1, (160, 44)), (1.6, (180, 72)), (2.45, (180, 72)), (3.1, (150, 22)), (6, (150, 22)), (6.2, (160, 44))],
                      s.scale([(0, 1), (1, 1), (1.6, 0.8), (2.45, 0.8), (3.1, 0.24), (6, 0.24), (6.2, 1)], photo))),
        s.shown(0.2, 1.9, s.keycap(135, 153, 50, 'Super', 0.7)),
        s.click(100, 118, 4.75),
        s.pointer((0, (276, 146)), (1.7, (276, 146)), (2.35, (226, 118)), (2.5, (226, 118)), (3.1, (163, 32)), (3.7, (163, 32)),
                  (4.6, (100, 118)), (5.6, (100, 118)), (6.8, (276, 146))),
    ]


def drag_to_strip(s, target, drop, back):
    """A window dragged by its title bar to the dots, then into the strip."""
    x, y = target
    away = [(0, (280, 140)), (0.3, (280, 140)), (0.95, (206, 60)), (1.1, (206, 60)), (1.75, (160, 13)), (2, (160, 13))]
    return (
        s.fade([(0, 1), (2, 1), (2.25, 0), (back, 0), (back + 0.3, 1)],
               s.move([(0, (146, 52)), (1.1, (146, 52)), (1.75, (100, 5)), (2, (100, 5)), (2.5, (x - 40, y - 8)),
                       (back - 0.1, (x - 40, y - 8)), (back, (146, 52))],
                      s.scale([(0, 1), (2, 1), (2.5, 0.3), (back - 0.1, 0.3), (back, 1)], window(128, 92, 'text')))),
        s.fade([(0, 0), (2.1, 0), (2.3, 1), (drop, 1), (drop + 0.1, 0)],
               s.move([(0, (150, 8)), (2, (150, 8)), (2.6, (x - 10, y - 7))], small(0, 0, 20, 14, 'hot'))),
        s.pointer(*away, (2.6, target), (drop + 0.2, target), (back, (280, 140))))


@picture('move-window', steps=[0.2, 1.9], still=2.85, length=6.2)
def move_window(s):
    held, *pointer = drag_to_strip(s, (166, 45), 3.3, 5.4)
    return [
        at(142, 6, dots(0, 0)),
        at(44, 72, window(108, 82, 'chart')),
        held,
        s.shown(1.6, 4.5, s.move([(0, (0, -8)), (1.6, (0, -8)), (1.9, (0, 0))],
                                 box(68, 18, 184, 48, 9), at(78, 28, workspace_strip(small(8, 8), '', '')),
                                 s.shown(3.3, 5, small(156, 38, 20, 14, 'hot'), fade=0.1),
                                 s.shown(2.4, 3.4, rect(133, 25, 54, 34, 6, 'hot-line', f' stroke-width="{STROKE}"')))),
        *pointer,
    ]


@picture('workspace-between', steps=[0.2, 1.9, 3.7], still=3.4, length=6.8)
def workspace_between(s):
    middle, opens, drop, back = 131, 2.8, 3.9, 6
    held, *pointer = drag_to_strip(s, (middle + 2, 45), drop, back)
    # first room for the new workspace, then the workspace itself
    def grown(start, room, full):
        return (0, start), (opens, start), (opens + 0.4, room), (drop, room), (drop + 0.4, full)
    def aside(x, way, body):
        return s.move(grown((x, 28), (x + 17 * way, 28), (x + 29 * way, 28)), box(0, 0, 48, 28, 4), body)
    return [
        s.fade([(0, 1), (drop, 1), (drop + 0.2, 0), (back, 0), (back + 0.3, 1)], dots(142, 6)),
        s.shown(drop, back, dots(137, 6, count=4)),
        at(44, 72, window(108, 82, 'chart')),
        held,
        s.shown(1.6, 5.1, s.move([(0, (0, -8)), (1.6, (0, -8)), (1.9, (0, 0))],
                                 rect(68, 18, 184, 48, 9, 'box', f' stroke-width="{STROKE}"',
                                      s.animate('x', *grown(68, 51, 39)) + s.animate('width', *grown(184, 218, 242))),
                                 aside(78, -1, small(8, 8)), aside(136, 1, small(14, 8, 20)), aside(194, 1, ''),
                                 s.fade([(0, 0), (opens, 0), (opens + 0.3, 1)],
                                        rect(middle, 28, 0, 28, 4, 'hot-line', f' stroke-width="{STROKE}"',
                                             s.animate('x', *grown(middle, middle - 12, middle - 24)) + s.animate('width', *grown(0, 24, 48)))),
                                 s.shown(drop, 6, small(middle - 8, 38, 20, 14, 'hot'), fade=0.1))),
        *pointer,
    ]


def wheel(s, x, y, start, turns, down=True):
    """A mouse whose wheel turns `turns` times, 0.8 s each."""
    track = []
    for i in range(turns):
        t = start + 0.3 + i * 0.8
        a, b = (0, 9) if down else (9, 0)
        track += [(t, (0, a)), (t + 0.5, (0, b)), (t + 0.52, (0, b)), (t + 0.54, (0, a))]
    ends = start + 0.3 + turns * 0.8
    return s.shown(start, ends, at(x, y, box(0, 0, 34, 46, 16), line('M17 0v5M17 23v3', 1.6), rect(13, 6, 8, 17, 4, 'box', ' stroke-width="1.600"'),
                                   s.move(track, rect(15.5, 7.5, 3, 5, 1.5, 'hot'))))


@picture('monitors', steps=[0.2, 1.6], still=2.4, length=6.4)
def monitors(s):
    def stand(x):
        return line(f'M{x} 124v12M{x - 16} 137h32')
    slide = [(0, (0, 0)), (2, (0, 0)), (2.7, (-136, 0)), (4.2, (-136, 0)), (4.9, (0, 0))]
    def width(on, off):
        return s.animate('width', (0, on), (2, on), (2.7, off), (4.2, off), (4.9, on))
    return [
        stand(88), stand(232),
        box(20, 34, 136, 90, 6), at(68, 40, dots(0, 0, count=2)),
        at(34, 58, window(70, 50, 'text')), at(84, 72, window(58, 42)),
        box(164, 34, 136, 90, 6),
        s.clip(165, 35, 134, 88, 5, s.move(slide, at(180, 56, window(84, 56, 'chart')), at(326, 54, window(100, 62, 'photo')))),
        rect(212, 37, 40, 11, 5.5, 'surface'),
        rect(217, 40, 15, 5, 2.5, 'ink', '', width(15, 5)),
        rect(237, 40, 5, 5, 2.5, 'ink', '', s.animate('x', (0, 237), (2, 237), (2.7, 227), (4.2, 227), (4.9, 237)) + width(5, 15)),
        wheel(s, 143, 129, 1.6, 1), wheel(s, 143, 129, 3.8, 1, down=False),
        s.pointer((0, (262, 150)), (0.4, (262, 150)), (1.2, (232, 43)), (5.3, (232, 43)), (6.2, (262, 150))),
    ]


@picture('workspaces-scroll', steps=[0.2, 1.4], still=2.3, length=6.4)
def workspaces_scroll(s):
    slide = [(0, (0, 0)), (1.9, (0, 0)), (2.7, (-196, 0)), (4.1, (-196, 0)), (4.9, (0, 0))]
    return [
        on_screen(s, s.move(slide, at(84, 38, window(92, 60)), at(150, 50, window(84, 52, 'chart')), at(306, 36, window(114, 66, 'photo')))),
        workspace_dots(s, 1.9, 4.1),
        wheel(s, 143, 126, 1.5, 1), wheel(s, 143, 126, 3.7, 1, down=False),
        s.pointer((0, (276, 130)), (0.3, (276, 130)), (1.1, (161, 23)), (5.2, (161, 23)), (6.2, (276, 130))),
    ]


@picture('tag-along', steps=[0.2, 2.8], still=2.2, length=7)
def tag_along(s):
    slide = [(0, (0, 0)), (3.4, (0, 0)), (4.2, (-196, 0)), (5.4, (-196, 0)), (6.2, (0, 0))]
    return [
        on_screen(s, s.move(slide, at(78, 34, window(92, 66, 'chart')), at(274, 34, window(110, 70, 'blocks'))),
                  at(164, 44, window(80, 56, 'photo'))),
        workspace_dots(s, 3.4, 5.4),
        s.shown(1.3, 2.7, at(196, 52, menu(88, 44, 'Tag Along', 36),
                             s.shown(1.8, 2.7, rect(4, 22, 80, 18, 4, 'hot'), words(11, 34.8, 10.5, 'Tag Along'), fade=0.12))),
        s.shown(2.7, 6.4, TOUCHPAD), s.fingers(2.9, (14, 0), (-24, 0)), s.fingers(4.9, (-24, 0), (14, 0)),
        s.click(196, 50, 1.2), s.click(266, 86, 2.5),
        s.pointer((0, (276, 134)), (0.3, (276, 134)), (1.05, (196, 50)), (1.5, (196, 50)), (2.05, (266, 86)), (2.7, (266, 86)), (3.4, (276, 134))),
    ]


@picture('switch-style', steps=[0.2, 3], still=4.25, length=6.4)
def switch_style(s):
    first = at(84, 28, window(92, 62)) + at(150, 42, window(84, 54, 'chart'))
    second = at(98, 26, window(124, 76, 'photo'))
    # The clip moves along with the edge, and what is in it moves back just as
    # far: so the next workspace stays put while more and more of it shows.
    def edge(x):
        return [(0, (x, 0)), (3.7, (x, 0)), (4.7, (0, 0)), (6.2, (0, 0)), (6.22, (x, 0))]
    return [
        box(62, 12, 196, 102, 7),
        s.fade([(0, 1), (0.9, 1), (1.7, 0), (2.7, 0), (3, 1)], first),
        s.fade([(0, 0), (0.9, 0), (1.7, 1), (2.7, 1), (3, 0)], second),
        s.fade([(0, 1), (5.9, 1), (6.2, 0), (6.35, 0), (6.4, 1)],
               s.clip(63, 13, 194, 100, 6,
                      s.move(edge(200),
                             s.clip(62, 12, 196, 102, 0, s.move(edge(-200), rect(62, 12, 196, 102, 0, 'surface'), second)),
                             s.fade([(0, 0), (3.6, 0), (3.7, 1), (4.5, 1), (4.7, 0)], rect(60, 12, 4, 102, 2, 'hot'))))),
        s.shown(0.2, 2.7, box(130, 132, 60, 24, 7), words(160, 148.500, 12, 'Fade', anchor='middle')),
        s.shown(3, 6, box(130, 132, 60, 24, 7), words(160, 148.500, 12, 'Wipe', anchor='middle')),
    ]


# ---- windows -------------------------------------------------------------------

def file_window(w, h, without=None):
    """A window with files, 14 x 18 each and 26 apart."""
    return window(w, h, 'none') + ''.join(page(16 + col * 26, 24 + row * 28) for row in range(2) for col in range(3) if (row, col) != without)


@picture('drag-behind', steps=[0.2, 2.1], still=1.6, length=6)
def drag_behind(s):
    return [
        at(36, 20, file_window(140, 96, without=(0, 1))),
        s.fade([(0, 1), (1.1, 1), (1.2, 0.3), (5.4, 0.3), (5.7, 1)], page(78, 44)),
        at(128, 58, window(144, 96, 'text')),
        s.fade([(0, 0), (1, 0), (1.1, 1), (5.4, 1), (5.7, 0)],
               s.move([(0, (78, 44)), (1.15, (78, 44)), (2.3, (196, 118)), (5.7, (196, 118)), (5.72, (78, 44))], page(0, 0, 'hot'))),
        s.click(204, 128, 2.6),
        s.pointer((0, (288, 40)), (0.3, (288, 40)), (1, (86, 54)), (1.15, (86, 54)), (2.3, (204, 128)), (2.9, (204, 128)), (4.2, (288, 40))),
    ]


@picture('drag-covered', steps=[0.2, 1.5, 3.4], still=3, length=6.4)
def drag_covered(s):
    covered = at(112, 20, window(120, 84, 'blocks'))
    other = at(150, 52, window(130, 92, 'chart'))
    return [
        at(28, 60, file_window(104, 86, without=(0, 1))),
        s.fade([(0, 1), (1.1, 1), (1.2, 0.3), (5.8, 0.3), (6.1, 1)], page(70, 84)),
        covered, other,
        s.fade([(0, 0), (2.4, 0), (2.55, 1), (5.8, 1), (6.1, 0)], covered,
               s.fade([(0, 0), (2.4, 0), (2.6, 1), (3.7, 1), (4, 0)], rect(112, 20, 120, 84, 5, 'hot-line', f' stroke-width="{STROKE * 1.5}"'))),
        s.fade([(0, 0), (1, 0), (1.1, 1), (5.8, 1), (6.1, 0)],
               s.move([(0, (70, 84)), (1.15, (70, 84)), (2, (126, 34)), (2.9, (126, 34)), (3.5, (166, 58)), (6.1, (166, 58)), (6.12, (70, 84))],
                      page(0, 0, 'hot'))),
        s.click(174, 68, 3.75),
        s.pointer((0, (288, 28)), (0.3, (288, 28)), (1, (78, 94)), (1.15, (78, 94)), (2, (134, 44)), (2.9, (134, 44)),
                  (3.5, (174, 68)), (4.1, (174, 68)), (5.4, (288, 28))),
    ]


@picture('bring-forward', steps=[0.2, 2.3], still=1.7, length=5.8)
def bring_forward(s):
    def behind(*button):
        return at(36, 22, window(144, 100, 'none'), bar(14, 27, 58, 5), bar(14, 41, 112, 4, 'soft'), bar(14, 50, 84, 4, 'soft'),
                  rect(14, 66, 52, 20, 6, 'soft'), *button)
    return [
        behind(),
        at(122, 54, window(150, 98, 'chart')),
        s.fade([(0, 0), (1.15, 0), (1.25, 1), (5.2, 1), (5.5, 0)],
               behind(s.fade([(0, 0), (2.9, 0), (3, 1), (5.2, 1)], rect(14, 66, 52, 20, 6, 'hot'), line('M35 76l4 4l7 -8', STROKE, 'on-hot-line')))),
        s.click(76, 98, 1.1), s.click(76, 98, 2.9),
        s.pointer((0, (262, 160)), (0.3, (262, 160)), (0.95, (76, 98)), (3.6, (76, 98)), (4.8, (262, 160))),
    ]


@picture('pip-dodge', steps=[0.2, 2.5], still=1.45, length=6.2)
def pip_dodge(s):
    video = box(0, 0, 82, 48, 6) + rect(4, 4, 74, 40, 4, 'hot') + shape('M36 17l12 7l-12 7z', 'on-hot')
    return [
        box(30, 14, 260, 152, 7),
        bar(50, 34, 90, 6), *(bar(50, 50 + i * 11, w, 4, 'soft') for i, w in enumerate((214, 190, 204, 150))),
        rect(212, 122, 56, 22, 6, 'soft'),
        s.fade([(0, 0), (3.2, 0), (3.3, 1), (5.3, 1), (5.6, 0)], line('M233 133l5 5l9 -10')),
        # off one side of the screen, and in again at the other
        s.clip(31, 15, 258, 150, 6,
               s.move([(0, (198, 108)), (1.3, (198, 108)), (1.75, (294, 108)), (5.4, (294, 108)), (5.9, (198, 108))], video),
               s.move([(0, (-58, 108)), (1.6, (-58, 108)), (2.05, (40, 108)), (5.2, (40, 108)), (5.6, (-58, 108))], video)),
        s.click(240, 134, 3.15),
        s.pointer((0, (150, 60)), (0.4, (150, 60)), (1.3, (206, 118)), (2.5, (206, 118)), (3, (240, 134)), (3.8, (240, 134)), (5.4, (150, 60))),
    ]


# ---- the top bar and quick settings -------------------------------------------------

def quick_settings(*tiles, w=124):
    """Quick settings of 124 x 92: a slider, and 2 x 2 tiles of 52 x 22."""
    return (box(0, 0, w, 92, 9) + rect(12, 14, 100, 5, 2.5, 'soft') + rect(12, 14, 60, 5, 2.5, 'ink') + circle(72, 16.5, 5, 'ink')
            + ''.join(at(8 + (i % 2) * 56, 30 + i // 2 * 28, tile) for i, tile in enumerate(tiles)))


def tile(cls='soft', inside=None):
    return rect(0, 0, 52, 22, 7, cls) + (circle(11, 11, 4, 'ink') + bar(20, 8.5, 24, 5) if inside is None else inside)


def top_bar():
    """A screen's top bar, with room for a control before its icons."""
    return (line('M20 34v-14a7 7 0 0 1 7 -7h266a7 7 0 0 1 7 7v14') + line('M20 34h280', STROKE * 0.7)
            + bar(30, 21, 34, 5) + dots(142, 21) + circle(272, 23.5, 3.5, 'ink') + circle(285, 23.5, 3.5, 'ink'))


@picture('edit-layout', steps=[0.2, 2.4, 5], still=3.65, length=7.4)
def edit_layout(s):
    coffee = cup(4, 5) + bar(22, 8.5, 22, 5)
    return [
        top_bar(),
        at(172, 42, quick_settings(tile(), tile(), '', tile())),
        s.fade([(0, 1), (2.9, 1), (3, 0), (6.8, 0), (7.1, 1)], at(180, 100, tile('soft', coffee))),
        s.shown(2.4, 5.7, rect(180, 100, 52, 22, 7, 'line', ' stroke-width="1.4"'), rect(236, 142, 48, 20, 7, 'ink'),
                words(260, 156, 11, 'Done', 'surface', 'middle')),
        # from the tile to a small icon in the bar
        s.fade([(0, 0), (2.9, 0), (3, 1), (3.9, 1), (4.1, 0)],
               s.move([(0, (180, 100)), (3, (180, 100)), (4, (224, 13))], tile('hot', coffee))),
        s.fade([(0, 0), (3.95, 0), (4.1, 1), (6.8, 1), (7.1, 0)], rect(238, 15, 24, 17, 6, 'hot'), cup(243, 17.5)),
        s.shown(1.3, 2.3, at(78, 60, menu(108, 52, 'Edit Layout…'), s.shown(1.7, 2.3, rect(4, 22, 100, 18, 4, 'hot'), words(11, 34.8, 10.5, 'Edit Layout…'), fade=0.12))),
        s.click(186, 60, 1.2), s.click(166, 94, 2.15), s.click(260, 152, 5.6),
        s.pointer((0, (130, 150)), (0.3, (130, 150)), (1.05, (186, 60)), (1.4, (186, 60)), (1.95, (166, 94)), (2.3, (166, 94)),
                  (2.85, (206, 111)), (3, (206, 111)), (4, (250, 24)), (4.4, (250, 24)), (5.4, (260, 152)), (6, (260, 152)), (7.1, (130, 150))),
    ]


@picture('screen-off', steps=[0.2, 2.6], still=1.6, length=5.8)
def screen_off(s):
    return [
        on_screen(s, at(84, 28, window(92, 62)), at(150, 42, window(84, 54, 'chart')),
                  s.fade([(0, 0), (1.05, 0), (1.35, 1), (3.35, 1), (3.55, 0)], rect(62, 12, 196, 102, 0, 'off'))),
        line('M160 114v10M142 125h36'),
        s.shown(0.2, 2, s.keycap(84, 140, 42, 'Ctrl', 0.85), s.keycap(134, 140, 50, 'Super', 0.9), s.keycap(192, 140, 28, 'L', 1)),
        s.shown(2.5, 4.4, s.keycap(122, 140, 76, 'Any key', 3.2)),
    ]


@picture('caffeine', steps=[0.2, 2], still=3.15, length=6.4)
def caffeine(s):
    coffee = cup(4, 5) + bar(22, 8.5, 22, 5)
    times = ('15 Minutes', '1 Hour', 'Until Turned Off')
    return [
        top_bar(),
        s.fade([(0, 0), (1.15, 0), (1.3, 1), (5.8, 1), (6.1, 0)], cup(248, 17.5, 'hot-line')),
        at(172, 42, quick_settings(tile(), tile(), tile('soft', coffee), tile())),
        s.fade([(0, 0), (1.15, 0), (1.3, 1), (5.8, 1), (6.1, 0)], at(180, 100, tile('hot', coffee))),
        s.popup(2.3, 4.9, at(40, 78, menu(126, *times),
                             s.shown(3, 4.9, rect(4, 22, 118, 18, 4, 'hot'), words(11, 34.8, 10.5, times[1]), fade=0.12),
                             s.shown(3.6, 4.9, line('M66 31l4 4l7 -8'), fade=0.1))),
        s.click(204, 112, 1.1), s.click(226, 112, 2.2), s.click(143, 110, 3.5),
        s.pointer((0, (276, 158)), (0.3, (276, 158)), (0.95, (204, 112)), (1.6, (204, 112)), (2, (226, 112)), (2.4, (226, 112)),
                  (3.1, (143, 110)), (4.2, (143, 110)), (5.6, (276, 158))),
    ]


@picture('top-bar-volume', steps=[0.2, 2.6], still=3.75, length=7)
def top_bar_volume(s):
    def slider(x, y, w, track, cls='ink'):
        fill = s.animate('width', *((t, w * v) for t, v in track))
        knob = s.animate('cx', *((t, x + w * v) for t, v in track))
        return (rect(x, y, w, 5, 2.5, 'soft') + rect(x, y, w * track[0][1], 5, 2.5, cls, '', fill)
                + f'<circle cx="{num(x + w * track[0][1])}" cy="{num(y + 2.5)}" r="5" class="{cls}">{knob}</circle>')
    row = speaker(8, 5) + bar(30, 8.5, 34, 5)
    return [
        top_bar(),
        # the list of controls that can be added
        s.shown(0, 2.5, at(48, 62, box(0, 0, 132, 84, 8), at(8, 58, circle(15, 9, 4, 'soft'), bar(30, 6.5, 44, 5, 'soft')),
                           at(8, 7, circle(15, 11, 4, 'soft'), bar(30, 8.5, 38, 5, 'soft')), rect(8, 32, 116, 22, 6, 'soft'), at(8, 32, row)), fade=0.15),
        s.fade([(0, 0), (0.95, 0), (1.05, 1), (1.9, 1), (2.1, 0)],
               s.move([(0, (56, 94)), (1.1, (56, 94)), (2, (172, 13))], rect(0, 0, 84, 22, 7, 'hot'), row)),
        s.fade([(0, 0), (1.95, 0), (2.15, 1), (6.4, 1), (6.7, 0)], speaker(182, 17.5),
               slider(204, 21, 50, [(0, 0.3), (3.4, 0.3), (3.9, 0.6), (4.2, 0.6), (4.7, 0.9)], 'hot')),
        wheel(s, 213, 74, 3.1, 2, down=False),
        s.pointer((0, (262, 130)), (0.3, (262, 130)), (0.95, (116, 106)), (1.1, (116, 106)), (2, (228, 26)), (5.6, (228, 26)), (6.7, (262, 130))),
    ]


# ---- Bluetooth ------------------------------------------------------------------------

def device(y, more='', cls='soft'):
    """A device in the Bluetooth menu, 168 x 36 at x = 76."""
    return circle(98, y + 18, 12, cls) + bar(118, y + 11, 58, 5) + bar(118, y + 21, 34, 4, 'soft') + more


@picture('bluetooth-sound', steps=[0.2, 2.7], still=2.2, length=6.2)
def bluetooth_sound(s):
    playing = [(0, 0), (1.45, 0), (1.6, 1), (3.55, 1), (3.7, 0)]
    def sound(x, y, start, end):
        # notes that float up from where the sound comes out
        note = 'M0 9.500a2.500 2 0 1 0 .1 0M2.300 11v-10l5 -1.500v3'
        notes = []
        for i in range(2):
            t = start + i * 0.6
            if t + 1.2 <= end + 0.3:
                notes.append(s.fade([(0, 0), (t, 0), (t + 0.25, 1), (t + 0.8, 1), (t + 1.1, 0)],
                                    s.move([(0, (x + i * 13, y)), (t, (x + i * 13, y)), (t + 1.1, (x + i * 13 + 4, y - 20))], line(note, 1.8, 'hot-line'))))
        return ''.join(notes)
    return [
        box(72, 30, 176, 118, 10), bar(86, 42, 52, 6), rect(216, 38, 22, 12, 6, 'ink'), circle(232, 44, 4, 'surface'),
        line('M72 58h176', STROKE * 0.7),
        device(62), headphones(91, 73.5),
        rect(212, 69, 24, 22, 7, 'soft'), speaker(217.5, 74),
        s.fade(playing, circle(98, 80, 12, 'hot'), headphones(91, 73.5), rect(212, 69, 24, 22, 7, 'hot'), speaker(217.5, 74)),
        device(102), rect(93, 113, 10, 14, 5, 'ink'),
        # the computer's own speaker
        at(268, 96, box(0, 0, 32, 52, 5), circle(16, 34, 9, 'soft'), circle(16, 13, 4.5, 'soft')),
        sound(40, 66, 1.6, 3.6), sound(272, 78, 3.8, 5.6),
        s.click(224, 80, 1.4), s.click(224, 80, 3.5),
        s.pointer((0, (262, 162)), (0.3, (262, 162)), (1.2, (224, 80)), (4.2, (224, 80)), (5.6, (262, 162))),
    ]


@picture('device-name', steps=[0.2, 2.1], still=5.2, length=7.2)
def device_name(s):
    pencil = 'M0 12l1 -4l8 -8l3 3l-8 8zM7.500 1.500l3 3'
    icons = [headphones(0, 0), line('M4 0h6a1 1 0 0 1 1 1v11a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1v-11a1 1 0 0 1 1 -1zM6.500 10h1', 1.8), line('M0 3h14v9h-14zM4 12v2M10 12v2', 1.8), speaker(0, 0.5)]
    return [
        box(72, 16, 176, 148, 10), bar(86, 28, 52, 6), line('M72 42h176', STROKE * 0.7),
        circle(98, 64, 12, 'soft'),
        s.fade([(0, 1), (4.4, 1), (4.5, 0), (6.7, 0), (7, 1)], headphones(91, 57.5)),
        s.fade([(0, 0), (4.4, 0), (4.5, 1), (6.7, 1), (7, 0)], circle(98, 64, 12, 'hot'), speaker(91.5, 58)),
        s.fade([(0, 1), (2.4, 1), (2.5, 0), (6.7, 0), (7, 1)], bar(118, 58, 74, 5), bar(118, 68, 34, 4, 'soft')),
        s.fade([(0, 1), (1.6, 1), (1.8, 0), (6.7, 0), (7, 1)], rect(212, 53, 24, 22, 7, 'soft'), at(218, 58, line(pencil, 1.6)),
               device(84), device(120)),
        s.shown(1.7, 6.6, at(84, 88, *(at(i * 39, 0, rect(0, 0, 35, 28, 7, 'soft'), at(10.5, 7.5, icon)) for i, icon in enumerate(icons)),
                             s.fade([(0, 0), (4.4, 0), (4.5, 1)], rect(117, 0, 35, 28, 7, 'hot'), at(127.5, 8, speaker(0, 0))),
                             *(rect(i * 39, 34, 35, 28, 7, 'soft') for i in range(4)))),
        s.shown(1.7, 6.6, line('M116 74h76', 1.6, 'hot-line')),
        s.typed(118, 68, 13, ['K', 'Ki', 'Kit', 'Kitc', 'Kitch', 'Kitche', 'Kitchen'], 2.5, 6.6, every=0.14),
        s.click(224, 64, 1.5), s.click(220, 104, 4.35),
        s.pointer((0, (276, 140)), (0.3, (276, 140)), (1.3, (224, 64)), (3.4, (224, 64)), (4.2, (220, 104)), (5, (220, 104)), (6.4, (276, 140))),
    ]


# ---- look and feel, touchpad ----------------------------------------------------------

@picture('wallpaper-color', steps=[0.2, 1.7], still=3.2, length=6.6)
def wallpaper_color(s):
    on = [(0, 0), (2.3, 0), (2.7, 1), (5.9, 1), (6.2, 0)]
    def turns(plain, x, y, w, h, radius):
        return rect(x, y, w, h, radius, plain) + s.fade(on, rect(x, y, w, h, radius, 'hot'))
    return [
        box(20, 12, 280, 156, 8),
        # the wallpaper: a sun and hills
        s.clip(21, 13, 278, 154, 7, circle(262, 44, 13, 'hot'), shape('M20 170l58 -74l40 44l36 -30l60 58l40 -44l50 50z', 'hot')),
        at(62, 26, window(164, 96, 'none'), bar(16, 27, 44, 5),
           *(circle(25 + i * 23, 50, 8, 'hot' if i == 0 else 'soft') for i in range(6)),
           s.fade(on, rect(13.5, 38.5, 23, 23, 11.5, 'hot-line', f' stroke-width="{STROKE}"')),
           turns('soft', 16, 72, 46, 14, 5), turns('soft', 120, 72, 28, 14, 7),
           s.move([(0, (127, 79)), (2.3, (127, 79)), (2.7, (141, 79)), (5.9, (141, 79)), (6.2, (127, 79))], circle(0, 0, 5, 'surface'))),
        at(103, 132, box(0, 0, 114, 28, 8), *(turns('soft', 11 + i * 25.5, 6, 16, 16, 3.5) for i in range(4))),
        s.click(87, 76, 2.2),
        s.pointer((0, (262, 128)), (0.4, (262, 128)), (1.9, (87, 76)), (3, (87, 76)), (4.4, (262, 128))),
    ]


@picture('find-pointer', steps=[0.2, 2.6], still=1.95, length=5.4)
def find_pointer(s):
    d = 'M0 0v16.5l4.4 -3.85l3.3 7.15l2.9 -1.3l-3.3 -6.95l5.7 -.45z'
    shake = [(0, (112, 84)), (0.5, (112, 84))] + [(0.72 + i * 0.22, (196 if i % 2 == 0 else 118, 84 - i * 4)) for i in range(8)] + [(2.6, (150, 52)), (3.4, (156, 78)), (4.6, (156, 78)), (5.2, (112, 84))]
    grow = [(0, 1), (0.8, 1), (2, 4), (2.9, 4), (3.4, 1)]
    return [
        at(40, 18, window(150, 104)), at(128, 58, window(152, 104, 'text')),
        s.move(shake, s.scale(grow, line(d, 3, 'pointer-edge'), shape(d, 'pointer'),
                              s.fade([(0, 0), (0.8, 0), (1.3, 1), (2.9, 1), (3.3, 0)], shape(d, 'hot')))),
    ]


@picture('touchpad-speed', steps=[0.2, 2.2], still=4.65, length=8.4)
def touchpad_speed(s):
    swipes = [2.5, 4, 5.5]
    tips = circle(146, 0, 7, 'hot') + circle(174, -3, 7, 'hot')
    return [
        s.fade([(0, 1), (1.7, 1), (1.9, 0), (7.8, 0), (8.1, 1)],
               at(72, 24, window(176, 112, 'none'), bar(18, 30, 56, 5), bar(18, 48, 96, 4, 'soft'), rect(18, 60, 140, 5, 2.5, 'soft'),
                  rect(18, 60, 70, 5, 2.5, 'ink'), circle(88, 62.5, 5, 'ink'),
                  rect(62, 78, 96, 22, 7, 'soft'), s.fade([(0, 0), (1.2, 0), (1.35, 1)], rect(62, 78, 96, 22, 7, 'hot')),
                  words(110, 93.5, 12, 'Calibrate…', anchor='middle'))),
        s.shown(1.8, 7.6, box(74, 14, 172, 116, 10),
                *(circle(140 + i * 20, 152, 5.5, 'soft') + s.fade([(0, 0), (t + 1.1, 0), (t + 1.3, 1)], circle(140 + i * 20, 152, 5.5, 'hot'))
                  for i, t in enumerate(swipes))),
        *(s.fade([(0, 0), (t, 0), (t + 0.2, 1), (t + 1.05, 1), (t + 1.25, 0)],
                 s.move([(0, (0, 116)), (t + 0.2, (0, 116)), (t + 1, (0, 30))], tips)) for t in swipes),
        s.click(182, 116, 1.4),
        s.fade([(0, 1), (1.7, 1), (1.9, 0), (7.8, 0), (8.1, 1)],
               s.pointer((0, (276, 150)), (0.3, (276, 150)), (1.2, (182, 116)), (7, (182, 116)), (7.8, (276, 150)))),
    ]


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent / 'pictures'
    out.mkdir(exist_ok=True)
    for name, info in PICTURES.items():
        body = ''.join(info['draw'](Scene(name, info['length'])))
        (out / f'{name}.svg').write_text(
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" '
            f'stroke-linejoin="round" stroke-linecap="round" font-family="{FONT}" font-weight="700">'
            f'<rect width="{W}" height="{H}" class="canvas"/>{body}</svg>\n')
    times = {name: {k: info[k] for k in ('length', 'still', 'steps')} for name, info in PICTURES.items()}
    lines = ',\n'.join(f'  {json.dumps(name)}: {json.dumps(t)}' for name, t in times.items())
    (out / 'pictures.json').write_text('{\n' + lines + '\n}\n')


if __name__ == '__main__':
    main()
