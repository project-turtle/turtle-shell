// turtle-shell: Turtle Extension manifests (manifest.json) and the paths
// Turtle Extensions live in.
//
// A Turtle Extension is a folder with a manifest.json and an entry module
// (extension.js by default):
//
//   {
//     "id": "com.example.pomodoro",       lowercase, dots and dashes
//     "name": "Pomodoro Timer",
//     "version": "1.0.0",
//     "apiVersion": "1.1",                 the ExtensionContext API it needs
//     "description": "...", "author": "...", "license": "...",
//     "homepage": "https://...", "repository": "owner/repo",
//     "entry": "extension.js",
//     "icon": "icons/pomodoro-symbolic.svg",
//     "categories": ["utilities"]          the extension site's categories
//   }                                      (the first one is also its
//                                          controls' section of the Controls
//                                          Palette: controls/categories.js)
//
// Where they come from (an install request: GitHub repository, tag, SHA-256
// pin) is Turtle's own business (extensions.json), never the manifest's.
//
// API versions are "major.minor": a new minor version only adds things, a
// new major version breaks extensions. An extension runs when its major
// version is the shell's and its minor version isn't newer (a "1.0"
// extension runs on a "1.1" shell, a "1.2" one doesn't). The integer
// apiVersion of the first manifests (1) means "1.0".

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const API_VERSION = '1.1';

const ID_RE = /^[a-z0-9][a-z0-9.-]*[a-z0-9]$/;
const ID_MAX = 80;
const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export class ManifestError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ManifestError';
    }
}

/**
 * @param {*} version - "1.1", or an integer (1 is "1.0")
 * @returns {{major: number, minor: number}|null} null when it isn't one
 */
export function parseApiVersion(version) {
    if (Number.isInteger(version) && version >= 0)
        return {major: version, minor: 0};
    const m = typeof version === 'string' ? /^(\d{1,4})\.(\d{1,4})$/.exec(version) : null;
    return m ? {major: parseInt(m[1], 10), minor: parseInt(m[2], 10)} : null;
}

/**
 * @param {*} version - an API version an extension needs
 * @param {string} [shell] - the shell's (API_VERSION)
 * @returns {boolean} whether a shell with that API runs it
 */
export function isApiCompatible(version, shell = API_VERSION) {
    const need = parseApiVersion(version);
    const have = parseApiVersion(shell);
    return !!need && !!have && need.major === have.major && need.minor <= have.minor;
}

/**
 * @param {object} manifest - a validated manifest
 * @returns {string} why this shell can't run it
 */
export function incompatibleReason(manifest) {
    const need = parseApiVersion(manifest.apiVersion);
    const have = parseApiVersion(API_VERSION);
    if (need && need.major < have.major)
        return `It was made for extension API ${manifest.apiVersion}, which this Turtle Shell (API ${API_VERSION}) no longer runs`;
    return `It needs extension API ${manifest.apiVersion}; this Turtle Shell has ${API_VERSION}`;
}

/**
 * @param {string} id
 * @returns {boolean} whether it's a valid extension id
 */
export function isValidId(id) {
    return typeof id === 'string' && id.length <= ID_MAX &&
        ID_RE.test(id) && !id.includes('..');
}

/**
 * @param {string} repo
 * @returns {boolean} whether it looks like owner/repo
 */
export function isValidRepo(repo) {
    return typeof repo === 'string' && REPO_RE.test(repo) &&
        !repo.split('/').some(p => p === '.' || p === '..');
}

/**
 * A path inside the extension folder (no absolute paths, no "..").
 *
 * @param {string} path
 * @returns {boolean}
 */
export function isSafeRelativePath(path) {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\'))
        return false;
    return !path.split('/').some(p => p === '..' || p === '');
}

/**
 * Resolves a relative path inside dir, refusing anything that leaves it.
 *
 * @param {Gio.File} dir
 * @param {string} path
 * @returns {Gio.File}
 */
