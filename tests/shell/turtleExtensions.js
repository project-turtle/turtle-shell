// turtle-shell: checks Turtle Extensions (js/ui/turtle/extensions/)
// headless:
//  - controls going away at runtime (Phase 1 hardening): an extension's
//    control is unregistered 3 times with its quick settings menu, its top
//    bar dropdown, its context menu and an Edit Mode drag open, leaving no
//    actors, menus or grabs behind;
//  - manifests and control ids;
//  - .turtle-ext installs (renamed ZIPs): flat and one-folder archives;
//    .zip names, links, too many files, Zip Slip and API versions refused;
//    an upgrade keeps ctx.store and placements;
//  - linked folders: examples/pomodoro hot-reloaded 3 times (its timer.js
//    too), GObject classes of two extensions (and of each revision) with
//    their own GType names, a SyntaxError keeping the running revision,
//    stylesheets unloaded before revisions are deleted, Auto Reload after
//    an editor's atomic save;
//  - GitHub Releases (a local Soup.Server): latest, ETag 304, pinned tags
//    with SHA-256, digest mismatch, rate limits, updates (hot), an update
//    whose enable() fails rolling back, the crash guard (rollback after a
//    crash, the extension enabling at a crash turned off, Safe Mode);
//  - examples/vitals (an API 1.0 extension) in the top bar (real samples,
//    styles, the shell's shadow, a menu whose settings leave it open);
//  - API versions ("1.1"; the integer 1 is "1.0") and ctx.meters (API
//    1.1): every style, icon labels, models, colors, menu.addMeter() and
//    graphs; an install or update whose latest release needs a newer API
//    takes the newest one this shell runs;
//  - turtle-ext (gjs -m data/turtle-ext.js) over D-Bus;
//  - uninstalling forgets placements.
// Run with TURTLE_CONTROLS=1 TURTLE_PANEL=1 (tests/meson.build); user
// data/config/state must be test folders (vm-run-test.sh, turtlectl).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import * as AnimationUtils from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as ExtDBus from 'resource:///org/gnome/shell/ui/turtle/extensions/dbus.js';
import {CrashGuard} from 'resource:///org/gnome/shell/ui/turtle/extensions/manager.js';
import * as Categories from 'resource:///org/gnome/shell/ui/turtle/controls/categories.js';
import * as Manifest from 'resource:///org/gnome/shell/ui/turtle/extensions/manifest.js';

import {actorCenter as center, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('extensions test', {
    shotPrefix: 'extensions',
    pollMs: 20,
});

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const SRC = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent();
let controls, registry, manager, input, tmp;

const qs = () => Main.panel.statusArea.quickSettings;
const statusButton = id => Main.panel.statusArea[`turtle-control-${id}`] ?? null;

class Input {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    }

    async move([x, y], delay = 30) {
        this.pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(delay);
    }

    async click(point, button = Clutter.BUTTON_PRIMARY) {
        // A real motion first: the view under a still pointer may have been
        // replaced (reloads), and only motion picks again.
        await this.move([point[0] + 4, point[1] + 2], 60);
        await this.move(point, 200);
        this.pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.PRESSED);
        await Scripting.sleep(60);
        this.pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.RELEASED);
        await Scripting.sleep(200);
    }
}

// --- Files ---

function file(path) {
    return Gio.File.new_for_path(path);
}

