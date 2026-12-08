// turtle-shell: checks Spotlight (js/ui/spotlight.js) headless, driven by a
// virtual keyboard and pointer, with real GTK4 test apps. Run with
// TURTLE_SPOTLIGHT=1 (set by tests/meson.build). Screenshots go to
// $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');

import {createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const ROOT = '/tmp/turtle-spotlight-test';
const TEST_ID = 'org.turtle.SpotlightTest';
const OTHER_ID = 'org.turtle.SpotlightOther';

// A GTK app that opens a window titled "<name>-<n>" on every activation.
const APP = name => `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${name}'});
let n = 0;
app.connect('activate', () => {
    n++;
    new Gtk.ApplicationWindow({application: app, title: '${name}-' + n,
        default_width: 360, default_height: 240}).present();
});
app.run([]);
`;

const {check, waitFor, screenshot} = createTestHelpers('spotlight test', {
    shotPrefix: 'spotlight',
    pollMs: 50,
});

function writeApp(id, name, categories) {
    GLib.mkdir_with_parents(ROOT, 0o755);
    const script = `${ROOT}/${id}.js`;
    GLib.file_set_contents(script, APP(id));
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(GLib.build_filenamev([dir, `${id}.desktop`]), [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${name}`,
        'Comment=A test app for Spotlight',
        `Exec=gjs -m ${script}`,
        'Icon=application-x-executable',
        'StartupNotify=false',
        `Categories=${categories}`,
        // A unique GtkApplication opens new windows only through this
        // (ShellApp.can_open_new_window).
        'Actions=new-window;',
        '',
        '[Desktop Action new-window]',
        'Name=New Window',
        `Exec=gjs -m ${script}`,
        '',
    ].join('\n'));
}

const windowsOf = id => global.display.list_all_windows()
    .filter(w => w.get_title()?.startsWith(`${id}-`));

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this.keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    }

    async click(x, y) {
        const now = () => GLib.get_monotonic_time();
        this.pointer.notify_absolute_motion(now(), x, y);
        await Scripting.sleep(60);
        this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(40);
        this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(120);
    }

    async key(keyval, pressed) {
        this.keyboard.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        await Scripting.sleep(10);
    }

    async tap(keyval, modifiers = [], pauseMs = 60) {
        for (const m of modifiers)
            await this.key(m, true); // eslint-disable-line no-await-in-loop
        await this.key(keyval, true);
        await this.key(keyval, false);
        for (const m of modifiers.reverse())
            await this.key(m, false); // eslint-disable-line no-await-in-loop
        if (pauseMs > 0)
            await Scripting.sleep(pauseMs);
    }

    // Drags from a stage point to another, holding still first (results
    // start a drag after moving a few pixels).
    async drag([sx, sy], target, {atTarget} = {}) {
        const to = typeof target === 'function' ? target : () => target;
        const now = () => GLib.get_monotonic_time();
        this.pointer.notify_absolute_motion(now(), sx, sy);
        await Scripting.sleep(80);
        this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(120);
        for (let i = 1; i <= 4; i++) {
            this.pointer.notify_absolute_motion(now(), sx + i * 5, sy + i * 5);
            await Scripting.sleep(16); // eslint-disable-line no-await-in-loop
        }
        const [x0, y0] = [sx + 20, sy + 20];
        for (let i = 1; i <= 16; i++) {
            const [tx, ty] = to();
            this.pointer.notify_absolute_motion(now(),
                x0 + (tx - x0) * i / 16, y0 + (ty - y0) * i / 16);
            await Scripting.sleep(24); // eslint-disable-line no-await-in-loop
        }
        this.pointer.notify_absolute_motion(now(), ...to());
        await Scripting.sleep(300);
        this.pointer.notify_absolute_motion(now(), ...to());
        await Scripting.sleep(100);
        await atTarget?.();
        this.pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(300);
    }

    async type(text) {
        for (const ch of text)
            await this.tap(Clutter.unicode_to_keysym(ch.codePointAt(0)), [], 10); // eslint-disable-line no-await-in-loop
        await Scripting.sleep(80);
    }
}

// The apps among the results.
function names(spotlight) {
    return spotlight._results.filter(r => r.app).map(r => r.app.get_id());
}

async function waitClosed(spotlight, what) {
    await waitFor(() => !spotlight.isOpen && !spotlight.visible, what);
}

// A 3-finger vertical swipe, through the overview's swipe tracker (or
// another one: Spotlight's own, while it is open and grabs the input).
// steps < 0 swipes down (towards Spotlight). With `stop`, the fingers rest
// before lifting (no fling).
async function swipe(steps, stop = false, tracker = Main.overview._swipeTracker) {
    const gesture = tracker._touchpadGesture;
    const monitor = Main.layoutManager.primaryMonitor;
    let time = Math.round(GLib.get_monotonic_time() / 1000);
    gesture.emit('begin', time, monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    const mid = {};
    for (let i = 0; i < Math.abs(steps); i++) {
        time += 16;
        gesture.emit('update', time, Math.sign(steps) * 20, 400);
        await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
        if (i === Math.floor(Math.abs(steps) / 2))
            mid.opacity = Main.spotlight._frame.opacity;
    }
    // Resting fingers: a real touchpad keeps sending updates with no motion.
    for (let i = 0; stop && i < 20; i++) {
        time += 16;
        gesture.emit('update', time, 0, 400);
        await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
    }
    time += 16;
    gesture.emit('end', time, 400);
    return mid;
}

// How much darker than the background the shadow makes the screen, every
// 4 px from just below the box's bottom edge down, at its center.
async function shadowProfile(spotlight) {
    await Scripting.sleep(300);
    const box = spotlight._box.get_transformed_extents();
    const x = Math.round(box.get_x() + box.get_width() / 2);
    const y = Math.round(box.get_y() + box.get_height());
    const stream = Gio.MemoryOutputStream.new_resizable();
    await new Shell.Screenshot().screenshot_area(x, y + 1, 1, 64, stream);
    stream.close(null);
    const pixbuf = GdkPixbuf.Pixbuf.new_from_stream(
        Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);
    const pixels = pixbuf.get_pixels();
    const stride = pixbuf.get_rowstride();
    const lum = row => pixels[row * stride] + pixels[row * stride + 1] + pixels[row * stride + 2];
    const bg = lum(pixbuf.get_height() - 1); // far below: the bare background
    const profile = [];
    for (let row = 0; row < 48; row += 4)
        profile.push(Math.round((bg - lum(row)) / 3));
    return profile;
}

const ids = spotlight => spotlight._results.map(r => r.item?.id ?? r.app?.get_id());
const texts = spotlight => spotlight._results.map(r => r.item?.text);
const center = actor => {
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    return [x + w / 2, y + h / 2];
};

async function openWith(input, spotlight, keyval, mode) {
    await input.tap(keyval, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255 &&
        spotlight.mode === mode, `Super+${Clutter.keyval_name(keyval)} to open ${mode}`);
}

async function clear(spotlight) {
    spotlight._text.text = '';
    await Scripting.sleep(60);
}

// Moves the keyboard selection to the result with that id.
async function selectId(input, spotlight, id) {
    const index = ids(spotlight).indexOf(id);
    check(index >= 0, `${id} is among the results (${ids(spotlight)})`);
    for (let i = 0; i < index; i++)
        await input.tap(Clutter.KEY_Down, [], 20); // eslint-disable-line no-await-in-loop
    check(spotlight._selected === index, `${id} is selected`);
}

// Search finds commands, toggles, Settings pages and the other views, with
// their shortcuts; "a "/"v " and Backspace switch views; the grid.
async function testViews(spotlight, input) {
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('clipboard');
    const clipRow = spotlight._results.find(r => r.item?.id === 'mode:clipboard');
    check(clipRow?.shortcut?.text === 'Super+V',
        `Clipboard is found, with its shortcut on the right (${clipRow?.shortcut?.text})`);
    await clear(spotlight);
    await input.type('apps');
    const appsRow = spotlight._results.find(r => r.item?.id === 'mode:apps');
    check(appsRow?.shortcut?.text === 'Super+A', `Apps shows Super+A (${appsRow?.shortcut?.text})`);
    await screenshot('commands');
    await selectId(input, spotlight, 'mode:apps');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => spotlight.mode === 'apps', 'choosing Apps to show the grid');
    check(spotlight.isOpen && spotlight._text.text === '', 'Apps opens the grid, emptied');

    // The grid: all the apps, by name.
    const all = spotlight._results.map(r => r.app);
    check(all.length >= 2 && all.length === spotlight._allApps.length &&
        all.includes(Shell.AppSystem.get_default().lookup_app(`${TEST_ID}.desktop`)),
    `the empty grid shows every app (${all.length})`);
    check(all.every((app, i) => i === 0 || all[i - 1].get_name().localeCompare(app.get_name()) <= 0),
        'by name');
    check(spotlight._grid.get_n_children() === Math.ceil(all.length / 7), 'in rows of 7');
    // Its own wider panel below the search box, whose placeholder is the
    // view's title, next to the view's icon on a badge.
    const panel = spotlight._appsPanel;
    check(panel.visible && !spotlight._scroll.visible &&
        panel.width > spotlight._box.width && panel.y > spotlight._box.y + spotlight._box.height,
    `the grid is in a wider panel below the search box (${panel.width} > ${spotlight._box.width})`);
    check(spotlight._entry.hint_text === 'Applications' &&
        spotlight._lead.has_style_class_name('turtle-spotlight-lead-mode') &&
        spotlight._modeIcon.icon_name === 'view-app-grid-symbolic',
    `the box says "Applications", with the grid icon on a badge (${spotlight._entry.hint_text})`);
    const [bx] = spotlight._box.get_transformed_position();
    const [px] = panel.get_transformed_position();
    check(Math.abs(bx + spotlight._box.width / 2 - (px + panel.width / 2)) < 2, 'both centered');
    await screenshot('apps-grid');

    // Backspace in the empty box goes back to Search; "v " and "a " switch.
    await input.tap(Clutter.KEY_BackSpace);
    check(spotlight.mode === 'search' && spotlight.isOpen, 'Backspace goes back to Search');
    check(!spotlight._appsPanel.visible && spotlight._entry.hint_text === 'Search' &&
        !spotlight._lead.has_style_class_name('turtle-spotlight-lead-mode'),
    'Search has no badge and no Apps panel');
    await input.type('v ');
    check(spotlight.mode === 'clipboard' && spotlight._text.text === '',
        `"v " switches to Clipboard (${spotlight.mode}, "${spotlight._text.text}")`);
    await input.tap(Clutter.KEY_BackSpace);
    check(spotlight.mode === 'search', 'and Backspace back');
    await input.type('a turtle spotlight');
    check(spotlight.mode === 'apps' && spotlight._text.text === 'turtle spotlight' &&
        names(spotlight).length === 2,
    `"a " switches to Apps, the rest searches there (${names(spotlight)})`);
    await screenshot('apps-grid-search');

    // Category filters: a click filters, another shows all again.
    const chips = spotlight._categoryButtons;
    check(chips.has('development') && chips.has('utilities'),
        `filters for the apps' categories (${[...chips.keys()]})`);
    await input.click(...center(chips.get('development')));
    check(chips.get('development').checked &&
        names(spotlight).join() === `${OTHER_ID}.desktop`,
    `Developer Tools shows only the development app (${names(spotlight)})`);
    await screenshot('apps-category');
    check(spotlight.isOpen, 'a click on a filter keeps Spotlight open');
    await input.click(...center(chips.get('development')));
    check(!chips.get('development').checked && names(spotlight).length === 2,
        'another click shows all again');
    check(spotlight._selected === 0, 'the first app is selected');
    await input.tap(Clutter.KEY_Right);
    check(spotlight._selected === 1, 'Right selects the next app');
    await input.tap(Clutter.KEY_Left);
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 1, `Down goes a row down, to the last app (${spotlight._selected})`);
    const chosen = spotlight._results[1].app.get_id().replace(/\.desktop$/, '');
    const before = windowsOf(chosen).length;
    await input.tap(Clutter.KEY_Return);
    await waitClosed(spotlight, 'Enter in the grid to close Spotlight');
    await waitFor(() => windowsOf(chosen).length === before + 1 || windowsOf(chosen).length === 1,
        'Enter in the grid to open the app', 15000);
    check(true, 'Enter in the grid opens the selected app');

    // Super+V shows Clipboard over another view, again closes it.
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.tap(Clutter.KEY_v, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.mode === 'clipboard', 'Super+V to switch to Clipboard');
    await input.tap(Clutter.KEY_a, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.mode === 'apps', 'Super+A to switch to Apps');
    await input.tap(Clutter.KEY_a, [Clutter.KEY_Super_L]);
    await waitClosed(spotlight, 'Super+A again to close Spotlight');
    check(true, 'each view\'s key switches to it, and closes it when shown');

    // Commands: a quick toggle.
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_string('color-scheme');
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('dark style');
    check(ids(spotlight)[0] === 'toggle:dark-style', `Dark Style is the top result (${ids(spotlight)})`);
    await input.tap(Clutter.KEY_Return);
    await waitClosed(spotlight, 'a command to close Spotlight');
    check(iface.get_string('color-scheme') === (scheme === 'prefer-dark' ? 'default' : 'prefer-dark'),
        `Dark Style toggles the style (${scheme} -> ${iface.get_string('color-scheme')})`);
    iface.set_string('color-scheme', scheme);

    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    for (const [query, id] of [['empty trash', 'turtle:empty-trash'],
        ['turtle settings', 'turtle:settings'], ['clear clipboard', 'turtle:clear-clipboard'],
        ['pause clip', 'turtle:pause-clipboard'], ['night light', 'toggle:night-light'],
        ['do not disturb', 'toggle:do-not-disturb'], ['overview', 'turtle:overview']]) {
        await input.type(query); // eslint-disable-line no-await-in-loop
        check(ids(spotlight).includes(id), `"${query}" finds ${id} (${ids(spotlight)})`);
        await clear(spotlight); // eslint-disable-line no-await-in-loop
    }
    const actions = Main.spotlight._items.all().filter(i => i.id.startsWith('system:'));
    console.log(`spotlight test: system commands here: ${actions.map(i => i.id)}`);
    if (actions.some(i => i.id === 'system:lock-screen')) {
        await input.type('lock screen');
        const row = spotlight._results.find(r => r.item?.id === 'system:lock-screen');
        check(row?.shortcut?.text === 'Super+L', `Lock Screen shows Super+L (${row?.shortcut?.text})`);
        await clear(spotlight);
    }
    if (Shell.AppSystem.get_default().lookup_app('gnome-display-panel.desktop')) {
        await input.type('display');
        check(ids(spotlight).includes('settings:display'), `"display" finds the Displays page (${ids(spotlight)})`);
        await screenshot('settings-page');
        await clear(spotlight);
    } else {
        console.log('spotlight test: no Settings panels installed, skipping pages');
    }
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    for (const w of windowsOf(chosen))
        w.delete(global.display.get_current_time_roundtrip());
}

function readClipboard() {
    return new Promise(resolve => St.Clipboard.get_default().get_text(
        St.ClipboardType.CLIPBOARD, (_c, text) => resolve(text)));
}

async function clickMenuItem(input, menu, label) {
    await Scripting.sleep(300); // (opened, not sliding in anymore)
    const item = menu._getMenuItems().find(i => i.label?.text === label);
    check(item, `the menu has ${label} (${menu._getMenuItems().map(i => i.label?.text)})`);
    await input.click(...center(item));
}

// The clipboard history: recording, the view, pinning, deleting, choosing,
// the limit, pausing, secrets, saving.
async function testClipboard(spotlight, input) {
    const history = spotlight.clipboard;
    check(history, 'the clipboard history is on');
    const settings = history.settings;
    const clipboard = St.Clipboard.get_default();
    const newest = () => history._items[0]?.text;
    const copy = async text => {
        clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        await waitFor(() => newest() === text, `"${text}" to be recorded`);
    };
    history.clear();
    for (const item of history.items)
        history.remove(item);
    await copy('turtle clip one');
    await copy('turtle clip two');
    await copy('turtle clip three');

    await openWith(input, spotlight, Clutter.KEY_v, 'clipboard');
    check(texts(spotlight).join() === 'turtle clip three,turtle clip two,turtle clip one',
        `Super+V shows the copies, newest first (${texts(spotlight)})`);
    check(!spotlight._notice.visible && spotlight._moreButton.visible, 'no notice; the ⋯ button shows');
    check(spotlight._results.every(r => !r.iconActor), 'text items have no icon');
    check(spotlight._entry.hint_text === 'Clipboard' &&
        spotlight._modeIcon.icon_name === 'edit-paste-symbolic', 'the box says "Clipboard"');
    await screenshot('clipboard');
    await input.type('two');
    check(texts(spotlight).join() === 'turtle clip two', `typing filters (${texts(spotlight)})`);
    await clear(spotlight);

    // Pin "one" from its ⋯ button, which shows on hover.
    let row = spotlight._results[2];
    check(row.moreButton.opacity === 0, 'the ⋯ button is hidden without hover');
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...center(row));
    await waitFor(() => row.moreButton.opacity === 255, 'the ⋯ button to show on hover');
    check(spotlight._selected === 0, 'hovering doesn\'t select');
    await input.click(...center(row.moreButton));
    await waitFor(() => row.menu.isOpen, 'the ⋯ button to open the item\'s menu');
    await screenshot('clipboard-item-menu');
    await clickMenuItem(input, row.menu, 'Pin');
    await waitFor(() => spotlight._results[0]?.item?.text === 'turtle clip one' &&
        spotlight._results[0].item.pinned, 'the pinned item to come first');
    check(spotlight.isOpen, 'Spotlight stays open');

    // A right click opens the menu too: delete "two".
    row = spotlight._results.find(r => r.item.text === 'turtle clip two');
    const [rx, ry] = center(row);
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), rx, ry);
    await Scripting.sleep(80);
    input.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(40);
    input.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
    await waitFor(() => row.menu?.isOpen, 'a right click to open the item\'s menu');
    await clickMenuItem(input, row.menu, 'Delete');
    await waitFor(() => !texts(spotlight).includes('turtle clip two'), 'Delete to remove the item');
    check(texts(spotlight).join() === 'turtle clip one,turtle clip three', `left: ${texts(spotlight)}`);
    // (off the list again)
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), 40, global.stage.height - 40);

    // Enter makes the selected item the clipboard's content.
    await input.tap(Clutter.KEY_Down);
    await input.tap(Clutter.KEY_Return);
    await waitClosed(spotlight, 'Enter on an item to close Spotlight');
    check(await readClipboard() === 'turtle clip three', 'Enter copies the selected item');

    // The limit counts unpinned items only.
    await copy('turtle clip four');
    await copy('turtle clip five');
    settings.set_int('max-items', 2);
    await Scripting.sleep(100);
    check(history.items.map(i => i.text).join() === 'turtle clip one,turtle clip five,turtle clip four',
        `max-items 2 keeps 2 unpinned items, and the pinned one (${history.items.map(i => i.text)})`);
    settings.reset('max-items');

    // Secrets from password managers aren't recorded.
    const count = history._items.length;
    history._onOwnerChanged({get_mimetypes: () => ['text/plain;charset=utf-8', 'x-kde-passwordManagerHint']});
    await Scripting.sleep(300);
    check(history._items.length === count, 'a copy marked secret isn\'t recorded');

    // Pause from the ⋯ menu next to the search box.
    await openWith(input, spotlight, Clutter.KEY_v, 'clipboard');
    await input.click(...center(spotlight._moreButton));
    await waitFor(() => spotlight._moreMenu.isOpen, 'the ⋯ menu to open');
    await screenshot('clipboard-menu');
    await clickMenuItem(input, spotlight._moreMenu, 'Pause');
    await waitFor(() => settings.get_boolean('paused') && spotlight._notice.visible &&
        spotlight._notice.text.startsWith('Paused'), 'Pause to pause, with a notice');
    await screenshot('clipboard-paused');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    clipboard.set_text(St.ClipboardType.CLIPBOARD, 'turtle clip secret');
    await Scripting.sleep(400);
    check(!history.items.some(i => i.text === 'turtle clip secret'), 'while paused, copies aren\'t recorded');
    // ... and the Resume command resumes it.
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('resume clip');
    check(ids(spotlight)[0] === 'turtle:pause-clipboard' &&
        spotlight._results[0].item.name === 'Resume Clipboard History', 'the command offers to resume');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => !settings.get_boolean('paused'), 'the command to resume the history');
    await copy('turtle clip six');

    // Saving: pinned items always, the rest with persist, readable only by
    // the user.
    const index = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(),
        'turtle-shell', 'clipboard', 'history.json']));
    const saved = () => {
        try {
            return new TextDecoder().decode(index.load_contents(null)[1]);
        } catch {
            return '';
        }
    };
    await waitFor(() => saved().includes('turtle clip one') && !saved().includes('turtle clip six'),
        'only the pinned item to be saved', 3000);
    settings.set_boolean('persist', true);
    await waitFor(() => saved().includes('turtle clip six'), 'persist to save the history', 3000);
    const mode = index.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o777;
    check(mode === 0o600, `the saved history is readable only by the user (${mode.toString(8)})`);
    settings.set_boolean('persist', false);
    await waitFor(() => !saved().includes('turtle clip six') && saved().includes('turtle clip one'),
        'turning persist off to leave only pinned items on disk', 3000);
    check(true, 'pinned items are always saved, the rest only with persist');

    // Clear All keeps pinned items; turned off, the history is cleared.
    await openWith(input, spotlight, Clutter.KEY_v, 'clipboard');
    await input.click(...center(spotlight._moreButton));
    await waitFor(() => spotlight._moreMenu.isOpen, 'the ⋯ menu to open');
    await clickMenuItem(input, spotlight._moreMenu, 'Clear All');
    await waitFor(() => texts(spotlight).join() === 'turtle clip one', 'Clear All to leave the pinned item');
    settings.set_boolean('enabled', false);
    await waitFor(() => spotlight._notice.visible && spotlight._notice.text.includes('off'),
        'a notice that the history is off');
    clipboard.set_text(St.ClipboardType.CLIPBOARD, 'turtle clip seven');
    await Scripting.sleep(400);
    check(history.items.length === 1, 'turned off, nothing is recorded');
    await screenshot('clipboard-off');
    settings.reset('enabled');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    for (const item of history.items)
        history.remove(item);

    // Super+N shows the notification list (Super+V is the history's).
    const dateMenu = Main.panel.statusArea.dateMenu;
    if (dateMenu) {
        await input.tap(Clutter.KEY_n, [Clutter.KEY_Super_L]);
        await waitFor(() => dateMenu.menu.isOpen, 'Super+N to show the notification list');
        await input.tap(Clutter.KEY_Escape);
        await waitFor(() => !dateMenu.menu.isOpen, 'the notification list to close');
        check(true, 'Super+N shows the notification list');
    }
}

