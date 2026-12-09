# Round 1 claims + proposed plan (Claude Opus 5.5)

## Findings
C1. gsettings-desktop-schemas 51 ships `org.gnome.desktop.peripherals.touchpad scroll-speed` (double, 0.01–100, default 1.0). [verified: /usr/share/glib-2.0/schemas/org.gnome.desktop.peripherals.gschema.xml:13]
C2. Stock Mutter 51.1 never reads `scroll-speed`; no scroll factor exists anywhere in its input path. [verified: grep of ref/mutter/src for scroll-speed/scroll_speed — no hits]
C3. Upstream Mutter MR !1840 ("Add scrolling speed configuration") has been open/stalled since 2021; a downstream (aurora-silicon/alarm-aurora PR #460) patches Mutter to multiply finger scroll deltas by `scroll-speed`. [verified: web search; not independently opened]
C4. libinput has no scroll speed config option. Its custom accel profile supports `LIBINPUT_ACCEL_TYPE_SCROLL`, but Mutter 51 only sets `LIBINPUT_ACCEL_TYPE_MOTION`. [verified: ref/mutter/src/backends/native/meta-input-settings-native.c:548-551]
C5. Mutter reads two-finger/continuous scroll deltas via `libinput_event_pointer_get_scroll_value()` in `notify_continuous_axis` and wheel via `..._get_scroll_value_v120()` in `notify_discrete_axis`. [verified: ref/mutter/src/backends/native/meta-seat-impl.c:2259,2268,2292,2298]
C6. `/usr/lib64/libmutter-51.so` imports `libinput_event_pointer_get_scroll_value@LIBINPUT_1.19` as UND (PLT), FLAGS_1 = NOW NODELETE (no -Bsymbolic relevance since it's an external symbol). [verified: readelf --dyn-syms]
C7. `/usr/bin/gnome-shell` NEEDED order starts with `libshell-51.so`, then `libst-51.so`, ..., `libmutter-51.so`. libinput is only a transitive dep (via libmutter). Therefore an exported, unversioned definition of `libinput_event_pointer_get_scroll_value` in `libshell-51.so` precedes libinput in global symbol lookup and interposes libmutter's call; glibc accepts an unversioned definition for a versioned reference. [verified: readelf -d; interposition/version-match semantics unverified by experiment]
C8. The user's remembered "slide across the whole touchpad to calibrate, then edit a config file and restart" workflow is likely `libinput measure touchpad-size` + a hwdb `EVDEV_ABS_*` resolution override (or libinput-config's `/etc/libinput.conf` `scroll-factor` via LD_PRELOAD). [unverified]
C9. Mutter's libinput event processing runs on a dedicated input thread (MetaSeatImpl), so the hook must read the factor atomically. [unverified in this round]
C10. Three-finger gestures are libinput gesture events, not scroll events, so they're unaffected by scaling scroll values. [unverified]
C11. Scaling at this point affects all Wayland clients and Xwayland clients equally, and client-side kinetic scrolling scales accordingly. [unverified — reasoning]

## Proposed plan
1. Shell (C in `src/`, linked into libshell): define `libinput_event_pointer_get_scroll_value`, forward to the real one via `dlsym(RTLD_NEXT, ...)`, multiply by an atomic factor only for `LIBINPUT_EVENT_POINTER_SCROLL_FINGER` (leave wheel/v120 alone). Main thread watches `org.gnome.desktop.peripherals.touchpad scroll-speed` and updates the atomic → live.
   - Guard against double scaling if a future Mutter honors `scroll-speed` itself (disable hook by Mutter version).
   - One-time log when the hook first fires to detect silent breakage.
2. Settings (`turtle-settings/panels/mouse/`): "Scroll Speed" slider (log scale 0.25×–4×) under Touchpad → Scrolling writing `scroll-speed`; "Calibrate…" dialog: user swipes two fingers top→bottom of the pad 2–3×, measure finger-phase deltas from GtkEventControllerScroll, divide out current factor, choose factor so one full-pad swipe ≈ ½/1/2 screens; then open existing Test Settings.
3. Testing: Mutter virtual input devices bypass libinput, so VM tests need an emulated uinput touchpad (e.g. evemu); final check on laptop.
4. Alternatives rejected: Mutter patch (breaks stock-Mutter rule), hwdb resolution trick (root, restart, also changes pointer speed), libinput-config LD_PRELOAD (root, restart), shell-JS intercept + virtual device re-injection (shell doesn't see client-bound events without a grab).
