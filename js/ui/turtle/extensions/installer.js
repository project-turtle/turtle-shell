// turtle-shell: installing Turtle Extensions from .turtle-ext files and
// GitHub Releases.
//
// A .turtle-ext file is a renamed ZIP (PACKAGE_SUFFIX). It's unpacked with
// GnomeAutoar into a job folder of $XDG_DATA_HOME/turtle-shell/staging/
// (the same file system as the installed extensions, so the final move is a
// rename), refused when it would unpack to too many files or bytes, then
// checked file by file without following links: only regular files and
// folders are accepted (no symlinks, devices or pipes). A flat archive and
// one with a single top folder both work. Each installed revision gets a
// folder of its own, extensions/<id>/<version>-<sha8>/, so an update is a
// new module URL and hot-loads without logging out.
//
// GitHub Releases: owner/repo follows /releases/latest; owner/repo@tag pins
// /releases/tags/<tag> (and turns updates off for it). When the latest
// release needs a newer extension API than the shell has, the newest
// release it can run is installed instead (manager.js _fetchRunnable()).
// The release's
// *.turtle-ext asset (never the source zipball) is downloaded with a size
// cap while hashing it, and checked against a SHA-256 pin given with the
// install request, or the digest GitHub publishes for the asset. Release
// JSON is cached with its ETag per URL (a 304 still has the release), and
// GitHub's rate limit is respected.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import * as Config from '../../../misc/config.js';

import {
    ManifestError,
    deleteRecursive,
    ensureDir,
    findRoot,
    isValidRepo,
    listChildren,
    load as loadManifest,
    paths,
    queryInfo
} from './manifest.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');
Gio._promisify(Soup.Session.prototype, 'send_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');
Gio._promisify(Gio.InputStream.prototype, 'close_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_bytes_async');
Gio._promisify(Gio.OutputStream.prototype, 'close_async');
Gio._promisify(Gio.File.prototype, 'replace_async');

/** A Turtle Extension package: a ZIP renamed to <name>.turtle-ext. */
export const PACKAGE_SUFFIX = '.turtle-ext';
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
export const MAX_FILES = 1000;
const CHUNK = 64 * 1024;
// Releases looked through for one this shell can run.
const RELEASES_PAGE = 30;

let GnomeAutoar = null;

async function autoar() {
    if (!GnomeAutoar) {
        try {
            ({default: GnomeAutoar} = await import('gi://GnomeAutoar?version=0.1'));
        } catch (e) {
            throw new Error(`Unpacking ZIP files needs gnome-autoar: ${e.message}`);
        }
    }
    return GnomeAutoar;
}

export class InstallError extends Error {
    constructor(message) {
        super(message);
        this.name = 'InstallError';
    }
}

/** The user said no in the install dialog (D-Bus: Error.Cancelled). */
export class InstallCancelled extends InstallError {
    constructor() {
        super(_('Cancelled'));
        this.name = 'InstallCancelled';
    }
}

/**
 * @param {string} spec - "owner/repo", "owner/repo@tag" or
 *   "github:owner/repo[@tag]"
 * @returns {{repo: string, tag: string|null}}
 */
export function parseGitHubSpec(spec) {
    let s = String(spec ?? '').trim().replace(/^github:/, '')
        .replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
    let tag = null;
    const at = s.indexOf('@');
    if (at >= 0) {
        tag = s.slice(at + 1);
        s = s.slice(0, at);
        if (!tag || /[\s\x00-\x1f]/.test(tag) || tag.length > 200)
            throw new InstallError(`"${tag}" isn't a valid release tag`);
    }
    if (!isValidRepo(s))
        throw new InstallError(`"${s}" isn't a GitHub repository (owner/repo)`);
    return {repo: s, tag};
}

/**
 * @param {string|null} hex
 * @returns {string|null} a lowercase SHA-256, or null
 */
export function normalizeSha256(hex) {
    if (hex === null || hex === undefined || hex === '')
        return null;
    const h = String(hex).trim().toLowerCase().replace(/^sha256:/, '');
    if (!/^[0-9a-f]{64}$/.test(h))
        throw new InstallError(`"${hex}" isn't a SHA-256 (64 hex digits)`);
    return h;
}

