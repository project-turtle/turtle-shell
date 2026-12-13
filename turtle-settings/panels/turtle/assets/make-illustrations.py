#!/usr/bin/env python3
# Draws the Window Management page's illustrations (single-color SVGs).
#
# Settings shows them through CcMaskPaintable, which uses an SVG's alpha as a
# mask over the accent color (like the Mouse & Touchpad page's assets), so
# everything here is one color and only alpha carries tone. A window in front
# hides what is behind it by masking it out, not by painting over it.
#
# Run from anywhere: python3 make-illustrations.py (writes next to itself).

import os

W, H = 220, 130
STROKE = 2


class Layer:
    def __init__(self, body, occluder='', opacity=1.0):
        self.body = body          # what this layer draws
        self.occluder = occluder  # black shapes it hides layers below with
        self.opacity = opacity


def window(x, y, w, h, button=None, opacity=1.0):
    """A window: frame, title bar with x, a text line, three blocks, button."""
    s = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="3" fill="none" '
        f'stroke="#000" stroke-width="{STROKE}"/>',
        f'<line x1="{x}" y1="{y + 11}" x2="{x + w}" y2="{y + 11}" stroke="#000" stroke-width="1.5"/>',
        f'<path d="M{x + w - 9} {y + 3.5}l4 4m0 -4l-4 4" stroke="#000" stroke-width="1.5" fill="none"/>',
        f'<rect x="{x + 7}" y="{y + 18}" width="{w * 0.45:.1f}" height="4" fill="#000"/>',
    ]
    bw = (w - 14) / 3
    for i in range(3):
        s.append(f'<rect x="{x + 7 + i * bw:.1f}" y="{y + 28}" width="{bw - 4:.1f}" '
                 f'height="{h * 0.24:.1f}" fill="#000" fill-opacity=".55"/>')
    if button:
        bx, by = x + 7, y + h - 18
        bwid = min(26, w * 0.3) + 8
        fill = '#000' if button == 'pressed' else 'none'
        s.append(f'<rect x="{bx}" y="{by}" width="{bwid:.1f}" height="11" rx="3" fill="{fill}" '
                 f'stroke="#000" stroke-width="1.5"/>')
    occ = (f'<rect x="{x - STROKE}" y="{y - STROKE}" width="{w + 2 * STROKE}" '
           f'height="{h + 2 * STROKE}" rx="4" fill="#000"/>')
    return Layer(''.join(s), occ, opacity)


CURSOR = 'l0 15l4 -3.5l3 6.5l2.6 -1.2l-3 -6.3l5.2 -0.4z'


def cursor(x, y):
    return Layer(f'<path d="M{x} {y}{CURSOR}" fill="#000"/>',
                 f'<path d="M{x} {y}{CURSOR}" fill="#000" stroke="#000" stroke-width="4" '
                 f'stroke-linejoin="round"/>')


def ripple(x, y):
    return Layer(f'<circle cx="{x}" cy="{y}" r="9" fill="none" stroke="#000" stroke-width="1.5"/>',
                 f'<circle cx="{x}" cy="{y}" r="9" fill="none" stroke="#000" stroke-width="4.5"/>')


def raw(body, occluder='', opacity=1.0):
    return Layer(body, occluder, opacity)


def svg(layers):
    """Layers bottom to top; each is masked by the occluders of those above."""
    defs, body = [], []
    for i, layer in enumerate(layers):
        above = ''.join(l.occluder for l in layers[i + 1:])
        attrs = ''
        if above:
            defs.append(f'<mask id="m{i}" maskUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}">'
                        f'<rect width="{W}" height="{H}" fill="#fff"/>'
                        f'{above}</mask>')
            attrs += f' mask="url(#m{i})"'
        if layer.opacity != 1.0:
            attrs += f' opacity="{layer.opacity}"'
        body.append(f'<g{attrs}>{layer.body}</g>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">'
            f'<defs>{"".join(defs)}</defs>{"".join(body)}</svg>\n')


ARROW_UP = '<path d="M150 22l6 -7l6 7" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'

PICTURES = {
    # The click goes into the window behind.
    'click-through': [window(30, 18, 110, 80, button='pressed'), window(92, 38, 100, 76),
                      ripple(52, 91), cursor(52, 91)],
    # The window behind comes to the front; its button isn't pressed.
    'bring-forward': [window(92, 38, 100, 76), window(30, 18, 110, 80, button='idle'),
                      raw(ARROW_UP), cursor(52, 91)],
    # Side-by-side windows take the click right away.
    'when-covered': [window(16, 22, 92, 88, button='pressed'), window(114, 22, 92, 88),
                     ripple(36, 103), cursor(36, 103)],
    # Windows that need an extra click are dimmer than the focused one.
    'dim-background': [window(30, 18, 110, 80, opacity=0.4), window(4, 60, 60, 60, opacity=0.4),
                       window(92, 38, 100, 76)],
    # A window snapped to the left half, the right half previewed.
    'edge-tiling': [raw('<rect x="20" y="14" width="180" height="104" rx="4" fill="none" stroke="#000" stroke-width="2"/>'),
                    raw('<rect x="111" y="18" width="85" height="96" rx="3" fill="#000" fill-opacity=".2" '
                        'stroke="#000" stroke-width="1.5" stroke-dasharray="4 3"/>'),
                    window(24, 18, 84, 96), cursor(196, 60)],
    # The app switcher with apps from every workspace (two dimmer: elsewhere).
    'switcher-all': [raw('<rect x="38" y="40" width="144" height="50" rx="8" fill="#000" fill-opacity=".2" '
                         'stroke="#000" stroke-width="1.5"/>' +
                         ''.join(f'<rect x="{48 + i * 33}" y="50" width="25" height="25" rx="6" fill="#000" '
                                 f'fill-opacity="{1 if i < 2 else .45}"/>' for i in range(4)))],
    # Only this workspace's apps.
    'switcher-current': [raw('<rect x="71" y="40" width="78" height="50" rx="8" fill="#000" fill-opacity=".2" '
                             'stroke="#000" stroke-width="1.5"/>' +
                             ''.join(f'<rect x="{81 + i * 33}" y="50" width="25" height="25" rx="6" fill="#000"/>'
                                     for i in range(2)))],
    # A video floating in the corner of a window.
    'pip': [window(16, 14, 188, 104),
            raw('<path fill="#000" fill-rule="evenodd" d="M144 74h48a4 4 0 0 1 4 4v28a4 4 0 0 1 -4 4h-48'
                'a4 4 0 0 1 -4 -4v-28a4 4 0 0 1 4 -4z M163 84v16l12 -8z"/>',
                '<rect x="137" y="71" width="62" height="42" rx="6" fill="#000"/>')],
}

here = os.path.dirname(os.path.abspath(__file__))
for name, layers in PICTURES.items():
    with open(os.path.join(here, f'{name}.svg'), 'w') as f:
        f.write(svg(layers))
    print(f'{name}.svg')
