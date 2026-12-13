// turtle-shell: checks the turtle panel layout headless, with two monitors
// and a real GTK4 client window: the clock on the left, the primary
// monitor's workspace indicator in the center (dots that come and go slide
// over while it resizes, staying centered; the dot of a removed workspace
// goes where it is), no Activities button, and
// notification banners that slide in from the left edge. Then the look
// (panelLook.js): clear with shadowed text, solid black behind maximized or
// screen-filling tiled windows, and slid away for fullscreen windows, coming
// back 1:1 with the overview swipe. Last, the black, the slide and the
// dock follow workspace switches (swipes, cancelled swipes, animations a
// swipe takes over) and the overview 1:1 (switchProgress.js). Run with
// TURTLE_PANEL=1 and TURTLE_PER_MONITOR_WORKSPACES=1 (tests/meson.build).
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {
    actorCenter as center,
    actorRect as rect,
    createTestHelpers,
    trackUnredirect,
} from './turtleHelpers.js';

export var METRICS = {};

const APP_ID = 'org.turtle.PanelTest';
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '${APP_ID}'});
app.connect('activate', () => {
    new Gtk.ApplicationWindow({application: app, title: 'PanelTest',
        default_width: 500, default_height: 360}).present();
});
app.run([]);
`;

const display = global.display;
let vws, panel, input, keyboard;

const {check, waitFor, settle, screenshot} = createTestHelpers('panel test', {
    shotPrefix: 'panel',
    pollMs: 10,
});

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async move(x, y, delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(delay);
    }

    async click([x, y]) {
        await this.move(x, y, 250);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.PRESSED);
        await Scripting.sleep(100);
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            Clutter.ButtonState.RELEASED);
        await Scripting.sleep(200);
    }

    async scroll(direction) {
        this.pointer.notify_discrete_scroll(GLib.get_monotonic_time(), direction,
            Clutter.ScrollSource.WHEEL);
        await Scripting.sleep(100);
    }
}

async function key(keyval) {
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
    await Scripting.sleep(30);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    await Scripting.sleep(100);
}

function waitOverview(signal) {
    return new Promise(resolve => {
        const id = Main.overview.connect(signal, () => {
            Main.overview.disconnect(id);
            resolve();
        });
    });
}

async function hideOverview() {
    if (Main.overview.visible) {
        const hidden = waitOverview('hidden');
        Main.overview.hide();
        await hidden;
    }
    await settle();
}

// The fill of a panel button's (or its highlighted child's) hover pill.
function hoverFill(button, child = button, pseudo = ['hover']) {
    pseudo.forEach(c => button.add_style_pseudo_class(c));
    const shadow = child.get_theme_node().get_box_shadow();
    pseudo.forEach(c => button.remove_style_pseudo_class(c));
    return shadow?.inset ? shadow.color : null;
}

// Hovered, and hovered while checked (an open menu, the workspace indicator
// in the overview): black on the clear bar, lighter on the black one.
function checkHover(solid) {
    const {quickSettings, dateMenu, workspaceIndicator} = panel.statusArea;
    const checkedHover = ['checked', 'hover'];
    for (const [what, fill] of [
        ['quick settings', hoverFill(quickSettings)],
        ['the clock', hoverFill(dateMenu, dateMenu._clockDisplay)],
        ['the checked workspace indicator', hoverFill(workspaceIndicator, workspaceIndicator, checkedHover)],
        ['the checked clock', hoverFill(dateMenu, dateMenu._clockDisplay, checkedHover)],
    ]) {
        const ok = solid
            ? fill && fill.red === 255 && fill.alpha > 0 && fill.alpha < 255
            : fill && fill.red === 0 && fill.green === 0 && fill.blue === 0 && fill.alpha === 255;
        check(ok, `${what} hovered on the ${solid ? 'black' : 'clear'} bar: ` +
            `${solid ? 'lighter' : 'solid black'} pill (${fill?.to_string()})`);
    }
}

function testLayout() {
    const {statusArea} = panel;
    check(!statusArea.activities, 'no Activities button');

    const dateMenu = statusArea.dateMenu;
    const indicator = statusArea.workspaceIndicator;
    check(panel._leftBox.contains(dateMenu.container), 'the clock is in the left box');
    check(panel._centerBox.contains(indicator.container),
        'the workspace indicator is in the center box');
    check(panel._rightBox.contains(statusArea.quickSettings.container),
        'quick settings stay on the right');

    const p = rect(panel);
    const clock = rect(dateMenu);
    check(clock.x - p.x < 20, `the clock starts at the left edge (x=${clock.x})`);
    check(!dateMenu._indicatorPad.visible, 'no centering pad before the clock');
    const time = rect(dateMenu._clockDisplay);
    check(time.x - p.x <= 1,
        `no padding outside the clock's highlight (x=${time.x - p.x})`);

    const [cx] = center(indicator);
    check(Math.abs(cx - (p.x + p.w / 2)) < 2,
        `the indicator is centered (${cx} of ${p.w})`);
}

