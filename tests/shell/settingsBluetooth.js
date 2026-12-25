// turtle-shell: checks Turtle Settings' Bluetooth page
// (turtle-settings/panels/bluetooth): the switch, the Connected and Paired
// lists, and a device's page (connecting, Connect Automatically, Show in Quick
// Settings, Play Sound Here and Use Microphone,
// BudsLink's controls, its name and icons, forgetting it), and receiving files.
// Pairing is in settingsBluetoothPairing.js, what's faked in
// settingsBluetoothHelpers.js.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {BUDS, BluetoothTest, KEYBOARD, fakes, ui} from './settingsBluetoothHelpers.js';

export var METRICS = {};

const t = new BluetoothTest('settingsBluetooth', 'sbluetooth');

const CONFIG = {
    commonIcon: 'earbuds-stem',
    battery1Icon: 'earbuds-stem-left',
    battery2Icon: 'earbuds-stem-right',
    battery3Icon: 'case-normal',
    toggle1Title: 'Noise Control',
    toggle1Button1Icon: 'bbm-anc-off-symbolic',
    toggle1Button1Name: 'Off',
    toggle1Button2Icon: 'bbm-transperancy-symbolic',
    toggle1Button2Name: 'Transparency',
    toggle1Button3Icon: 'bbm-adaptive-symbolic',
    toggle1Button3Name: 'Adaptive',
    toggle1Button4Icon: 'bbm-anc-on-symbolic',
    toggle1Button4Name: 'Noise Cancellation',
    toggle2Title: 'Conversation Awareness',
    toggle2Button1Icon: 'bbm-ca-on-symbolic',
    toggle2Button1Name: 'On',
    toggle2Button2Icon: 'bbm-ca-off-symbolic',
    toggle2Button2Name: 'Off',
    optionsBox1: ['slider'],
    box1SliderTitle: 'Noise Cancellation Level',
    showSettingsButton: true,
};
const STATE = {
    computedBatteryLevel: 76,
    battery1Level: 80, battery1Status: 'discharging',
    battery2Level: 76, battery2Status: 'discharging',
    battery3Level: 41, battery3Status: 'charging',
    toggle1Visible: true, toggle1State: 3,
    toggle2Visible: true, toggle2State: 1,
    optionsBoxVisible: 1, box1SliderValue: 50,
};

async function isOn(name) {
    return (await ui('dump')).some(l => l.role === 'switch' && l.name === name && l.on);
}

async function testLists() {
    await t.sees('78% · Playing sound', 'the row says its battery and that the sound plays there');
    await t.sees('20%', 'the mouse shows its battery');
    const lines = await t.lines();
    const at = text => lines.indexOf(text);
    t.check(at('Connected') < at('Galaxy Buds') && at('Galaxy Buds') < at('MX Master 3') &&
        at('MX Master 3') < at('Paired') && at('Paired') < at('Keychron K2'),
    'connected devices come first, the others under Paired');
    await t.sees('Get BudsLink', 'without BudsLink, there is a tip');
    await t.screenshot('page');

    t.installBudsLink();
    await t.seesNo('Get BudsLink', 'the tip goes when BudsLink is installed');
    await fakes('budsLink', BUDS, CONFIG, STATE);
    await t.sees('L 80% · R 76% · Playing sound', 'with BudsLink, the row shows each earbud');

    // The icon connects and disconnects.
    await t.press('button', 'Connect to Keychron K2');
    await t.called('the round button connects', 'Connect', KEYBOARD);
    await t.until(async () => (await fakes('device', KEYBOARD)).Connected, 'the keyboard to connect');
    await t.press('button', 'Disconnect Keychron K2');
    await t.called('and disconnects', 'Disconnect', KEYBOARD);
    await t.sees('Connect to Keychron K2');

    // A device that isn't there.
    await fakes('pairing', KEYBOARD, 'gone');
    await t.press('button', 'Connect to Keychron K2');
    await t.until(async () => (await t.lines()).some(l => /Couldn’t connect/i.test(l)), 'a failure is told');
    await t.screenshot('connect-failed');
}

const AUDIO_SINK = '0000110b-0000-1000-8000-00805f9b34fb';
const HID = '00001124-0000-1000-8000-00805f9b34fb';

