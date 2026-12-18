// media: wallpaper=blendpills-d.png
// Appearance (dark style): Turtle Settings' Appearance page next to the blurred dock;
// picking colors retints the shell (dock, Spotlight), Settings and Files live
// (through xdg-desktop-portal, started on the test bus), then
// Spotlight shows the blur and tint over the wallpaper.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {openFiles, openSettings, prepare, startPortal, waitFor} from '../common.js';

// Points in the Settings window (frame-relative), measured from a probe
// frame of this layout (TURTLE_MEDIA_PROBE=1 stops after the setup).
const WIN = [24, 44, 660, 556];
// Wallpaper green, orange, Bold intensity, wallpaper magenta, Soft.
const CLICKS = [[270, 196], [533, 196], [613, 480], [234, 196], [471, 480]];

async function scroll(R, H, x, y, clicks) {
    await R.glide(x, y, 300);
    for (let i = 0; i < Math.abs(clicks); i++) {
        H.pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
            clicks > 0 ? Clutter.ScrollDirection.DOWN : Clutter.ScrollDirection.UP,
            Clutter.ScrollSource.WHEEL);
        // eslint-disable-next-line no-await-in-loop
        await R.wait(40);
    }
}

export async function record({R, H, Main, cleanups}) {
    await prepare();
    // Through the portal, the apps follow the tint live.
    cleanups.push(await startPortal());
    await openFiles('Pictures', [700, 80, 540, 420]);
    const settings = await openSettings(['background'], WIN);
    settings.activate(global.get_current_time());
    await R.wait(1500);
    await scroll(R, H, WIN[0] + 330, WIN[1] + 300, 3);
    await R.wait(800);
    const probe = GLib.getenv('TURTLE_MEDIA_PROBE') === '1';

    await R.start();
    await R.wait(probe ? 200 : 300);
    if (probe)
        return;
    const f = settings.get_frame_rect();
    const at = ([x, y]) => [f.x + x, f.y + y];
    for (const s of CLICKS) {
        // eslint-disable-next-line no-await-in-loop
        await R.click(...at(s), {glideMs: 380});
        // eslint-disable-next-line no-await-in-loop
        await R.wait(520);
    }
    await R.glide(960, 560, 450);
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_space);
    await waitFor(() => Main.spotlight.isOpen, 'Spotlight');
    await R.wait(300);
    await R.type('app', 120);
    await R.wait(900);
    await R.key(Clutter.KEY_Escape);
    await R.wait(400);
}
