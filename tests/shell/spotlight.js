// turtle-shell: checks Spotlight (js/ui/spotlight.js) headless, driven by a
// virtual keyboard and pointer, with real GTK4 test apps. Run with
// TURTLE_SPOTLIGHT=1 (set by tests/meson.build). Screenshots go to
// $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';
import St from 'gi://St';
import System from 'system';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Shortcuts from 'resource:///org/gnome/shell/ui/turtle/shortcuts.js';
import * as Calc from 'resource:///org/gnome/shell/ui/turtle/spotlightCalc.js';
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

// Apps that only fill the grid (for it to scroll) and the filter row (for
// it to overflow): every category but Development.
const FILLER_CATEGORIES = ['Office', 'Graphics', 'AudioVideo', 'Network', 'Game',
    'Education', 'Utility', 'System'];
function writeFillers() {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    for (let i = 0; i < 40; i++) {
        GLib.file_set_contents(GLib.build_filenamev([dir, `org.turtle.Filler${i}.desktop`]), [
            '[Desktop Entry]',
            'Type=Application',
            `Name=Filler ${String(i).padStart(2, '0')}`,
            'Exec=true',
            'Icon=application-x-executable',
            `Categories=${FILLER_CATEGORIES[i % FILLER_CATEGORIES.length]};`,
            '',
        ].join('\n'));
    }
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
    const [x, y] = global.get_pointer(); // (where a touchpad's swipe begins)
    let time = Math.round(GLib.get_monotonic_time() / 1000);
    gesture.emit('begin', time, x, y);
    const mid = {};
    for (let i = 0; i < Math.abs(steps); i++) {
        time += 16;
        gesture.emit('update', time, Math.sign(steps) * 20, 400);
        await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
        if (i === Math.floor(Math.abs(steps) / 2)) {
            const spotlight = Main.spotlight;
            mid.opacity = spotlight._frame.opacity;
            mid.translation = spotlight._frame.translation_y;
            mid.grid = spotlight._gridScroll.natural_height_set
                ? spotlight._gridScroll.natural_height : null;
            mid.gridFull = spotlight._reveal?.height ?? null;
        }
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
        spotlight._reveal === null && spotlight.mode === mode,
    `Super+${Clutter.keyval_name(keyval)} to open ${mode}`);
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

    // The grid: the recent apps (testRecents()), then all the apps, by name.
    const nRecent = recentRow(spotlight).length;
    check(nRecent > 0, `recent apps come first (${recentRow(spotlight)})`);
    const all = spotlight._results.slice(nRecent).map(r => r.app);
    check(all.length >= 2 && all.length === spotlight._allApps.length &&
        all.includes(Shell.AppSystem.get_default().lookup_app(`${TEST_ID}.desktop`)),
    `the empty grid shows every app (${all.length})`);
    check(all.every((app, i) => i === 0 || all[i - 1].get_name().localeCompare(app.get_name()) <= 0),
        'by name');
    check(spotlight._grid.get_n_children() === 2 + Math.ceil(all.length / 7),
        'in rows of 7, below the recent apps and a line');
    // Its own wider panel below the search box, whose placeholder is the
    // view's title, next to the view's icon (in place of the search icon).
    const panel = spotlight._appsPanel;
    check(panel.visible && !spotlight._scroll.visible &&
        panel.width > spotlight._box.width && panel.y > spotlight._box.y + spotlight._box.height,
    `the grid is in a wider panel below the search box (${panel.width} > ${spotlight._box.width})`);
    check(spotlight._entry.hint_text === 'Applications' &&
        spotlight._entry.primary_icon === spotlight._modeIcon &&
        spotlight._modeIcon.icon_name === 'turtle-apps-symbolic' &&
        spotlight._modeIcon.style_class === 'turtle-spotlight-entry-icon',
    `the box says "Applications", with the grid icon (${spotlight._entry.hint_text})`);
    check(spotlight._selected === -1, 'no app is selected while browsing');
    check(allOnScreen(spotlight), 'the Apps panel is on the monitor');

    // Scrollbars show only while scrolling (here on a short monitor, for
    // the grid to scroll).
    const realMonitor = spotlight._monitorRect;
    spotlight._monitorRect = {...realMonitor, height: 540};
    spotlight._layout();
    await Scripting.sleep(150);
    const bar = spotlight._gridScroll.get_children()
        .find(c => c instanceof St.ScrollBar && c.orientation === Clutter.Orientation.VERTICAL);
    const adjustment = spotlight._gridScroll.vadjustment;
    check(adjustment.upper > adjustment.page_size + 1, `the grid scrolls (${all.length} apps)`);
    {
        check(bar.opacity === 0, 'the grid\'s scrollbar is hidden at rest');
        adjustment.value = 40;
        await waitFor(() => bar.opacity === 255, 'the scrollbar to show while scrolling');
        await screenshot('apps-grid-scrolling');
        await waitFor(() => bar.opacity === 0, 'the scrollbar to hide again', 4000);
        check(true, 'the scrollbar shows while scrolling, then hides');
        adjustment.value = 0;
    }
    {
        // Touchpad scrolling is kinetic: a flick keeps gliding after the
        // fingers lift; a slow lift (a pause, then lift) doesn't. (Mutter
        // gives continuous scrolls a tenth of the delta, as for libinput.)
        // Steps of 10 (a slow real swipe; flicks send more) make Mutter
        // follow each one with an emulated wheel click, as on hardware.
        input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
            ...center(spotlight._gridScroll));
        await Scripting.sleep(60);
        const swipe = async (steps, pause) => {
            for (let i = 0; i < steps; i++) {
                input.pointer.notify_scroll_continuous(GLib.get_monotonic_time(),
                    0, 10, Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
                await Scripting.sleep(16);
            }
            await Scripting.sleep(pause);
            input.pointer.notify_scroll_continuous(GLib.get_monotonic_time(),
                0, 0, Clutter.ScrollSource.FINGER,
                Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
        };
        const max = adjustment.upper - adjustment.page_size;
        await swipe(3, 0);
        await Scripting.sleep(30);
        const lifted = adjustment.value;
        check(lifted > 0 && lifted < max - 20,
            `the fingers scroll the grid, with room left to glide (${lifted.toFixed(1)} of ${max.toFixed(1)})`);
        await waitFor(() => adjustment.value > lifted + 20 || adjustment.value >= max - 0.5,
            'the grid to keep gliding after a flick');
        await Scripting.sleep(1200);
        const rest = adjustment.value;
        await Scripting.sleep(200);
        check(adjustment.value === rest && !adjustment.get_transition('value'),
            `then it slows to a stop (${lifted.toFixed(1)} → ${rest.toFixed(1)} of ${max.toFixed(1)})`);

        adjustment.value = 0;
        await swipe(2, 200);
        await Scripting.sleep(30);
        const slow = adjustment.value;
        await Scripting.sleep(300);
        check(adjustment.value === slow, `no glide after a pause before lifting (${slow.toFixed(1)})`);
        adjustment.value = 0;
    }
    spotlight._monitorRect = realMonitor;
    spotlight._layout();
    await Scripting.sleep(100);
    const [bx] = spotlight._box.get_transformed_position();
    const [px] = panel.get_transformed_position();
    check(Math.abs(bx + spotlight._box.width / 2 - (px + panel.width / 2)) < 2, 'both centered');
    await screenshot('apps-grid');

    // Backspace in the empty box goes back to Search; "v " and "a " switch.
    await input.tap(Clutter.KEY_BackSpace);
    check(spotlight.mode === 'search' && spotlight.isOpen, 'Backspace goes back to Search');
    check(!spotlight._appsPanel.visible && spotlight._entry.hint_text === 'Search' &&
        spotlight._modeIcon.icon_name === 'edit-find-symbolic',
    'Search has its search icon and no Apps panel');
    await input.type('v ');
    check(spotlight.mode === 'clipboard' && spotlight._text.text === '',
        `"v " switches to Clipboard (${spotlight.mode}, "${spotlight._text.text}")`);
    await input.tap(Clutter.KEY_BackSpace);
    check(spotlight.mode === 'search', 'and Backspace back');
    await input.type('a turtle spotlight');
    check(spotlight.mode === 'apps' && spotlight._text.text === 'turtle spotlight' &&
        names(spotlight).length === 2,
    `"a " switches to Apps, the rest searches there (${names(spotlight)})`);
    check(spotlight._selected === 0, 'searching the grid selects the best match');
    await screenshot('apps-grid-search');

    // Category filters: a click filters, another shows all again.
    const chips = spotlight._categoryButtons;
    check(chips.has('development') && chips.has('utilities'),
        `filters for the apps' categories (${[...chips.keys()]})`);
    // Whole names, in a row that scrolls rather than squeezing them.
    check([...chips.values()].every(chip =>
        !chip.child.clutter_text.get_layout().is_ellipsized() &&
        chip.width >= chip.get_preferred_width(-1)[1] - 1),
    'no filter name is cut short');
    const categoryRow = spotlight._categoryScroll.hadjustment;
    check(categoryRow.upper >= spotlight._categoryBox.get_preferred_width(-1)[1] - 1 &&
        categoryRow.upper > categoryRow.page_size,
    `the filter row is too long here, and scrolls (${categoryRow.upper} > ${categoryRow.page_size})`);
    categoryRow.value = 0;
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        ...center(spotlight._categoryScroll));
    await Scripting.sleep(60);
    input.pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
        Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
    await waitFor(() => categoryRow.value > 0, 'the mouse wheel to scroll the filters sideways');
    await screenshot('apps-categories-scrolled');
    categoryRow.value = 0;
    await input.click(...center(chips.get('development')));
    check(chips.get('development').checked &&
        names(spotlight).join() === `${OTHER_ID}.desktop`,
    `Developer Tools shows only the development app (${names(spotlight)})`);
    await screenshot('apps-category');
    check(spotlight.isOpen, 'a click on a filter keeps Spotlight open');
    await input.click(...center(chips.get('development')));
    check(!chips.get('development').checked && names(spotlight).length === 2,
        'another click shows all again');
    check(spotlight._selected === 0, 'the best match is still selected');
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

    // Commands (no quick toggles: Wi-Fi is the Settings page only).
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    for (const [query, id] of [['empty trash', 'turtle:empty-trash'],
        ['turtle settings', 'turtle:settings'], ['clear clipboard', 'turtle:clear-clipboard'],
        ['pause clip', 'turtle:pause-clipboard'], ['overview', 'turtle:overview']]) {
        await input.type(query); // eslint-disable-line no-await-in-loop
        check(ids(spotlight).includes(id), `"${query}" finds ${id} (${ids(spotlight)})`);
        await clear(spotlight); // eslint-disable-line no-await-in-loop
    }
    for (const query of ['dark style', 'wifi', 'bluetooth', 'night light']) {
        await input.type(query); // eslint-disable-line no-await-in-loop
        check(!ids(spotlight).some(id => id?.startsWith('toggle:')),
            `"${query}" finds no quick toggle (${ids(spotlight)})`);
        await clear(spotlight); // eslint-disable-line no-await-in-loop
    }

    // Search category toggles filter results live.
    await input.type('empty trash');
    check(ids(spotlight).includes('turtle:empty-trash'), 'empty trash shown by default');
    spotlight._settings.set_boolean('spotlight-search-shell-actions', false);
    await Scripting.sleep(100);
    check(!ids(spotlight).includes('turtle:empty-trash'),
        'spotlight-search-shell-actions off hides shell actions live');
    spotlight._settings.reset('spotlight-search-shell-actions');
    await Scripting.sleep(100);
    check(ids(spotlight).includes('turtle:empty-trash'),
        'spotlight-search-shell-actions back on restores shell actions live');
    await clear(spotlight);

    await input.type('turtle settings');
    check(ids(spotlight).includes('turtle:settings'), 'turtle settings shown by default');
    spotlight._settings.set_boolean('spotlight-search-settings', false);
    await Scripting.sleep(100);
    check(!ids(spotlight).includes('turtle:settings'),
        'spotlight-search-settings off hides settings results live');
    spotlight._settings.reset('spotlight-search-settings');
    await Scripting.sleep(100);
    check(ids(spotlight).includes('turtle:settings'),
        'spotlight-search-settings back on restores settings results live');
    await clear(spotlight);

    // Descriptions are tooltips, on hover, which only highlights.
    await input.type('turtle spotlight');
    const appRow = spotlight._results.find(r => r.app?.get_id() === `${TEST_ID}.desktop`);
    check(appRow && appRow.tooltip === 'A test app for Spotlight' &&
        !findLabel(appRow, 'A test app for Spotlight'),
    'an app\'s description isn\'t in its row, but its tooltip');
    const selectedBefore = spotlight._selected;
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...center(appRow));
    await waitFor(() => appRow.has_style_pseudo_class('hover'), 'the hovered row to highlight');
    check(spotlight._selected === selectedBefore, 'hovering doesn\'t select');
    await waitFor(() => spotlight._tooltip.visible && spotlight._tooltip.opacity === 255,
        'the description to show as a tooltip');
    check(spotlight._tooltip.text === 'A test app for Spotlight', 'with the app\'s description');
    await screenshot('tooltip');
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), 5, 5);
    await waitFor(() => !spotlight._tooltip.visible, 'the tooltip to hide when the pointer leaves');
    await clear(spotlight);

    // The caret blinks.
    const alphas = new Set();
    for (let i = 0; i < 30; i++) {
        alphas.add(spotlight._text.cursor_color.alpha > 0);
        await Scripting.sleep(50); // eslint-disable-line no-await-in-loop
    }
    check(alphas.size === 2, 'the caret blinks');

    // Sizes: ~5.5 results in the list, ~7.5 rows in the grid, all on the
    // monitor, the box higher up on short monitors.
    checkLayout(spotlight);
    const actions = Main.spotlight._items.all().filter(i => i.id.startsWith('system:'));
    console.log(`spotlight test: system commands here: ${actions.map(i => i.id)}`);
    if (actions.length > 0) {
        spotlight._settings.set_boolean('spotlight-search-system-actions', false);
        check(!Main.spotlight._items.all().some(i => i.id.startsWith('system:')),
            'spotlight-search-system-actions off hides system actions');
        spotlight._settings.reset('spotlight-search-system-actions');
        check(Main.spotlight._items.all().some(i => i.id.startsWith('system:')),
            'spotlight-search-system-actions back on restores system actions');
    }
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

