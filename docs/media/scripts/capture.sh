#!/bin/bash
# Records one README clip in a throwaway Turtle VM and pulls its frames to
# _work/media/frames/<clip>/. Everything runs through ./turtle (locks, ssh,
# push/pull); the shell only ever runs inside the VM.
#
#   ./turtle lock acquire vm --note "README media"   # hold one VM
#   ./turtle vm build --settings                     # once: shell + Turtle Settings
#   docs/media/scripts/capture.sh hero [--slow N]    # default: the clip's slow=, else 6
#   docs/media/scripts/render.py hero                # frames -> webm master + webp
#   CLIP_ENV="KEY=value ..." passes extra environment to one run.
#   ./turtle lock release
#
# Clips live in docs/media/scripts/vm/clips/<clip>.js. Header lines
# `// media: KEY=value` set wallpaper= (a file in _work/media/stage/wp/),
# mode=, env= (extra environment for the shell), timeout= and slow= (the
# slow-down factor: lower records faster but drops below 30 fps in heavy
# moments; check frames.json before lowering it).
set -euo pipefail

ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$ROOT"
CLIP=${1:?usage: capture.sh <clip> [--slow N]}
shift
SLOW=
while [ $# -gt 0 ]; do
    case "$1" in
    --slow) SLOW=$2; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
    esac
done

SCRIPTS=docs/media/scripts
CLIP_JS=$SCRIPTS/vm/clips/$CLIP.js
[ -f "$CLIP_JS" ] || { echo "no clip $CLIP_JS" >&2; exit 2; }

# Per-clip settings, read from simple `// media: KEY=value` header lines.
meta() { sed -n "s|^// media: $1=\(.*\)$|\1|p" "$CLIP_JS" | head -1; }
WALLPAPER=$(meta wallpaper); WALLPAPER=${WALLPAPER:-f45-01-night.png}
MODE=$(meta mode); MODE=${MODE:-turtle}
EXTRA_ENV=$(meta env)
TIMEOUT=$(meta timeout); TIMEOUT=${TIMEOUT:-900}
[ -n "$SLOW" ] || SLOW=$(meta slow); SLOW=${SLOW:-6}

[ -d _work/media/stage ] || "$SCRIPTS/stage.sh"
[ -f "_work/media/stage/wp/$WALLPAPER" ] || { echo "missing wallpaper _work/media/stage/wp/$WALLPAPER" >&2; exit 2; }

REMOTE=/home/dev/turtle-media
./turtle vm ssh -- "rm -rf $REMOTE/vm $REMOTE/stage $REMOTE/out/$CLIP $REMOTE/$CLIP.tar && mkdir -p $REMOTE/out"
./turtle vm push "$SCRIPTS/vm" "$REMOTE/"
./turtle vm push _work/media/stage "$REMOTE/"

mkdir -p _work/media/logs
LOG=_work/media/logs/$CLIP.log
echo "recording $CLIP (slow x$SLOW, wallpaper $WALLPAPER, mode $MODE) -> $LOG"
set +e
./turtle vm ssh -- "CLEANUP_GLOBAL=1 SHOTS_DIR= MODE=$MODE FATAL=0 STRICT_LOG=0 REAL_APPS=1 \
    TIMEOUT=$TIMEOUT GSETTINGS_BACKEND=keyfile TURTLE_SETTINGS_PREFIX=\$HOME/settings-prefix \
    TURTLE_HARNESS=\$HOME/turtle-tools/scenarios/lib/harness.js BG=$REMOTE/stage/wp/$WALLPAPER XDG_DATA_DIRS=$REMOTE/stage/data:/usr/local/share:/usr/share TURTLE_MEDIA_STAGE=$REMOTE/stage TURTLE_CLIP=$CLIP TURTLE_CLIP_SLOW=$SLOW TURTLE_SHOW_SHORTCUTS=1 $EXTRA_ENV ${CLIP_ENV:-} \
    \$HOME/turtle-tools/vm-run-test.sh $REMOTE/vm/run-clip.js" > "$LOG" 2>&1
RC=$?
set -e
grep -E "recorder:|media-|JS ERROR|Error|CRITICAL" "$LOG" | grep -v -E "GVFS-WARNING|portal is not" | tail -25 || true
[ $RC -eq 0 ] || echo "capture: shell run exited $RC (see $LOG)" >&2

./turtle vm ssh -- "cd $REMOTE/out && tar cf $REMOTE/$CLIP.tar $CLIP"
mkdir -p _work/media/frames
rm -rf "_work/media/frames/$CLIP" "_work/media/frames/$CLIP.tar"
./turtle vm pull "$REMOTE/$CLIP.tar" "_work/media/frames/$CLIP.tar"
tar xf "_work/media/frames/$CLIP.tar" -C _work/media/frames && rm "_work/media/frames/$CLIP.tar"
./turtle vm ssh -- "rm -rf $REMOTE/out/$CLIP $REMOTE/$CLIP.tar"
echo "frames: _work/media/frames/$CLIP ($(ls _work/media/frames/$CLIP | wc -l) files)"
exit $RC