async function testAutoConnect() {
    const trusted = async path => (await fakes('device', path)).Trusted;
    const answers = name => t.countCalls(name);

    // Connected: it stays so, and only can't come back by itself.
    await t.press('list item', 'Galaxy Buds');
    await t.sees('Connect Automatically');
    await Scripting.sleep(500);
    t.check(await isOn('Connect Automatically'), 'a device connects by itself at first');
    await t.seesNo('When off, you may need another mouse or keyboard to connect it');
    let disconnects = await t.countCalls('Disconnect');
    await t.press('switch', 'Connect Automatically');
    await t.until(async () => !await trusted(BUDS), 'turned off, BlueZ no longer trusts it');
    await Scripting.sleep(700);
    t.check(!await isOn('Connect Automatically'), 'and the switch stays off');
    t.check(await t.countCalls('Disconnect') === disconnects && (await fakes('device', BUDS)).Connected,
        'a connected device stays connected');
    await t.screenshot('auto-connect-off');

    // With Settings open, its agent answers the devices that come by.
    let refusals = await answers('Refusal');
    await fakes('ask', 'AuthorizeService', '(os)', [BUDS, AUDIO_SINK]);
    await t.until(async () => await answers('Refusal') === refusals + 1, 'it may not connect by itself');
    t.check(!await trusted(BUDS), 'and asking doesn’t turn the switch on');
    await t.press('switch', 'Connect Automatically');
    await t.until(() => trusted(BUDS), 'turned on, it is trusted again');
    await t.press('button', 'Back');

    // Not connected: BlueZ is told to stop looking out for it.
    await t.press('list item', 'Keychron K2');
    await t.sees('When off, you may need another mouse or keyboard to connect it', 'a keyboard comes with a warning');
    disconnects = await t.countCalls('Disconnect');
    await t.press('switch', 'Connect Automatically');
    await t.until(async () => await t.countCalls('Disconnect') === disconnects + 1, 'a device that is away is kept away');
    const calls = await fakes('calls');
    const last = name => calls.findLastIndex(c => c[0] === name && c[1] === KEYBOARD);
    t.check(last('Set') < last('Disconnect') && !await trusted(KEYBOARD), 'after it stops being trusted');
    refusals = await answers('Refusal');
    await fakes('ask', 'AuthorizeService', '(os)', [KEYBOARD, HID]);
    await t.until(async () => await answers('Refusal') === refusals + 1, 'nor may a keyboard connect by itself');
    await t.screenshot('auto-connect-keyboard');
    await t.press('switch', 'Connect Automatically');
    await t.until(() => trusted(KEYBOARD), 'and on again');
    await t.press('button', 'Back');
    await t.sees('Pair New Device…');
}

const hiddenDevices = () =>
    new Gio.Settings({schema_id: 'org.gnome.shell.turtle.bluetooth'}).get_strv('hidden-devices').join();

async function testShowInQuickSettings() {
    await t.press('list item', 'Keychron K2');
    await t.sees('Show in Quick Settings');
    t.check(await isOn('Show in Quick Settings'), 'a device shows in quick settings at first');
    await t.press('switch', 'Show in Quick Settings');
    await t.until(() => hiddenDevices() === 'AA:BB:CC:DD:EE:03', 'turned off, the shell is told to hide it');
    t.check(!await isOn('Show in Quick Settings'), 'and the switch stays off');
    await t.screenshot('hidden');
    await t.press('button', 'Back');
    await t.sees('Keychron K2', 'Settings still lists it');

    // Several at once.
    await t.press('list item', 'MX Master 3');
    t.check(await isOn('Show in Quick Settings'), 'the others still show');
    await t.press('switch', 'Show in Quick Settings');
    await t.until(() => hiddenDevices() === 'AA:BB:CC:DD:EE:03,AA:BB:CC:DD:EE:02', 'another one hides too');
    await t.press('switch', 'Show in Quick Settings');
    await t.until(() => hiddenDevices() === 'AA:BB:CC:DD:EE:03', 'and shows again by itself');
    await t.press('button', 'Back');
    await t.press('list item', 'Keychron K2');
    t.check(!await isOn('Show in Quick Settings'), 'the first one stays hidden');
    await t.press('switch', 'Show in Quick Settings');
    await t.until(() => hiddenDevices() === '', 'until it is turned on again');
    await t.press('button', 'Back');
    await t.sees('Pair New Device…');
}

async function testDevicePage() {
    await t.press('list item', 'Galaxy Buds');
    await t.sees('Noise Control', 'the row opens the device’s page');
    await Scripting.sleep(500);
    await t.screenshot('device');

    t.check(await isOn('Play Sound Here'), 'the sound plays on the earbuds');
    await t.sees('Playing here now');
    await t.press('switch', 'Play Sound Here');
    await t.sees('Playing on Laptop Speakers', 'turned off, the sound goes back to the speakers');
    t.check(!await isOn('Play Sound Here'), 'and the switch is off');
    await t.press('switch', 'Play Sound Here');
    await t.sees('Playing here now', 'and back to the earbuds');
    await t.press('switch', 'Use Microphone');
    await t.sees('Lowers sound quality', 'the microphone is used, with its cost');
    await t.press('switch', 'Use Microphone');
    await t.sees('Using Laptop Microphone', 'and let go of');

    await t.press(null, 'Transparency');
    await t.called('Noise Control reaches BudsLink', 'UiAction', 'toggle1State', 2);
    await t.screenshot('device-changed');
    await t.press(null, 'More Settings');
    await Scripting.sleep(500);
}

