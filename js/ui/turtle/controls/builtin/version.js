// turtle-shell: Version control widget in the top bar.
//
// Shows the Turtle Shell version and git commit SHA next to a channel icon
// (`moon-symbolic` for nightly builds, `cat-symbolic` for manual deployments).
// Clicking opens a compact menu to copy version info, save a bug report, or
// open Settings -> About.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Config from '../../../../misc/config.js';
import * as Main from '../../../main.js';
import * as PopupMenu from '../../../popupMenu.js';

import {
    channelIconName,
    channelLabel,
    formatFullVersion,
    formatShortVersion,
    getBuildInfo,
} from '../../buildInfo.js';
import {settingsExecutable} from '../../settingsPanels.js';
import {ClickAction, LockPolicy, TurtleControl, Zone, toGicon} from '../control.js';

export class VersionControl extends TurtleControl {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        const info = getBuildInfo();
        const shortText = formatShortVersion(info);
        const iconName = channelIconName(info.channel);
        const chanLabel = channelLabel(info.channel);

        super({
            id: 'turtle.version',
            name: _('Version'),
            supportedZones: [Zone.PANEL],
            supportedViews: [],
            hasShortText: true,
            defaultShowText: true,
            hasStatusIcon: false,
            defaultCompactClick: ClickAction.MENU,
            lockPolicy: LockPolicy.HIDDEN,
        }, {
            title: _('Turtle Shell'),
            subtitle: `${chanLabel} · ${shortText}`,
            shortText,
            toggleable: false,
            hasMenu: true,
        });

        this._info = info;
        this.icon = toGicon(iconName);
        this.menuIcon = this.icon;
    }

    get buildInfo() {
        return this._info;
    }

    copyVersionInfo() {
        const text = formatFullVersion(this._info);
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
    }

    openAboutSettings() {
        Main.overview.hide();
        const app = Shell.AppSystem.get_default().lookup_app('gnome-about-panel.desktop');
        if (app) {
            app.activate();
            return;
        }
        try {
            GLib.spawn_async(null, [settingsExecutable(), 'about'], null,
                GLib.SpawnFlags.SEARCH_PATH, null);
        } catch (e) {
            console.error(`turtle-version: failed to open About settings: ${e.message}`);
        }
    }

    saveBugReport() {
        const helper = GLib.build_filenamev([Config.PREFIX, 'session-bin', 'turtle-bugreport']);
        const argv = GLib.file_test(helper, GLib.FileTest.IS_EXECUTABLE)
            ? [helper, '--save']
            : ['turtle-bugreport', '--save'];
        try {
            const proc = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, stdout, stderr] = p.communicate_utf8_finish(res);
                    if (p.get_successful()) {
                        const savedPath = (stdout ?? '').trim();
                        Main.notify(_('Turtle Bug Report Saved'), savedPath || _('Saved to home folder'));
                    } else {
                        Main.notify(_('Turtle Bug Report Failed'), (stderr ?? '').trim() || _('Could not collect logs'));
                    }
                } catch (e) {
                    console.error(`turtle-version: bugreport failed: ${e.message}`);
                }
            });
        } catch (e) {
            console.error(`turtle-version: failed to launch turtle-bugreport: ${e.message}`);
        }
    }

    buildMenu(menu) {
        if (this._info.id) {
            const detail = new PopupMenu.PopupMenuItem(
                _('Build: %s').format(this._info.id),
                {reactive: false, can_focus: false});
            menu.addMenuItem(detail);
        }
        menu.addAction(_('Copy Version Info'), () => this.copyVersionInfo());
        menu.addAction(_('Save Bug Report'), () => this.saveBugReport());
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction(_('About System…'), () => this.openAboutSettings());
    }

    getContextSettings() {
        return [{
            type: 'button',
            label: _('Copy Version Info'),
            onClick: () => this.copyVersionInfo(),
        }, {
            type: 'button',
            label: _('About System…'),
            onClick: () => this.openAboutSettings(),
        }];
    }
}
