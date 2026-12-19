---
name: deploy-laptop
description: |
  Checklist for deploying turtle-shell changes to the test device (the laptop in .turtle.local.json) so the user can try them in a real Turtle session. Read before any laptop build, test, or deploy.
---

# Deploy to the test device

Read [safety](../turtle-engineering/guides/workflow/safety.md) and [laptop-device](../turtle-engineering/guides/testing/laptop-device.md) first.

1. **From your worktree, check what you're deploying.** `git status`: only your own changes, ideally committed on your branch. Never deploy the main checkout while other agents may be editing it.

2. **Pass the VM session check for this exact code:**
   ```sh
   ./turtle vm session      # or ./turtle vm suite for shared core changes
   ```
   Open the `turtleSession` screenshots it lists. The pass is keyed on the file contents; editing anything other than docs invalidates it.

3. **Check the device (read-only):** `./turtle laptop status`.
   - Confirm what branch is currently live (if you're investigating a bug reported from the laptop, check this *first* so you don't chase another branch's build).
   - If `host` mutter/gnome-shell versions differ from `image`, run `./turtle laptop image` first.

4. **Deploy:** `./turtle laptop deploy`. It checks the VM pass, flags if it is replacing a live build from a different branch, waits for the laptop lock, syncs, builds in the container, smoke-tests against the device's libmutter, switches `/opt/turtle-shell/current`, and prints the live `current:` line.

5. **Tell the user:**
   - the build ID from the `current:` line and its `branch@commit`,
   - to log out of Turtle and back in,
   - a short list of what only real hardware can verify (touchpad feel, HiDPI, hotplug…).

6. **If they report breakage:** `./turtle laptop rollback` first, then `./turtle laptop logs` (`--raw -b -1` after a freeze or reboot).
