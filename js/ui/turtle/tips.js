// turtle-shell: the shell's side of Tips (the app is in data/tips/).
//
//  - Opens its welcome on the very first login: when Turtle Shell has never
//    kept anything for this user yet ($XDG_STATE_HOME/turtle-shell and
//    $XDG_DATA_HOME/turtle-shell are missing). So people who already used
//    Turtle Shell when Tips came along don't get it. Has to be made before
//    the parts of the shell that write there.
//  - org.gnome.Shell.Turtle.Tips at /org/gnome/Shell/Turtle/Tips, on the
//    shell's own bus name: what the app's buttons do. Only the app may use it.
//  - On in the Turtle session (sessionMode.tips), or with TURTLE_TIPS=1
//    (tests).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from '../main.js';
import {loadInterfaceXML} from '../../misc/fileUtils.js';
import {DBusSenderChecker} from '../../misc/util.js';

import {openSettingsPage} from './settingsPanels.js';

const APP_ID = 'org.gnome.Shell.Turtle.Tips';
const IFACE = loadInterfaceXML('org.gnome.Shell.Turtle.Tips');
const OBJECT_PATH = '/org/gnome/Shell/Turtle/Tips';
const SPOTLIGHT_VIEWS = ['search', 'apps', 'clipboard'];

/** @returns {boolean} */
export function isEnabled() {
    return !!Main.sessionMode.tips || GLib.getenv('TURTLE_TIPS') === '1';
}

// Whether this user never used Turtle Shell. True only once: asking makes
// the folder.
export function takeFirstLogin() {
    const state = GLib.build_filenamev([GLib.get_user_state_dir(), 'turtle-shell']);
    const data = GLib.build_filenamev([GLib.get_user_data_dir(), 'turtle-shell']);
    if ([state, data].some(path => GLib.file_test(path, GLib.FileTest.EXISTS)))
        return false;
    return GLib.mkdir_with_parents(state, 0o700) === 0;
}

export class Tips {
    constructor() {
        this.firstLogin = takeFirstLogin();
        if (this.firstLogin)
            Main.layoutManager.connectObject('startup-complete', () => this.openWelcome(), this);

        this._senderChecker = new DBusSenderChecker([APP_ID]);
        this._impl = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
    }

    openWelcome() {
        const app = Shell.AppSystem.get_default().lookup_app(`${APP_ID}.desktop`);
        if (app)
            app.launch_action('welcome', global.get_current_time(), -1);
        else
            console.log('turtle-tips: the Tips app is not installed');
    }

    // --- D-Bus ---

    get HasTouchpad() {
        return global.stage.get_context().get_backend().get_default_seat().list_devices()
            .some(device => device.get_device_type() === Clutter.InputDeviceType.TOUCHPAD_DEVICE);
    }

    async _answer(invocation, action) {
        try {
            await this._senderChecker.checkInvocation(invocation);
        } catch (e) {
            invocation.return_gerror(e);
            return;
        }
        action();
        invocation.return_value(null);
    }

    OpenSpotlightAsync([view], invocation) {
        this._answer(invocation, () => {
            if (SPOTLIGHT_VIEWS.includes(view))
                Main.spotlight?.open({mode: view});
        });
    }

    OpenSettingsAsync([page], invocation) {
        this._answer(invocation, () => {
            const [panel, ...args] = page.split(' ');
            openSettingsPage(panel, args);
        });
    }
}
