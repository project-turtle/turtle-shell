#!/usr/bin/env -S gjs -m
// turtle-shell: turtle-ext: manage Turtle Extensions from a terminal.
//
// Talks to the running Turtle Shell (org.gnome.Shell,
// /org/gnome/Shell/Turtle/Extensions). Installed to
// $PREFIX/session-bin/turtle-ext (on the turtle session's PATH).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const BUS_NAME = 'org.gnome.Shell';
const PATH = '/org/gnome/Shell/Turtle/Extensions';
const IFACE = 'org.gnome.Shell.Turtle.Extensions';
const SHORT_TIMEOUT = 30 * 1000;
// Installs wait for the user to answer the shell's dialog.
const LONG_TIMEOUT = 10 * 60 * 1000;

const USAGE = `Usage: turtle-ext <command> [arguments]

Commands:
  list [--json]                 installed extensions and their state
  info <id>                     details of one extension
  link <folder>                 load an extension from a folder you're developing
  reload <id>                   load it again (a linked folder: from a new copy)
  watch <id>                    reload a linked extension when its files change
  unwatch <id> | stop <id>      stop watching
  install <file.turtle-ext>     install from a .turtle-ext file (a renamed ZIP)
  install github:owner/repo[@tag] [--sha256 <hex>]
                                install from GitHub releases (@tag pins it)
  open <turtle-ext://…>         follow an install link from a web page:
                                turtle-ext://install?repo=owner/repo
                                  [&tag=<tag>][&sha256=<hex>]
  check-updates                 look for new releases now
  update [id]                   install new releases (all, or one)
  enable <id> | disable <id>    turn an extension on or off
  uninstall <id>                remove it (a linked folder is only unlinked)
  logs <id> [--follow]          its log
  settings                      open Turtle Settings → Extensions
`;

function fail(message, code = 1) {
    printerr(`turtle-ext: ${message}`);
    System.exit(code);
}

// A failed call. cancelled: the user said no in the install dialog.
class CallError extends Error {
    constructor(message, {cancelled = false} = {}) {
        super(message);
        this.cancelled = cancelled;
    }
}

function tryCall(method, args = null, signature = null, timeout = SHORT_TIMEOUT) {
    try {
        const reply = Gio.DBus.session.call_sync(BUS_NAME, PATH, IFACE, method,
            args ? new GLib.Variant(signature, args) : null, null,
            Gio.DBusCallFlags.NO_AUTO_START, timeout, null);
        return reply ? reply.deepUnpack() : [];
    } catch (e) {
        if (e.matches?.(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN))
            throw new CallError('Turtle Shell isn\'t running');
        if (e.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD) ||
            e.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_OBJECT) ||
            e.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_INTERFACE))
            throw new CallError('this shell has no Turtle Extensions (is it a Turtle session?)');
        const cancelled = Gio.DBusError.get_remote_error(e) === `${IFACE}.Error.Cancelled`;
        Gio.DBusError.strip_remote_error(e);
        throw new CallError(e.message, {cancelled});
    }
}

function call(...args) {
    try {
        return tryCall(...args);
    } catch (e) {
        if (e instanceof CallError)
            fail(e.message);
        throw e;
    }
}

// a{sv} → plain object
function plain(dict) {
    const result = {};
    for (const [k, v] of Object.entries(dict))
        result[k] = v instanceof GLib.Variant ? v.recursiveUnpack() : v;
    return result;
}

function need(arg, what = 'an extension id') {
    if (!arg)
        fail(`missing ${what}\n\n${USAGE}`, 2);
    return arg;
}

function absolute(path) {
    return Gio.File.new_for_commandline_arg(path).get_path();
}

function pad(s, n) {
    s = String(s);
    return s.length >= n ? `${s} ` : s + ' '.repeat(n - s.length);
}

function describe(e) {
    const source = {
        local: `folder ${e.path}${e.autoReload ? ' (auto reload)' : ''}`,
        file: 'extension file',
        github: `github.com/${e.repo} ${e.tag}${e.pinned ? ' (pinned)' : ''}`,
        manual: 'copied by hand',
    }[e.sourceType] ?? e.sourceType;
    return source;
}

