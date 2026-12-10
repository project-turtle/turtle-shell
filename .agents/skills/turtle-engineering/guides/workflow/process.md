# Process

## Before you start

- Read [redesign-spec](../../../turtle-design/guides/redesign-spec.md) if your task touches UI, panel, workspaces, overview, dock, Spotlight or gestures. Don't re-ask settled decisions.
- **Work in your own worktree on your own branch**, never in the main checkout. Several agents often run at once; edits in a shared checkout end up in each other's tests, commits and laptop builds. `./turtle` works from any worktree (the VM pool lives in the main checkout's `_work/`).
- Run `git status` before editing and before committing. Never revert, stash, or commit changes you didn't make.

## Scope

- Do what was asked. Before anything bigger than the request (a refactor, a repo or history change, a new dependency, a new tool), describe it and wait for a yes.
- Never rewrite history, force-push, move or rename repos/remotes, change submodules, or delete branches unless the user asks for that specifically.
- Commit on your branch when a milestone works, so `HEAD~1` is a clean rollback and negative-test baseline. Push and open a PR when the user asks. Never commit to `main` directly.
- Never add yourself as a co-author on commits.

## Implementation

- **Keep the upstream diff small** (see [architecture](../code/architecture.md)).
- **Fix the cause, not the symptom.** Read `ref/mutter/` and the module's header comment to understand why something happens before adding timers or workarounds.
- New `js/ui/turtle/*.js` files go in `js/js-resources.gresource.xml`.
- New tests go in both `tests/meson.build` and `turtle-tools/tests.list` (recipe: [add-shell-test](../../../add-shell-test/SKILL.md)).

## Testing

Pick the smallest run that answers your question:

| You changed | Run |
|---|---|
| One feature | `./turtle vm test <its test>` (add `--bg striped` for anything visual) |
| A fix for a bug | also `./turtle vm negative-test <test> --revert HEAD~1` to prove the test catches it |
| Something real apps touch (dock launches, DnD, activation, Spotlight) | `./turtle vm session` |
| Shared code (workspaces, panel, layout), or before a PR or deploy | `./turtle vm suite` (`--all` for DnD/folder popups or an upstream rebase) |

- **Be exact about what was tested.** Compiled ≠ tested; headless test ≠ real-app session; VM ≠ real hardware (touchpad feel, monitor hotplug, HiDPI, real GPU).
- **Look at the screenshots** (the run lists their file names). `metaWindow.is_hidden()` alone misses stuck workspace switches and drawing bugs.
- **A failing test is a real failure** until you show otherwise. Known-broken tests are marked `broken` in `tests.list` and skipped by the suite; don't wave other failures away as flaky. If one really is flaky, say which check, how often, and tell the user.

## Handing off

- After a laptop deploy, report the exact `current:` build ID `./turtle laptop deploy` printed and its branch, list only what the VM couldn't verify (touchpad feel, hotplug, HiDPI…), and remind the user to log out of Turtle and back in.