/**
 * @param {Gio.File} file
 * @param {Gio.Cancellable} [cancellable]
 * @returns {Promise<string>} its SHA-256; a package that is too large fails
 *   before all of it is read
 */
export async function hashFile(file, cancellable = null) {
    const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
    let size = 0;
    const stream = await file.read_async(GLib.PRIORITY_DEFAULT, cancellable);
    try {
        for (;;) {
            // eslint-disable-next-line no-await-in-loop
            const bytes = await stream.read_bytes_async(CHUNK, GLib.PRIORITY_DEFAULT, cancellable);
            if (bytes.get_size() === 0)
                break;
            size += bytes.get_size();
            if (size > MAX_ARCHIVE_BYTES)
                throw new InstallError(`The archive is larger than ${MAX_ARCHIVE_BYTES / 1048576} MiB`);
            checksum.update(bytes.toArray());
        }
    } finally {
        await stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }
    return checksum.get_string();
}

// A fresh job folder in staging/.
function newJob() {
    ensureDir(paths.staging);
    const name = `job-${GLib.uuid_string_random().slice(0, 13)}`;
    const dir = paths.staging.get_child(name);
    dir.make_directory(null);
    return dir;
}

/** Deletes leftover jobs (a crash in the middle of an install). */
export function cleanStaging() {
    try {
        deleteRecursive(paths.staging);
    } catch {}
}

/**
 * Checks an unpacked tree: regular files and folders only, within the caps.
 *
 * @param {Gio.File} dir
 */
export function audit(dir) {
    const totals = {files: 0, bytes: 0};
    const walk = folder => {
        for (const info of listChildren(folder)) {
            const name = info.get_name();
            const child = folder.get_child(name);
            const real = queryInfo(child);
            if (!real || real.get_is_symlink() || info.get_is_symlink())
                throw new InstallError(`The archive contains a link (${name}): refused`);
            const type = real.get_file_type();
            if (type === Gio.FileType.DIRECTORY) {
                walk(child);
            } else if (type === Gio.FileType.REGULAR) {
                totals.files++;
                totals.bytes += real.get_size();
            } else {
                throw new InstallError(`The archive contains a special file (${name}): refused`);
            }
            if (totals.files > MAX_FILES)
                throw new InstallError(`The archive has more than ${MAX_FILES} files`);
            if (totals.bytes > MAX_UNPACKED_BYTES)
                throw new InstallError(`The archive unpacks to more than ${MAX_UNPACKED_BYTES / 1048576} MiB`);
        }
    };
    walk(dir);
    return totals;
}

/**
 * Reads a ZIP's central directory and refuses what it shouldn't unpack:
 * too many entries or bytes, links, absolute or ".." paths, ZIP64.
 *
 * @param {Uint8Array} bytes - the whole archive
 * @returns {{entries: number, bytes: number}}
 */
export function inspectZip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const len = bytes.byteLength;
    let eocd = -1;
    for (let i = len - 22; i >= Math.max(0, len - 22 - 65535); i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0)
        throw new InstallError('This isn\'t a ZIP file');
    const count = view.getUint16(eocd + 10, true);
    const cdSize = view.getUint32(eocd + 12, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff)
        throw new InstallError('ZIP64 archives aren\'t supported');
    if (count > MAX_FILES)
        throw new InstallError(`The archive has more than ${MAX_FILES} files`);
    if (cdOffset + cdSize > len)
        throw new InstallError('The archive is damaged');
    const decoder = new TextDecoder();
    let total = 0;
    let pos = cdOffset;
    for (let n = 0; n < count; n++) {
        if (pos + 46 > len || view.getUint32(pos, true) !== 0x02014b50)
            throw new InstallError('The archive is damaged');
        const madeBy = view.getUint16(pos + 4, true) >> 8;
        const flags = view.getUint16(pos + 8, true);
        const size = view.getUint32(pos + 24, true);
        const nameLen = view.getUint16(pos + 28, true);
        const extraLen = view.getUint16(pos + 30, true);
        const commentLen = view.getUint16(pos + 32, true);
        const external = view.getUint32(pos + 38, true);
        const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
        pos += 46 + nameLen + extraLen + commentLen;
        if (flags & 1)
            throw new InstallError('Encrypted archives aren\'t supported');
        if (size === 0xffffffff)
            throw new InstallError('ZIP64 archives aren\'t supported');
        const parts = name.replace(/\\/g, '/').split('/');
        if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || parts.includes('..'))
            throw new InstallError(`The archive has an unsafe path (${name}): refused`);
        // Unix mode in the upper bits (made on Unix): no links or devices.
        const mode = external >>> 16;
        if (madeBy === 3 && mode) {
            const type = mode & 0o170000;
            if (type === 0o120000)
                throw new InstallError(`The archive contains a link (${name}): refused`);
            if (type && type !== 0o100000 && type !== 0o040000)
                throw new InstallError(`The archive contains a special file (${name}): refused`);
        }
        total += size;
        if (total > MAX_UNPACKED_BYTES)
            throw new InstallError(`The archive unpacks to more than ${MAX_UNPACKED_BYTES / 1048576} MiB`);
    }
    return {entries: count, bytes: total};
}

