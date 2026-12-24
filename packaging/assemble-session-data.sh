#!/bin/sh
# Assemble $DESTDIR$PREFIX/session-data/ for a staged Turtle Shell + Turtle Settings
# installation. Shared by the Fedora RPM spec (%install) and turtlectl build.
#
# Usage:
#   assemble-session-data.sh --prefix /usr/lib64/turtle-shell [--destdir /path/to/buildroot] [--dconf-locks /path/to/dconf-locks]
set -eu

PREFIX=""
DESTDIR_ARG=""
DCONF_LOCKS=""

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)      PREFIX=$2; shift 2 ;;
        --destdir)     DESTDIR_ARG=$2; shift 2 ;;
        --dconf-locks) DCONF_LOCKS=$2; shift 2 ;;
        *) echo "usage: $0 --prefix PREFIX [--destdir DIR] [--dconf-locks DIR]" >&2; exit 2 ;;
    esac
done

[ -n "$PREFIX" ] || { echo "error: --prefix is required" >&2; exit 2; }
P="${DESTDIR_ARG}${PREFIX}"
[ -d "$P" ] || { echo "error: staged prefix directory does not exist: $P" >&2; exit 1; }

if [ -z "$DCONF_LOCKS" ]; then
    SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
    DCONF_LOCKS="$SCRIPT_DIR/../data/turtle-session/dconf-locks"
fi
[ -d "$DCONF_LOCKS" ] || { echo "error: dconf-locks directory not found: $DCONF_LOCKS" >&2; exit 1; }

SD="$P/session-data"
mkdir -p "$SD/gnome-shell" "$SD/glib-2.0/schemas" "$SD/dconf" \
         "$SD/gnome-control-center/keybindings" "$SD/applications"

# 1. Session modes (turtle.json)
ln -sfn ../../share/gnome-shell/modes "$SD/gnome-shell/modes"

# 2. Turtle's own GSettings schema (relocated GNOME/Mutter/gsd keybinding
#    schemas are generated at session start into $XDG_RUNTIME_DIR so host
#    Fedora schema updates never leave stale copies ahead of /usr/share).
cp "$P/share/glib-2.0/schemas/org.gnome.shell.turtle.gschema.xml" "$SD/glib-2.0/schemas/"
glib-compile-schemas --strict "$SD/glib-2.0/schemas"

# Also compile the prefix's own schemas dir (meson skips post_install under DESTDIR).
if [ -d "$P/share/glib-2.0/schemas" ]; then
    glib-compile-schemas "$P/share/glib-2.0/schemas"
fi

# 3. Session-scoped dconf lock DB for Mutter workspace keys.
dconf compile "$SD/dconf/turtle.db" "$DCONF_LOCKS"
printf 'user-db:user\nfile-db:%s/session-data/dconf/turtle.db\n' "$PREFIX" > "$SD/dconf/profile"

# 4. Keybinding definitions for Turtle Settings Keyboard Shortcuts dialog.
if [ -d "$P/share/gnome-shell/turtle-keybindings" ]; then
    cp "$P/share/gnome-shell/turtle-keybindings"/*.xml "$SD/gnome-control-center/keybindings/"
elif [ -f "$P/share/gnome-control-center/keybindings/50-turtle-shell.xml" ]; then
    cp "$P/share/gnome-control-center/keybindings/50-turtle-shell.xml" "$SD/gnome-control-center/keybindings/"
fi

# 5. Shadow Settings and panel .desktop files in session-data so Turtle sees
#    one unified Turtle Settings app (stock GNOME never sees session-data).
if [ -x "$P/bin/gnome-control-center" ]; then
    mkdir -p "$SD/icons/hicolor/scalable/apps"
    for df in "$P/share/applications/org.gnome.Settings.desktop" \
              "$P/share/applications"/gnome-*-panel.desktop; do
        [ -f "$df" ] || continue
        out="$SD/applications/$(basename "$df")"
        sed \
            -e "s|^Exec=gnome-control-center|Exec=$PREFIX/bin/gnome-control-center|" \
            -e "s|^DBusActivatable=true|DBusActivatable=false|" \
            -e "s|^OnlyShowIn=GNOME;|OnlyShowIn=Turtle;|" \
            "$df" > "$out"
    done
    # Turtle's own panel icons (Desktop & Dock, Windows, Workspaces).
    for icon in turtle windows workspaces; do
        svg="$P/share/icons/hicolor/scalable/apps/org.gnome.Settings-$icon-symbolic.svg"
        [ -f "$svg" ] && cp "$svg" "$SD/icons/hicolor/scalable/apps/"
    done
fi

# 6. turtle-ext:// link handler + mimeinfo.cache for xdg-open.
if [ -f "$P/share/applications/org.gnome.Shell.Turtle.Extensions.desktop" ]; then
    cp "$P/share/applications/org.gnome.Shell.Turtle.Extensions.desktop" "$SD/applications/"
fi

# 7. The Tips app's launcher and icon.
if [ -f "$P/share/applications/org.gnome.Shell.Turtle.Tips.desktop" ]; then
    mkdir -p "$SD/icons/hicolor/scalable/apps"
    cp "$P/share/applications/org.gnome.Shell.Turtle.Tips.desktop" "$SD/applications/"
    cp "$P/share/icons/hicolor/scalable/apps/org.gnome.Shell.Turtle.Tips.svg" "$SD/icons/hicolor/scalable/apps/"
fi
update-desktop-database -q "$SD/applications"

# 8. Turtle's portal Settings backend and turtle-portals.conf (app colors,
#    js/ui/turtle/settingsPortal.js). xdg-desktop-portal reads portals and
#    configs from $XDG_DATA_DIRS/xdg-desktop-portal/, so only the Turtle
#    session sees them.
if [ -f "$P/share/xdg-desktop-portal/turtle-portals.conf" ]; then
    mkdir -p "$SD/xdg-desktop-portal/portals"
    cp "$P/share/xdg-desktop-portal/turtle-portals.conf" "$SD/xdg-desktop-portal/"
    cp "$P/share/xdg-desktop-portal/portals/turtle.portal" "$SD/xdg-desktop-portal/portals/"
fi
