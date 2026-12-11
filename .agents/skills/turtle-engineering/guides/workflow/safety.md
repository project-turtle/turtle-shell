# Safety

The machine you run on (the **host**) and the **test device** (the laptop in `.turtle.local.json`) are real, daily-driver computers. Only the throwaway KVM VMs (`_work/vms/vmN`) are sandboxes where anything goes. Machine-specific notes, if any, are in `AGENTS.local.md`.

## Hard rules on real machines

1. **Never install or run `gnome-shell` or `mutter` on the host.** Build and test inside the VMs (`./turtle vm ...`) or the test device's rootless podman container (`./turtle laptop ...`).
2. **Use `./turtle` for VMs and laptop builds/deploys** (on the test device it runs `turtle-tools/laptop/turtlectl`). No raw `qemu` or raw `ssh`/`rsync`/`scp` to VMs (`./turtle vm ssh|push|pull` wrap them with locks). Direct `ssh` to the test device (`ryly@…` or `turtle@…`) is allowed for read-only inspection and debugging; builds, deploys, and rollbacks still go through `./turtle laptop ...`.
   - Read-only, any time: `laptop status`, `builds`, `logs`.
   - Changes the next Turtle login only: `laptop deploy`, `rollback`, `prune`.
   - `turtlectl nested` opens a window on the device owner's real desktop. Only the user runs it.
3. **Never kill processes by name on real machines.** No `pkill`, `killall`, or `kill $(pgrep ...)`: the user's own `gnome-shell`, `Xwayland` and `pipewire` share those names.
4. **Never touch the user's desktop session or settings.** No `gsettings`/`dconf` writes, nothing in `~/.config`, `~/.local` or `~/.cache` outside this repo, no edits to the user's systemd units (only the transient `turtle-vm-*` units `./turtle vm` manages), and never log out, lock, suspend or reboot.
5. **No system changes.** No `dnf`, `rpm -i`, `flatpak install` or `sudo` on the host or the device. `turtle-tools/laptop/setup-root.sh` and `uninstall-root.sh` run only when the user asks, with the password from `request_secret` (or the user runs them).
6. **The `turtle` account on the test device is the playground.** Don't edit its files or mutate its session state unasked (read-only SSH inspection such as `dconf dump` or journal checks is fine); manage `/opt/turtle-shell/current` through `./turtle laptop deploy|rollback`, and read its journal with `./turtle laptop logs`.
7. **Stay inside the repo.** Everything you create goes in this repo (`_work/` for VMs, logs, screenshots and scratch files).

## Keeping the Turtle session usable

- **Pre-deploy gate:** `./turtle laptop deploy` needs a `./turtle vm session` pass for the exact code being deployed. Look at its screenshots before you deploy.
- **Immediate rollback:** if the user reports a broken Turtle login, run `./turtle laptop rollback` right away, then investigate.
- **Take turns:** `./turtle` takes and releases locks for you. Never `--force` someone else's lock unless the user tells you to.