// Bytes in a folder so far (stops counting past the cap).
function folderBytes(dir) {
    let total = 0;
    const walk = folder => {
        for (const info of listChildren(folder)) {
            if (total > MAX_UNPACKED_BYTES)
                return;
            if (info.get_file_type() === Gio.FileType.DIRECTORY && !info.get_is_symlink())
                walk(folder.get_child(info.get_name()));
            else
                total += info.get_size();
        }
    };
    try {
        walk(dir);
    } catch {}
    return total;
}

/**
 * Unpacks a ZIP into dest (an empty folder).
 *
 * @param {Gio.File} zip
 * @param {Gio.File} dest
 */
async function extract(zip, dest) {
    const Autoar = await autoar();
    const info = zip.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);
    if (info.get_size() > MAX_ARCHIVE_BYTES)
        throw new InstallError(`The archive is larger than ${MAX_ARCHIVE_BYTES / 1048576} MiB`);
    const [, contents] = zip.load_contents(null);
    inspectZip(contents);

    const extractor = Autoar.Extractor.new(zip, dest);
    extractor.set_output_is_dest(true);
    const cancellable = new Gio.Cancellable();
    let refused = null;
    const refuse = message => {
        refused ??= new InstallError(message);
        cancellable.cancel();
    };
    // Its progress signal carries guint64s GJS warns about (unknown sizes
    // read as G_MAXUINT64): what's written is measured instead, in case
    // the central directory understated it.
    const watchdog = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
        if (folderBytes(dest) > MAX_UNPACKED_BYTES)
            refuse(`The archive unpacks to more than ${MAX_UNPACKED_BYTES / 1048576} MiB`);
        return GLib.SOURCE_CONTINUE;
    });
    try {
        await new Promise((resolve, reject) => {
            extractor.connect('scanned', (_e, nFiles) => {
                if (nFiles > MAX_FILES)
                    refuse(`The archive has more than ${MAX_FILES} files`);
            });
            extractor.connect('request-passphrase', () => {
                refuse('Encrypted archives aren\'t supported');
                return '';
            });
            extractor.connect('completed', () => resolve());
            extractor.connect('cancelled', () => reject(refused ?? new InstallError('Cancelled')));
            extractor.connect('error', (_e, error) =>
                reject(refused ?? new InstallError(`Can't unpack the archive: ${error.message}`)));
            extractor.start_async(cancellable);
        });
    } finally {
        GLib.source_remove(watchdog);
    }
    if (refused)
        throw refused;
}

/**
 * Unpacks and checks an archive. The extension stays in staging/ (emptied
 * when the shell starts), where nothing loads it, until placeArchive(): the
 * user may still say no, or log out with the question open.
 *
 * @param {Gio.File} zip
 * @param {object} [params]
 * @param {string} [params.expectedId] - an update: the id it must have
 * @param {string} [params.sha256] - its SHA-256, if known
 * @returns {Promise<{manifest: object, dirName: string, sha256: string, staged: Gio.File}>}
 *   for placeArchive() or discardArchive()
 */
