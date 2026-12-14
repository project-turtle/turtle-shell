// turtle-shell: opening Settings (or one of its pages) from the shell
// raises Settings instead of posting "Settings is ready".
//
// A page's desktop file (gnome-<page>-panel.desktop) runs a second
// gnome-control-center, which hands the page to the running Settings over
// D-Bus. Settings then presents its window with an activation token of its
// own, not the shell's (GTK drops the forwarded one once the hand-off
// returns), and mutter refuses it because Settings doesn't have the focus:
// the window is flagged as demanding attention instead of raised.
//
// So when Settings is running, the shell raises it itself, with the event's
// timestamp (like a dock click, which can't lose that race), then switches
// the page with Settings' own 'launch-panel' action (no second process).
// When it isn't running, the page's desktop file starts it as before.

import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const SETTINGS_ID = 'org.gnome.Settings.desktop';

/**
 * Executable for the session's Settings app (Turtle Settings in a Turtle
 * session, falling back to 'gnome-control-center' when not installed).
 *
 * @returns {string}
 */
export function settingsExecutable() {
    const app = Shell.AppSystem.get_default().lookup_app(SETTINGS_ID);
    return app?.app_info?.get_executable() || 'gnome-control-center';
}

// The event's timestamp, or (outside an event) the last user time, which
// mutter accepts and which doesn't make other launches look stale.
function eventTime(timestamp) {
    return timestamp || global.get_current_time() ||
        global.display.get_last_user_time();
}

// The running Settings app with a window, if it runs exe (the page's
// binary; a Settings fork may provide other pages).
function runningSettings(exe) {
    const settings = Shell.AppSystem.get_default().lookup_app(SETTINGS_ID);
    if (!settings || settings.get_state() !== Shell.AppState.RUNNING ||
        settings.get_n_windows() === 0)
        return null;
    if (exe && settings.app_info?.get_executable() !== exe)
        return null;
    return settings;
}

// {exe, page, args} of a Settings page's desktop file
// (Exec=gnome-control-center <page> [args...]), else null.
function pageOf(app) {
    const info = app.app_info;
    if (!info || app.get_id() === SETTINGS_ID)
        return null;
    let argv;
    try {
        [, argv] = GLib.shell_parse_argv(info.get_commandline());
    } catch {
        return null;
    }
    if (argv.length < 2 || argv.slice(1).some(a => a.startsWith('%') || a.startsWith('-')))
        return null;
    const exe = info.get_executable();
    if (GLib.path_get_basename(exe) !== 'gnome-control-center')
        return null;
    return {exe, page: argv[1], args: argv.slice(2)};
}

function raiseAndShow(settings, page, args, timestamp) {
    settings.activate_full(-1, timestamp);
    const param = new GLib.Variant('av', [new GLib.Variant('(sav)',
        [page, args.map(s => new GLib.Variant('s', s))])]);
    settings.activate_action('launch-panel', param, timestamp, -1, null).catch(e => {
        console.warn(`turtle-settings: can't open the ${page} page: ${e.message}`);
    });
}

/**
 * Opens Settings or one of its pages from its desktop file's app.
 *
 * @param {Shell.App} app - org.gnome.Settings or a gnome-<page>-panel app
 * @param {number} [timestamp] - the triggering event's time
 */
export function openSettingsApp(app, timestamp = 0) {
    timestamp = eventTime(timestamp);
    const page = pageOf(app);
    const settings = page ? runningSettings(page.exe) : null;
    if (settings)
        raiseAndShow(settings, page.page, page.args, timestamp);
    else
        app.activate_full(-1, timestamp);
}

/**
 * Shows a Settings page in the running Settings (raising it).
 *
 * @param {string} page - the page ('wifi', 'turtle', ...)
 * @param {string[]} args - the page's arguments
 * @param {object} [params]
 * @param {number} [params.timestamp] - the triggering event's time
 * @param {string} [params.exe] - the binary that must provide the page
 * @returns {boolean} whether Settings was running (else nothing was done)
 */
export function showRunningSettingsPage(page, args = [], {timestamp = 0, exe = null} = {}) {
    const settings = runningSettings(exe);
    if (!settings)
        return false;
    raiseAndShow(settings, page, args, eventTime(timestamp));
    return true;
}

/**
 * Opens a Settings page (and subpage), raising a running Settings, or
 * starting it with the page.
 *
 * @param {string} page - the page ('privacy', ...)
 * @param {string[]} [args] - its arguments (a subpage: ['usage'])
 * @param {number} [timestamp] - the triggering event's time
 */
export function openSettingsPage(page, args = [], timestamp = 0) {
    // The binary the page's desktop file runs (Turtle's Settings).
    const app = Shell.AppSystem.get_default().lookup_app(`gnome-${page}-panel.desktop`);
    const exe = app?.app_info?.get_executable() || settingsExecutable();
    if (showRunningSettingsPage(page, args, {timestamp, exe}))
        return;
    try {
        GLib.spawn_async(null, [exe, page, ...args], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
    } catch (e) {
        console.warn(`turtle-settings: can't open the ${page} page: ${e.message}`);
    }
}