// The apps in the Apps view's row of recent apps (none when it isn't shown).
function recentRow(spotlight) {
    const row = spotlight._grid.get_children()
        .find(c => c.has_style_class_name('turtle-spotlight-recents'));
    return row?.get_children().map(item => item.app.get_id()) ?? [];
}

// The Apps view's row of recent apps (recentApps.js): the latest launched
// first, kept when another app's window is brought back, saved to a file;
// an app shows there and in the grid; apps pinned to the dock only with
// spotlight-recent-dock-apps; none with spotlight-recent-apps off. Up and
// Down keep the column across it.
async function testRecents(spotlight, input) {
    const appSystem = Shell.AppSystem.get_default();
    const favorites = AppFavorites.getAppFavorites();
    const testId = `${TEST_ID}.desktop`;
    const otherId = `${OTHER_ID}.desktop`;
    for (const id of [testId, otherId]) {
        if (favorites.isFavorite(id))
            favorites.removeFavorite(id);
    }
    // Both stopped, then launched: Other, then Test.
    for (const name of [TEST_ID, OTHER_ID]) {
        for (const w of windowsOf(name))
            w.delete(global.display.get_current_time_roundtrip());
    }
    for (const id of [testId, otherId]) {
        await waitFor(() => appSystem.lookup_app(id).state === Shell.AppState.STOPPED, // eslint-disable-line no-await-in-loop
            `${id} to stop`, 10000);
    }
    for (const [name, id] of [[OTHER_ID, otherId], [TEST_ID, testId]]) {
        appSystem.lookup_app(id).activate();
        await waitFor(() => windowsOf(name).length === 1, `${id} to launch`, 15000); // eslint-disable-line no-await-in-loop
    }
    // Bringing Other's window back doesn't make it more recent.
    const otherWindow = windowsOf(OTHER_ID)[0];
    otherWindow.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => global.display.focus_window === otherWindow, 'Other\'s window to be focused');

    await openWith(input, spotlight, Clutter.KEY_a, 'apps');
    check(recentRow(spotlight).slice(0, 2).join() === `${testId},${otherId}`,
        `the recent apps, the latest launched first, not by focus (${recentRow(spotlight)})`);
    check(recentRow(spotlight).length <= 7, 'one row at most');
    const divider = spotlight._grid.get_child_at_index(1);
    check(divider?.has_style_class_name('turtle-spotlight-grid-divider') && divider.height > 0,
        'a line under them');
    const [first, length] = spotlight._gridRows[0];
    const gridApps = spotlight._results.slice(first + length).map(r => r.app.get_id());
    check(gridApps.includes(testId) && gridApps.includes(otherId) &&
        spotlight._results[0] !== spotlight._results[first + length + gridApps.indexOf(testId)],
    'a recent app is in the grid too');
    await screenshot('apps-recents');

    // Up/Down keep the column (Right selects the first app, then the second).
    await input.tap(Clutter.KEY_Right);
    await input.tap(Clutter.KEY_Right);
    check(spotlight._selected === 1, `Right selects the second recent app (${spotlight._selected})`);
    await input.tap(Clutter.KEY_Down);
    const below = spotlight._gridRows[1][0] + 1;
    check(spotlight._selected === below,
        `Down goes to the same column of the first grid row (${spotlight._selected}, ${below})`);
    await input.tap(Clutter.KEY_Up);
    check(spotlight._selected === 1, `and Up back (${spotlight._selected})`);

    // Searching or filtering hides them.
    await input.type('turtle');
    check(recentRow(spotlight).length === 0, 'no recent apps while searching');
    await clear(spotlight);
    check(recentRow(spotlight).length > 0, 'back when the search is cleared');

    // Pinned to the dock: left out, unless asked.
    favorites.addFavorite(testId);
    await waitFor(() => !recentRow(spotlight).includes(testId),
        'pinning an app to leave it out of the recent apps');
    check(recentRow(spotlight)[0] === otherId, `the next one moves up (${recentRow(spotlight)})`);
    spotlight._settings.set_boolean('spotlight-recent-dock-apps', true);
    await waitFor(() => recentRow(spotlight)[0] === testId,
        'spotlight-recent-dock-apps to show the pinned app again');
    spotlight._settings.reset('spotlight-recent-dock-apps');
    favorites.removeFavorite(testId);

    // Off.
    spotlight._settings.set_boolean('spotlight-recent-apps', false);
    await waitFor(() => recentRow(spotlight).length === 0 &&
        spotlight._results.length === spotlight._allApps.length,
    'spotlight-recent-apps off to remove the row');
    check(!spotlight._grid.get_children().some(c =>
        c.has_style_class_name('turtle-spotlight-grid-divider')), 'and its line');
    spotlight._settings.reset('spotlight-recent-apps');
    await waitFor(() => recentRow(spotlight)[0] === testId, 'the row to come back');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    // Saved for the next login.
    const path = GLib.build_filenamev([GLib.get_user_state_dir(), 'turtle-shell', 'recent-apps']);
    await waitFor(() => {
        try {
            const text = new TextDecoder().decode(GLib.file_get_contents(path)[1]);
            return text.startsWith(`${testId}\n${otherId}\n`);
        } catch {
            return false;
        }
    }, 'the recent apps to be saved', 5000);
    check(true, 'the recent apps are saved');

    for (const name of [TEST_ID, OTHER_ID]) {
        for (const w of windowsOf(name))
            w.delete(global.display.get_current_time_roundtrip());
    }
    await Scripting.sleep(300);
}