export function resolveInside(dir, path) {
    if (!isSafeRelativePath(path))
        throw new ManifestError(`"${path}" isn't a path inside the extension`);
    const file = dir.resolve_relative_path(path);
    if (!file.has_prefix(dir))
        throw new ManifestError(`"${path}" isn't a path inside the extension`);
    return file;
}

/**
 * Checks a parsed manifest. Unsupported API versions don't throw: the
 * extension is listed, but marked incompatible and never imported.
 *
 * @param {object} json
 * @returns {object} the manifest, defaults filled in
 */
export function validate(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json))
        throw new ManifestError('manifest.json isn\'t a JSON object');
    const str = key => {
        const v = json[key];
        if (v === undefined || v === null)
            return null;
        if (typeof v !== 'string')
            throw new ManifestError(`"${key}" must be a string`);
        return v;
    };
    const id = str('id');
    if (!isValidId(id))
        throw new ManifestError(`"${id}" isn't a valid extension id (lowercase letters, digits, dots and dashes)`);
    const name = str('name') || id;
    const version = str('version');
    if (!version || !/^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/.test(version))
        throw new ManifestError(`"version" must look like 1.2.3 (got ${JSON.stringify(json.version)})`);
    const api = parseApiVersion(json.apiVersion);
    if (!api)
        throw new ManifestError(`"apiVersion" must be a string like "1.1" (got ${JSON.stringify(json.apiVersion)})`);
    // Always "major.minor" from here on.
    const apiVersion = `${api.major}.${api.minor}`;
    const entry = str('entry') ?? 'extension.js';
    if (!isSafeRelativePath(entry) || !entry.endsWith('.js'))
        throw new ManifestError(`"entry" must be a .js file inside the extension (got ${entry})`);
    const icon = str('icon');
    if (icon !== null && !isSafeRelativePath(icon))
        throw new ManifestError('"icon" must be a path inside the extension');
    const categories = Array.isArray(json.categories)
        ? json.categories.filter(c => typeof c === 'string') : [];
    const repository = str('repository');
    if (repository !== null && !isValidRepo(repository))
        throw new ManifestError('"repository" must look like owner/repo');
    return {
        id,
        name,
        version,
        apiVersion,
        description: str('description') ?? '',
        author: str('author') ?? '',
        license: str('license') ?? '',
        homepage: str('homepage') ?? '',
        repository,
        entry,
        icon,
        categories,
        compatible: isApiCompatible(apiVersion),
    };
}

/**
 * Reads and checks dir/manifest.json (and that its entry exists).
 *
 * @param {Gio.File} dir
 * @returns {object} the manifest
 */
export function load(dir) {
    const file = dir.get_child('manifest.json');
    let bytes;
    try {
        [, bytes] = file.load_contents(null);
    } catch (e) {
        throw new ManifestError(`No manifest.json in ${dir.get_path()}: ${e.message}`);
    }
    let json;
    try {
        json = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
        throw new ManifestError(`manifest.json isn't valid JSON: ${e.message}`);
    }
    const manifest = validate(json);
    const entry = resolveInside(dir, manifest.entry);
    const info = queryInfo(entry);
    if (!info || info.get_file_type() !== Gio.FileType.REGULAR)
        throw new ManifestError(`The entry ${manifest.entry} doesn't exist`);
    return manifest;
}

/**
 * @param {Gio.File} file
 * @returns {Gio.FileInfo|null} its info, not following symlinks
 */
