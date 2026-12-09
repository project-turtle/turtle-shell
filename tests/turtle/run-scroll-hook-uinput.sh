#!/bin/bash
# turtle-shell: build and run tests/turtle/scroll-hook-uinput.c.
#
# THROWAWAY VM ONLY: creates uinput devices as root. Never run this on a
# real machine. From the host:
#   ./turtle vm build && ./turtle vm ssh -- gnome-shell/tests/turtle/run-scroll-hook-uinput.sh
set -euo pipefail

SRC=$(cd "$(dirname "$0")/../.." && pwd)
BUILD=${BUILD:-$SRC/build}
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

MUTTER_LIBDIR=$(pkg-config --variable=libdir libmutter-51)/mutter-51

# Link like the gnome-shell binary: libshell is the first NEEDED library.
gcc -std=gnu11 -O2 -Wall -o "$OUT/scroll-hook-uinput" \
    "$SRC/tests/turtle/scroll-hook-uinput.c" \
    $(pkg-config --cflags gio-2.0 libevdev libinput) \
    -Wl,--no-as-needed \
    -L"$BUILD/src" -lshell-51 \
    $(pkg-config --libs libmutter-51) \
    $(pkg-config --libs gio-2.0 libevdev libinput) -lm -ldl \
    -Wl,-rpath,"$BUILD/src:$BUILD/src/st:$MUTTER_LIBDIR"

readelf -d "$OUT/scroll-hook-uinput" | grep NEEDED | head -3

# Schemas: the system ones (scroll-speed is in gsettings-desktop-schemas).
# TURTLE_DISABLE_SCROLL_HOOK=1 passes through (negative check: must FAIL).
sudo -n env GSETTINGS_BACKEND=memory \
    ${TURTLE_DISABLE_SCROLL_HOOK:+TURTLE_DISABLE_SCROLL_HOOK=$TURTLE_DISABLE_SCROLL_HOOK} \
    "$OUT/scroll-hook-uinput"
