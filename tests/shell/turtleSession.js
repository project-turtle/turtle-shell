/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: an end-to-end check of the turtle session mode (dock, dock
// file drop and per-monitor workspaces together) with real apps, driven the
// way a user would: dock clicks with a virtual pointer, Super+PageUp/Down,
// Super + finger scroll (the 3-finger swipe's tracker), the overview, and an
// app re-activating its own window with a startup token.
//
// Needs GNOME_SHELL_SESSION_MODE=turtle, Nautilus and GNOME Text Editor.
// What is checked is what gets painted: window actors' visibility, not just
// mutter's workspace bookkeeping. Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter, createTestHelpers, now} from './turtleHelpers.js';

export var METRICS = {};

const FILES = 'org.gnome.Nautilus';
const EDITOR = 'org.gnome.TextEditor';

const display = global.display;
const wm = global.workspace_manager;
let vws, pointer, keyboard;
let realSwitches = 0;

function windowOf(wmClass) {
    return display.list_all_windows().find(w => w.get_wm_class() === wmClass &&
        w.get_window_type() === 0);
}

// Painted: mutter shows it on STAGE and its actor is really visible.
function painted(window) {
    const actor = window?.get_compositor_private();
    return !!actor && actor.visible && !window.is_hidden() &&
        window.get_workspace()?.index() === 0;
}

function notPainted(window) {
    const actor = window?.get_compositor_private();
    return !!actor && !actor.visible && window.is_hidden();
}

function dumpState(tag) {
    const parts = display.list_all_windows().map(w => {
        const a = w.get_compositor_private();
        return `${w.get_wm_class()}:"${(w.get_title() ?? '').slice(0, 20)}"[m${w.get_monitor()} ` +
            `vws=${vws?.getWorkspaceOf(w)} ws=${w.get_workspace()?.index()} hid=${w.is_hidden() ? 1 : 0} ` +
            `actor=${a?.visible ? 1 : 0} att=${w.demands_attention ? 1 : 0} type=${w.get_window_type()}]`;
    });
    console.log(`session test state ${tag}: active=[${vws?.getActive(0)},${vws?.getActive(1)}] ` +
        `real=${wm.get_active_workspace_index()} switches=${realSwitches} ` +
        `focus=${display.focus_window?.get_wm_class()} overview=${Main.overview.visible} ${parts.join(' ')}`);
}

const {check, waitFor, settle, screenshot} = createTestHelpers('session test', {
    shotPrefix: 'session',
    pollMs: 50,
    defaultSettleMs: 180,
    defaultTimeoutMs: 10000,
    onFailure: dumpState,
});

async function moveTo(x, y) {
    pointer.notify_absolute_motion(now(), x, y);
    await Scripting.sleep(100);
}

async function click(x, y) {
    await moveTo(x, y);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(60);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await Scripting.sleep(100);
}

async function key(...keyvals) {
    for (const k of keyvals) {
        keyboard.notify_keyval(now(), k, Clutter.KeyState.PRESSED);
        await Scripting.sleep(30);
    }
    for (const k of keyvals.reverse()) {
        keyboard.notify_keyval(now(), k, Clutter.KeyState.RELEASED);
        await Scripting.sleep(30);
    }
}

async function clickDockIcon(appId) {
    if (!Main.dock.isShown) {
        Main.dock.revealForDrag();
        await waitFor(() => Main.dock.isShown, 'the dock to reveal');
        await settle(400);
    }
    const item = Main.dock.getAppItems().find(i => i.app.get_id() === appId);
    check(item, `${appId} is in the dock`);
    const {x, y, width, height} = item.rect;
    await click(x + width / 2, y + height / 2);
}

// Super + finger scroll drives the same tracker as the 3-finger swipe.
async function swipe(monitor, direction) {
    const m = Main.layoutManager.monitors[monitor];
    await moveTo(m.x + m.width / 2, m.y + m.height / 3);
    await waitFor(() => vws.pointerMonitor() === monitor, `pointer on m${monitor}`);
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await Scripting.sleep(50);
    for (let i = 0; i < 40; i++) {
        pointer.notify_scroll_continuous(now(), 10 * direction, 0,
            Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
        await Scripting.sleep(10);
    }
    pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
        Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
    // Another key while Super is held keeps its release from toggling the overview.
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await waitFor(() => !vws.isSwitching(monitor), 'swipe switch to finish');
    await settle();
}

async function showOverview(show) {
    if (Main.overview.visible === show)
        return;
    const done = new Promise(resolve => {
        const id = Main.overview.connect(show ? 'shown' : 'hidden', () => {
            Main.overview.disconnect(id);
            resolve();
        });
    });
    if (show)
        Main.overview.show();
    else
        Main.overview.hide();
    await done;
    await settle();
}

// Drags with the virtual pointer, holding still first like a real press on
// a dock icon (app icons start a drag only after 200 ms).
async function dragTo([sx, sy], target, {atTarget} = {}) {
    await moveTo(sx, sy);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(350);
    for (let i = 1; i <= 4; i++)
        await moveTo(sx + i * 5, sy - i * 5); // eslint-disable-line no-await-in-loop
    const [x0, y0] = [sx + 20, sy - 20];
    for (let i = 1; i <= 14; i++) {
        const [tx, ty] = target();
        await moveTo(x0 + (tx - x0) * i / 14, y0 + (ty - y0) * i / 14); // eslint-disable-line no-await-in-loop
    }
    await moveTo(...target());
    await Scripting.sleep(400);
    await atTarget?.();
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await Scripting.sleep(150);
}

// 7c. In the overview, a dock icon dropped on a workspace thumbnail opens a
// new window of the app there, and dropped between two thumbnails (or
// before the first) on a new workspace there; the monitor stays put.
async function testAppDropOnWorkspaces() {
    const app = Shell.AppSystem.get_default().lookup_app(`${EDITOR}.desktop`);
    const editors = () => app.get_windows().filter(w => !w.get_transient_for());
    check(app.can_open_new_window(), 'Text Editor can open new windows');
    await showOverview(true);
    const controls = Main.overview._overview.controls;
    const strip = controls._thumbnailsBox; // m0's
    const active0 = vws.getActive(0);
    const icon = () => Main.dock.getAppItems().find(i => i.app === app).icon;

    // Onto the empty workspace at the end of m0.
    let before = editors();
    const last = strip._thumbnails.length - 1;
    await dragTo(actorCenter(icon()), () => actorCenter(strip._thumbnails[last]));
    await waitFor(() => editors().length === before.length + 1 &&
        vws.getWorkspaceOf(editors().find(w => !before.includes(w))) !== undefined,
    'a new Text Editor window', 20000);
    await settle(1000);
    const fresh = editors().find(w => !before.includes(w));
    dumpState('app dropped on a thumbnail');
    check(fresh.get_monitor() === 0 && vws.getWorkspaceOf(fresh) === last &&
        !vws.isWindowShown(fresh) && vws.getActive(0) === active0,
    `dropped on m0's empty workspace, the new window opens there (ws ${vws.getWorkspaceOf(fresh)}), no switch`);
    check(strip._thumbnails.length === last + 2, 'a new empty workspace follows it');
    await screenshot('app-dropped-on-thumbnail');

    // Before m0's first workspace: a new first workspace with it.
    before = editors();
    const first = strip._thumbnails[0];
    const gap = () => {
        const [x, y] = first.get_transformed_position();
        const [, h] = first.get_transformed_size();
        return [x - 6, y + h / 2];
    };
    const count0 = vws.getCount(0);
    await dragTo(actorCenter(icon()), gap, {
        atTarget: () => waitFor(() => strip.slot?.mapped, 'the slot to open for the app', 3000),
    });
    await waitFor(() => editors().length === before.length + 1 &&
        vws.getWorkspaceOf(editors().find(w => !before.includes(w))) !== undefined,
    'another new Text Editor window', 20000);
    await settle(1000);
    const second = editors().find(w => !before.includes(w));
    dumpState('app dropped in a gap');
    check(second.get_monitor() === 0 && vws.getWorkspaceOf(second) === 0 &&
        vws.getCount(0) === count0 + 1 && vws.getActive(0) === active0 + 1,
    'dropped before the first workspace, it opens on a new first workspace (no switch)');
    await screenshot('app-dropped-in-gap');

    await showOverview(false);
    for (const w of [fresh, second])
        w.delete(global.get_current_time());
    await waitFor(() => editors().length === before.length - 1, 'the new windows to close');
    await settle(800);
}

// 7d. An app dragged out of Spotlight onto the workspace indicator drops
// the strip; dropped on its trailing empty workspace, a new window of the
// app opens there, without switching.
// Turtle controls in the real session: quick settings (4 columns, blurred),
// Caffeine placed in the top bar with its dropdown, and Edit Mode's palette.
async function testControls() {
    const controls = Main.turtleControls;
    check(controls?.ready, 'Turtle controls are on in the turtle mode');
    const {registry} = controls;
    const caffeine = registry.get('turtle.caffeine');
    const qs = Main.panel.statusArea.quickSettings;
    Main.panel.toggleQuickSettings();
    await waitFor(() => qs.menu.isOpen && caffeine.largeTile?.mapped, 'quick settings to open');
    await settle(500);
    check(qs.menu._grid.layout_manager.n_columns === 4, 'quick settings have the 4-column grid');
    await screenshot('quick-settings');
    qs.menu.close();
    await waitFor(() => !qs.menu.isOpen, 'quick settings to close');

    registry.place('turtle.caffeine', 'right');
    registry.setPref(caffeine, 'compactClick', 'menu');
    await settle(300);
    const button = Main.panel.statusArea['turtle-control-turtle.caffeine'];
    check(button?.mapped, 'Caffeine shows in the top bar');
    await click(...actorCenter(button));
    await waitFor(() => button.menu.isOpen, 'a click to open the Caffeine dropdown');
    await settle(500);
    check(caffeine.qsMenu.box.get_theme_node().get_background_color().alpha === 0,
        'the blurred dropdown shows the menu without its quick settings card');
    await screenshot('caffeine-dropdown');
    button.menu.close();
    await waitFor(() => !button.menu.isOpen, 'the dropdown to close');

    controls.editMode.enter();
    await waitFor(() => controls.editMode.active && controls.editMode.palette.mapped,
        'Edit Mode to show the palette');
    // The pointer is still on Caffeine: its name shows. Then nothing is
    // drawn while nothing changes (the blurred palette and quick settings
    // once set each other off redrawing, forever).
    await waitFor(() => Main.uiGroup.get_children().some(c =>
        c.has_style_class_name?.('turtle-control-tooltip') && c.visible && c.text === 'Caffeine'),
    'Caffeine\'s name to show on hover in Edit Mode');
    await Scripting.sleep(1000);
    let frames = 0;
    const paintId = global.stage.connect('after-paint', () => frames++);
    await Scripting.sleep(1000);
    global.stage.disconnect(paintId);
    check(frames < 10, `Edit Mode stops redrawing once still (${frames} frames in 1 s)`);
    await settle(600);
    await screenshot('controls-edit-mode');
    await key(Clutter.KEY_Escape);
    await waitFor(() => !controls.editMode.active && !qs.menu.isOpen, 'Escape to end Edit Mode');
    check(Main.modalCount === 0, 'no grab left after Edit Mode');
    registry.reset();
    await settle(300);
}

// Turtle Extensions in the real session: examples/pomodoro linked over
// D-Bus as Turtle Settings does (the shell asks first: Install is
// clicked), placed in quick settings with a notification, its progress ring
// in the top bar, Reload Extension from its right-click menu, Auto Reload
// over D-Bus, and what Settings → Extensions reads.
async function testExtensions() {
    const controls = Main.turtleControls;
    const manager = controls?.extensions;
    check(manager, 'Turtle Extensions are on in the turtle mode');
    await manager.ready;
    const {registry} = controls;

    // A copy of examples/pomodoro (edited below).
    const src = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
        .get_child('examples').get_child('pomodoro');
    const dir = GLib.dir_make_tmp('turtle-session-pomodoro-XXXXXX');
    const copy = (name, text = null) => {
        const to = Gio.File.new_for_path(`${dir}/${name}`);
        if (text === null)
            src.resolve_relative_path(name).copy(to, Gio.FileCopyFlags.OVERWRITE, null, null);
        else
            to.replace_contents(new TextEncoder().encode(text), null, false, 0, null);
    };
    Gio.File.new_for_path(`${dir}/icons`).make_directory(null);
    for (const name of ['manifest.json', 'extension.js', 'timer.js', 'icons/pomodoro-symbolic.svg'])
        copy(name);

    // Async only: a sync call from the shell to itself would block it.
    const shellCall = (method, args = null, iface = 'org.gnome.Shell.Turtle.Extensions') =>
        Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell/Turtle/Extensions', iface,
            method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 60000, null)
            .then(reply => reply.deepUnpack());
    const [safeMode] = await shellCall('Get',
        new GLib.Variant('(ss)', ['org.gnome.Shell.Turtle.Extensions', 'SafeMode']),
        'org.freedesktop.DBus.Properties');
    check(safeMode.unpack() === false, 'Settings sees no Safe Mode');
    let linked = null;
    shellCall('Link', new GLib.Variant('(s)', [dir])).then(([id]) => (linked = id), e => (linked = e));
    const dialog = () => Main.layoutManager.modalDialogGroup.get_children()
        .find(d => d.visible && d.buttonLayout?.get_children().some(b => b.label === 'Install'));
    await waitFor(() => dialog()?.mapped, 'the shell to ask before linking');
    await settle(500);
    await screenshot('extension-install-dialog');
    const install = dialog().buttonLayout.get_children().find(b => b.label === 'Install');
    check(install, 'the dialog offers Install');
    await click(...actorCenter(install));
    await waitFor(() => linked !== null, 'the Link call to answer', 20000);
    check(linked === 'com.example.pomodoro', `linked over D-Bus (${linked})`);
    const cid = 'ext:com.example.pomodoro:timer';
    check(registry.placement(cid).qs === 'qs-grid', 'a new extension\'s control is placed in quick settings');
    await settle(500);
    await screenshot('extension-notification');

    const qs = Main.panel.statusArea.quickSettings;
    Main.panel.toggleQuickSettings();
    await waitFor(() => qs.menu.isOpen && registry.get(cid)?.largeTile?.mapped, 'Pomodoro in quick settings');
    await settle(500);
    await screenshot('extension-quick-settings');
    qs.menu.close();
    await waitFor(() => !qs.menu.isOpen, 'quick settings to close');

    registry.place(cid, 'right');
    await settle(400);
    const button = () => Main.panel.statusArea[`turtle-control-${cid}`];
    check(button()?._custom?.mapped, 'its progress ring (an St.DrawingArea) shows in the top bar');
    registry.get(cid).activate();
    await settle(1500);
    await screenshot('extension-top-bar');

    // Right-click → Reload Extension.
    const ext = manager._extensions.get('com.example.pomodoro');
    const rightClick = async () => {
        const [x, y] = actorCenter(button());
        await moveTo(x + 3, y + 2);
        await moveTo(x, y);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(60);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await waitFor(() => controls.contextMenus.menu?.isOpen, 'its context menu');
        await settle(400);
        return controls.contextMenus.menu._getMenuItems();
    };
    const items = await rightClick();
    await screenshot('extension-context-menu');
    const reload = items.find(i => i.label?.text === 'Reload Extension');
    check(reload && !items.some(i => i.label?.text === 'Auto Reload'),
        'a linked extension\'s control offers Reload Extension (no Auto Reload)');
    const rev = ext.dir.get_path();
    await click(...actorCenter(reload));
    await waitFor(() => ext.dir && ext.dir.get_path() !== rev && button(), 'Reload Extension');
    await settle(500);
    check(Main.modalCount === 0 && !controls.contextMenus.menu, 'no menu or grab left after reloading');

    // Auto Reload turned on as Settings → Extensions does, then an editor's
    // atomic save of timer.js.
    await shellCall('SetAutoReload', new GLib.Variant('(sb)', ['com.example.pomodoro', true]));
    await waitFor(() => manager.watcher('com.example.pomodoro'), 'Auto Reload to watch the folder');
    await settle(400);
    const timer = Gio.File.new_for_path(`${dir}/timer.js`);
    const [, bytes] = timer.load_contents(null);
    const edited = new TextDecoder().decode(bytes).replace(
        "return `${m}:${String(s).padStart(2, '0')}`;", "return `E ${m}:${String(s).padStart(2, '0')}`;");
    const temp = Gio.File.new_for_path(`${dir}/.goutputstream-SESSION`);
    temp.replace_contents(new TextEncoder().encode(edited), null, false, 0, null);
    temp.move(timer, Gio.FileCopyFlags.OVERWRITE, null, null);
    await waitFor(() => registry.get(cid)?.shortText?.startsWith('E '), 'Auto Reload after a save');
    check(true, 'Auto Reload picked up an atomic save of timer.js');

    // What Settings → Extensions shows.
    const [list] = await shellCall('ListExtensions');
    const row = list.map(d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.recursiveUnpack()])))
        .find(e => e.id === 'com.example.pomodoro');
    check(row?.state === 'enabled' && row.sourceType === 'local' && row.autoReload,
        'Settings → Extensions gets the extension (enabled, linked, Auto Reload on)');
    const [logs] = await shellCall('GetLogs', new GLib.Variant('(s)', ['com.example.pomodoro']));
    check(logs.some(l => l.includes('Pomodoro enabled')), 'and its log');

    registry.get(cid).activate();
    await shellCall('Uninstall', new GLib.Variant('(s)', ['com.example.pomodoro']));
    await settle(400);
    check(!registry.get(cid) && !button(), 'unlinked: its control is gone');
    check(Main.modalCount === 0, 'no grab left after Turtle Extensions');
    registry.reset();
    await settle(300);
}

