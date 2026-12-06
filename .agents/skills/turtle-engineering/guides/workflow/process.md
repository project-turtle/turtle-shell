# Process

## Before you start

- Read [redesign-spec](../../../turtle-design/guides/redesign-spec.md) if your task touches UI, panel, workspaces, overview, dock, Spotlight, or gestures — don't re-ask settled decisions.
- Check `git status` before editing and before committing. Other agents may be working in the same tree or a worktree. Never revert edits you didn't make.
- If working on a complex or risky architectural tradeoff, consider the multi-agent [research-debate](../../../research-debate/SKILL.md) workflow first.

## Implementation discipline

- **Keep the upstream diff tiny.** Put new features in dedicated modules under `js/ui/turtle/` and wire minimal hooks into upstream files. Every GNOME release (6-month cadence) requires rebasing.
- **Fix the cause, not the symptom.** Read `ref/mutter/` and `js/ui/turtle/` to understand why Mutter or GNOME Shell behaves a certain way before adding timers or workarounds.
- **Check both `tests/meson.build` and `turtle-tools/tests.list`** whenever you add a shell test. Both `./turtle vm` and `turtle-tools/laptop/turtlectl` read `turtle-tools/tests.list` as the single source of truth.
- **Verify negative cases safely.** Never `sed` inside a VM's `~/gnome-shell` in place (that triggers the rsync/ninja mtime stale-build trap). Use `./turtle vm negative-test <test> --revert HEAD~1` (or `--patch`).

## Commits & branches

- This repository root is the git repo (branch `main`, remote `upstream` → GNOME Shell `51.1`).
- Never add yourself as a co-author on git commits.
- Commit working milestones before starting a new phase so `HEAD~1` is always a clean rollback and negative-test baseline.

## Testing & reporting

- **Be exact about what was tested.** Compiled != tested; headless unit test != real-app session test; VM != real hardware (touchpad gestures, monitor hotplug, HiDPI scaling, real GPU).
- **Inspect screenshots visually.** Do not rely solely on `metaWindow.is_hidden()` — bugs like stuck Mutter workspace switches or overlapping wallpapers only show up in rendered frames or `actor.visible`.
- **Report exact build IDs.** `./turtle laptop deploy` prints the live `current:` line read back from the laptop — always report that exact ID so the user knows which build is active.
- **Give a short hardware test checklist** after deploying to the laptop, listing only what the VM could not verify (real touchpad feel, physical monitor hotplug, HiDPI scaling, etc.), and remind the user to log out of Turtle and back in.
