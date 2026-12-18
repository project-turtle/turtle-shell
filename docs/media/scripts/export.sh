#!/bin/bash
# Re-makes every README clip and checks the results.
#
#   docs/media/scripts/export.sh            # record all VM clips, render, verify
#   docs/media/scripts/export.sh --vms 1    # record on one VM only (default: up to 3)
#   docs/media/scripts/export.sh --render   # only re-render from recorded frames
#   docs/media/scripts/export.sh --verify   # only check docs/media
#
# Recording spreads the clips over up to --vms VMs. The first one is waited
# for in the ./turtle lock queue; extra ones are used only if they are free
# right now (never queued for). Each VM is held under its own lock owner
# (<your owner>-media<N>, so `./turtle vm ssh/push/pull/build` find it), built
# from this checkout with Turtle Settings, and released as soon as its share
# of the clips is recorded: rendering on the host never keeps a VM idle, and
# a failure or Ctrl-C releases it too.
set -uo pipefail
ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$ROOT"
S=docs/media/scripts
CLIPS=(hero dock multi-monitor spotlight controls appearance windows)
# Recording order: longest first (video length x slow-down), so VMs finish together.
ORDER=(hero dock multi-monitor appearance controls windows spotlight)
MODE=all
VMS=3
while [ $# -gt 0 ]; do
    case "$1" in
    --render | --verify) MODE=$1; shift ;;
    --vms) VMS=$2; shift 2 ;;
    *) echo "usage: export.sh [--vms N] | --render | --verify" >&2; exit 2 ;;
    esac
done

# Same fallbacks as ./turtle's lock owner (turtle_cli/locks.py resolve_owner).
OWNER=${TURTLE_LOCK_OWNER:-${T3CODE_THREAD_ID:-${CLAUDE_CODE_SESSION_ID:-human-${USER:-user}}}}
OWNER=$(printf %s "$OWNER" | tr -c 'A-Za-z0-9._-' _)

release_all() {
    for ((n = 1; n <= VMS; n++)); do
        TURTLE_LOCK_OWNER=$OWNER-media$n ./turtle lock release >/dev/null 2>&1
    done
}

left() { [ "$(ls "$CLAIMS" | wc -l)" -lt ${#ORDER[@]} ]; }

# One VM: hold it, build, then record clips until none are left. Worker 1
# queues for its VM; the others never queue: every 20 s, while clips are
# left (for up to 15 min), they take a VM if one is free. Clips are claimed
# with mkdir (atomic), so a VM that is ready first takes more.
record_on() {
    local n=$1 c tries=0
    export TURTLE_LOCK_OWNER=$OWNER-media$n
    trap './turtle lock release >/dev/null 2>&1' EXIT
    if [ "$n" = 1 ]; then
        ./turtle lock acquire vm --wait 900 --note "README media" || return 1
    else
        until ./turtle lock acquire vm --note "README media" 2>/dev/null; do
            [ $tries = 0 ] && echo "no other VM free yet; taking one if it frees up"
            tries=$((tries + 1))
            left && [ $tries -le 45 ] || return 0
            sleep 20
        done
        left || return 0
    fi
    ./turtle vm build --settings || { echo "export: build failed" >&2; return 1; }
    for c in "${ORDER[@]}"; do
        mkdir "$CLAIMS/$c" 2>/dev/null || continue
        "$S/capture.sh" "$c" || echo "export: $c capture reported a failure" >&2
    done
}

if [ "$MODE" = all ]; then
    "$S/stage.sh"
    trap release_all EXIT
    CLAIMS=$(mktemp -d "$ROOT/_work/media/claims.XXXXXX")
    for ((n = 1; n <= VMS; n++)); do
        # Lines are tagged with the worker; its first line names its VM.
        (record_on "$n") 2>&1 | sed -u "s/^/[media$n] /" &
        # Let the first worker take its place in the queue before the others look.
        [ "$n" = 1 ] && sleep 2
    done
    wait
    release_all
    trap - EXIT
    missing=0
    for c in "${CLIPS[@]}"; do
        [ -d "$CLAIMS/$c" ] || { echo "export: $c was not recorded (no VM, or its build failed)" >&2; missing=1; }
    done
    rm -rf "$CLAIMS"
    [ $missing = 0 ] || exit 1
fi
if [ "$MODE" = all ] || [ "$MODE" = --render ]; then
    "$S/render.py" "${CLIPS[@]}"
fi

# Verify: every clip README.md references exists locally (whether README.md
# uses local docs/media/*.webp or hosted raw.githubusercontent.com URLs), is
# under GitHub Camo's 5 MB limit, and has a matching VP9 master.
status=0
for name in $(grep -oE '(docs/media/|https://raw\.githubusercontent\.com/[^[:space:]"'\'')]+/)[a-z-]+\.webp' README.md | sed 's|.*/||; s/\.webp$//' | sort -u); do
    rel=docs/media/$name.webp
    master=docs/media/masters/$name.webm
    if [ ! -f "$rel" ] || [ ! -f "$master" ]; then
        echo "MISSING $rel or $master"; status=1; continue
    fi
    if [ "$(stat -c '%s' "$rel")" -ge 5000000 ]; then
        echo "TOO LARGE $rel (>= 5 MB GitHub Camo limit)"; status=1
    fi
    python3 - "$rel" "$master" <<'PY'
import subprocess, sys, os
from PIL import Image
webp, master = sys.argv[1:]
im = Image.open(webp)
# Frame durations from the ANMF chunks (Pillow doesn't report them).
data = open(webp, 'rb').read()
n, dur, pos = 0, 0, 12
while pos + 8 <= len(data):
    tag, size = data[pos:pos + 4], int.from_bytes(data[pos + 4:pos + 8], 'little')
    if tag == b'ANMF':
        n += 1
        dur += int.from_bytes(data[pos + 8 + 12:pos + 8 + 15], 'little')
    pos += 8 + size + (size & 1)
loop = Image.open(webp).info.get('loop')
probe = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries',
                        'stream=width,height,nb_read_frames,r_frame_rate:format=duration', '-of', 'default=nw=1',
                        master], capture_output=True, text=True).stdout.split()
p = dict(x.split('=') for x in probe)
print(f"{webp:32} {im.size[0]}x{im.size[1]} {n} frames {dur / 1000:.2f}s "
      f"loop={loop} {os.path.getsize(webp) / 1e6:.2f} MB | {os.path.basename(master)} "
      f"{p['width']}x{p['height']} {p['nb_read_frames']} frames @ {p['r_frame_rate']} "
      f"{float(p['duration']):.2f}s {os.path.getsize(master) / 1e6:.2f} MB")
PY
done
exit $status