async function testSpotlightDropOnStrip() {
    const app = Shell.AppSystem.get_default().lookup_app(`${EDITOR}.desktop`);
    const editors = () => app.get_windows().filter(w => !w.get_transient_for());
    const before = editors();
    const primary = Main.layoutManager.primaryIndex;
    const active = vws.getActive(primary);
    await showOverview(false);
    await key(Clutter.KEY_Super_L, Clutter.KEY_space);
    await waitFor(() => Main.spotlight.isOpen && Main.spotlight._frame.opacity === 255,
        'Super+Space to open Spotlight');
    for (const ch of 'text editor')
        await key(Clutter.unicode_to_keysym(ch.codePointAt(0))); // eslint-disable-line no-await-in-loop
    await settle(200);
    const row = Main.spotlight._results.find(r => r.app === app);
    check(row, 'Spotlight finds Text Editor');
    const indicator = Main.panel.statusArea.workspaceIndicator;
    let target = null;
    await dragTo(actorCenter(row.iconActor), () => actorCenter(indicator), {
        atTarget: async () => {
            await waitFor(() => Main.windowDrop.strip?.mapped, 'the indicator to drop its strip for the app', 3000);
            await settle(300);
            const strip = Main.windowDrop.strip;
            target = strip._thumbnails.length - 1;
            const [tx, ty] = actorCenter(strip._thumbnails[target]);
            for (let i = 1; i <= 5; i++)
                await moveTo(tx, ty - 20 + i * 4); // eslint-disable-line no-await-in-loop
            await settle(300);
            await screenshot('spotlight-drag-on-strip');
        },
    });
    await waitFor(() => editors().length === before.length + 1 &&
        vws.getWorkspaceOf(editors().find(w => !before.includes(w))) !== undefined,
    'a new Text Editor window from the Spotlight drop', 20000);
    await settle(1000);
    const fresh = editors().find(w => !before.includes(w));
    dumpState('Spotlight app dropped on the strip');
    check(!Main.spotlight.isOpen && !Main.spotlight.visible, 'Spotlight is done after the drop');
    check(fresh.get_monitor() === primary && vws.getWorkspaceOf(fresh) === target &&
        vws.getActive(primary) === active && !vws.isWindowShown(fresh),
    `the app opens on the dropped-on workspace (ws ${vws.getWorkspaceOf(fresh)}, wanted ${target}), no switch`);
    fresh.delete(global.get_current_time());
    await waitFor(() => editors().length === before.length, 'the new window to close');
    await settle(800);
}

