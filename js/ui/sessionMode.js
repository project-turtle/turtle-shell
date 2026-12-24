import GLib from 'gi://GLib';
import * as Signals from '../misc/signals.js';

import * as FileUtils from '../misc/fileUtils.js';

import {LoginDialog}  from '../gdm/loginDialog.js';
import {UnlockDialog} from '../ui/unlockDialog.js';

import * as Config from '../misc/config.js';

const DEFAULT_MODE = 'restrictive';

const USER_SESSION_COMPONENTS = [
    'polkitAgent', 'keyring',
    'autorunManager', 'automountManager',
];

if (Config.HAVE_NETWORKMANAGER)
    USER_SESSION_COMPONENTS.push('networkAgent');

// turtle-shell: the panel layout of the turtle session mode.
const TURTLE_PANEL_LAYOUT = {
    left: ['dateMenu'],
    center: ['workspaceIndicator'],
    right: ['screenRecording', 'screenSharing', 'dwellClick', 'a11y', 'keyboard', 'quickSettings'],
};

const _modes = {
    'restrictive': {
        parentMode: null,
        stylesheetName: 'gnome-shell.css',
        colorScheme: 'prefer-dark',
        themeResourceName: 'gnome-shell-theme.gresource',
        hasOverview: false,
        showCalendarEvents: false,
        showWelcomeDialog: false,
        allowSettings: false,
        allowScreencast: false,
        enabledExtensions: [],
        // turtle-shell: modes can opt out of the user's own extensions
        allowUserExtensions: true,
        // turtle-shell: independent workspaces per monitor (virtualWorkspaces.js)
        perMonitorWorkspaces: false,
        // turtle-shell: drop files from apps onto dock icons (dockDrop.js)
        dockFileDrop: false,
        // turtle-shell: folders pinned to the dock, with popups (dockFolders.js)
        dockFolders: false,
        // turtle-shell: Spotlight app search (js/ui/spotlight.js).
        spotlight: false,
        // turtle-shell: launchers, shortcuts that open apps
        // (js/ui/turtle/launchers.js).
        launchers: false,
        // turtle-shell: turn the screen off without locking
        // (js/ui/turtle/screenOff.js)
        screenOff: false,
        // turtle-shell: clock on the left, this monitor's workspaces in the
        // center, no Activities button (TURTLE_PANEL_LAYOUT).
        turtlePanel: false,
        // turtle-shell: app indicator / tray icons in the panel
        // (js/ui/turtle/appIndicators.js)
        appIndicators: false,
        // turtle-shell: blur behind the dock, overview, menus and popups
        // (js/ui/turtle/blur.js)
        blur: false,
        // turtle-shell: Controls in the top bar and quick settings
        // (js/ui/turtle/controls/)
        turtleControls: false,
        // turtle-shell: Bluetooth battery, earbud controls (with BudsLink)
        // and device names and icons (js/ui/turtle/bluetooth/)
        turtleBluetooth: false,
        // turtle-shell: shake the pointer to enlarge it
        // (js/ui/turtle/shakeToLocate.js)
        shakeToLocate: false,
        // turtle-shell: clicking a background window only brings it to the
        // front, per a setting (js/ui/turtle/backgroundClick.js)
        backgroundClick: false,
        // turtle-shell: picture-in-picture windows float above everything
        // (js/ui/turtle/pip.js)
        pip: false,
        // turtle-shell: quit the open apps before the session ends
        // (js/ui/turtle/quitApps.js)
        quitApps: false,
        // turtle-shell: tint GTK4/libadwaita apps with the wallpaper colors
        // (js/ui/turtle/appTint.js)
        appTint: false,
        // turtle-shell: the Tips app opens on the first login, and may open
        // Spotlight and Settings (js/ui/turtle/tips.js)
        tips: false,
        // turtle-shell: open the overview when the session starts (stock
        // behavior); otherwise the desktop zooms in (js/ui/layout.js)
        startupOverview: false,
        hasRunDialog: false,
        hasWorkspaces: false,
        hasWindows: false,
        hasNotifications: false,
        hasWmMenus: false,
        isLocked: false,
        isGreeter: false,
        isPrimary: false,
        unlockDialog: null,
        components: [],
        panel: {
            left: [],
            center: [],
            right: [],
        },
        panelStyle: null,
    },

    'gdm': {
        hasNotifications: true,
        isGreeter: true,
        isPrimary: true,
        unlockDialog: LoginDialog,
        components: Config.HAVE_NETWORKMANAGER
            ? ['networkAgent', 'polkitAgent']
            : ['polkitAgent'],
        panel: {
            left: [],
            center: ['dateMenu'],
            right: ['dwellClick', 'keyboard', 'quickSettings'],
        },
        panelStyle: 'login-screen',
    },

    'unlock-dialog': {
        isLocked: true,
        unlockDialog: undefined,
        components: Config.HAVE_NETWORKMANAGER
            ? ['networkAgent', 'polkitAgent']
            : ['polkitAgent'],
        panel: {
            left: [],
            center: [],
            right: ['dwellClick', 'a11y', 'keyboard', 'quickSettings'],
        },
        panelStyle: 'unlock-screen',
    },

    'user': {
        hasOverview: true,
        startupOverview: true,
        showCalendarEvents: true,
        showWelcomeDialog: true,
        allowSettings: true,
        allowScreencast: true,
        hasRunDialog: true,
        hasWorkspaces: true,
        hasWindows: true,
        hasWmMenus: true,
        hasNotifications: true,
        isLocked: false,
        isPrimary: true,
        unlockDialog: UnlockDialog,
        components: USER_SESSION_COMPONENTS,
        panel: {
            left: ['activities'],
            center: ['dateMenu'],
            right: ['screenRecording', 'screenSharing', 'dwellClick', 'a11y', 'keyboard', 'quickSettings'],
        },
    },
};

