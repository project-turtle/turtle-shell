#!/bin/sh
# Removes everything setup-root.sh created. Run as root:
#   sudo turtle-tools/laptop/uninstall-root.sh
# (the synced repo copy and the turtle-dev podman image belong to the owner user;
#  remove those with: rm -rf ~/turtle-shell (or your remote_dir); podman rmi turtle-dev)
set -u
[ "$(id -u)" = 0 ] || { echo "must run as root" >&2; exit 1; }

if id turtle >/dev/null 2>&1; then
    echo "uninstall-root: ending turtle's sessions and removing the user"
    loginctl terminate-user turtle 2>/dev/null
    sleep 2
    userdel --remove turtle
fi
echo "uninstall-root: removing /opt/turtle-shell and the GDM session entry"
rm -rf /opt/turtle-shell
rm -f /usr/local/share/wayland-sessions/turtle.desktop
echo "uninstall-root: done"
