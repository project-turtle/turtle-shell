// media: wallpaper=f44-01-day.png
// Spotlight: Super+Space search with instant results, Super+A for the Apps
// view by category, Super+V for the clipboard history (text and a picture).
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {STAGE, openEditor, openFiles, prepare, waitFor} from '../common.js';

async function copy(Scripting, history, fill) {
    const before = history._items?.length ?? 0;
    fill(St.Clipboard.get_default());
    await waitFor(() => (history._items?.length ?? 0) > before, 'the clipboard history to record a copy', 5000)
        .catch(() => console.log('media: a copy was not recorded'));
    await Scripting.sleep(250);
}

export async function record({R, Main, Scripting}) {
    await prepare();
    await openFiles('Documents', [120, 100, 620, 400]);
    await openEditor('Documents/Meeting Notes.txt', [560, 170, 560, 380]);

    // Clipboard history, oldest first.
    const history = Main.spotlight.clipboard;
    history.settings.set_boolean('save-images', true);
    const text = t => c => c.set_text(St.ClipboardType.CLIPBOARD, t);
    await copy(Scripting, history, text('https://github.com/project-turtle/turtle-shell'));
    await copy(Scripting, history, text('sudo dnf copr enable rylydou/turtle-shell-nightly'));
    const [, png] = GLib.file_get_contents(`${STAGE}/clip-image.png`);
    await copy(Scripting, history, c => c.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(png)));
    await copy(Scripting, history, text('Tram 28 early, before the crowds'));
    await copy(Scripting, history, text('Design review moved to Thursday 10:30 — room 4B'));
    const pin = history._items?.find(i => i.text?.startsWith('sudo dnf'));
    if (pin)
        history.setPinned(pin, true);
    await R.glide(820, 470, 10);
    await R.wait(400);

    await R.start();
    await R.wait(900);
    R.mark('search');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_space);
    await waitFor(() => Main.spotlight.isOpen, 'Spotlight');
    await R.wait(350);
    await R.type('set', 150);
    await R.wait(1300);

    R.mark('apps');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_a);
    await waitFor(() => Main.spotlight.mode === 'apps', 'the Apps view');
    await R.wait(1700);

    R.mark('clipboard');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_v);
    await waitFor(() => Main.spotlight.mode === 'clipboard', 'the Clipboard view');
    await R.wait(1800);
    await R.key(Clutter.KEY_Escape);
    await R.wait(600);
}
