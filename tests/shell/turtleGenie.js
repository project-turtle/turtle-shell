/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: the genie minimize (js/ui/turtle/genie.js) in a headless
// shell: its 3D transform lands the window's corners exactly on the
// trapezoid through the stage camera, the edge facing the dock leads and
// the window stretches, it is one continuous motion (no corner stalls
// half-way and starts again), nothing is left behind on screen, it ends clean
// (also when interrupted), the duration setting sets its length, and 'scale'
// brings back the stock animation. Screenshots go to $TURTLE_SCREENSHOT_DIR.
// Also the input side (js/ui/turtle/windowInert.js): a minimizing window
// lets clicks through from the start, an unminimizing one until it is drawn
// `unminimize-input-at` (90 %) of its way back, for the genie and the stock
// animation alike, and it gets its input back after.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as Genie from 'resource:///org/gnome/shell/ui/turtle/genie.js';
import * as WindowInert from 'resource:///org/gnome/shell/ui/turtle/windowInert.js';

import {createTestHelpers, screenCorners, screenRect} from './turtleHelpers.js';

export var METRICS = {};

const SCHEMA = 'org.gnome.shell.turtle.minimize-animation';

const {check, waitFor, settle, screenshot} = createTestHelpers('turtleGenie test', {
    shotPrefix: 'genie',
    waitLeisureBeforeShot: false,
});

const fmt = p => `${Math.round(p[0])},${Math.round(p[1])}`;

async function pickColor(x, y) {
    const [color] = await new Shell.Screenshot().pick_color(Math.round(x), Math.round(y));
    return color;
}

const colorDistance = (a, b) =>
    Math.abs(a.red - b.red) + Math.abs(a.green - b.green) + Math.abs(a.blue - b.blue);
const colorStr = c => `rgb(${c.red}, ${c.green}, ${c.blue})`;

function startSampling(sample) {
    const samples = [];
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
        samples.push(sample());
        return GLib.SOURCE_CONTINUE;
    });
    return () => {
        GLib.source_remove(id);
        return samples;
    };
}

function waitForSignal(object, signal, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        const timeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
            object.disconnect(id);
            reject(new Error(`turtleGenie test failed: timed out waiting for '${signal}'`));
        });
        const id = object.connect(signal, () => {
            GLib.source_remove(timeoutId);
            object.disconnect(id);
            resolve();
        });
    });
}

// How many actors in the window actor's tree take input.
function reactiveCount(actor) {
    return (actor.reactive ? 1 : 0) +
        actor.get_children().reduce((n, c) => n + reactiveCount(c), 0);
}

// Whether a click on the window's center (where its transform draws it)
// would go to the window.
function centerPicksWindow(actor) {
    const p = actor.apply_transform_to_point(new Graphene.Point3D({
        x: actor.width / 2, y: actor.height / 2, z: 0,
    }));
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
        Math.round(p.x), Math.round(p.y));
    return picked !== null && actor.contains(picked);
}

// How much of its way to `rect` the drawn window has covered, given the
// farthest its corners were (as windowInert.js measures it).
function cornersOff(actor, rect) {
    const rest = [[rect.x, rect.y], [rect.x + rect.width, rect.y],
        [rect.x, rect.y + rect.height], [rect.x + rect.width, rect.y + rect.height]];
    return Math.max(...screenCorners(actor).map((p, i) =>
        Math.hypot(p[0] - rest[i][0], p[1] - rest[i][1])));
}

// Top and bottom edges of what is drawn: [left x, right x, y] each.
function edges(actor) {
    const [tl, tr, bl, br] = screenCorners(actor);
    return {top: [tl[0], tr[0], (tl[1] + tr[1]) / 2], bottom: [bl[0], br[0], (bl[1] + br[1]) / 2]};
}

// How often a speed profile falls well below its peak so far and then
// picks up again: a corner that stops half-way and starts again (the
// "narrow, stop, then slide" look) has a dip; one smooth glide has none.
function speedDips(speeds) {
    const peak = Math.max(...speeds);
    let dips = 0, runMax = 0, low = false;
    for (const s of speeds) {
        if (!low) {
            runMax = Math.max(runMax, s);
            low = runMax > 0.2 * peak && s < 0.6 * runMax;
        } else if (s > 0.8 * runMax) {
            dips++;
            runMax = s;
            low = false;
        }
    }
    return dips;
}

