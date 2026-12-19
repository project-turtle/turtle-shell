// turtle-shell: popup menus taller than the screen scroll.
//
// Stock PopupMenus (context menus, the dock's app menus, Turtle controls'
// right-click menus, extensions' menus…) grow as tall as their items and run
// off the screen; only panel menus' submenus can scroll. Here a PopupMenu's
// box sits in a MenuScrollView inside its BoxPointer (wrap()), which asks
// for no more height than the room on its source's monitor. A menu that
// fits looks and sizes as before.
//
// The box keeps its style (background, border, rounded corners, padding)
// and stays the size of the view: St scrolls a box's children inside it,
// not the box. The room is the larger side of the source (above or below
// for menus that point up or down), so the BoxPointer can still flip a
// menu to the side it fits on; a menu pointing sideways gets the monitor's
// height. It's worked out when the BoxPointer asks for its size while
// placing itself, once the source has its place (a context menu's anchor
// is often moved right before it opens). Each opening starts at the top;
// moving through the items with the keyboard keeps the selected one in
// view, and Up and Down wrap around the whole menu, not just what's in view.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from '../main.js';

// As ensureActorVisibleInScrollView()'s.
const SCROLL_TIME = 100;

const MenuScrollView = GObject.registerClass(
class MenuScrollView extends St.ScrollView {
    _init(menu) {
        super._init({
            style_class: 'turtle-popup-menu-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            // No room kept for a scrollbar a menu that fits never shows.
            overlay_scrollbars: true,
            // The BoxPointer's bin only stretches a child that expands; the
            // box (the menu's card) fills the BoxPointer as it did before,
            // so .popup-menu's min-width still widens it.
            x_expand: true,
            y_expand: true,
            child: menu.box,
        });
        this._menu = menu;
    }

    vfunc_get_preferred_height(forWidth) {
        const [min, nat] = super.vfunc_get_preferred_height(forWidth);
        const room = this._room();
        if (room === null || nat <= room)
            return [min, nat];
        return [Math.min(min, room), Math.max(room, 0)];
    }

    // The height left for the view on the source's monitor, in stage
    // pixels, or null while that's not known.
    _room() {
        const boxPointer = this._menu._boxPointer;
        const source = this._menu.sourceActor;
        if (!source?.has_allocation() || !source.get_stage())
            return null;
        const monitorIndex = Main.layoutManager.findIndexForActor(source);
        const workArea = monitorIndex >= 0
            ? Main.layoutManager.getWorkAreaForMonitor(monitorIndex) : null;
        if (!workArea)
            return null;

        // The BoxPointer keeps -arrow-rise from the work area's edges, and
        // -boxpointer-gap from its source (boxpointer.js _reposition()).
        const node = boxPointer.get_theme_node();
        const edge = node.get_length('-arrow-rise');
        const gap = node.get_length('-boxpointer-gap');
        const extents = source.get_transformed_extents();
        const workTop = workArea.y;
        const workBottom = workArea.y + workArea.height;

        let room;
        switch (boxPointer.arrowSide) {
        case St.Side.TOP:
        case St.Side.BOTTOM:
            room = Math.max(
                workBottom - extents.get_bottom_right().y,
                extents.get_top_left().y - workTop) - gap - edge;
            break;
        default:
            room = workArea.height - 2 * edge;
        }
        return Math.floor(room - this._chrome(boxPointer));
    }

    // What the BoxPointer adds around the view (boxpointer.js
    // vfunc_get_preferred_height()): its margins, border and padding, the
    // arrow's border and rise, and its bin's border and padding.
    _chrome(boxPointer) {
        const node = boxPointer.get_theme_node();
        const bin = boxPointer.bin.get_theme_node();
        const box = n => n.get_vertical_padding() +
            n.get_border_width(St.Side.TOP) + n.get_border_width(St.Side.BOTTOM);
        return boxPointer.margin_top + boxPointer.margin_bottom +
            box(node) + box(bin) +
            2 * node.get_length('-arrow-border-width') +
            node.get_length('-arrow-rise');
    }

    // Before the BoxPointer opens: from the top, sized for where the
    // source is now.
    reset() {
        this.vadjustment.value = 0;
        this.queue_relayout();
    }
});