export async function unpackArchive(zip, {expectedId = null, sha256 = null} = {}) {
    sha256 ??= await hashFile(zip);
    const job = newJob();
    try {
        const out = job.get_child('unpacked');
        out.make_directory(null);
        await extract(zip, out);
        audit(out);
        const root = findRoot(out);
        let manifest;
        try {
            manifest = loadManifest(root);
        } catch (e) {
            throw new InstallError(e.message);
        }
        if (expectedId && manifest.id !== expectedId)
            throw new InstallError(`The archive holds ${manifest.id}, not ${expectedId}`);
        const dirName = `${manifest.version}-${sha256.slice(0, 8)}`.replace(/[^A-Za-z0-9._+-]/g, '_');
        makeWritable(root);
        const staged = paths.staging.get_child(`ready-${GLib.uuid_string_random()}`);
        root.move(staged, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
        return {manifest, dirName, sha256, staged};
    } finally {
        try {
            deleteRecursive(job);
        } catch {}
    }
}

// Archives may hold read-only folders, which can't be moved or deleted.
function makeWritable(dir) {
    dir.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    for (const info of listChildren(dir)) {
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            makeWritable(dir.get_child(info.get_name()));
    }
}

/**
 * Moves an unpacked extension into its own revision folder
 * (extensions/<id>/<version>-<sha8>/), replacing the same revision (its
 * files may be damaged).
 *
 * @param {object} unpacked - what unpackArchive() returned
 * @returns {Gio.File} the revision folder
 */
export function placeArchive({manifest, dirName, staged}) {
    const parent = paths.extensions.get_child(manifest.id);
    ensureDir(parent);
    const target = parent.get_child(dirName);
    let old = null;
    if (target.query_exists(null)) {
        makeWritable(target);
        old = paths.staging.get_child(`old-${GLib.uuid_string_random()}`);
        target.move(old, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
    }
    staged.move(target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
    if (old) {
        try {
            deleteRecursive(old);
        } catch {}
    }
    return target;
}

/** @param {object} unpacked - what unpackArchive() returned: not wanted */
export function discardArchive({staged}) {
    try {
        deleteRecursive(staged);
    } catch {}
}

// --- GitHub Releases ---

/**
 * @param {object} release - a GitHub release
 * @returns {object|null} its .turtle-ext asset
 */
export function pickAsset(release) {
    return (release?.assets ?? []).find(a =>
        typeof a?.name === 'string' && typeof a.browser_download_url === 'string' &&
        a.name.endsWith(PACKAGE_SUFFIX)) ?? null;
}

export class RateLimitError extends InstallError {
    constructor(until) {
        const when = GLib.DateTime.new_from_unix_local(Math.ceil(until / 1000)).format('%H:%M');
        super(`GitHub's rate limit was reached; try again after ${when}`);
        this.until = until;
    }
}

export class GitHubClient {
    /**
     * @param {object} params
     * @param {string} params.apiBase - 'https://api.github.com' (tests: a
     *   local server)
     */
    constructor({apiBase}) {
        this._apiBase = apiBase.replace(/\/$/, '');
        this._local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(this._apiBase);
        if (!this._apiBase.startsWith('https://') && !this._local)
            throw new InstallError(`The GitHub API must be https (${apiBase})`);
        this._session = new Soup.Session({
            user_agent: `TurtleShell/${Config.PACKAGE_VERSION}`,
            timeout: 30,
        });
        this.rateLimitedUntil = 0;
    }

    _checkUrl(url) {
        if (url.startsWith('https://'))
            return;
        if (this._local && url.startsWith(`${this._apiBase}/`))
            return;
        throw new InstallError(`Refusing to download from ${url}`);
    }

    _checkRateLimit() {
        if (this.rateLimitedUntil > Date.now())
            throw new RateLimitError(this.rateLimitedUntil);
    }

    // Records GitHub's rate limit from a response.
    _noteRateLimit(message) {
        const headers = message.get_response_headers();
        const status = message.get_status();
        const remaining = headers.get_one('x-ratelimit-remaining');
        const reset = parseInt(headers.get_one('x-ratelimit-reset') ?? '', 10);
        const retryAfter = parseInt(headers.get_one('retry-after') ?? '', 10);
        if (status === 403 || status === 429) {
            let until = 0;
            if (Number.isFinite(retryAfter))
                until = Date.now() + retryAfter * 1000;
            else if (remaining === '0' && Number.isFinite(reset))
                until = reset * 1000;
            else if (status === 429)
                until = Date.now() + 60 * 1000;
            if (until) {
                this.rateLimitedUntil = until;
                throw new RateLimitError(until);
            }
        } else if (remaining === '0' && Number.isFinite(reset)) {
            this.rateLimitedUntil = reset * 1000;
        }
    }

    /**
     * Looks up a release (latest, or by tag).
     *
     * @param {string} repo - owner/repo
     * @param {string|null} tag
     * @param {object} cache - {[url]: {etag, release}} (updated)
     * @param {Gio.Cancellable} [cancellable]
     * @returns {Promise<object>} the release
     */
    async getRelease(repo, tag, cache, cancellable = null) {
        if (!isValidRepo(repo))
            throw new InstallError(`"${repo}" isn't a GitHub repository (owner/repo)`);
        this._checkRateLimit();
        const url = tag
            ? `${this._apiBase}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
            : `${this._apiBase}/repos/${repo}/releases/latest`;
        const message = Soup.Message.new('GET', url);
        const headers = message.get_request_headers();
        headers.append('Accept', 'application/vnd.github+json');
        headers.append('X-GitHub-Api-Version', '2022-11-28');
        const cached = cache?.[url];
        if (cached?.etag && cached.release)
            headers.append('If-None-Match', cached.etag);
        let bytes;
        try {
            bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
        } catch (e) {
            throw new InstallError(`Can't reach GitHub: ${e.message}`);
        }
        this._noteRateLimit(message);
        const status = message.get_status();
        if (status === Soup.Status.NOT_MODIFIED && cached?.release)
            return cached.release;
        if (status === Soup.Status.NOT_FOUND) {
            throw new InstallError(tag
                ? `${repo} has no release ${tag}`
                : `${repo} has no releases (or isn't public)`);
        }
        if (status !== Soup.Status.OK)
            throw new InstallError(`GitHub answered ${status} ${message.get_reason_phrase() ?? ''}`.trim());
        let release;
        try {
            release = JSON.parse(new TextDecoder().decode(bytes.toArray()));
        } catch {
            throw new InstallError('GitHub sent a release that isn\'t JSON');
        }
        if (!release || typeof release.tag_name !== 'string')
            throw new InstallError('GitHub sent an unexpected release');
        const etag = message.get_response_headers().get_one('etag');
        if (cache) {
            // Only the fields Turtle uses.
            cache[url] = {
                etag,
                release: {
                    tag_name: release.tag_name,
                    name: release.name ?? null,
                    published_at: release.published_at ?? null,
                    assets: (release.assets ?? []).map(a => ({
                        name: a.name,
                        size: a.size,
                        digest: a.digest ?? null,
                        browser_download_url: a.browser_download_url,
                    })),
                },
            };
        }
        return release;
    }

    /**
     * Lists a repository's published releases, newest first (to find the
     * newest one this shell can run when the latest needs a newer API).
     *
     * @param {string} repo - owner/repo
     * @param {Gio.Cancellable} [cancellable]
     * @returns {Promise<object[]>} the releases (no drafts or pre-releases)
     */
    async listReleases(repo, cancellable = null) {
        if (!isValidRepo(repo))
            throw new InstallError(`"${repo}" isn't a GitHub repository (owner/repo)`);
        this._checkRateLimit();
        const message = Soup.Message.new('GET',
            `${this._apiBase}/repos/${repo}/releases?per_page=${RELEASES_PAGE}`);
        const headers = message.get_request_headers();
        headers.append('Accept', 'application/vnd.github+json');
        headers.append('X-GitHub-Api-Version', '2022-11-28');
        let bytes;
        try {
            bytes = await this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable);
        } catch (e) {
            throw new InstallError(`Can't reach GitHub: ${e.message}`);
        }
        this._noteRateLimit(message);
        const status = message.get_status();
        if (status !== Soup.Status.OK)
            throw new InstallError(`GitHub answered ${status} ${message.get_reason_phrase() ?? ''}`.trim());
        let list;
        try {
            list = JSON.parse(new TextDecoder().decode(bytes.toArray()));
        } catch {
            throw new InstallError('GitHub sent releases that aren\'t JSON');
        }
        if (!Array.isArray(list))
            throw new InstallError('GitHub sent unexpected releases');
        return list.filter(r => r && typeof r.tag_name === 'string' && !r.draft && !r.prerelease);
    }

    /**
     * Downloads an asset to a file, hashing it.
     *
     * @param {object} asset
     * @param {Gio.File} dest
     * @param {object} [params]
     * @param {string} [params.sha256] - required SHA-256 (else GitHub's
     *   digest, when it has one)
     * @param {Gio.Cancellable} [params.cancellable]
     * @returns {Promise<string>} its SHA-256
     */
    async download(asset, dest, {sha256 = null, cancellable = null} = {}) {
        const url = asset.browser_download_url;
        this._checkUrl(url);
        if (asset.size > MAX_ARCHIVE_BYTES)
            throw new InstallError(`${asset.name} is larger than ${MAX_ARCHIVE_BYTES / 1048576} MiB`);
        const message = Soup.Message.new('GET', url);
        if (!message)
            throw new InstallError(`Bad download URL ${url}`);
        message.get_request_headers().append('Accept', 'application/octet-stream');
        let input;
        try {
            input = await this._session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable);
        } catch (e) {
            throw new InstallError(`Can't download ${asset.name}: ${e.message}`);
        }
        const status = message.get_status();
        if (status !== Soup.Status.OK) {
            await input.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
            this._noteRateLimit(message);
            throw new InstallError(`Downloading ${asset.name} failed: ${status}`);
        }
        // After redirects: still https (or the local test server).
        const finalUri = message.get_uri()?.to_string() ?? url;
        this._checkUrl(finalUri);

        const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
        const output = await dest.replace_async(null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            GLib.PRIORITY_DEFAULT, cancellable);
        let total = 0;
        try {
            for (;;) {
                // eslint-disable-next-line no-await-in-loop
                const bytes = await input.read_bytes_async(CHUNK, GLib.PRIORITY_DEFAULT, cancellable);
                const size = bytes.get_size();
                if (size === 0)
                    break;
                total += size;
                if (total > MAX_ARCHIVE_BYTES)
                    throw new InstallError(`${asset.name} is larger than ${MAX_ARCHIVE_BYTES / 1048576} MiB`);
                checksum.update(bytes.toArray());
                // eslint-disable-next-line no-await-in-loop
                await output.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, cancellable);
            }
        } finally {
            await output.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
            await input.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
        const actual = checksum.get_string();
        const expected = sha256 ?? (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')
            ? asset.digest.slice(7).toLowerCase() : null);
        if (expected && expected !== actual) {
            throw new InstallError(`${asset.name}'s SHA-256 is ${actual}, expected ${expected}: refused`);
        }
        return actual;
    }

    /**
     * Downloads a release's extension ZIP into a staging job.
     *
     * @param {object} release
     * @param {object} [params]
     * @param {string} [params.sha256]
     * @returns {Promise<{zip: Gio.File, job: Gio.File, asset: object, sha256: string}>}
     */
    async fetchReleaseZip(release, {sha256 = null, cancellable = null} = {}) {
        const asset = pickAsset(release);
        if (!asset) {
            throw new InstallError(`Release ${release.tag_name} has no ${PACKAGE_SUFFIX} asset ` +
                `(attach a <name>${PACKAGE_SUFFIX} to the release)`);
        }
        const job = newJob();
        const zip = job.get_child(`download${PACKAGE_SUFFIX}`);
        try {
            const actual = await this.download(asset, zip, {sha256, cancellable});
            return {zip, job, asset, sha256: actual};
        } catch (e) {
            try {
                deleteRecursive(job);
            } catch {}
            throw e;
        }
    }

    destroy() {
        this._session.abort();
    }
}

export {ManifestError};