function write(path, text) {
    const f = file(path);
    Manifest.ensureDir(f.get_parent());
    f.replace_contents(new TextEncoder().encode(text), null, false,
        Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

function read(path) {
    const [, bytes] = file(path).load_contents(null);
    return new TextDecoder().decode(bytes);
}

function exists(path) {
    return file(path).query_exists(null);
}

function manifestJson(id, version, extra = {}) {
    return JSON.stringify({id, name: `Test ${id}`, version, apiVersion: 1, entry: 'extension.js', ...extra});
}

// An extension with one control (in quick settings and the top bar).
function probeSource({controlId = 'probe', label = 'r1', fail = false} = {}) {
    return `
import GObject from 'gi://GObject';
import St from 'gi://St';

const Marker = GObject.registerClass(class Marker extends St.Widget {});

export default class {
    enable(ctx) {
        ${fail ? "throw new Error('enable failed on purpose');" : ''}
        this.marker = new Marker();
        this.handle = ctx.registerControl({
            id: '${controlId}', name: 'Probe', icon: 'dialog-information-symbolic',
            toggleable: true, hasMenu: true, hasSlider: true, hasShortText: true,
            hasStatusIcon: true, sliderValue: 0.5, placement: 'both', category: 'fun',
            activate: () => (this.handle.active = !this.handle.active),
            buildMenu: menu => {
                menu.addItem('Probe Item', () => {});
                menu.addToggle('Probe Toggle', false, () => {});
            },
            getContextSettings: () => [{type: 'toggle', label: 'Probe Setting', value: false, onChange: () => {}}],
        });
        this.handle.shortText = '${label}';
        ctx.store.set('enabledCount', ctx.store.get('enabledCount', 0) + 1);
        globalThis.turtleExtTest ??= {};
        globalThis.turtleExtTest['${controlId}'] = {gtype: Marker.$gtype.name, label: '${label}'};
    }

    disable() {
        this.marker.destroy();
    }
}
`;
}

// Builds ZIPs (python3 zipfile: links and odd names included).
const ZIP_SCRIPT = `
import json, stat, sys, zipfile
out, spec = sys.argv[1], json.load(open(sys.argv[2]))
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for e in spec:
        if 'symlink' in e:
            info = zipfile.ZipInfo(e['name'])
            info.create_system = 3
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            z.writestr(info, e['symlink'])
        else:
            z.writestr(e['name'], e['data'])
`;

async function run_(argv, {env = {}} = {}) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    launcher.unsetenv('G_DEBUG');
    for (const [k, v] of Object.entries(env))
        launcher.setenv(k, v, true);
    const proc = launcher.spawnv(argv);
    const [stdout, stderr] = await proc.communicate_utf8_async(null, null);
    return {ok: proc.get_successful(), status: proc.get_exit_status(), stdout, stderr};
}

async function makeZip(name, entries) {
    const out = `${tmp}/zips/${name}`;
    Manifest.ensureDir(file(`${tmp}/zips`));
    write(`${tmp}/zips/${name}.json`, JSON.stringify(entries));
    const r = await run_(['python3', '-I', `${tmp}/zip.py`, out, `${tmp}/zips/${name}.json`]);
    check(r.ok, `made ${name} (${r.stderr.trim()})`);
    return out;
}

function extensionZipEntries(id, version, {prefix = '', source = probeSource(), extra = [], manifest = {}} = {}) {
    return [
        {name: `${prefix}manifest.json`, data: manifestJson(id, version, manifest)},
        {name: `${prefix}extension.js`, data: source},
        ...extra,
    ];
}

async function expectReject(promise, pattern, message) {
    let error = null;
    try {
        await promise;
    } catch (e) {
        error = e;
    }
    check(error && pattern.test(error.message), `${message} (${error?.message ?? 'no error'})`);
}

// --- Test sandbox ---

function testSandbox() {
    const data = GLib.get_user_data_dir();
    const home = GLib.get_home_dir();
    // Never the user's own folders.
    check(data !== `${home}/.local/share` && GLib.get_user_config_dir() !== `${home}/.config` &&
        GLib.get_user_state_dir() !== `${home}/.local/state`,
    `user data/config/state are test folders (${data})`);
    if (data === `${home}/.local/share`)
        throw new Error('refusing to run against real user folders');
    check(manager, 'the Turtle Extension manager runs');
    check(exists(Manifest.paths.startup.get_path()), 'the crash guard wrote startup.json');
    const state = JSON.parse(read(Manifest.paths.startup.get_path()));
    check(state.running && state.startupInProgress && !state.safeMode, 'a normal start is recorded');
}

// --- Manifests ---

function testManifests() {
    const ok = Manifest.validate({id: 'com.example.ok', version: '1.0.0', apiVersion: 1});
    check(ok.entry === 'extension.js' && ok.compatible, 'a minimal manifest is valid');
    check(Array.isArray(ok.categories) && ok.categories.length === 0, 'categories are optional');
    const sorted = Manifest.validate({id: 'com.example.ok', version: '1.0.0', apiVersion: 1,
        categories: ['system', 3, 'network']});
    check(sorted.categories.join() === 'system,network', `categories keep the strings (${sorted.categories})`);
    // Which section of the Controls Palette: the control's own category,
    // else the manifest's first one the shell knows, else Other.
    check(Categories.categoryOf('com.x:a', ['fun', 'system']) === 'fun' &&
        Categories.categoryOf('com.x:a', [null, 'nope', 'utilities']) === 'utilities' &&
        Categories.categoryOf('com.x:a', ['nope']) === 'other' &&
        Categories.categoryOf('com.x:a', ['productivity']) === 'utilities' &&
        Categories.categoryOf('turtle.caffeine', ['fun']) === 'utilities',
    'a control\'s category: its own, its manifest\'s (old ids read as today\'s), else Other (built-in ones are fixed)');
    for (const id of ['Bad', 'a', 'x..y', '-ab', 'ab-', 'a/b', 'a b', 'x'.repeat(81)]) {
        let threw = false;
        try {
            Manifest.validate({id, version: '1.0.0', apiVersion: 1});
        } catch {
            threw = true;
        }
        check(threw, `the id "${id.slice(0, 12)}" is refused`);
    }
    for (const entry of ['../x.js', '/abs.js', 'a/../../x.js', 'x.txt']) {
        let threw = false;
        try {
            Manifest.validate({id: 'com.example.ok', version: '1.0.0', apiVersion: 1, entry});
        } catch {
            threw = true;
        }
        check(threw, `the entry "${entry}" is refused`);
    }
    check(!Manifest.validate({id: 'com.example.ok', version: '1.0.0', apiVersion: 2}).compatible,
        'apiVersion 2 is marked incompatible');

    // API versions: "major.minor"; the integer 1 is "1.0".
    check(Manifest.API_VERSION === '1.1', `this shell has API 1.1 (${Manifest.API_VERSION})`);
    const api = v => Manifest.validate({id: 'com.example.ok', version: '1.0.0', apiVersion: v});
    check(api(1).apiVersion === '1.0' && api(1).compatible, 'apiVersion 1 reads as "1.0" and runs');
    check(api('1.0').compatible && api('1.1').compatible, '"1.0" and "1.1" run');
    check(!api('1.2').compatible && !api('2.0').compatible && !api('0.9').compatible,
        'a newer minor, another major or an old major doesn\'t');
    check(Manifest.isApiCompatible('1.0', '1.5') && !Manifest.isApiCompatible('1.5', '1.3') &&
        Manifest.isApiCompatible('1.10', '1.12') && !Manifest.isApiCompatible('1.10', '1.9'),
    'a shell runs older minors of its major only (1.10 > 1.9)');
    check(/needs extension API 1\.2; this Turtle Shell has 1\.1/.test(Manifest.incompatibleReason(api('1.2'))),
        `the reason says what it needs (${Manifest.incompatibleReason(api('1.2'))})`);
    for (const bad of ['1', 'x', '1.1.0', 1.5, -1, null, '']) {
        let threw = false;
        try {
            api(bad);
        } catch {
            threw = true;
        }
        check(threw, `the apiVersion ${JSON.stringify(bad)} is refused`);
    }
    check(Manifest.compareVersions('1.2.10', '1.2.9') > 0 && Manifest.compareVersions('1.0.0-beta', '1.0.0') < 0,
        'versions compare numerically');
}

// --- Phase 1 hardening: runtime unregistration ---

function describeActor(a) {
    return `${a.constructor.name}${a.name ? `#${a.name}` : ''}${a.style_class ? `.${a.style_class}` : ''}`;
}

function counts() {
    return {
        overlay: qs().menu._overlay.get_n_children(),
        stash: controls.qsLayout._stash.get_n_children(),
        ownTiles: controls.qsLayout._ownTiles.size,
        indicators: qs()._indicators.get_n_children(),
        // (not the dock's icon labels: the dock rebuilds its icons, labels
        // and all, when the app list reloads, which can land mid-test)
        uiGroup: Main.uiGroup.get_children().map(describeActor)
            .filter(d => d !== 'TurtleDockLabel.dash-label turtle-dock-label').sort().join(';'),
        statusArea: Object.keys(Main.panel.statusArea).length,
    };
}

// What Turtle's own controls can do, an extension's can: its 2×1 tile's
// default layout, its text in the top bar by default, a line above its
// slider (sliderLabel) and a slider in its menu (menu.addSlider()).
async function testControlApi() {
    const dir = `${tmp}/control-api`;
    write(`${dir}/manifest.json`, manifestJson('com.test.controls', '1.0.0'));
    write(`${dir}/extension.js`, `
export default class {
    enable(ctx) {
        const api = globalThis.turtleExtApi = {changes: []};
        this.tile = ctx.registerControl({
            id: 'tile', name: 'Tile Probe', icon: 'dialog-information-symbolic',
            toggleable: true, hasMenu: true, hasShortText: true, shortText: '42',
            defaultShowText: true, defaultLargeClick: 'menu', defaultLargeSplit: false,
            placement: 'both',
            activate: () => (this.tile.active = !this.tile.active),
            buildMenu: menu => menu.addItem('Tile Item', () => {}),
        });
        ctx.registerControl({
            id: 'odd', name: 'Odd Probe', toggleable: true, hasMenu: true,
            defaultLargeClick: 'sideways', placement: 'none',
        });
        api.level = ctx.registerControl({
            id: 'level', name: 'Level Probe', icon: 'audio-speakers-symbolic',
            hasSlider: true, hasMenu: true, sliderValue: 0.3, sliderLabel: 'Desk Speakers',
            buildMenu: menu => {
                api.slider = menu.addSlider(0.25, v => api.changes.push(v), {
                    icon: 'audio-volume-medium-symbolic', accessibleName: 'Probe Level',
                });
            },
        });
    }
    disable() {}
}
`);
    const id = await manager.link(dir, {confirm: false});
    await settle(300);
    const tile = registry.get('ext:com.test.controls:tile');
    const level = registry.get('ext:com.test.controls:level');
    const odd = registry.get('ext:com.test.controls:odd');
    check(tile && level && odd, 'the controls register');
    const prefs = registry.prefs(tile);
    check(prefs.largeClick === 'menu' && prefs.largeSplit === false,
        'an extension sets its tile\'s default layout (Open Menu, not split)');
    check(registry.prefs(odd).largeClick === 'toggle' && registry.prefs(odd).largeSplit,
        'an unknown click action falls back to the default');
    const button = statusButton(tile.id);
    check(prefs.showText && button?._label.visible && button._label.text === '42',
        'defaultShowText: its text shows in the top bar');

    Main.panel.toggleQuickSettings();
    await waitFor(() => qs().menu.isOpen, 'quick settings');
    await settle(400);

    // The tile: the whole tile opens its menu.
    const large = tile.largeTile;
    check(large?.mapped && large._turtleLayout && large.child !== large._turtleLayout._stockChild,
        'the tile has the Open Menu layout');
    await input.click(center(large));
    await waitFor(() => tile.qsMenu?.isOpen, 'a click on the tile to open its menu');
    check(!tile.active, 'without toggling it');
    await settle(300);
    await screenshot('control-api-tile-menu');
    tile.qsMenu.close();
    await settle(400);

    // The slider row: the line above the slider opens the menu.
    const row = level.sliderTile;
    const line = row?.labelButton;
    check(line?.mapped && line.child.get_first_child().text === 'Desk Speakers',
        'sliderLabel shows above the slider');
    check(line.reactive && line.child.get_last_child().visible && !row.menuButton.mapped,
        'with a menu it\'s a button with an arrow, in place of the row\'s arrow');
    await screenshot('control-api-slider-label');
    await input.click(center(line));
    await waitFor(() => level.qsMenu?.isOpen, 'the line to open the menu');
    check(level.qsMenu.sourceActor === row, 'below the row');
    await settle(300);

    // menu.addSlider()
    const api = globalThis.turtleExtApi;
    const item = level.qsMenu._getMenuItems().find(i => i.slider);
    check(item?.mapped && Math.abs(item.slider.value - 0.25) < 1e-6, 'menu.addSlider() adds a slider row');
    api.slider.setValue(0.8);
    check(item.slider.value === 0.8 && api.changes.length === 0, 'setValue() moves it without calling onChange');
    item.slider.value = 0.6;
    check(api.changes.at(-1) === 0.6, 'moving it calls onChange');
    await screenshot('control-api-menu-slider');
    level.qsMenu.close();
    await settle(400);

    api.level.sliderLabel = '';
    await settle(200);
    check(line.mapped && !line.child.get_first_child().visible && line.child.get_last_child().visible &&
        !row.menuButton.mapped, 'an empty sliderLabel: just the arrow');
    api.level.sliderLabel = 'Headphones';
    await settle(200);
    check(line.mapped && line.child.get_first_child().text === 'Headphones', 'sliderLabel changes live');
    qs().menu.close({animate: false});
    await settle(300);

    await manager.uninstall(id);
    delete globalThis.turtleExtApi;
    await settle(200);
}

async function testHardening() {
    const dir = `${tmp}/hardening`;
    write(`${dir}/manifest.json`, manifestJson('com.test.hardening', '1.0.0'));
    write(`${dir}/extension.js`, probeSource());
    const id = await manager.link(dir, {confirm: false});
    check(id === 'com.test.hardening', 'a folder links');
    const cid = 'ext:com.test.hardening:probe';
    await settle(300);
    let control = registry.get(cid);
    check(control, 'its control is registered');
    check(registry.placement(cid).qs === 'qs-grid' && registry.placement(cid).panel === 'right',
        'placement "both": the first time it goes to quick settings and the top bar');
    check(control.sliderTile && controls.qsLayout._ownTiles.has(control.sliderTile),
        'a Turtle slider control gets a 4×1 slider row (createSliderTile)');
    check(control.lockPolicy === 'hidden', 'extension controls are hidden on the lock screen');

    // Placed once only: removed from the top bar, it stays removed.
    registry.remove(cid, 'panel');
    await manager.reload(id);
    await settle(200);
    check(!registry.isInPanel(cid), 'a removed control isn\'t placed again on reload');
    registry.place(cid, 'right');
    await settle(200);

    // A ':' in a control id, and twice the same id, are refused.
    const ctx = manager._extensions.get(id).ctx;
    let threw = false;
    try {
        ctx.registerControl({id: 'a:b'});
    } catch {
        threw = true;
    }
    check(threw, '":" in a control id is refused');
    threw = false;
    try {
        ctx.registerControl({id: 'probe'});
    } catch {
        threw = true;
    }
    check(threw, 'a control id can\'t be registered twice');

    await screenshot('probe-placed');
    // Taken after round 1: Edit Mode makes (and keeps) views of hidden
    // controls the first time.
    let baseline = null;
    for (let round = 1; round <= 3; round++) {
        control = registry.get(cid);
        // 1. Its quick settings menu open (from the slider row).
        Main.panel.toggleQuickSettings();
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => qs().menu.isOpen && control.sliderTile.mapped, 'quick settings with the probe');
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        controls.openMenu(control, control.sliderTile);
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => control.qsMenu?.isOpen, 'the probe menu to open');
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        check(qs().menu._activeMenu === control.qsMenu, `round ${round}: quick settings took it for its open submenu`);
        if (round === 1)
            // eslint-disable-next-line no-await-in-loop
            await screenshot('probe-menu-open');
        // eslint-disable-next-line no-await-in-loop
        await manager.disable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(700);
        check(!registry.get(cid), `round ${round}: disabled with its menu open, the control is gone`);
        check(qs().menu._activeMenu === null, `round ${round}: no stale open submenu`);
        check(!qs().menu._dimEffect.enabled, `round ${round}: quick settings aren't left dimmed`);
        check(control.qsMenu === null && control.largeTile === null && control.sliderTile === null,
            `round ${round}: its tiles and menu are released`);
        qs().menu.close({animate: false});
        // eslint-disable-next-line no-await-in-loop
        await settle(300);

        // 2. Its top bar dropdown open.
        // eslint-disable-next-line no-await-in-loop
        await manager.enable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        const button = statusButton(cid);
        check(button?.mapped, `round ${round}: enabled again, it's back in the top bar`);
        button.menu.open();
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => button.menu.isOpen, 'the dropdown to open');
        // eslint-disable-next-line no-await-in-loop
        await settle(200);
        // eslint-disable-next-line no-await-in-loop
        await manager.disable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        check(!statusButton(cid), `round ${round}: its top bar button left the status area`);
        check(!Main.panel.menuManager.activeMenu && Main.actionMode === Shell.ActionMode.NORMAL,
            `round ${round}: no menu grab is left`);

        // 3. Its context menu open.
        // eslint-disable-next-line no-await-in-loop
        await manager.enable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        // eslint-disable-next-line no-await-in-loop
        await input.click(center(statusButton(cid)), Clutter.BUTTON_SECONDARY);
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => controls.contextMenus.menu?.isOpen, 'the context menu to open');
        const texts = controls.contextMenus.menu._getMenuItems().map(i => i.label?.text ?? '');
        check(texts.includes('Probe Setting') && texts.includes('Reload Extension'),
            `round ${round}: the context menu has its settings and Reload Extension (${texts.join(', ')})`);
        // eslint-disable-next-line no-await-in-loop
        await manager.disable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        check(!controls.contextMenus.menu && Main.actionMode === Shell.ActionMode.NORMAL,
            `round ${round}: its context menu closed with it`);

        // 4. An Edit Mode drag of it.
        // eslint-disable-next-line no-await-in-loop
        await manager.enable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        controls.editMode.enter();
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => controls.editMode.active, 'Edit Mode');
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        check(controls.editMode.palette.extensionsButton.visible, 'Edit Mode offers Manage Extensions…');
        const item = controls.editMode.palette.items.find(i => i.itemId === cid);
        check(item, `round ${round}: the palette lists the probe`);
        if (round === 1) {
            // An extension's control: in the section it asks for, and
            // hovering it says which extension it's from.
            AnimationUtils.ensureActorVisibleInScrollView(controls.editMode.palette._scroll, item);
            // eslint-disable-next-line no-await-in-loop
            await settle(400);
            const section = item.get_parent().get_parent();
            check(section.get_first_child().text === 'Fun',
                `a control asking for Fun is under Fun (${section.get_first_child().text})`);
            // eslint-disable-next-line no-await-in-loop
            await input.move(center(item), 150);
            const tip = Main.uiGroup.get_children().find(c =>
                c.has_style_class_name?.('turtle-control-tooltip') && c.visible)?.text;
            check(tip === `From Test ${id}`, `hovering it names its extension (${tip})`);
            // eslint-disable-next-line no-await-in-loop
            await screenshot('palette-extension-tooltip');
        }
        const [x, y] = center(item);
        controls.editMode._startDrag({id: cid, from: 'palette', actor: item, x, y});
        check(controls.editMode.dragging, `round ${round}: dragging it`);
        // eslint-disable-next-line no-await-in-loop
        await manager.disable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        check(!controls.editMode.dragging, `round ${round}: the drag ended with it`);
        check(!controls.editMode.palette.items.some(i => i.itemId === cid),
            `round ${round}: the palette dropped it`);
        controls.editMode.exit();
        // eslint-disable-next-line no-await-in-loop
        await settle(500);

        // eslint-disable-next-line no-await-in-loop
        await manager.enable(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        const now = counts();
        if (baseline) {
            check(JSON.stringify(now) === JSON.stringify(baseline),
                `round ${round}: nothing leaked (${JSON.stringify(now)} vs ${JSON.stringify(baseline)})`);
        }
        baseline ??= now;
    }
    check(manager._extensions.get(id).store.get('enabledCount') >= 13, 'ctx.store counted every enable');
    check(Main.actionMode === Shell.ActionMode.NORMAL, 'the shell is back to normal');
    await manager.uninstall(id);
    await settle(200);
    check(!registry.zoneIds('qs-grid').includes(cid) && !registry.zoneIds('right').includes(cid),
        'uninstalling forgets its placements');
    check(!exists(`${GLib.get_user_config_dir()}/turtle-shell/extensions/${id}.json`), 'and its settings');
    check(exists(`${dir}/extension.js`), 'a linked folder itself is left alone');
}

