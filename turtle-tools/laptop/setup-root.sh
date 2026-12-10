#!/bin/sh
# turtle-shell one-time system setup. Run as root:
#   sudo turtle-tools/laptop/setup-root.sh <owner-user> [turtle-password-file]
#
# Creates ONLY (and uninstall-root.sh removes exactly these):
#   - user "turtle" (non-admin test account, home /home/turtle)
#   - /opt/turtle-shell/            (owned by <owner-user>; builds are deployed here)
#   - /usr/local/share/wayland-sessions/turtle.desktop   (GDM session entry)
# Inside /home/turtle it creates:
#   - ~/.config/systemd/user -> /opt/turtle-shell/current/systemd/user
#   - ~/.config/gnome-session -> /opt/turtle-shell/current/gnome-session
#   - ~/.config/gnome-initial-setup-done
#   - AccountsService session preference "turtle" for the turtle user
# It does not touch <owner-user>'s account, /usr outside /usr/local, or any packages.
set -eu

[ "$(id -u)" = 0 ] || { echo "must run as root" >&2; exit 1; }
OWNER=${1:?usage: setup-root.sh <owner-user> [turtle-password-file]}
PWFILE=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
id "$OWNER" >/dev/null

step() { echo "setup-root: $*"; }

if ! id turtle >/dev/null 2>&1; then
    step "creating user turtle"
    useradd --create-home --comment "Turtle Shell test user" turtle
else
    step "user turtle already exists"
fi
if [ -n "$PWFILE" ]; then
    step "setting turtle's password"
    printf 'turtle:%s\n' "$(head -n1 "$PWFILE")" | chpasswd
fi

step "creating /opt/turtle-shell (owner $OWNER)"
install -d -m 755 -o "$OWNER" -g "$OWNER" /opt/turtle-shell /opt/turtle-shell/builds

step "installing GDM session entry"
install -D -m 644 "$HERE/session/turtle.desktop" /usr/local/share/wayland-sessions/turtle.desktop

step "linking turtle's systemd user units to the deployed build"
install -d -m 700 -o turtle -g turtle /home/turtle/.config /home/turtle/.config/systemd
if [ -e /home/turtle/.config/systemd/user ] && [ ! -L /home/turtle/.config/systemd/user ]; then
    echo "setup-root: /home/turtle/.config/systemd/user exists and is not a symlink; leaving it" >&2
else
    ln -sfn /opt/turtle-shell/current/systemd/user /home/turtle/.config/systemd/user
    chown -h turtle:turtle /home/turtle/.config/systemd/user
fi
if [ ! -e /home/turtle/.config/gnome-session ] || [ -L /home/turtle/.config/gnome-session ]; then
    ln -sfn /opt/turtle-shell/current/gnome-session /home/turtle/.config/gnome-session
    chown -h turtle:turtle /home/turtle/.config/gnome-session
fi
printf 'yes' > /home/turtle/.config/gnome-initial-setup-done
chown turtle:turtle /home/turtle/.config/gnome-initial-setup-done

step "setting turtle's default session to 'turtle' (AccountsService)"
# FindUserByName makes AccountsService load a freshly created user first.
user_path=$(busctl call org.freedesktop.Accounts /org/freedesktop/Accounts \
    org.freedesktop.Accounts FindUserByName s turtle | sed 's/^o "\(.*\)"$/\1/')
busctl call org.freedesktop.Accounts "$user_path" \
    org.freedesktop.Accounts.User SetSession s turtle
busctl call org.freedesktop.Accounts "$user_path" \
    org.freedesktop.Accounts.User SetSessionType s wayland

step "done"