// The label with that text inside an actor, if any.
function findLabel(actor, text) {
    if (actor instanceof St.Label && actor.text === text)
        return actor;
    for (const child of actor.get_children()) {
        const found = findLabel(child, text);
        if (found)
            return found;
    }
    return null;
}

// Whether Spotlight's boxes end on its monitor.
function allOnScreen(spotlight) {
    const monitor = spotlight._monitorRect;
    return [spotlight._box, spotlight._appsPanel].every(box => {
        if (!box.visible)
            return true;
        const [, y] = box.get_transformed_position();
        return y + box.height <= monitor.y + monitor.height;
    });
}

const maxHeight = actor => Number(/max-height: (\d+)px/.exec(actor.style)?.[1]);

// _layout() for monitors of several heights (logical px: 1920x1080 at
// 200%, 150%, 125%, 100%, and 2560x1440 at 100%).
function checkLayout(spotlight) {
    const real = spotlight._monitorRect;
    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
    const m = spotlight._measure();
    const frameTop = spotlight._frame.get_theme_node().get_padding(St.Side.TOP);
    const tops = [];
    for (const height of [540, 720, 864, 1080, 1440]) {
        spotlight._monitorRect = {x: real.x, y: real.y, width: real.width, height};
        for (const mode of ['search', 'apps']) {
            spotlight._mode = mode;
            spotlight._layout();
            const top = spotlight._frame.y + frameTop - real.y;
            const list = maxHeight(spotlight._scroll) * scaleFactor;
            const grid = maxHeight(spotlight._gridScroll) * scaleFactor;
            const gridBottom = top + m.header + m.spacing + m.panel + grid;
            const listBottom = top + m.header + m.list + list;
            check(gridBottom <= height && listBottom <= height,
                `${height}px ${mode}: ends on the monitor (grid ${gridBottom}, list ${listBottom})`);
            if (mode === 'search')
                tops.push(top);
            if (height >= 1080) {
                check(Math.abs(list - 5.5 * m.listRow) <= scaleFactor,
                    `${height}px: the list fits 5.5 results (${list} / ${m.listRow})`);
            }
            if (height === 1440) {
                check(Math.abs(grid - 7.5 * m.gridRow) <= scaleFactor,
                    `${height}px: the grid stops at 7.5 rows (${grid} / ${m.gridRow})`);
            }
            if (height >= 864) {
                check(grid >= 5.5 * m.gridRow - m.gridSpacing - scaleFactor,
                    `${height}px: 5.5 rows of apps fit (${grid} / ${m.gridRow})`);
            }
            check(top >= 44 * scaleFactor, `${height}px: below the top bar (${top})`);
        }
    }
    console.log(`spotlight test: box tops for 540/720/864/1080/1440: ${tops}`);
    check(tops[0] < tops[3] && tops[3] === Math.round(1080 * 0.2) &&
        tops.every((t, i) => i === 0 || t >= tops[i - 1]),
    `the box sits higher on shorter monitors (${tops})`);
    spotlight._monitorRect = real;
    spotlight._mode = 'search';
    spotlight._layout();
}