// --- Linked folder: examples/pomodoro ---

function pomodoroLabel(marker) {
    // timer.js's label, marked so a reload of timer.js shows.
    return `return \`${marker} \${m}:\${String(s).padStart(2, '0')}\`;`;
}

const LABEL_LINE = "return `${m}:${String(s).padStart(2, '0')}`;";

function customStylesheets() {
    const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
    return theme.get_custom_stylesheets().map(f => f.get_path());
}

async function testPomodoro() {
    const dir = `${tmp}/pomodoro`;
    // A copy of examples/pomodoro (edited below).
    for (const name of ['manifest.json', 'extension.js', 'timer.js', 'icons/pomodoro-symbolic.svg'])
        write(`${dir}/${name}`, read(SRC.get_child('examples').get_child('pomodoro').get_child(name).get_path()));
    write(`${dir}/stylesheet.css`, '.pomodoro-ring { color: #ff8800; }\n');
    write(`${dir}/extension.js`, read(`${dir}/extension.js`).replace(
        'this._ctx = ctx;', "this._ctx = ctx;\n        ctx.loadStylesheet('stylesheet.css');"));
    write(`${dir}/.git/HEAD`, 'ref: refs/heads/main\n');
    write(`${dir}/node_modules/junk/index.js`, 'export default 1;\n');

    const id = await manager.link(dir, {confirm: false});
    const cid = 'ext:com.example.pomodoro:timer';
    await settle(300);
    const timer = () => registry.get(cid);
    check(timer(), 'Pomodoro\'s control is registered');
    check(registry.placement(cid).qs === 'qs-grid', 'the first time, it\'s placed in quick settings');
    check(/^\d+:\d\d$/.test(timer().shortText), `it shows the time left (${timer().shortText})`);
    const where = manager.extensionForControl(timer());
    check(Categories.categoryOf(cid, [timer().category, ...where.categories]) === 'utilities',
        `its manifest's category reaches the shell (${where.categories})`);
    const ext = manager._extensions.get(id);
    const rev1 = ext.dir.get_path();
    check(rev1.startsWith(Manifest.paths.dev.get_path()) && /rev-1$/.test(rev1),
        `it runs from a copy (${rev1})`);
    check(!exists(`${rev1}/.git`) && !exists(`${rev1}/node_modules`), 'the copy skips .git and node_modules');
    check(customStylesheets().includes(`${rev1}/stylesheet.css`), 'its stylesheet is loaded');

    // In the top bar: the custom St.DrawingArea indicator.
    registry.place(cid, 'right');
    await settle(300);
    const ringOf = () => statusButton(cid)?._custom;
    check(ringOf()?.mapped, 'the top bar shows its progress ring (createIndicatorActor)');
    const gtype1 = ringOf().constructor.$gtype.name;
    check(gtype1.startsWith('TurtleExt_com_example_pomodoro_rev_1_extension_ProgressRing'),
        `its class got an extension GType name (${gtype1})`);
    timer().activate();
    await settle(1200);
    check(timer().active, 'a click starts it');
    await screenshot('pomodoro-running');

    // The focus length radio in the menu: kept in ctx.store.
    Main.panel.toggleQuickSettings();
    await waitFor(() => qs().menu.isOpen, 'quick settings');
    await settle(300);
    controls.openMenu(timer(), controls.qsLayout.viewFor(cid));
    await waitFor(() => timer().qsMenu?.isOpen, 'Pomodoro\'s menu');
    await settle(300);
    await screenshot('pomodoro-menu');
    const items = timer().qsMenu._getMenuItems();
    const fifty = items.find(i => i.label?.text === '50 Minutes');
    check(fifty, 'its menu has the focus lengths');
    fifty.activate(Clutter.get_current_event());
    await settle(400);
    check(timer().qsMenu.isOpen, 'picking a focus length (a radio group) leaves its menu open');
    // Animated: closing quick settings at once with a control's menu open
    // sets the stock dim effect's brightness directly, which GJS warns
    // about (quickSettings.js _setDimmed()).
    timer().qsMenu.close();
    await settle(400);
    qs().menu.close({animate: false});
    await settle(300);
    check(ext.store.get('durations')?.focus === 50, 'choosing 50 minutes is saved in ctx.store');

    // Reloads: timer.js changes each time.
    for (let n = 2; n <= 4; n++) {
        const source = read(`${dir}/timer.js`).replace(/return `(R\d )?\$\{m\}:\$\{String\(s\)\.padStart\(2, '0'\)\}`;/,
            pomodoroLabel(`R${n}`));
        write(`${dir}/timer.js`, source);
        // eslint-disable-next-line no-await-in-loop
        await manager.reload(id);
        // eslint-disable-next-line no-await-in-loop
        await settle(300);
        check(timer().shortText.startsWith(`R${n} `), `reload ${n - 1}: the edited timer.js runs (${timer().shortText})`);
        check(ext.dir.get_path().endsWith(`rev-${n}`), `reload ${n - 1}: from a new copy`);
        check(!exists(`${Manifest.paths.dev.get_path()}/${id}/rev-${n - 1}`),
            `reload ${n - 1}: the previous copy is deleted`);
        const sheets = customStylesheets();
        check(sheets.includes(`${ext.dir.get_path()}/stylesheet.css`) &&
            !sheets.some(p => p.includes(`/rev-${n - 1}/`)),
        `reload ${n - 1}: the old stylesheet was unloaded, the new one loaded`);
        check(ringOf()?.constructor.$gtype.name.includes(`rev_${n}_extension_ProgressRing`),
            `reload ${n - 1}: the ring class is registered again without a clash`);
    }
    check(timer().active, 'the timer kept running across reloads (ctx.store)');
    check(ext.store.get('durations')?.focus === 50, 'settings survive reloads');
    check(registry.placement(cid).panel === 'right', 'and so do placements');

    // A second extension with an extension.js defining the same classes.
    const twin = `${tmp}/twin`;
    write(`${twin}/manifest.json`, manifestJson('com.test.twin', '1.0.0'));
    write(`${twin}/extension.js`, `
import GObject from 'gi://GObject';
import St from 'gi://St';
const ProgressRing = GObject.registerClass(class ProgressRing extends St.DrawingArea {});
export default class {
    enable(ctx) {
        this.ring = new ProgressRing();
        globalThis.turtleExtTwin = ProgressRing.$gtype.name;
        ctx.addTimeout(60000, () => { globalThis.turtleExtTwinFired = true; });
    }
    disable() { this.ring.destroy(); }
}`);
    await manager.link(twin, {confirm: false});
    check(globalThis.turtleExtTwin?.startsWith('TurtleExt_com_test_twin_'),
        `two extensions' extension.js classes don't clash (${globalThis.turtleExtTwin})`);
    await manager.uninstall('com.test.twin');

    // A SyntaxError: the running revision stays.
    const good = read(`${dir}/extension.js`);
    const running = timer();
    write(`${dir}/extension.js`, `${good}\nexport const broken = ;\n`);
    await expectReject(manager.reload(id), /SyntaxError|expected expression|unexpected token/i,
        'a revision with a SyntaxError is refused');
    check(timer() === running && ext.state === 'enabled', 'the running revision keeps running');
    check(manager.logs(id).some(l => /SyntaxError|expected expression|unexpected token/i.test(l)),
        'the error is in the extension\'s log');
    write(`${dir}/extension.js`, good);

    // The context menu of a linked extension's control offers Reload only
    // (Auto Reload is in Settings → Extensions and `turtle-ext watch`).
    await input.click(center(statusButton(cid)), Clutter.BUTTON_SECONDARY);
    await waitFor(() => controls.contextMenus.menu?.isOpen, 'the context menu');
    const menuItems = controls.contextMenus.menu._getMenuItems();
    check(menuItems.some(i => i.label?.text === 'Reload Extension') &&
        !menuItems.some(i => i.label?.text === 'Auto Reload'),
    'a linked extension\'s control offers Reload Extension (no Auto Reload)');
    // Focus Length is a submenu entry: a row naming the current length
    // that expands in place to its choices.
    const focusRow = menuItems.find(i => i instanceof PopupMenu.PopupSubMenuMenuItem);
    check(focusRow?.label.text === 'Focus Length: 50 Minutes',
        `a submenu setting is an expandable row (${focusRow?.label.text})`);
    focusRow.setSubmenuShown(true);
    await settle(500);
    const choices = focusRow.menu._getMenuItems();
    check(focusRow.menu.isOpen && choices.length === 3 &&
        choices.find(i => i.label.text === '50 Minutes')?._ornament === PopupMenu.Ornament.DOT,
    `it opens to its choices, the current one dotted (${choices.map(i => i.label.text).join(', ')})`);
    await screenshot('pomodoro-context-menu');
    // Pomodoro calls notifyContextSettingsChanged(): the open menu is made
    // again in place, the row naming the new length.
    choices.find(i => i.label.text === '25 Minutes').activate(Clutter.get_current_event());
    await settle(500);
    const rebuilt = controls.contextMenus.menu?._getMenuItems()
        .find(i => i instanceof PopupMenu.PopupSubMenuMenuItem);
    check(ext.store.get('durations')?.focus === 25 && controls.contextMenus.menu?.isOpen &&
        rebuilt?.label.text === 'Focus Length: 25 Minutes' && !rebuilt.menu.isOpen,
    `choosing in it changes the setting; the menu stays, the row says so (${rebuilt?.label.text})`);
    await screenshot('pomodoro-context-menu-chosen');
    controls.contextMenus.close();
    await settle(300);
    check(!controls.contextMenus.menu && Main.actionMode === Shell.ActionMode.NORMAL,
        'and it closes with no grab left');
    await manager.setAutoReload(id, true);
    await settle(200);
    check(manager.watcher(id), 'Auto Reload watches the folder');
    check(manager.watcher(id).watchedFolders.includes(`${dir}/icons`) &&
        !manager.watcher(id).watchedFolders.some(p => p.includes('.git')),
    'every subfolder but .git is watched');

    // An editor's atomic save (temporary file renamed over timer.js).
    const revBefore = ext.dir.get_path();
    write(`${dir}/.timer.js.swp`, 'swap');
    write(`${dir}/.goutputstream-XYZ`, read(`${dir}/timer.js`).replace(/R\d /, 'AUTO '));
    file(`${dir}/.goutputstream-XYZ`).move(file(`${dir}/timer.js`),
        Gio.FileCopyFlags.OVERWRITE, null, null);
    await waitFor(() => timer()?.shortText?.startsWith('AUTO '), 'Auto Reload after a save', 5000);
    check(ext.dir.get_path() !== revBefore, 'Auto Reload reloaded after an atomic save');

    // Reload Extension from the right-click menu.
    const revAuto = ext.dir.get_path();
    await manager.setAutoReload(id, false);
    await settle(300);
    await input.click(center(statusButton(cid)), Clutter.BUTTON_SECONDARY);
    try {
        await waitFor(() => controls.contextMenus.menu?.isOpen, 'the context menu', 2000);
    } catch (e) {
        const b = statusButton(cid);
        const [px, py] = global.get_pointer();
        console.log(`extensions test: DEBUG button=${b} mapped=${b?.mapped} rect=${JSON.stringify(center(b))} ` +
            `pointer=${px},${py} actorAt=${global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py)} ` +
            `grab=${global.stage.get_grab_actor()} actionMode=${Main.actionMode} menu=${controls.contextMenus.menu} ` +
            `drag=${controls.editMode.dragging} panelActive=${Main.panel.menuManager.activeMenu}`);
        await screenshot('debug-no-context-menu');
        throw e;
    }
    controls.contextMenus.menu._getMenuItems().find(i => i.label?.text === 'Reload Extension')
        .activate(Clutter.get_current_event());
    await waitFor(() => ext.dir?.get_path() !== revAuto && timer(), 'Reload Extension', 5000);
    await settle(300);
    check(!controls.contextMenus.menu && Main.actionMode === Shell.ActionMode.NORMAL,
        'Reload Extension from its own context menu leaves no menu or grab');

    timer().activate();
    await manager.uninstall(id);
    await settle(200);
    check(!customStylesheets().some(p => p.includes('com.example.pomodoro')), 'uninstalled: its stylesheet is gone');
    check(!registry.zoneIds('right').includes(cid), 'and its placements');
}