function attentionSourceOf(window) {
    return Main.messageTray.getSources().find(s => s._window === window) ?? null;
}

// 7e. An app dropped on another workspace in the overview opens there
// quietly. A slow app (Firefox, Chrome) asks for the focus with its launch's
// startup token only after its window was placed on that workspace:
//  - nothing else happened since the drop: the token is still good, but the
//    monitor doesn't switch to the window;
//  - the user did something else meanwhile: the token is stale, mutter flags
//    the window, and no "is ready" notification is posted.
// (Text Editor maps at once, so the app's late request is made here with
// the launch's timestamp, as mutter does for its token.) Dropped on the
// shown workspace with nothing else going on, it takes the focus as usual.
async function testAppDropStaysQuiet(files) {
    const app = Shell.AppSystem.get_default().lookup_app(`${EDITOR}.desktop`);
    const editors = () => app.get_windows().filter(w => !w.get_transient_for());
    await showOverview(true);
    const strip = Main.overview._overview.controls._thumbnailsBox; // m0's
    const active0 = vws.getActive(0);
    const icon = () => Main.dock.getAppItems().find(i => i.app === app).icon;
    const launched = [];

    const dropOnLast = async ({stale = false} = {}) => {
        const before = editors();
        const last = strip._thumbnails.length - 1;
        await dragTo(actorCenter(icon()), () => actorCenter(strip._thumbnails[last]));
        // No newer than the drop, like the launch's token (a drop in the
        // overview isn't a user time itself).
        const launchTime = global.display.get_last_user_time();
        if (stale) // something else gets the user's attention first
            files.activate(global.display.get_current_time_roundtrip());
        await waitFor(() => editors().length === before.length + 1 &&
            vws.getWorkspaceOf(editors().find(w => !before.includes(w))) !== undefined,
        'a new Text Editor window', 20000);
        await settle(1000);
        const window = editors().find(w => !before.includes(w));
        launched.push(window);
        check(vws.getWorkspaceOf(window) === last && !vws.isWindowShown(window) &&
            vws.getActive(0) === active0, `dropped on ws ${last}, it opens there (no switch)`);
        // The app's own late request for the focus, with its launch token.
        window.activate(launchTime);
        await settle(1000);
        dumpState(`late activation (${stale ? 'stale' : 'good'} token)`);
        return window;
    };

    let window = await dropOnLast();
    check(vws.getActive(0) === active0 && !vws.isWindowShown(window) &&
        wm.get_active_workspace_index() === 0,
    'its late activation with a good token doesn\'t switch the monitor to it');

    window = await dropOnLast({stale: true});
    check(!vws.isWindowShown(window) && vws.getActive(0) === active0,
        'its late activation with a stale token doesn\'t switch either');
    check(!attentionSourceOf(window) && !window.demands_attention,
        'and posts no "is ready" notification');

    const before = editors();
    await dragTo(actorCenter(icon()), () => actorCenter(strip._thumbnails[active0]));
    await waitFor(() => editors().length === before.length + 1, 'another new Text Editor window', 20000);
    const shown = editors().find(w => !before.includes(w));
    launched.push(shown);
    // It can be focused at map, before its first frame places it.
    await waitFor(() => display.focus_window === shown && vws.getWorkspaceOf(shown) !== undefined,
        'the new window on the shown workspace to take the focus and be placed');
    check(vws.getWorkspaceOf(shown) === active0 && !attentionSourceOf(shown),
        'dropped on the shown workspace, the new window opens there with the focus');

    await showOverview(false);
    for (const w of launched)
        w.delete(global.get_current_time());
    await waitFor(() => editors().length === before.length - 2, 'the new windows to close');
    await settle(800);
}

