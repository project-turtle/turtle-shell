// turtle-shell: popup menus taller than the screen scroll
// (js/ui/turtle/popupScroll.js).
//
// A context menu (pointing up, from a point under the top bar), a menu
// from the bottom of the screen (pointing down, like the dock's) and a top
// bar menu, each with far more items than fit: each stays inside the work
// area, scrolls, and the keyboard brings the last item into view. A short
// menu is as before: no cap, nothing to scroll, and its box (the card) fills
// the menu's min-width.
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorRect, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('menu scroll test', {
    shotPrefix: 'mscroll',
});

const MANY = 60;

let keyboard;

async function press(keyval) {
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
    await Scripting.sleep(30);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    await settle(200);
}

function fill(menu, count) {
    const items = [];
    for (let i = 1; i <= count; i++) {
        const item = new PopupMenu.PopupMenuItem(`Item ${i}`);
        if (i === 1)
            item.setOrnament(PopupMenu.Ornament.DOT);
        menu.addMenuItem(item);
        items.push(item);
    }
    return items;
}

// A 1×1 point the menu points at, like the controls' context menus.
function anchorAt(x, y) {
    const anchor = new St.Widget({x, y, width: 1, height: 1, reactive: false});
    Main.uiGroup.add_child(anchor);
    return anchor;
}

function scrollOf(menu) {
    const view = menu.box.get_parent();
    return view instanceof St.ScrollView ? view : null;
}

function inside(inner, outer) {
    return inner.y >= outer.y - 1 && inner.y + inner.h <= outer.y + outer.h + 1;
}

// Opens a tall menu, checks it fits and scrolls, and that Up from the
// first item (wrapping to the last) scrolls the last one into view.
async function checkTall(name, menu, items, open) {
    const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    const area = {x: workArea.x, y: workArea.y, w: workArea.width, h: workArea.height};

    await open();
    await waitFor(() => menu.isOpen && menu.actor.visible, `the ${name} menu to open`);
    await settle(500);
    await screenshot(`${name}-open`);

    const view = scrollOf(menu);
    check(view !== null, `the ${name} menu's box is in a scroll view`);
    const menuRect = actorRect(menu.actor);
    console.log(`${name} menu: ${JSON.stringify(menuRect)} in ${JSON.stringify(area)}`);
    check(inside(menuRect, area), `the ${name} menu stays inside the work area`);
    check(inside(actorRect(menu.box), area), `the ${name} menu's box stays inside the work area`);

    const adj = view.vadjustment;
    check(adj.upper > adj.page_size + 100,
        `the ${name} menu has more to scroll (${adj.page_size} of ${adj.upper})`);
    check(adj.value === 0, `the ${name} menu opens at its top`);
    check(view.vscrollbar_visible, `the ${name} menu shows a scrollbar`);

    // The box itself stays the size of the view (its background and
    // corners don't scroll away).
    check(Math.abs(menu.box.height - view.height) < 1,
        `the ${name} menu's box is the size of its view`);

    items[0].active = true;
    items[0].grab_key_focus();
    await settle();
    await press(Clutter.KEY_Up);
    const last = items[items.length - 1];
    await waitFor(() => last.has_key_focus(), `the last item of the ${name} menu to be focused`);
    check(adj.value > 0, `the keyboard scrolled the ${name} menu (to ${adj.value})`);
    check(inside(actorRect(last), actorRect(view)),
        `the last item of the ${name} menu is in view`);
    await screenshot(`${name}-last`);

    // And Down from there wraps back to the first, at the top.
    await press(Clutter.KEY_Down);
    await waitFor(() => items[0].has_key_focus(), `the first item of the ${name} menu to be focused`);
    await settle(300);
    check(adj.value === 0, `the keyboard scrolled the ${name} menu back to its top (${adj.value})`);

    // Down moves on past what's in view.
    const below = items.findIndex(item => !inside(actorRect(item), actorRect(view)));
    check(below > 0, `the ${name} menu has items below the view`);
    for (let i = 0; i < below; i++)
        // eslint-disable-next-line no-await-in-loop
        await press(Clutter.KEY_Down);
    await waitFor(() => items[below].has_key_focus(),
        `item ${below + 1} of the ${name} menu (below the view) to be focused`);
    check(inside(actorRect(items[below]), actorRect(view)),
        `item ${below + 1} of the ${name} menu is scrolled into view`);

    menu.close({animate: false});
    await waitFor(() => !menu.isOpen, `the ${name} menu to close`);
    await settle();
}