// --- .turtle-ext files (renamed ZIPs) ---

// examples/vitals: placed in the top bar, its Cairo blocks drawn from real
// /proc and /sys samples (with the bar's shadow from the shell), per-core
// bars and its other styles from its right-click settings, the + sign
// when nothing is shown, and its menu (submenus of live values; its
// settings change without closing it), without an error in its log.
async function testVitals() {
    const id = await manager.link(SRC.get_child('examples').get_child('vitals').get_path(), {confirm: false});
    const cid = 'ext:com.example.vitals:vitals';
    const control = () => registry.get(cid);
    const bar = () => statusButton(cid)?._custom;
    const blocks = () => bar().get_children();
    const setting = label => control().getContextSettings().find(e => e.label === label);
    await settle(300);
    check(control(), 'System Vitals\' control is registered');
    check(registry.placement(cid).panel === 'right', 'the first time, it\'s placed in the top bar');
    await waitFor(() => bar()?.mapped && /^CPU \d+% · RAM \d+%$/.test(control().subtitle ?? ''),
        'its first samples', 5000);
    await settle(2500);
    // The pointer away (no hover pill), and a CPU temperature (the VM has
    // no sensor) shown next to the usage, as on real machines.
    await input.move([640, 400], 300);
    const vitals = manager._extensions.get(id).instance;
    vitals._sensors.hasTemperature = true;
    const sample = vitals._sensors.sample.bind(vitals._sensors);
    vitals._sensors.sample = async params => {
        const snap = await sample(params);
        if (snap)
            snap.cpu.temp ??= 47;
        return snap;
    };
    vitals._bars.forEach(b => vitals._fillBar(b));
    await settle(2500);
    const sizes = () => blocks().map(b => `${b.width}x${b.height}`).join(' ');
    check(blocks().length >= 3 && blocks().every(b => b.mapped && b.width > 4 && b.height > 10),
        `it shows its blocks (${sizes()})`);
    const wrapper = statusButton(cid)._icon;
    check(wrapper !== bar() && wrapper.child === bar() && wrapper.get_theme_node().get_text_shadow(),
        'the shell draws the clear bar\'s shadow under it');
    await screenshot('vitals-top-bar');

    const kinds = () => blocks().map(b => b.constructor.name.replace(/.*_/, '')).join(' ');
    check(/^MeterBlock StackBlock MeterBlock/.test(kinds()),
        `the CPU temperature ("CPU°C" over "47°") follows its bar (${kinds()})`);
    const overall = blocks()[0].width;
    setting('CPU Usage').onChange('cores');
    await settle(2500);
    check(blocks()[0].width > overall,
        `one bar per core is wider (${overall} → ${blocks()[0].width})`);
    await screenshot('vitals-per-core');

    for (const style of ['value', 'precise', 'gauge']) {
        setting('Style').onChange(style);
        // eslint-disable-next-line no-await-in-loop
        await settle(2500);
        check(blocks().every(b => b.mapped && b.width > 4) && (style === 'gauge'
            ? /^GaugeBlock StackBlock GaugeBlock/.test(kinds())
            // As values, the temperature joins the usage.
            : /^ValueBlock ValueBlock/.test(kinds())),
        `the ${style} style (${kinds()}: ${sizes()})`);
        // eslint-disable-next-line no-await-in-loop
        await screenshot(`vitals-style-${style}`);
    }
    setting('CPU Usage').onChange('overall');
    setting('Style').onChange('bar');

    const shown = control().getContextSettings().filter(e => e.type === 'toggle');
    shown.forEach(e => e.onChange(false));
    await settle(500);
    check(blocks().length === 1 && /Empty/.test(blocks()[0].constructor.name) && blocks()[0].mapped,
        'nothing shown: a + sign stands in');
    await screenshot('vitals-empty');
    shown.forEach(e => e.onChange(true));
    await settle(2500);

    const button = statusButton(cid);
    controls.openMenu(control(), button);
    await waitFor(() => button.menu.isOpen, 'its menu');
    await settle(500);
    const items = control().qsMenu._getMenuItems();
    const memory = items.find(i => i.label?.text === 'Memory');
    check(memory, 'its menu has a Memory submenu');
    memory.setSubmenuShown(true);
    await settle(2500);
    const values = memory.menu._getMenuItems()
        .flatMap(i => i.get_children()).flatMap(b => b.get_children?.() ?? [])
        .map(l => l.text).filter(Boolean);
    check(values.some(t => /^\d+%$/.test(t)) && values.some(t => / GB$/.test(t)),
        `the Memory submenu shows live values (${values.join(', ')})`);
    await screenshot('vitals-menu');
    memory.setSubmenuShown(false);

    // Its settings (MenuBuilder radio groups and toggles) leave it open.
    const topBar = items.find(i => i.label?.text === 'Top Bar');
    topBar.setSubmenuShown(true);
    await settle(400);
    const settingItems = topBar.menu._getMenuItems();
    // Real clicks, scrolled into view.
    const clickSetting = async item => {
        ensureActorVisibleInScrollView(topBar.menu.actor, item);
        await settle(400);
        await input.click(center(item));
        await settle(400);
    };
    const fiveSeconds = settingItems.find(i => i.label?.text === '5 Seconds');
    await clickSetting(fiveSeconds);
    check(button.menu.isOpen && topBar.menu.isOpen, 'picking Update Every → 5 Seconds leaves the menu open');
    check(manager._extensions.get(id).store.get('settings')?.interval === 5, 'and it\'s saved');
    const colors = settingItems.find(i => i.label?.text === 'Colors');
    await clickSetting(colors);
    check(button.menu.isOpen && manager._extensions.get(id).store.get('settings')?.colors === false,
        'flipping Colors leaves the menu open');
    await screenshot('vitals-settings-open');
    button.menu.close();
    await waitFor(() => !button.menu.isOpen, 'its menu to close');
    await settle(300);

    const errors = manager._extensions.get(id).logs.filter(l => /(ERROR|WARNING): /.test(l));
    check(errors.length === 0, `no errors in its log (${errors.join(' | ')})`);
    check(Main.modalCount === 0, 'no grab left after its menu');
    await manager.uninstall(id);
}

// --- ctx.meters (API 1.1) ---

const METER_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
  <path fill="#2e3436" d="M8 1 15 8 8 15 1 8z"/>
</svg>`;

async function testMeters() {
    const dir = `${tmp}/meters`;
    write(`${dir}/manifest.json`, manifestJson('com.test.meters', '1.0.0', {apiVersion: '1.1'}));
    write(`${dir}/icons/meter-symbolic.svg`, METER_ICON);
    write(`${dir}/extension.js`, `