function dotsOf(indicator) {
    const groups = indicator._workspaceIndicators._groups;
    return {groups, dots: groups[0]?.indicators._getActiveIndicators().length};
}

// Follows the indicator's width while dots come or go, and how far it gets
// off center.
function watchIndicator(indicator) {
    const p = Main.layoutManager.primaryMonitor;
    const watch = {widths: [indicator.width], maxStep: 0, offCenter: 0};
    const id = indicator.connect('notify::allocation', () => {
        const w = indicator.width;
        const last = watch.widths.at(-1);
        if (w !== last) {
            watch.maxStep = Math.max(watch.maxStep, Math.abs(w - last));
            watch.widths.push(w);
        }
        const [cx] = center(indicator);
        watch.offCenter = Math.max(watch.offCenter, Math.abs(cx - (p.x + p.width / 2)));
    });
    watch.stop = () => indicator.disconnect(id);
    return watch;
}

// A dot coming or going grows or shrinks (and the gap before it), so the
// indicator resizes in small steps instead of jumping, staying centered.
// Following a switch, the steps are as big as the switch's (maxPart).
function checkResize(watch, what, maxPart = 1 / 3) {
    watch.stop();
    const total = Math.abs(watch.widths.at(-1) - watch.widths[0]);
    check(total > 0 && watch.widths.length >= 5 && watch.maxStep <= Math.max(2, total * maxPart),
        `${what}: the indicator resizes smoothly (${watch.widths.join(' → ')})`);
    check(watch.offCenter < 2,
        `${what}: it stays centered (up to ${watch.offCenter.toFixed(1)} px off)`);
}

// At rest the dots keep the theme's spacing between them.
function checkDotSpacing(indicator) {
    const box = indicator._workspaceIndicators._groups[0].indicators;
    const spacing = box.get_theme_node().get_length('spacing');
    const dots = box.get_children();
    const gaps = dots.slice(1).map((dot, i) =>
        Math.round(dot.x + dot._dot.x - (dots[i].x + dots[i]._dot.x + dots[i]._dot.width)));
    check(spacing > 0 && gaps.every(g => g === spacing),
        `the dots keep the theme's ${spacing} px between them (${gaps.join(', ')})`);
}

