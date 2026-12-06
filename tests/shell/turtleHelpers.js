// turtle-shell: shared helpers for headless and real-app shell tests.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

export const now = () => GLib.get_monotonic_time();

export const rectStr = r => `${r.x},${r.y} ${r.width}x${r.height}`;

export function actorRect(actor) {
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return {x, y, w, h};
}

export function actorCenter(actor) {
    const {x, y, w, h} = actorRect(actor);
    return [x + w / 2, y + h / 2];
}

// Counts the shell's holds on mutter compositing (disable_unredirect(),
// which keeps a window covering its monitor from being scanned out
// directly) taken through global.compositor from now on. Mutter doesn't
// expose its count. stop() restores the methods.
export function trackUnredirect() {
    const compositor = global.compositor;
    const tracker = {
        depth: 0,
        stop() {
            delete compositor.disable_unredirect;
            delete compositor.enable_unredirect;
        },
    };
    const proto = Object.getPrototypeOf(compositor);
    compositor.disable_unredirect = function () {
        tracker.depth++;
        return proto.disable_unredirect.call(this);
    };
    compositor.enable_unredirect = function () {
        tracker.depth--;
        return proto.enable_unredirect.call(this);
    };
    return tracker;
}

export function createTestHelpers(label, {
    shotPrefix = null,
    pollMs = 20,
    defaultSettleMs = 150,
    defaultTimeoutMs = 5000,
    waitLeisureBeforeShot = false,
    onFailure = null,
} = {}) {
    let shot = 0;

    function check(condition, message) {
        if (!condition) {
            onFailure?.('failure');
            throw new Error(`${label} failed: ${message}`);
        }
        console.log(`${label} ok: ${message}`);
    }

    async function waitFor(predicate, message, timeoutMs = defaultTimeoutMs) {
        const end = now() + timeoutMs * 1000;
        while (!predicate()) {
            if (now() > end) {
                onFailure?.('timeout');
                throw new Error(`${label} failed: timed out waiting for ${message}`);
            }
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(pollMs);
        }
    }

    async function settle(ms = defaultSettleMs) {
        await Scripting.sleep(ms);
        await Scripting.waitLeisure();
    }

    async function screenshot(name) {
        const dir = GLib.getenv('TURTLE_SCREENSHOT_DIR');
        if (!dir)
            return;
        if (waitLeisureBeforeShot)
            await Scripting.waitLeisure();
        const filename = shotPrefix
            ? `${shotPrefix}-${String(++shot).padStart(2, '0')}-${name}.png`
            : `${name}.png`;
        const file = Gio.File.new_for_path(`${dir}/${filename}`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        await new Shell.Screenshot().screenshot(false, stream);
        stream.close(null);
    }

    return {check, waitFor, settle, screenshot};
}