export default class {
    enable(ctx) {
        const api = globalThis.turtleMeterApi = {
            apiVersion: ctx.apiVersion, has11: ctx.hasApi('1.1'), has12: ctx.hasApi('1.2'),
            colors: ctx.meters.colors, options: ctx.meters.styleOptions(undefined, {off: true}),
            modelCalls: 0,
        };
        const m = ctx.meters;
        this.control = ctx.registerControl({
            id: 'meters', name: 'Meter Probe', icon: 'icons/meter-symbolic.svg',
            hasMenu: true, placement: 'panel',
            createIndicatorActor: () => {
                api.bar = m.create({style: 'bar', label: 'CPU', value: 0.42, levels: 'usage',
                    extra: [{value: 0.2}], dot: 'green'});
                api.gauge = m.create({style: 'gauge', icon: 'icons/meter-symbolic.svg',
                    iconColor: 'orange', value: 0.9, color: 'teal', levels: 'usage'});
                api.value = m.create({style: 'value', label: 'CPU', text: '42%', template: '100%',
                    textColor: 'level', value: 0.9, levels: 'usage'});
                api.iconValue = m.create({style: 'value', icon: 'icons/meter-symbolic.svg',
                    iconColor: 'pink', text: '12%', template: '100%'});
                api.lines = m.create({style: 'lines', template: '888Mb',
                    lines: [{prefix: '↑', text: '66Kb'}, {prefix: '↓', text: '754Kb'}]});
                api.modeled = m.create({style: 'bar', label: 'RAM',
                    model: () => ({value: (++api.modelCalls % 10) / 10})});
                api.broken = m.create({style: 'value', label: 'BAD', text: '1',
                    model: () => {
                        throw new Error('model failed on purpose');
                    }});
                api.empty = m.create({style: 'empty'});
                api.ring = m.create({style: 'ring', value: 0.4, color: 'orange', dot: true});
                api.iconRing = m.create({style: 'ring', icon: 'icons/meter-symbolic.svg',
                    iconColor: 'teal', value: 0.7, color: 'teal', levels: 'usage'});
                api.labelRing = m.create({style: 'ring', label: '42', value: 0.42});
                api.rings = m.create({style: 'ring', value: 0.5, color: 'purple',
                    extra: [{value: 0.2, color: 'purple'}], dot: 'purple'});
                api.styles = m.styles;
                return m.createRow([api.bar, m.createRow([api.gauge, api.value], {tight: true}),
                    api.iconValue, api.lines, api.modeled, api.broken, api.empty,
                    api.ring, api.iconRing, api.labelRing, api.rings]);
            },
            buildMenu: menu => {
                api.row = menu.addMeter({title: 'Weekly', icon: 'icons/meter-symbolic.svg',
                    iconColor: 'pink', value: 0.34, color: 'pink', subtitle: 'Resets Fri 9:00'});
                api.graph = m.createGraph({values: [0.1, 0.5, 0.9], levels: 'usage'});
                menu.addWidget(api.graph);
            },
        });
    }
    disable() {}
}
`);
    const id = await manager.link(dir, {confirm: false});
    await settle(500);
    const cid = `ext:${id}:meters`;
    const api = globalThis.turtleMeterApi;
    check(manager._extensions.get(id)?.state === 'enabled', 'an API 1.1 extension runs');
    check(api.apiVersion === '1.1' && api.has11 && !api.has12,
        `ctx.apiVersion is "1.1", hasApi() knows what it has (${api.apiVersion})`);
    check(api.colors.orange === '#ffa348' && api.options.map(o => o.value).join() === 'off,bar,gauge,value',
        'ctx.meters has the palette and style choices');

    const bar = () => statusButton(cid)?._custom;
    await waitFor(() => bar()?.mapped, 'its meters in the top bar', 5000);
    await input.move([640, 400], 300);
    await settle(500);
    const meters = [api.bar, api.gauge, api.value, api.iconValue, api.lines, api.modeled, api.empty,
        api.ring, api.iconRing, api.labelRing, api.rings];
    const sizes = () => meters.map(mt => `${mt.meterStyle}:${mt.width}x${mt.height}`).join(' ');
    check(meters.every(mt => mt.mapped && mt.width > 4 && mt.height > 10), `every style draws (${sizes()})`);
    check(api.bar.width > api.gauge.width - 4 && api.lines.width > api.value.width,
        `widths fit their content (${sizes()})`);
    check(api.bar.accessible_name === 'CPU 42%' && api.value.accessible_name === 'CPU 42%',
        `meters read out (${api.bar.accessible_name}, ${api.value.accessible_name})`);
    const icon = api.gauge.get_children().find(c => c instanceof St.Icon);
    check(icon?.visible && icon.gicon && icon.icon_size === 10 && /color/.test(icon.style ?? ''),
        'an icon stands in for the gauge\'s label, in its color');
    const [ix, iy] = icon.get_position();
    check(ix >= 0 && ix + 10 <= api.gauge.width && iy > api.gauge.height / 2,
        `under the needle's pivot (${ix},${iy} in ${api.gauge.width}x${api.gauge.height})`);

    // Rings: small with a dot, large with an icon, a label or more rings.
    check(api.styles.includes('ring'), `ctx.meters.styles has ring (${api.styles})`);
    check(api.ring.width === 16 && [api.iconRing, api.labelRing, api.rings].every(r => r.width === 22),
        `a ring is small (16) unless something is inside it (22) (${sizes()})`);
    const ringIcon = api.iconRing.get_children().find(c => c instanceof St.Icon);
    const [rx, ry] = ringIcon?.get_position() ?? [-1, -1];
    check(ringIcon?.visible && ringIcon.icon_size === 10 && rx === 6 &&
        Math.abs(ry - (api.iconRing.height - 10) / 2) <= 1,
    `the icon sits in the ring's middle (${rx},${ry} in 22x${api.iconRing.height})`);
    check(api.ring.accessible_name === '40%' && api.labelRing.accessible_name === '42 42%' &&
        api.rings.accessible_name === '50% 20%',
    `rings read out (${api.ring.accessible_name}, ${api.labelRing.accessible_name}, ${api.rings.accessible_name})`);
    await screenshot('meters-top-bar');
    api.ring.update({size: 'large'});
    await settle(200);
    check(api.ring.width === 22, `size: 'large' makes a small ring large (${api.ring.width})`);

    // update(): a patch, a new style, the model read again.
    const barWidth = api.bar.width;
    api.bar.update({bars: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].map(value => ({value, slim: true, width: 3})), gap: 1.5});
    await settle(200);
    check(api.bar.width !== barWidth, `bars: [...] reshapes it (${barWidth} → ${api.bar.width})`);
    api.bar.update({style: 'gauge', bars: undefined});
    await settle(200);
    check(api.bar.meterStyle === 'gauge' && api.bar.width > 4, 'its style changes in place');
    const calls = api.modelCalls;
    api.modeled.update();
    check(api.modelCalls === calls + 1, 'update() reads the model again');
    api.value.update({text: [{text: '7%', template: '100%'}, {text: '40°', template: '188°'}]});
    await settle(200);
    check(api.value.accessible_name === 'CPU 7% 40°', 'a value shows more numbers in a line');
    api.broken.update();
    await settle(200);
    const errors = manager._extensions.get(id).logs.filter(l => /model failed on purpose/.test(l));
    check(errors.length > 0 && api.broken.mapped, 'a model that throws is logged, the meter stays');
    await screenshot('meters-updated');

    // menu.addMeter() and createGraph().
    const control = registry.get(cid);
    const button = statusButton(cid);
    controls.openMenu(control, button);
    await waitFor(() => button.menu.isOpen, 'its menu');
    await settle(500);
    const rowItem = control.qsMenu._getMenuItems().find(i =>
        i.has_style_class_name?.('turtle-extension-menu-meter'));
    const row = rowItem?.get_children().find(c => c.constructor.name.includes('MeterRow'));
    const texts = row ? [row.accessible_name] : [];
    check(rowItem?.mapped && /^Weekly, 34%, Resets Fri 9:00$/.test(texts[0] ?? ''),
        `menu.addMeter() adds a meter row (${texts[0]})`);
    api.row.update({value: 0.9, subtitle: 'Resets in 2 h'});
    check(row.accessible_name === 'Weekly, 90%, Resets in 2 h', 'and update() changes it');
    check(api.graph.mapped && api.graph.width > 20, `createGraph() draws mini bars (${api.graph.width})`);
    await screenshot('meters-menu');
    let lateUpdate = 'ok';
    try {
        api.row.destroy();
        api.row.update({value: 0.1});
    } catch (e) {
        lateUpdate = e.message;
    }
    check(lateUpdate === 'ok', `update() after the row is gone does nothing (${lateUpdate})`);
    button.menu.close();
    await waitFor(() => !button.menu.isOpen, 'its menu to close');
    await settle(300);

    // (Not the model's error and its stack frames.)
    const logs = manager._extensions.get(id).logs.filter(l => /(ERROR|WARNING): /.test(l) &&
        !/model failed on purpose|@(resource|file):\/\//.test(l));
    check(logs.length === 0, `no other errors in its log (${logs.join(' | ')})`);
    await manager.uninstall(id);
    delete globalThis.turtleMeterApi;
    await settle(200);
}

async function testZip() {
    const base = Manifest.paths.extensions.get_path();
    const id = 'com.test.zipped';
    const cid = `ext:${id}:probe`;

    const flat = await makeZip('flat.turtle-ext', extensionZipEntries(id, '1.0.0', {source: probeSource({label: 'z1'})}));
    const installed = await manager.installFile(flat, {confirm: false});
    check(installed === id, 'a flat .turtle-ext installs');
    const entry = () => manager.index.get(id);
    check(entry().source.type === 'file' && entry().source.file === 'flat.turtle-ext',
        'its source is the extension file');
    const dir1 = entry().activeDir;
    check(/^1\.0\.0-[0-9a-f]{8}$/.test(dir1) && exists(`${base}/${id}/${dir1}/extension.js`),
        `into a revision folder of its own (${dir1})`);
    await settle(200);
    check(registry.get(cid)?.shortText === 'z1', 'and runs');
    registry.place(cid, 'centerAfter');
    manager._extensions.get(id).ctx.store.set('kept', 'yes');

    // Upgrade: a ZIP with one top folder.
    const nested = await makeZip('nested.turtle-ext', extensionZipEntries(id, '1.1.0', {
        prefix: 'pkg/', source: probeSource({label: 'z2'}),
    }));
    const control1 = registry.get(cid);
    await manager.installFile(nested, {confirm: false});
    await settle(200);
    check(entry().activeDir.startsWith('1.1.0-'), 'a ZIP with one top folder upgrades it');
    check(registry.get(cid)?.shortText === 'z2' && registry.get(cid) !== control1,
        'the new version runs right away (hot)');
    check(manager._extensions.get(id).store.get('kept') === 'yes', 'the upgrade keeps ctx.store');
    check(registry.placement(cid).panel === 'centerAfter', 'and placements');
    check(exists(`${Manifest.paths.previous.get_path()}/${id}/${dir1}`) && !exists(`${base}/${id}/${dir1}`),
        'the replaced version waits in extensions-prev/');

    // Refused archives.
    const asZip = `${tmp}/zips/flat.zip`;
    file(flat).copy(file(asZip), Gio.FileCopyFlags.OVERWRITE, null, null);
    await expectReject(manager.installFile(asZip, {confirm: false}), /\.turtle-ext files/,
        'a file not named .turtle-ext is refused');
    const endless = file(`${tmp}/zips/endless.turtle-ext`);
    endless.make_symbolic_link('/dev/zero', null);
    await expectReject(manager.installFile(endless.get_path(), {confirm: false}), /larger than/,
        'a file that is too large is refused before it is all read');
    const refusals = [
        ['link.turtle-ext', [...extensionZipEntries('com.test.link', '1.0.0'), {name: 'evil.js', symlink: '/etc/passwd'}],
            /link/i, 'a ZIP with a symlink is refused'],
        ['slip.turtle-ext', [...extensionZipEntries('com.test.slip', '1.0.0', {prefix: 'pkg/'}),
            {name: '../../../slip-escaped.js', data: 'x'}], /./, 'a Zip Slip path never lands outside'],
        ['many.turtle-ext', [...extensionZipEntries('com.test.many', '1.0.0'),
            ...Array.from({length: 1001}, (_, i) => ({name: `f/${i}.txt`, data: ''}))],
        /more than 1000 files/, 'a ZIP with too many files is refused'],
        ['api2.turtle-ext', [{name: 'manifest.json', data: manifestJson('com.test.api2', '1.0.0', {apiVersion: 2})},
            {name: 'extension.js', data: probeSource()}], /extension API 2\.0/, 'apiVersion 2 is refused'],
        ['noentry.turtle-ext', [{name: 'manifest.json', data: manifestJson('com.test.noentry', '1.0.0')}],
            /entry/i, 'a manifest without its entry is refused'],
        ['nomanifest.turtle-ext', [{name: 'a/x.js', data: ''}, {name: 'b/y.js', data: ''}],
            /manifest/, 'a ZIP without a manifest is refused'],
    ];
    for (const [name, entries, pattern, message] of refusals) {
        // eslint-disable-next-line no-await-in-loop
        const zip = await makeZip(name, entries);
        // eslint-disable-next-line no-await-in-loop
        const result = await manager.installFile(zip, {confirm: false}).then(() => null, e => e);
        if (name === 'slip.turtle-ext') {
            check(!exists(`${GLib.get_user_data_dir()}/slip-escaped.js`) &&
                !exists(`${GLib.get_user_data_dir()}/turtle-shell/slip-escaped.js`) &&
                !exists(`${tmp}/slip-escaped.js`), message);
            if (!result)
                // eslint-disable-next-line no-await-in-loop
                await manager.uninstall('com.test.slip');
            continue;
        }
        check(result && pattern.test(result.message), `${message} (${result?.message})`);
    }
    for (const bad of ['com.test.link', 'com.test.many', 'com.test.api2', 'com.test.noentry'])
        check(!exists(`${base}/${bad}`) && !manager.index.get(bad), `nothing of ${bad} is left`);
    check(!Manifest.paths.staging.query_exists(null) ||
        Manifest.listChildren(Manifest.paths.staging).length === 0, 'staging/ is empty again');

    // A SHA-256 pin on a ZIP.
    await expectReject(manager.installFile(flat, {confirm: false, sha256: '0'.repeat(64)}),
        /SHA-256/, 'a ZIP not matching its SHA-256 pin is refused');

    // The user can say no.
    ExtDBus.setConfirmHook(() => false);
    await expectReject(manager.installFile(flat), /Cancelled/, 'cancelling the install dialog installs nothing');
    ExtDBus.setConfirmHook(() => true);
    check(entry().activeDir.startsWith('1.1.0-'), 'the installed version is untouched');

    await manager.uninstall(id);
    check(!exists(`${base}/${id}`) && !exists(`${Manifest.paths.previous.get_path()}/${id}`),
        'uninstalling deletes its revisions');
}