async function testIndicator(window) {
    const indicator = panel.statusArea.workspaceIndicator;
    const primary = Main.layoutManager.primaryIndex;
    let {groups, dots} = dotsOf(indicator);
    check(groups.length === 1 && groups[0].monitor === primary,
        'one group of dots, for the primary monitor');
    check(dots === vws.getCount(primary),
        `a dot per workspace of the primary monitor (${dots})`);
    checkDotSpacing(indicator);

    // Clicks anywhere on it toggle the overview: near each end and the middle.
    const {x, y, w, h} = rect(indicator);
    for (const at of [[x + 3, y + h / 2], [x + w / 2, y + h / 2], [x + w - 3, y + 2]]) {
        const shown = waitOverview('shown');
        // eslint-disable-next-line no-await-in-loop
        await input.click(at);
        // eslint-disable-next-line no-await-in-loop
        await shown;
        check(Main.overview.visible && indicator.has_style_pseudo_class('checked'),
            `a click at ${Math.round(at[0] - x)},${Math.round(at[1] - y)} enters the overview`);
        // eslint-disable-next-line no-await-in-loop
        await settle();
        const hidden = waitOverview('hidden');
        // eslint-disable-next-line no-await-in-loop
        await input.click(at);
        // eslint-disable-next-line no-await-in-loop
        await hidden;
        check(!Main.overview.visible, 'a second click leaves it');
        // eslint-disable-next-line no-await-in-loop
        await settle();
    }

    // The keyboard: focus it (as Ctrl+Alt+Tab does) and press Return.
    indicator.grab_key_focus();
    const shown = waitOverview('shown');
    await key(Clutter.KEY_Return);
    await shown;
    check(Main.overview.visible, 'Return on the focused indicator enters the overview');
    await screenshot('overview');
    await hideOverview();

    // Scrolling switches the primary monitor only.
    const other = 1 - primary;
    const before = vws.getActive(other);
    await input.move(...center(indicator), 250);
    await input.scroll(Clutter.ScrollDirection.DOWN);
    await waitFor(() => vws.getActive(primary) === 1, 'scroll down switches');
    check(vws.getActive(other) === before, 'scrolling leaves the other monitor alone');
    await settle();
    ({dots} = dotsOf(indicator));
    check(dots === vws.getCount(primary), `the dots follow (${dots})`);
    const {adjustment} = indicator._workspaceIndicators._groups[0];
    await waitFor(() => Math.abs(adjustment.value - 1) < 0.01, 'the active dot moves');
    await screenshot('scrolled');

    await Scripting.sleep(300); // the scroll rate limit
    await input.scroll(Clutter.ScrollDirection.UP);
    await waitFor(() => vws.getActive(primary) === 0, 'scroll up switches back');
    check(true, 'scroll up switches back');
    await settle();

    // The window moved to the trailing workspace makes a new one there: a
    // dot comes in. Moved back, the empty workspace goes, and its dot.
    const nBefore = vws.getCount(primary);
    let watch = watchIndicator(indicator);
    check(vws.moveWindowTo(window, primary, 1), 'the window moves to the next workspace');
    await waitFor(() => vws.getCount(primary) === nBefore + 1, 'a new trailing workspace');
    await settle(800);
    ({dots} = dotsOf(indicator));
    check(dots === nBefore + 1, `a dot comes in for it (${dots})`);
    checkResize(watch, 'a dot coming in');
    checkDotSpacing(indicator);
    await screenshot('dot-added');

    watch = watchIndicator(indicator);
    check(vws.moveWindowTo(window, primary, 0), 'the window moves back');
    await waitFor(() => vws.getCount(primary) === nBefore, 'the empty workspace to go');
    await settle(800);
    ({dots} = dotsOf(indicator));
    check(dots === nBefore && indicator._workspaceIndicators._groups[0].indicators
        .get_n_children() === nBefore, `its dot goes (${dots})`);
    checkResize(watch, 'a dot going');
    checkDotSpacing(indicator);

    // The shown workspace left empty at the start, and a switch to the one
    // after it: the empty one goes, and its dim dot with it, where it is.
    // The shown workspace's dot stays the bright one (not the last dot
    // going and the brightness moving back onto the dot before it). The
    // empty one's dot shrinks 1:1 with the switch, so it is already gone
    // when the workspace goes.
    check(vws.moveWindowTo(window, primary, 1), 'the window moves on, leaving the shown workspace empty');
    await waitFor(() => vws.getCount(primary) === nBefore + 1, 'a new trailing workspace');
    await settle(800);
    const box = indicator._workspaceIndicators._groups[0].indicators;
    const [emptyDot, windowDot, lastDot] = box._getActiveIndicators();
    let bright = false, low = 1;
    windowDot.connect('notify::expansion', () => {
        if (windowDot.expansion >= 0.99)
            bright = true;
        else if (bright)
            low = Math.min(low, windowDot.expansion);
    });
    const {adjustment: dotsAdjustment} = indicator._workspaceIndicators._groups[0];
    let midway = 0, worst = 0, atRemoval = null, widthAtRemoval = null;
    const followId = dotsAdjustment.connect('notify::value', () => {
        const {value} = dotsAdjustment;
        if (!vws.isSwitching(primary) || value < 0.05 || value > 0.95 || emptyDot.destroying)
            return;
        midway++;
        worst = Math.max(worst, Math.abs(emptyDot.presence - (1 - value)));
    });
    const removedId = vws.connect('renumbered', () => {
        atRemoval ??= emptyDot.presence;
        widthAtRemoval ??= indicator.width;
    });
    watch = watchIndicator(indicator);
    vws.switchMonitor(primary, 1);
    await waitFor(() => !vws.isSwitching(primary) && vws.getCount(primary) === nBefore,
        'the switch, and the empty workspace to go', 3000);
    await settle(800);
    dotsAdjustment.disconnect(followId);
    vws.disconnect(removedId);
    check(midway >= 3 && worst < 0.02,
        `the empty workspace's dot shrinks along with the switch (${midway} frames, off by up to ${worst.toFixed(2)})`);
    check(atRemoval !== null && atRemoval < 0.01,
        `it is gone when the workspace goes (${atRemoval?.toFixed(2)})`);
    const after = box._getActiveIndicators();
    check(emptyDot.destroying || !emptyDot.get_parent(),
        'the empty workspace\'s dot goes');
    check(after[0] === windowDot && after[1] === lastDot && !windowDot.destroying,
        'the other dots stay, the shown workspace\'s now the first');
    check(bright && low >= 0.99 && windowDot.expansion === 1,
        `the shown workspace's dot stays the bright one (down to ${low.toFixed(2)})`);
    checkResize(watch, 'the first dot going', 0.6);
    check(Math.abs(indicator.width - widthAtRemoval) <= 1,
        `the indicator keeps its width when the workspace goes (${widthAtRemoval} → ${indicator.width})`);
    checkDotSpacing(indicator);
    await screenshot('first-dot-gone');
}

