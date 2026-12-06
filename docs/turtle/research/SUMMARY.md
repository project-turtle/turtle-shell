# Architecture & research summary

Distilled conclusions from multi-round Opus 5.5 vs Gemini 4 Neon debates and VM experiments (2026-12-04/05). Raw round-by-round transcripts were archived outside the repo.

## Core architectural decisions

1. **Fork GNOME Shell, stay on stock Fedora Mutter.**
   - Most redesign features remove or reshape core shell code (panel, overview, app grid, dock, Spotlight), which is far cleaner in a small-diff fork than runtime extension monkey-patching.
   - Carrying a custom Mutter fork is rejected unless strictly unavoidable: packaging requires tracking ~5 Fedora Mutter point/security releases per 6-month cycle plus `install_rpath`/`libexecdir`/`udev_dir` fixes so Fedora's system `libmutter-51` doesn't shadow it.
   - Both high-risk features (per-monitor workspaces and app↔shell file DnD) were proven to work on stock Mutter 51.

2. **Per-monitor workspaces: "parking" on stock Mutter (`js/ui/turtle/virtualWorkspaces.js`).**
   - Visible windows live on Mutter real workspace `0` (`STAGE`); hidden windows are parked on never-shown real workspace `1` (`PARK`).
   - Rejected: rewriting Mutter's `MetaWorkspaceManager` (~110 call sites) and using `inhibit_mapped()` as default (VM-proven to break "needs attention" alerts, link tiled windows across workspaces, and report X11 apps as minimized).
   - Required day-one hardening (all implemented):
     - show → focus → hide switch order;
     - never provisionally park new windows before first map (avoids dock-launch activation recursion storm);
     - idle-deferred stray-switch guard (never synchronously re-enter `active-workspace-changed`) + focus restoration + `_switchWorkspace` animation skip;
     - invalidate `shell-app.c` window sort on `workspace-changed`;
     - guard `_NET_NUMBER_OF_DESKTOPS` against X11 clients deleting `PARK`;
     - reconcile on `workspace-changed` in an idle; monitor identity by vendor/model/serial across hotplug.
   - See [workspaces-notes.md](workspaces-notes.md).

3. **Universal file drag-and-drop: adopted GTK4 `Meta.WaylandClient` helper (`data/turtle-dock-drop-helper.js`).**
   - Stock Mutter cancels drops over St/shell UI and cannot start Wayland drags from shell UI.
   - Solution: one lightweight GTK4 helper subprocess hosts two titled `UTILITY` toplevels adopted into shell holders above the dock:
     1. invisible dock drop target (`js/ui/turtle/dockDrop.js`),
     2. pinned folder file-grid popup (`js/ui/turtle/dockFolders.js`) with async thumbnails and bidirectional Wayland DnD.
   - File copy/move uses Nautilus's `org.gnome.Nautilus.FileOperations2` D-Bus API (progress, conflicts, Undo) with GIO fallback; app launches use `app_info.launch_uris()`.
   - Known upstream Mutter 51 bug: X11 → Wayland drops fail on HiDPI scaled screens (`meta-xwayland-dnd.c` uses Wayland logical coords instead of `meta_xwayland_get_effective_scale()`). Works at 100% scale; affects stock GNOME too.
   - Fallback Mutter patch (~72 lines in existing Mutter DnD file + new files) was prototyped and verified as an upstream candidate if shell-as-drag-source ever becomes required.
   - See [dnd-notes.md](dnd-notes.md).

4. **Live blur & quick settings (deferred).**
   - Stock GNOME's background blur effect doesn't downscale below 256 px, redraws every frame, has square corners, and doesn't work on the offscreen-painted panel; measure on real laptop GPU or investigate exposing Mutter 51's `meta_compositor_set_background_blur_params` when tackling blur.
   - Quick settings 1×1 and 2×1 tiles can reuse the existing `column-span` grid once toggles have stable IDs.
