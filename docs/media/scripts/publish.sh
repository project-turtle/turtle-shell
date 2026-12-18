#!/bin/bash
# Publishes docs/media/*.webp and docs/media/masters/*.webm to the separate
# single-commit media repo (force-pushed to avoid accumulating binary history)
# and updates README.md to point at the hosted URLs with a cache-busting query.
#
#   docs/media/scripts/publish.sh           # verify, force-push, update README.md
#   docs/media/scripts/publish.sh --dry-run # check files and show target URLs only
#   docs/media/scripts/publish.sh --local   # switch README.md to local docs/media/*.webp
#
# Override the target repo with TURTLE_MEDIA_REPO (default: project-turtle/turtle-media).
set -euo pipefail
ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$ROOT"

REPO=${TURTLE_MEDIA_REPO:-project-turtle/turtle-media}
REMOTE="https://github.com/${REPO}.git"
RAW_BASE="https://raw.githubusercontent.com/${REPO}/main/shell"
CLIPS=(hero dock multi-monitor spotlight controls appearance windows)
MAX_WEBP_BYTES=5000000 # GitHub Camo rejects external images over 5 MB.

MODE=publish
while [ $# -gt 0 ]; do
    case "$1" in
    --dry-run) MODE=dry-run; shift ;;
    --local) MODE=local; shift ;;
    -h | --help)
        sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
        exit 0
        ;;
    *) echo "usage: publish.sh [--dry-run | --local]" >&2; exit 2 ;;
    esac
done

rewrite_readme() {
    local target=$1 rev=${2:-}
    python3 - "$ROOT/README.md" "$RAW_BASE" "$target" "$rev" "${CLIPS[@]}" <<'PY'
import re, sys

readme, raw_base, target, rev, *clips = sys.argv[1:]
with open(readme, 'r', encoding='utf-8') as f:
    text = f.read()

names = '|'.join(re.escape(c) for c in clips)
pattern = re.compile(
    rf'(?:docs/media/|https://raw\.githubusercontent\.com/[^/\s"\')]+/[^/\s"\')]+/[^/\s"\')]+/(?:shell/)?)({names})\.webp(?:\?v=[A-Za-z0-9._-]+)?'
)

def repl(m):
    clip = m.group(1)
    if target == 'local':
        return f'docs/media/{clip}.webp'
    return f'{raw_base}/{clip}.webp?v={rev}'

updated, count = pattern.subn(repl, text)
if count != len(clips):
    print(f'warning: expected {len(clips)} clip URLs in README.md, rewrote {count}', file=sys.stderr)
with open(readme, 'w', encoding='utf-8') as f:
    f.write(updated)
print(f'README.md: updated {count} clip URL(s) -> {target}' + (f' (v={rev})' if rev else ''))
PY
}

if [ "$MODE" = local ]; then
    rewrite_readme local
    exit 0
fi

# Verify every clip exists locally and stays under GitHub's 5 MB Camo limit.
fail=0
for c in "${CLIPS[@]}"; do
    webp="docs/media/$c.webp"
    master="docs/media/masters/$c.webm"
    if [ ! -f "$webp" ] || [ ! -f "$master" ]; then
        echo "MISSING $webp or $master" >&2
        fail=1
        continue
    fi
    bytes=$(stat -c '%s' "$webp")
    if [ "$bytes" -ge "$MAX_WEBP_BYTES" ]; then
        echo "TOO LARGE: $webp is $bytes bytes (limit $MAX_WEBP_BYTES bytes for GitHub Camo)" >&2
        fail=1
    fi
done
[ "$fail" = 0 ] || exit 1

if [ "$MODE" = dry-run ]; then
    echo "Dry run OK: ${#CLIPS[@]} clips ready for $REPO ($RAW_BASE/<clip>.webp?v=<sha>)"
    ls -lh docs/media/*.webp docs/media/masters/*.webm
    exit 0
fi

STAGE="$ROOT/_work/media/publish-repo"
rm -rf "$STAGE"
mkdir -p "$STAGE/shell/masters"

for c in "${CLIPS[@]}"; do
    cp "docs/media/$c.webp" "$STAGE/shell/$c.webp"
    cp "docs/media/masters/$c.webm" "$STAGE/shell/masters/$c.webm"
done

cat > "$STAGE/README.md" <<'EOF'
# Turtle Media

Generated media assets (README animated WebPs and VP9 video masters) for [Turtle Shell](https://github.com/project-turtle/turtle-shell).

This repository is force-pushed as a single commit by `docs/media/scripts/publish.sh` in `turtle-shell` so old binary revisions do not accumulate in git history.
EOF

git -C "$STAGE" init -q -b main
git -C "$STAGE" add -A
git -C "$STAGE" commit -q -m "Publish Turtle Shell README media"
REV=$(git -C "$STAGE" rev-parse --short=8 HEAD)
git -C "$STAGE" remote add origin "$REMOTE"
git -C "$STAGE" push --force -u origin main

rm -rf "$STAGE"

rewrite_readme remote "$REV"
echo "Published $REPO @ $REV"