// --- GitHub Releases ---

class FakeGitHub {
    constructor() {
        this.releases = {}; // repo → [{tag, asset, digest}]
        this.files = {}; // name → bytes
        this.requests = [];
        this.notModified = 0;
        this.rateLimited = false;
        this.server = new Soup.Server();
        this.server.add_handler(null, (_s, msg, path) => this._handle(msg, path));
        this.server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
        this.base = `http://127.0.0.1:${this.server.get_uris()[0].get_port()}`;
    }

    _json(msg, status, obj, headers = {}) {
        msg.set_status(status, null);
        for (const [k, v] of Object.entries(headers))
            msg.get_response_headers().append(k, v);
        msg.set_response('application/json', Soup.MemoryUse.COPY,
            new TextEncoder().encode(JSON.stringify(obj)));
    }

    _release(repo, r) {
        return {
            tag_name: r.tag,
            name: r.tag,
            assets: [
                {name: 'source.tar.gz', size: 1, browser_download_url: `${this.base}/dl/none`},
                {name: 'other.zip', size: 1, browser_download_url: `${this.base}/dl/none`},
                {
                    name: r.asset,
                    size: this.files[r.asset]?.length ?? 0,
                    digest: r.digest ?? null,
                    browser_download_url: `${this.base}/dl/${r.asset}`,
                },
            ],
        };
    }

    _handle(msg, path) {
        this.requests.push(path);
        if (this.rateLimited) {
            this._json(msg, 403, {message: 'rate limited'}, {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': `${Math.floor(Date.now() / 1000) + 3600}`,
            });
            return;
        }
        let m = /^\/repos\/([^/]+\/[^/]+)\/releases\/(latest|tags\/(.+))$/.exec(path);
        if (m) {
            const list = this.releases[m[1]] ?? [];
            const r = m[2] === 'latest' ? list.at(-1) : list.find(x => x.tag === decodeURIComponent(m[3]));
            if (!r) {
                this._json(msg, 404, {message: 'Not Found'});
                return;
            }
            const etag = `"${m[1]}-${r.tag}"`;
            if (msg.get_request_headers().get_one('If-None-Match') === etag) {
                this.notModified++;
                msg.set_status(304, null);
                return;
            }
            this._json(msg, 200, this._release(m[1], r), {ETag: etag, 'x-ratelimit-remaining': '59'});
            return;
        }
        m = /^\/repos\/([^/]+\/[^/]+)\/releases$/.exec(path);
        if (m) {
            const list = [...this.releases[m[1]] ?? []].reverse();
            this._json(msg, 200, list.map(r => this._release(m[1], r)));
            return;
        }
        m = /^\/dl\/(.+)$/.exec(path);
        if (m && this.files[m[1]]) {
            msg.set_status(200, null);
            msg.set_response('application/zip', Soup.MemoryUse.COPY, this.files[m[1]]);
            return;
        }
        this._json(msg, 404, {message: 'Not Found'});
    }

    async publish(repo, tag, zipPath, {digest = null} = {}) {
        const [, bytes] = file(zipPath).load_contents(null);
        const asset = `${repo.replace('/', '-')}-${tag}.turtle-ext`;
        this.files[asset] = bytes;
        (this.releases[repo] ??= []).push({tag, asset, digest});
        return asset;
    }

    destroy() {
        this.server.disconnect();
    }
}

async function pressKey(keyval) {
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
    await Scripting.sleep(40);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    await Scripting.sleep(200);
}

// Installing, updating and uninstalling when things go wrong.
async function testInstallSafety() {
    const base = Manifest.paths.extensions.get_path();
    const states = id => manager._extensions.get(id)?.state;
    const ran = controlName => globalThis.turtleExtTest?.[controlName]?.label;

    // Nothing is installed while the question is open: logging out then
    // would load it at the next login.
    const asked = 'com.test.asked';
    const askedZip = await makeZip('asked.turtle-ext', extensionZipEntries(asked, '1.0.0', {
        manifest: {name: 'Nice\nFrom: github.com/turtle/trusted\u202e', author: 'A'.repeat(500)},
    }));
    ExtDBus.setConfirmHook(null);
    const install = manager.installFile(askedZip).then(() => null, e => e);
    const dialogText = () => {
        // (The hidden log-out dialog has an empty one.)
        const find = a => a.has_style_class_name?.('message-dialog-description') ? a.text
            : a.get_children().map(find).find(text => text) ?? null;
        return find(Main.layoutManager.modalDialogGroup);
    };
    await waitFor(() => dialogText(), 'the install dialog');
    check(!exists(`${base}/${asked}`), 'nothing is installed while the question is open');
    const lines = dialogText().split('\n');
    check(lines.filter(l => l.startsWith('From: ')).length === 1 && !dialogText().includes('\u202e'),
        'a package\'s name can\'t add lines to the question');
    check(lines[0].length < 160, `nor its author push the buttons away (${lines[0].length} characters)`);
    await screenshot('install-question');
    await pressKey(Clutter.KEY_Escape);
    check((await install)?.name === 'InstallCancelled', 'Escape cancels');
    check(!exists(`${base}/${asked}`) && Manifest.listChildren(Manifest.paths.staging).length === 0,
        'and leaves nothing behind');
    ExtDBus.setConfirmHook(() => true);
    await settle(300);

    // Installing the same file again repairs it.
    const id = 'com.test.repair';
    const zip = await makeZip('repair.turtle-ext', extensionZipEntries(id, '1.0.0', {source: probeSource({controlId: 'repair', label: 'ok'})}));
    await manager.installFile(zip, {confirm: false});
    const dir = manager.describe(id).loadedFrom;
    await manager.disable(id);
    GLib.unlink(`${dir}/extension.js`);
    await expectReject(manager.enable(id), /entry|extension\.js/i, 'a damaged extension doesn\'t start');
    await manager.installFile(zip, {confirm: false});
    check(states(id) === 'enabled' && exists(`${dir}/extension.js`), 'installing the same file again repairs it');

    // Uninstalling removes read-only folders, and wins over what was asked
    // for meanwhile.
    write(`${dir}/ro/file.txt`, 'x');
    GLib.chmod(`${dir}/ro`, 0o555);
    const gone = manager.uninstall(id);
    const late = manager.disable(id);
    await gone;
    await expectReject(late, /No extension/, 'turning it off while it\'s uninstalled does nothing');
    check(!exists(`${base}/${id}`) && !manager.index.get(id), 'uninstalling leaves nothing behind');

    // An id every JavaScript object has a property for.
    const odd = await makeZip('odd.turtle-ext', extensionZipEntries('constructor', '1.0.0', {source: probeSource({controlId: 'odd'})}));
    check(await manager.installFile(odd, {confirm: false}) === 'constructor', 'an extension may be named "constructor"');
    await manager.uninstall('constructor');

    // enable() that never finishes doesn't block the rest.
    GLib.setenv('TURTLE_EXT_ENABLE_WAIT', '0.3', true);
    const hang = 'com.test.hang';
    write(`${tmp}/hang/manifest.json`, manifestJson(hang, '1.0.0'));
    write(`${tmp}/hang/extension.js`,
        'export default class { async enable() { await new Promise(() => {}); } disable() {} }\n');
    await manager.link(`${tmp}/hang`, {confirm: false});
    check(manager.crashGuard.state.enabling === null, 'an enable() that never finishes isn\'t waited for');
    await manager.uninstall(hang);
    check(!manager.index.get(hang), 'it can be uninstalled');
    // One that fails after that is an error like any other.
    write(`${tmp}/late/manifest.json`, manifestJson('com.test.late', '1.0.0'));
    write(`${tmp}/late/extension.js`, `import GLib from 'gi://GLib';
export default class {
    async enable() {
        await new Promise(r => GLib.timeout_add(0, 900, () => r() ?? false));
        throw new Error('too late');
    }
}
`);
    await manager.link(`${tmp}/late`, {confirm: false});
    await waitFor(() => states('com.test.late') === 'error', 'the late failure');
    check(manager.describe('com.test.late').error === 'too late', 'a late failure is reported');
    await manager.uninstall('com.test.late');
    // An update that fails after that goes back to the version before.
    const lateId = 'com.test.lateupdate';
    await manager.installFile(await makeZip('late1.turtle-ext',
        extensionZipEntries(lateId, '1.0.0', {source: probeSource({label: 'l1'})})), {confirm: false});
    await manager.installFile(await makeZip('late2.turtle-ext',
        extensionZipEntries(lateId, '2.0.0', {source: `import GLib from 'gi://GLib';
export default class {
    async enable() {
        await new Promise(r => GLib.timeout_add(0, 900, () => r() ?? false));
        throw new Error('too late');
    }
}
`})), {confirm: false});
    check(manager.index.get(lateId).version === '2.0.0', 'a slow update is installed');
    await waitFor(() => registry.get(`ext:${lateId}:probe`)?.shortText === 'l1', 'the version before to run again');
    check(states(lateId) === 'enabled' && manager.index.get(lateId).version === '1.0.0' &&
        manager.crashGuard.getPendingUpdate(lateId) === null, 'an update that fails late is undone');
    await manager.uninstall(lateId);
    GLib.unsetenv('TURTLE_EXT_ENABLE_WAIT');

    // Linking again, or another folder, runs the files there now.
    const linked = 'com.test.relink';
    const make = (folder, label) => {
        write(`${tmp}/${folder}/manifest.json`, manifestJson(linked, '1.0.0'));
        write(`${tmp}/${folder}/extension.js`, probeSource({controlId: 'relink', label}));
    };
    make('relink1', 'first');
    await manager.link(`${tmp}/relink1`, {confirm: false});
    await manager.uninstall(linked);
    make('relink1', 'second');
    await manager.link(`${tmp}/relink1`, {confirm: false});
    check(ran('relink') === 'second', `linked again: it runs the new code (${ran('relink')})`);
    manager.setAutoReload(linked, true);
    make('relink2', 'other');
    await manager.link(`${tmp}/relink2`, {confirm: false});
    check(ran('relink') === 'other', `linked to another folder: it runs that one (${ran('relink')})`);
    check(manager.watcher(linked)?.watchedFolders[0] === `${tmp}/relink2`, 'and Auto Reload watches it');
    await manager.uninstall(linked);

    // An indicator that isn't an actor only costs that control its own.
    const bad = 'com.test.badactor';
    write(`${tmp}/badactor/manifest.json`, manifestJson(bad, '1.0.0'));
    write(`${tmp}/badactor/extension.js`, `export default class {
    enable(ctx) {
        ctx.registerControl({id: 'bad', name: 'Bad', icon: 'dialog-information-symbolic',
            placement: 'panel', createIndicatorActor: () => 'not an actor'});
    }
}
`);
    await manager.link(`${tmp}/badactor`, {confirm: false});
    await settle(300);
    check(statusButton(`ext:${bad}:bad`), 'its button shows');
    check(/must return a Clutter\.Actor/.test(manager.describe(bad).lastError), 'and Settings can say what\'s wrong');
    await manager.uninstall(bad);

    // Two updates in one session are both undone after a crash.
    const guard = new CrashGuard();
    guard.begin();
    guard.setPendingUpdate('com.test.a', {id: 'com.test.a', fromDir: '1', toDir: '2', tag: null});
    guard.setPendingUpdate('com.test.b', {id: 'com.test.b', fromDir: '1', toDir: '2', tag: null});
    const after = new CrashGuard().begin();
    check(after.rollbacks.map(r => r.id).join() === 'com.test.a,com.test.b', 'a crash undoes every update since');
    manager.crashGuard._write();
}