// quadAt()'s corners over a whole minimize: the dips in each corner's
// speed, and the largest frame-to-frame change of a speed (relative to its
// peak; a kink in the path shows as a jump).
function quadSmoothness(win, icon, params, steps = 240) {
    const quads = [];
    for (let i = 0; i <= steps; i++)
        quads.push(Genie.quadAt(i / steps, win, icon, params));
    return [0, 1, 2, 3].map(c => {
        const speeds = [];
        for (let i = 0; i < steps; i++) {
            speeds.push(Math.hypot(quads[i + 1][c][0] - quads[i][c][0],
                quads[i + 1][c][1] - quads[i][c][1]) * steps);
        }
        const peak = Math.max(...speeds);
        let jump = 0;
        for (let i = 1; i < steps; i++)
            jump = Math.max(jump, Math.abs(speeds[i] - speeds[i - 1]) / peak * steps);
        return {dips: speedDips(speeds), jump};
    });
}

// The speed of a drawn corner over the animation, from timed samples:
// the distance it covered in each of `bins` equal slices of time.
function binnedSpeeds(samples, pick, bins = 20) {
    const t0 = samples[0].time, t1 = samples[samples.length - 1].time;
    const speeds = new Array(bins).fill(0);
    for (let i = 1; i < samples.length; i++) {
        const [a, b] = [pick(samples[i - 1]), pick(samples[i])];
        const bin = Math.min(bins - 1,
            Math.floor((samples[i].time - t0) / Math.max(t1 - t0, 1) * bins));
        speeds[bin] += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return speeds;
}

function restingCleanly(actor, win) {
    const rect = win.get_buffer_rect();
    const r = screenRect(actor);
    return actor.visible && !actor.transform_set && actor.opacity === 255 &&
        actor.scale_x === 1 && actor.scale_y === 1 &&
        Math.abs(r.x - rect.x) <= 1 && Math.abs(r.y - rect.y) <= 1 &&
        Math.abs(r.w - rect.width) <= 1 && Math.abs(r.h - rect.height) <= 1;
}

async function minimizeAndWait(win, actor) {
    win.minimize();
    await waitFor(() => Main.wm._minimizing.has(actor), 'the minimize animation to start');
    await waitFor(() => !Main.wm._minimizing.has(actor), 'the minimize animation to end', 20000);
    await waitFor(() => !actor.visible, 'the minimized window to hide');
}

async function unminimizeAndWait(win, actor) {
    win.unminimize();
    await waitFor(() => !Main.wm._unminimizing.has(actor) && restingCleanly(actor, win),
        'the window to unminimize', 20000);
}

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    Scripting.disableHelperAutoExit();
    if (Main.layoutManager._startingUp)
        await waitForSignal(Main.layoutManager, 'startup-complete');
    await Scripting.waitLeisure();
    if (Main.overview.visible) {
        const hidden = waitForSignal(Main.overview, 'hidden');
        Main.overview.hide();
        await hidden;
    }

    check(Gio.SettingsSchemaSource.get_default().lookup(SCHEMA, true) !== null,
        `the ${SCHEMA} schema is installed`);
    const settings = new Gio.Settings({schema_id: SCHEMA});
    check(settings.get_string('effect') === 'genie', 'the genie is the default minimize');
    check(settings.get_int('duration') === 350, 'it takes 350 ms by default');
    check(settings.get_double('unminimize-input-at') === 0.9,
        'an unminimizing window takes clicks from 90 % of its way back by default');

    const monitor = Main.layoutManager.primaryMonitor;
    const W = Math.round(monitor.width * 0.5), H = Math.round(monitor.height * 0.45);
    const X = monitor.x + Math.round((monitor.width - W) / 2), Y = monitor.y + 60;
    // A spot the window's bottom-left corner will cover, and the desktop
    // there before it does.
    const corner = [X + 12, Y + H - 12];
    const desktop = await pickColor(...corner);

    try {
        await Scripting.createTestWindow({width: W, height: H});
        await Scripting.waitTestWindows();
        await waitFor(() => global.get_window_actors()[0]?.meta_window.get_frame_rect().width > 0 &&
            global.get_window_actors()[0].visible, 'the test window to map');
        const actor = global.get_window_actors()[0];
        const win = actor.meta_window;
        win.move_frame(true, X, Y);
        await waitFor(() => win.get_frame_rect().x === X && win.get_frame_rect().y === Y &&
            actor.width > 0 && actor.x === win.get_buffer_rect().x, 'the window to move');
        await settle(300);
        const buffer = win.get_buffer_rect();
        await screenshot('window');
        const covered = await pickColor(...corner);
        // The window's own center, before any transform.
        const centerColor = await pickColor(buffer.x + buffer.width / 2, buffer.y + buffer.height / 2);
        console.log(`turtleGenie test: buffer ${buffer.x},${buffer.y} ${buffer.width}x${buffer.height}, ` +
            `frame ${win.get_frame_rect().x},${win.get_frame_rect().y}, actor ${actor.x},${actor.y} ` +
            `${actor.width}x${actor.height} visible ${actor.visible} opacity ${actor.opacity}`);
        check(colorDistance(covered, desktop) > 30,
            `the window covers the desktop (${colorStr(covered)} over ${colorStr(desktop)})`);
        const reactiveAtRest = reactiveCount(actor);
        check(reactiveAtRest > 0 && centerPicksWindow(actor),
            `at rest the window takes clicks (${reactiveAtRest} reactive actors)`);

        const tracker = Shell.WindowTracker.get_default();
        const app = tracker.get_window_app(win);
        check(app !== null, 'the window has an app (and so a dock icon)');
        const item = Main.dock.dash._box.get_children().find(c => c.child?._delegate?.app === app);
        check(item !== undefined, 'its app is in the dock');
        const iconRect = Main.dock.itemRect(item.child._delegate.icon.icon);
        const icon = {x: iconRect.x, y: iconRect.y, width: iconRect.width, height: iconRect.height};
        const params = {
            lead: settings.get_double('lead'),
            squeeze: settings.get_double('squeeze'),
            stretch: settings.get_double('stretch'),
            taper: settings.get_double('taper'),
        };
        const winRect = {x: buffer.x, y: buffer.y, width: actor.width, height: actor.height};

        // 1. The math: a frozen frame shows exactly the trapezoid quadAt()
        // asks for, through the real stage camera.
        const matrix = new Graphene.Matrix();
        const camera = Genie.stageCamera();
        for (const t of [0.15, 0.35, 0.5, 0.65, 0.85]) {
            const quad = Genie.quadAt(t, winRect, icon, params);
            const floats = Genie.matrixFor(quad, actor.width, actor.height,
                [buffer.x, buffer.y], camera);
            check(floats !== null, `a transform exists at t=${t}`);
            matrix.init_from_float(floats);
            actor.set_transform(matrix);
            const [tl, tr, bl, br] = screenCorners(actor);
            const want = [quad[0], quad[1], quad[3], quad[2]];
            const err = Math.max(...[tl, tr, bl, br].map((p, i) =>
                Math.hypot(p[0] - want[i][0], p[1] - want[i][1])));
            check(err < 1,
                `t=${t}: the corners land on the trapezoid (${[tl, tr, br, bl].map(fmt).join(' ')}, ` +
                `off by ${err.toFixed(2)} px)`);
            if (t === 0.5) {
                await settle(200);
                await screenshot('frozen-mid');
                // Drawn where it is now, and nowhere else.
                const left = quad[3][0];
                check(left > corner[0] + 10,
                    `half-way, the bottom edge has narrowed past the window's corner (${Math.round(left)})`);
                const there = await pickColor(...corner);
                check(colorDistance(there, desktop) < 12,
                    `the desktop shows where the window's corner was (${colorStr(there)} vs ${colorStr(desktop)})`);
                // The window's center shows where the transform puts it.
                const center = actor.apply_transform_to_point(new Graphene.Point3D({
                    x: actor.width / 2, y: actor.height / 2, z: 0,
                }));
                const inside = await pickColor(center.x, center.y);
                check(colorDistance(inside, centerColor) < 12,
                    `the window's center shows inside the trapezoid at ${fmt([center.x, center.y])} ` +
                    `(${colorStr(inside)} vs ${colorStr(centerColor)})`);
            }
        }
        actor.set_transform(null);
        await settle(200);

        // One continuous motion: every corner speeds up and slows down once,
        // for this window and for some other shapes and places.
        const layouts = [
            ['this window', winRect, icon],
            ['a maximized window', {x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height}, icon],
            ['a window far from its icon', {x: monitor.x, y: monitor.y + 40,
                width: Math.round(monitor.width * 0.4), height: Math.round(monitor.height * 0.5)},
            {...icon, x: monitor.x + monitor.width - 3 * icon.width}],
        ];
        for (const [what, rect, target] of layouts) {
            const corners = quadSmoothness(rect, target, params);
            const summary = corners.map(c => `${c.dips}/${c.jump.toFixed(1)}`).join(' ');
            check(corners.every(c => c.dips === 0 && c.jump < 15),
                `${what}: one smooth glide, no corner stops half-way (dips/jump per corner: ${summary})`);
        }

        // 2. A real minimize, slowed down to the longest duration.
        const SLOW = 2000;
        settings.set_int('duration', SLOW);
        const stop = startSampling(() => ({
            time: GLib.get_monotonic_time() / 1000,
            transformed: actor.transform_set,
            scale: actor.scale_x,
            opacity: actor.opacity,
            ...edges(actor),
        }));
        win.minimize();
        await waitFor(() => Main.wm._minimizing.has(actor), 'the minimize animation to start');
        const started = GLib.get_monotonic_time();
        const total = SLOW * St.Settings.get().slow_down_factor;
        let shot = 0;
        let trailChecked = false;
        const minimizeInput = [];
        while (Main.wm._minimizing.has(actor)) {
            const elapsed = (GLib.get_monotonic_time() - started) / 1000 / total;
            if (actor.opacity > 0)
                minimizeInput.push({reactive: reactiveCount(actor), picked: centerPicksWindow(actor)});
            if (shot < 4 && elapsed > [0.15, 0.35, 0.55, 0.75][shot]) {
                shot++;
                await screenshot(`minimizing-${shot}`);
            }
            const {bottom} = edges(actor);
            if (!trailChecked && actor.opacity === 255 && bottom[0] > corner[0] + 30) {
                // Nothing left behind where the window was a moment ago.
                trailChecked = true;
                const there = await pickColor(...corner);
                check(colorDistance(there, desktop) < 12,
                    `mid-minimize, no trail where the corner was (${colorStr(there)} vs ${colorStr(desktop)})`);
            }
            await Scripting.sleep(20);
        }
        const samples = stop().filter(s => s.transformed);
        check(minimizeInput.length > 10 && minimizeInput.every(i => i.reactive === 0 && !i.picked),
            `while it minimizes, clicks go through the window (${minimizeInput.length} checks, ` +
            `${minimizeInput.filter(i => i.reactive > 0 || i.picked).length} took input)`);
        check(trailChecked, 'the corner was checked for trails mid-minimize');
        check(samples.length > 20, `the genie ran (${samples.length} transformed frames)`);
        check(samples.every(s => s.scale === 1), 'it never scales the actor');
        const narrowed = (e, k) => e[1] - e[0] < W * k;
        const bottomFirst = samples.findIndex(s => narrowed(s.bottom, 0.9));
        const topFirst = samples.findIndex(s => narrowed(s.top, 0.9));
        check(bottomFirst >= 0 && (topFirst < 0 || bottomFirst < topFirst),
            `the edge facing the dock narrows first (sample ${bottomFirst} vs ${topFirst})`);
        const tallest = Math.max(...samples.map(s => s.bottom[2] - s.top[2]));
        if (params.stretch > 0) {
            check(tallest > buffer.height * 1.02,
                `the window stretches vertically (to ${(tallest / buffer.height).toFixed(2)}x its height)`);
        } else {
            // Stretch 0 (the default): only the head start stretches it, barely.
            check(tallest < buffer.height * 1.1,
                `with no stretch the window keeps about its height (${(tallest / buffer.height).toFixed(2)}x)`);
        }
        // On screen too: no corner stops half-way and starts again.
        for (const [what, pick] of [['bottom-left', e => [e.bottom[0], e.bottom[2]]],
            ['top-left', e => [e.top[0], e.top[2]]]]) {
            const speeds = binnedSpeeds(samples, pick);
            check(speedDips(speeds) === 0,
                `the ${what} corner glides without stopping half-way ` +
                `(speed per 5 %: ${speeds.map(v => Math.round(v)).join(' ')})`);
        }
        const last = samples[samples.length - 1];
        const iconCx = icon.x + icon.width / 2;
        check(Math.abs((last.bottom[0] + last.bottom[1]) / 2 - iconCx) < icon.width,
            `it ends at the icon (${Math.round((last.bottom[0] + last.bottom[1]) / 2)} vs ${Math.round(iconCx)})`);
        check(Math.min(...samples.map(s => s.opacity)) < 60, 'it fades out at the end');
        check(win.minimized && !actor.visible, 'the window is minimized');
        check(!actor.transform_set && actor.opacity === 255, 'and its actor is reset');
        await settle(200);
        const after = await pickColor(...corner);
        check(colorDistance(after, desktop) < 12, `the desktop shows again (${colorStr(after)})`);
        await screenshot('minimized');

        // 3. Unminimize comes back out of the icon, top first.
        const stopUn = startSampling(() => ({transformed: actor.transform_set, ...edges(actor)}));
        win.unminimize();
        let unshot = 0;
        const unStarted = GLib.get_monotonic_time();
        const early = [], late = [];
        let farthest = 0, releasedAt = null;
        while (Main.wm._unminimizing.has(actor) || !restingCleanly(actor, win)) {
            const elapsed = (GLib.get_monotonic_time() - unStarted) / 1000 / total;
            if (Main.wm._unminimizing.has(actor) && actor.opacity > 0) {
                const off = cornersOff(actor, buffer);
                farthest = Math.max(farthest, off);
                const arrived = 1 - off / farthest;
                const input = {arrived, reactive: reactiveCount(actor), picked: centerPicksWindow(actor)};
                if (releasedAt === null && !WindowInert.isInert(actor))
                    releasedAt = {elapsed, arrived};
                // Away from the 90 % switch: a sample is taken up to a
                // frame after the shell's own check.
                if (arrived < 0.8)
                    early.push(input);
                else if (arrived > 0.95 && arrived < 0.999)
                    late.push(input);
            }
            if (unshot < 2 && elapsed > [0.3, 0.6][unshot]) {
                unshot++;
                await screenshot(`unminimizing-${unshot}`);
            }
            if (elapsed > 3)
                check(false, 'the unminimize ends');
            await Scripting.sleep(20);
        }
        const unSamples = stopUn().filter(s => s.transformed);
        check(unSamples.length > 20, `the unminimize genie ran (${unSamples.length} frames)`);
        const topOut = unSamples.findIndex(s => s.top[2] < icon.y - 100);
        const bottomOut = unSamples.findIndex(s => s.bottom[2] < icon.y - 100);
        check(topOut >= 0 && (bottomOut < 0 || topOut < bottomOut),
            `the top edge comes out first (sample ${topOut} vs ${bottomOut})`);
        check(restingCleanly(actor, win), 'unminimized, the window rests where it was, untransformed');
        check(early.length > 10 && early.every(i => i.reactive === 0 && !i.picked),
            `until it is 80 % of its way back, clicks go through it (${early.length} checks, ` +
            `${early.filter(i => i.reactive > 0 || i.picked).length} took input)`);
        check(late.length > 3 && late.every(i => i.reactive === reactiveAtRest && i.picked),
            `from 95 % of the way on, the window takes clicks again (${late.length} checks, ` +
            `${late.filter(i => i.reactive !== reactiveAtRest || !i.picked).length} didn't)`);
        check(releasedAt !== null && releasedAt.arrived > 0.85 && releasedAt.arrived < 0.97,
            `it took clicks again ${Math.round(100 * (releasedAt?.arrived ?? 0))} % of the way back, ` +
            `${Math.round(100 * (releasedAt?.elapsed ?? 0))} % into the animation`);
        check(reactiveCount(actor) === reactiveAtRest && centerPicksWindow(actor) &&
            !WindowInert.isInert(actor),
            `after it, the window takes clicks as before (${reactiveCount(actor)} reactive actors)`);
        await screenshot('unminimized');

        // The setting moves that point: at 50 % the window takes clicks
        // about half-way back.
        settings.set_double('unminimize-input-at', 0.5);
        await minimizeAndWait(win, actor);
        win.unminimize();
        await waitFor(() => Main.wm._unminimizing.has(actor), 'the unminimize to start');
        let halfFarthest = 0, halfAt = null;
        while (Main.wm._unminimizing.has(actor) && halfAt === null) {
            const off = cornersOff(actor, buffer);
            halfFarthest = Math.max(halfFarthest, off);
            if (!WindowInert.isInert(actor))
                halfAt = 1 - off / halfFarthest;
            await Scripting.sleep(10);
        }
        check(halfAt !== null && halfAt > 0.4 && halfAt < 0.65,
            `with the setting at 50 %, it took clicks ${Math.round(100 * (halfAt ?? 0))} % of the way back`);
        await waitFor(() => !Main.wm._unminimizing.has(actor) && restingCleanly(actor, win),
            'the window to unminimize', 20000);
        settings.reset('unminimize-input-at');

        // 4. Interrupted half-way, it still ends clean.
        win.minimize();
        await waitFor(() => Main.wm._minimizing.has(actor), 'the minimize animation to start');
        await Scripting.sleep(500);
        check(actor.transform_set, 'mid-minimize the actor is transformed');
        win.unminimize();
        await waitFor(() => !Main.wm._minimizing.has(actor) && !Main.wm._unminimizing.has(actor) &&
            restingCleanly(actor, win), 'the interrupted window to settle', 20000);
        check(restingCleanly(actor, win), 'an interrupted minimize ends clean');
        check(reactiveCount(actor) === reactiveAtRest && !WindowInert.isInert(actor),
            'and the window takes clicks again');

        // 5. The duration setting sets how long it takes.
        const timeIt = async duration => {
            settings.set_int('duration', duration);
            const t0 = GLib.get_monotonic_time();
            await minimizeAndWait(win, actor);
            const ms = (GLib.get_monotonic_time() - t0) / 1000;
            await unminimizeAndWait(win, actor);
            return ms;
        };
        const quick = await timeIt(200);
        const slow = await timeIt(1000);
        check(slow > quick * 3,
            `a 1000 ms duration takes about 5x as long as 200 ms (${Math.round(quick)} -> ${Math.round(slow)} ms)`);

        // 6. 'scale' is the stock animation: no transform, the actor scales.
        settings.reset('duration');
        settings.set_string('effect', 'scale');
        const stopScale = startSampling(() => ({transformed: actor.transform_set, scale: actor.scale_x}));
        await minimizeAndWait(win, actor);
        const scaleSamples = stopScale();
        check(scaleSamples.every(s => !s.transformed), 'with effect \'scale\' no transform is set');
        check(Math.min(...scaleSamples.map(s => s.scale)) < 0.5, 'and the window scales down');
        // The stock animation covers most of its way early (ease-out-expo),
        // so input comes back early in its time too.
        win.unminimize();
        await waitFor(() => Main.wm._unminimizing.has(actor), 'the stock unminimize to start');
        const scaleStarted = GLib.get_monotonic_time();
        check(WindowInert.isInert(actor) && reactiveCount(actor) === 0,
            'the stock unminimize starts without input');
        await waitFor(() => !WindowInert.isInert(actor), 'the window to take input again', 5000);
        const backAt = (GLib.get_monotonic_time() - scaleStarted) / 1000;
        const stockTotal = 400 * St.Settings.get().slow_down_factor;
        check(Main.wm._unminimizing.has(actor) && backAt < stockTotal * 0.6,
            `it takes input again before the stock unminimize ends (at ${Math.round(backAt)} of ` +
            `${Math.round(stockTotal)} ms)`);
        await waitFor(() => !Main.wm._unminimizing.has(actor) && restingCleanly(actor, win),
            'the window to unminimize', 20000);
        check(restingCleanly(actor, win), 'and unminimizes clean');
        check(reactiveCount(actor) === reactiveAtRest, 'and takes clicks as before');

        // 7. A window closed mid-minimize: nothing is restored on its
        // (now unmanaged) surfaces, and nothing warns (fatal here).
        settings.reset('effect');
        settings.set_int('duration', SLOW);
        win.minimize();
        await waitFor(() => Main.wm._minimizing.has(actor), 'the last minimize to start');
        await Scripting.sleep(300);
        check(WindowInert.isInert(actor), 'mid-minimize the window is inert');
        await Scripting.destroyTestWindows();
        await waitFor(() => !WindowInert.isInert(actor) && !Main.wm._minimizing.has(actor),
            'the closed window to be forgotten', 10000);
        await settle(300);
    } finally {
        for (const key of settings.settings_schema.list_keys())
            settings.reset(key);
    }
}
