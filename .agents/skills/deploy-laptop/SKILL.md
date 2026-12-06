---
name: deploy-laptop
description: |
  Safe end-to-end checklist for deploying turtle-shell changes to the user's real test laptop (ryly@rylys-laptop). Read before running any laptop build, test, or deploy.
---

# Deploy to the laptop

Read [safety](../turtle-engineering/guides/workflow/safety.md) and [laptop-device](../turtle-engineering/guides/testing/laptop-device.md) first.

## Checklist

1. **Check git status & commit a clean checkpoint** (at the repo root):
   ```sh
   git status
   ```
   Never revert edits you didn't make; never add yourself as a co-author.

2. **Run the VM regression suite + realistic session test:**
   ```sh
   ./turtle vm suite --parallel
   ```
   - `turtleSession` runs with real Nautilus and GNOME Text Editor in `turtle` mode.
   - Visually inspect the pulled screenshots in `_work/shots/<run>-turtleSession/` with `read_file`.
   - Passing `turtleSession` writes `_work/last-session-pass.json` for this exact git HEAD + diff.

3. **Check laptop versions (read-only):**
   ```sh
   ./turtle laptop status
   ```
   - If host `mutter`/`gnome-shell` versions differ from `image`, rebuild the container first: `./turtle laptop image`.
   - Note if a `turtle` session is currently logged in (deploying will not interrupt it; the new build takes effect at the next Turtle login).

4. **Deploy via `./turtle laptop deploy`:**
   ```sh
   ./turtle laptop deploy
   ```
   This automatically:
   - verifies the `turtleSession` pre-deploy gate matches the current tree,
   - acquires the `laptop` lock (waiting in queue if another agent is using it),
   - syncs with the safe `rsync` filters (protecting `gnome-shell/subprojects/`),
   - builds inside `turtle-dev`,
   - runs all headless tests in `turtle-tools/tests.list` inside the container,
   - deploys atomically to `/opt/turtle-shell/current` **only if all tests pass**,
   - prints the live `current:` build ID and releases the lock.

5. **Report clearly to the user:**
   - Exact deployed build ID (copied directly from the `current:` output).
   - Commit SHA on `main`.
   - Remind them to log out of Turtle and back in for the new build to take effect.
   - Short real-hardware checklist (only what VMs can't verify: real touchpad feel, HiDPI scaling, physical monitor hotplug, etc.).

6. **If the user reports breakage:** immediately run `./turtle laptop rollback` and pull `./turtle laptop logs` before investigating.
