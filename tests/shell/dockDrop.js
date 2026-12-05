/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

// turtle-shell: checks dropping files on dock icons (js/ui/dockDrop.js) in a
// headless shell, with real GTK4 drags driven by virtual input devices.
//
// The X11 part needs Xwayland (no --no-x11) and MUTTER_WM_CLASS_FILTER, which
// gnome-shell-test-tool sets, unset in a --wrap script; then set
// TURTLE_DOCK_DROP_X11=1.
// TURTLE_DOCK_DROP_WINDOW_TYPE=<Meta.WindowType name> overrides the helper's
// window type (for comparing types).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as DockDrop from 'resource:///org/gnome/shell/ui/dockDrop.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

export var METRICS = {};

const SOURCE_SCRIPT = GLib.filename_from_uri(
    GLib.Uri.resolve_relative(import.meta.url, 'dockDropSource.js', GLib.UriFlags.NONE))[0];
const ACCEPT_ID = 'turtle-drop-accept.desktop';
const REJECT_ID = 'turtle-drop-reject.desktop';
const TEST_FILE = '/tmp/turtle-dock-drop-test.txt';
const TEST_URI = Gio.File.new_for_path(TEST_FILE).get_uri();

function check(condition, message) {
    if (!condition)
        throw new Error(`dockDrop test failed: ${message}`);
    console.log(`dockDrop test ok: ${message}`);
}

async function waitFor(predicate, message, timeoutMs = 5000) {
    const end = GLib.get_monotonic_time() + timeoutMs * 1000;
    while (!predicate()) {
        if (GLib.get_monotonic_time() > end)
            throw new Error(`dockDrop test failed: timed out waiting for ${message}`);
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(50);
    }
}

function describe(actor) {
    return actor ? `${actor.constructor.$gtype?.name ?? actor.constructor.name}(${actor.name ?? ''})` : 'null';
}

function pick(x, y) {
    return global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
}

