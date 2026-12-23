// turtle-shell: open apps are quit before the session ends
// (js/ui/turtle/quitApps.js, hooked into EndSessionDialog._confirm()).
//
// Opens the dialog the way gnome-session does and records the signals it
// would get. The apps are small GTK windows: one that closes, one that
// refuses to, and two that map a file named like Chromium's or Firefox's so
// they are taken for one.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {State} from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {actorRect, createTestHelpers, now} from './turtleHelpers.js';

const {check, waitFor, settle, screenshot} =
    createTestHelpers('turtleQuitApps', {shotPrefix: 'quitapps'});

const APP = `
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
const [name, refuse, mapped] = ARGV;
GLib.set_prgname(name);
Gtk.init();
globalThis.map = mapped ? GLib.MappedFile.new(mapped, false) : null;
const win = new Gtk.Window({title: name, default_width: 420, default_height: 300});
win.connect('close-request', () => {
    print('asked to close');
    if (refuse === '1')
        return true;
    loop.quit();
    return false;
});
win.present();
const loop = new GLib.MainLoop(null, false);
loop.run();
`;

const LOGOUT = 0, SHUTDOWN = 1;

const procs = new Set();
let dir;

function spawn(name, {refuse = false, mapped = ''} = {}) {
    const proc = Gio.Subprocess.new(
        ['gjs', '-m', `${dir}/app.js`, name, refuse ? '1' : '0', mapped ? `${dir}/${mapped}` : ''],
        Gio.SubprocessFlags.STDOUT_PIPE);
    const app = {name, proc, exited: false, signaled: false};
    proc.wait_async(null, (p, res) => {
        p.wait_finish(res);
        app.exited = true;
        app.signaled = p.get_if_signaled();
    });
    procs.add(proc);
    return app;
}

const windowOf = app => global.get_window_actors()
    .map(a => a.meta_window).find(w => w.title === app.name);

async function open(...apps) {
    await waitFor(() => apps.every(a => windowOf(a)?.get_frame_rect().width > 0),
        `windows of ${apps.map(a => a.name).join(', ')}`, 15000);
    await settle(300);
}

