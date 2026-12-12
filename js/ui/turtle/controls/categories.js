// turtle-shell: the sections of Edit Mode's Controls Palette.
//
// Turtle Shell's own controls and GNOME's are listed here by id. An
// extension's controls go in the section of its manifest's first category
// the shell knows (the categories of the extension site,
// turtleshell-exthub src/lib/manifest.ts); the rest go in Other.

export const CATEGORIES = [
    {id: 'connectivity', name: () => _('Connectivity')},
    {id: 'sound-display', name: () => _('Sound & Display')},
    {id: 'system', name: () => _('System & Hardware')},
    {id: 'utilities', name: () => _('Utilities')},
    {id: 'other', name: () => _('Other')},
];

const OTHER = 'other';

// In the order they're listed in their section.
const BY_ID = {
    'gnome.wifi': 'connectivity',
    'gnome.wired': 'connectivity',
    'gnome.bluetooth': 'connectivity',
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
    'turtle.version': 'system',

    'turtle.caffeine': 'utilities',
    'gnome.dnd': 'utilities',
    'gnome.screenshot': 'utilities',
    'turtle-tray': 'utilities',
};
const RANKS = new Map(Object.keys(BY_ID).map((id, i) => [id, i]));

// The extension site's categories.
const BY_SITE_CATEGORY = {
    'network': 'connectivity',
    'media': 'sound-display',
    'appearance': 'sound-display',
    'system': 'system',
    'productivity': 'utilities',
    'utilities': 'utilities',
};

/**
 * @param {string} id - a control's id (or the App Indicators box's)
 * @param {string[]} [extensionCategories] - its extension's categories
 * @returns {string} the id of its section in CATEGORIES
 */
export function categoryOf(id, extensionCategories = []) {
    if (BY_ID[id])
        return BY_ID[id];
    for (const category of extensionCategories) {
        if (BY_SITE_CATEGORY[category])
            return BY_SITE_CATEGORY[category];
    }
    return OTHER;
}

/**
 * @param {string} id - a control's id
 * @returns {number} where it goes in its section: the controls listed here
 *   in their order, then the others (extensions')
 */
export function rankOf(id) {
    return RANKS.get(id) ?? RANKS.size;
}