async function testNameAndIcon() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle.bluetooth'});
    const custom = () => settings.get_string('device-customizations');
    await t.press('text', 'Name');
    await t.type('work buds');
    await t.until(() => custom().includes('"work buds"'), 'the name is saved, for the quick settings too');
    await t.press('list item', 'Icon');
    await t.sees('Automatic', 'the row opens the icons');
    await t.screenshot('icons');
    await t.press(null, 'Earbuds with Flat Stems');
    await t.until(() => custom().includes('bbm-earbuds-flatstem-symbolic') && custom().includes('"work buds"'),
        'and so is the icon');
    await t.seesNo('Automatic', 'picking one closes them');
    await t.seesNo('Apply', 'nothing is left to apply');
    await t.press('list item', 'Case Icon');
    await t.sees('Narrow Case');
    await t.screenshot('case-icons');
    await t.press(null, 'Rounded Case');
    await t.until(() => custom().includes('"caseIcon":"bbm-case-pill-symbolic"') && custom().includes('flatstem'),
        'and the case’s');
    await t.screenshot('icon');
    await t.press('button', 'Reset');
    await t.until(() => !custom().includes(':01'), 'Reset forgets them');
    await t.sees('Galaxy Buds');
    await t.seesNo('Apply');
}

async function testForget() {
    await t.press('list item', 'Galaxy Buds');
    await t.press('switch', 'Show in Quick Settings');
    await t.until(() => hiddenDevices() === 'AA:BB:CC:DD:EE:01', 'the earbuds are hidden');
    await t.press('button', 'Forget Device…');
    await t.sees('Forget Device?');
    await Scripting.sleep(500);
    await t.screenshot('forget');
    await t.press('button', 'Forget');
    await t.called('Forget Device removes it', 'RemoveDevice', BUDS);
    await t.sees('MX Master 3', 'and its page closes');
    await t.seesNo('Galaxy Buds');
    await t.until(() => hiddenDevices() === '', 'paired again, it would show');
}

async function testSwitch() {
    await t.press('switch', 'Bluetooth');
    await t.called('the switch turns Bluetooth off', 'Rfkill', 'BluetoothAirplaneMode', true);
    await t.seesNo('Pair New Device…', 'off, there is only the switch');
    await t.seesNo('Keychron K2');
    await Scripting.sleep(500);
    await t.screenshot('off');
    await t.press('switch', 'Bluetooth');
    await t.sees('Keychron K2', 'on again, the devices are back');
    t.check(await isOn('Bluetooth'), 'and the switch is on');

    await fakes('rfkill', {AirplaneMode: true, BluetoothAirplaneMode: true});
    await t.sees('Airplane Mode is On');
    await t.screenshot('airplane');
    await t.press('button', 'Turn Off Airplane Mode');
    await t.sees('Pair New Device…', 'airplane mode off, the page is back');
}

async function testReceive() {
    const folder = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ??
        `${GLib.get_home_dir()}/Downloads`;
    const name = `turtle-test-${GLib.random_int()}.txt`;
    await fakes('send', 'AA:BB:CC:DD:EE:02', `../../${name}`, 'hello');
    const path = `${folder}/${name}`;
    await t.until(() => GLib.file_test(path, GLib.FileTest.EXISTS), 'a file from a paired device lands in Downloads');
    GLib.unlink(path);
}

async function photographDark() {
    await t.reopenDark();
    await t.screenshot('page-dark');
    await t.press('list item', 'Galaxy Buds');
    await t.sees('Noise Control');
    await Scripting.sleep(500);
    await t.screenshot('device-dark');
    await t.press('list item', 'Icon');
    await t.screenshot('icons-dark');
    await t.press(null, 'Large Headphones');
    await t.press('button', 'Reset');
    await t.press('button', 'Back');
    // One battery, and none while disconnected.
    await t.press('list item', 'MX Master 3');
    await t.sees('Connected');
    await Scripting.sleep(500);
    await t.screenshot('mouse-dark');
    await t.press('button', 'Back');
    await t.press('list item', 'Keychron K2');
    await t.sees('Not connected');
    await t.seesNo('Case Icon', 'no case, no icon for it');
    await Scripting.sleep(500);
    await t.screenshot('disconnected-dark');
    await t.press('button', 'Back');
    await t.sees('Pair New Device…');
}

/** @returns {void} */
export async function run() {
    await t.start({sound: true});
    await t.useSound('bluez_output.AA_BB_CC_DD_EE_01.1', 'alsa_input.laptop');
    await t.addBattery('AA:BB:CC:DD:EE:01', 78);
    await t.addBattery('AA:BB:CC:DD:EE:02', 20);
    await t.openSettings();
    await testLists();
    await testAutoConnect();
    await testShowInQuickSettings();
    await testDevicePage();
    await testNameAndIcon();
    t.finish();
    await photographDark();
    await testForget();
    await testSwitch();
    await testReceive();
    t.finish();
}
