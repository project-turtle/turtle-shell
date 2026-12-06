// turtle-shell: what the chrome of a monitor (the top bar's look,
// panelLook.js; the dock, dock.js) follows 1:1: the monitor's workspace
// switch (its animation or 3-finger swipe, virtualWorkspaces.js) and the
// overview's progress (its state adjustment, animated or following the
// gesture).
//
// A chrome state that depends on a workspace's windows (the bar's black
// backdrop, the bar sliding away for a fullscreen window, the dock dodging
// windows) is a value per workspace, 0 or 1. blend() mixes the values of
// the two workspaces a switch passes between by how far it got, and the
// overview fades the desktop states out by overviewProgress(). While either
// moves (driven()), the chrome sets its state directly on every step,
// without easing; at rest it eases changes that come from anywhere else (a
// window maximized, the dock revealed).
//
// Users listen to the 'progress' signal of Main.virtualWorkspaces and to
// the overview's state adjustment ('notify::value') and recompute in the
// handler, so they move in the same frame.

import * as Main from '../main.js';

// How far the overview is open, 0..1 (its state adjustment also goes below
// 0 for the Spotlight swipe).
export function overviewProgress() {
    if (!Main.overview.visible)
        return 0;
    const value = Main.overview._overview?.controls._stateAdjustment.value ?? 1;
    return Math.clamp(value, 0, 1);
}

// The overview's state adjustment, for 'notify::value'.
export function overviewAdjustment() {
    return Main.overview._overview?.controls._stateAdjustment ?? null;
}

// Whether the monitor's chrome follows a progress now (a switch or swipe on
// it, or the overview open or moving) rather than resting.
export function driven(monitor) {
    return Main.overview.visible ||
        !!Main.virtualWorkspaces?.isSwitching(monitor);
}

// valueOf(ws) for the workspace the monitor shows, or, while a switch or
// swipe runs on it, mixed between the two workspaces it is between.
export function blend(monitor, valueOf) {
    const vws = Main.virtualWorkspaces;
    if (!vws)
        return valueOf(0);
    const progress = vws.getProgress(monitor);
    const from = Math.floor(progress);
    const start = valueOf(from);
    if (progress === from)
        return start;
    return start + (valueOf(from + 1) - start) * (progress - from);
}

// Whether the window is there when the monitor shows its workspace ws
// (windows of other monitors stay; callers filter them out as needed).
// Without per-monitor workspaces: whether it is on the active workspace.
export function isWindowOn(window, monitor, ws) {
    const vws = Main.virtualWorkspaces;
    if (!vws)
        return window.located_on_workspace(global.workspace_manager.get_active_workspace());
    return vws.isWindowOnWorkspace(window, monitor, ws);
}

// Whether the monitor shows a fullscreen window on its workspace ws. For
// the workspace it shows, mutter's own answer; for another, the same rule
// (check_fullscreen_func() in display.c): the topmost fullscreen window,
// unless a maximized window is above it.
export function fullscreenOn(monitor, ws) {
    const vws = Main.virtualWorkspaces;
    if (!vws || ws === vws.getActive(monitor))
        return !!Main.layoutManager.monitors[monitor]?.inFullscreen;
    const windows = global.display.list_all_windows().filter(window =>
        !window.is_override_redirect() && window.get_monitor() === monitor &&
        window.showing_on_its_workspace() && isWindowOn(window, monitor, ws));
    for (const window of global.display.sort_windows_by_stacking(windows).reverse()) {
        if (window.is_fullscreen())
            return true;
        if (window.maximized_horizontally && window.maximized_vertically)
            return false;
    }
    return false;
}
