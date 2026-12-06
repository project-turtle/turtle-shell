#!/bin/bash
# Canonical test runner executed INSIDE a throwaway turtle-shell VM.
# Synced automatically by ./turtle to ~/turtle-tools/vm-run-test.sh.
#
# Never run this script on a real machine (it kills gnome-shell/Xwayland by name).
#
# Environment knobs:
#   SRC             source tree inside VM (default: $HOME/gnome-shell)
#   BUILD_DIR       meson build dir (default: $SRC/build)
#   MODE            session mode: user or turtle (default: user)
#   FATAL           1 to set G_DEBUG=fatal-warnings (default: 1; set 0 for real apps)
#   REAL_APPS       1 to pre-launch Nautilus + Text Editor GApplication services on test bus
#   TIMEOUT         seconds before SIGINT (default: 150)
#   BG              wallpaper PNG path (default: $SRC/tests/data/background.png)
#   SHOTS_DIR       screenshot output dir (default: $HOME/shots)
#   EXTRA_OPTS      extra flags for gnome-shell-test-tool (e.g. --hotplug)
#   STRICT_LOG      1 to fail if shell log contains CRITICAL / JS ERROR / recursion (default: 1)
#
# Usage: vm-run-test.sh <script.js> [extra args...]
set -uo pipefail

# Refuse to run if not inside a turtle VM (safety belt).
if [ "$(id -un)" != "dev" ] && [ ! -f /etc/turtle-vm-marker ] && [ "${TURTLE_VM_FORCE:-0}" != "1" ]; then
    echo "vm-run-test.sh: refusing to run outside a throwaway turtle VM (user=$(id -un))" >&2
    exit 2
fi

SRC=${SRC:-$HOME/gnome-shell}
B=${BUILD_DIR:-$SRC/build}
MODE=${MODE:-user}
FATAL=${FATAL:-1}
REAL_APPS=${REAL_APPS:-0}
TIMEOUT=${TIMEOUT:-150}
BG=${BG:-$SRC/tests/data/background.png}
SHOTS_DIR=${SHOTS_DIR:-$HOME/shots}
EXTRA_OPTS=${EXTRA_OPTS:-}
STRICT_LOG=${STRICT_LOG:-1}

SCRIPT=${1:-}
[ -n "$SCRIPT" ] || { echo "usage: vm-run-test.sh <script.js> [args...]" >&2; exit 2; }
shift

cleanup() {
    pkill -9 -x gnome-shell 2>/dev/null || true
    pkill -9 -x Xwayland 2>/dev/null || true
    pkill -9 -x gnome-shell-per 2>/dev/null || true
    pkill -9 -x wireplumber 2>/dev/null || true
    pkill -9 -x pipewire 2>/dev/null || true
    pkill -9 -x ibus-daemon 2>/dev/null || true
    pkill -9 -x nautilus 2>/dev/null || true
    pkill -9 -x gnome-text-edit 2>/dev/null || true
    pkill -9 -f '[d]busmock' 2>/dev/null || true
    pkill -9 -f '[d]bus-daemon.*mutter-testroot' 2>/dev/null || true
    pkill -9 -f 'turtle-dock-drop-helper' 2>/dev/null || true
    rm -f /tmp/.X*-lock 2>/dev/null || true
    rm -rf /tmp/.X11-unix/X* /tmp/mutter-testroot-* 2>/dev/null || true
    true
}

cleanup

