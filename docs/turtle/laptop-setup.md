# Optional: a real test device

VMs can't check real touchpad gestures, monitor hotplug, HiDPI on a real GPU, or how the shell feels day to day. For that, `./turtle laptop` deploys builds to a real Fedora machine and runs them in a separate `turtle` login, without touching the device owner's own session.

You don't need this to build, test or contribute. Everything else works with VMs only.

## Requirements

- Fedora with the same gnome-shell/mutter version this branch targets (51.1 today), GDM, rootless `podman`.
- SSH access from your workstation as the device's normal (owner) user, with key auth.

## Setup

1. Point `./turtle` at it in `.turtle.local.json` (gitignored):

   ```json
   "laptop": { "host": "you@your-laptop", "remote_dir": "turtle-shell" }
   ```

2. Copy the repo over and build the container image (on your workstation):

   ```sh
   ./turtle laptop sync
   ./turtle laptop image      # turtle-dev image pinned to the device's mutter/gnome-shell
   ```

3. On the device, once, as root (creates only the `turtle` user, `/opt/turtle-shell/`, and the GDM session entry; read the script first):

   ```sh
   sudo ~/turtle-shell/turtle-tools/laptop/setup-root.sh "$USER" [file-with-turtle-password]
   ```

4. Deploy (needs a `./turtle vm session` pass for the code first):

   ```sh
   ./turtle vm session
   ./turtle laptop deploy
   ```

Log in as **turtle**, choose the **Turtle Shell** session, and you're running the build. `./turtle laptop rollback` switches back to the previous build; `./turtle laptop logs` shows the turtle user's journal.

## Removing it

```sh
sudo ~/turtle-shell/turtle-tools/laptop/uninstall-root.sh   # turtle user, /opt/turtle-shell, session entry
rm -rf ~/turtle-shell && podman rmi turtle-dev
```

How the session starts and what lives where: [laptop-device guide](../../.agents/skills/turtle-engineering/guides/testing/laptop-device.md).
