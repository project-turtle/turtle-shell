# Process

## Before you start

- Read the matching topic guide under [turtle-design](../../../turtle-design/SKILL.md) if your task touches UI, panel, workspaces, overview, dock, Spotlight, controls, or Settings. Don't re-ask settled decisions.
- **Work in your own worktree on your own branch**, never in the main checkout. `./turtle` works from any worktree (the shared VM pool lives in the main checkout's `_work/`).
- Run `git status` before editing and before committing. Never revert, stash, or commit changes you didn't make.

## Started in the main checkout?

T3 Code defaults new threads to worktrees, so you should already be in one. If a thread still starts in the main checkout (`git rev-parse --show-toplevel` is the main checkout, or `t3_worktree_status` says `attached: false`), reading is fine — move before editing:

- **T3 Code:** call `t3_worktree_handoff` last in your turn with `branch: "t3/<topic>"`, `baseRef: "origin/main"`, and a full `continuationPrompt`. (`AGENTS.local.md` stays in the main checkout.)
- **Without T3:** `git worktree add .claude/worktrees/<topic> -b t3/<topic> origin/main` and work there.
- Never move edits with `git stash`: the stash stack is shared across every worktree. If you already edited the main checkout, tell the user first.

## Scope & git hygiene

- Do what was asked. Describe anything bigger (refactors, new tools, repo or history changes, new dependencies) and wait for a yes.
- **Never rewrite pushed or shared history**, force-push, move/rename remotes, change submodules, delete branches, commit to `main`, or push unless asked.
- Cleaning up **unpushed** local commits on your own feature branch (amending a typo or folding a fixup before pushing/opening a PR) is fine and preferred over leaving noisy fixup commits.
- Commit on your branch when a milestone works, so `HEAD~1` is a clean rollback and negative-test baseline.
- Never add `Co-Authored-By:` trailers. Enable the repo hook once per clone with `git config core.hooksPath .githooks` (`.githooks/commit-msg` strips them automatically).
- **Pull requests:** open against `project-turtle/turtle-shell` `main` (use `gh --repo project-turtle/turtle-shell` if needed). Merge PRs with a **merge commit** (the repo convention), after checking GitHub's fast PR sanity checks pass.

## Implementation

- **Keep the upstream diff small** (see [architecture](../code/architecture.md)).
- **Fix the cause, not the symptom.** Read `ref/mutter/` and the module's header comment before adding timers or workarounds.
- Put temporary scratch files, diff patches, probe scripts, and cropped screenshots in `_work/tmp/` (auto-pruned after 7 days) — not directly at the root of `_work/`.
- **Changed how a feature works, its name, or where its setting is?** Update its tip in `data/tips/tips.json` (and its picture in `data/tips/make-pictures.py`, then run it).
- New `js/ui/turtle/*.js` files must be listed in `js/js-resources.gresource.xml`.
- New tests go in both `tests/meson.build` and `turtle-tools/tests.list` (recipe: [add-shell-test](../../../add-shell-test/SKILL.md)).
- **Linting:** `eslint` is not installed on the host. Check JS syntax with `gjs -m` (or a VM run) and run `python3 turtle-tools/pr-check.py` to verify gresource entries, test parity, GSettings schemas, script syntax, tips, and doc links in <5 s.

## Testing (pick the right tier)

Match the test scope to what changed instead of running the full suite on every small edit:

| What changed | Run |
|---|---|
| Docs, skills, or README only | `python3 turtle-tools/pr-check.py` (no VM run needed) |
| `turtle-settings/` only (no shell JS/C changes) | `./turtle vm test settingsPages settingsInput` (+ `settingsLaunchers` if shortcuts changed) and inspect the screenshots |
| Single feature in `js/ui/turtle/<feature>.js` | `./turtle vm test <its test> --bg striped`, `./turtle vm negative-test <test> --revert HEAD~1` for bug fixes, plus `./turtle vm session` if real apps/dock/panel/overview/focus are affected |
| Shared core (`virtualWorkspaces`, `panelLook`, `blur`, `windowManager`, `main`, C hooks, upstream rebases) or pre-release sweep | `./turtle vm suite` (`--all` for DnD/folder popups or an upstream rebase) |

- **Be exact about what was tested.** Compiled ≠ tested; headless test ≠ real-app session; VM ≠ real hardware (touchpad feel, monitor hotplug, HiDPI, real GPU).
- **Look at the screenshots** (the run lists their file names). `metaWindow.is_hidden()` alone misses stuck workspace switches and drawing bugs.
- **A failing test is a real failure** until you show otherwise. Known-broken tests are marked `broken` in `tests.list` and skipped by the suite; don't wave other failures away as flaky. If one really is flaky, say which check, how often, and tell the user.

## Handing off

- After a laptop deploy, report the exact `current:` build ID `./turtle laptop deploy` printed and its `branch@commit`, list only what the VM couldn't verify (touchpad feel, hotplug, HiDPI…), and remind the user to log out of Turtle and back in.