/**
 * Puts a menu's box in a scroll view, for its BoxPointer's bin.
 *
 * @param {PopupMenu.PopupMenu} menu - while its constructor runs
 * @returns {St.ScrollView}
 */
export function wrap(menu) {
    const scrollView = new MenuScrollView(menu);

    // Keyboard navigation keeps the selected item in view (not hovering:
    // that would scroll an item at the edge under the pointer).
    menu.connect('active-changed', (_menu, item) => {
        const type = Clutter.get_current_event()?.type();
        if (item && type === Clutter.EventType.KEY_PRESS && menu.box.contains(item.actor))
            ensureVisible(scrollView, menu.box, item.actor);
    });

    // St wraps arrow keys to the item nearest the far edge of what's in
    // view; in a menu that scrolls, Up from the first item goes to the last
    // and Down from the last to the first.
    // (Added before St's focus group action, which would handle it first.)
    const keys = new Clutter.KeyController();
    keys.connect('key-press', () => {
        const [, symbol] = keys.get_key();
        if (symbol !== Clutter.KEY_Up && symbol !== Clutter.KEY_Down)
            return Clutter.EVENT_PROPAGATE;
        const adjustment = scrollView.vadjustment;
        if (adjustment.upper <= adjustment.page_size)
            return Clutter.EVENT_PROPAGATE;
        const items = focusableItems(menu.box);
        const focus = global.stage.key_focus;
        const [from, to] = symbol === Clutter.KEY_Up
            ? [items[0], items.at(-1)] : [items.at(-1), items[0]];
        if (!from || focus !== from || from === to)
            return Clutter.EVENT_PROPAGATE;
        to.grab_key_focus();
        return Clutter.EVENT_STOP;
    });
    menu.actor.add_action(keys);

    return scrollView;
}

// Scrolls an item of the box into view, with the box's border and padding
// around it
// (ensureActorVisibleInScrollView() would leave the first item a few
// pixels scrolled away).
function ensureVisible(scrollView, box, actor) {
    const adjustment = scrollView.vadjustment;
    const {value, upper, page_size: pageSize} = adjustment;
    const node = box.get_theme_node();
    // (St clips the items to inside the border and padding.)
    const padTop = node.get_padding(St.Side.TOP) + node.get_border_width(St.Side.TOP);
    const padBottom = node.get_padding(St.Side.BOTTOM) + node.get_border_width(St.Side.BOTTOM);

    // Where the item is in the box, not scrolled.
    let {y1, y2} = actor.get_allocation_box();
    for (let parent = actor.get_parent(); parent !== box; parent = parent.get_parent()) {
        if (!parent)
            return;
        const {y1: top} = parent.get_allocation_box();
        y1 += top;
        y2 += top;
    }

    let target;
    if (y1 - padTop < value)
        target = Math.max(0, y1 - padTop);
    else if (y2 + padBottom > value + pageSize)
        target = Math.min(upper - pageSize, y2 + padBottom - pageSize);
    else
        return;
    adjustment.ease(target, {
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        duration: SCROLL_TIME,
    });
}

// The actors arrow keys move through, in order (the menu's items, and those
// of open submenus).
function focusableItems(actor, items = []) {
    for (const child of actor.get_children()) {
        if (!child.mapped)
            continue;
        if (child instanceof St.Widget && child.can_focus && child.reactive)
            items.push(child);
        else
            focusableItems(child, items);
    }
    return items;
}

/**
 * The menu's box: what a BoxPointer's bin shows, out of the scroll view.
 *
 * @param {Clutter.Actor|null} child - a BoxPointer's bin child
 * @returns {Clutter.Actor|null}
 */
export function contentOf(child) {
    return child instanceof MenuScrollView ? child.child : child;
}

/**
 * Before a menu from wrap() opens.
 *
 * @param {St.ScrollView} scrollView - from wrap()
 */
export function fit(scrollView) {
    scrollView.reset();
}
