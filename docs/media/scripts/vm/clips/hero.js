// media: wallpaper=f45-01-night.png
// media: env=TURTLE_FAKE_TOUCHPAD=1
// Hero: a brisk, real-speed workflow hitting Turtle Shell's headline features:
//  1. Empty desktop (clear top bar, blurred dock) -> Documents folder popup ->
//     drag Meeting Notes.txt onto Text Editor's dock icon.
//  2. Files dock icon -> Window Picker -> drag Documents out from Workspace 2
//     onto Workspace 1.
//  3. Mac-style Bring Forward + dimmed background -> drag Budget 2027.csv
//     straight out of the dimmed Files window behind into Text Editor.
//  4. Super+Up maximize (adaptive solid-black top bar + dock intellihide) ->
//     Super+Down restore -> drag Text Editor's titlebar to the top bar's
//     workspace indicator to drop it onto Workspace 2 via the live strip.
//  5. Super+Alt+Right workspace switch -> Overview -> drag Pictures into the
//     gap between workspaces to create a new workspace in between.
//  6. Spotlight workflow: Super+Space Search -> Super+A Apps -> Super+V
//     Clipboard history.
//  7. Quick Settings (audio output, Bluetooth devices) -> toggle Caffeine on.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {getStore} from 'resource:///org/gnome/shell/ui/turtle/bluetooth/store.js';

import {STAGE, center, openFiles, prepare, settings, spawn, waitFor, windowsOf} from '../common.js';

// "Meeting Notes.txt" in the Documents folder popup (frame-relative).
const NOTES_IN_POPUP = [168, 94];
// "Budget 2027.csv" in the 640x440 Documents Files window (frame-relative).
const CSV_IN_FILES = [91, 118];

const FakeDevice = GObject.registerClass({
    Properties: {
        'alias': GObject.ParamSpec.string('alias', null, null, GObject.ParamFlags.READWRITE, ''),
        'name': GObject.ParamSpec.string('name', null, null, GObject.ParamFlags.READWRITE, ''),
        'address': GObject.ParamSpec.string('address', null, null, GObject.ParamFlags.READWRITE, ''),
        'icon': GObject.ParamSpec.string('icon', null, null, GObject.ParamFlags.READWRITE, ''),
        'type': GObject.ParamSpec.uint('type', null, null, GObject.ParamFlags.READWRITE, 0, 0xffffffff, 0),
        'connected': GObject.ParamSpec.boolean('connected', null, null, GObject.ParamFlags.READWRITE, false),
        'connectable': GObject.ParamSpec.boolean('connectable', null, null, GObject.ParamFlags.READWRITE, true),
        'paired': GObject.ParamSpec.boolean('paired', null, null, GObject.ParamFlags.READWRITE, true),
        'trusted': GObject.ParamSpec.boolean('trusted', null, null, GObject.ParamFlags.READWRITE, true),
        'battery-type': GObject.ParamSpec.uint('battery-type', null, null, GObject.ParamFlags.READWRITE, 0, 2, 0),
        'battery-percentage': GObject.ParamSpec.double('battery-percentage', null, null,
            GObject.ParamFlags.READWRITE, 0, 100, 0),
    },
}, class FakeDevice extends GObject.Object {
    constructor(path, props) {
        super(props);
        this._path = path;
    }

    get_object_path() {
        return this._path;
    }
});

const FakeClient = GObject.registerClass({
    Properties: {
        'active': GObject.ParamSpec.boolean('active', null, null, GObject.ParamFlags.READWRITE, true),
    },
    Signals: {
        'devices-changed': {},
        'device-removed': {param_types: [GObject.TYPE_STRING]},
    },
}, class FakeClient extends GObject.Object {
    constructor(devices) {
        super();
        this.devices = devices;
    }

    *getDevices() {
        yield* this.devices;
    }

    async toggleDevice(device) {
        device.connected = !device.connected;
        this.emit('devices-changed');
    }
});