function _loadMode(file, info) {
    const name = info.get_name();
    const suffix = name.indexOf('.json');
    const modeName = suffix === -1 ? name : name.slice(0, suffix);

    if (Object.prototype.hasOwnProperty.call(_modes, modeName))
        return;

    let fileContent, success_, newMode;
    try {
        [success_, fileContent] = file.load_contents(null);
        const decoder = new TextDecoder();
        newMode = JSON.parse(decoder.decode(fileContent));
    } catch {
        return;
    }

    _modes[modeName] = {};
    const  excludedProps = ['unlockDialog'];
    for (const prop in _modes[DEFAULT_MODE]) {
        if (newMode[prop] !== undefined &&
            !excludedProps.includes(prop))
            _modes[modeName][prop] = newMode[prop];
    }
    _modes[modeName]['isPrimary'] = true;
}

/**
 * Loads external session modes from the system data directories.
 */
function _loadModes() {
    for (const {file, info} of FileUtils.collectFromDatadirs('modes', false))
        _loadMode(file, info);
}

export function listModes() {
    _loadModes();
    const loop = new GLib.MainLoop(null, false);
    const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        const names = Object.getOwnPropertyNames(_modes);
        for (let i = 0; i < names.length; i++) {
            if (_modes[names[i]].isPrimary)
                print(names[i]);
        }
        loop.quit();
    });
    GLib.Source.set_name_by_id(id, '[gnome-shell] listModes');
    loop.run();
}

export class SessionMode extends Signals.EventEmitter {
    constructor() {
        super();

        _loadModes();
        const isPrimary = _modes[global.session_mode] &&
                         _modes[global.session_mode].isPrimary;
        const mode = isPrimary ? global.session_mode : 'user';
        this._modeStack = [mode];
        this._sync();
    }

    pushMode(mode) {
        console.debug(`sessionMode: Pushing mode ${mode}`);
        this._modeStack.push(mode);
        this._sync();
    }

    popMode(mode) {
        if (this.currentMode !== mode || this._modeStack.length === 1)
            throw new Error('Invalid SessionMode.popMode');

        console.debug(`sessionMode: Popping mode ${mode}`);
        this._modeStack.pop();
        this._sync();
    }

    switchMode(to) {
        if (this.currentMode === to)
            return;
        this._modeStack[this._modeStack.length - 1] = to;
        this._sync();
    }

    get currentMode() {
        return this._modeStack[this._modeStack.length - 1];
    }

    _sync() {
        const current = _modes[this.currentMode];
        const parent = current.parentMode
            ? {..._modes[DEFAULT_MODE], ..._modes[current.parentMode]}
            : {..._modes[DEFAULT_MODE]};

        const params = {...parent, ...current};

        // A simplified version of Lang.copyProperties, handles
        // undefined as a special case for "no change / inherit from previous mode"
        for (const prop in params) {
            if (params[prop] !== undefined)
                this[prop] = params[prop];
        }

        // turtle-shell: TURTLE_PANEL=1 turns the layout on in other modes
        // (tests). Only for modes with an overview, not the lock screen.
        this.usesTurtlePanel = this.hasOverview &&
            (this.turtlePanel || GLib.getenv('TURTLE_PANEL') === '1');
        if (this.usesTurtlePanel)
            this.panel = TURTLE_PANEL_LAYOUT;

        this.emit('updated');
    }
}