// 7f. The desktop menu's Settings pages raise a running Settings (not "is
// ready"), even with another window focused over it.
async function testSettingsFromDesktopMenu(files) {
    if (!GLib.find_program_in_path('gnome-control-center')) {
        console.log('session test: no gnome-control-center, skipping the Settings check');
        return;
    }
    const oldDesktop = GLib.getenv('XDG_CURRENT_DESKTOP');
    const filesRect = files.get_frame_rect();
    GLib.setenv('XDG_CURRENT_DESKTOP', 'GNOME', true); // Settings refuses to run otherwise
    let settings = null;
    try {
        Gio.Subprocess.new(['gnome-control-center', '--gapplication-service'], Gio.SubprocessFlags.NONE);
        await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus',
            '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
            new GLib.Variant('(s)', ['org.gnome.Settings']), null, Gio.DBusCallFlags.NONE, -1, null)
            .deepUnpack()[0], 'Settings on the bus', 20000);
        const settingsApp = Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop');
        settingsApp.activate_full(-1, global.display.get_current_time_roundtrip());
        await waitFor(() => settingsApp.get_windows().length > 0, 'a Settings window', 20000);
        settings = settingsApp.get_windows()[0];
        await waitFor(() => painted(settings), 'Settings to show');
        await settle(800);

        const m0 = Main.layoutManager.monitors[0];
        settings.move_resize_frame(true, m0.x + 60, m0.y + 60, 800, 500);
        files.move_resize_frame(true, m0.x + 360, m0.y + 160, 800, 500);
        await settle(500);
        const menus = () => Main.layoutManager._bgManagers
            .map(m => m.backgroundActor?._backgroundMenu).filter(Boolean);
        for (const label of ['Change Background…', 'Display Settings']) {
            const fr = files.get_frame_rect();
            await click(fr.x + fr.width - 80, fr.y + fr.height - 60); // eslint-disable-line no-await-in-loop
            await waitFor(() => files.has_focus(), 'Files to take the focus'); // eslint-disable-line no-await-in-loop
            await moveTo(m0.x + m0.width - 40, m0.y + 300); // eslint-disable-line no-await-in-loop
            pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
            await Scripting.sleep(60); // eslint-disable-line no-await-in-loop
            pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
            await waitFor(() => menus().some(m => m.isOpen), 'the desktop menu'); // eslint-disable-line no-await-in-loop
            await settle(300); // eslint-disable-line no-await-in-loop
            const item = menus().find(m => m.isOpen)._getMenuItems().find(i => i.label?.text === label);
            check(item, `the desktop menu has "${label}"`);
            await click(...actorCenter(item)); // eslint-disable-line no-await-in-loop
            await waitFor(() => settings.has_focus(), `"${label}" to raise Settings`, 5000); // eslint-disable-line no-await-in-loop
            await settle(500); // eslint-disable-line no-await-in-loop
            check(!attentionSourceOf(settings) && !settings.demands_attention,
                `"${label}" raises the running Settings, no "is ready"`);
        }
        await screenshot('settings-from-desktop-menu');
    } finally {
        settings?.delete(global.get_current_time());
        files.move_resize_frame(true, filesRect.x, filesRect.y, filesRect.width, filesRect.height);
        files.activate(global.display.get_current_time_roundtrip());
        if (oldDesktop === null)
            GLib.unsetenv('XDG_CURRENT_DESKTOP');
        else
            GLib.setenv('XDG_CURRENT_DESKTOP', oldDesktop, true);
    }
    await settle(800);
}

// Shake to enlarge over a real app window: the big arrow shows above
// everything with the system cursor hidden, the focus stays, and the cursor
// comes back after.
async function testShakeOverApp(files) {
    const shaker = Main.shakeToLocate;
    check(!!shaker, 'shake to enlarge runs in the turtle session');
    const tracker = global.backend.get_cursor_tracker();
    const rect = painted(files) ? files.get_frame_rect() : Main.layoutManager.monitors[0];
    const y = rect.y + rect.height / 2;
    let x = rect.x + rect.width / 2 - 100;
    await moveTo(x, y);
    const focus = global.display.focus_window;
    for (let i = 0; i < 10; i++) {
        const dx = i % 2 === 0 ? 200 : -200;
        for (let s = 1; s <= 12; s++) {
            pointer.notify_absolute_motion(now(), x + dx * s / 12, y);
            await Scripting.sleep(8); // eslint-disable-line no-await-in-loop
        }
        x += dx;
    }
    check(shaker.active && !tracker.get_pointer_visible(),
        `shaking over ${painted(files) ? 'Files' : 'the desktop'} enlarges the pointer`);
    check(Main.uiGroup.get_last_child() === shaker.arrowActor, 'the arrow is above all chrome');
    await screenshot('shake-enlarged');
    await waitFor(() => !shaker.active, 'the arrow goes away after the shake', 2000);
    check(tracker.get_pointer_visible() && !shaker.cursorHidden, 'the system cursor is back');
    check(global.display.focus_window === focus, 'shaking doesn\'t change the focus');
}