function list(json) {
    const [items] = call('ListExtensions');
    const exts = items.map(plain);
    if (json) {
        print(JSON.stringify(exts, null, 2));
        return;
    }
    if (exts.length === 0) {
        print('No Turtle Extensions installed. Try: turtle-ext link <folder>');
        return;
    }
    for (const e of exts) {
        const update = e.updateAvailable ? `  [update: ${e.updateAvailable}]` : '';
        print(`${pad(e.id, 32)}${pad(e.version, 10)}${pad(e.state, 13)}${describe(e)}${update}`);
        if (e.error)
            print(`    error: ${e.error}`);
    }
}

function info(id) {
    const [dict] = call('GetExtension', [id], '(s)');
    const e = plain(dict);
    for (const key of ['id', 'name', 'version', 'state', 'description', 'author', 'homepage']) {
        if (e[key])
            print(`${pad(`${key}:`, 16)}${e[key]}`);
    }
    print(`${pad('source:', 16)}${describe(e)}`);
    if (e.sha256)
        print(`${pad('sha256:', 16)}${e.sha256}`);
    print(`${pad('updates:', 16)}${e.sourceType !== 'github' ? 'n/a' : e.disableUpdates || e.pinned ? 'off' : 'on'}`);
    if (e.controls?.length)
        print(`${pad('controls:', 16)}${e.controls.join(', ')}`);
    if (e.loadedFrom)
        print(`${pad('loaded from:', 16)}${e.loadedFrom}`);
    if (e.error)
        print(`${pad('error:', 16)}${e.error}`);
    if (e.lastError)
        print(`${pad('last error:', 16)}${e.lastError}`);
}

function install(target, sha256) {
    const file = Gio.File.new_for_commandline_arg(target);
    const isFile = !target.startsWith('github:') &&
        (target.endsWith('.turtle-ext') || file.query_exists(null));
    if (isFile && !file.get_path())
        fail(`${target} isn't a local file: download it first, or use github:owner/repo`);
    let id;
    if (isFile) {
        print('Confirm the installation in Turtle Shell…');
        [id] = call('InstallFile', [file.get_path(), sha256 ?? ''], '(ss)', LONG_TIMEOUT);
    } else {
        print('Downloading; confirm the installation in Turtle Shell…');
        [id] = call('InstallGitHub', [target, sha256 ?? ''], '(ss)', LONG_TIMEOUT);
    }
    print(`Installed ${id}`);
}

/**
 * turtle-ext://install?repo=owner/repo[&tag=<tag>][&sha256=<hex>]: what an
 * Install button on a web page opens (data/org.gnome.Shell.Turtle.Extensions.desktop
 * hands it to `turtle-ext open`). Only parsed here; the shell checks the repo,
 * tag and SHA-256 again and asks the user before installing.
 *
 * @param {string} url
 * @returns {{spec: string, sha256: string}} InstallGitHub's arguments
 */
function parseInstallUrl(url) {
    let uri;
    try {
        uri = GLib.Uri.parse(url, GLib.UriFlags.ENCODED_QUERY);
    } catch {
        throw new Error(`"${url}" isn't a link`);
    }
    if (uri.get_scheme() !== 'turtle-ext' || uri.get_host() !== 'install')
        throw new Error(`"${url}" isn't a turtle-ext://install link`);
    let params;
    try {
        params = GLib.Uri.parse_params(uri.get_query() ?? '', -1, '&', GLib.UriParamsFlags.NONE);
    } catch {
        throw new Error(`"${url}" has a broken query`);
    }
    const repo = params['repo'] ?? '';
    const tag = params['tag'] ?? '';
    const sha256 = params['sha256'] ?? '';
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo))
        throw new Error(`the link's repo "${repo}" isn't owner/repo`);
    if (/[@\s\x00-\x1f]/.test(tag) || tag.length > 200)
        throw new Error(`the link's tag "${tag}" isn't a release tag`);
    if (sha256 && !/^[0-9a-fA-F]{64}$/.test(sha256))
        throw new Error(`the link's sha256 "${sha256}" isn't 64 hex digits`);
    return {spec: `github:${repo}${tag ? `@${tag}` : ''}`, sha256};
}

// Run from a browser, nobody sees stderr: say what went wrong in a
// notification too.
function notifyFailure(message) {
    try {
        Gio.DBus.session.call_sync('org.freedesktop.Notifications',
            '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'Notify',
            new GLib.Variant('(susssasa{sv}i)', ['Turtle Extensions', 0,
                'application-x-addon-symbolic', 'Couldn\'t install the extension', message,
                [], {}, -1]),
            null, Gio.DBusCallFlags.NONE, SHORT_TIMEOUT, null);
    } catch {}
}