function setupControlsStandIns(Main) {
    const {registry} = Main.turtleControls;
    const volume = registry.get('gnome.volume-output')?.sliderTile;
    if (volume) {
        volume._lookupDevice = () => ({description: 'Speakers', origin: 'Built-in Audio'});
        volume.iconName = 'audio-volume-medium-symbolic';
        volume.menuEnabled = false;
        volume._shouldBeVisible = () => true;
        volume.visible = true;
        volume.slider.value = 0.62;
        volume._control?.emit('active-output-update', 1);
    }
    const store = getStore();
    const devices = [
        new FakeDevice('/org/bluez/hci0/dev_AA_BB_CC_DD_EE_01', {
            alias: 'Galaxy Buds', address: 'AA:BB:CC:DD:EE:01', icon: 'audio-headphones',
            type: 64, connected: true, battery_type: 1, battery_percentage: 68,
        }),
        new FakeDevice('/org/bluez/hci0/dev_AA_BB_CC_DD_EE_02', {
            alias: 'MX Master', address: 'AA:BB:CC:DD:EE:02', icon: 'input-mouse',
            type: 512, connected: true, battery_type: 1, battery_percentage: 54,
        }),
        new FakeDevice('/org/bluez/hci0/dev_AA_BB_CC_DD_EE_03', {
            alias: 'MX Keys', address: 'AA:BB:CC:DD:EE:03', icon: 'input-keyboard',
            type: 256, connected: false,
        }),
    ];
    store.attachClient(new FakeClient(devices));
    const qs = Main.panel.statusArea.quickSettings;
    const bt = qs._bluetooth?.quickSettingsItems?.[0];
    if (bt) {
        bt.visible = true;
        bt.checked = true;
    }
}

async function copyClip(Scripting, history, fill) {
    const before = history._items?.length ?? 0;
    fill(St.Clipboard.get_default());
    await waitFor(() => (history._items?.length ?? 0) > before, 'clipboard copy', 4000)
        .catch(() => console.log('media: clipboard copy not recorded'));
    await Scripting.sleep(150);
}

function findPickerItem(picker, window) {
    const walk = actor => {
        if (actor.metaWindow === window)
            return actor;
        for (const child of actor.get_children()) {
            const found = walk(child);
            if (found)
                return found;
        }
        return null;
    };
    return walk(picker.actor ?? picker._list);
}

function previewOf(Main, win) {
    const walk = actor => {
        if (actor.metaWindow === win && actor.constructor.name.includes('WindowPreview'))
            return actor;
        for (const child of actor.get_children()) {
            const found = walk(child);
            if (found)
                return found;
        }
        return null;
    };
    return walk(Main.layoutManager.overviewGroup);
}

