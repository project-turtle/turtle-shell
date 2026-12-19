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
#   SHOTS_DIR       screenshot output dir (default: $HOME/shots; set "" to disable screenshots)
#   EXTRA_OPTS      extra flags for gnome-shell-test-tool (e.g. --hotplug)
#   STRICT_LOG      1 to fail if shell log contains CRITICAL / JS ERROR / recursion (default: 1)
#   CLEANUP_GLOBAL  1 to kill all gnome-shell/dbusmock processes globally before starting (default: 0)
#   TURTLE_SETTINGS_APP  1 when the test starts Turtle Settings: ./turtle built it into
#                   ~/settings-prefix, exported as TURTLE_SETTINGS_PREFIX
#   GSETTINGS_BACKEND  default memory; keyfile shares settings with apps the test starts
#
# Usage: vm-run-test.sh <script.js> [extra args...]
set -uo pipefail

# Refuse to run outside a throwaway VM (safety belt). ./turtle creates
# ~/.turtle-vm in the VMs it manages.
if [ ! -f "$HOME/.turtle-vm" ] && [ "${TURTLE_VM_FORCE:-0}" != "1" ]; then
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
# Distinguish unset SHOTS_DIR (default to $HOME/shots) from explicitly empty SHOTS_DIR="" (disabled).
if [ "${SHOTS_DIR+set}" != "set" ]; then
    SHOTS_DIR="$HOME/shots"
fi
EXTRA_OPTS=${EXTRA_OPTS:-}
STRICT_LOG=${STRICT_LOG:-1}
CLEANUP_GLOBAL=${CLEANUP_GLOBAL:-0}

SCRIPT=${1:-}
[ -n "$SCRIPT" ] || { echo "usage: vm-run-test.sh <script.js> [args...]" >&2; exit 2; }
shift

