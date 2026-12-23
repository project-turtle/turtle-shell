// turtle-shell: quits the open apps before the session ends.
//
// Stock GNOME hands over to gnome-session as soon as Log Out, Restart or
// Power Off is confirmed. systemd then stops the apps and, a moment later,
// the shell; nothing makes the shell wait for the apps. Apps with unsaved
// work never get to ask, and Chromium browsers sometimes die before noting
// that they exited cleanly ("Restore pages?" on the next start).
//
// EndSessionDialog._confirm() calls run() first. It asks every open app to
// quit, shows a small card if that takes more than a moment, and resolves to
// true (go on) or false (the user canceled). How an app is asked depends on
// what its windows' processes are (engineOf()):
//  - Chromium and Electron: SIGTERM to the main process, which saves the
//    whole session and exits. Closing the windows one by one would make the
//    browser forget all but the last. Done when the process is gone. These
//    processes move to a systemd scope of their own that logout doesn't stop
//    (app-org.chromium.Chromium-*.scope), so nothing else asks them.
//  - Firefox and its forks: left alone. SIGTERM skips their final save just
//    like closing the windows forgets all but the last; they recover all
//    windows after a normal logout.
//  - Anything else: its own quit action, else closing its windows, like Quit
//    in the dock's menu (the app may ask about unsaved work). Done when its windows are gone.
//
// After WAIT_MS the apps still open are marked as waiting for the user. If
// nobody confirmed the dialog (its countdown ran out) or the screen is
// locked, the session ends then instead. Whatever is left is stopped by
// systemd, as without this module.
//
// On in turtle mode (session mode "quitApps") or with TURTLE_QUIT_APPS=1.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {adjustAnimationTime} from '../../misc/animationUtils.js';
import {Spinner} from '../animation.js';
import * as Main from '../main.js';
import * as Blur from './blur.js';

const WAIT_MS = 10000;
const POLL_MS = 100;
const CARD_DELAY_MS = 400; // no card if the apps quit faster than this
const CARD_GAP = 12; // below the top bar
const FADE_MS = 200;
const ICON_SIZE = 40;
const SPINNER_SIZE = 16;
const PULSE_OPACITY = 110; // an open app's icon fades to this and back
const PULSE_MS = 800; // one way

const Engine = {
    CHROMIUM: 'chromium',
    GECKO: 'gecko',
    OTHER: 'other',
};

/** @returns {boolean} whether apps are quit first (turtle mode or TURTLE_QUIT_APPS=1) */
export function isEnabled() {
    return !!Main.sessionMode.quitApps || GLib.getenv('TURTLE_QUIT_APPS') === '1';
}

