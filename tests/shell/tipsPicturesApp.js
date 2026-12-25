// turtle-shell: the GTK app of tests/shell/tipsPictures.js. Checks the Tips
// picture player (data/tips/tipPicture.js) from the inside and shows every
// picture. Prints one line per event: "ok <what>", "FAIL <what>", "shot
// <name>" (then waits for a line on stdin) and "done".

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GioUnix from 'gi://GioUnix?version=2.0';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';

import {TipPicture, getPictures} from '../../data/tips/tipPicture.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');
Adw.init();

const BLUE = [53, 132, 228]; // (GNOME's default accent color)
const PURPLE = [138, 91, 224];
const stdin = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0})});
const loop = new GLib.MainLoop(null, false);

const check = (condition, what) => print(`${condition ? 'ok' : 'FAIL'} ${what}`);
const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});
const shot = async name => {
    print(`shot ${name}`);
    await stdin.read_line_async(GLib.PRIORITY_DEFAULT, null);
};
const near = (a, b, by) => Math.abs(a - b) <= by;

const window = new Adw.Window({title: 'tips-pictures-test', default_width: 1080, default_height: 660});
const grid = new Gtk.Grid({
    column_spacing: 12, row_spacing: 12, margin_top: 12,
    halign: Gtk.Align.CENTER, valign: Gtk.Align.START,
});
const scrolled = new Gtk.ScrolledWindow({child: grid});
window.content = scrolled;

// Screenshots of all pictures, a windowful at a time.
async function shotAll(name) {
    const {vadjustment} = scrolled;
    /* eslint-disable no-await-in-loop */
    for (let i = 0; i * vadjustment.page_size < vadjustment.upper; i++) {
        vadjustment.value = i * vadjustment.page_size;
        await sleep(200);
        await shot(`${name}-${i + 1}`);
    }
    /* eslint-enable no-await-in-loop */
    vadjustment.value = 0;
}

// What a picture really looks like now, as RGBA bytes.
function pixels(picture) {
    const [w, h] = [picture.get_width(), picture.get_height()];
    const snapshot = new Gtk.Snapshot();
    Gtk.WidgetPaintable.new(picture).snapshot(snapshot, w, h);
    const rect = new Graphene.Rect();
    rect.init(0, 0, w, h);
    const texture = window.get_renderer().render_texture(snapshot.to_node(), rect);
    const downloader = new Gdk.TextureDownloader(texture);
    downloader.set_format(Gdk.MemoryFormat.R8G8B8A8);
    return downloader.download_bytes()[0].toArray();
}

function countColor(bytes, [r, g, b]) {
    let count = 0;
    for (let i = 0; i < bytes.length; i += 4)
        count += near(bytes[i], r, 2) && near(bytes[i + 1], g, 2) && near(bytes[i + 2], b, 2);
    return count;
}