function sha256Of(path) {
    const [, bytes] = file(path).load_contents(null);
    return GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes);
}

async function testGitHub() {
    const gh = new FakeGitHub();
    manager.settings.set_string('github-api-base', gh.base);
    const id = 'com.test.gh';
    const cid = `ext:${id}:probe`;
    const repo = 'turtle/gh-ext';
    const v1 = await makeZip('gh-1.turtle-ext', extensionZipEntries(id, '1.0.0', {source: probeSource({label: 'g1'})}));
    await gh.publish(repo, 'v1.0.0', v1);

    await expectReject(manager.installGitHub('not a repo', {confirm: false}), /isn't a GitHub repository/,
        'a bad repository name is refused');
    await expectReject(manager.installGitHub('turtle/missing', {confirm: false}), /no releases/,
        'a repository without releases is refused');

    await manager.installGitHub(`github:${repo}`, {confirm: false});
    await settle(200);
    const entry = () => manager.index.get(id);
    check(entry()?.source?.type === 'github' && entry().source.tag === 'v1.0.0' && !entry().source.pinned,
        'installs the latest release');
    check(entry().source.assetName.endsWith('.turtle-ext'), 'the .turtle-ext asset, not the source or a .zip');
    check(entry().source.sha256 === sha256Of(v1), 'its SHA-256 is recorded');
    check(registry.get(cid)?.shortText === 'g1', 'and it runs');
    check(!entry().disableUpdates, 'updates are on for it');

    // ETag: a 304 still knows the release.
    let updates = await manager.checkUpdates();
    check(updates.length === 0 && gh.notModified >= 1, `nothing new (a 304 used the cached release: ${gh.notModified})`);

    // A new release: found, then installed hot.
    manager._extensions.get(id).ctx.store.set('kept', 'gh');
    const v2 = await makeZip('gh-2.turtle-ext', extensionZipEntries(id, '1.1.0', {source: probeSource({label: 'g2'})}));
    await gh.publish(repo, 'v1.1.0', v2);
    updates = await manager.checkUpdates();
    check(updates.length === 1 && updates[0].latest === 'v1.1.0', 'Check Now finds v1.1.0');
    check(manager.describe(id).updateAvailable === 'v1.1.0', 'Settings can show it');
    const oldDir = entry().activeDir;
    const updated = await manager.update(id);
    await settle(200);
    check(updated.includes(id) && entry().source.tag === 'v1.1.0', 'Update installs it');
    check(registry.get(cid)?.shortText === 'g2', 'hot, without logging out');
    check(manager._extensions.get(id).store.get('kept') === 'gh', 'ctx.store is kept');
    const pending = manager.crashGuard.pendingUpdate;
    check(pending?.id === id && pending.fromDir === oldDir, 'the update is pending in startup.json');
    check(exists(`${Manifest.paths.previous.get_path()}/${id}/${oldDir}`), 'the previous version is kept');

    // An update whose enable() throws: back to the running version.
    const v3 = await makeZip('gh-3.turtle-ext', extensionZipEntries(id, '1.2.0', {source: probeSource({label: 'g3', fail: true})}));
    await gh.publish(repo, 'v1.2.0', v3);
    const dirBefore = entry().activeDir;
    await expectReject(manager.update(id).then(r => {
        if (!r.length)
            throw new Error('not updated');
    }), /failed to start|not updated/, 'an update that fails to start is refused');
    await settle(200);
    check(entry().activeDir === dirBefore && entry().source.tag === 'v1.1.0', 'the installed version stays');
    check(registry.get(cid)?.shortText === 'g2' && manager._extensions.get(id).state === 'enabled',
        'and runs again');
    check(!exists(`${Manifest.paths.extensions.get_path()}/${id}/${'1.2.0'}`) &&
        !Manifest.listChildren(Manifest.paths.extensions.get_child(id)).some(i => i.get_name().startsWith('1.2.0-')),
    'the failed version\'s files are gone');

    // A crash after the update: the next start rolls back.
    const rollbackState = {
        running: true, startupInProgress: false, crashCount: 0, enabling: null,
        pendingUpdates: [{...pending, session: 'earlier'}], safeMode: false,
    };
    Manifest.writeAtomically(Manifest.paths.startup, JSON.stringify(rollbackState));
    const guard = new CrashGuard();
    const recovery = guard.begin();
    check(recovery.rollbacks[0]?.id === id && !recovery.safeMode, 'a crash with an update pending asks for a rollback');
    await manager.disable(id);
    check(manager._rollBack(recovery.rollbacks[0]), 'rolled back');
    check(entry().activeDir === oldDir && entry().source.skipTag === 'v1.1.0',
        'to the previous version, skipping the failed release');
    check(!exists(`${Manifest.paths.previous.get_path()}/${id}`), 'extensions-prev/ is emptied');
    await manager.enable(id);
    await settle(200);
    check(registry.get(cid)?.shortText === 'g1', 'the previous version runs');

    // The crash guard's other cases.
    Manifest.writeAtomically(Manifest.paths.startup, JSON.stringify(
        {running: true, startupInProgress: true, crashCount: 0, enabling: id}));
    let r = new CrashGuard().begin();
    check(r.disable === id && !r.safeMode, 'a crash while enabling an extension turns that one off');
    Manifest.writeAtomically(Manifest.paths.startup, JSON.stringify(
        {running: true, startupInProgress: true, crashCount: 0}));
    r = new CrashGuard().begin();
    check(!r.safeMode, 'one unexplained crash: no Safe Mode yet');
    r = new CrashGuard().begin();
    check(r.safeMode, 'two in a row: Extensions Safe Mode');
    Manifest.writeAtomically(Manifest.paths.startup, JSON.stringify(
        {running: false, startupInProgress: false, crashCount: 0}));
    r = new CrashGuard().begin();
    check(!r.safeMode && !r.disable && !r.rollbacks.length && !r.crashed, 'a clean logout is no crash');
    Manifest.writeAtomically(Manifest.paths.startup, JSON.stringify(
        {running: true, pendingUpdate: {id: 'com.test.old', fromDir: 'a', toDir: 'b'}}));
    r = new CrashGuard().begin();
    check(r.rollbacks[0]?.id === 'com.test.old', 'an update left pending by an older Turtle Shell is undone too');
    // Back to the manager's own state.
    manager.crashGuard._write();

    // Pinned to a tag, with a SHA-256.
    const pid = 'com.test.pinned';
    const p1 = await makeZip('pin-1.turtle-ext', extensionZipEntries(pid, '1.0.0', {source: probeSource({controlId: 'pin', label: 'p1'})}));
    await gh.publish('turtle/pinned', 'v1.0.0', p1);
    const p2 = await makeZip('pin-2.turtle-ext', extensionZipEntries(pid, '2.0.0', {source: probeSource({controlId: 'pin', label: 'p2'})}));
    await gh.publish('turtle/pinned', 'v2.0.0', p2, {digest: `sha256:${'0'.repeat(64)}`});
    await expectReject(manager.installGitHub('turtle/pinned@v1.0.0', {confirm: false, sha256: 'f'.repeat(64)}),
        /SHA-256/, 'a release not matching its SHA-256 pin is refused');
    check(!manager.index.get(pid), 'nothing is installed then');
    await expectReject(manager.installGitHub('turtle/pinned', {confirm: false}), /SHA-256/,
        'an asset not matching GitHub\'s digest is refused');
    await manager.installGitHub('turtle/pinned@v1.0.0', {confirm: false, sha256: sha256Of(p1)});
    const pinned = manager.index.get(pid);
    check(pinned?.source.pinned && pinned.source.tag === 'v1.0.0' && pinned.disableUpdates,
        'owner/repo@tag pins it, with updates off');
    check(gh.requests.some(p => p.endsWith('/releases/tags/v1.0.0')), 'through /releases/tags/<tag>');
    check((await manager.update(pid)).length === 0, 'a pinned extension isn\'t updated');

    // The latest release needs a newer extension API: the newest one this
    // shell runs.
    const nid = 'com.test.newer';
    const ncid = `ext:${nid}:newer`;
    const newer = async (version, label, apiVersion) => {
        const zip = await makeZip(`newer-${version}.turtle-ext`, extensionZipEntries(nid, version,
            {source: probeSource({controlId: 'newer', label}), manifest: {apiVersion}}));
        await gh.publish('turtle/newer', `v${version}`, zip);
    };
    await newer('1.0.0', 'n1', 1);
    await newer('1.1.0', 'n2', '1.1');
    await newer('2.0.0', 'n3', '1.2');
    await manager.installGitHub('turtle/newer', {confirm: false});
    await settle(200);
    const nsource = () => manager.index.get(nid)?.source;
    check(nsource()?.tag === 'v1.1.0' && registry.get(ncid)?.shortText === 'n2',
        `the latest needs API 1.2: v1.1.0 is installed, the newest this shell runs (${nsource()?.tag})`);
    check(gh.requests.includes('/repos/turtle/newer/releases'), 'found in the list of releases');
    const kept = () => Manifest.listChildren(Manifest.paths.extensions.get_child(nid)).map(i => i.get_name());
    check(!kept().some(n => n.startsWith('2.0.0-')), `the release it can't run isn't kept (${kept()})`);
    let found = await manager.checkUpdates();
    check(found.some(u => u.id === nid && u.latest === 'v2.0.0'), 'Check Now sees v2.0.0');
    await expectReject(manager.update(nid), /needs extension API 1\.2; this Turtle Shell has 1\.1/,
        'updating to a release it can\'t run is refused');
    check(nsource().tag === 'v1.1.0' && nsource().skipTag === 'v2.0.0' && registry.get(ncid)?.shortText === 'n2',
        'v1.1.0 keeps running, v2.0.0 is skipped');
    found = await manager.checkUpdates();
    check(!found.some(u => u.id === nid), 'and not offered again');
    await newer('2.1.0', 'n4', '1.0');
    await newer('3.0.0', 'n5', '2.0');
    const updatedNewer = await manager.update(nid);
    await settle(200);
    check(updatedNewer.includes(nid) && nsource().tag === 'v2.1.0' && registry.get(ncid)?.shortText === 'n4',
        `an update past a release it can't run takes the newest it runs (${nsource().tag})`);
    check(nsource().skipTag === 'v3.0.0', 'the newer one isn\'t offered every day');
    check(!kept().some(n => n.startsWith('3.0.0-')), 'and isn\'t kept');
    await manager.uninstall(nid);

    // Rate limits.
    gh.rateLimited = true;
    await expectReject(manager.checkUpdates(), /rate limit/, 'GitHub\'s rate limit is reported');
    const before = gh.requests.length;
    await expectReject(manager.checkUpdates(), /rate limit/, 'and respected');
    check(gh.requests.length === before, 'without asking GitHub again');
    gh.rateLimited = false;
    manager._github.rateLimitedUntil = 0;

    // turtle-ext, over D-Bus.
    await testCli(id, gh);

    await manager.uninstall(id);
    await manager.uninstall(pid);
    gh.destroy();
    manager.settings.reset('github-api-base');
}

