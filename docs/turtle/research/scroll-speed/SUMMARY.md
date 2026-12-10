# Touchpad scroll speed — research summary

Participants: Claude Opus 5.5 (`r1-claims-opus.md`, consolidation) and Gemini 4 Neon high (`r1-gemini.md`, adversarial fact-check + ELF experiments in `_work/scroll-speed-gemini/`). One round; positions converged, so no challenge round was run.

## Bottom line
Ship a **libinput symbol interposer in `libshell-51.so`** that scales `libinput_event_pointer_get_scroll_value()` for `LIBINPUT_EVENT_POINTER_SCROLL_FINGER` events by `org.gnome.desktop.peripherals.touchpad scroll-speed`, plus a **slider + swipe calibration** in Turtle Settings. Live, all clients, no Mutter fork, no root. Retire it once upstream `mutter!4952` lands.

## Claim verdicts (Gemini check, re-verified by Opus where marked)
| # | Claim | Verdict | Opus re-check |
|---|---|---|---|
| C1 | `scroll-speed` key exists (0.01–100, default 1.0) | Confirmed; added by gsettings-desktop-schemas!122, merged 2026-06-28 | ✔ API query |
| C2 | Mutter 51.1 ignores it | Confirmed; upstream `main` also ignores it (only a fixed `1/DISCRETE_SCROLL_STEP` exists) | ✔ `main` seat-impl fetch: no hits; `libmutter-51.so` has 0 `scroll-speed` strings |
| C3 | Upstream MR stalled since 2021 | **Partly wrong** — !1840 stalled, but **mutter!4952** (opened 2026-03-11, last update 2026-07-10, still open) is the live upstream effort, clamping to [0.05, 10] and scaling FINGER deltas in `notify_scroll()`; Settings side is gnome-control-center!3358 (draft) | ✔ API query |
| C4 | No libinput scroll option; Mutter sets custom curve for MOTION only | Confirmed. Note: CUSTOM profile replaces adaptive motion accel, so a SCROLL curve isn't usable separately | — |
| C5 | Only call sites `meta-seat-impl.c:2259,2268` (+ v120 for wheel) | Confirmed; tablets/pads use other APIs; edge scrolling also emits SCROLL_FINGER | — |
| C6 | libmutter imports the symbol via PLT | Confirmed (`R_X86_64_JUMP_SLOT`) | ✔ readelf |
| C7 | Unversioned def in libshell interposes versioned ref | **Confirmed by experiment**, incl. Fedora LTO/`-z now`/`--as-needed`, wrong NEEDED order, and `RTLD_NEXT` forwarding. **Breaks silently** if libshell ever gains a `VERDEF` (version script) or is loaded `RTLD_LOCAL` | ✔ re-ran `app_unver`, `app_full_unver` (25.00), `app_full_badver` (bypassed, 10.00), `app_full_wrongorder` |
| C8 | Remembered workflow | Confirmed narrowed: `libinput measure touchpad-size` + `/etc/udev/hwdb.d` `EVDEV_ABS_*` resolution override (root, hwdb update, reboot; also changes pointer speed/palm geometry). libinput-config has no calibration step | — |
| C9 | Runs on a separate input thread | Confirmed: "Mutter Input Thread" | — |
| C10 | 3/4-finger gestures unaffected | Confirmed; but shell's own 2-finger consumers (StScrollView, Spotlight, pills, SwipeTracker) **are** scaled | — |
| C11 | All clients covered | Partly: Wayland + XWayland yes (legacy non-XI2 X apps step per 10 px, coarser at low factors). Not covered: Remote Desktop / EIS / virtual devices (desirable), raw evdev readers. Xorg sessions don't exist in Mutter 51 | — |

