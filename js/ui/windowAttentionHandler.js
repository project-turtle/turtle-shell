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

export class WindowAttentionHandler {
    constructor() {
        this._tracker = Shell.WindowTracker.get_default();
        this._acceleratorActivatedAt = 0;
        global.display.connectObject(
            'window-demands-attention', this._onWindowDemandsAttention.bind(this),
            'window-marked-urgent', this._onWindowDemandsAttention.bind(this),
            this);
    }

    noteAcceleratorActivated(accelerator) {
        if (accelerator && NON_LAUNCHER_KEY_RE.test(accelerator))
            return;
        this._acceleratorActivatedAt = GLib.get_monotonic_time();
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