function open(url) {
    let spec, sha256;
    try {
        ({spec, sha256} = parseInstallUrl(url));
    } catch (e) {
        notifyFailure(e.message);
        fail(e.message, 2);
    }
    print(`Downloading ${spec}; confirm the installation in Turtle Shell…`);
    try {
        const [id] = tryCall('InstallGitHub', [spec, sha256], '(ss)', LONG_TIMEOUT);
        print(`Installed ${id}`);
    } catch (e) {
        if (!(e instanceof CallError))
            throw e;
        if (!e.cancelled)
            notifyFailure(e.message);
        fail(e.message);
    }
}

function printLogs(id) {
    const [lines] = call('GetLogs', [id], '(s)');
    return lines;
}

function logs(id, follow) {
    let shown = printLogs(id);
    shown.forEach(l => print(l));
    if (!follow)
        return;
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
        const lines = printLogs(id);
        // The ring buffer drops old lines: print what's after the last one
        // we know.
        const last = shown.at(-1);
        const from = last ? lines.lastIndexOf(last) + 1 : 0;
        lines.slice(from).forEach(l => print(l));
        shown = lines;
        return GLib.SOURCE_CONTINUE;
    });
    loop.run();
}

function main(argv) {
    const args = [...argv];
    const take = flag => {
        const i = args.indexOf(flag);
        if (i < 0)
            return null;
        const value = args[i + 1];
        args.splice(i, 2);
        return value ?? fail(`${flag} needs a value`, 2);
    };
    const has = flag => {
        const i = args.indexOf(flag);
        if (i >= 0)
            args.splice(i, 1);
        return i >= 0;
    };
    const command = args.shift();
    switch (command) {
    case 'list':
        list(has('--json'));
        break;
    case 'info':
        info(need(args[0]));
        break;
    case 'link': {
        const [id] = call('Link', [absolute(need(args[0], 'a folder'))], '(s)', LONG_TIMEOUT);
        print(`Linked ${id}`);
        break;
    }
    case 'reload':
        call('Reload', [need(args[0])], '(s)', LONG_TIMEOUT);
        print(`Reloaded ${args[0]}`);
        break;
    case 'watch':
        call('SetAutoReload', [need(args[0]), true], '(sb)');
        print(`Watching ${args[0]}: it reloads when its files change`);
        break;
    case 'unwatch':
    case 'stop':
        call('SetAutoReload', [need(args[0]), false], '(sb)');
        print(`Stopped watching ${args[0]}`);
        break;
    case 'install': {
        const sha256 = take('--sha256');
        install(need(args[0], 'a .turtle-ext file or github:owner/repo'), sha256);
        break;
    }
    case 'open':
        open(need(args[0], 'a turtle-ext:// link'));
        break;
    case 'check-updates': {
        const [updates] = call('CheckUpdates', null, null, LONG_TIMEOUT);
        if (updates.length === 0)
            print('Everything is up to date');
        for (const u of updates.map(plain))
            print(`${pad(u.id, 32)}${u.current} → ${u.latest}`);
        break;
    }
    case 'update': {
        const [updated] = call('Update', [args[0] ?? ''], '(s)', LONG_TIMEOUT);
        print(updated.length ? `Updated ${updated.join(', ')}` : 'Nothing to update');
        break;
    }
    case 'enable':
        call('Enable', [need(args[0])], '(s)', LONG_TIMEOUT);
        print(`Enabled ${args[0]}`);
        break;
    case 'disable':
        call('Disable', [need(args[0])], '(s)');
        print(`Disabled ${args[0]}`);
        break;
    case 'uninstall':
        call('Uninstall', [need(args[0])], '(s)');
        print(`Uninstalled ${args[0]}`);
        break;
    case 'logs': {
        const follow = has('--follow') || has('-f');
        logs(need(args[0]), follow);
        break;
    }
    case 'settings':
        call('OpenSettings');
        break;
    case 'help':
    case '--help':
    case '-h':
        print(USAGE);
        break;
    case undefined:
        printerr(USAGE);
        System.exit(2);
        break;
    default:
        fail(`unknown command ${command}\n\n${USAGE}`, 2);
    }
}

main(ARGV);
