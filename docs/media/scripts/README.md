# README media

The animated pictures in the top-level README (`docs/media/*.webp`) and their
VP9 masters (`docs/media/masters/*.webm`, for the website and a Tips app).

| Script | What it does |
|---|---|
| `export.sh` | Everything: stage, hold up to 3 VMs (`--vms N`; extra ones only if free), build, record the clips spread over them, release the VMs, render, verify (`--render`, `--verify` for parts) |
| `publish.sh` | Verifies every `.webp` is under GitHub Camo's 5 MB limit, force-pushes `docs/media/*.webp` and `masters/*.webm` as a single commit to `project-turtle/turtle-media`, and rewrites `README.md` URLs with `?v=<sha>` (`--dry-run` to check, `--local` to flip `README.md` back to local `docs/media/*.webp` for offline VS Code preview) |
| `stage.sh` | `_work/media/stage/`: stock Fedora wallpapers, sample files, app icons + `.desktop` entries for the VM |
| `capture.sh <clip>` | Records `vm/clips/<clip>.js` in a VM (via `./turtle vm ssh/push/pull`), frames to `_work/media/frames/<clip>/`. The clip's `// media: slow=N` header (default 6) or `--slow N` sets the slow-down |
| `render.py <clip>...` | Frames → steady 30 fps with a drawn pointer and a crossfaded loop → VP9 master `.webm` (CRF 20), `.webp` (Pillow/libwebp, quality 98, method 4, a key frame every second), contact sheet. Several clips render in parallel (`-j N`, default one per 4 CPUs, at most 4). `--draft`: only the sheet and a rough `_work/media/drafts/<clip>.webm` in seconds, for working on a clip's choreography; `--no-webp` skips the WebP |
| `illustrate.py` | Unused: the old pycairo drawing of `windows.webp`, kept for reference (`windows` is a VM clip now) |
| `vm/recorder.js` | In the VM's test shell: slows animations (`St.Settings.slow_down_factor`, default ×6), grabs `Shell.Screenshot` frames stamped with video time and pointer position, and shows each shortcut it presses on screen (`Main.keyDisplay`, `js/ui/turtle/keyDisplay.js`) |
| `vm/run-clip.js`, `vm/common.js` | The clip runner and shared setup (sample files, dark style, steady carets, close-only window buttons, no version label, opening Files/Text Editor/Settings, a bigger screen, xdg-desktop-portal for live app tinting) |
| `vm/clips/<clip>.js` | One clip each: `hero`, `dock`, `multi-monitor`, `spotlight`, `controls` (1920×1080), `appearance`, `windows`. `TURTLE_MEDIA_PROBE=1` (via `CLIP_ENV`) makes some stop early to measure positions |

The VM renders in software, so clips are recorded in slow motion and
resampled: the result plays at real speed at 30 fps. Timers that aren't
shell animations (intellihide delays, slot delays, hover delays) run at real
time, so they look quicker in the video; text carets would blink six times
too fast, so carets don't blink in the clips. capture.sh starts the shell
with `TURTLE_SHOW_SHORTCUTS=1`, so the shortcuts a clip presses show as
keycaps at the bottom left (the key display scales its own hold time by the
slow-down factor).

The VM's test bus has no settings portal and can't D-Bus-activate apps:
GTK then takes the caret and window buttons from `gtk-4.0/settings.ini`
(common.js writes it), the appearance clip starts xdg-desktop-portal itself,
and the dock clip opens files dropped on Text Editor with its Exec line.

Contact sheets land in `_work/media/sheets/<clip>.png`: look at them before
publishing. `docs/media/` is gitignored.

Recording speed: a VM grabs 5–11 frames per wall-clock second depending on
the clip (fewer while other VMs build), so a clip gets that × slow frames per
second of video. ×6 is the default; `dock` and `multi-monitor` (heavy:
29 and 33 fps at ×6) use ×8, `windows` (light) ×4, all about 37–49 fps.
`spotlight` (33 fps) and `controls` (stutters on maximize and edit layout)
are not light enough for ×4. Check `frames.json` (frames per second of
video, gaps over 33 ms) before changing a clip's slow-down. Recording on
three VMs at once costs each clip 1–9 % of its frames.