// 7h. Clicking an app's notification brings up its window even when the app
// drops the click's activation token (Chromium, Electron apps): its late
// request for the focus, refused by mutter, raises it instead of bouncing
// its dock icon. A request from another app's window doesn't.
async function testNotificationRaisesWindow(files) {
    const appSystem = Shell.AppSystem.get_default();
    const filesApp = appSystem.lookup_app(`${FILES}.desktop`);
    const editorApp = appSystem.lookup_app(`${EDITOR}.desktop`);
    files.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => painted(files) && files.has_focus(), 'Files to be shown and focused');
    const monitor = vws.getMonitorOf(files);
    const home = vws.getWorkspaceOf(files);
    // Only the notification may count, not the click rule.
    const handler = Main.windowAttentionHandler;
    const clickWindow = handler.clickActivationWindow;
    handler.clickActivationWindow = 0;

    // Posts a notification from app; the first click on it makes Files ask
    // for the focus a little later with an old timestamp, as an app that
    // dropped the token does (mutter flags it instead).
    const clickNotification = async (app, label) => {
        vws.switchMonitor(monitor, vws.getCount(monitor) - 1, {animate: false});
        await waitFor(() => notPainted(files), `Files hidden before the ${label} notification`);
        await settle(500);
        const source = new MessageTray.Source({
            title: app.get_name(),
            icon: app.get_icon(),
            policy: MessageTray.NotificationPolicy.newForApp(app),
        });
        source.app = app; // like FdoNotificationDaemonSource
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({
            source,
            title: app.get_name(),
            body: `A ${label} notification`,
        });
        notification.connect('activated', () => {
            const stale = (global.display.get_last_user_time() - 5000) >>> 0;
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                files.activate(stale);
                return GLib.SOURCE_REMOVE;
            });
        });
        source.addNotification(notification);
        const banner = () => Main.messageTray._banner;
        await waitFor(() => banner()?.mapped && Main.messageTray._bannerBin.opacity === 255,
            `the ${label} notification banner`);
        await settle(400);
        await screenshot(`notification-${label}`);
        await click(...actorCenter(banner()));
        await waitFor(() => painted(files) || files.demands_attention,
            `Files to ask for the focus after the ${label} notification`, 5000);
        await settle(800);
        dumpState(`after the ${label} notification`);
    };

    await clickNotification(editorApp, 'other-app');
    check(!painted(files) && files.demands_attention && Main.dock.apps.hasAttention(filesApp),
        'after another app\'s notification, Files\' request only marks its dock icon');
    files.unset_demands_attention();
    await settle(300);

    await clickNotification(filesApp, 'own-app');
    check(painted(files) && files.has_focus() && vws.getActive(monitor) === home,
        'after its own notification, Files\' late request reveals and focuses it');
    check(!files.demands_attention && !Main.dock.apps.hasAttention(filesApp) && !attentionSourceOf(files),
        'no dock mark and no "is ready" for it');
    await screenshot('notification-raised');
    handler.clickActivationWindow = clickWindow;
}

function launchWithToken(argv) {
    // As a launcher (or another app) does: the app gets an activation token
    // and presents its existing window with it.
    const info = Gio.AppInfo.create_from_commandline(argv.join(' '), null,
        Gio.AppInfoCreateFlags.SUPPORTS_STARTUP_NOTIFICATION);
    info.launch([], global.create_app_launch_context(global.get_current_time(), -1));
}