export async function record({R, Main, Scripting, cleanups}) {
    const turtle = settings('org.gnome.shell.turtle');
    turtle.set_string('background-click', 'bring-forward');
    turtle.set_boolean('dim-background-windows', true);
    turtle.set_double('dim-darkness', 0.28);
    turtle.set_boolean('drag-without-bringing-forward', true);
    // Avoid wall-clock hover lift during 6x slow-down drag.
    turtle.set_boolean('bring-forward-while-dragging', false);

    // Match the Turtle session's workspace-switch shortcut so Super+Alt+Right works directly.
    settings('org.gnome.desktop.wm.keybindings').set_strv('switch-to-workspace-right', ['<Alt><Super>Right']);

    await prepare({folders: ['Documents', 'Downloads']});
    settings('org.gnome.shell.turtle.controls').set_strv('qs-grid', [
        'gnome.volume-output', 'gnome.bluetooth', 'gnome.dark-mode', 'gnome.dnd',
        'turtle.caffeine', 'turtle.touchpad', 'gnome.night-light', 'gnome.power-mode',
    ]);
    await Scripting.sleep(300);

    const dock = Main.dock;
    const vws = Main.virtualWorkspaces;
    const controls = Main.turtleControls;
    await waitFor(() => controls?.ready, 'Turtle controls');
    setupControlsStandIns(Main);

    // VM test bus cannot D-Bus-activate Text Editor; launch via Exec line on dock drop.
    const dockDrop = Main.dockDrop;
    const launchApp = dockDrop._launchApp;
    dockDrop._launchApp = (app, uris) => {
        if (app.get_id() !== 'org.gnome.TextEditor.desktop')
            return launchApp.call(dockDrop, app, uris);
        return spawn(['gnome-text-editor', ...uris]);
    };
    cleanups.push(() => {
        dockDrop._launchApp = launchApp;
    });

    // Populate Clipboard history (oldest first).
    const history = Main.spotlight.clipboard;
    history.settings.set_boolean('save-images', true);
    const text = t => c => c.set_text(St.ClipboardType.CLIPBOARD, t);
    await copyClip(Scripting, history, text('https://github.com/project-turtle/turtle-shell'));
    await copyClip(Scripting, history, text('sudo dnf copr enable rylydou/turtle-shell-nightly'));
    const [, png] = GLib.file_get_contents(`${STAGE}/clip-image.png`);
    await copyClip(Scripting, history, c => c.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(png)));
    await copyClip(Scripting, history, text('Tram 28 early, before the crowds'));
    await copyClip(Scripting, history, text('Design review moved to Thursday 10:30 — room 4B'));
    const pin = history._items?.find(i => i.text?.startsWith('sudo dnf'));
    if (pin)
        history.setPinned(pin, true);

    // Two Files windows waiting on Workspace 2 so Workspace 1 starts clean
    // and clicking Files on the dock opens the Window Picker.
    const docs = await openFiles('Documents', [60, 80, 640, 440]);
    vws.moveWindowTo(docs, 0, 1, {animate: false});
    await Scripting.sleep(250);
    const pictures = await openFiles('Pictures', [220, 100, 660, 440]);
    vws.moveWindowTo(pictures, 0, 1, {animate: false});
    await Scripting.sleep(450);

    await waitFor(() => dock.isShown, 'the dock to show on the empty desktop');
    await R.glide(860, 340, 10);
    await R.wait(400);

    // --- RECORDING START ---
    await R.start();
    await R.wait(300);

    // 1. Pinned Documents folder popup -> drag Meeting Notes.txt onto Text Editor's dock icon.
    const folder = dock.folders.getFolderItems()[0];
    const [fx, fy] = center(folder);
    R.mark('folder-popup');
    await R.click(fx, fy, {glideMs: 280});
    const popup = Main.dockFolders;
    await waitFor(() => popup?.isOpen && popup.window?.get_compositor_private()?.visible,
        'the folder popup', 8000);
    await R.wait(180);

    const pf = popup.window.get_frame_rect();
    const [nx, ny] = [pf.x + NOTES_IN_POPUP[0], pf.y + NOTES_IN_POPUP[1]];
    const editorIcon = dock.getAppItems().find(i => i.app.get_id() === 'org.gnome.TextEditor.desktop');
    const er = editorIcon.rect;
    const editorAt = [Math.round(er.x + er.width / 2), Math.round(er.y + er.height / 2)];

    await R.glide(nx, ny, 220);
    await R.wait(60);
    R.mark('dock-drop');
    await R.press();
    await R.wait(50);
    await R.glide(nx + 14, ny + 12, 90);
    await R.glide(editorAt[0], editorAt[1] - 6, 380);
    await R.glide(...editorAt, 100);
    await R.wait(100);
    const editorsBefore = windowsOf('org.gnome.TextEditor').length;
    await R.release();
    await waitFor(() => windowsOf('org.gnome.TextEditor').length > editorsBefore,
        'Text Editor to open', 15000).catch(e => console.log(e.message));
    const editor = windowsOf('org.gnome.TextEditor')[0];
    editor?.move_resize_frame(false, 580, 150, 640, 430);
    if (editor)
        await waitFor(() => editor.get_compositor_private()?.visible, 'Text Editor visible', 5000).catch(() => {});
    editor?.move_resize_frame(false, 580, 150, 640, 430);
    await R.wait(360);

    // 2. Files dock icon -> Window Picker -> pull Documents from Workspace 2 onto Workspace 1.
    const filesIcon = dock.getAppItems().find(i => i.app.get_id() === 'org.gnome.Nautilus.desktop');
    const frIcon = filesIcon.rect;
    R.mark('window-picker');
    await R.click(frIcon.x + frIcon.width / 2, frIcon.y + frIcon.height / 2, {glideMs: 280});
    await waitFor(() => dock.apps?.picker, 'the window picker', 5000);
    await R.wait(350);

    const pickerItem = findPickerItem(dock.apps.picker, docs);
    if (!pickerItem)
        throw new Error('media: no picker preview for Documents');
    const [pix, piy] = center(pickerItem);
    await R.glide(pix, piy - 8, 220);
    await R.wait(60);
    R.mark('picker-drag');
    await R.press();
    await R.wait(50);
    await R.glide(pix + 12, piy - 30, 110);
    await R.glide(380, 300, 380);
    await R.wait(80);
    await R.release();
    await waitFor(() => vws.getWorkspaceOf(docs) === vws.getActive(0), 'Documents to land here', 5000)
        .catch(e => console.log(e.message));
    // Ensure Documents sits cleanly on the left overlapping Text Editor on the right.
    docs.move_resize_frame(false, 60, 80, 640, 440);
    await R.wait(360);

    // 3. Mac-style Bring Forward + Drag From Background (drag Budget 2027.csv into Text Editor).
    const edRect = editor.get_frame_rect();
    R.mark('bring-forward');
    await R.click(edRect.x + edRect.width - 140, edRect.y + edRect.height - 110, {glideMs: 240});
    await waitFor(() => global.display.focus_window === editor, 'Text Editor focused', 4000).catch(() => {});
    await R.wait(280);

    const docRect = docs.get_frame_rect();
    const [cx, cy] = [docRect.x + CSV_IN_FILES[0], docRect.y + CSV_IN_FILES[1]];
    await R.glide(cx, cy, 260);
    await R.wait(60);
    R.mark('bg-drag');
    await R.press();
    await R.wait(60);
    await R.glide(cx + 14, cy + 8, 90);
    await R.glide(edRect.x + edRect.width / 2 + 40, edRect.y + edRect.height / 2 + 10, 400);
    await R.wait(100);
    const titleBefore = editor.get_title();
    await R.release();
    await waitFor(() => editor.get_title() !== titleBefore, 'Text Editor to open CSV tab', 6000)
        .catch(e => console.log(e.message));
    await R.wait(420);

    // 4. Super+Up maximize (black top bar + dock intellihide), Super+Down restore,
    //    then titlebar drag to top bar -> live workspace strip -> drop on Workspace 2.
    R.mark('maximize');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_Up);
    await waitFor(() => editor.is_maximized?.() ?? editor.get_maximized?.(), 'editor maximized', 3000)
        .catch(() => editor.maximize?.());
    await R.wait(700);
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_Down);
    await waitFor(() => !(editor.is_maximized?.() ?? editor.get_maximized?.()), 'editor restored', 3000)
        .catch(() => editor.unmaximize?.());
    await R.wait(320);

    const edRect2 = editor.get_frame_rect();
    const [hx, hy] = [edRect2.x + 220, edRect2.y + 20];
    await R.glide(hx, hy, 250);
    R.mark('topbar-strip-drag');
    await R.press();
    await R.wait(60);
    await R.glide(hx - 10, hy + 8, 80);
    if (!Main.windowDrop.dragging) {
        const backend = global.stage.get_context().get_backend();
        editor.begin_grab_op(Meta.GrabOp.MOVING, backend.get_pointer_sprite(global.stage),
            global.display.get_current_time_roundtrip(), null);
    }
    const indicator = Main.panel.statusArea.workspaceIndicator;
    const [ix, iy] = center(indicator);
    await R.glide(ix + 20, iy + 60, 320);
    await R.glide(ix, iy, 200);
    await waitFor(() => Main.windowDrop.strip, 'workspace strip to drop', 4000)
        .catch(e => console.log(e.message));
    await R.wait(220);
    const thumb = Main.windowDrop.strip?._thumbnails?.[1];
    if (thumb) {
        const [tx, ty] = center(thumb);
        await R.glide(tx, ty, 280);
        await R.wait(100);
    }
    await R.release();
    await R.wait(360);

    // 5. Switch to Workspace 2 (Super+Alt+Right), open Overview, drag Pictures into
    //    the gap between workspaces to insert a new workspace in between.
    R.mark('switch-ws');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_Alt_L, Clutter.KEY_Right);
    await waitFor(() => vws.getActive(0) === 1 && !vws.isSwitching(0), 'switch to ws 2', 3000)
        .catch(async () => {
            vws.switchMonitor(0, 1);
            await waitFor(() => !vws.isSwitching(0), 'fallback switch to ws 2', 4000);
        });
    await R.wait(420);

    R.mark('overview');
    Main.keyDisplay?.show(['Super']);
    Main.overview.show();
    await waitFor(() => Main.overview.visible && !Main.overview.animationInProgress, 'overview open', 15000);
    await R.wait(260);

    const picPreview = previewOf(Main, pictures);
    if (picPreview) {
        const [px, py] = center(picPreview);
        await R.glide(px, py, 240);
        R.mark('overview-gap-drop');
        await R.press();
        await R.wait(60);
        await R.glide(px + 20, py - 24, 100);
        const strip = Main.overview._overview.controls._thumbnailsBox;
        const gap = () => {
            const [a, b] = strip._thumbnails;
            const [ax, ay] = a.get_transformed_position();
            const [aw, ah] = a.get_transformed_size();
            const [bx] = b.get_transformed_position();
            return [Math.round((ax + aw + bx) / 2), Math.round(ay + ah / 2)];
        };
        await R.glide(...gap(), 440);
        await waitFor(() => strip.slot?.mapped, 'strip slot open', 3000).catch(() => {});
        await R.wait(220);
        await R.glide(...gap(), 60);
        await R.release();
        await R.wait(400);
    }
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'overview hide', 15000);
    await R.wait(260);

    // 6. Spotlight: Search (Super+Space) -> Apps (Super+A) -> Clipboard (Super+V).
    R.mark('spotlight-search');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_space);
    await waitFor(() => Main.spotlight.isOpen, 'Spotlight');
    await R.wait(160);
    await R.type('cal', 70);
    await R.wait(520);

    R.mark('spotlight-apps');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_a);
    await waitFor(() => Main.spotlight.mode === 'apps', 'Apps view');
    await R.wait(720);

    R.mark('spotlight-clipboard');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_v);
    await waitFor(() => Main.spotlight.mode === 'clipboard', 'Clipboard view');
    await R.wait(820);
    await R.key(Clutter.KEY_Escape);
    await R.wait(220);

    // 7. Quick Settings -> toggle Caffeine on (shows audio, Bluetooth & status icon).
    const qs = Main.panel.statusArea.quickSettings;
    R.mark('quick-settings');
    await R.click(...center(qs), {glideMs: 280});
    await waitFor(() => qs.menu.isOpen, 'quick settings');
    await R.wait(380);
    const caffeine = controls.registry.get('turtle.caffeine');
    if (caffeine?.largeTile) {
        await R.click(...center(caffeine.largeTile), {glideMs: 220});
        await R.wait(480);
    }
    await R.key(Clutter.KEY_Escape);
    await R.wait(260);
    await R.glide(860, 340, 260);
    await R.wait(150);
}
