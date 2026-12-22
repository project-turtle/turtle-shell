// turtle-shell: org.gnome.Shell.Turtle.Extensions at
// /org/gnome/Shell/Turtle/Extensions on the shell's own bus name
// (org.gnome.Shell): what Turtle Settings → Extensions and turtle-ext use.
// Also the dialog that asks before anything is installed or linked.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Dialog from '../../dialog.js';
import * as ModalDialog from '../../modalDialog.js';
import {loadInterfaceXML} from '../../../misc/fileUtils.js';

import {InstallCancelled} from './installer.js';
import {API_VERSION, parseApiVersion} from './manifest.js';

const IFACE = loadInterfaceXML('org.gnome.Shell.Turtle.Extensions');
const OBJECT_PATH = '/org/gnome/Shell/Turtle/Extensions';
const ERROR_NAME = 'org.gnome.Shell.Turtle.Extensions.Error';

/**
 * @param {object} obj - strings, booleans, numbers, string arrays
 * @returns {GLib.Variant} an a{sv}
 */
function toVardict(obj) {
    const dict = {};
    for (const [key, value] of Object.entries(obj)) {
        if (value === null || value === undefined)
            continue;
        if (typeof value === 'boolean')
            dict[key] = new GLib.Variant('b', value);
        else if (typeof value === 'number')
            dict[key] = new GLib.Variant('d', value);
        else if (Array.isArray(value))
            dict[key] = new GLib.Variant('as', value.map(String));
        else
            dict[key] = new GLib.Variant('s', String(value));
    }
    return dict;
}

// --- Asking first ---

let _confirmHook = null;

/**
 * Tests answer the install question themselves.
 *
 * @param {Function|null} hook - (info) → boolean, or null
 */
export function setConfirmHook(hook) {
    _confirmHook = hook;
}

/**
 * Asks whether to install (or link) an extension.
 *
 * @param {object} info - name, id, version, source, author, update
 * @returns {Promise<boolean>}
 */
export function confirmInstall(info) {
    if (_confirmHook)
        return Promise.resolve(!!_confirmHook(info));
    if (GLib.getenv('TURTLE_EXT_SKIP_CONFIRM') === '1')
        return Promise.resolve(true);
    return new Promise(resolve => {
        const dialog = new ModalDialog.ModalDialog({styleClass: 'extension-dialog'});
        let answered = false;
        const answer = value => {
            if (answered)
                return;
            answered = true;
            dialog.close();
            resolve(value);
        };
        dialog.setButtons([{
            label: _('Cancel'),
            action: () => answer(false),
            key: Clutter.KEY_Escape,
        }, {
            label: info.update ? _('Update') : _('Install'),
            action: () => answer(true),
            default: true,
        }]);
        const lines = [];
        lines.push(info.author
            ? _('%s %s by %s').format(info.name, info.version, info.author)
            : `${info.name} ${info.version}`);
        lines.push(_('From: %s').format(info.source));
        lines.push('');
        lines.push(_('Extensions run inside Turtle Shell with access to your whole session. Only install extensions you trust.'));
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
            title: info.update ? _('Update Extension?') : _('Install Extension?'),
            description: lines.join('\n'),
        }));
        dialog.connect('closed', () => {
            if (!answered) {
                answered = true;
                resolve(false);
            }
        });
        if (!dialog.open())
            answer(false);
    });
}

// --- The service ---

export class ExtensionsDBus {
    constructor(manager) {
        this._manager = manager;
        this._impl = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
    }

    emitChanged(id) {
        this._impl?.emit_signal('ExtensionChanged', new GLib.Variant('(s)', [id ?? '']));
    }

    // Runs fn, answering the call with its result (or a D-Bus error).
    async _answer(invocation, signature, fn) {
        try {
            const result = await fn();
            invocation.return_value(signature ? new GLib.Variant(signature, result) : null);
        } catch (e) {
            // Cancelled: the user said no (turtle-ext open stays quiet then).
            const name = e instanceof InstallCancelled ? `${ERROR_NAME}.Cancelled` : ERROR_NAME;
            invocation.return_dbus_error(name, e.message ?? String(e));
        }
    }

    ListExtensionsAsync(_params, invocation) {
        this._answer(invocation, '(aa{sv})', () =>
            [this._manager.list().map(toVardict)]);
    }

    GetExtensionAsync([id], invocation) {
        this._answer(invocation, '(a{sv})', () => [toVardict(this._manager.describe(id))]);
    }

    EnableAsync([id], invocation) {
        this._answer(invocation, null, () => this._manager.enable(id));
    }

    DisableAsync([id], invocation) {
        this._answer(invocation, null, () => this._manager.disable(id));
    }

    ReloadAsync([id], invocation) {
        this._answer(invocation, null, () => this._manager.reload(id));
    }

    SetAutoReloadAsync([id, enabled], invocation) {
        this._answer(invocation, null, () => this._manager.setAutoReload(id, enabled));
    }

    SetDisableUpdatesAsync([id, disabled], invocation) {
        this._answer(invocation, null, () => this._manager.setDisableUpdates(id, disabled));
    }

    LinkAsync([path], invocation) {
        this._answer(invocation, '(s)', async () => [await this._manager.link(path)]);
    }

    InstallFileAsync([path, sha256], invocation) {
        this._answer(invocation, '(s)', async () =>
            [await this._manager.installFile(path, {sha256: sha256 || null})]);
    }

    InstallGitHubAsync([spec, sha256], invocation) {
        this._answer(invocation, '(s)', async () =>
            [await this._manager.installGitHub(spec, {sha256: sha256 || null})]);
    }

    UninstallAsync([id], invocation) {
        this._answer(invocation, null, () => this._manager.uninstall(id));
    }

    CheckUpdatesAsync(_params, invocation) {
        this._answer(invocation, '(aa{sv})', async () =>
            [(await this._manager.checkUpdates()).map(toVardict)]);
    }

    UpdateAsync([id], invocation) {
        this._answer(invocation, '(as)', async () => [await this._manager.update(id)]);
    }

    GetLogsAsync([id], invocation) {
        this._answer(invocation, '(as)', () => [this._manager.logs(id)]);
    }

    OpenSettingsAsync(_params, invocation) {
        this._answer(invocation, null, () => this._manager.openSettings());
    }

    get SafeMode() {
        return this._manager.safeMode;
    }

    // The major version (a "u" since API 1.0).
    get ApiVersion() {
        return parseApiVersion(API_VERSION).major;
    }

    // "1.1"
    get ApiVersionString() {
        return API_VERSION;
    }

    destroy() {
        this._impl?.unexport();
        this._impl = null;
    }
}