export async function run() {
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    check(!Main.overview.visible, 'the session starts on the desktop, not the overview');
    await showOverview(false);
    // The test tool's helper quits after 30 idle seconds; this test is longer.
    await Scripting.disableHelperAutoExit();

    check(Main.sessionMode.currentMode === 'turtle', 'running the turtle session mode');
    vws = Main.virtualWorkspaces;
    check(vws && Main.dock && Main.dockDrop, 'workspaces, dock and dock drop are on');
    check(Main.appIndicators, 'app indicators are on');
    await waitFor(() => {
        const [owner] = Gio.DBus.session.call_sync('org.freedesktop.DBus',
            '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
            new GLib.Variant('(s)', ['org.kde.StatusNotifierWatcher']), null,
            Gio.DBusCallFlags.NONE, -1, null).deepUnpack();
        return owner;
    }, 'the shell to own the tray watcher name');

    const seat = global.stage.context.get_backend().get_default_seat();
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

    const monitorsChanged = new Promise(resolve => {
        const id = Main.layoutManager.connect('monitors-changed', () => {
            Main.layoutManager.disconnect(id);
            resolve();
        });
    });
    globalThis.turtleTestMonitor = MetaTest.TestMonitor.new(global.context, 1280, 800, 60.0);
    await monitorsChanged;
    await settle();
    check(display.get_n_monitors() === 2, 'two monitors');
    wm.connect('active-workspace-changed', () => realSwitches++);

    // A new virtual pointer can start in the hot corner.
    await moveTo(400, 400);
    await showOverview(false);

    // The test bus can't D-Bus-activate services: start the apps as
    // GApplication services, so dock clicks still go through their D-Bus
    // Activate (with an activation token) like in a real session.
    for (const [argv, name] of [
        [['nautilus', '--gapplication-service'], FILES],
        [['gnome-text-editor', '--gapplication-service'], EDITOR],
    ]) {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => Gio.DBus.session.call_sync('org.freedesktop.DBus',
            '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
            new GLib.Variant('(s)', [name]), null, Gio.DBusCallFlags.NONE, -1, null)
            .deepUnpack()[0], `${name} on the bus`, 20000);
    }

    global.settings.set_strv('favorite-apps',
        [`${FILES}.desktop`, `${EDITOR}.desktop`]);
    await settle(500);
    await screenshot('desktop');

    // 1. Open apps from the dock (startup tokens, like the real dock).
    await clickDockIcon(`${FILES}.desktop`);
    await waitFor(() => painted(windowOf(FILES)), 'Files to open from the dock', 20000);
    await settle(1000);
    dumpState('files opened');
    check(painted(windowOf(FILES)), 'Files opened from the dock is painted');
    check(realSwitches === 0, `no real workspace switch while opening Files (${realSwitches})`);

    await clickDockIcon(`${EDITOR}.desktop`);
    await waitFor(() => painted(windowOf(EDITOR)), 'Text Editor to open from the dock', 20000);
    await settle(1000);
    dumpState('editor opened');
    check(painted(windowOf(EDITOR)) && painted(windowOf(FILES)), 'both apps painted');
    check(realSwitches === 0, `no real workspace switch while opening Text Editor (${realSwitches})`);
    await screenshot('two-apps');

    const files = windowOf(FILES);
    const editor = windowOf(EDITOR);
    editor.move_to_monitor(1);
    await settle(500);
    check(editor.get_monitor() === 1 && files.get_monitor() === 0, 'Files on m0, Text Editor on m1');

    // 2. Super+PageDown on m0 (Files focused) hides only m0's windows.
    files.activate(global.get_current_time());
    await settle();
    await key(Clutter.KEY_Super_L, Clutter.KEY_Page_Down);
    await settle(600);
    dumpState('super+pagedown');
    await screenshot('m0-ws2');
    check(vws.getActive(0) === 1 && vws.getActive(1) === 0, 'Super+PageDown switches m0 only');
    {
        // The turtle panel: the clock on the left, no Activities button,
        // and the primary monitor's dots in the center.
        const {statusArea} = Main.panel;
        check(!statusArea.activities &&
            Main.panel._leftBox.contains(statusArea.dateMenu.container),
        'the clock is on the left, with no Activities button');
        const indicators = statusArea.workspaceIndicator._workspaceIndicators;
        const m0 = indicators.getMonitorGroup?.(0);
        const m1 = indicators.getMonitorGroup?.(1);
        check(m0 && !m1 && Math.abs(m0.adjustment.value - 1) < 0.01,
            `the center dots show m0 on workspace 2 (${m0?.adjustment.value})`);
    }
    check(notPainted(files), 'Files is no longer painted');
    check(painted(editor), 'Text Editor on m1 is still painted');

    await key(Clutter.KEY_Super_L, Clutter.KEY_Page_Up);
    await settle(600);
    check(vws.getActive(0) === 0 && painted(files), 'Super+PageUp brings Files back');

    // The panel look: clear, solid black behind maximized Files (Super+Up),
    // not for a maximized window on the other monitor, and slid away while
    // Files is fullscreen.
    {
        const look = Main.panelLook;
        const box = Main.layoutManager.panelBox;
        check(Main.panel.has_style_class_name('turtle-clear') && !look.solid,
            'the panel is clear on the desktop');
        editor.maximize();
        await settle(600);
        check(!look.solid, 'a maximized window on m1 leaves the panel clear');
        editor.unmaximize();
        files.activate(global.get_current_time());
        await settle();
        await key(Clutter.KEY_Super_L, Clutter.KEY_Up);
        await waitFor(() => files.maximized_horizontally && look.solid, 'Super+Up to maximize Files');
        await settle(600);
        await screenshot('maximized');
        check(true, 'maximized Files makes the panel solid');
        await key(Clutter.KEY_Super_L, Clutter.KEY_Down);
        await waitFor(() => !files.maximized_horizontally && !look.solid, 'Super+Down to restore Files');
        check(true, 'restoring Files clears the panel');
        files.make_fullscreen();
        await waitFor(() => look.slidAway && !box.visible, 'the panel to slide away for fullscreen Files');
        await settle(600);
        await screenshot('fullscreen');
        check(true, 'fullscreen Files slides the panel away');
        files.unmake_fullscreen();
        await waitFor(() => !look.slidAway && box.visible && box.translation_y === 0,
            'the panel to come back');
        await settle(600);
        check(true, 'leaving fullscreen brings the panel back');
    }

    // Drag Files by its titlebar onto the workspace indicator: a strip
    // drops below it, and releasing on the empty workspace moves Files to a new one
    // of m0. The pill on m1 stays shown for the whole drag.
    {
        const drop = Main.windowDrop;
        const pill = Main.workspacePills?.getPill(1);
        check(drop && pill?.button.mapped, 'window drops and a workspace pill on m1');
        files.activate(global.get_current_time());
        await settle();
        const f = files.get_frame_rect();
        const [sx, sy] = [f.x + 90, f.y + 20]; // the sidebar's "Files" title
        await moveTo(sx, sy);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(150);
        for (let i = 1; i <= 6; i++) {
            pointer.notify_absolute_motion(now(), sx, sy + 5 * i);
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(30);
        }
        await waitFor(() => drop.dragging, 'mutter to move Files', 3000);
        const glide = async ([fx, fy], [tx, ty]) => {
            for (let i = 1; i <= 20; i++) {
                pointer.notify_absolute_motion(now(), fx + (tx - fx) * i / 20, fy + (ty - fy) * i / 20);
                // eslint-disable-next-line no-await-in-loop
                await Scripting.sleep(20);
            }
        };
        const indicator = Main.panel.statusArea.workspaceIndicator;
        const [ix, iy] = indicator.get_transformed_position();
        const [iw, ih] = indicator.get_transformed_size();
        const at = [ix + iw / 2, iy + ih / 2];
        await glide([sx, sy + 30], at);
        await waitFor(() => drop.stripMonitor === 0, 'the strip to drop below the indicator', 2000);
        await settle(300);
        check(pill.isShown, 'the pill on m1 is shown during the drag');
        const thumbnails = drop.strip._thumbnails;
        const empty = thumbnails[thumbnails.length - 1];
        const newWs = thumbnails.length - 1;
        const [px, py] = empty.get_transformed_position();
        const [pw, ph] = empty.get_transformed_size();
        await glide(at, [px + pw / 2, py + ph / 2]);
        await waitFor(() => drop.strip.dropTarget?.index === newWs && !drop.strip.dropTarget.gap,
            'the empty workspace to be the drop target');
        await screenshot('window-drag-strip');
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await waitFor(() => vws.getWorkspaceOf(files) === newWs && !vws.isWindowShown(files),
            'Files to move to the new workspace', 3000);
        await settle(600);
        check(vws.getActive(0) === 0 && notPainted(files) && drop.stripMonitor === -1,
            'Files dropped on the empty workspace moves to a new workspace; m0 stays');
        await screenshot('window-dropped');
        vws.switchMonitor(0, newWs, {animate: false});
        await waitFor(() => painted(files) && vws.getActive(0) === 0 && vws.getCount(0) === 2,
            'Files back on m0\'s first workspace');
        await settle(600);
        check(true, 'following it there, the empty workspace goes away');
    }

    // 3. Swipe on m1 only.
    await swipe(1, 1);
    dumpState('swipe m1');
    await screenshot('m1-swiped');
    check(vws.getActive(1) === 1 && vws.getActive(0) === 0, 'a swipe on m1 switches only m1');
    check(notPainted(editor) && painted(files), 'after the swipe only Text Editor is hidden');
    await swipe(1, -1);
    check(vws.getActive(1) === 0 && painted(editor), 'swiping back shows Text Editor again');

    // 4. Overview: one state, a workspace strip on each monitor; a swipe
    // there switches the monitor.
    await showOverview(true);
    const controls = Main.overview._overview.controls;
    const strips = [controls._thumbnailsBox,
        controls._workspacesDisplay._workspacesViews[1]._thumbnails];
    check(controls._stateAdjustment.upper === 1 &&
        strips.every(s => s.mapped && s.constructor.name === 'WorkspaceStrip'),
    'one-state overview with a workspace strip on each monitor');
    check(strips[0]._thumbnails.length === 2 && strips[1]._thumbnails.length === 2,
        'each strip shows its monitor\'s workspace and an empty one');
    await screenshot('overview');
    await swipe(0, 1);
    dumpState('overview swipe m0');
    check(vws.getActive(0) === 1 && vws.getActive(1) === 0, 'a swipe in the overview switches m0 only');
    await screenshot('overview-m0-ws2');
    await showOverview(false);
    check(notPainted(files) && painted(editor), 'after leaving the overview Files stays hidden');

    // 5. Activating a hidden window reveals its workspace: dock click.
    await clickDockIcon(`${FILES}.desktop`);
    await waitFor(() => painted(files), 'Files to be revealed by a dock click');
    await settle(500);
    check(vws.getActive(0) === 0 && display.focus_window === files,
        'a dock click on a hidden app reveals and focuses it');

    // 6. ... and the app presenting its own window with a startup token.
    editor.activate(global.get_current_time());
    await settle();
    await key(Clutter.KEY_Super_L, Clutter.KEY_Page_Down);
    await settle(600);
    check(notPainted(editor), 'Text Editor hidden on m1');
    const switchesBefore = realSwitches;
    const note = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-session-note.txt']);
    GLib.file_set_contents(note, 'hello\n');
    launchWithToken(['gnome-text-editor', note]);
    // mutter either activates the window (valid token) or marks it as
    // demanding attention (the shell then shows "is ready", which
    // activates it when clicked). Both must end with it revealed.
    await waitFor(() => painted(editor) || editor.demands_attention,
        'Text Editor to present itself or demand attention', 20000);
    dumpState('editor presented');
    if (!painted(editor)) {
        console.log('session test: the token was refused (demands attention); activating as the "is ready" notification does');
        Main.activateWindow(editor);
    }
    await waitFor(() => painted(editor), 'Text Editor to be revealed');
    await settle(1000);
    check(vws.getActive(1) === 0, 'the app presenting its hidden window reveals m1 ws 1');
    check(realSwitches - switchesBefore <= 1, `at most one stray switch (${realSwitches - switchesBefore})`);
    check(wm.get_active_workspace_index() === 0, 'STAGE is active');

    // 7. The dock still takes clicks after all of this.
    await key(Clutter.KEY_Super_L, Clutter.KEY_Page_Down);
    await settle(600);
    await clickDockIcon(`${EDITOR}.desktop`);
    await waitFor(() => painted(editor) && display.focus_window === editor,
        'a dock click to focus Text Editor');
    check(true, 'the dock takes clicks');

    // 7b. The dock lists every running app; its dot is dimmed while none of
    // its windows is on screen, and a click brings the app here (pinned or not).
    const dockItem = id => Main.dock.getAppItems().find(i => i.app.get_id() === `${id}.desktop`);
    // (all its dots dimmed: no window on screen)
    const dimmed = id => dockItem(id)?.icon._turtleDots.get_children().every(d => d.opacity < 255);
    global.settings.set_strv('favorite-apps', [`${FILES}.desktop`]);
    await settle(800);
    check(dockItem(EDITOR) && !dimmed(EDITOR) && !dimmed(FILES),
        'unpinned Text Editor is listed while on screen, with a normal dot');
    vws.switchMonitor(1, 1, {animate: false});
    await settle(800);
    check(dockItem(EDITOR) && dimmed(EDITOR),
        'it stays in the dock with a dimmed dot when its workspace is switched away');
    vws.switchMonitor(0, 1, {animate: false});
    await settle(800);
    dumpState('both monitors on ws 2');
    await screenshot('dock-dimmed');
    check(dockItem(FILES) && dimmed(FILES), 'pinned Files stays, with a dimmed dot');
    await clickDockIcon(`${FILES}.desktop`);
    await waitFor(() => painted(files) && display.focus_window === files,
        'a dock click to bring Files back');
    await settle(800);
    check(vws.getActive(0) === 0 && !dimmed(FILES), 'the click jumps to Files and its dot is normal again');
    await clickDockIcon(`${EDITOR}.desktop`);
    await waitFor(() => painted(editor) && display.focus_window === editor,
        'a dock click to bring unpinned Text Editor back');
    await settle(800);
    check(vws.getActive(1) === 0 && !dimmed(EDITOR),
        'the click jumps to Text Editor and its dot is normal again');
    global.settings.set_strv('favorite-apps', [`${FILES}.desktop`, `${EDITOR}.desktop`]);
    await settle(800);

    await testAppDropOnWorkspaces();
    await testSpotlightDropOnStrip();
    await testAppDropStaysQuiet(files);
    await testSettingsFromDesktopMenu(files);
    await testShakeOverApp(files);
    await testNotificationRaisesWindow(files);

    // 8. Drag a file from Files onto Text Editor's dock icon.
    const dropFile = GLib.build_filenamev([GLib.get_home_dir(), 'turtle-drop.txt']);
    GLib.file_set_contents(dropFile, 'dropped\n');
    files.activate(global.get_current_time());
    await settle(2000);
    await screenshot('files-with-file');
    // The only item of the grid view: top left of the content area.
    const frame = files.get_frame_rect();
    const [sx, sy] = [frame.x + 245, frame.y + 115];
    const target = Main.dock.getAppItems().find(i => i.app.get_id() === `${EDITOR}.desktop`);
    check(target, 'Text Editor is in the dock for the drop');
    const [tx, ty] = [target.rect.x + target.rect.width / 2, target.rect.y + target.rect.height / 2];
    await moveTo(sx, sy);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await Scripting.sleep(150);
    for (let i = 1; i <= 30; i++) {
        pointer.notify_absolute_motion(now(), sx + (tx - sx) * i / 30, sy + (ty - sy) * i / 30);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(30);
    }
    await Scripting.sleep(600);
    await screenshot('drag-over-dock');
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await waitFor(() => display.list_all_windows().some(w =>
        w.get_wm_class() === EDITOR && w.get_title()?.includes('turtle-drop')),
    'Text Editor to open the dropped file', 15000);
    await settle(1000);
    check(true, 'a file dragged from Files onto the dock opens in Text Editor');

    // 9. Pinned folders with real Files: a file dragged from Files onto a
    // folder icon moves there (Files does the move), and back out of the
    // folder's popup into Files.
    const pinned = GLib.build_filenamev([GLib.get_tmp_dir(), 'turtle-pinned']);
    GLib.spawn_command_line_sync(`rm -rf ${pinned}`);
    GLib.mkdir_with_parents(pinned, 0o755);
    const pinnedUri = Gio.File.new_for_path(pinned).get_uri();
    const turtleSettings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    turtleSettings.set_strv('dock-folders', [pinnedUri]);
    const folderIcon = () => Main.dock.folders?.getFolderItems()
        .find(i => i.child.uri === pinnedUri)?.child;
    await waitFor(() => folderIcon() && Main.dockFolders?.available, 'the pinned folder and its popup');
    const folderAt = () => {
        const r = Main.dock.itemRect(folderIcon().get_parent());
        return [r.x + r.width / 2, r.y + r.height / 2];
    };
    const dragTo = async ([fx, fy], to, shotName = null) => {
        await moveTo(fx, fy);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(150);
        for (let i = 1; i <= 30; i++) {
            const [x, y] = to();
            pointer.notify_absolute_motion(now(), fx + (x - fx) * i / 30, fy + (y - fy) * i / 30);
            // eslint-disable-next-line no-await-in-loop
            await Scripting.sleep(30);
        }
        await Scripting.sleep(600);
        if (shotName)
            await screenshot(shotName);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const moved = GLib.build_filenamev([pinned, 'turtle-drop.txt']);
    files.activate(global.get_current_time());
    await settle(1500);
    await dragTo([sx, sy], folderAt);
    await waitFor(() => GLib.file_test(moved, GLib.FileTest.EXISTS) &&
        !GLib.file_test(dropFile, GLib.FileTest.EXISTS), 'Files to move the file into the folder', 15000);
    check(true, 'a file dragged from Files onto a pinned folder moves into it');

    await settle(1000);
    await click(...folderAt());
    await waitFor(() => Main.dockFolders._shown, 'the folder popup');
    await settle(800);
    await screenshot('folder-popup');
    const popupFrame = Main.dockFolders.window.get_frame_rect();
    // The only item: the first cell (see the helper's popup metrics).
    const cellAt = [popupFrame.x + 12 + 52, popupFrame.y + 12 + 40 + 56];
    const filesFrame = files.get_frame_rect();
    // Onto "Home" in the Files sidebar (the empty view's status page
    // doesn't take drops).
    await dragTo(cellAt, () => [filesFrame.x + 60, filesFrame.y + 69], 'drag-out-of-popup');
    // Files, as the drop target, chooses copy or move itself.
    await waitFor(() => GLib.file_test(dropFile, GLib.FileTest.EXISTS),
        'the file to arrive in Home', 15000);
    await settle(500);
    check(true, 'a file dragged from the popup into Files arrives there ' +
        `(${GLib.file_test(moved, GLib.FileTest.EXISTS) ? 'copied' : 'moved'} by Files)`);
    if (Main.dockFolders.isOpen)
        Main.dockFolders.close();

    // 9a. A folder opened from the popup while Files waits on another
    // workspace: Files comes up with it, with no dock mark or "is ready".
    // The popup's click reaches the shell as a helper message, not an
    // event, so the launch needs the click's time (userTime() in
    // dockPlaces.js); launched with 0, mutter refuses Files. The click rule
    // (windowAttentionHandler.js) is off here: it would raise Files anyway.
    {
        const sub = GLib.build_filenamev([pinned, 'turtle-sub']);
        GLib.mkdir_with_parents(sub, 0o755);
        const filesApp = Shell.AppSystem.get_default().lookup_app(`${FILES}.desktop`);
        const filesList = () => display.list_all_windows().filter(w =>
            w.get_wm_class() === FILES && w.get_window_type() === 0);
        const filesBefore = new Set(filesList());
        const handler = Main.windowAttentionHandler;
        const clickWindow = handler.clickActivationWindow;
        handler.clickActivationWindow = 0;
        try {
            vws.switchMonitor(0, vws.getCount(0) - 1, {animate: false});
            await waitFor(() => !vws.isWindowShown(files) && !files.has_focus(),
                'Files hidden on another workspace');
            await settle(500);
            await click(...folderAt());
            await waitFor(() => Main.dockFolders._shown, 'the folder popup');
            await settle(1000);
            await screenshot('folder-popup-sub');
            const frame = Main.dockFolders.window.get_frame_rect();
            // The newest item first: the new folder.
            await click(frame.x + 12 + 52, frame.y + 12 + 40 + 56);
            await waitFor(() => {
                const focus = display.focus_window;
                return focus?.get_wm_class() === FILES && painted(focus);
            }, 'Files to come up with the folder', 15000);
            await settle(1000);
            await screenshot('folder-from-popup');
            const shown = display.focus_window;
            check(!filesList().some(w => w.demands_attention) &&
                !Main.dock.apps.hasAttention(filesApp) &&
                !Main.messageTray.getSources().some(src => src._window?.get_wm_class() === FILES),
            `a folder opened from the popup brings Files up ("${shown.get_title()}"; ` +
                'no dock mark, no "is ready")');
        } finally {
            handler.clickActivationWindow = clickWindow;
        }
        for (const w of filesList().filter(w => !filesBefore.has(w)))
            w.delete(global.display.get_current_time_roundtrip());
        await waitFor(() => filesList().length === filesBefore.size, 'the new Files window to close');
        files.activate(global.display.get_current_time_roundtrip());
        await waitFor(() => files.has_focus() && painted(files), 'Files back');
        await settle(500);
    }

    // 9b. The trash with real Files: it shows when it is full; a click opens
    // it in a Files window, a click again (after another window took the
    // focus) raises that window instead of opening another.
    const trash = Main.dock.folders?.places?.trash;
    check(trash, 'the trash is in the dock');
    check(Gio.Vfs.get_default().get_supported_uri_schemes().includes('trash'),
        'gvfs handles trash:/// in the shell');
    // Through Files, like a drop on the trash (the dock helper calls it):
    // Files and gvfs share the test bus's data dir, the shell has its own.
    const trashed = GLib.build_filenamev([GLib.get_home_dir(), 'turtle-trashed.txt']);
    GLib.file_set_contents(trashed, 'trash me\n');
    // Async: Files may need the compositor (us) before it answers.
    await new Promise((resolve, reject) => Gio.DBus.session.call('org.gnome.Nautilus',
        '/org/gnome/Nautilus/FileOperations2', 'org.gnome.Nautilus.FileOperations2', 'TrashURIs',
        new GLib.Variant('(asa{sv})', [[Gio.File.new_for_path(trashed).get_uri()], {}]),
        null, Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
            try {
                conn.call_finish(res);
                resolve();
            } catch (e) {
                reject(e);
            }
        }));
    await waitFor(() => trash.itemCount > 0, 'the trash icon to see the trashed file');
    check(trash._gicon.get_names()[0] === 'user-trash-full', 'the trash icon shows it is full');
    const filesWindows = () => display.list_all_windows().filter(w =>
        w.get_wm_class() === FILES && w.get_window_type() === 0);
    const clickTrash = async () => {
        if (!Main.dock.isShown) {
            Main.dock.revealForDrag();
            await waitFor(() => Main.dock.isShown, 'the dock to reveal');
            await settle(400);
        }
        const r = Main.dock.itemRect(trash.get_parent());
        await click(r.x + r.width / 2, r.y + r.height / 2);
    };
    const before = new Set(filesWindows());
    const windowsBefore = before.size;
    await clickTrash();
    await waitFor(() => filesWindows().length === windowsBefore + 1, 'a Files window of the trash', 15000);
    const trashWindow = filesWindows().find(w => !before.has(w));
    await waitFor(() => painted(trashWindow) && trashWindow.has_focus(), 'the trash window to show');
    await settle(800);
    await screenshot('trash-window');
    check(true, `a click on the trash opens it in Files ("${trashWindow.get_title()}")`);
    editor.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => editor.has_focus(), 'Text Editor to take the focus');
    await clickTrash();
    await waitFor(() => trashWindow.has_focus(), 'the trash window to be raised', 10000);
    await settle(500);
    check(filesWindows().length === windowsBefore + 1,
        'a click on the trash again raises its Files window (no second window)');
    trashWindow.delete(global.get_current_time());
    await waitFor(() => filesWindows().length === windowsBefore, 'the trash window to close');

    // 10. Spotlight: Super+Space on the focused window's monitor, type,
    // Enter brings the running Text Editor back (revealing its workspace).
    files.activate(global.display.get_current_time_roundtrip());
    await settle(500);
    const spotlight = Main.spotlight;
    check(spotlight, 'Spotlight is on in the turtle mode');
    await key(Clutter.KEY_Super_L, Clutter.KEY_space);
    await waitFor(() => spotlight.isOpen, 'Super+Space to open Spotlight');
    const box = spotlight._box.get_transformed_extents();
    const filesMonitor = Main.layoutManager.monitors[files.get_monitor()];
    check(box.get_x() >= filesMonitor.x && box.get_x() < filesMonitor.x + filesMonitor.width,
        'Spotlight opens on the monitor of the focused window');
    for (const ch of 'text editor')
        await key(Clutter.unicode_to_keysym(ch.codePointAt(0))); // eslint-disable-line no-await-in-loop
    await settle(300);
    await screenshot('spotlight');
    check(spotlight._results[0]?.app.get_id() === `${EDITOR}.desktop`,
        `"text editor" finds Text Editor first (${spotlight._results.map(r => r.app.get_id())})`);
    await key(Clutter.KEY_Return);
    await waitFor(() => !spotlight.isOpen && global.display.focus_window === editor && painted(editor),
        'Enter to bring Text Editor back');
    check(true, 'Enter in Spotlight brings the running Text Editor to the front');
    await settle(500);

    // 11. Turtle controls.
    await testControls();

    // 12. Turtle Extensions.
    await testExtensions();
    await screenshot('end');

    dumpState('end');
    check(wm.get_active_workspace_index() === 0, 'STAGE is still active at the end');
    for (const w of [files, editor])
        w.delete(global.get_current_time());
    await settle(500);
    console.log('session test: all checks passed');
}
