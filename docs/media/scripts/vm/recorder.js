// Frame recorder for README media, run INSIDE a throwaway Turtle VM only.
//
// The VMs paint with a software renderer, so a real-time screencast would
// be a slideshow. Instead the recorder slows every shell animation down
// (St.Settings.slow_down_factor, which AnimationUtils.adjustAnimationTime
// applies to every ease()) and grabs frames with Shell.Screenshot as fast as
// it can. Each frame is stamped with its "video time" (real time divided by
// the slow-down factor) and the pointer position, so the host can resample
// the frames to a steady frame rate and draw the cursor on top
// (docs/media/scripts/render.py).
//
// Scripted motion must use the recorder's video-time helpers (R.wait,
// R.glide, R.key...), which multiply every pause by the slow-down factor.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const now = () => GLib.get_monotonic_time();

export function createRecorder(H, {outDir, slow = 6} = {}) {
    GLib.mkdir_with_parents(outDir, 0o755);
    const frames = [];
    const marks = [];
    let recording = false;
    let loop = null;
    let t0 = 0;
    let videoOffset = 0;  // video time already recorded before a pause
    let pressed = false;
    let cursorVisible = true;
    const shooter = new Shell.Screenshot();

    const videoTime = () => recording ? videoOffset + (now() - t0) / 1000 / slow : videoOffset;

    async function captureLoop() {
        while (recording) {
            const t = videoTime();
            const [x, y] = global.get_pointer();
            const index = frames.length;
            const path = `${outDir}/f${String(index).padStart(5, '0')}.png`;
            const stream = Gio.File.new_for_path(path).replace(null, false,
                Gio.FileCreateFlags.NONE, null);
            try {
                // eslint-disable-next-line no-await-in-loop
                await shooter.screenshot(false, stream);
            } catch (e) {
                console.log(`recorder: frame ${index} failed: ${e.message}`);
                stream.close(null);
                continue;
            }
            stream.close(null);
            frames.push({i: index, t: Math.round(t * 10) / 10, x, y, down: pressed, cursor: cursorVisible});
        }
    }

    const R = {
        slow,
        get time() { return videoTime(); },

        /** Starts (or resumes) recording. */
        async start() {
            St.Settings.get().slow_down_factor = slow;
            recording = true;
            t0 = now();
            loop = captureLoop();
            await Scripting.sleep(10);
        },

        /** Pauses recording (the next start() continues the timeline). */
        async pause() {
            videoOffset = videoTime();
            recording = false;
            await loop;
            St.Settings.get().slow_down_factor = 1;
        },

        async stop(extra = {}) {
            if (recording)
                await R.pause();
            const meta = {
                slow,
                monitors: extra.monitors,
                duration: Math.round(videoOffset),
                frames,
                marks,
            };
            GLib.file_set_contents(`${outDir}/frames.json`, JSON.stringify(meta));
            console.log(`recorder: ${frames.length} frames, ${Math.round(videoOffset)} ms of video`);
        },

        mark(label) {
            marks.push({t: Math.round(videoTime()), label});
            console.log(`recorder: mark ${label} at ${Math.round(videoTime())} ms (${frames.length} frames)`);
        },

        hideCursor() { cursorVisible = false; },
        showCursor() { cursorVisible = true; },

        /** Sleeps `ms` of video time (or real time when not recording). */
        wait(ms) {
            return Scripting.sleep(Math.max(1, Math.round(ms * (recording ? slow : 1))));
        },

        /** Moves the pointer along an eased path over `ms` of video time. */
        async glide(x, y, ms = 500, {stepMs = 16, onStep = null} = {}) {
            const [sx, sy] = global.get_pointer();
            const steps = Math.max(1, Math.round(ms / stepMs));
            for (let i = 1; i <= steps; i++) {
                const p = i / steps;
                const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
                const nx = sx + (x - sx) * e;
                const ny = sy + (y - sy) * e;
                H.pointer.notify_absolute_motion(now(), nx, ny);
                onStep?.(nx, ny);
                // eslint-disable-next-line no-await-in-loop
                await R.wait(stepMs);
            }
        },

        async press(button = Clutter.BUTTON_PRIMARY) {
            pressed = true;
            H.pointer.notify_button(now(), button, Clutter.ButtonState.PRESSED);
            await R.wait(60);
        },

        async release(button = Clutter.BUTTON_PRIMARY) {
            H.pointer.notify_button(now(), button, Clutter.ButtonState.RELEASED);
            pressed = false;
            await R.wait(60);
        },

        async click(x, y, {glideMs = 450, button = Clutter.BUTTON_PRIMARY} = {}) {
            if (x !== undefined)
                await R.glide(x, y, glideMs);
            await R.wait(80);
            await R.press(button);
            await R.release(button);
        },

        /**
         * Presses keys together (modifiers first), then releases them. A
         * shortcut (a modifier and a key) is shown on screen by the shell's
         * key display (js/ui/turtle/keyDisplay.js; capture.sh starts the
         * shell with TURTLE_SHOW_SHORTCUTS=1).
         */
        async key(...keyvals) {
            const modifiers = [Clutter.KEY_Super_L, Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_Shift_L];
            if (keyvals.some(k => modifiers.includes(k)) && keyvals.some(k => !modifiers.includes(k)))
                Main.keyDisplay?.showKeyvals(keyvals);
            for (const k of keyvals) {
                H.keyboard.notify_keyval(now(), k, Clutter.KeyState.PRESSED);
                // eslint-disable-next-line no-await-in-loop
                await R.wait(25);
            }
            for (const k of [...keyvals].reverse()) {
                H.keyboard.notify_keyval(now(), k, Clutter.KeyState.RELEASED);
                // eslint-disable-next-line no-await-in-loop
                await R.wait(25);
            }
        },

        /** Types text one character at a time, `ms` of video time apart. */
        async type(text, ms = 90) {
            for (const ch of text) {
                const keyval = Clutter.unicode_to_keysym(ch.codePointAt(0));
                H.keyboard.notify_keyval(now(), keyval, Clutter.KeyState.PRESSED);
                H.keyboard.notify_keyval(now(), keyval, Clutter.KeyState.RELEASED);
                // eslint-disable-next-line no-await-in-loop
                await R.wait(ms);
            }
        },
    };
    return R;
}
