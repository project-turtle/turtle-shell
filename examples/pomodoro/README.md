# Pomodoro Timer — an example Turtle Extension

A focus timer for Turtle Shell's top bar and quick settings. It's meant to be
read: `extension.js` shows the Turtle Extension API (apiVersion 1) and
`timer.js` holds the timer logic.

This copy stays on API 1.0 (its own ring drawing) because the shell's tests use
it. The published Pomodoro
([project-turtle/ext-pomodoro](https://github.com/project-turtle/ext-pomodoro))
uses the shared ring meter of API 1.1, and its README is the full guide.

## Try it

```sh
turtle-ext link examples/pomodoro      # loads it from this folder
turtle-ext watch com.example.pomodoro  # reload whenever a file changes
turtle-ext logs com.example.pomodoro --follow
```

The control shows up in quick settings the first time (a notification says
so; Edit Layout… moves it to the top bar). Right-click it for its settings and
**Reload Extension**; turn on Auto Reload with `turtle-ext watch` or in
Settings → Extensions.

## What it uses

| API | Where |
|---|---|
| `ctx.registerControl({...})` | the Pomodoro control (toggle, menu, text, status icon) |
| `createIndicatorActor()` | the progress ring (an `St.DrawingArea`) in the top bar |
| `buildMenu(menu)` | Start/Pause, Skip, Reset, focus length, a custom row (`menu.addWidget`) |
| `getContextSettings()` | right-click settings; Focus Length is a `submenu` entry (a row that expands in place) |
| `handle.rebuildMenu()`, `handle.notifyContextSettingsChanged()` | after the focus length changes |
| `ctx.store` | durations, notifications, and the timer's state (kept across reloads) |
| `ctx.addInterval()` | the 1-second tick (removed by itself on disable) |
| `ctx.notify()`, `ctx.log()` | end of a phase |

## Packaging

A `.turtle-ext` file is a ZIP of the folder's contents (or of the folder)
renamed: `cd examples/pomodoro && zip -r ../pomodoro.turtle-ext .`. Install it
with `turtle-ext install pomodoro.turtle-ext` (or Settings → Extensions → +),
or attach it to a GitHub release and `turtle-ext install github:owner/repo`.