function readClipboard() {
    return new Promise(resolve => St.Clipboard.get_default().get_text(
        St.ClipboardType.CLIPBOARD, (_c, text) => resolve(text)));
}

// The calculator (spotlightCalc.js): its answers (copy: locale-free), then
// the answer row in Search, Enter, its menu and the on/off setting.
async function testCalculator(spotlight, input) {
    const answers = [
        ['1+3', '4'], ['sqrt(2', '1.414213562'], ['2^10', '1024'], ['5!', '120'],
        ['0.1+0.2', '0.3'], ['0.1+0.2-0.3', '0'], ['1e-20+1e-20', '2e-20'], ['15% of 80', '12'], ['80 + 15%', '92'], ['3x4', '12'],
        ['2pi', '6.283185307'], ['-2^2', '-4'], ['sin(90)', '1'], ['cos(180)', '-1'],
        ['sin(90) in rad', '0.8939966636'], ['sin(0.25) in tau', '1'], ['asin(1)', '90'],
        ['300F to C', '148.889'], ['300f', '148.889'], ['5 km', '3.10686'],
        ['5 kg in lb', '11.0231'], ['2h to min', '120'], ['2 in in cm', '5.08'],
        ['90 deg to rad', '1.5708'], ['37c', '98.6'], ['2^100', '1.2676506e30'],
        // not calculations
        ['2048', null], ['e', null], ['pi', null], ['-5', null], ['100%', null],
        ['1/0', null], ['tan(90)', null], ['1+', null], ['sqrt(', null], ['firefox', null],
        ['log out', null], ['1password', null], ['7 days to die', null], ['3d', null],
        ['5 km to banana', null], ['2 m to kg', null], ['20 usd to eur', null],
    ];
    const wrong = answers.filter(([q, want]) => (Calc.evaluate(q)?.copy ?? null) !== want)
        .map(([q, want]) => `${q}: ${Calc.evaluate(q)?.copy ?? null} (want ${want})`);
    check(wrong.length === 0, `the calculator's answers (${wrong.join('; ') || 'all right'})`);

    const calcRow = () => spotlight._results[0]?.calc ? spotlight._results[0] : null;
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('1+3');
    let row = calcRow();
    check(row && row.calc.text === '4' && row.calc.expression === '1 + 3' &&
        spotlight._selected === 0, `"1+3" answers 4, first and selected (${row?.calc.text})`);
    check(row.has_style_class_name('turtle-spotlight-calc'), 'the answer row has its style');
    await screenshot('calc');
    await input.tap(Clutter.KEY_Return);
    await waitClosed(spotlight, 'Enter on the answer to close Spotlight');
    check(await readClipboard() === '4', 'Enter copies the answer');

    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('300F to C');
    row = calcRow();
    check(row?.calc.text === '148.889 °C' && row.calc.expression === '300 °F → °C',
        `"300F to C" converts (${row?.calc.text}, ${row?.calc.expression})`);
    await screenshot('calc-convert');
    await clear(spotlight);
    await input.type('sin(90) in rad');
    row = calcRow();
    check(row?.calc.copy === '0.8939966636' && row.calc.expression.endsWith('radians'),
        `"in rad" reads the angle in radians (${row?.calc.text}, ${row?.calc.expression})`);
    await clear(spotlight);
    await input.type('2048');
    check(!calcRow(), 'a lone number gives no answer');

    // Its menu: Copy Equation.
    await clear(spotlight);
    await input.type('2+2');
    row = calcRow();
    check(row, 'an answer for "2+2"');
    await input.tap(Clutter.KEY_Menu);
    await waitFor(() => row.menu?.isOpen, 'the Menu key to open the answer\'s menu');
    await screenshot('calc-menu');
    const labels = row.menu._getMenuItems().map(i => i.label?.text).filter(Boolean);
    check(labels[0] === 'Copy Result' && labels[1] === 'Copy Equation',
        `the menu copies the result or the equation (${labels})`);
    await clickMenuItem(input, row.menu, 'Copy Equation');
    await waitClosed(spotlight, 'Copy Equation to close Spotlight');
    check(await readClipboard() === '2 + 2 = 4', 'Copy Equation copies "2 + 2 = 4"');

    // Off in Settings: no answers.
    spotlight._settings.set_boolean('spotlight-calculator', false);
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('1+3');
    check(!calcRow(), 'with the calculator off, "1+3" gives no answer');
    spotlight._settings.reset('spotlight-calculator');
    await Scripting.sleep(100);
    check(calcRow()?.calc.text === '4', 'turned back on, the answer shows again');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    // (off the list again, for the next tests)
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(), 40, global.stage.height - 40);
    await Scripting.sleep(100);
}