async function testClock() {
    const dateMenu = panel.statusArea.dateMenu;
    await input.click(center(dateMenu));
    await waitFor(() => dateMenu.menu.isOpen, 'the date menu');
    await settle();
    const box = rect(dateMenu.menu.box);
    check(box.x - rect(panel).x < 40, `the date menu opens at the left (x=${box.x})`);
    await screenshot('date-menu');
    dateMenu.menu.close();
    await settle();
}

async function testBanner() {
    const tray = Main.messageTray;
    const bin = tray._bannerBin;
    check(tray.bannerAlignment === Clutter.ActorAlign.START, 'banners sit at the left');

    // Every translation the banner goes through, to check the whole path.
    let path = [];
    bin.connectObject('notify::translation-x', () => path.push(bin.translation_x), bin);
    const slidPast = (from, to) => path.some(v => v < from) &&
        path.some(v => v > from + 40 && v < to - 20);

    const source = new MessageTray.Source({title: 'Turtle test', iconName: 'dialog-information-symbolic'});
    tray.add(source);
    const notification = new MessageTray.Notification({
        source,
        title: 'Hello from the left',
        body: 'This banner slides in from the left edge.',
    });
    source.addNotification(notification);

    await waitFor(() => tray._notificationState === MessageTray.State.SHOWN, 'the banner is shown');
    await settle();
    const width = rect(tray._banner).w;
    check(Math.min(...path) <= -width && slidPast(-width, 0) && bin.y === 0,
        `the banner slides in from past the left edge (from ${Math.round(Math.min(...path))}, ` +
        `${path.length} steps, width ${Math.round(width)})`);
    const banner = rect(tray._banner);
    const panelRect = rect(panel);
    check(bin.translation_x === 0 && banner.x - panelRect.x < 30 &&
        banner.y >= panelRect.y + panelRect.h,
        `the banner rests top-left under the panel (${Math.round(banner.x)},${Math.round(banner.y)})`);
    await screenshot('banner');

    // It leaves through the left edge too.
    path = [];
    tray._expireNotification();
    await waitFor(() => tray._notificationState === MessageTray.State.HIDDEN, 'the banner is gone');
    check(Math.min(...path) <= -width && slidPast(-width, 0) && bin.y === 0,
        `the banner leaves through the left edge (to ${Math.round(Math.min(...path))})`);
    bin.disconnectObject(bin);
    source.destroy();
    await settle();
}

// --- the look (panelLook.js) ----------------------------------------------

function background() {
    return panel.get_theme_node().get_background_color();
}

// The black is a backdrop (the panel's background color) under its clear
// theme background.
async function waitSolid(solid, message) {
    const look = Main.panelLook;
    await waitFor(() => look.solid === solid && look.backdropOpacity === (solid ? 1 : 0), message);
    await settle();
    const bg = background();
    const backdrop = panel.background_color;
    check(look.solid === solid && bg.alpha === 0 &&
        (solid ? backdrop.alpha === 255 && backdrop.red === 0 : backdrop.alpha === 0),
    `${message} (backdrop ${backdrop.red},${backdrop.green},${backdrop.blue},${backdrop.alpha})`);
}

function clientWindows() {
    return display.list_all_windows().filter(w => w.get_title() === 'PanelTest');
}

async function startClient(dir) {
    const before = clientWindows();
    Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    const fresh = () => clientWindows().find(w => !before.includes(w));
    await waitFor(() => fresh() && vws.getWorkspaceOf(fresh()) !== undefined,
        'another test window', 10000);
    const window = fresh();
    window.move_to_monitor(Main.layoutManager.primaryIndex);
    await settle();
    return window;
}

