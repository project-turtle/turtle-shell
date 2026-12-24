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
#   on-hot        a shape on top of hot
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
        return (f'<clipPath id="{self.name}-clip"><rect x="{num(x)}" y="{num(y)}" width="{num(w)}" '
                f'height="{num(h)}" rx="{num(radius)}"/></clipPath>'
                f'<g clip-path="url(#{self.name}-clip)">{"".join(body)}</g>')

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


@picture('math', steps=[0.2, 2.6, 4.6], still=1.95, length=6.5)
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
        search_box(s, 0.2, 5.3),
        s.typed(104, 44, 14, ['1', '15', '15%', '15% of', '15% of 8', '15% of 80'], 0.6, 2.6, every=0.15),
        s.typed(104, 44, 14, ['5', '5 k', '5 km'], 2.9, 5.3),
        answer(1.4, 2.6, '12'),
        answer(3.3, 5.3, '3.10686 mi', s.shown(5, 5.3, line('M220 79l4 4l7 -8'), fade=0.1)),
        s.shown(4.5, 5.7, s.keycap(134, 146, 52, 'Enter', 4.85)),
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


def main():
    out = Path(__file__).resolve().parent / 'pictures'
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
