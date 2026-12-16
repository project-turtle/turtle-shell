// turtle-shell: control categories: the sections of Edit Mode's Controls
// Palette, and the categories of the extension site (turtleshell-exthub
// src/lib/manifest.ts, the same ids: keep the two in step).
//
//  - Connectivity: networks, VPNs, Bluetooth, and the devices you connect
//    (phones, drives, printers).
//  - Sound & Display: volume, microphone, playback, brightness, night light,
//    style (themes, wallpapers), screen rotation.
//  - System & Hardware: the computer itself: battery and power, keyboard,
//    touchpad and mouse, accessibility, updates, system monitors, settings,
//    lock, power off.
//  - Utilities: tools and live info: timers, clipboard, screenshots, keeping
//    awake, Do Not Disturb, weather.
//  - Fun: just for fun: games, pets, jokes.
//  - Other: the rest, such as the shell's own bits.
//
// When more than one seems to fit:
//  - only showing readings: where what it measures is (CPU, temperatures:
//    System & Hardware; network speed: Connectivity);
//  - something you connect (and its battery): Connectivity; the computer's
//    own parts: System & Hardware;
//  - an online service (cloud sync, mail, chat): Utilities; Connectivity is
//    the connection itself;
//  - looks (themes, wallpapers, window effects): Sound & Display; Fun is
//    for what has no practical use;
//  - about the shell itself (app indicators, workspaces, its version):
//    Other.
//
// Turtle Shell's own controls and GNOME's are listed here. An extension's
// control is in the category it asks for (its spec's category), else its
// manifest's first one; else Other.

export const CATEGORIES = [
    {id: 'connectivity', name: () => _('Connectivity')},
    {id: 'sound-display', name: () => _('Sound & Display')},
    {id: 'system', name: () => _('System & Hardware')},
    {id: 'utilities', name: () => _('Utilities')},
    {id: 'fun', name: () => _('Fun')},
    {id: 'other', name: () => _('Other')},
];

const IDS = new Set(CATEGORIES.map(c => c.id));
const OTHER = 'other';

// Categories of earlier releases (until 2026-12): read as today's.
const OLD_IDS = {
    'network': 'connectivity',
    'media': 'sound-display',
    'appearance': 'sound-display',
    'productivity': 'utilities',
    'developer': 'utilities',
};

// In the order they're listed in their section.
const BY_ID = {
    'gnome.wifi': 'connectivity',
    'gnome.wired': 'connectivity',
    'gnome.bluetooth': 'connectivity',
    'turtle.bluetooth-devices': 'connectivity',
    'turtle.noise-control': 'connectivity',
    'gnome.modem': 'connectivity',
    'gnome.nm-bluetooth': 'connectivity',
    'gnome.vpn': 'connectivity',
    'gnome.airplane': 'connectivity',

    'gnome.volume-output': 'sound-display',
    'gnome.volume-input': 'sound-display',
    'gnome.brightness': 'sound-display',
    'gnome.night-light': 'sound-display',
    'gnome.dark-mode': 'sound-display',
    'gnome.auto-rotate': 'sound-display',

    'gnome.battery': 'system',
    'gnome.power-mode': 'system',
    'gnome.keyboard-backlight': 'system',
    'turtle.touchpad': 'system',
    'gnome.settings': 'system',
    'gnome.lock': 'system',
    'gnome.power': 'system',

    'turtle.caffeine': 'utilities',
    'gnome.dnd': 'utilities',
    'gnome.screenshot': 'utilities',

    'turtle-tray': 'other',
    'turtle.version': 'other',
};
const RANKS = new Map(Object.keys(BY_ID).map((id, i) => [id, i]));

/**
 * @param {string} id - a control's id (or the App Indicators box's)
 * @param {Array<string|null|undefined>} [asked] - the categories it asks
 *   for, most specific first (its spec's, then its extension's)
 * @returns {string} the id of its category in CATEGORIES
 */
export function categoryOf(id, asked = []) {
    if (BY_ID[id])
        return BY_ID[id];
    return asked.map(c => OLD_IDS[c] ?? c).find(c => IDS.has(c)) ?? OTHER;
}

/**
 * @param {string} id - a control's id
 * @returns {number} where it goes in its section: the controls listed here
 *   in their order, then the others (extensions')
 */
export function rankOf(id) {
    return RANKS.get(id) ?? RANKS.size;
}