function readProc(pid, name) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/${name}`);
        return new TextDecoder().decode(bytes);
    } catch {
        return null; // gone, or not ours
    }
}

// The start time tells a process from a later one with the same pid. Null
// for a process that has exited, reaped or not.
function startTime(pid) {
    const stat = readProc(pid, 'stat');
    if (!stat)
        return null;
    // The name (field 2) may contain spaces and parentheses.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[0] === 'Z' || fields[0] === 'X' ? null : fields[19];
}

/**
 * Tells which browser engine a process is built on by the files it maps,
 * which works in Flatpaks, for Electron apps and for unknown forks.
 *
 * @param {number} pid
 * @returns {string} an Engine
 */
export function engineOf(pid) {
    const maps = readProc(pid, 'maps') ?? '';
    if (/\/libxul\.so$/m.test(maps))
        return Engine.GECKO;
    // libcef: a browser embedded in another app (Steam), which restarts it.
    if (/\/icudtl\.dat$/m.test(maps) && !/\/libcef\.so$/m.test(maps))
        return Engine.CHROMIUM;
    return Engine.OTHER;
}

function openWindows(app) {
    return app.get_windows().filter(w => !w.skip_taskbar);
}

class Target {
    constructor(app) {
        this.app = app;
        this.name = app.get_name();
        this._processes = [];
        this._quitsByWindow = false;

        const pids = new Set(openWindows(app).map(w => w.get_pid()));
        for (const pid of pids) {
            const engine = pid > 0 ? engineOf(pid) : Engine.OTHER;
            if (engine === Engine.CHROMIUM)
                this._processes.push({pid, start: startTime(pid)});
            else if (engine === Engine.OTHER)
                this._quitsByWindow = true;
        }
        this.leftAlone = this._processes.length === 0 && !this._quitsByWindow;
    }

    ask(signaled) {
        for (const {pid} of this._processes) {
            // One process can have several apps (a browser and its web apps).
            if (signaled.has(pid))
                continue;
            signaled.add(pid);
            try {
                Gio.Subprocess.new(['kill', '-TERM', `${pid}`],
                    Gio.SubprocessFlags.STDERR_SILENCE);
            } catch (e) {
                logError(e, `turtle-quit-apps: ${this.name}`);
            }
        }
        if (this._quitsByWindow)
            this._requestQuit();
    }

    // ShellApp.request_quit(), but with a real time: it uses the current
    // event's, and by now there is none (Mutter warns about a time of 0).
    _requestQuit() {
        const actions = this.app.action_group;
        if (actions?.has_action('app.quit') &&
            !actions.get_action_parameter_type('app.quit')) {
            actions.activate_action('app.quit', null);
            return;
        }
        const time = global.display.get_current_time_roundtrip();
        openWindows(this.app).filter(w => w.can_close()).forEach(w => w.delete(time));
    }

    get done() {
        if (this._processes.some(({pid, start}) => start !== null && startTime(pid) === start))
            return false;
        return !this._quitsByWindow || openWindows(this.app).length === 0;
    }

    show() {
        const [window] = openWindows(this.app);
        if (window)
            Main.activateWindow(window);
    }
}

class Card {
    constructor(targets, {title, nowLabel, onCancel, onNow}) {
        this._icons = new Map();

        this.actor = new St.BoxLayout({
            style_class: 'turtle-quit-apps',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            opacity: 0,
        });
        const header = new St.BoxLayout();
        header.add_child(new St.Label({
            style_class: 'turtle-quit-apps-title',
            text: title,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const spinner = new Spinner(SPINNER_SIZE);
        spinner.y_align = Clutter.ActorAlign.CENTER;
        header.add_child(spinner);
        this.actor.add_child(header);
        spinner.play();

        this._status = new St.Label({style_class: 'turtle-quit-apps-status'});
        this.actor.add_child(this._status);

        const icons = new St.BoxLayout({style_class: 'turtle-quit-apps-icons'});
        // A long row scrolls instead of making the card wider.
        const scroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            child: icons,
        });
        this.actor.add_child(scroll);
        for (const target of targets) {
            const image = new St.Bin({
                style_class: 'turtle-quit-apps-image',
                child: target.app.create_icon_texture(ICON_SIZE),
            });
            const badge = new St.Icon({
                style_class: 'turtle-quit-apps-badge',
                icon_name: 'turtle-help-symbolic',
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START,
                x_expand: true,
                y_expand: true,
                visible: false,
            });
            const box = new St.Widget({layout_manager: new Clutter.BinLayout()});
            box.add_child(image);
            box.add_child(badge);
            const button = new St.Button({
                style_class: 'turtle-quit-apps-icon',
                child: box,
                can_focus: true,
                accessible_name: target.name,
            });
            button.connect('clicked', () => target.show());
            icons.add_child(button);
            this._icons.set(target, {button, image, badge, gone: false});
        }

        // Takes the place of the status line once an app needs the user.
        this._waiting = new St.BoxLayout({
            style_class: 'turtle-quit-apps-waiting',
            visible: false,
        });
        this._waitingSpinner = new Spinner(SPINNER_SIZE);
        this._waitingSpinner.y_align = Clutter.ActorAlign.CENTER;
        this._waiting.add_child(this._waitingSpinner);
        this._waitingLabel = new St.Label({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._waiting.add_child(this._waitingLabel);
        this.actor.add_child(this._waiting);

        const buttons = new St.BoxLayout({
            style_class: 'turtle-quit-apps-buttons',
            x_expand: true,
        });
        buttons.layout_manager.homogeneous = true;
        this.cancelButton = new St.Button({
            style_class: 'button turtle-quit-apps-cancel',
            label: _('Cancel'),
            can_focus: true,
            x_expand: true,
        });
        this.cancelButton.connect('clicked', onCancel);
        this.nowButton = new St.Button({
            style_class: 'button turtle-quit-apps-now',
            label: nowLabel,
            can_focus: true,
            x_expand: true,
        });
        this.nowButton.connect('clicked', onNow);
        buttons.add_child(this.cancelButton);
        buttons.add_child(this.nowButton);
        this.actor.add_child(buttons);

        Blur.track(this.actor, Blur.Group.POPUPS);
        Main.layoutManager.addTopChrome(this.actor);
        Main.ctrlAltTabManager.addGroup(this.actor, title, 'system-shutdown-symbolic');
        // Else a fullscreen window may be scanned out over the card.
        global.compositor.disable_unredirect();

        this.actor.connect('notify::width', () => this._place());
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this.actor);
        this._place();
        // Actors that aren't on screen yet don't animate.
        this._icons.forEach(({image}) => this._pulse(image));
        this.actor.ease({
            opacity: 255,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this.actor.set_position(
            monitor.x + Math.round((monitor.width - this.actor.width) / 2),
            monitor.y + Main.layoutManager.panelBox.height + CARD_GAP);
    }

    _pulse(image) {
        if (!St.Settings.get().enable_animations)
            return;
        // Not ease(): that counts as shell work until it ends, which is never.
        image.add_transition('opacity', new Clutter.PropertyTransition({
            property_name: 'opacity',
            interval: new Clutter.Interval({
                value_type: GObject.TYPE_UINT,
                initial: 255,
                final: PULSE_OPACITY,
            }),
            duration: adjustAnimationTime(PULSE_MS),
            progress_mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            repeat_count: -1,
            auto_reverse: true,
        }));
    }

    update(open, waiting) {
        for (const [target, icon] of this._icons) {
            const gone = !open.includes(target);
            icon.badge.visible = !gone && waiting;
            if (gone === icon.gone)
                continue;
            icon.gone = gone;
            icon.button.reactive = !gone;
            icon.button.can_focus = !gone;
            icon.button.remove_all_transitions();
            if (gone) {
                icon.button.ease({
                    opacity: 0,
                    duration: FADE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => icon.button.hide(),
                });
            } else {
                // It opened a window again.
                icon.button.opacity = 255;
                icon.button.show();
            }
        }

        this._status.visible = !waiting;
        this._waiting.visible = waiting;
        if (!waiting) {
            const total = this._icons.size;
            this._status.text = ngettext(
                'Closing %d of %d app', 'Closing %d of %d apps',
                total).format(open.length, total);
            return;
        }
        this._waitingSpinner.play();
        this._waitingLabel.text = open.length === 1
            ? _('%s is waiting for you').format(open[0].name)
            : ngettext('%d app is waiting for you', '%d apps are waiting for you',
                open.length).format(open.length);
    }

    destroy() {
        global.compositor.enable_unredirect();
        Main.ctrlAltTabManager.removeGroup(this.actor);
        this.actor.destroy();
    }
}

export class AppQuitter {
    constructor() {
        this._run = null;
    }

    /** @returns {Card|null} the card on screen (tests) */
    get card() {
        return this._run?.card ?? null;
    }

    /**
     * Asks the open apps to quit and waits for them.
     *
     * @param {object} params
     * @param {string} params.title - e.g. "Logging Out…"
     * @param {string} params.nowLabel - e.g. "Log Out Now"
     * @param {boolean} params.attended - whether the user confirmed
     * @returns {Promise<boolean>} whether to go on ending the session
     */
    run({title, nowLabel, attended}) {
        if (this._run)
            return Promise.resolve(false);

        const targets = Shell.AppSystem.get_default().get_running()
            .filter(app => openWindows(app).length > 0)
            .map(app => new Target(app))
            .filter(target => !target.leftAlone);
        if (targets.length === 0)
            return Promise.resolve(true);

        const signaled = new Set();
        targets.forEach(target => target.ask(signaled));

        return new Promise(resolve => {
            const start = GLib.get_monotonic_time();
            this._run = {resolve, card: null, pollId: 0};
            this._run.pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
                const open = targets.filter(target => !target.done);
                const elapsed = (GLib.get_monotonic_time() - start) / 1000;
                const waiting = elapsed >= WAIT_MS;
                const locked = Main.sessionMode.isLocked;

                if (open.length === 0 || (waiting && (!attended || locked))) {
                    this._run.pollId = 0;
                    this._finish(true);
                    return GLib.SOURCE_REMOVE;
                }

                // The lock screen doesn't show which apps are open.
                if (locked) {
                    this._run.card?.destroy();
                    this._run.card = null;
                } else if (elapsed >= CARD_DELAY_MS) {
                    this._run.card ??= new Card(targets, {
                        title,
                        nowLabel,
                        onCancel: () => this._finish(false),
                        onNow: () => this._finish(true),
                    });
                    this._run.card.update(open, waiting);
                }
                return GLib.SOURCE_CONTINUE;
            });
            GLib.Source.set_name_by_id(this._run.pollId, '[turtle-shell] AppQuitter');
        });
    }

    /** Stops waiting, as if the user had canceled. */
    cancel() {
        this._finish(false);
    }

    _finish(goOn) {
        const run = this._run;
        if (!run)
            return;
        this._run = null;
        if (run.pollId)
            GLib.source_remove(run.pollId);
        run.card?.destroy();
        run.resolve(goOn);
    }
}