function writeDesktopFile(id, exec) {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    GLib.mkdir_with_parents(dir, 0o755);
    GLib.file_set_contents(GLib.build_filenamev([dir, id]), [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${id.replace('.desktop', '')}`,
        `Exec=${exec}`,
        'Icon=text-x-generic',
        '',
    ].join('\n'));
}

// Starts a dockDropSource.js client and collects its stdout lines.
async function spawnSource(backend) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('GDK_BACKEND', backend, true);
    launcher.setenv('GSK_RENDERER', 'cairo', true);
    launcher.setenv('GTK_A11Y', 'none', true);
    const argv = ['gjs', '-m', SOURCE_SCRIPT, TEST_FILE];

    let client = null, proc;
    if (backend === 'wayland') {
        client = Meta.WaylandClient.new_subprocess(global.context, launcher, argv);
        proc = client.get_subprocess();
    } else {
        proc = launcher.spawnv(argv);
    }

    const source = {proc, lines: [], window: null};
    const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
    const read = () => stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line = null;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch {}
        if (line === null)
            return;
        console.log(`dockDrop test: ${backend} ${line}`);
        source.lines.push(line);
        read();
    });
    read();

    const id = global.display.connect('window-created', (_d, window) => {
        const ours = client
            ? window.get_client_type() === Meta.WindowClientType.WAYLAND && client.owns_window(window)
            : window.get_client_type() === Meta.WindowClientType.X11 &&
              (window.get_pid() === Number(proc.get_identifier()) ||
               window.get_title() === 'turtle-dock-drop-source');
        if (ours)
            source.window = window;
    });
    try {
        await waitFor(() => source.window && source.lines.includes('SRC ready'),
            `the ${backend} drag source`, 15000);
    } finally {
        global.display.disconnect(id);
    }
    await Scripting.sleep(500);
    return source;
}

function center(rect) {
    return [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)];
}

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this.x = 0;
        this.y = 0;
    }

    async move(x, y, delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        this.x = x;
        this.y = y;
        await Scripting.sleep(delay);
    }

    async button(pressed) {
        this.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await Scripting.sleep(150);
    }

    async click(x, y) {
        await this.move(x, y, 200);
        await this.button(true);
        await this.button(false);
    }

    // Drags from the middle of a source window to (x, y). `during` runs
    // halfway, `atTarget` just before the release.
    async drag(window, target, {during, atTarget} = {}) {
        const [sx, sy] = center(window.get_frame_rect());
        window.activate(global.get_current_time());
        await Scripting.sleep(200);
        await this.move(sx - 4, sy, 80);
        await this.move(sx, sy, 150);
        console.log(`dockDrop test: drag from (${sx},${sy}) pick=${describe(pick(sx, sy))}`);
        await this.button(true);
        for (let i = 1; i <= 5; i++)
            await this.move(sx + i * 6, sy + i * 6); // eslint-disable-line no-await-in-loop
        const [x0, y0] = [this.x, this.y];
        const steps = 25;
        for (let i = 1; i <= steps; i++) {
            // eslint-disable-next-line no-await-in-loop
            await this.move(x0 + (target()[0] - x0) * i / steps, y0 + (target()[1] - y0) * i / steps);
            if (i === 12 && during)
                await during(); // eslint-disable-line no-await-in-loop
        }
        await this.move(...target(), 400);
        await atTarget?.();
        await this.button(false);
        await Scripting.sleep(600);
    }
}

/** @returns {void} */
export async function run() {
    /* eslint-disable no-await-in-loop */
    console.log(`dockDrop test: start (starting up: ${Main.layoutManager._startingUp})`);
    if (Main.layoutManager._startingUp) {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    await Scripting.sleep(1000);

    // The first absolute motion of a new virtual pointer can land on a
    // screen edge and trip the hot corner; warm it up in the middle.
    const input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    for (let i = 0; i < 3; i++)
        await input.move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2, 150);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.animationInProgress && !Main.overview.visible,
            'the overview to hide');
    }

    // Gated by the session mode: stock modes don't get it.
    check(Main.sessionMode.currentMode !== 'turtle' && Main.dockDrop === null &&
        Main.sessionMode.dockFileDrop === false,
    `no dock drop in the '${Main.sessionMode.currentMode}' session mode`);

    // Two test apps: one opens files, one doesn't.
    GLib.file_set_contents(TEST_FILE, 'turtle\n');
    writeDesktopFile(ACCEPT_ID, 'true %U');
    writeDesktopFile(REJECT_ID, 'true');
    const appSystem = Shell.AppSystem.get_default();
    await waitFor(() => appSystem.lookup_app(ACCEPT_ID) && appSystem.lookup_app(REJECT_ID),
        'the test apps to be installed', 20000);
    const acceptApp = appSystem.lookup_app(ACCEPT_ID);
    const rejectApp = appSystem.lookup_app(REJECT_ID);
    check(DockDrop.canOpenFiles(acceptApp) && !DockDrop.canOpenFiles(rejectApp),
        'canOpenFiles() tells the test apps apart');
    global.settings.set_strv('favorite-apps', [ACCEPT_ID, REJECT_ID]);

    const {dock} = Main;
    const itemFor = app => dock.getAppItems().find(i => i.app === app);
    await waitFor(() => itemFor(acceptApp) && itemFor(rejectApp) && dock.isShown &&
        dock.translation_y === 0, 'the test apps in the dock');
    await Scripting.waitLeisure();

    // Turn it on as the turtle mode would.
    Main.sessionMode.dockFileDrop = true;
    const typeName = GLib.getenv('TURTLE_DOCK_DROP_WINDOW_TYPE');
    const windowType = typeName ? Meta.WindowType[typeName] : undefined;
    const dockDrop = new DockDrop.DockDrop(dock, {windowType});
    await waitFor(() => dockDrop.window && dockDrop._ready, 'the helper window', 15000);
    const helper = dockDrop.window;
    const helperActor = helper.get_compositor_private();
    const state = () => `shownOnce=${dockDrop._shownOnce} showing=${helper.showing_on_its_workspace()} ` +
        `hidden=${helper.is_hidden()} actor.visible=${helperActor.visible} ` +
        `frame=${JSON.stringify(helper.get_frame_rect())} buffer=${JSON.stringify(helper.get_buffer_rect())}`;
    try {
        await waitFor(() => dockDrop._shownOnce && !dockDrop.mapped, 'the helper window to map once', 5000);
    } finally {
        console.log(`dockDrop test: helper ${state()}`);
    }
    await Scripting.sleep(300);
    const rectStr = r => `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    const helperOnDash = () => rectStr(helper.get_frame_rect()) === rectStr(dock.dashRect);
    await waitFor(helperOnDash, 'the helper to cover the dash');
    check(helper.get_window_type() === (windowType ?? Meta.WindowType.UTILITY),
        `helper window type is ${helper.get_window_type()}`);
    check(helperOnDash(), `helper window is exactly on the dash (${rectStr(helper.get_frame_rect())})`);

    // Out of every window list, never focused.
    const trackerApp = Shell.WindowTracker.get_default().get_window_app(helper);
    check(helper.skip_taskbar, 'helper window is skip-taskbar (overview, alt-tab, app windows)');
    check(!appSystem.get_running().includes(trackerApp),
        `helper's tracker app (${trackerApp?.id}) is not running`);
    // altTab.js's getWindows(): the tab list minus skip-taskbar windows.
    const switcherWindows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
        .filter(w => !w.skip_taskbar);
    check(!switcherWindows.includes(helper), 'helper window is not in the alt-tab list');
    check(!dock.getAppItems().some(i => i.app === trackerApp),
        'helper app is not in the dock');
    check(!helper.has_focus() && !helper.appears_focused, 'helper window has no focus');
    check(helperActor.get_parent() === dockDrop._holder &&
        dockDrop._holder.get_previous_sibling() === dock,
    'helper actor is adopted into a holder right above the dock');

    // Idle: unmapped, so the dock gets clicks.
    // Running apps (like the drag sources' window-backed app) move the
    // icons around, so look them up when needed.
    const acceptItem = itemFor(acceptApp);
    const acceptAt = () => center(itemFor(acceptApp).rect);
    const rejectAt = () => center(itemFor(rejectApp).rect);
    let [ax, ay] = acceptAt();
    check(!dockDrop.mapped && !helperActor.visible, 'helper is unmapped while idle');
    check(acceptItem.item.contains(pick(ax, ay)),
        `idle pick over a dock icon hits the icon (${describe(pick(ax, ay))})`);

    const activated = [];
    acceptApp.activate = () => activated.push(acceptApp.id);
    await input.click(ax, ay);
    await Scripting.sleep(300);
    check(activated.length === 1, 'a click on a dock icon activates its app');
    if (Main.overview.visible)
        Main.overview.hide();

    // Stub the launch.
    const drops = [];
    dockDrop._launchApp = (app, uris) => drops.push({app: app.id, uris});
    const hovers = [];
    dockDrop.connect('hover-changed', (_d, app, accepts) =>
        hovers.push(`${app?.id ?? null}:${accepts}`));

    global.backend.get_dnd().connect('dnd-enter', () => console.log('dockDrop test: dnd-enter'));
    global.backend.get_dnd().connect('dnd-leave', () => console.log('dockDrop test: dnd-leave'));
    const source = await spawnSource('wayland');
    source.window.move_frame(true, monitor.x + 100, monitor.y + 100);
    // Its window-backed app joins the dock, which grows; the helper follows.
    await waitFor(() => dock.getAppItems().length === 3 && helperOnDash(),
        'the helper to follow the dash', 3000);
    check(helperOnDash(),
        `helper follows the dash when an app is added (${rectStr(helper.get_frame_rect())})`);

    // 1. Wayland drag onto an app that opens files.
    let during = {};
    await input.drag(source.window, acceptAt, {
        atTarget: () => {
            [ax, ay] = acceptAt();
            during = {
                mapped: dockDrop.mapped,
                pick: pick(ax, ay),
                hover: dockDrop._hover?.app,
                iconHover: itemFor(acceptApp).icon.hover,
            };
        },
    });
    console.log(`dockDrop test: during drag pick=${describe(during.pick)}`);
    check(during.mapped && dockDrop._holder.contains(during.pick),
        'helper is mapped over the dock during a drag');
    check(during.hover === acceptApp && during.iconHover, 'the hovered icon is highlighted');
    await waitFor(() => drops.length === 1, 'the drop');
    check(drops[0].app === ACCEPT_ID && drops[0].uris.length === 1 &&
        drops[0].uris[0] === TEST_URI, `drop opens ${TEST_URI} with ${ACCEPT_ID}`);
    await waitFor(() => source.lines.some(l => l.startsWith('SRC drag-end')), 'drag-end');
    check(source.lines.includes('SRC drag-end delete=false action=1'),
        'the source sees a completed copy (no delete)');
    check(!itemFor(acceptApp).icon.hover, 'the highlight is cleared after the drop');
    await waitFor(() => !dockDrop.mapped && !helperActor.visible, 'the helper to unmap');

    // 2. An app that can't open files: hover feedback, no drop.
    source.lines.length = 0;
    hovers.length = 0;
    await input.drag(source.window, rejectAt);
    await waitFor(() => source.lines.some(l => l.startsWith('SRC drag-end')), 'drag-end');
    check(hovers.includes(`${REJECT_ID}:false`), 'hovering it reports a refusing app');
    check(drops.length === 1 && source.lines.includes('SRC drag-end delete=false action=0'),
        'dropping on an app that cannot open files does nothing');
    await waitFor(() => !dockDrop.mapped && !helperActor.visible, 'the helper to unmap');

    // 3. Clicks still work after drags.
    [ax, ay] = acceptAt();
    check(itemFor(acceptApp).item.contains(pick(ax, ay)), 'after drags the pick hits the icon again');
    await input.click(ax, ay);
    await Scripting.sleep(300);
    check(activated.length === 2, 'clicks still reach the dock after drags');
    if (Main.overview.visible)
        Main.overview.hide();
    await Scripting.sleep(500);

    // 4. The overview opened mid-drag.
    source.lines.length = 0;
    await input.drag(source.window, acceptAt, {
        during: async () => {
            Main.overview.show();
            await Scripting.sleep(1200);
        },
    });
    await waitFor(() => drops.length === 2, 'the drop in the overview');
    check(drops[1].app === ACCEPT_ID, 'a drop on the dock works in the overview');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible && dock.isShown && dock.translation_y === 0,
        'the overview to hide');

    // 5. A window covering the dock: the dock hides; dragging to the bottom
    // edge reveals it, and the drop lands on the icon.
    const cover = await spawnSource('wayland');
    cover.window.move_resize_frame(true, monitor.x, monitor.y + monitor.height / 2,
        monitor.width, monitor.height / 2);
    await input.move(monitor.x + monitor.width / 2, monitor.y + 50, 200); // off the dock
    await waitFor(() => !dock.isShown, 'the dock to hide behind a window');
    source.window.raise();
    await Scripting.sleep(300);
    const bottom = monitor.y + monitor.height - 1;
    await input.drag(source.window, () => [acceptAt()[0], dock.isShown ? acceptAt()[1] : bottom], {
        during: async () => {
            await input.move(acceptAt()[0], bottom, 300);
            await waitFor(() => dock.isShown, 'the dock to reveal mid-drag', 2000);
            await Scripting.sleep(400);
        },
    });
    await waitFor(() => drops.length === 3, 'the drop on a revealed dock');
    check(drops[2].app === ACCEPT_ID, 'a drag to the bottom edge reveals the dock for a drop');

    // 6. XWayland source.
    if (GLib.getenv('TURTLE_DOCK_DROP_X11') === '1') {
        const x11 = await spawnSource('x11');
        x11.window.move_frame(true, monitor.x + 500, monitor.y + 100);
        await Scripting.sleep(500);
        // The dock is shown again once the pointer has left it.
        cover.window.minimize();
        await waitFor(() => dock.isShown && dock.translation_y === 0, 'the dock to show');

        await input.drag(x11.window, acceptAt);
        await waitFor(() => drops.length === 4, 'the X11 drop', 3000);
        check(drops[3].app === ACCEPT_ID && drops[3].uris[0] === TEST_URI,
            'an X11 drag drops on the dock');

        // A window under the dock (hidden by the overview) must not win.
        cover.window.unminimize();
        await Scripting.sleep(500);
        await input.drag(x11.window, acceptAt, {
            during: async () => {
                Main.overview.show();
                await Scripting.sleep(1200);
            },
        });
        await waitFor(() => drops.length === 5, 'the X11 drop in the overview', 3000);
        check(drops[4].app === ACCEPT_ID,
            'an X11 drop on the dock in the overview beats the window below it');
        Main.overview.hide();
        await Scripting.sleep(800);
        x11.proc.force_exit();
    } else {
        console.log('dockDrop test: X11 part skipped (set TURTLE_DOCK_DROP_X11=1)');
    }

    delete acceptApp.activate;
    source.proc.force_exit();
    cover.proc.force_exit();
    dockDrop.destroy();
    check(helperActor.get_parent() === global.window_group,
        'destroy() hands the helper window back to the window group');
    await Scripting.sleep(500);
    console.log('dockDrop test: all checks passed');
}