async function clickMenuItem(input, menu, label) {
    await Scripting.sleep(300); // (opened, not sliding in anymore)
    const item = menu._getMenuItems().find(i => i.label?.text === label);
    check(item, `the menu has ${label} (${menu._getMenuItems().map(i => i.label?.text)})`);
    await input.click(...center(item));
}

// The clipboard history: recording, the view, pinning, deleting, choosing,
// the limit, pausing, secrets, saving.
// A copied image: "PNG image", its size, a thumbnail, and (pinned) saved as
// copied. St frees the bytes it hands over once its callback returns: the
// history keeps a copy (else the shell wrote, and showed, freed memory).
async function testClipboardImage(spotlight, input, history, clipboard) {
    const settings = history.settings;
    settings.set_boolean('save-images', true);
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 30, 20);
    pixbuf.fill(0x3366ccff);
    const [, png] = pixbuf.save_to_bufferv('png', [], []);
    clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(png));
    await waitFor(() => history._items[0]?.isImage, 'the copied image to be recorded');
    const image = history._items[0];
    System.gc();
    check(image.width === 30 && image.height === 20 && image.size === png.length,
        `its size is read from the PNG (${image.width}×${image.height}, ${image.size} bytes)`);

    await openWith(input, spotlight, Clutter.KEY_v, 'clipboard');
    const row = spotlight._results.find(r => r.item === image);
    check(row && findLabel(row, 'PNG image') && findLabel(row, '30 × 20 · 1 KB'),
        'the row says "PNG image", "30 × 20 · 1 KB"');
    await waitFor(() => row.iconActor.content, 'the thumbnail to load');
    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
    const [, w, h] = row.iconActor.content.get_preferred_size();
    check(w === 48 * scaleFactor && h === 32 * scaleFactor,
        `the thumbnail fits the image's box, keeping its shape (${w}×${h})`);
    await screenshot('clipboard-image');
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    // Pinned, it is saved: the very bytes copied.
    history.setPinned(image, true);
    const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(),
        'turtle-shell', 'clipboard', image.hash]));
    const savedHash = () => {
        try {
            const [, contents] = file.load_contents(null);
            return GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, contents);
        } catch {
            return null;
        }
    };
    await waitFor(() => savedHash() === image.hash, 'the pinned image to be saved as copied', 3000);
    check(true, 'the saved image is the copied one');
    history.remove(image);
    settings.reset('save-images');
}

