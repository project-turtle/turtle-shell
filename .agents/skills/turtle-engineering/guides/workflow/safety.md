# Safety

Both this desktop host and `ryly@rylys-laptop` are **real daily-driver machines**. Only the throwaway KVM VMs (`_work/vms/vm1`, `_work/vms/vm2`, and legacy `~/vms/turtle`) are sandboxes where anything goes.

## Hard rules on real machines

1. **Never install or run `gnome-shell` or `mutter` on this desktop host.** Build and test inside the VMs (`./turtle vm ...`) or the laptop's rootless podman container (`./turtle laptop ...`).
2. **Use `./turtle` (and `turtle-tools/laptop/turtlectl` on the laptop) for everything.**
   - Safe any time: `image`, `build`, `test`, `status`, `logs`, `builds`.
   - Changes next Turtle login only: `deploy`, `rollback`, `prune`.
   - `nested` opens a window on the user's real desktop — **never run it unless the user explicitly asks** (`--yes-user-asked`).
   - `stop` removes only containers labeled `org.turtle-shell.managed=1`.
3. **Never kill processes by name on real machines.** No `pkill`, `killall`, or `kill $(pgrep ...)`. The user's own `gnome-shell`, `Xwayland`, and `pipewire` share those names.
4. **Never touch the owner's desktop session or settings.** No `gsettings`/`dconf` writes, nothing in `~/.config`, `~/.local`, or `~/.cache` outside this repo, no edits to the user's systemd units (only transient `turtle-vm-*` units managed by `./turtle vm`), and never log out, lock, suspend, or reboot.
5. **No system changes.** No `dnf`, `rpm -i`, `flatpak install`, or `sudo` on this host or the laptop. `turtle-tools/laptop/setup-root.sh` and `uninstall-root.sh` run only with explicit user approval and `request_secret`.
6. **The `turtle` account on the laptop is the playground.** Never log into it interactively or edit its files; only manage `/opt/turtle-shell/current` via `turtlectl deploy`/`rollback` and read its journal via `./turtle laptop logs`.
7. **Stay inside the repo directory.** Everything agents create goes in `/home/ryly/Code/turtle-shell/` (`_work/` for VMs, snapshots, logs, screenshots). Do not scatter `shots-probe-*` directories into `~/vms/turtle/`.

## Keeping the Turtle session usable

- **Pre-deploy gate:** always pass `./turtle vm session` (real Nautilus + Text Editor in `turtle` mode) and visually inspect its screenshots before deploying to the laptop.
- **Immediate rollback:** if the user reports a broken Turtle login, run `./turtle laptop rollback` right away so their next login works while you investigate.
- **Take your turn:** hold a lock (`./turtle lock`) whenever mutating a VM or the laptop. Never `--force` someone else's lock unless the user tells you to.
