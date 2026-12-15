// turtle-shell: top bar menus switch on hover only when the pointer moves
// (PopupMenuManager._checkHoveredMenu() in js/ui/popupMenu.js).
//
// With a menu open, a button that appears in the bar (like the camera-in-use
// icon) shifts the other buttons under a still pointer. That must not open
// the menu of the button that slid under it: the switch would close the menu
// that showed the icon, the icon would go, the bar would shift back, in a
// loop. Moving within the button that slid in doesn't switch either; moving
// onto another button still does.
// Screenshots go to $TURTLE_SCREENSHOT_DIR.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import {actorCenter as center, createTestHelpers} from './turtleHelpers.js';

export var METRICS = {};

const {check, waitFor, settle, screenshot} = createTestHelpers('menu hover test', {
    shotPrefix: 'mhover',
});

let pointer;

async function move(x, y, delay = 50) {
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    await Scripting.sleep(delay);
}

// Glide in small steps, like a real pointer.
async function glide([fromX, fromY], [toX, toY], steps = 10) {
    for (let i = 1; i <= steps; i++) {
        // eslint-disable-next-line no-await-in-loop
        await move(fromX + (toX - fromX) * i / steps, fromY + (toY - fromY) * i / steps, 16);
    }
    await settle();
}

async function click([x, y]) {
    await move(x, y, 250);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
        Clutter.ButtonState.PRESSED);
    await Scripting.sleep(100);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
        Clutter.ButtonState.RELEASED);
    await settle(300);
}

// A button whose two halves are separate actors, so moving across it
// crosses between them.
function makeButton(name) {
    const button = new PanelMenu.Button(0.5, name);
    const box = new St.BoxLayout();
    for (const half of ['left', 'right']) {
        box.add_child(new St.Widget({
            name: `${name}-${half}`,
            width: 30,
            height: 20,
            reactive: true,
            style: 'background-color: #c0c0c0;',
        }));
    }
    button.add_child(box);
    button.menu.addMenuItem(new PopupMenu.PopupMenuItem(`${name} menu`));
    return button;
}

function menuUnder([x, y]) {
    let actor = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y);
    while (actor && !(actor instanceof PanelMenu.Button))
        actor = actor.get_parent();
    return actor?.menu ?? null;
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
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const monitor = Main.layoutManager.primaryMonitor;
    await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2, 300);

    const manager = Main.panel.menuManager;
    const a = makeButton('hoverA');
    const b = makeButton('hoverB');
    const c = makeButton('hoverC');
    Main.panel.addToStatusArea('turtle-hover-a', a, 0, 'right');
    Main.panel.addToStatusArea('turtle-hover-b', b, 1, 'right');
    Main.panel.addToStatusArea('turtle-hover-c', c, 2, 'right');
    // Stands in for the camera-in-use icon: showing it shifts a, b and c left.
    const shifter = new St.Widget({visible: false, style: 'background-color: #ff0000;'});
    Main.panel._rightBox.insert_child_at_index(shifter, 3);
    await settle();

    try {
        const [ax, ay] = center(a);
        const [bx] = center(b);
        shifter.set_size(bx - ax, a.height);

        await click([ax, ay]);
        await waitFor(() => a.menu.isOpen, 'a click to open the first menu');
        check(manager.activeMenu === a.menu, 'the clicked menu is the active one');
        await screenshot('open');

        // The bar shifts under the still pointer.
        shifter.show();
        await settle(400);
        check(menuUnder([ax, ay]) === b.menu,
            'after the shift, the second button is under the pointer');
        await screenshot('shifted');
        check(a.menu.isOpen && !b.menu.isOpen && manager.activeMenu === a.menu,
            'a button sliding under a still pointer does not switch menus');

        // Moving within the button that slid in crosses its two halves but
        // stays on it.
        const [bLeft, bRight] = b.get_first_child().get_children();
        await glide([ax, ay], center(bRight));
        await glide(center(bRight), center(bLeft));
        check(a.menu.isOpen && manager.activeMenu === a.menu,
            'moving within the button that slid in does not switch menus');

        // Moving onto another button still switches, as before.
        await glide(center(bLeft), center(c), 20);
        await waitFor(() => c.menu.isOpen, 'moving onto the third button to open its menu');
        check(manager.activeMenu === c.menu && !a.menu.isOpen,
            'moving onto another button switches menus');
        await screenshot('moved');

        // And the bar shifting back under the still pointer keeps it.
        const [cx, cy] = center(c);
        shifter.hide();
        await settle(400);
        check(menuUnder([cx, cy]) !== c.menu,
            'after the shift back, another button is under the pointer');
        check(c.menu.isOpen && manager.activeMenu === c.menu,
            'the bar shifting back does not switch menus');
        await screenshot('shifted-back');

        c.menu.close();
        await waitFor(() => !manager.activeMenu, 'the menu to close');
    } finally {
        manager.activeMenu?.close();
        shifter.destroy();
        a.destroy();
        b.destroy();
        c.destroy();
        await settle();
    }
    console.log('menu hover test: all checks passed');
}