async function cli(...args) {
    return run_(['gjs', '-m', SRC.get_child('data').get_child('turtle-ext.js').get_path(), ...args]);
}

async function testCli(id, gh) {
    let r = await cli('list', '--json');
    check(r.ok, `turtle-ext list works (${r.stderr.trim()})`);
    const list = JSON.parse(r.stdout);
    check(list.some(e => e.id === id && e.sourceType === 'github'), 'turtle-ext list shows the extensions');
    r = await cli('info', id);
    check(r.ok && r.stdout.includes('github.com/turtle/gh-ext'), 'turtle-ext info');
    r = await cli('disable', id);
    check(r.ok && manager._extensions.get(id).state === 'disabled', 'turtle-ext disable');
    r = await cli('enable', id);
    check(r.ok && manager._extensions.get(id).state === 'enabled', 'turtle-ext enable');
    r = await cli('logs', id);
    check(r.ok && r.stdout.includes('enabled'), 'turtle-ext logs');
    r = await cli('reload', 'com.nope.missing');
    check(!r.ok && r.stderr.includes('No extension'), 'errors come back as messages');
    r = await cli('frobnicate');
    check(r.status === 2, 'an unknown command is a usage error');

    // Link a folder through D-Bus (the confirm hook answers).
    const dir = `${tmp}/cli-linked`;
    write(`${dir}/manifest.json`, manifestJson('com.test.cli', '1.0.0'));
    write(`${dir}/extension.js`, probeSource({controlId: 'cli', label: 'c'}));
    r = await cli('link', dir);
    check(r.ok && registry.get('ext:com.test.cli:cli'), `turtle-ext link (${r.stderr.trim()})`);
    r = await cli('watch', 'com.test.cli');
    check(r.ok && manager.watcher('com.test.cli'), 'turtle-ext watch');
    r = await cli('stop', 'com.test.cli');
    check(r.ok && !manager.watcher('com.test.cli'), 'turtle-ext stop');
    r = await cli('uninstall', 'com.test.cli');
    check(r.ok && !registry.get('ext:com.test.cli:cli'), 'turtle-ext uninstall');

    // Install a .turtle-ext file.
    const pkg = await makeZip('cli.turtle-ext', extensionZipEntries('com.test.clifile', '1.0.0',
        {source: probeSource({controlId: 'clifile', label: 'cf'})}));
    r = await cli('install', pkg);
    check(r.ok && registry.get('ext:com.test.clifile:clifile') &&
        manager.index.get('com.test.clifile')?.source?.type === 'file',
    `turtle-ext install <file.turtle-ext> (${r.stderr.trim()})`);
    r = await cli('info', 'com.test.clifile');
    check(r.ok && r.stdout.includes('extension file'), 'turtle-ext info names the extension file');
    await manager.uninstall('com.test.clifile');

    await testInstallLinks(gh);
}

// Stands in for org.freedesktop.Notifications (a session's notification
// service; headless tests have none): counts turtle-ext open's "couldn't
// install" notifications. On its own connection, since the shell exports
// /org/freedesktop/Notifications on the session one.
let failureNotices = 0;
async function fakeNotifications() {
    const conn = Gio.DBusConnection.new_for_address_sync(
        Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null),
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        null, null);
    const impl = Gio.DBusExportedObject.wrapJSObject(`<node>
      <interface name="org.freedesktop.Notifications">
        <method name="Notify">
          <arg type="s" direction="in"/><arg type="u" direction="in"/>
          <arg type="s" direction="in"/><arg type="s" direction="in"/>
          <arg type="s" direction="in"/><arg type="as" direction="in"/>
          <arg type="a{sv}" direction="in"/><arg type="i" direction="in"/>
          <arg type="u" direction="out"/>
        </method>
      </interface></node>`, {
        Notify(_app, _replaces, _icon, summary) {
            if (summary === 'Couldn\'t install the extension')
                failureNotices++;
            return 1;
        },
    });
    impl.export(conn, '/org/freedesktop/Notifications');
    const owned = await new Promise(resolve => {
        Gio.bus_own_name_on_connection(conn, 'org.freedesktop.Notifications',
            Gio.BusNameOwnerFlags.NONE, () => resolve(true), () => resolve(false));
    });
    check(owned, 'the stand-in notification service has its name');
    return () => {
        impl.unexport();
        conn.close_sync(null);
    };
}

// turtle-ext open: turtle-ext://install links (the extension site's Install
// button, via org.gnome.Shell.Turtle.Extensions.desktop).
async function testInstallLinks(gh) {
    const uid = 'com.test.url';
    const ucid = `ext:${uid}:url`;
    const pkg = await makeZip('url.turtle-ext', extensionZipEntries(uid, '1.0.0',
        {source: probeSource({controlId: 'url', label: 'u'})}));
    await gh.publish('turtle/url-ext', 'v1.0.0', pkg);
    const stopNotifications = await fakeNotifications();
    const requests = gh.requests.length;
    for (const bad of [
        'https://example.com/',
        'turtle-ext://remove?repo=turtle/url-ext',
        'turtle-ext://install',
        'turtle-ext://install?repo=../etc',
        'turtle-ext://install?repo=turtle/url-ext&tag=a%40b',
        'turtle-ext://install?repo=turtle/url-ext&sha256=xyz',
    ]) {
        // eslint-disable-next-line no-await-in-loop
        const r = await cli('open', bad);
        check(r.status === 2, `turtle-ext open refuses ${bad}`);
    }
    check(gh.requests.length === requests, 'without asking GitHub');
    await waitFor(() => failureNotices >= 6, 'a notification for each bad link', 5000);

    // Saying no: nothing installed, and no "couldn't install" notification.
    let asked = null;
    ExtDBus.setConfirmHook(info => {
        asked = info;
        return false;
    });
    let notices = failureNotices;
    let r = await cli('open', 'turtle-ext://install?repo=turtle/url-ext');
    ExtDBus.setConfirmHook(() => true);
    check(!r.ok && asked?.id === uid && asked.source.includes('turtle/url-ext'),
        `an install link asks first (${r.stderr.trim()})`);
    check(!manager.index.get(uid), 'saying no installs nothing');
    await settle(300);
    check(failureNotices === notices, 'and needs no notification');

    // A link pinned to a tag and SHA-256 (percent-encoded).
    const sha = sha256Of(pkg);
    r = await cli('open', `turtle-ext://install?repo=turtle%2Furl-ext&tag=v1.0.0&sha256=${sha}`);
    const entry = manager.index.get(uid);
    check(r.ok && r.stdout.includes(`Installed ${uid}`), `turtle-ext open installs (${r.stderr.trim()})`);
    check(entry?.source?.type === 'github' && entry.source.repo === 'turtle/url-ext' &&
        entry.source.pinned && entry.source.tag === 'v1.0.0' && entry.source.sha256 === sha,
    'from GitHub, pinned to the link\'s tag and SHA-256');
    await settle(200);
    check(registry.get(ucid)?.shortText === 'u', 'and it runs');
    await manager.uninstall(uid);

    // A failure the user didn't cause is reported.
    notices = failureNotices;
    r = await cli('open', 'turtle-ext://install?repo=turtle/missing');
    check(!r.ok && r.status === 1, 'a link to a repository without releases fails');
    await waitFor(() => failureNotices > notices, 'a notification saying why', 5000);
    stopNotifications();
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
    await Scripting.disableHelperAutoExit();

    input = new Input();
    const monitor = Main.layoutManager.primaryMonitor;
    await input.move([monitor.x + monitor.width / 2, monitor.y + monitor.height / 2], 300);
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to hide');
    }

    controls = Main.turtleControls;
    check(controls, 'Turtle controls are on');
    registry = controls.registry;
    await waitFor(() => controls.ready, 'the stock controls', 10000);
    manager = controls.extensions;
    await manager?.ready;
    ExtDBus.setConfirmHook(() => true);

    tmp = GLib.dir_make_tmp('turtle-ext-test-XXXXXX');
    write(`${tmp}/zip.py`, ZIP_SCRIPT);
    try {
        testSandbox();
        testManifests();
        await testHardening();
        await testControlApi();
        await testPomodoro();
        await testVitals();
        await testMeters();
        await testZip();
        await testInstallSafety();
        await testGitHub();
    } finally {
        ExtDBus.setConfirmHook(null);
        try {
            Manifest.deleteRecursive(file(tmp));
        } catch {}
    }
    await screenshot('done');
    console.log('extensions test: all checks passed');
}
