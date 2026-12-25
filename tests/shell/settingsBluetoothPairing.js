// turtle-shell: checks Pair New Device in Turtle Settings' Bluetooth page
// (turtle-settings/panels/bluetooth/cc-bluetooth-pair-dialog.c, -pairing.c):
// it looks for devices only while it's open (and starts again when the search
// ends by itself), pairs the clicked one on a page of its own, asks about
// codes, tells failures, and answers devices that ask to pair by themselves.
// What's faked is in settingsBluetoothHelpers.js.

import Clutter from 'gi://Clutter';

import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {
    BluetoothTest, HEADSET_CLASS, KEYBOARD_CLASS, PHONE_CLASS, SPEAKER_CLASS, fakes, ui
} from './settingsBluetoothHelpers.js';

export var METRICS = {};

const t = new BluetoothTest('settingsBluetoothPairing', 'sbtpair');
const path = n => `/org/bluez/hci0/dev_AA_BB_CC_DD_EE_${n}`;
const FOUND = [
    {address: 'AA:BB:CC:DD:EE:11', Name: 'JBL Flip 6', Class: SPEAKER_CLASS, Icon: 'audio-card', audio: true},
    {address: 'AA:BB:CC:DD:EE:12', Name: 'Pixel 9', Class: PHONE_CLASS, Icon: 'phone', pairing: 'confirm'},
    {address: 'AA:BB:CC:DD:EE:13', Name: 'Magic Keyboard', Class: KEYBOARD_CLASS, Icon: 'input-keyboard',
        pairing: 'keyboard'},
    {address: 'AA:BB:CC:DD:EE:14', Name: 'WH-1000XM5', Class: HEADSET_CLASS, Icon: 'audio-headset',
        pairing: 'fail', audio: true},
];

const searching = async () => (await fakes('adapter')).Discovering;
const open = () => t.press('button', 'Pair New Device…');

async function testSearch() {
    t.check(!await searching(), 'nothing is searched before the window opens');
    await fakes('found', FOUND);
    await open();
    await t.sees('Looking for Devices…');
    await t.sees('Visible as “fedora” while this is open');
    await t.screenshot('looking');
    await t.sees('WH-1000XM5', 'devices are listed as they are found');
    t.check(!(await t.lines()).slice(-30).includes('Connect to JBL Flip 6'), 'they are not in the page’s lists');
    await t.screenshot('found');

    // The bug the old list had: a search that ends by itself.
    await fakes('endDiscovery');
    await t.until(searching, 'a search that ended by itself starts again');
    await t.sees('JBL Flip 6', 'and the devices stay');

    await t.key(Clutter.KEY_Escape);
    await t.seesNo('JBL Flip 6', 'Escape closes the window');
    await t.until(async () => !await searching(), 'closed, the search ends');
}

async function testPairing() {
    await open();
    await t.press('list item', 'JBL Flip 6');
    await t.sees('Pairing to JBL Flip 6…', 'a click goes to a page of its own');
    await t.until(async () => !await searching(), 'no search gets in the way');
    await t.screenshot('pairing');
    await t.sees('Disconnect JBL Flip 6', 'paired, it is connected and the window closes');
    const device = await fakes('device', path(11));
    t.check(device.Paired && device.Trusted && device.Connected, 'paired, trusted and connected');
    await t.seesNo('Pair New Device');
    await t.screenshot('paired');
}

async function testCancel() {
    await fakes('remove', path(12));
    await open();
    await t.press('list item', 'Magic Keyboard');
    await t.until(async () => (await t.lines()).some(l => l.includes('170204')), 'the code to type shows');
    await Scripting.sleep(1300);
    await t.screenshot('keyboard');
    await t.press('button', 'Cancel');
    await t.called('Cancel stops the pairing', 'CancelPairing', path(13));
    await t.sees('WH-1000XM5', 'and goes back to the list');
    await t.until(searching, 'which searches again');
}

async function testFailure() {
    await t.press('list item', 'WH-1000XM5');
    await t.sees('Couldn’t Pair to WH-1000XM5', 'a failure is told');
    await Scripting.sleep(400);
    await t.screenshot('failed');
    const pairs = await t.countCalls('Pair');
    await t.press('button', 'Try Again');
    await t.sees('Pairing to WH-1000XM5…');
    t.check(await t.countCalls('Pair') === pairs + 1, 'Try Again pairs again');
    await t.sees('Couldn’t Pair to WH-1000XM5');
    await t.press('button', 'Back');
    await t.sees('Magic Keyboard', 'Back goes to the list');
}

async function testCode() {
    await t.press('list item', 'Pixel 9');
    await t.sees('Does this code match the one on the device?');
    await t.sees('042907');
    await t.screenshot('code');
    await t.press('button', 'Pair');
    await t.until(async () => (await fakes('device', path(12))).Paired, 'Pair pairs');
}

// A phone pairs from its own Bluetooth settings: here just as another pairing
// ends, which mustn't refuse it.
async function testRequest() {
    await fakes('add', {address: 'AA:BB:CC:DD:EE:15', Name: 'Tablet', Class: PHONE_CLASS, Icon: 'phone'});
    await fakes('ask', 'RequestConfirmation', '(ou)', [path(15), 123456]);
    await t.sees('This device wants to pair. Does this code match the one on it?');
    await t.screenshot('request');
    await t.press('button', 'Cancel');
    await t.called('Cancel refuses', 'Refusal', 'RequestConfirmation', 'org.bluez.Error.Canceled');
    await fakes('ask', 'RequestConfirmation', '(ou)', [path(15), 123456]);
    await t.press('button', 'Pair');
    await t.called('Pair accepts', 'Answer', 'RequestConfirmation');
    t.check(!(await fakes('device', path(15))).Trusted, 'it isn’t trusted before it has paired');
    await fakes('set', path(15), {Paired: true});
    await t.until(async () => (await fakes('device', path(15))).Trusted, 'paired, it may connect by itself');
    await t.until(async () => !await searching(), 'without searching');
}

/** @returns {void} */
export async function run() {
    await t.start();
    await t.openSettings();
    await testSearch();
    await testPairing();
    await testCancel();
    await testFailure();
    await testCode();
    await testRequest();
    t.finish();
    await t.reopenDark();
    await open();
    await t.sees('WH-1000XM5');
    await t.screenshot('found-dark');
    await t.press('list item', 'WH-1000XM5');
    await t.sees('Couldn’t Pair to WH-1000XM5');
    await Scripting.sleep(400);
    await t.screenshot('failed-dark');
    t.finish();
}