// The memory cap: unpinned images kept in memory (persist off) past
// max-memory drop, the oldest first, before any text; pinned ones stay.
async function testClipboardMemory(history) {
    const settings = history.settings;
    const MB = 1 << 20;
    const image = n => {
        const data = new Uint8Array(4 * MB);
        data[0] = n; // (a different hash each)
        history._addImage('image/png', new GLib.Bytes(data));
        return history._items[0];
    };
    const labels = () => history.items.map(i => i.text || `image ${i.id}`);
    const pinned = image(1);
    history.setPinned(pinned, true);
    const oldest = image(2);
    history._addText('turtle clip memory');
    const older = image(3);
    const newer = image(4);
    check([pinned, oldest, older, newer].every(i => history._items.includes(i)),
        `under the default 100 MB, all images stay (${labels()})`);

    // Lowered to 10 MB: 12 MB of unpinned images, so the oldest goes.
    settings.set_int('max-memory', 10);
    await Scripting.sleep(100);
    let kept = history.items;
    check(!kept.includes(oldest) && kept.includes(older) && kept.includes(newer) &&
        kept.includes(pinned) && kept.some(i => i.text === 'turtle clip memory'),
    `past max-memory, the oldest unpinned image goes first; text and pinned stay (${labels()})`);

    // A new copy past the cap pushes out the next oldest image.
    const newest = image(5);
    kept = history.items;
    check(!kept.includes(older) && kept.includes(newer) && kept.includes(newest) &&
        kept.some(i => i.text === 'turtle clip memory'),
    `a new image past max-memory drops the oldest image, not text (${labels()})`);
    settings.reset('max-memory');
    for (const item of [pinned, newer, newest])
        history.remove(item);
}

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

    // Opening, the box slides down and the list grows out (sampled each
    // frame of the opening).
    const grown = [];
    const progressId = spotlight._progress.connect('notify::value', () => {
        if (spotlight._reveal?.scroll === spotlight._scroll) {
            grown.push({height: spotlight._scroll.natural_height, full: spotlight._reveal.height,
                translation: spotlight._frame.translation_y});
        }
    });
    await openWith(input, spotlight, Clutter.KEY_v, 'clipboard');
    spotlight._progress.disconnect(progressId);
    check(grown.some(g => g.height > 0 && g.height < g.full && g.translation < 0),
        `opening Clipboard slides the box down and grows the list (${
            grown.map(g => `${g.height}/${g.full}@${g.translation}`).join(' ')})`);
    check(!spotlight._scroll.natural_height_set && spotlight._frame.translation_y === 0,
        'open, the list has its own height and the box is in place');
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

    // Enter makes the selected item the clipboard's content: still the one
    // selected before the others moved and went.
    check(spotlight._selected === 1, 'the selection stays on its item');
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

    // When an app quits, mutter takes over what it copied: not a new copy
    // (it could be that secret, or have been copied while paused).
    const selection = global.display.get_selection();
    const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
    const quitting = Meta.SelectionSourceMemory.new('text/plain;charset=utf-8',
        new TextEncoder().encode('turtle clip of an app that quit'));
    settings.set_boolean('paused', true);
    selection.set_owner(CLIPBOARD, quitting);
    await Scripting.sleep(300);
    settings.set_boolean('paused', false);
    selection.unset_owner(CLIPBOARD, quitting);
    await Scripting.sleep(400);
    check(await readClipboard() === 'turtle clip of an app that quit', 'the clipboard outlives the app');
    check(!history.items.some(i => i.text.endsWith('quit')), 'and isn\'t recorded then');
    clipboard.set_text(St.ClipboardType.CLIPBOARD, 'turtle clip after');
    await waitFor(() => history.items.some(i => i.text === 'turtle clip after'), 'the next copy to be recorded');
    history.remove(history.items.find(i => i.text === 'turtle clip after'));

    // Unpinning never deletes: it counts as the newest.
    settings.set_int('max-items', 2);
    const pinnedItem = history.items[0];
    history.setPinned(pinnedItem, false);
    check(history.items[0] === pinnedItem, 'an unpinned item stays, as the newest');
    history.setPinned(pinnedItem, true);
    settings.reset('max-items');

    // The selection stays on its item when a new copy arrives.
    await openWith(input, spotlight, Clutter.KEY_v, 'clipboard');
    await input.tap(Clutter.KEY_Down);
    const chosen = spotlight._results[spotlight._selected].item;
    clipboard.set_text(St.ClipboardType.CLIPBOARD, 'turtle clip\rmeanwhile\u2029more');
    await waitFor(() => texts(spotlight).some(t => t?.startsWith('turtle clip\r') || t === 'turtle clip'), 'the new copy to show');
    await Scripting.sleep(100);
    check(spotlight._results[spotlight._selected].item === chosen, 'a new copy doesn\'t move the selection');
    check(new Set(spotlight._results.map(r => r.height)).size <= 2, 'rows of one line each');
    history.remove(history.items.find(i => i.text.includes('meanwhile')));
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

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

    await testClipboardImage(spotlight, input, history, clipboard);
    await testClipboardMemory(history);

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

    // A history that can't be read is kept aside, with its images.
    const {ClipboardHistory} = await import('resource:///org/gnome/shell/ui/turtle/clipboardHistory.js');
    await Scripting.sleep(700);
    const [kept, unused] = ['a', 'b'].map(c => index.get_parent().get_child(c.repeat(64)));
    [kept, unused].forEach(f => GLib.file_set_contents(f.get_path(), 'x'));
    GLib.file_set_contents(index.get_path(), `[{"kind": "image", "pinned": true, "hash": "${kept.get_basename()}"`);
    new ClipboardHistory().destroy();
    const backup = Gio.File.new_for_path(`${index.get_path()}.bak`);
    check(backup.query_exists(null) && !index.query_exists(null), 'an unreadable history is kept aside');
    await copy('turtle clip eight');
    await waitFor(() => !unused.query_exists(null), 'the next save to remove an unused image', 3000);
    check(kept.query_exists(null), 'but not the images of the one kept aside');
    [kept, backup].forEach(f => f.delete(null));
    history.items.forEach(item => history.remove(item));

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

