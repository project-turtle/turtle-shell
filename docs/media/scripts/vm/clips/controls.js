// media: wallpaper=glass-chip-d.png
// media: env=TURTLE_FAKE_TOUCHPAD=1
// Controls: the clear top bar turns solid black behind a maximized window
// (Super+Up); quick settings (audio device name above the volume slider,
// Bluetooth with its devices, Caffeine); Caffeine's right-click menu, whose
// Edit Layout… opens Edit Mode; then Caffeine is dragged from quick
// settings into the top bar. Recorded at 1920x1080, where the whole menu
// fits under the tile.
//
// Headless, the VM has no sound card or Bluetooth adapter: like
// tests/shell/turtleControls.js and turtleBluetooth.js, the clip stands in
// a speaker and three Bluetooth devices.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {getStore} from 'resource:///org/gnome/shell/ui/turtle/bluetooth/store.js';

import {center, openFiles, prepare, settings, useScreen, waitFor} from '../common.js';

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

function standIns(Main) {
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

function menuItem(menu, label) {
    return menu._getMenuItems().find(item => item.label?.text === label) ?? null;
}

export async function record({R, Main, Scripting}) {
    await useScreen(1920, 1080);
    await prepare();
    settings('org.gnome.shell.turtle.controls').set_strv('qs-grid', [
        'gnome.volume-output', 'gnome.bluetooth', 'gnome.dark-mode', 'gnome.dnd',
        'turtle.caffeine', 'turtle.touchpad', 'gnome.night-light', 'gnome.power-mode',
    ]);
    await Scripting.sleep(300);
    const controls = Main.turtleControls;
    await waitFor(() => controls?.ready, 'Turtle controls');
    standIns(Main);
    const files = await openFiles('Pictures', [330, 180, 940, 600]);
    files.activate(global.get_current_time());
    await R.wait(500);
    await R.glide(1060, 620, 10);

    await R.start();
    await R.wait(400);
    // Maximized (Super+Up): the top bar turns black.
    R.mark('maximize');
    await R.key(Clutter.KEY_Super_L, Clutter.KEY_Up);
    await waitFor(() => files.is_maximized?.() ?? files.get_maximized?.(), 'the window to maximize', 4000)
        .catch(() => {
            console.log('media: Super+Up did not maximize; maximizing directly');
            files.maximize?.();
        });
    await R.wait(900);

    // Quick settings.
    const qs = Main.panel.statusArea.quickSettings;
    R.mark('quick-settings');
    await R.click(...center(qs), {glideMs: 700});
    await waitFor(() => qs.menu.isOpen, 'quick settings');
    await R.wait(1100);

    // Caffeine's right-click menu, then its Edit Layout….
    const caffeine = controls.registry.get('turtle.caffeine');
    const [cx, cy] = center(caffeine.largeTile);
    R.mark('context-menu');
    await R.click(cx - 20, cy, {glideMs: 550, button: Clutter.BUTTON_SECONDARY});
    await waitFor(() => controls.contextMenus.menu?.isOpen, 'the context menu', 4000);
    await R.wait(1300);
    const edit = menuItem(controls.contextMenus.menu, 'Edit Layout…');
    const [, editY] = edit ? center(edit) : [0, 0];
    console.log(`media: Edit Layout… at y ${editY} of ${Main.layoutManager.primaryMonitor.height}`);
    if (edit && editY < Main.layoutManager.primaryMonitor.height - 10) {
        const [ex, ey] = center(edit);
        await R.glide(ex - 30, ey, 700);
        await R.wait(350);
        R.mark('edit');
        await R.click();
    } else {
        console.log('media: no Edit Layout… item; entering Edit Mode directly');
        controls.contextMenus.close();
        controls.editMode.enter();
    }
    await waitFor(() => controls.editMode.active && controls.editMode.palette.mapped, 'Edit Mode');
    await R.wait(900);

    // Drag Caffeine into the top bar, left of the system menu.
    const tray = Main.panel.statusArea['turtle-control-turtle.bluetooth-devices'] ?? qs;
    const [tx] = center(tray);
    const panelY = Main.panel.get_transformed_position()[1] + Main.panel.height / 2;
    await R.glide(...center(caffeine.largeTile), 500);
    R.mark('drag');
    await R.press();
    await R.wait(150);
    await R.glide(tx - 40, panelY + 60, 600);
    await R.glide(tx - 24, panelY, 400);
    await R.wait(300);
    await R.release();
    await R.wait(900);
    await R.key(Clutter.KEY_Escape);
    await R.wait(300);
    if (qs.menu.isOpen)
        qs.menu.close();
    await R.glide(1060, 620, 500);
    await R.wait(250);
}