// The middle of what has a color, in pixels from the left.
function centerOf(picture, [r, g, b]) {
    const bytes = pixels(picture);
    const found = [];
    for (let i = 0; i < bytes.length; i += 4) {
        if (near(bytes[i], r, 2) && near(bytes[i + 1], g, 2) && near(bytes[i + 2], b, 2))
            found.push(i / 4 % picture.get_width());
    }
    return found.reduce((sum, x) => sum + x, 0) / found.length;
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

async function run() {
    const pictures = {};
    Object.entries(getPictures()).forEach(([name, {length, still, steps}], i) => {
        check(steps.every((s, j) => s < length && s > (steps[j - 1] ?? -1)) && still < length,
            `${name}: its steps are in order and within its length`);
        pictures[name] = new TipPicture({picture: name, width_request: 340});
        grid.attach(pictures[name], i % 3, Math.floor(i / 3), 1, 1);
    });
    window.present();
    await sleep(1000);

    const all = Object.entries(pictures);
    const sizes = all.map(([, p]) => [p.get_width(), p.get_height()]);
    check(sizes.every(([w, h]) => w >= 340 && near(w / h, 16 / 9, 0.02)),
        `pictures keep their shape (${sizes.map(s => s.join('x')).join(' ')})`);
    const picker = pictures['window-picker'];
    const pip = pictures['pip-snap'];

    // Still until asked, showing the picked moment.
    const still = pixels(picker);
    check(!picker.playing && picker.position === getPictures()['window-picker'].still && picker.step === 1,
        'a new picture shows its still');
    await sleep(300);
    check(same(still, pixels(picker)), 'a still does not move');
    await shotAll('stills');

    // Every step can be jumped to, and each one looks different.
    await Promise.all(all.map(async ([name, p]) => {
        const looks = [];
        for (let i = 0; i < getPictures()[name].steps.length; i++) {
            p.play(i);
            check(p.step === i && p.playing, `${name}: jumps to step ${i + 1}`);
            await sleep(700); // eslint-disable-line no-await-in-loop
            p.pause();
            await sleep(100); // eslint-disable-line no-await-in-loop
            looks.push(pixels(p));
        }
        check(looks.every((look, i) => i === 0 || !same(look, looks[i - 1])),
            `${name}: its steps look different`);
    }));

    // It plays at the right speed, and starts over.
    const times = getPictures()['window-picker'];
    picker.play(1);
    const begun = GLib.get_monotonic_time();
    await sleep(1500);
    const passed = (GLib.get_monotonic_time() - begun) / GLib.USEC_PER_SEC;
    check(near(picker.position, times.steps[1] + passed, 0.15), 'it plays at the right speed');
    const steps = [];
    const id = picker.connect('notify::step', () => steps.push(picker.step));
    await sleep((times.length - times.steps[1] - 1.5 + times.steps[0] + 0.5) * 1000);
    picker.disconnect(id);
    check(steps.join() === '-1,0', `it starts over (steps seen: ${steps.join()})`);

    // Pausing stops it where it is, and playing goes on from there.
    picker.pause();
    const pausedAt = picker.position;
    await sleep(100);
    const paused = pixels(picker);
    await sleep(400);
    check(picker.position === pausedAt && same(paused, pixels(picker)), 'pausing stops it');
    picker.play();
    check(near(picker.position, pausedAt, 0.05), 'playing goes on from there');

    // Loading it again goes on from what was drawn (the video is on its way
    // to the corner here, so half a second off would be 40 px).
    pip.play(0);
    await sleep(1300);
    const moving = centerOf(pip, BLUE);
    pip.pause();
    pip.play();
    pip.pause();
    await sleep(100);
    const stopped = centerOf(pip, BLUE);
    check(moving > 110 && near(moving, stopped, 8),
        `it doesn't jump when loaded again (${moving.toFixed(1)}, ${stopped.toFixed(1)})`);

    // It rests while it can't be seen.
    pip.play(0);
    await sleep(200);
    pip.visible = false;
    const hiddenAt = pip.position;
    await sleep(500);
    check(pip.position === hiddenAt && pip.playing, 'it rests while hidden');
    pip.visible = true;
    await sleep(300);
    check(pip.position > hiddenAt && pip.position < hiddenAt + 0.45, 'it goes on when shown again');

    // New colors: a different accent, then dark, without losing its place.
    check(countColor(pixels(pip), PURPLE) === 0, 'no purple yet');
    all.forEach(([, p]) => p.play(0));
    await sleep(1000);
    const before = pip.position;
    const provider = new Gtk.CssProvider();
    provider.load_from_string(`:root { --accent-bg-color: rgb(${PURPLE.join()}); }`);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_USER + 1);
    await sleep(300);
    check(countColor(pixels(pip), PURPLE) > 1000, 'it takes the new accent color');
    check(pip.playing && near(pip.position, before + 0.3, 0.2), 'a new color does not start it over');
    all.forEach(([, p]) => p.pause());
    await sleep(100);
    await shot('purple');
    Adw.StyleManager.get_default().color_scheme = Adw.ColorScheme.FORCE_DARK;
    await sleep(500);
    check(!pip.playing && countColor(pixels(pip), [255, 255, 255]) < 1000, 'a paused picture turns dark too');
    await shotAll('dark');

    // Back to the still, from anywhere.
    picker.play(0);
    await sleep(200);
    picker.showStill();
    check(!picker.playing && picker.position === times.still && picker.step === 1, 'it goes back to its still');

    // Taking it out of the window and closing leave nothing behind.
    picker.play();
    grid.remove(picker);
    await sleep(200);
    window.close();
    await sleep(200);
    print('done');
}

run().catch(e => print(`FAIL ${e.message}\n${e.stack}`)).finally(() => loop.quit());
loop.run();
