#!/usr/bin/env python3
"""Draws the Displays page's still pictures (run it here; commit the SVGs).

They are single-color alpha masks, painted in the accent color by
CcMaskPaintable, like the Turtle pages' pictures.
"""
import math


def svg(body):
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="130" viewBox="0 0 220 130">'
            + body + '</svg>\n')


# Rotation: the display as it stands, with a "this side up" sticker pointing
# at the edge that is its top when it isn't turned.
STICKER = ('<path d="M-13 -25l12 13h-7v24h-10v-24h-7z"/>'
           '<path d="M13 -25l12 13h-7v24h-10v-24h-7z"/>'
           '<rect x="-26" y="17" width="52" height="5" rx="1"/>')


def screen(w, h):
    return (f'<rect x="{110 - w / 2}" y="{65 - h / 2}" width="{w}" height="{h}" rx="7" fill="none" '
            f'stroke="#000" stroke-width="4"/>')


for name, w, h, angle in [('rotation-normal', 124, 80, 0), ('rotation-left', 80, 118, -90),
                          ('rotation-right', 80, 118, 90), ('rotation-upside-down', 124, 80, 180)]:
    with open(f'{name}.svg', 'w') as f:
        f.write(svg(screen(w, h) + f'<g fill="#000" transform="translate(110 65) rotate({angle})">{STICKER}</g>'))

# Color modes: a range of colors as a triangle (Wide Color's is bigger, with
# Standard's dashed inside it); HDR as a bright sun.
SMALL = '104,40 158,94 72,108'
BIG = '100,10 178,98 54,120'
TRIANGLE = 'fill="#000" fill-opacity=".35" stroke="#000" stroke-width="4" stroke-linejoin="round"'

with open('color-standard.svg', 'w') as f:
    f.write(svg(f'<polygon points="{SMALL}" {TRIANGLE}/>'))
with open('color-wide.svg', 'w') as f:
    f.write(svg(f'<polygon points="{BIG}" {TRIANGLE}/>'
                f'<polygon points="{SMALL}" fill="none" stroke="#000" stroke-width="2.5" '
                'stroke-dasharray="6 5" stroke-linejoin="round"/>'))

rays = ''.join(
    f'<line x1="{110 + 34 * math.cos(a):.1f}" y1="{65 + 34 * math.sin(a):.1f}" '
    f'x2="{110 + 52 * math.cos(a):.1f}" y2="{65 + 52 * math.sin(a):.1f}" '
    'stroke="#000" stroke-width="5" stroke-linecap="round"/>'
    for a in [i * math.pi / 4 for i in range(8)])
with open('color-hdr.svg', 'w') as f:
    f.write(svg(f'<circle cx="110" cy="65" r="24" fill="#000"/>{rays}'))