/** Run test. */
export async function run() {
    await Scripting.disableHelperAutoExit();
    Main.overview.hide();
    await settle(500);

    dir = GLib.dir_make_tmp('turtle-quit-apps-XXXXXX');
    GLib.file_set_contents(`${dir}/app.js`, APP);
    GLib.file_set_contents(`${dir}/icudtl.dat`, 'x'.repeat(8192));
    GLib.file_set_contents(`${dir}/libxul.so`, 'x'.repeat(8192));

    const dialog = Main.endSessionDialog;
    const signals = [];
    const {_dbusImpl: impl} = dialog;
    dialog._dbusImpl = {emit_signal: name => signals.push(name)};
    // Other users come from logind, which knows no session here.
    dialog._loadSessions = async () => {};
    const last = () => signals.at(-1);
    const quitter = dialog._appQuitter;

    const request = async (type, seconds = 60) => {
        signals.length = 0;
        let replied = false;
        await dialog.OpenAsync([type, 0, seconds, []], {
            return_value: () => (replied = true),
            return_error_literal: (d, c, message) => {
                throw new Error(message);
            },
        });
        check(replied, 'gnome-session gets a reply');
    };
    const confirm = async () => {
        await waitFor(() => dialog.state === State.OPENED, 'the dialog to open');
        const button = dialog.dialogLayout.buttonLayout.get_children().at(-1);
        button.emit('clicked', 1);
    };

    try {
        // Nothing open: straight on
        await request(LOGOUT);
        await confirm();
        await waitFor(() => last() === 'ConfirmedLogout', 'logout with no apps');
        check(!quitter.card, 'no card without open apps');

        // Apps that quit, each in its own way
        const plain = spawn('Plain');
        const chromium = spawn('Chromium', {mapped: 'icudtl.dat', refuse: true});
        const firefox = spawn('Firefox', {mapped: 'libxul.so'});
        await open(plain, chromium, firefox);
        await request(LOGOUT);
        await confirm();
        await waitFor(() => last() === 'ConfirmedLogout', 'logout once apps quit');
        check(plain.exited && !plain.signaled, 'an ordinary app is closed by its window');
        check(chromium.exited && chromium.signaled,
            'a Chromium app gets SIGTERM, not a window close');
        check(!firefox.exited && windowOf(firefox), 'Firefox is left alone');
        firefox.proc.force_exit();
        await waitFor(() => !windowOf(firefox), 'Firefox to go');

        // An app that refuses: the card, then "waiting for you"
        const stubborn = spawn('Stubborn', {refuse: true});
        const other = spawn('Other');
        await open(stubborn, other);
        await request(LOGOUT);
        const start = now();
        await confirm();
        await waitFor(() => quitter.card, 'the card');
        await settle(400);
        const {actor} = quitter.card;
        const rect = actorRect(actor);
        const monitor = Main.layoutManager.primaryMonitor;
        check(rect.w > 200 && rect.h > 100, `the card has a size (${rect.w}x${rect.h})`);
        check(Math.abs(rect.x + rect.w / 2 - monitor.x - monitor.width / 2) <= 1,
            'the card is centered');
        check(rect.y >= monitor.y + Main.layoutManager.panelBox.height,
            'the card is below the top bar');
        check(Main.modalCount === 0, 'the card leaves the apps usable');
        check(signals.length === 0, 'no signal while an app is open');
        check(quitter.card._status.text === 'Closing 2 of 2 apps' ||
            quitter.card._status.text === 'Closing 1 of 2 apps',
        `the card counts the apps (${quitter.card._status.text})`);
        const icon = [...quitter.card._icons.entries()]
            .find(([target]) => target.name === 'Stubborn')[1];
        check(icon.image.get_transition('opacity')?.repeat_count === -1,
            'the icon of an app that is still open pulses');
        check(!icon.badge.visible, 'no badge yet');
        const closed = [...quitter.card._icons.entries()]
            .find(([target]) => target.name === 'Other')[1];
        await waitFor(() => !closed.button.visible, 'the icon of a closed app to disappear');
        check(icon.button.visible, 'the icon of an open app stays');
        await screenshot('closing');

        // gnome-session asks again when an inhibitor goes away
        await dialog.OpenAsync([LOGOUT, 0, 60, []], {return_value() {}});
        check(dialog.state === State.CLOSED, 'asking again does not bring the dialog back');

        await waitFor(() => quitter.card._waiting.visible, 'the wait to pass', 14000);
        check(now() - start > 9.5e6, 'apps get 10 seconds');
        await settle(200);
        check(quitter.card._waitingLabel.text === 'Stubborn is waiting for you',
            `the card names the app (${quitter.card._waitingLabel.text})`);
        check(actorRect(quitter.card._waiting).y >=
            actorRect(icon.button).y + actorRect(icon.button).h,
        'the message is below the app icons');
        check(!quitter.card._status.visible, 'the message replaces the count');
        check(icon.badge.visible && icon.badge.mapped, 'the app has a badge');
        check(signals.length === 0, 'the session waits for the user');
        await screenshot('waiting');

        quitter.card.cancelButton.emit('clicked', 1);
        await waitFor(() => last() === 'Canceled', 'cancel');
        check(!quitter.card && !stubborn.exited, 'Cancel keeps the session and the app');

        // Shut down after all, without waiting
        await request(SHUTDOWN);
        await confirm();
        await waitFor(() => quitter.card, 'the card again');
        await settle(400);
        check(quitter.card.nowButton.label === 'Power Off Now', 'the button says what it does');
        quitter.card.nowButton.emit('clicked', 1);
        await waitFor(() => last() === 'ConfirmedShutdown', 'Power Off Now');
        check(signals.length === 1, 'one signal only');

        // Nobody there: the countdown runs out and the app can't hold it up
        await request(LOGOUT, 1);
        await waitFor(() => quitter.card, 'the card after the countdown', 6000);
        await waitFor(() => last() === 'ConfirmedLogout', 'unattended logout', 14000);
        check(!stubborn.exited, 'the app was still open');
        check(!quitter.card, 'the card is gone');
    } finally {
        dialog._dbusImpl = impl;
        delete dialog._loadSessions;
        for (const proc of procs)
            proc.force_exit();
        await Scripting.sleep(300);
        GLib.spawn_command_line_sync(`rm -r ${dir}`);
    }
}