export async function run() {
    if (!Main.layoutManager._startingUp) {
        await Scripting.sleep(0);
    } else {
        await new Promise(resolve => {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                resolve();
            });
        });
    }
    if (Main.overview.visible) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible, 'the overview to close');
    }

    const seat = global.stage.context.get_backend().get_default_seat();
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const monitor = Main.layoutManager.primaryMonitor;
    pointer.notify_absolute_motion(GLib.get_monotonic_time(),
        monitor.x + 40, monitor.y + monitor.height / 2);
    await settle(300);

    const cleanup = [];
    try {
        // A context menu: from a point just under the top bar, pointing up.
        const top = anchorAt(monitor.x + monitor.width / 2, Main.panel.height + 10);
        cleanup.push(top);
        const context = new PopupMenu.PopupMenu(top, 0.5, St.Side.TOP);
        Main.uiGroup.add_child(context.actor);
        context.actor.hide();
        const contextManager = new PopupMenu.PopupMenuManager(top);
        contextManager.addMenu(context);
        cleanup.push(context);
        const contextItems = fill(context, MANY);
        await checkTall('context', context, contextItems, () => context.open());

        // Reopened, it starts at the top again.
        context.open();
        await waitFor(() => context.isOpen, 'the context menu to open again');
        await settle(300);
        check(scrollOf(context).vadjustment.value === 0, 'a reopened menu starts at its top');
        context.close({animate: false});
        await settle();

        // From the bottom of the screen, pointing down (like the dock's).
        const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const bottom = anchorAt(monitor.x + monitor.width / 3,
            workArea.y + workArea.height - 20);
        cleanup.push(bottom);
        const dock = new PopupMenu.PopupMenu(bottom, 0.5, St.Side.BOTTOM);
        Main.uiGroup.add_child(dock.actor);
        dock.actor.hide();
        const dockManager = new PopupMenu.PopupMenuManager(bottom);
        dockManager.addMenu(dock);
        cleanup.push(dock);
        const dockItems = fill(dock, MANY);
        await checkTall('bottom', dock, dockItems, () => dock.open());

        // A top bar menu (which sets its own max-height).
        const button = new PanelMenu.Button(0.5, 'turtle-menu-scroll');
        button.add_child(new St.Label({text: 'Tall', y_align: Clutter.ActorAlign.CENTER}));
        Main.panel.addToStatusArea('turtle-menu-scroll', button, 0, 'right');
        cleanup.push(button);
        const panelItems = fill(button.menu, MANY);
        await settle();
        await checkTall('panel', button.menu, panelItems, () => button.menu.open());

        // A short menu: nothing changes.
        const short = new PopupMenu.PopupMenu(top, 0.5, St.Side.TOP);
        Main.uiGroup.add_child(short.actor);
        short.actor.hide();
        const shortManager = new PopupMenu.PopupMenuManager(top);
        shortManager.addMenu(short);
        cleanup.push(short);
        fill(short, 3);
        short.open();
        await waitFor(() => short.isOpen && short.actor.visible, 'the short menu to open');
        await settle(500);
        await screenshot('short-open');
        const view = scrollOf(short);
        check(!view.vscrollbar_visible, 'a short menu shows no scrollbar');
        const [, natural] = short.box.get_preferred_height(-1);
        check(Math.abs(short.box.height - natural) < 1, 'a short menu is its natural height');
        // Its box fills the BoxPointer, which keeps .popup-menu's min-width
        // (the items alone are far narrower).
        const bin = short._boxPointer.bin;
        const binWidth = bin.get_theme_node().get_content_box(bin.get_allocation_box()).get_width();
        const [, itemsWidth] = short.box.get_children()[0].get_preferred_width(-1);
        check(Math.abs(short.box.width - binWidth) < 1,
            `a short menu's box fills its BoxPointer (${short.box.width} of ${binWidth})`);
        check(short.box.width > itemsWidth + 20,
            `a short menu is wider than its items (${short.box.width}, items ${itemsWidth})`);
        short.close({animate: false});
        await settle();
    } finally {
        for (const thing of cleanup.reverse())
            thing.destroy();
        await settle();
    }
    console.log('menu scroll test: all checks passed');
}