mkdir -p "$SHOTS_DIR"
rm -f "$SHOTS_DIR"/*.png

# Ensure turtle mode files are discoverable via XDG_DATA_DIRS when MODE=turtle.
MODE_DATA="$HOME/turtle-tools/session-data"
mkdir -p "$MODE_DATA/gnome-shell/modes"
cp -f "$SRC/data/modes/turtle.json" "$MODE_DATA/gnome-shell/modes/" 2>/dev/null || true
export XDG_DATA_DIRS="$MODE_DATA:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"

# libpulse (via libgvc) otherwise connects synchronously to shell-hosted Xwayland and deadlocks.
PULSE_CFG="$HOME/turtle-tools/pulse-client.conf"
mkdir -p "$HOME/turtle-tools"
printf "auto-connect-display = no\n" > "$PULSE_CFG"
export PULSE_CLIENTCONFIG="$PULSE_CFG"

WRAP="$HOME/turtle-tools/no-x11-wrap.sh"
printf '#!/bin/sh\nexec "$@" --no-x11\n' > "$WRAP"
chmod +x "$WRAP"

export SHELL_BACKGROUND_IMAGE="$BG"
export GNOME_SHELL_DATADIR="$B/data"
export GNOME_SHELL_BUILDDIR="$B/src"
export GNOME_SHELL_SESSION_MODE="$MODE"
export GSETTINGS_BACKEND=memory
export GSETTINGS_SCHEMA_DIR="$B/data"
export GI_TYPELIB_PATH="$B/subprojects/gvc"
export LD_LIBRARY_PATH="$B/src/st:$B/src:$B/subprojects/gvc"
export XDG_CURRENT_DESKTOP=
export TURTLE_SCREENSHOT_DIR="$SHOTS_DIR"
# GTK4 perf helper warns when Vulkan is unavailable (fatal under G_DEBUG=fatal-warnings).
export GDK_DISABLE=vulkan
export MESA_SHADER_CACHE_DISABLE=1
export G_MESSAGES_DEBUG="${G_MESSAGES_DEBUG:-GNOME Shell}"

if [ "$FATAL" = "1" ]; then
    export G_DEBUG=fatal-warnings
else
    unset G_DEBUG || true
fi

LOG_FILE=$(mktemp /tmp/turtle-vm-test-XXXXXX.log)
trap 'rm -f "$LOG_FILE"; cleanup' EXIT INT TERM

if [ "$REAL_APPS" = "1" ]; then
    # Start Nautilus and GNOME Text Editor as GApplication services on the private
    # dbus-runner session bus, because dbusmock does not auto-activate desktop services.
    INNER="$HOME/turtle-tools/run-with-apps.sh"
    cat > "$INNER" <<'EOF'
#!/bin/sh
set -u
APP_PIDS=""
start_app() {
    if command -v "$1" >/dev/null 2>&1; then
        shift
        "$@" >/dev/null 2>&1 &
        APP_PIDS="$APP_PIDS $!"
    fi
}
# Unset G_DEBUG for child apps so Tracker warnings in Nautilus never abort them.
(unset G_DEBUG; start_app nautilus nautilus --gapplication-service)
(unset G_DEBUG; start_app gnome-text-editor gnome-text-editor --gapplication-service)
sleep 0.5
"$@"
rc=$?
for p in $APP_PIDS; do kill "$p" 2>/dev/null || true; done
exit $rc
EOF
    chmod +x "$INNER"
    # shellcheck disable=SC2086
    timeout -s INT "$TIMEOUT" "$B/tests/gnome-shell-dbus-runner.py" \
        "$INNER" "$B/src/gnome-shell-test-tool" --headless --wrap "$WRAP" $EXTRA_OPTS "$SCRIPT" "$@" \
        2>&1 | tee "$LOG_FILE"
    rc=$?
else
    # shellcheck disable=SC2086
    timeout -s INT "$TIMEOUT" "$B/tests/gnome-shell-dbus-runner.py" \
        "$B/src/gnome-shell-test-tool" --headless --wrap "$WRAP" $EXTRA_OPTS "$SCRIPT" "$@" \
        2>&1 | tee "$LOG_FILE"
    rc=$?
fi

# Check for silent JS errors / CRITICALs when fatal-warnings is off (e.g. turtleSession).
if [ "$rc" -eq 0 ] && [ "$STRICT_LOG" = "1" ] && [ "$FATAL" != "1" ]; then
    if grep -E "JS ERROR:|CRITICAL|too much recursion" "$LOG_FILE" \
        | grep -v -E "GDM|VolumeMonitor|dbus\.proxies|TimeLimits|MESA|Tracker|IBUS-WARNING" >/dev/null 2>&1; then
        echo "vm-run-test.sh: FAILED strict log check (CRITICAL / JS ERROR / recursion found):" >&2
        grep -E "JS ERROR:|CRITICAL|too much recursion" "$LOG_FILE" \
            | grep -v -E "GDM|VolumeMonitor|dbus\.proxies|TimeLimits|MESA|Tracker|IBUS-WARNING" >&2
        rc=1
    fi
fi

exit "$rc"
