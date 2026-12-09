// turtle-shell: app popups above the shell's chrome (the dock, workspace
// pills, folder popups).
//
// Mutter puts X11 override-redirect windows (menus, tooltips) in
// global.top_window_group, which layout.js keeps above all chrome, but
// Wayland windows are never override-redirect: xdg_popups (GTK popovers,
// dropdowns, context menus, tooltips) are DROPDOWN_MENU windows in
// global.window_group, under all chrome. A dropdown that opens over the
// dock was drawn behind it. (The top bar is spared by its strut: mutter
// keeps popups inside the work area.)
//
// This moves those popups' actors into global.top_window_group as they
// appear, giving Wayland apps what X11 apps already get. Mutter stacks
// window actors wherever they are parented (sync_actor_stacking() in
// compositor.c), and the top window group follows the window group's
// visibility (hidden in the overview and on the lock screen, layout.js).
// The actor is destroyed with its window, so nothing moves back.

import Meta from 'gi://Meta';

const POPUP_TYPES = [
    Meta.WindowType.DROPDOWN_MENU,
    Meta.WindowType.POPUP_MENU,
    Meta.WindowType.COMBO,
    Meta.WindowType.MENU,
    Meta.WindowType.TOOLTIP,
];

export class PopupLayer {
    constructor() {
        global.display.connectObject('window-created',
            (_display, window) => this._raise(window), this);
        global.get_window_actors().forEach(a => this._raise(a.meta_window));
    }

    _raise(window) {
        if (window.is_override_redirect() ||
            !POPUP_TYPES.includes(window.get_window_type()))
            return;
        const actor = window.get_compositor_private();
        // Only from where mutter put it: never take one another module
        // holds (dockDrop.js, dockFolders.js).
        if (actor?.get_parent() !== global.window_group)
            return;
        global.window_group.remove_child(actor);
        global.top_window_group.add_child(actor);
    }

    destroy() {
        global.display.disconnectObject(this);
    }
}