global_cleanup() {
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

if [ "$CLEANUP_GLOBAL" = "1" ]; then
    global_cleanup
fi

# Per-run isolated temp dir & XDG_RUNTIME_DIR so multiple tests can run
# concurrently inside one VM without colliding on the Wayland socket
# ($XDG_RUNTIME_DIR/gnome-shell-test-display) or helper scripts.
RUN_TMP=$(mktemp -d /tmp/turtle-run-XXXXXX)
mkdir -m 700 "$RUN_TMP/runtime"
export XDG_RUNTIME_DIR="$RUN_TMP/runtime"
export TURTLE_RUN_ID="run-$$-$(date +%s%N)"
# Per-run user data, config and state (Turtle Extensions, clipboard history,
# test .desktop files…), so tests never touch the VM user's real ones nor
# see each other's leftovers.
mkdir -p "$RUN_TMP/xdg/data" "$RUN_TMP/xdg/config" "$RUN_TMP/xdg/state"
export XDG_DATA_HOME="$RUN_TMP/xdg/data"
export XDG_CONFIG_HOME="$RUN_TMP/xdg/config"
export XDG_STATE_HOME="$RUN_TMP/xdg/state"
CHILD_PGID=""
LOG_FILE=""
LOG_FLUSHED=0

cleanup_run() {
    if [ -n "$CHILD_PGID" ]; then
        kill -9 -- "-$CHILD_PGID" 2>/dev/null || true
    fi
    if [ "$LOG_FLUSHED" = "0" ] && [ -n "$LOG_FILE" ] && [ -s "$LOG_FILE" ]; then
        cat "$LOG_FILE"
        LOG_FLUSHED=1
    fi
    # Kill any detached descendants (e.g. dbus-daemon, dbusmock, nautilus, drop-helper)
    # tagged with this run's unique TURTLE_RUN_ID without touching sibling test runs.
    python3 - "$TURTLE_RUN_ID" "$$" <<'PY' 2>/dev/null || true
import os, signal, sys
tag = f"TURTLE_RUN_ID={sys.argv[1]}".encode()
self_pid = int(sys.argv[2])
my_uid = os.getuid()
for entry in os.listdir("/proc"):
    if not entry.isdigit():
        continue
    pid = int(entry)
    if pid == self_pid or pid == os.getpid():
        continue
    try:
        if os.stat(f"/proc/{pid}").st_uid != my_uid:
            continue
        with open(f"/proc/{pid}/environ", "rb") as fh:
            if tag in fh.read():
                os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
PY
    rm -rf "$RUN_TMP" 2>/dev/null || true
    true
}

if [ -n "$SHOTS_DIR" ]; then
    mkdir -p "$SHOTS_DIR"
    rm -f "$SHOTS_DIR"/*.png
fi

# Ensure turtle mode files are discoverable via XDG_DATA_DIRS when MODE=turtle.
MODE_DATA="$RUN_TMP/session-data"
mkdir -p "$MODE_DATA/gnome-shell/modes"
cp -f "$SRC/data/modes/turtle.json" "$MODE_DATA/gnome-shell/modes/" 2>/dev/null || true
export XDG_DATA_DIRS="$MODE_DATA:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"

# libpulse (via libgvc) otherwise connects synchronously to shell-hosted Xwayland and deadlocks.
PULSE_CFG="$RUN_TMP/pulse-client.conf"
printf "auto-connect-display = no\n" > "$PULSE_CFG"
export PULSE_CLIENTCONFIG="$PULSE_CFG"

WRAP="$RUN_TMP/no-x11-wrap.sh"
if [ "$REAL_APPS" = "1" ]; then
    # Real apps get gvfs (trash:///). Started here, with the shell's own data
    # dirs (gnome-shell-test-tool makes new ones), and before the shell: GIO
    # looks up the URI schemes it handles once per process.
    cat > "$WRAP" <<'EOF'
#!/bin/sh
if [ -x /usr/libexec/gvfsd ]; then
    (unset G_DEBUG; /usr/libexec/gvfsd >/dev/null 2>&1 &)
    gdbus wait --session --timeout 5 org.gtk.vfs.Daemon >/dev/null 2>&1 || sleep 1
fi
exec "$@" --no-x11
EOF
else
    printf '#!/bin/sh\nexec "$@" --no-x11\n' > "$WRAP"
fi
chmod +x "$WRAP"

export SHELL_BACKGROUND_IMAGE="$BG"
export GNOME_SHELL_DATADIR="$B/data"
export GNOME_SHELL_BUILDDIR="$B/src"
export GNOME_SHELL_SESSION_MODE="$MODE"
export GSETTINGS_BACKEND=${GSETTINGS_BACKEND:-memory}
if [ "${TURTLE_SETTINGS_APP:-0}" = "1" ]; then
    [ -x "$HOME/settings-prefix/bin/gnome-control-center" ] || {
        echo "vm-run-test.sh: Turtle Settings isn't built (./turtle vm test builds it for TURTLE_SETTINGS_APP=1 tests)" >&2
        exit 2
    }
    export TURTLE_SETTINGS_PREFIX="$HOME/settings-prefix"
fi
export GSETTINGS_SCHEMA_DIR="$B/data"
export GI_TYPELIB_PATH="$B/subprojects/gvc"
export LD_LIBRARY_PATH="$B/src/st:$B/src:$B/subprojects/gvc"
export XDG_CURRENT_DESKTOP=
if [ -n "$SHOTS_DIR" ]; then
    export TURTLE_SCREENSHOT_DIR="$SHOTS_DIR"
else
    unset TURTLE_SCREENSHOT_DIR || true
fi
# GTK4 perf helper warns when Vulkan is unavailable (fatal under G_DEBUG=fatal-warnings).
export GDK_DISABLE=vulkan
export MESA_SHADER_CACHE_DISABLE=1
export G_MESSAGES_DEBUG="${G_MESSAGES_DEBUG:-GNOME Shell}"

if [ "$FATAL" = "1" ]; then
    export G_DEBUG=fatal-warnings
else
    unset G_DEBUG || true
fi

LOG_FILE="$RUN_TMP/test.log"
trap 'cleanup_run' EXIT INT TERM

if [ "$REAL_APPS" = "1" ]; then
    # Start Nautilus and GNOME Text Editor as GApplication services on the private
    # dbus-runner session bus, because dbusmock does not auto-activate desktop services.
    INNER="$RUN_TMP/run-with-apps.sh"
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
    setsid timeout -s INT -k 10 "$TIMEOUT" "$B/tests/gnome-shell-dbus-runner.py" \
        "$INNER" "$B/src/gnome-shell-test-tool" --headless --wrap "$WRAP" $EXTRA_OPTS "$SCRIPT" "$@" \
        > "$LOG_FILE" 2>&1 &
    CHILD_PGID=$!
else
    # shellcheck disable=SC2086
    setsid timeout -s INT -k 10 "$TIMEOUT" "$B/tests/gnome-shell-dbus-runner.py" \
        "$B/src/gnome-shell-test-tool" --headless --wrap "$WRAP" $EXTRA_OPTS "$SCRIPT" "$@" \
        > "$LOG_FILE" 2>&1 &
    CHILD_PGID=$!
fi

wait "$CHILD_PGID"
rc=$?
cat "$LOG_FILE"
LOG_FLUSHED=1

if [ "$rc" -eq 124 ]; then
    echo "vm-run-test.sh: timed out after ${TIMEOUT}s" >&2
elif [ "$rc" -gt 128 ]; then
    echo "vm-run-test.sh: test process terminated by signal $((rc - 128)) (rc=$rc)" >&2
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
