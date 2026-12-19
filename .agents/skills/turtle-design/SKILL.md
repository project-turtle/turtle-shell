---
name: turtle-design
description: |
  Settled UX and visual design decisions for Turtle Shell (panel, workspaces, overview, Spotlight, dock, folder popups, controls, Bluetooth, windows, appearance, and Settings). Read before designing or modifying any user-facing behavior so you do not re-ask or contradict settled choices.
---

# Turtle design

Direction: macOS-like, mouse- and keyboard-friendly GNOME Shell fork with fluid 1:1 trackpad gestures (original reference mockup: `docs/turtle/redesign-mockup.html`).

Read only the guide(s) matching your task:

| Guide | Covers |
|---|---|
| [panel-and-workspaces](guides/panel-and-workspaces.md) | Top bar, notifications, app indicators, per-monitor workspaces, workspace pills, seam, overview |
| [dock-and-folders](guides/dock-and-folders.md) | Dock, hide modes, minimize/genie, dots, window picker, app/dock menus, pinned folders, drives & trash, attention marks |
| [spotlight-and-clipboard](guides/spotlight-and-clipboard.md) | Spotlight Search/Apps/Clipboard views, shortcut recorder, custom launchers, drag-out, speed guarantees |
| [controls-and-bluetooth](guides/controls-and-bluetooth.md) | Top bar & quick settings Controls, 2×1 tile layouts, Edit Mode, Bluetooth devices & BudsLink, Turtle Extensions |
| [windows-and-appearance](guides/windows-and-appearance.md) | Blur & Transparency, Bring Forward & dimming, Dragging Files, PiP, Tag Along, window menu, Shake to Enlarge, touchpad speed |
| [settings](guides/settings.md) | Turtle Settings IA, Appearance color hub, expanders, `Advanced` subpages, copywriting, illustrations, panel map |
| [glossary](guides/glossary.md) | Consistent Turtle Shell terms for code, docs, and replies |

## Working with the user on UI changes

- **Mockups first:** for non-trivial UI or layout changes, show rendered HTML mockups (e.g. via `html_preview` / `html_render`) before implementing. Never use ASCII art mockups.
- **Plain, concise copy:** keep UI labels, subtitles, and user-facing replies short and jargon-free (see [settings § Copywriting](guides/settings.md#5-copywriting)).
- **Deferred — do not sneak in unasked:** ports of extension controls (Vitals, GSConnect), movable clock/workspace indicator/system menu, `×` remove badges in Edit Mode.
