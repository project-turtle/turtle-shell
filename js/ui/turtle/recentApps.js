// turtle-shell: the apps launched most recently, for Spotlight's Apps view
// (spotlight.js shows them in a row above all apps).
//
// An app counts as launched when it starts running (from Spotlight, the
// dock, a terminal or anywhere else): bringing back a window of an app
// that already runs doesn't move it, unlike Shell.AppUsage (which orders
// by window use, as the app switcher does). Kept, most recent first, in
// $XDG_STATE_HOME/turtle-shell/recent-apps (one desktop file id a line),
// so it lasts across logouts.

import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const MAX_KEPT = 50;
const SAVE_DELAY_MS = 1000;

export class RecentApps {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'turtle-shell']);
        this._path = GLib.build_filenamev([this._dir, 'recent-apps']);
        this._ids = this._load();
        this._saveId = 0;

        const appSystem = Shell.AppSystem.get_default();
        // (already running at startup: not launched now)
        this._running = new Set(appSystem.get_running().map(app => app.get_id()));
        appSystem.connect('app-state-changed', (_system, app) => this._onStateChanged(app));
    }

    // Desktop file ids, the most recently launched first.
    get ids() {
        return this._ids;
    }

    _onStateChanged(app) {
        const id = app.get_id();
        if (app.state === Shell.AppState.STOPPED) {
            this._running.delete(id);
            return;
        }
        if (this._running.has(id))
            return;
        this._running.add(id);
        if (!app.is_window_backed())
            this.add(id);
    }

    // Puts the app first.
    add(id) {
        this._ids = [id, ...this._ids.filter(i => i !== id)].slice(0, MAX_KEPT);
        this._queueSave();
    }

    _load() {
        try {
            const [, bytes] = GLib.file_get_contents(this._path);
            return new TextDecoder().decode(bytes).split('\n')
                .map(line => line.trim()).filter(line => line).slice(0, MAX_KEPT);
        } catch (e) {
            if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
                logError(e, 'turtle-recent-apps: could not read the list');
            return [];
        }
    }

    _queueSave() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            try {
                GLib.mkdir_with_parents(this._dir, 0o700);
                GLib.file_set_contents(this._path, `${this._ids.join('\n')}\n`);
            } catch (e) {
                logError(e, 'turtle-recent-apps: could not save the list');
            }
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._saveId, '[gnome-shell] turtle-recent-apps save');
    }
}
