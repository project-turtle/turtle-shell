import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import * as Main from './main.js';
import * as MessageTray from './messageTray.js';

// turtle-shell: window during which a window-demands-attention right after a
// grabbed external accelerator (gsd-media-keys app launcher, which drops the
// activation-token sent by ShellDBus) is promoted to a real activation.
const ACCELERATOR_ACTIVATION_WINDOW_US = 2000 * 1000;
const NON_LAUNCHER_KEY_RE =
    /XF86(?:Audio|MonBrightness|KbdBrightness|Touchpad|ScreenSaver|Sleep|Suspend|Hibernate|PowerOff|RFKill)/;

// turtle-shell: a window that asks for the focus this soon after a click or
// tap gets it. Apps that hand a request to another app's running instance
// (T3 Code's "Open in VS Code", which runs `code` and VS Code raises its
// own window) lose the click's activation token on the way, so mutter
// refuses them. Only clicks count, never key presses: a window can't take
// the focus while the user types.
const CLICK_ACTIVATION_WINDOW_MS = 1500;
// The pointer counts as the last device if it became it this much after
// the last user time at most (mutter tells which device was used last from
// an idle callback, a little after the click that switched to it).
const POINTER_SWITCH_SLACK_MS = 100;
const POINTER_DEVICE_TYPES = [
    Clutter.InputDeviceType.POINTER_DEVICE,
    Clutter.InputDeviceType.TOUCHPAD_DEVICE,
    Clutter.InputDeviceType.TOUCHSCREEN_DEVICE,
    Clutter.InputDeviceType.TABLET_DEVICE,
    Clutter.InputDeviceType.PEN_DEVICE,
    Clutter.InputDeviceType.ERASER_DEVICE,
    Clutter.InputDeviceType.CURSOR_DEVICE,
];

// turtle-shell: a window of an app whose notification the user just clicked
// gets the focus if it asks for it this soon after. The shell sends the app
// an activation token with the click, but many apps drop it (Chromium and
// Electron apps, a GTK window presented without it), so mutter refuses
// their request. A click on a notification is shell chrome, not a user
// time of any window, so the click rule below doesn't see it. Slow apps
// take a few seconds to answer; any click or key press in a window since
// cancels it.
const NOTIFICATION_ACTIVATION_WINDOW_MS = 5000;

// Event timestamps: CLOCK_MONOTONIC milliseconds, as a 32-bit X time.
const nowMs = () => Math.floor(GLib.get_monotonic_time() / 1000) >>> 0;
const msSince = time => (nowMs() - time) >>> 0;

export class WindowAttentionHandler {
    constructor() {
        this._tracker = Shell.WindowTracker.get_default();
        this._acceleratorActivatedAt = 0;
        this._notificationActivation = null;
        global.display.connectObject(
            'window-demands-attention', this._onWindowDemandsAttention.bind(this),
            'window-marked-urgent', this._onWindowDemandsAttention.bind(this),
            this);

        // turtle-shell: since when a pointing device (not the keyboard) was
        // the last one used, or 0 (see _followsClick()). Tests turn the
        // click rule off with clickActivationWindow = 0.
        this._pointerSince = 0;
        this.clickActivationWindow = CLICK_ACTIVATION_WINDOW_MS;
        global.backend.connectObject('last-device-changed', (_backend, device) => {
            if (!POINTER_DEVICE_TYPES.includes(device?.get_device_type()))
                this._pointerSince = 0;
            else if (!this._pointerSince)
                this._pointerSince = nowMs();
        }, this);
    }

    // turtle-shell: whether the user's last click or key press (mutter's
    // last user time) was a click or tap, at most CLICK_ACTIVATION_WINDOW_MS
    // ago. A key press since the pointer was used makes the keyboard the
    // last device; moving the pointer after typing switches to it only
    // after that last user time.
    _followsClick() {
        if (!this._pointerSince || this.clickActivationWindow <= 0)
            return false;
        const lastUserTime = global.display.get_last_user_time();
        const pointerAfter = (this._pointerSince - lastUserTime) | 0;
        return pointerAfter <= POINTER_SWITCH_SLACK_MS &&
            msSince(lastUserTime) <= this.clickActivationWindow;
    }

    noteAcceleratorActivated(accelerator) {
        if (accelerator && NON_LAUNCHER_KEY_RE.test(accelerator))
            return;
        this._acceleratorActivatedAt = GLib.get_monotonic_time();
    }