export function queryInfo(file) {
    try {
        return file.query_info('standard::*,unix::mode',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch {
        return null;
    }
}

/**
 * Compares two versions (1.2.10 > 1.2.9; a pre-release is lower).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} <0, 0 or >0
 */
export function compareVersions(a, b) {
    const parse = v => {
        const [main, pre = null] = String(v).replace(/^v/i, '').split(/-(.*)/s);
        return {nums: main.split('+')[0].split('.').map(n => parseInt(n, 10) || 0), pre};
    };
    const pa = parse(a), pb = parse(b);
    for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
        const d = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
        if (d)
            return d;
    }
    if (pa.pre === pb.pre)
        return 0;
    if (pa.pre === null)
        return 1;
    if (pb.pre === null)
        return -1;
    return pa.pre < pb.pre ? -1 : 1;
}

/**
 * The folder of an unpacked ZIP holding the extension: the folder itself
 * (flat ZIP) or its only subfolder (one root folder).
 *
 * @param {Gio.File} dir
 * @returns {Gio.File}
 */
export function findRoot(dir) {
    if (dir.get_child('manifest.json').query_exists(null))
        return dir;
    const children = listChildren(dir).filter(i => !i.get_name().startsWith('__MACOSX'));
    if (children.length === 1 && children[0].get_file_type() === Gio.FileType.DIRECTORY) {
        const sub = dir.get_child(children[0].get_name());
        if (sub.get_child('manifest.json').query_exists(null))
            return sub;
    }
    throw new ManifestError('The archive has no manifest.json (at its top or in its only folder)');
}

/**
 * @param {Gio.File} dir
 * @returns {Gio.FileInfo[]}
 */
export function listChildren(dir) {
    const result = [];
    const enumerator = dir.enumerate_children('standard::name,standard::type,standard::size,standard::is-symlink',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        let info;
        while ((info = enumerator.next_file(null)))
            result.push(info);
    } finally {
        enumerator.close(null);
    }
    return result;
}

// --- Where things live (always from GLib, so tests can isolate them) ---

const ROOT = 'turtle-shell';

export const paths = {
    // Installed (ZIP, GitHub) revisions: extensions/<id>/<version>-<sha8>/
    get extensions() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), ROOT, 'extensions']));
    },
    // The version an update replaced, until the next good startup.
    get previous() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), ROOT, 'extensions-prev']));
    },
    // Downloads and unpacking (same file system: renames are atomic).
    get staging() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), ROOT, 'staging']));
    },
    get index() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), ROOT, 'extensions.json']));
    },
    // ctx.dataDir
    get data() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), ROOT, 'extension-data']));
    },
    // ctx.store
    get config() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), ROOT, 'extensions']));
    },
    get startup() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_state_dir(), ROOT, 'startup.json']));
    },
    // Copies of linked folders being developed: ext-dev/<id>/rev-<N>/
    get dev() {
        return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), ROOT, 'ext-dev']));
    },
};

/**
 * @param {Gio.File} dir
 */
export function ensureDir(dir) {
    try {
        dir.make_directory_with_parents(null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
}

/**
 * Deletes a file or a folder with everything in it (never following
 * symlinks out of it). What can't be deleted doesn't keep the rest.
 *
 * @param {Gio.File} file
 */
export function deleteRecursive(file) {
    const info = queryInfo(file);
    if (!info)
        return;
    let error = null;
    if (info.get_file_type() === Gio.FileType.DIRECTORY && !info.get_is_symlink()) {
        // A read-only folder keeps its files.
        try {
            file.set_attribute_uint32('unix::mode', 0o700,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        } catch {}
        for (const child of listChildren(file)) {
            try {
                deleteRecursive(file.get_child(child.get_name()));
            } catch (e) {
                error ??= e;
            }
        }
    }
    if (error)
        throw error;
    file.delete(null);
}

/**
 * Writes a file atomically (temporary file + rename), private to the user.
 *
 * @param {Gio.File} file
 * @param {string} text
 */
export function writeAtomically(file, text) {
    ensureDir(file.get_parent());
    file.replace_contents(new TextEncoder().encode(text), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

/**
 * @param {Gio.File} file
 * @returns {object|null} its JSON, or null when missing or broken
 */
export function readJson(file) {
    try {
        const [, bytes] = file.load_contents(null);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}