// A 3-finger vertical swipe up through the overview's swipe tracker, step by
// step; calls onStep after each one.
async function swipeUp(steps, onStep) {
    const gesture = Main.overview._swipeTracker._touchpadGesture;
    const monitor = Main.layoutManager.primaryMonitor;
    let time = Math.round(GLib.get_monotonic_time() / 1000);
    gesture.emit('begin', time, monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    for (let i = 0; i < steps; i++) {
        time += 16;
        gesture.emit('update', time, 20, 400);
        await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
        onStep?.();
    }
    time += 16;
    gesture.emit('end', time, 400);
}

async function testLook(dir, first) {
    const look = Main.panelLook;
    const primary = Main.layoutManager.primaryIndex;
    const area = () => Main.layoutManager.getWorkAreaForMonitor(primary);
    for (const w of clientWindows())
        w.unmaximize?.();
    await settle();

    // Clear, with shadowed text, icons and dots.
    check(panel.has_style_class_name('turtle-clear'), 'the panel is clear');
    await waitSolid(false, 'no background on the desktop');
    const clock = panel.statusArea.dateMenu._clockDisplay;
    check(clock.get_theme_node().get_text_shadow() !== null, 'the clock has a text shadow');
    const icon = findIcon(panel.statusArea.quickSettings);
    check(icon && icon.get_theme_node().get_shadow('icon-shadow') !== null,
        'status icons have a shadow');
    const dot = panel.statusArea.workspaceIndicator._workspaceIndicators._groups[0]
        .indicators._getActiveIndicators()[0]._dot;
    check(dot.get_theme_node().get_box_shadow() !== null, 'workspace dots have a shadow');
    checkHover(false);
    await screenshot('clear');

    // A window that only touches the bar keeps it clear.
    const a = area();
    first.move_frame(true, a.x + 200, a.y);
    await settle();
    await waitSolid(false, 'a window touching the bar keeps it clear');

    // Maximized: solid black. The overview is clear; back to solid after it.
    first.maximize();
    await waitSolid(true, 'a maximized window makes it solid black');
    checkHover(true);
    await screenshot('solid');
    // Entering the overview, the wallpaper starts as the whole monitor
    // (behind the clear bar) and shrinks into the workspace.
    const settings = St.Settings.get();
    settings.slow_down_factor = 6;
    const shown = waitOverview('shown');
    Main.overview.show();
    await Scripting.sleep(150);
    const view = Main.overview._overview.controls._workspacesDisplay._workspacesViews[primary];
    const bin = view._workspaces[vws.getActive(primary)]._background._bin;
    const [, clipY] = bin.has_clip ? bin.get_clip() : [0, 0];
    check(bin.has_clip && clipY < -10,
        `early in the transition the wallpaper reaches up behind the bar (${Math.round(clipY)})`);
    settings.slow_down_factor = 1;
    await shown;
    check(bin.clip_to_allocation, 'in the overview it is clipped to the workspace');
    await waitSolid(false, 'the overview keeps it clear');
    await hideOverview();
    await waitSolid(true, 'solid again after the overview');

    // Switching to the empty workspace clears it; back makes it solid.
    vws.switchMonitor(primary, 1, {animate: false});
    await waitSolid(false, 'an empty workspace is clear');
    vws.switchMonitor(primary, 0, {animate: false});
    await waitSolid(true, 'the maximized window\'s workspace is solid');
    // The maximized window shrinks into its dock icon (dockApps.js).
    const firstActor = first.get_compositor_private();
    let minScale = 1;
    const scaleId = firstActor.connect('notify::scale-x',
        () => (minScale = Math.min(minScale, firstActor.scale_x)));
    first.minimize();
    check(first.get_icon_geometry()[0], 'the maximized window minimizes to its dock icon');
    await waitSolid(false, 'minimizing the window clears it');
    await waitFor(() => !firstActor.visible, 'the minimize animation to end');
    firstActor.disconnect(scaleId);
    check(minScale < 0.5, `the maximized window shrinks as it minimizes (to ${minScale.toFixed(2)})`);
    first.unminimize();
    first.activate(display.get_current_time_roundtrip());
    await waitSolid(true, 'unminimized, solid again');
    first.unmaximize();
    await waitSolid(false, 'unmaximized, clear again');

    // Tiled windows: even a single tiled half makes the top bar solid black.
    const tile = async (window, left) => {
        const b = area();
        const w = Math.floor(b.width / 2);
        window.move_resize_frame(true, left ? b.x : b.x + w, b.y, w, 300);
        await settle();
        window.set_maximize_flags(Meta.MaximizeFlags.VERTICAL);
        await waitFor(() => window.maximized_vertically && !window.maximized_horizontally,
            'a tiled window');
        await settle();
    };
    await tile(first, true);
    await waitSolid(true, 'one tiled half makes it solid');
    const second = await startClient(dir);
    await tile(second, false);
    await waitSolid(true, 'two tiled halves keep it solid');
    await screenshot('tiled');
    second.delete(display.get_current_time_roundtrip());
    await waitFor(() => clientWindows().length === 1, 'the second window to close');
    await waitSolid(true, 'closing one half keeps it solid while the other is tiled');
    first.set_unmaximize_flags(Meta.MaximizeFlags.VERTICAL);
    await waitSolid(false, 'untiling the last half clears it');
    await settle();

    // Fullscreen: the bar slides away (not just hides) and keeps its strut.
    const box = Main.layoutManager.panelBox;
    const height = box.height;
    const workTop = area().y;
    let path = [];
    box.connectObject('notify::translation-y', () => path.push(box.translation_y), box);
    first.activate(display.get_current_time_roundtrip());
    first.make_fullscreen();
    await waitFor(() => look.slidAway && !box.visible, 'the bar to slide away');
    check(box.translation_y === -height && path.some(v => v < -2 && v > -height + 2),
        `the bar slides up out of sight (${path.length} steps to ${box.translation_y})`);
    await settle();
    check(area().y === workTop, `it keeps its strut (work area top ${area().y})`);
    await screenshot('fullscreen');

    // The overview swipe brings it back 1:1.
    const adjustment = Main.overview._overview.controls._stateAdjustment;
    let followed = 0, worst = 0;
    await swipeUp(12, () => {
        const expected = -(1 - Math.clamp(adjustment.value, 0, 1)) * height;
        worst = Math.max(worst, Math.abs(box.translation_y - expected));
        if (box.translation_y > -height + 1 && box.translation_y < -1)
            followed++;
    });
    check(followed > 0 && worst <= 1,
        `the bar follows the swipe (${followed} steps part-way, off by ${worst.toFixed(1)}px at most)`);
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    check(box.visible && box.translation_y === 0, 'the bar is back in the overview');
    await screenshot('fullscreen-overview');
    await hideOverview();
    check(!box.visible && box.translation_y === -height,
        'leaving the overview to the fullscreen window hides it again');

    path = [];
    first.unmake_fullscreen();
    await waitFor(() => !look.slidAway && box.visible && box.translation_y === 0, 'the bar to come back');
    check(path.some(v => v < -2 && v > -height + 2), 'leaving fullscreen slides it back');
    box.disconnectObject(box);
    await settle();
}

// --- following switches and the overview 1:1 ------------------------------

// Watches the black backdrop, the bar's slide and the dock on every step of
// the primary monitor's switch progress and of the overview's state. Each
// must be where its values on the two workspaces (want.solid[ws], ...,
// for ws 0 and 1), mixed by the switch progress and faded out by the
// overview's progress, put it: no lag, no own timing.
function watchFollow(want) {
    const primary = Main.layoutManager.primaryIndex;
    const box = Main.layoutManager.panelBox;
    const dock = Main.dock;
    const adjustment = Main.overview._overview.controls._stateAdjustment;
    const watch = {steps: 0, partial: 0, worst: 0, worstAt: '', min: {}, max: {}};
    const expect = values => {
        const p = Math.clamp(vws.getProgress(primary), 0, 1);
        const o = Main.overview.visible ? Math.clamp(adjustment.value, 0, 1) : 0;
        return (1 - o) * (values[0] + (values[1] - values[0]) * p);
    };
    const sample = () => {
        const [, height] = box.get_preferred_height(-1);
        const got = {
            solid: Main.panelLook.backdropOpacity,
            away: -box.translation_y / height,
            dock: dock.translation_y / dock.height,
        };
        watch.steps++;
        let partial = false;
        for (const key of ['solid', 'away', 'dock']) {
            const expected = expect(want[key]);
            if (expected > 0.05 && expected < 0.95)
                partial = true;
            // The bar's slide is rounded to whole pixels.
            const off = Math.abs(got[key] - expected) - (key === 'away' ? 1 / height : 0);
            if (off > watch.worst) {
                watch.worst = off;
                watch.worstAt = `${key} ${got[key].toFixed(3)} for ${expected.toFixed(3)}`;
            }
            watch.min[key] = Math.min(watch.min[key] ?? 1, got[key]);
            watch.max[key] = Math.max(watch.max[key] ?? 0, got[key]);
        }
        if (partial)
            watch.partial++;
    };
    vws.connectObject('progress', (_vws, monitor) => {
        if (monitor === primary)
            sample();
    }, watch);
    adjustment.connectObject('notify::value', sample, watch);
    watch.stop = () => {
        vws.disconnectObject(watch);
        adjustment.disconnectObject(watch);
    };
    watch.toString = () =>
        `${watch.partial}/${watch.steps} steps part-way, off by ${watch.worst.toFixed(3)} at most` +
        `${watch.worstAt ? ` (${watch.worstAt})` : ''}`;
    return watch;
}

// A 3-finger horizontal swipe on the primary monitor through the per-monitor
// workspace swipe: one update per delta (px over a 400 px distance, so 20 px
// is 0.05 of a workspace; positive goes right), then resting fingers. Calls
// atMiddle before lifting them.
async function sideSwipe(deltas, atMiddle) {
    const m = Main.layoutManager.primaryMonitor;
    const [x, y] = [m.x + m.width / 2, m.y + m.height / 2];
    await input.move(x, y, 100);
    const gesture = vws._swipeTracker._touchpadGesture;
    let time = Math.round(GLib.get_monotonic_time() / 1000);
    gesture.emit('begin', time, x, y);
    for (const delta of [...deltas, 0, 0, 0, 0, 0, 0]) {
        time += 16;
        gesture.emit('update', time, delta, 400);
        await Scripting.sleep(16); // eslint-disable-line no-await-in-loop
    }
    await atMiddle?.();
    time += 16;
    gesture.emit('end', time, 400);
}

const repeat = (n, delta) => Array(n).fill(delta);

async function testFollow(first) {
    const look = Main.panelLook;
    const primary = Main.layoutManager.primaryIndex;
    const dock = Main.dock;
    const box = Main.layoutManager.panelBox;
    const settings = St.Settings.get();
    const adjustment = Main.overview._overview.controls._stateAdjustment;
    const settled = async (index, what) => {
        await waitFor(() => !vws.isSwitching(primary) && vws.getActive(primary) === index, what);
        await settle();
    };
    const near = (a, b, tolerance = 0.04) => Math.abs(a - b) <= tolerance;

    // The first workspace has a maximized window (solid, the dock away), the
    // second is empty (clear, the dock shown).
    first.activate(display.get_current_time_roundtrip());
    first.maximize();
    await waitSolid(true, 'a maximized window on the first workspace');
    await waitFor(() => !dock.isShown && dock.translation_y === dock.height &&
        !dock.get_transition('translation-y'), 'the dock to slide away');
    check(vws.getActive(primary) === 0 && vws.getCount(primary) === 2,
        'on the first of two workspaces');
    const want = {solid: [1, 0], away: [0, 0], dock: [1, 0]};

    // Mid-swipe, both are part-way, as far as the fingers.
    let watch = watchFollow(want);
    let mid = null;
    await sideSwipe(repeat(12, 20), async () => {
        mid = {
            progress: vws.getProgress(primary),
            solid: look.backdropOpacity,
            dock: dock.translation_y / dock.height,
        };
        await screenshot('swipe-middle');
    });
    await settled(1, 'the swipe to the empty workspace to finish');
    watch.stop();
    console.log(`panel test: mid-swipe ${JSON.stringify(mid)}`);
    check(near(mid.progress, 0.6, 0.06) && near(mid.solid, 1 - mid.progress) &&
        near(mid.dock, 1 - mid.progress),
    `mid-swipe the black and the dock are part-way (at ${mid.progress.toFixed(2)}: ` +
        `black ${mid.solid.toFixed(2)}, dock ${mid.dock.toFixed(2)} away)`);
    check(watch.partial > 5 && watch.worst <= 0.02,
        `they follow the swipe and its end (${watch})`);
    check(look.backdropOpacity === 0 && dock.isShown && dock.translation_y === 0,
        'on the empty workspace the bar is clear and the dock shown');

    // A cancelled swipe takes them back with it.
    watch = watchFollow(want);
    await sideSwipe(repeat(8, -20), async () => {
        mid = {progress: vws.getProgress(primary), solid: look.backdropOpacity};
        await screenshot('swipe-cancel-middle');
    });
    await settled(1, 'the cancelled swipe to snap back');
    watch.stop();
    check(near(mid.progress, 0.6, 0.06) && near(mid.solid, 1 - mid.progress),
        `the black comes in with a swipe back (${mid.solid.toFixed(2)} at ${mid.progress.toFixed(2)})`);
    check(watch.worst <= 0.02 && look.backdropOpacity === 0 && dock.translation_y === 0,
        `and leaves again when it is cancelled (${watch})`);

    // Fingers going back and forth in one swipe.
    watch = watchFollow(want);
    await sideSwipe([...repeat(14, -20), ...repeat(10, 20)]);
    await settled(1, 'the back and forth swipe to finish');
    watch.stop();
    check(watch.worst <= 0.02 && watch.max.solid > 0.6 && watch.min.solid === 0,
        `they follow fingers going back and forth (${watch}, black up to ${watch.max.solid.toFixed(2)})`);

    // An animated switch (keyboard, scrolling), slowed down; a swipe picks it
    // up mid-way and turns it back.
    settings.slow_down_factor = 4;
    watch = watchFollow(want);
    vws.switchMonitor(primary, 0);
    await waitFor(() => vws.getProgress(primary) < 0.5, 'the switch animation');
    await screenshot('switch-middle');
    await settled(0, 'the animated switch to finish');
    check(look.backdropOpacity === 1 && dock.translation_y === dock.height,
        'an animated switch ends solid with the dock away');
    vws.switchMonitor(primary, 1);
    await waitFor(() => vws.getProgress(primary) > 0.3, 'the switch animation');
    await sideSwipe(repeat(6, -20));
    await settled(0, 'the swipe to turn the switch back');
    watch.stop();
    settings.slow_down_factor = 1;
    check(watch.partial > 5 && watch.worst <= 0.02 && look.backdropOpacity === 1,
        `they follow animated switches, and a swipe taking one over (${watch})`);

    // The overview fades the black out (and brings the dock in) with its
    // progress, animated or 1:1 with the gesture.
    settings.slow_down_factor = 2;
    watch = watchFollow(want);
    const shown = waitOverview('shown');
    Main.overview.show();
    await waitFor(() => adjustment.value > 0.4, 'the overview to be half open');
    await screenshot('overview-middle');
    settings.slow_down_factor = 1;
    await shown;
    check(look.backdropOpacity === 0 && dock.translation_y === 0,
        'the overview is clear, with the dock');
    await hideOverview();
    await swipeUp(8);
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    await hideOverview();
    watch.stop();
    check(watch.partial > 5 && watch.worst <= 0.02 && look.backdropOpacity === 1 &&
        dock.translation_y === dock.height,
    `they follow the overview in and out (${watch})`);

    // A fullscreen window: the bar and the dock come back with a swipe to
    // the empty workspace and leave with one back.
    first.unmaximize();
    first.make_fullscreen();
    await waitFor(() => look.slidAway && !box.visible && !dock.visible,
        'the bar and the dock to go for the fullscreen window');
    await settle();
    const fullscreen = {solid: [0, 0], away: [1, 0], dock: [1, 0]};
    watch = watchFollow(fullscreen);
    // Mutter scans the fullscreen window out directly unless the shell
    // keeps it compositing; then the swipe wouldn't be drawn.
    const unredirect = trackUnredirect();
    await sideSwipe(repeat(12, 20), async () => {
        const [, height] = box.get_preferred_height(-1);
        mid = {
            progress: vws.getProgress(primary),
            away: -box.translation_y / height,
            dock: dock.translation_y / dock.height,
            visible: box.visible && dock.visible,
            // Besides the dock's own (dock.js _syncFullscreen()).
            unredirect: unredirect.depth - (dock._unredirectDisabled ? 1 : 0),
        };
        await screenshot('fullscreen-swipe-middle');
    });
    await settled(1, 'the swipe away from the fullscreen window');
    check(mid.visible && near(mid.away, 1 - mid.progress, 0.06) && near(mid.dock, 1 - mid.progress),
        `mid-swipe the bar and the dock are part-way back (at ${mid.progress.toFixed(2)}: ` +
        `bar ${mid.away.toFixed(2)}, dock ${mid.dock.toFixed(2)} away)`);
    check(box.visible && box.translation_y === 0 && dock.visible && dock.translation_y === 0,
        'on the empty workspace both are back');
    check(mid.unredirect > 0 && unredirect.depth === 0,
        `the swipe keeps mutter compositing while it runs (holds ${mid.unredirect} mid-swipe, ${unredirect.depth} after)`);
    unredirect.stop();
    vws.switchMonitor(primary, 0);
    await settled(0, 'the switch back to the fullscreen window');
    await waitFor(() => !box.visible && !dock.visible, 'both to go again');
    watch.stop();
    check(watch.partial > 5 && watch.worst <= 0.02,
        `the bar's slide and the dock follow switches to and from fullscreen (${watch})`);

    first.unmake_fullscreen();
    await waitFor(() => !look.slidAway && box.visible && box.translation_y === 0,
        'the bar to come back');
    await settle();
}

function findIcon(actor) {
    if (actor instanceof St.Icon && actor.visible && actor.mapped)
        return actor;
    for (const child of actor.get_children()) {
        const icon = findIcon(child);
        if (icon)
            return icon;
    }
    return null;
}

export async function run() {
    if (!Main.layoutManager._startingUp) {
        await Scripting.sleep(0);
    } else {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.disableHelperAutoExit();
    await hideOverview();
    vws = Main.virtualWorkspaces;
    panel = Main.panel;
    check(vws && Main.sessionMode.panel.center.includes('workspaceIndicator'),
        'per-monitor workspaces and the turtle panel are on');

    const seat = global.stage.context.get_backend().get_default_seat();
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    input = new Input();
    const m0 = Main.layoutManager.primaryMonitor;
    await input.move(m0.x + m0.width / 2, m0.y + m0.height / 2, 300);
    await hideOverview();

    const monitorsChanged = new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 720, 60.0);
    await monitorsChanged;
    await settle();
    check(display.get_n_monitors() === 2, 'two monitors');

    // A window on the primary monitor, so it has a second (empty) workspace.
    const dir = GLib.dir_make_tmp('turtle-panel-XXXXXX');
    GLib.file_set_contents(`${dir}/client.js`, CLIENT);
    Gio.Subprocess.new(['gjs', '-m', `${dir}/client.js`], Gio.SubprocessFlags.NONE);
    const find = () => display.list_all_windows().find(w => w.get_title() === 'PanelTest');
    await waitFor(() => find() && vws.getWorkspaceOf(find()) !== undefined, 'the test window', 10000);
    find().move_to_monitor(Main.layoutManager.primaryIndex);
    await settle();
    await waitFor(() => vws.getCount(Main.layoutManager.primaryIndex) === 2, 'two workspaces');
    await screenshot('desktop');

    testLayout();
    await testIndicator(find());
    await testClock();
    await testBanner();
    await testLook(dir, find());
    await testFollow(find());

    find()?.delete(display.get_current_time_roundtrip());
    await settle();
    console.log('panel test: all checks passed');
}