    // turtle-shell: the user clicked a notification or one of its buttons
    // (messageList.js); its app's window may ask for the focus next.
    noteNotificationActivated(notification) {
        const source = notification?.source;
        if (!source)
            return;
        this._notificationActivation = {
            // FdoNotificationDaemonSource or GtkNotificationDaemonAppSource
            app: source.app ?? source._app ?? null,
            at: GLib.get_monotonic_time(),
            lastUserTime: global.display.get_last_user_time(),
        };
    }

    // turtle-shell: whether a refused request of window comes right after
    // a click on its app's notification (NOTIFICATION_ACTIVATION_WINDOW_MS).
    _followsNotification(window) {
        const activation = this._notificationActivation;
        if (!activation)
            return false;
        if (GLib.get_monotonic_time() - activation.at > NOTIFICATION_ACTIVATION_WINDOW_MS * 1000 ||
            global.display.get_last_user_time() !== activation.lastUserTime) {
            this._notificationActivation = null;
            return false;
        }
        if (activation.app && this._tracker.get_window_app(window) !== activation.app)
            return false;
        this._notificationActivation = null;
        return true;
    }

    _getTitleAndBanner(app, window) {
        const title = app.get_name();
        const banner = _('“%s” is ready').format(window.get_title());
        return [title, banner];
    }

    _onWindowDemandsAttention(display, window) {
        // We don't want to show the notification when the window is already focused,
        // because this is rather pointless.
        // Some apps (like GIMP) do things like setting the urgency hint on the
        // toolbar windows which would result into a notification even though GIMP itself is
        // focused.
        // We are just ignoring the hint on skip_taskbar windows for now.
        // (Which is the same behaviour as with metacity + panel)

        if (!window || window.has_focus() || window.is_skip_taskbar())
            return;

        // turtle-shell: an app dropped on a workspace in the overview opens
        // there quietly (virtualWorkspaces.js launchOn()). Clear the hint so
        // a real request after its launch still gets a notification.
        if (Main.virtualWorkspaces?.isLaunching(window)) {
            window.unset_demands_attention();
            return;
        }

        if (this._acceleratorActivatedAt > 0) {
            const elapsed = GLib.get_monotonic_time() - this._acceleratorActivatedAt;
            this._acceleratorActivatedAt = 0;
            if (elapsed <= ACCELERATOR_ACTIVATION_WINDOW_US) {
                Main.activateWindow(window, global.display.get_current_time_roundtrip());
                return;
            }
        }

        if (window.demands_attention && this._followsNotification(window)) {
            console.log(`turtle-attention: raising "${window.get_title()}" (asked right after its notification was clicked)`);
            Main.activateWindow(window, global.display.get_current_time_roundtrip());
            return;
        }

        // turtle-shell: right after a click, the request most likely comes
        // from it (see CLICK_ACTIVATION_WINDOW_MS). Only refused activations
        // (demands-attention): the urgent hint (a terminal bell, a chat
        // highlight) asks for no focus.
        if (window.demands_attention && this._followsClick()) {
            console.log(`turtle-attention: raising "${window.get_title()}" (asked right after a click)`);
            Main.activateWindow(window, global.display.get_current_time_roundtrip());
            return;
        }

        // turtle-shell: instead of an "is ready" notification, its dock
        // icon is marked and bounces once (dockApps.js).
        if (Main.dock?.apps.markAttention(window)) {
            console.log(`turtle-attention: marked the dock icon of "${window.get_title()}"`);
            return;
        }

        const app = this._tracker.get_window_app(window);
        const source = new WindowAttentionSource(app, window);
        Main.messageTray.add(source);

        let [title, body] = this._getTitleAndBanner(app, window);

        const notification = new MessageTray.Notification({
            source,
            title,
            body,
            forFeedback: true,
        });
        notification.connect('activated', () => {
            source.open();
        });

        source.addNotification(notification);

        window.connectObject('notify::title', () => {
            [title, body] = this._getTitleAndBanner(app, window);
            notification.set({title, body});
        }, source);
    }
}

const WindowAttentionSource = GObject.registerClass(
class WindowAttentionSource extends MessageTray.Source {
    constructor(app, window) {
        super({
            title: app.get_name(),
            icon: app.get_icon(),
            policy: MessageTray.NotificationPolicy.newForApp(app),
        });

        this._window = window;
        this._window.connectObject(
            'notify::demands-attention', this._sync.bind(this),
            'notify::urgent', this._sync.bind(this),
            'focus', () => this.destroy(),
            'unmanaged', () => this.destroy(), this);
    }

    _sync() {
        if (this._window.demands_attention || this._window.urgent)
            return;
        this.destroy();
    }

    destroy(params) {
        this._window.disconnectObject(this);

        super.destroy(params);
    }

    open() {
        Main.activateWindow(this._window);
    }
});