// Apps dragged out of Spotlight: onto the dock (pinned), onto the desktop
// (a new window there); a cancelled drag brings Spotlight back.
async function testDrags(spotlight, input) {
    const favorites = AppFavorites.getAppFavorites();
    const id = `${OTHER_ID}.desktop`;
    if (favorites.isFavorite(id))
        favorites.removeFavorite(id);
    await Scripting.sleep(300);
    const monitor = Main.layoutManager.primaryMonitor;

    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('turtle spotlight other');
    check(names(spotlight)[0] === id, 'the app to drag is found');
    const dash = Main.dock.dash;
    await input.drag(center(spotlight._results[0].iconActor), () => {
        const [x, y] = dash._box.get_transformed_position();
        const [w, h] = dash._box.get_transformed_size();
        return [x + w - 8, y + h / 2];
    }, {
        atTarget: async () => {
            check(!spotlight.visible && !spotlight.isOpen, 'Spotlight gets out of the way while dragging');
            await screenshot('drag-to-dock');
        },
    });
    await waitFor(() => favorites.isFavorite(id), 'the app dropped on the dock to be pinned', 3000);
    await waitClosed(spotlight, 'Spotlight to be done after the drop');
    check(true, 'an app dropped on the dock is pinned');
    favorites.removeFavorite(id);
    await Scripting.sleep(500);

    const before = windowsOf(OTHER_ID).length;
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('turtle spotlight other');
    await input.drag(center(spotlight._results[0].iconActor),
        [monitor.x + monitor.width / 4, monitor.y + monitor.height / 2]);
    await waitFor(() => windowsOf(OTHER_ID).length === before + 1,
        'an app dropped on the desktop to open a new window', 15000);
    await waitClosed(spotlight, 'Spotlight to be done after the drop');
    check(true, 'an app dropped on the desktop opens a new window');

    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('turtle spotlight other');
    await input.drag(center(spotlight._results[0].iconActor),
        [monitor.x + monitor.width / 4, monitor.y + monitor.height / 2], {
            atTarget: () => input.tap(Clutter.KEY_Escape),
        });
    await waitFor(() => spotlight.isOpen && spotlight.visible && spotlight._frame.opacity === 255,
        'a cancelled drag to bring Spotlight back');
    check(names(spotlight)[0] === id && windowsOf(OTHER_ID).length === before + 1,
        'a cancelled drag brings Spotlight back as it was, opening nothing');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    for (const w of windowsOf(OTHER_ID))
        w.delete(global.display.get_current_time_roundtrip());
    await Scripting.sleep(300);
}

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();
    const spotlight = Main.spotlight;
    check(spotlight, 'Spotlight is enabled');
    check(!Main.overview._overview.controls._searchEntryBin.visible,
        'the overview has no search entry');
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    writeApp(TEST_ID, 'Turtle Spotlight Test', 'Utility;');
    writeApp(OTHER_ID, 'Turtle Spotlight Other', 'GTK;Development;');
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(`${TEST_ID}.desktop`) &&
        appSystem.lookup_app(`${OTHER_ID}.desktop`), 'the test apps to be installed', 15000);

    const input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    await Scripting.sleep(300);
    // A new virtual pointer can start in the hot corner.
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    // Super+Space
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'Super+Space to open Spotlight');
    check(Main.actionMode === Shell.ActionMode.POPUP, 'Spotlight is modal');
    const box = spotlight._box.get_transformed_extents();
    check(box.get_x() >= monitor.x && box.get_x() + box.get_width() <= monitor.x + monitor.width &&
        Math.abs(box.get_x() + box.get_width() / 2 - (monitor.x + monitor.width / 2)) < 2,
    'it is centered on the monitor');
    check(!spotlight._scroll.visible, 'no results before typing');
    check(global.stage.key_focus === spotlight._text, 'the search box has the keyboard');
    await screenshot('empty');

    await input.type('turtle spotlight');
    const found = names(spotlight);
    check(found.length === 2 && found.includes(`${TEST_ID}.desktop`) && found.includes(`${OTHER_ID}.desktop`),
        `typing finds the apps (${found})`);
    check(spotlight._selected === 0, 'the top result is selected');
    await screenshot('results');
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 1, 'Down selects the next result');
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 0, 'Down wraps around');
    await input.tap(Clutter.KEY_Up);
    check(spotlight._selected === 1, 'Up wraps around');
    await input.type(' test');
    check(names(spotlight)[0] === `${TEST_ID}.desktop` && spotlight._selected === 0,
        `more text narrows the results (${names(spotlight)})`);

    // The pointer doesn't select: not when results appear under a resting
    // pointer, not when it moves over them.
    for (let i = 0; i < 5; i++)
        await input.tap(Clutter.KEY_BackSpace, [], 10);
    await Scripting.sleep(60);
    check(names(spotlight).length === 2, `two results again (${spotlight._text.text})`);
    const rowCenter = i => {
        const r = spotlight._results[i].get_transformed_extents();
        return [r.get_x() + r.get_width() / 2, r.get_y() + r.get_height() / 2];
    };
    const [rx, ry] = rowCenter(1);
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), rx, ry - 4);
    await Scripting.sleep(100);
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), rx, ry);
    await Scripting.sleep(200);
    check(spotlight._selected === 0, `moving over the second result doesn't select it (${spotlight._selected})`);
    await input.type('x'); // no results: the rows go away under the pointer
    check(names(spotlight).length === 0, 'no results for "turtle spotlightx"');
    await input.tap(Clutter.KEY_BackSpace); // and come back under it
    await Scripting.sleep(200);
    check(names(spotlight).length === 2 && spotlight._selected === 0,
        `results appearing under the pointer keep the top one selected (${spotlight._selected})`);
    check(spotlight._results.every(r => !r.hover && !r.has_style_pseudo_class('hover')),
        'the result under the pointer isn\'t highlighted');
    await screenshot('pointer-over-results');
    await input.tap(Clutter.KEY_Down);
    check(spotlight._selected === 1, 'the keyboard still selects');
    await input.tap(Clutter.KEY_Up);

    // Its shadow keeps its weight however tall the box is.
    check(!spotlight._box.get_theme_node().get_box_shadow(),
        'the box has no CSS box-shadow (St 9-slices it once the box is tall)');
    const withResults = await shadowProfile(spotlight);
    for (let i = 0; i < 16; i++)
        await input.tap(Clutter.KEY_BackSpace, [], 10);
    await Scripting.sleep(60);
    check(spotlight._text.text === '' && !spotlight._scroll.visible, 'cleared');
    const empty = await shadowProfile(spotlight);
    const diff = Math.max(...empty.map((d, i) => Math.abs(d - withResults[i])));
    check(withResults[0] > 4 && diff <= 3,
        `the shadow below the box looks the same with results (${withResults}) and without (${empty})`);

    // A click on a result opens that one.
    await input.type('turtle spotlight');
    const clicked = spotlight._results[1].app.get_id();
    const clickedId = clicked.replace(/\.desktop$/, '');
    await input.click(...rowCenter(1));
    await waitClosed(spotlight, 'a click on a result to close Spotlight');
    await waitFor(() => windowsOf(clickedId).length === 1, `a click to open ${clicked}`, 15000);
    check(true, 'a click on the second result opens it');
    windowsOf(clickedId).forEach(w => w.delete(global.display.get_current_time_roundtrip()));
    await waitFor(() => windowsOf(clickedId).length === 0, 'the clicked app\'s window to close');
    // Off the box again.
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + monitor.width / 2, monitor.y + monitor.height - 100);
    await Scripting.sleep(200);

    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Escape to close Spotlight');
    check(Main.actionMode === Shell.ActionMode.NORMAL, `Escape closes it (action mode ${Main.actionMode}, modals ${Main.modalCount})`);

    // Reopens empty; a click inside stays open, one outside closes it.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open again');
    check(spotlight._text.text === '', 'it reopens empty');
    const [ex, ey] = [box.get_x() + box.get_width() / 2, box.get_y() + 20];
    await input.click(ex, ey);
    check(spotlight.isOpen, 'a click in the box keeps it open');
    await input.click(monitor.x + 40, monitor.y + monitor.height - 40);
    await waitClosed(spotlight, 'a click outside to close Spotlight');
    check(true, 'a click outside closes it');

    // Enter opens the selected app.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.type('spotlight test');
    await input.tap(Clutter.KEY_Return);
    await waitClosed(spotlight, 'Enter to close Spotlight');
    await waitFor(() => windowsOf(TEST_ID).length === 1, 'the app to open its window', 15000);
    const first = windowsOf(TEST_ID)[0];
    await waitFor(() => global.display.focus_window === first, 'the new window to get focus');
    check(true, 'Enter launches the top result and closes Spotlight');

    // Enter on a running app brings its window back instead of a new one.
    first.minimize();
    await Scripting.sleep(300);
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.type('spotlight test');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => !first.minimized && global.display.focus_window === first,
        'the running app\'s window to come back');
    await Scripting.sleep(500);
    check(windowsOf(TEST_ID).length === 1, 'Enter on a running app shows its window');

    // Ctrl+Enter opens a new window.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.type('spotlight test');
    await input.tap(Clutter.KEY_Return, [Clutter.KEY_Control_L]);
    await waitFor(() => windowsOf(TEST_ID).length === 2, 'Ctrl+Enter to open a new window', 15000);
    check(true, 'Ctrl+Enter opens a new window');
    await waitClosed(spotlight, 'Spotlight to close');

    // It opens on the monitor of the focused window, and Super+Space toggles.
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Spotlight to open');
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitClosed(spotlight, 'Super+Space to close Spotlight');
    check(true, 'Super+Space closes it again');

    // Super+A and the dock's Show Apps button open its Apps view.
    await input.tap(Clutter.KEY_a, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Super+A to open Spotlight');
    check(!Main.overview.visible && spotlight.mode === 'apps',
        `Super+A opens Spotlight's Apps view, not the app grid (${spotlight.mode})`);
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    const showApps = Main.dock.dash.showAppsButton;
    showApps.checked = true; // what a click on the toggle button does first
    showApps.emit('clicked', Clutter.BUTTON_PRIMARY);
    await waitFor(() => spotlight.isOpen, 'Show Apps to open Spotlight');
    check(!Main.overview.visible && !showApps.checked && spotlight.mode === 'apps',
        'the dock\'s Show Apps button opens the Apps view');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    await testViews(spotlight, input);
    await testClipboard(spotlight, input);
    await testDrags(spotlight, input);

    // Typing in the overview starts a Spotlight search.
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    await Scripting.sleep(300);
    await input.type('t');
    await waitFor(() => spotlight.isOpen, 'typing in the overview to open Spotlight');
    check(spotlight._text.text === 't', `the typed key starts the search ("${spotlight._text.text}")`);
    await input.type('urtle spotlight');
    check(names(spotlight).length === 2, 'and the rest goes to the search box');
    await screenshot('overview');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Escape to close Spotlight in the overview');
    check(Main.overview.visible, 'Escape closes Spotlight but not the overview');
    await input.type('turtle spotlight test');
    await waitFor(() => spotlight.isOpen, 'Spotlight to open from the overview again');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => !Main.overview.visible && !spotlight.isOpen, 'opening an app to leave the overview');
    check(true, 'opening an app from Spotlight leaves the overview');
    await Scripting.sleep(500);

    // A 3-finger swipe down opens it, following the fingers.
    const mid = await swipe(-30);
    check(mid.opacity > 0 && mid.opacity < 255, `Spotlight fades in with the swipe (${mid.opacity})`);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'a swipe down to open Spotlight');
    check(!Main.overview.visible && spotlight.mode === 'apps',
        `a swipe down opens Spotlight's Apps view, not the overview (${spotlight.mode})`);
    await screenshot('swiped');

    // While it is open, a swipe up closes it, following the fingers, and
    // doesn't open the overview.
    check(global.stage.get_grab_actor() === spotlight &&
        Main.actionMode === Shell.ActionMode.POPUP,
    'open, Spotlight grabs the input (the overview\'s swipe tracker doesn\'t get it)');
    await swipe(4, true, spotlight._swipeTracker);
    await Scripting.sleep(600);
    check(spotlight.isOpen && spotlight._frame.opacity === 255,
        `a short swipe up snaps back open (open ${spotlight.isOpen}, opacity ${spotlight._frame.opacity})`);
    const up = await swipe(30, false, spotlight._swipeTracker);
    check(up.opacity > 0 && up.opacity < 255, `Spotlight fades out with a swipe up (${up.opacity})`);
    await waitClosed(spotlight, 'a swipe up to close Spotlight');
    await Scripting.sleep(400);
    check(!Main.overview.visible && Main.actionMode === Shell.ActionMode.NORMAL,
        `a swipe up closes Spotlight and doesn't open the overview (overview ${Main.overview.visible}, mode ${Main.actionMode})`);

    // Opened from the overview, a swipe up closes it and the overview stays.
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    await Scripting.sleep(300);
    await input.type('t');
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'typing in the overview to open Spotlight');
    await swipe(30, false, spotlight._swipeTracker);
    await waitClosed(spotlight, 'a swipe up to close Spotlight in the overview');
    await Scripting.sleep(400);
    check(Main.overview.visible && Main.actionMode === Shell.ActionMode.OVERVIEW,
        'a swipe up closes Spotlight over the overview, which stays');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');

    await swipe(-4, true);
    await Scripting.sleep(600);
    check(!spotlight.isOpen && !spotlight.visible, `a short swipe down snaps back (open ${spotlight.isOpen}, visible ${spotlight.visible}, opacity ${spotlight._frame.opacity}, gesture ${spotlight._gesture})`);
    await swipe(30);
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'a swipe up to open the overview');
    check(!spotlight.isOpen && !spotlight.visible, 'a swipe up still opens the overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'the overview to hide');

    // Two monitors: the swipe opens it where the pointer is, the keyboard
    // where the focused window is.
    const monitorsChanged = new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await monitorsChanged;
    await Scripting.sleep(500);
    const monitors = Main.layoutManager.monitors;
    check(monitors.length === 2, 'two monitors');
    const primary = Main.layoutManager.primaryIndex;
    const other = monitors[1 - primary];
    const focused = windowsOf(TEST_ID)[0];
    focused.move_to_monitor(primary);
    focused.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => global.display.focus_window === focused && focused.get_monitor() === primary,
        'a focused window on the primary monitor');
    const onMonitor = m => {
        const [x] = spotlight._box.get_transformed_position();
        const [w] = spotlight._box.get_transformed_size();
        return Math.abs(x + w / 2 - (m.x + m.width / 2)) < 2;
    };
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        other.x + other.width / 2, other.y + other.height / 2);
    await Scripting.sleep(300);
    await swipe(-30);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'a swipe down on the other monitor');
    check(onMonitor(other), 'a swipe opens it on the monitor with the pointer');
    await screenshot('swiped-other-monitor');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    await waitFor(() => spotlight.isOpen, 'Super+Space to open Spotlight');
    check(onMonitor(monitors[primary]),
        'Super+Space opens it on the monitor of the focused window, not the pointer\'s');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    for (const w of [...windowsOf(TEST_ID), ...windowsOf(OTHER_ID)])
        w.delete(global.display.get_current_time_roundtrip());
    await Scripting.sleep(500);
    console.log('spotlight test: all checks passed');
}
