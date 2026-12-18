#!/bin/bash
# Converts the host's stock Fedora/GNOME wallpapers (JPEG XL) to 1920x1080
# PNGs in _work/media/wp/ for the VM (the VMs have no backgrounds package).
# Read-only on the host: it only reads /usr/share/backgrounds.
set -euo pipefail
ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
OUT=$ROOT/_work/media/wp
mkdir -p "$OUT"
for f in /usr/share/backgrounds/f45/default/f45-01-night.jxl \
         /usr/share/backgrounds/f45/default/f45-01-day.jxl \
         /usr/share/backgrounds/f44/default/f44-01-day.jxl \
         /usr/share/backgrounds/f43/default/f43-01-night.jxl \
         /usr/share/backgrounds/gnome/amber-d.jxl \
         /usr/share/backgrounds/gnome/fold-d.jxl \
         /usr/share/backgrounds/gnome/glass-chip-d.jxl \
         /usr/share/backgrounds/gnome/blendpills-d.jxl; do
    [ -f "$f" ] || continue
    b=$(basename "$f" .jxl)
    [ -f "$OUT/$b.png" ] || magick "$f" -resize '1920x1080^' -gravity center -extent 1920x1080 "$OUT/$b.png"
done
ls "$OUT"
