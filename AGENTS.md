# AGENTS.md

Turtle Shell is a GNOME Shell **51.2** fork (branch `main`; `origin` = this repo, `gnome` = upstream GNOME Shell) running on **stock Fedora Mutter** (no Mutter fork), with `turtle-settings/` as its gnome-control-center fork.

If the main checkout has an `AGENTS.local.md` (gitignored; from a worktree: `$(git rev-parse --path-format=absolute --git-common-dir)/../AGENTS.local.md`), read it too for host, laptop, and sibling-repo notes.

**The host and the test device are real, daily-driver computers.** Read [safety](.agents/skills/turtle-engineering/guides/workflow/safety.md) before running builds, tests, or deploys.

## Hard rules
1. **Never install or run `gnome-shell` or `mutter` on the host.** Build and test only in throwaway VMs (`./turtle vm ...`) or the test device's container (`./turtle laptop ...`).
2. **Use `./turtle` for VMs and laptop builds/deploys.** No raw `qemu` or raw `ssh`/`rsync`/`scp` to VMs. Direct `ssh` to the test device is allowed for read-only inspection only; builds, deploys, and rollbacks go through `./turtle laptop ...`.
3. **Never kill processes by name on a real machine.** No `pkill`, `killall`, or `kill $(pgrep ...)`: the user's own `gnome-shell`, `Xwayland`, and `pipewire` share those names.
4. **Never touch the user's desktop session or settings.** No `gsettings`/`dconf` writes, nothing in `~/.config`, `~/.local`, or `~/.cache` outside this repo, no edits to user systemd units, and never log out, lock, suspend, or reboot.
5. **No system changes.** No `dnf`, `rpm -i`, `flatpak install`, or `sudo` on the host or the test device.
6. **Stay inside the repo.** Logs, screenshots, and temporary scratch files go in `_work/` (put one-off crops/scripts in `_work/tmp/`, which auto-prunes).
7. **Work in your own git worktree and branch**, never in the main checkout: other agents often run at the same time. `./turtle` works from any worktree ([process](.agents/skills/turtle-engineering/guides/workflow/process.md)).
8. **Do what was asked.** Describe anything bigger (refactors, new tools, repo or history changes) and wait for a yes. Never rewrite **pushed/shared** history, force-push, rename remotes, delete branches, commit to `main`, or push unless asked.
9. **Pass `./turtle vm session` before deploying to the test device.** Headless tests alone miss real-app, activation, and drawing regressions.

## Tooling & commits
- `./turtle help` lists all VM, lock, snapshot, probe, COPR, ref (`ref/*` read-only clones), and laptop commands.
- `python3 turtle-tools/pr-check.py` runs fast (<5 s) gresource, test-parity, schema, syntax, and doc-link checks (same checks as GitHub PR CI).
- Never add `Co-Authored-By:` trailers in git commits (`.githooks/commit-msg` strips them automatically when `git config core.hooksPath .githooks` is enabled).

## Skills & guides

Read the matching skill's `SKILL.md` first; each points to small, single-topic guides:

- [turtle-engineering](.agents/skills/turtle-engineering/SKILL.md): safety, worktrees & process, tiered testing, VM pool, probes, laptop deploys, architecture, Settings pages, and Mutter/GNOME Shell 51 pitfalls
- [turtle-design](.agents/skills/turtle-design/SKILL.md): settled UX decisions by topic, Settings design guidelines, mockup/copy preferences, and the [glossary](.agents/skills/turtle-design/guides/glossary.md) of Turtle terms
- Recipes: [add-shell-test](.agents/skills/add-shell-test/SKILL.md), [deploy-laptop](.agents/skills/deploy-laptop/SKILL.md)
