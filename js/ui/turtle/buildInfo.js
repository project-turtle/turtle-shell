// turtle-shell: reads Turtle Shell build metadata (version, git SHA, channel)
// from $PREFIX/BUILD-INFO, falling back to compile-time Config values.

import GLib from 'gi://GLib';

import * as Config from '../../misc/config.js';

const DECODER = new TextDecoder('utf-8');

/**
 * Parses a key=value BUILD-INFO file if present.
 *
 * @param {string} path
 * @returns {Record<string, string>}
 */
function readBuildInfoFile(path) {
    const out = {};
    if (!path)
        return out;
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes)
            return out;
        for (const rawLine of DECODER.decode(bytes).split('\n')) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#'))
                continue;
            const eq = line.indexOf('=');
            if (eq <= 0)
                continue;
            out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
        }
    } catch {
        // BUILD-INFO is absent in uninstalled/test builds; Config provides defaults.
    }
    return out;
}

function cleanValue(value) {
    if (!value || value === 'unknown')
        return '';
    return value;
}

/**
 * Extracts a short git SHA from either an explicit git_sha field or legacy
 * turtlectl source strings like "branch@c523af971#12345678".
 *
 * @param {Record<string, string>} fileInfo
 * @returns {string}
 */
function resolveGitSha(fileInfo) {
    const envSha = cleanValue(GLib.getenv('TURTLE_GIT_SHA'));
    if (envSha)
        return envSha.slice(0, 8);
    const fileSha = cleanValue(fileInfo.git_sha);
    if (fileSha)
        return fileSha.slice(0, 8);
    const source = fileInfo.source ?? '';
    const match = /@([0-9a-fA-F]{7,12})/.exec(source);
    if (match)
        return match[1].slice(0, 8);
    const configSha = cleanValue(Config.TURTLE_GIT_SHA);
    return configSha ? configSha.slice(0, 8) : '';
}

/**
 * @returns {{
 *   version: string,
 *   gitSha: string,
 *   channel: string,
 *   id: string,
 *   release: string,
 *   source: string,
 * }}
 */
export function getBuildInfo() {
    const path = GLib.getenv('TURTLE_BUILD_INFO') ||
        GLib.build_filenamev([Config.PREFIX, 'BUILD-INFO']);
    const fileInfo = readBuildInfoFile(path);

    const version = cleanValue(fileInfo.version) || Config.PACKAGE_VERSION;
    const gitSha = resolveGitSha(fileInfo);
    const rawChannel = cleanValue(GLib.getenv('TURTLE_CHANNEL')) ||
        cleanValue(fileInfo.channel) ||
        cleanValue(Config.TURTLE_CHANNEL) ||
        'manual';
    const channel = rawChannel.toLowerCase();

    return {
        version,
        gitSha,
        channel,
        id: cleanValue(fileInfo.id),
        release: cleanValue(fileInfo.release),
        source: cleanValue(fileInfo.source),
    };
}

/**
 * Compact label for the top bar control ("51.1 · c523af97").
 *
 * @param {ReturnType<typeof getBuildInfo>} info
 * @returns {string}
 */
export function formatShortVersion(info) {
    return info.gitSha ? `${info.version} · ${info.gitSha}` : info.version;
}

/**
 * Human-readable channel name.
 *
 * @param {string} channel
 * @returns {string}
 */
export function channelLabel(channel) {
    switch (channel) {
    case 'nightly':
        return _('Nightly');
    case 'release':
        return _('Release');
    default:
        return _('Manual');
    }
}

/**
 * Symbolic icon name for the build channel.
 *
 * @param {string} channel
 * @returns {string}
 */
export function channelIconName(channel) {
    switch (channel) {
    case 'nightly':
        return 'moon-symbolic';
    case 'release':
        return 'turtle-control-center-symbolic';
    default:
        return 'cat-symbolic';
    }
}

/**
 * Full single-line description suitable for clipboard / bug reports.
 *
 * @param {ReturnType<typeof getBuildInfo>} info
 * @returns {string}
 */
export function formatFullVersion(info) {
    const base = formatShortVersion(info);
    return `Turtle Shell ${base} (${info.channel})`;
}