## New facts surfaced by Gemini
- Mutter 51.1 loads **libinput Lua plugins** from `$XDG_CONFIG_HOME/libinput/plugins` (`ref/mutter/src/backends/native/meta-seat-impl.c:3125-3128`, ✔ verified). Rejected: loaded once at startup (not live), sandboxed (can't read GSettings), operates on raw evdev frames (would also change pointer speed).
- libinput touchpad finger scroll uses `touchpad_constant_filter` — linear in finger distance, **independent of swipe velocity and Pointer Speed** (✔ verified, libinput 1.32 `src/filter-touchpad.c:141-184`). This makes a swipe-based calibration valid.
- Interposing `clutter_event_scroll_smooth_new` is possible but worse (private ABI, misses discrete accumulation, scales remote input).

## Disagreements resolved
| Topic | Gemini | Opus | Resolution |
|---|---|---|---|
| Double-scaling guard | Version guard brittle (backports); use env kill-switch + re-check on rebases | Agree version guard is brittle | **Middle ground:** at startup, disable the hook if the loaded `libmutter` contains the literal `scroll-speed` (Mutter can't read the key without it; today's lib has 0 hits). Keep `TURTLE_DISABLE_SCROLL_HOOK=1` as a manual kill-switch. |
| `DBL_EPSILON` false scroll-stop | Clamp and guard | Practically impossible: with factor ≥ 0.05 a delta would need to be < 4e-15 to underflow | Clamp to [0.05, 10] (matches !4952) — that alone suffices; no extra guard needed. |
| Calibration target | Monitor height makes result depend on which monitor Settings is on | Accept | Use a fixed logical-pixel target (e.g. one full-pad swipe = N logical px, with ½/1/2 "page" presets defined in px). |
| Slider range | 0.25× too high a floor | Accept | Log slider 0.1×–4×; calibration may write down to 0.05×. |
| Thread safety | `dlsym` pointers + log flag also need once-init | Accept | Resolve real pointers once with `g_once_init_enter` (or at shell init, before input arrives). |

## Required implementation details (day-one must-fix)
1. Hook in a new file listed in `libshell_private_sources` (no GIR), `__attribute__((visibility("default"), used))`; **never** add a version script to libshell.
2. Filter on `libinput_event_get_type(libinput_event_pointer_get_base_event(ev)) == LIBINPUT_EVENT_POINTER_SCROLL_FINGER`; leave CONTINUOUS (trackpoint) and wheel alone.
3. Factor stored as an atomic, written from the main thread on `changed::scroll-speed`, clamped to [0.05, 10].
4. Self-check: log once on first hooked call; add a test that asserts `libmutter`'s PLT binds to libshell (e.g. `dladdr` on the resolved symbol at startup, warn if it isn't ours).
5. Auto-disable when `libmutter` itself references `scroll-speed`; env kill-switch.
6. Calibration: `GtkEventControllerScroll` **without** `KINETIC`, accept only `GDK_SCROLL_UNIT_SURFACE` from `GDK_SOURCE_TOUCHPAD`, sum signed `dy` between scroll-begin/end then `fabs`, divide out current factor, average 2–3 swipes, discard tiny/aborted swipes.

## Open risks
- Relies on Mutter keeping the libinput call (stable public ABI, but Mutter could restructure); self-check makes breakage visible rather than silent.
- Users who also run libinput-config (`/etc/ld.so.preload`) get double scaling.
- Shell's own two-finger gestures (SwipeTracker) change feel with the factor — verify the overview/workspace swipe still feels right.
- VM testing needs an emulated uinput touchpad (Mutter virtual devices bypass libinput); final validation on the laptop.

## Decisions (user, 2026-12-09)
- Calibration target: one full-pad two-finger swipe ≈ one page.
- Touchpad only; mouse wheel out of scope.
- Gestures in scope too (see below).

## 3/4-finger gestures
- libinput reports them as gesture events, not scroll events, so the scroll hook doesn't touch them (`meta-seat-impl.c:2687-2736`).
- The shell itself is the consumer (workspace switching, overview, Spotlight swipes) through `js/ui/swipeTracker.js`, which uses **unaccelerated** deltas (`swipeTracker.js:142`), so Pointer Speed has no effect. It treats a fixed 300 (vertical) / 400 (horizontal) touchpad units as one full page (`swipeTracker.js:13-14,183`), whatever the size of the touchpad.
- Fix: plain Turtle JS. Scale the touchpad delta in `TouchpadSwipeGesture` by a new Turtle setting (e.g. `touchpad-gesture-speed`). Live, no hack, roughly half a day.
- Calibration: the same full-pad swipe measurement tells us the touchpad's size in those units, so one calibration can set both values: scroll so a full swipe ≈ one page, gestures so a full swipe ≈ one workspace/view. Each value keeps its own slider for fine-tuning.
  - Changed 2026-12-09 after trying it on the laptop: gestures calibrate so a swipe across **half** the pad ≈ one workspace/view (gesture = 600 / units instead of 300 / units, ≈ 0.8× on a ~70 mm pad). A full-pad swipe per workspace made gestures much slower than stock.

## Next steps
1. Prototype the hook in `src/` + startup self-check; verify binding in a VM with an evemu touchpad recording.
2. Slider + calibration dialog in `turtle-settings/panels/mouse/` (key/semantics compatible with gnome-control-center!3358).
3. `turtleSession` in VM, then laptop deploy.
4. Track mutter!4952; consider contributing review/testing there so the interposer can be deleted.