// Right click on an app (list and grid): Pin to Dock / Unpin from Dock, Set
// Shortcut…, Show Desktop File; recording a shortcut (shortcuts.js), which
// then opens the app; a conflict; removing it; a command's shortcut.
async function testMenus(spotlight, input) {
    const now = () => GLib.get_monotonic_time();
    const rightClick = async actor => {
        input.pointer.notify_absolute_motion(now(), ...center(actor));
        await Scripting.sleep(80);
        input.pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(40);
        input.pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await waitFor(() => actor.menu?.isOpen, 'a right click to open the menu');
    };
    const labels = menu => menu._getMenuItems().map(i => i.label?.text).filter(t => t);
    const favorites = AppFavorites.getAppFavorites();
    // An app's shortcut is its Open launcher (launchers.js).
    const launchers = Main.launchers;
    const shortcuts = {
        get: appId => launchers.getAccel(appId, 'open'),
        set: (appId, accel) => launchers.set(appId, 'open', accel),
    };
    const id = `${TEST_ID}.desktop`;
    const otherId = `${OTHER_ID}.desktop`;
    if (favorites.isFavorite(id))
        favorites.removeFavorite(id);
    shortcuts.set(id, null);
    shortcuts.set(otherId, null);
    launchers.set(otherId, 'new-window', null);
    await Scripting.sleep(200);
    const row = () => spotlight._results.find(r => r.app?.get_id() === id);

    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    // An open menu stays put (no jumping to the next result the pointer
    // passes, as the top bar's menus do), and its result stays highlighted.
    await input.type('turtle spotlight');
    const otherRow = () => spotlight._results.find(r => r.app?.get_id() === otherId);
    await waitFor(() => row() && otherRow(), 'both test apps to be found');
    await rightClick(row());
    // (its left end: the menu opens over the middle)
    const [ox, oy] = otherRow().get_transformed_position();
    input.pointer.notify_absolute_motion(now(), ox + 20, oy + otherRow().height / 2);
    await Scripting.sleep(300);
    check(!row().menu.actor.contains(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ox + 20, oy + otherRow().height / 2)),
        'the pointer is on the other result, not the menu');
    check(row().menu.isOpen && !otherRow().menu.isOpen,
        'the menu stays on its result when the pointer moves to another');
    check(row().has_style_pseudo_class('hover') && !otherRow().has_style_pseudo_class('hover'),
        'its result keeps the hover background, the other doesn\'t take it');
    await screenshot('menu-stays');
    await input.tap(Clutter.KEY_Escape);
    await waitFor(() => !row().menu.isOpen && spotlight.isOpen, 'Esc to close only the menu');
    check(!row().has_style_pseudo_class('hover'), 'the highlight goes with the menu');
    await input.type(' test');
    await rightClick(row());
    const menu = row().menu;
    check(['Pin to Dock', 'Set Shortcut…', 'Show Desktop File'].every(l => labels(menu).includes(l)),
        `the app menu (${labels(menu)})`);
    await screenshot('app-menu');
    await clickMenuItem(input, menu, 'Pin to Dock');
    await waitFor(() => favorites.isFavorite(id), 'Pin to Dock to pin the app');
    check(spotlight.isOpen, 'Spotlight stays open after pinning');
    await rightClick(row());
    check(labels(row().menu).includes('Unpin from Dock'), 'a pinned app\'s menu unpins it');
    await clickMenuItem(input, row().menu, 'Unpin from Dock');
    await waitFor(() => !favorites.isFavorite(id), 'Unpin from Dock to unpin the app');

    // Set Shortcut…: shell shortcuts are off while it records.
    await rightClick(row());
    await clickMenuItem(input, row().menu, 'Set Shortcut…');
    await waitFor(() => spotlight.capturing, 'Set Shortcut… to record a shortcut');
    check(Main.actionMode === Shell.ActionMode.NONE, 'no shell shortcuts while recording');
    check(spotlight._capturePanel.visible && !spotlight._scroll.visible, 'the recorder replaces the results');
    await screenshot('recording');
    await input.tap(Clutter.KEY_j);
    check(spotlight.capturing && spotlight._captureHint.text.includes('Ctrl'),
        `a key without Ctrl, Alt or Super isn't a shortcut (${spotlight._captureHint.text})`);
    await input.tap(Clutter.KEY_space, [Clutter.KEY_Super_L]);
    check(spotlight.capturing && spotlight._captureHint.text.includes('Spotlight'),
        `Super+Space is Spotlight's: named as a conflict (${spotlight._captureHint.text})`);
    await input.tap(Clutter.KEY_grave, [Clutter.KEY_Super_L]);
    check(spotlight.capturing && spotlight._captureHint.text.startsWith('Already used'),
        `the key above Tab with Super is taken too (${spotlight._captureHint.text})`);
    check(Shortcuts.acceleratorFor(Clutter.KEY_ISO_Left_Tab, Clutter.ModifierType.SHIFT_MASK) === '<Shift>Tab' &&
        Shortcuts.isValidShortcut(0x1008FF14, 0) && !Shortcuts.isValidShortcut(Clutter.KEY_j, 0),
    'Shift+Tab and media keys make shortcuts that work');
    await input.tap(Clutter.KEY_j, [Clutter.KEY_Super_L, Clutter.KEY_Shift_L]);
    await waitFor(() => !spotlight.capturing, 'a shortcut to be recorded');
    check(shortcuts.get(id) === '<Super><Shift>j', `the app's shortcut is Super+Shift+J (${shortcuts.get(id)})`);
    check(Main.actionMode === Shell.ActionMode.POPUP && spotlight.isOpen, 'back to the results');
    await waitFor(() => row()?.shortcut?.text === 'Super+Shift+J', 'the row to show its shortcut');
    await screenshot('app-shortcut');

    // A conflict: another app takes it, on Enter.
    await clear(spotlight);
    await input.type('turtle spotlight other');
    const other = spotlight._results.find(r => r.app?.get_id() === otherId);
    await rightClick(other);
    await clickMenuItem(input, other.menu, 'Set Shortcut…');
    await waitFor(() => spotlight.capturing, 'Set Shortcut… for the other app');
    await input.tap(Clutter.KEY_j, [Clutter.KEY_Super_L, Clutter.KEY_Shift_L]);
    check(spotlight.capturing && spotlight._captureHint.text.includes('Turtle Spotlight Test'),
        `a shortcut in use names its owner (${spotlight._captureHint.text})`);
    await screenshot('conflict');
    await input.tap(Clutter.KEY_Return);
    await waitFor(() => !spotlight.capturing, 'Enter to replace it');
    check(shortcuts.get(otherId) === '<Super><Shift>j' && !shortcuts.get(id),
        `Enter moves the shortcut over (${shortcuts.get(otherId)}, ${shortcuts.get(id)})`);
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');

    // The shortcut opens the app.
    const before = windowsOf(OTHER_ID).length;
    await input.tap(Clutter.KEY_j, [Clutter.KEY_Super_L, Clutter.KEY_Shift_L]);
    await waitFor(() => windowsOf(OTHER_ID).length > before, 'the shortcut to open the app', 15000);
    check(true, 'the app shortcut opens the app');
    await waitFor(() => windowsOf(OTHER_ID).includes(global.display.focus_window),
        'the opened app to be focused');
    check(true, 'and focuses it');

    // Backspace removes it.
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('turtle spotlight other');
    const again = spotlight._results.find(r => r.app?.get_id() === otherId);
    await rightClick(again);
    check(labels(again.menu).includes('Change Shortcut…') && labels(again.menu).includes('Remove Shortcut'),
        `with a shortcut: Change Shortcut… and Remove Shortcut (${labels(again.menu)})`);
    await clickMenuItem(input, again.menu, 'Change Shortcut…');
    await waitFor(() => spotlight.capturing, 'Change Shortcut… to record');
    await input.tap(Clutter.KEY_BackSpace);
    await waitFor(() => !spotlight.capturing, 'Backspace to end recording');
    check(!shortcuts.get(otherId), 'Backspace removes the shortcut');
    check(!launchers.find(otherId, 'open'), 'and its launcher (not a default one)');

    // With an Open and a New Window launcher, the row shows the Open one;
    // with only New Window, that one.
    const rowShortcut = () => spotlight._results.find(r => r.app?.get_id() === otherId)?.shortcut?.text;
    launchers.set(otherId, 'new-window', '<Super><Shift>k');
    launchers.set(otherId, 'open', '<Super><Shift>j');
    await waitFor(() => rowShortcut() === 'Super+Shift+J', 'the row to show the Open launcher\'s shortcut');
    check(launchers.find(otherId, 'open') && launchers.find(otherId, 'new-window'),
        'an app has both an Open and a New Window launcher');
    launchers.set(otherId, 'open', null);
    await waitFor(() => rowShortcut() === 'Super+Shift+K', 'the row to show the New Window one');
    check(true, 'with only a New Window launcher, the row shows it');
    launchers.set(otherId, 'new-window', null);
    await waitFor(() => !rowShortcut(), 'the row to show none');

    // In the grid too.
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    await openWith(input, spotlight, Clutter.KEY_a, 'apps');
    await input.type('turtle spotlight test');
    const gridItem = spotlight._results.find(r => r.app?.get_id() === id);
    await rightClick(gridItem);
    check(labels(gridItem.menu).includes('Set Shortcut…'), 'a grid app has the menu too');
    await screenshot('grid-menu');
    gridItem.menu.close();
    await Scripting.sleep(300);

    // A command with a shortcut (Show Overview, a shell keybinding).
    await input.tap(Clutter.KEY_Escape);
    await waitClosed(spotlight, 'Spotlight to close');
    await openWith(input, spotlight, Clutter.KEY_space, 'search');
    await input.type('show overview');
    const command = spotlight._results.find(r => r.item?.id === 'turtle:overview');
    check(command?.item.binding.available, 'Show Overview has a shortcut to set');
    const saved = command.item.binding.get();
    await rightClick(command);
    await clickMenuItem(input, command.menu, saved ? 'Change Shortcut…' : 'Set Shortcut…');
    await waitFor(() => spotlight.capturing, 'Set Shortcut… for Show Overview');
    await screenshot('command-recording');
    // (the layout makes Ctrl+Alt+F9 a console switch; it's F9, mutter's
    // switch-to-session-9)
    await input.tap(Clutter.KEY_F9, [Clutter.KEY_Control_L, Clutter.KEY_Alt_L]);
    check(spotlight.capturing && spotlight._captureKeys.text === 'Ctrl+Alt+F9' &&
        spotlight._captureHint.text.startsWith('Already used by'),
    `Ctrl+Alt+F9 is recorded as F9, and is in use (${spotlight._captureKeys.text}: ${spotlight._captureHint.text})`);
    await input.tap(Clutter.KEY_o, [Clutter.KEY_Super_L, Clutter.KEY_Alt_L]);
    await waitFor(() => !spotlight.capturing, 'Show Overview\'s shortcut to be recorded');
    check(command.item.binding.get() === '<Super><Alt>o',
        `Show Overview's shortcut is set in its own key (${command.item.binding.get()})`);
    command.item.binding.set(saved);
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
    writeFillers();
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(`${TEST_ID}.desktop`) &&
        appSystem.lookup_app(`${OTHER_ID}.desktop`) &&
        appSystem.lookup_app('org.turtle.Filler39.desktop'), 'the test apps to be installed', 15000);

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

    // The pointer doesn't select (it only highlights, :hover): not when
    // results appear under a resting pointer, not when it moves over them.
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
    check(spotlight._results.every((r, i) => i === 0 || !r.has_style_pseudo_class('selected')),
        'the result under the pointer is at most highlighted (hover), not selected');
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

    await testRecents(spotlight, input);
    await testViews(spotlight, input);
    await testCalculator(spotlight, input);
    await testClipboard(spotlight, input);
    await testDrags(spotlight, input);
    await testMenus(spotlight, input);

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
    check(mid.translation < 0, `and slides down with it (translation ${mid.translation})`);
    check(mid.grid !== null && mid.grid > 0 && mid.grid < mid.gridFull,
        `and the grid grows out with it (${mid.grid} of ${mid.gridFull}px)`);
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255, 'a swipe down to open Spotlight');
    await Scripting.sleep(100);
    check(spotlight._frame.translation_y === 0 && spotlight._reveal === null &&
        !spotlight._gridScroll.natural_height_set &&
        spotlight._gridScroll.height === mid.gridFull,
    `open, it is in place and the grid at its own height (translation ${spotlight._frame.translation_y}, ` +
        `grid ${spotlight._gridScroll.height} of ${mid.gridFull}px, fixed ${spotlight._gridScroll.natural_height_set})`);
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
    check(up.translation < 0 && up.grid !== null && up.grid < up.gridFull,
        `slides up and the grid shrinks with it (translation ${up.translation}, grid ${up.grid} of ${up.gridFull}px)`);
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

    // Open on one monitor, a swipe down on the other moves it there (in
    // the swipe view, Apps): it fades out, then follows the fingers there.
    await input.type('term');
    await Scripting.sleep(200);
    {
        const gesture = spotlight._swipeTracker._touchpadGesture;
        const [x, y] = global.get_pointer();
        let time = Math.round(GLib.get_monotonic_time() / 1000);
        const down = async n => {
            for (let i = 0; i < n; i++) {
                time += 16;
                gesture.emit('update', time, -20, 400);
                await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
            }
        };
        gesture.emit('begin', time, x, y);
        await down(3);
        check(spotlight._move?.state === 'fading' && onMonitor(monitors[primary]),
            `going down, it first fades out where it is (${spotlight._move?.state})`);
        await Scripting.sleep(400);
        const first = spotlight._frame.opacity;
        check(spotlight._move?.state === 'moved' && onMonitor(other) && first > 0 && first < 255,
            `then shows on the other monitor, where the fingers are (${spotlight._move?.state}, ${first})`);
        await down(5);
        const later = spotlight._frame.opacity;
        check(later > first && later < 255 && spotlight._frame.translation_y < 0,
            `and follows them there (${first} → ${later})`);
        time += 16;
        gesture.emit('end', time, 400);
    }
    await waitFor(() => spotlight.isOpen && spotlight._frame.opacity === 255 &&
        spotlight._move === null && onMonitor(other), 'a swipe down on the other monitor to move Spotlight');
    check(spotlight.mode === 'apps' && spotlight._entry.text === '' &&
        global.stage.get_grab_actor() === spotlight,
    `it moved to the other monitor in the Apps view, emptied, still grabbing (${spotlight.mode}, ` +
        `"${spotlight._entry.text}")`);
    await screenshot('swiped-to-other-monitor');

    // A swipe down on its own monitor changes nothing; a swipe up on the
    // other one still closes it.
    await swipe(-30, false, spotlight._swipeTracker);
    await Scripting.sleep(500);
    check(spotlight.isOpen && spotlight._frame.opacity === 255 && onMonitor(other),
        'a swipe down on its own monitor leaves it open there');
    input.pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitors[primary].x + monitors[primary].width / 2,
        monitors[primary].y + monitors[primary].height / 2);
    await Scripting.sleep(300);
    await swipe(30, false, spotlight._swipeTracker);
    await waitClosed(spotlight, 'a swipe up on the other monitor to close Spotlight');
    check(Main.actionMode === Shell.ActionMode.NORMAL, 'a swipe up on another monitor closes it');

    for (const w of [...windowsOf(TEST_ID), ...windowsOf(OTHER_ID)])
        w.delete(global.display.get_current_time_roundtrip());
    await Scripting.sleep(500);
    console.log('spotlight test: all checks passed');
}
