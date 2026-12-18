#!/bin/bash
# Stages what the VM is missing for README clips into _work/media/stage/:
#  - data/: app icons (copied from the host's installed apps) and .desktop
#    entries, so Spotlight's Apps view looks like a normal Fedora desktop
#    rather than a bare test VM (the entries only show; Exec is `true`),
#    and NoDisplay overrides for the VM's developer tools (xterm, gtk3-demo…).
#  - files/: sample documents and pictures for Files, the folder popup and
#    Text Editor.
#  - wp/: stock Fedora/GNOME wallpapers (wallpapers.sh).
# Read-only on the host apart from _work/media/.
set -euo pipefail
ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
OUT=$ROOT/_work/media/stage
rm -rf "$OUT"
mkdir -p "$OUT/data/applications" "$OUT/data/icons/hicolor/scalable/apps" "$OUT/files"

"$ROOT/docs/media/scripts/wallpapers.sh" >/dev/null
cp -r "$ROOT/_work/media/wp" "$OUT/wp"

ICON_DIRS=(/usr/share/icons/hicolor/scalable/apps
           /var/lib/flatpak/exports/share/icons/hicolor/scalable/apps
           "$HOME/.local/share/flatpak/exports/share/icons/hicolor/scalable/apps")
find_icon() {
    for d in "${ICON_DIRS[@]}"; do
        [ -f "$d/$1.svg" ] && { echo "$d/$1.svg"; return; }
    done
}

# id | name | categories
while IFS='|' read -r id name cats; do
    [ -n "$id" ] || continue
    icon=$(find_icon "$id")
    [ -n "$icon" ] || { echo "stage: no icon for $id, skipped" >&2; continue; }
    cp "$icon" "$OUT/data/icons/hicolor/scalable/apps/$id.svg"
    cat > "$OUT/data/applications/$id.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$name
Icon=$id
Exec=true
Categories=$cats;
EOF
done <<'APPS'
org.gnome.Calculator|Calculator|GNOME;GTK;Utility;Calculator
org.gnome.Calendar|Calendar|GNOME;GTK;Office;Calendar
org.gnome.Characters|Characters|GNOME;GTK;Utility
org.gnome.Decibels|Audio Player|GNOME;GTK;AudioVideo;Audio
org.gnome.Papers|Document Viewer|GNOME;GTK;Office;Viewer
org.gnome.Showtime|Video Player|GNOME;GTK;AudioVideo;Video
org.gnome.Loupe|Image Viewer|GNOME;GTK;Graphics;Viewer
org.gnome.Epiphany|Web|GNOME;GTK;Network;WebBrowser
org.gnome.Ptyxis|Ptyxis|GNOME;GTK;System;TerminalEmulator
org.gnome.baobab|Disk Usage Analyzer|GNOME;GTK;System;Filesystem
org.gnome.DiskUtility|Disks|GNOME;GTK;System;Utility
org.gnome.Logs|Logs|GNOME;GTK;System;Monitor
org.gnome.font-viewer|Fonts|GNOME;GTK;Utility
org.gimp.GIMP|GNU Image Manipulation Program|Graphics;2DGraphics
org.libreoffice.LibreOffice.writer|LibreOffice Writer|Office;WordProcessor
org.libreoffice.LibreOffice.calc|LibreOffice Calc|Office;Spreadsheet
org.libreoffice.LibreOffice.impress|LibreOffice Impress|Office;Presentation
blender|Blender|Graphics;3DGraphics
com.obsproject.Studio|OBS Studio|AudioVideo;Recorder
org.gnome.design.Palette|Color Palette|GNOME;GTK;Development
org.gnome.gitlab.YaLTeR.VideoTrimmer|Video Trimmer|GNOME;GTK;AudioVideo;Video
APPS

# The VM's developer tools would clutter the Apps view.
for id in gtk3-demo gtk3-icon-browser gtk3-widget-factory xterm org.freedesktop.IBus.Setup \
          org.freedesktop.IBus.Panel.Emojier org.gnome.Tecla org.gnome.ColorProfileViewer \
          rygel rygel-preferences org.freedesktop.MalcontentControl gcm-picker gcm-import \
          bluetooth-sendto org.gnome.Shell.Extensions geoclue-demo-agent oo7-portal; do
    printf '[Desktop Entry]\nType=Application\nName=%s\nExec=true\nNoDisplay=true\n' "$id" \
        > "$OUT/data/applications/$id.desktop"
done

# Sample files (names users recognise; contents are small placeholders).
F=$OUT/files
mkdir -p "$F/Documents" "$F/Downloads" "$F/Pictures" "$F/Music" "$F/Videos" "$F/Projects/turtle-shell"
cat > "$F/Documents/Trip Notes.md" <<'EOF'
# Lisbon trip

- Flights: Fri 7:40 → 11:05
- Stay: Alfama, 3 nights
- Tram 28 early, before the crowds
- Pastéis de Belém, LX Factory, Sintra day trip

## Packing
- Rain jacket
- Camera + spare battery
- Adapter (type F)
EOF
cat > "$F/Documents/Meeting Notes.txt" <<'EOF'
Design review — Thursday

* Dock: keep folders after Show Apps
* Spotlight: Apps view grouped by category
* Ship the nightly on Friday
EOF
printf 'Budget,Q1,Q2\nRent,1200,1200\nGroceries,410,385\n' > "$F/Documents/Budget 2027.csv"
cp "$ROOT/COPYING" "$F/Documents/License.txt"
for n in "Invoice December.pdf" "Boarding Pass.pdf" "fedora-workstation-45.iso" \
         "turtle-shell-51.2.tar.xz" "Quarterly Report.odt" "Slides.odp" "font-pack.zip"; do
    head -c 2048 /dev/urandom > "$F/Downloads/$n"
done
i=0
for p in "$OUT"/wp/*.png; do
    i=$((i + 1))
    magick "$p" -resize 640x360 "$F/Pictures/Photo $(printf %02d $i).jpg"
done
magick "$OUT/wp/f45-01-day.png" -resize 800x450 "$F/Downloads/wallpaper-day.jpg"
magick "$OUT/wp/amber-d.png" -resize 800x450 "$F/Downloads/Screenshot from 2026-12-16.png"
for n in "Morning Run.ogg" "Podcast Episode 12.mp3"; do head -c 1024 /dev/urandom > "$F/Music/$n"; done
head -c 1024 /dev/urandom > "$F/Videos/Holiday.webm"
cp "$ROOT/README.md" "$F/Projects/turtle-shell/README.md"
cp "$ROOT/js/ui/turtle/dock.js" "$F/Projects/turtle-shell/dock.js"
# A small picture for the clipboard history.
magick "$OUT/wp/fold-d.png" -resize 480x270 "$OUT/clip-image.png"
echo "staged: $(ls "$OUT/data/applications" | wc -l) desktop entries, $(find "$F" -type f | wc -l) files"
