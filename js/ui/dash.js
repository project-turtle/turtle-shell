import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppDisplay from './appDisplay.js';
import * as AppFavorites from './appFavorites.js';
import * as DND from './dnd.js';
import * as IconGrid from './iconGrid.js';
import * as Main from './main.js';
import * as Overview from './overview.js';
import * as Blur from './turtle/blur.js';

export const DASH_ANIMATION_TIME = 200;
// turtle-shell: the dock's labels show right away (upstream: after 300 ms,
// fading in over 150 ms).
const DASH_ITEM_LABEL_SHOW_TIME = 0;
const DASH_ITEM_LABEL_HIDE_TIME = 100;
const DASH_ITEM_HOVER_TIMEOUT = 0;

export const DashIcon = GObject.registerClass(
class DashIcon extends AppDisplay.AppIcon {
    _init(app, dash = null) {
        this._dash = dash;
        super._init(app, {
            setSizeManually: true,
            showLabel: false,
            popupMenuSide: St.Side.BOTTOM,
        });
    }

    // turtle-shell: the dock draws the running dots and the focused app's
    // highlight itself (see setRunningStyle()).
    _updateRunningStyle() {
        super._updateRunningStyle();
        this._dash?._runningStyle?.(this);
    }

    // turtle-shell: the dock's own app menu (dash.appMenuClass).
    _createMenu() {
        const MenuClass = this._dash?.appMenuClass;
        const menu = MenuClass
            ? new MenuClass(this, this._popupMenuSide, {
                favoritesSection: true,
                showSingleWindows: true,
            })
            : super._createMenu();
        // An app that quits takes its icon away: its menu closes with it (or
        // an auto-hiding dock would wait for it to close forever).
        this.connect('destroy', () => menu.destroy());
        return menu;
    }

    // turtle-shell: the dock may handle clicks itself (see
    // setActivateHandler()).
    activate(button) {
        if (!this._dash?._activateHandler?.(this, button))
            super.activate(button);
    }

    // turtle-shell: the dock may drag something else out of the icon (see
    // setDragActorHandler()).
    getDragActor() {
        return this._dash?._dragActorHandler?.(this, () => super.getDragActor()) ??
            super.getDragActor();
    }

    // Disable scale-n-fade methods used during DND by parent
    scaleAndFade() {
    }

    undoScaleAndFade() {
    }

    handleDragOver() {
        return DND.DragMotionResult.CONTINUE;
    }

    acceptDrop() {
        return false;
    }
});

// A container like StBin, but taking the child's scale into account
// when requesting a size
export const DashItemContainer = GObject.registerClass(
class DashItemContainer extends St.Widget {
    _init() {
        super._init({
            style_class: 'dash-item-container',
            pivot_point: new Graphene.Point({x: .5, y: .5}),
            layout_manager: new Clutter.BinLayout(),
            scale_x: 0,
            scale_y: 0,
            opacity: 0,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._labelText = '';
        this.label = new St.Label({style_class: 'dash-label'});
        this.label.hide();
        Main.layoutManager.addChrome(this.label);
        this.label.connectObject('destroy', () => (this.label = null), this);

        this.child = null;
        this.animatingOut = false;

        this.connect('notify::scale-x', () => this.queue_relayout());
        this.connect('notify::scale-y', () => this.queue_relayout());

        this.connect('destroy', () => {
            if (this.child != null)
                this.child.destroy();
            this.label?.destroy();
        });
    }

    vfunc_get_preferred_height(forWidth) {
        const themeNode = this.get_theme_node();
        forWidth = themeNode.adjust_for_width(forWidth);
        const [minHeight, natHeight] = super.vfunc_get_preferred_height(forWidth);
        return themeNode.adjust_preferred_height(
            minHeight * this.scale_y,
            natHeight * this.scale_y);
    }

    vfunc_get_preferred_width(forHeight) {
        const themeNode = this.get_theme_node();
        forHeight = themeNode.adjust_for_height(forHeight);
        const [minWidth, natWidth] = super.vfunc_get_preferred_width(forHeight);
        return themeNode.adjust_preferred_width(
            minWidth * this.scale_x,
            natWidth * this.scale_x);
    }

    showLabel() {
        if (!this._labelText)
            return;

        // turtle-shell: blur behind the dock's labels (turtle/blur.js), from
        // the first time one shows (before it is measured: the blur's style
        // class sets its look). Tracking twice does nothing.
        Blur.track(this.label, Blur.Group.POPUPS);

        this.label.set_text(this._labelText);
        this.label.opacity = 0;
        this.label.show();

        const [stageX, stageY] = this.get_transformed_position();

        const itemWidth = this.allocation.get_width();

        const labelWidth = this.label.get_width();
        const xOffset = Math.floor((itemWidth - labelWidth) / 2);
        const x = Math.clamp(stageX + xOffset, 0, global.stage.width - labelWidth);

        const node = this.label.get_theme_node();
        const yOffset = node.get_length('-y-offset');

        // turtle-shell: above where the dock rests, if it is still sliding in
        const y = stageY - (Main.dock?.slideOffset(this) ?? 0) - this.label.height - yOffset;

        this.label.set_position(x, y);
        this.label.ease({
            opacity: 255,
            duration: DASH_ITEM_LABEL_SHOW_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    setLabelText(text) {
        this._labelText = text;
        this.child.accessible_name = text;
    }

    hideLabel() {
        this.label.ease({
            opacity: 0,
            duration: DASH_ITEM_LABEL_HIDE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.label.hide(),
        });
    }

    setChild(actor) {
        if (this.child === actor)
            return;

        this.destroy_all_children();

        this.child = actor;
        this.child.y_expand = true;
        this.add_child(this.child);
    }

    show(animate) {
        if (this.child == null)
            return;

        const time = animate ? DASH_ANIMATION_TIME : 0;
        this.ease({
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: time,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateOutAndDestroy() {
        this.label.hide();

        if (this.child == null) {
            this.destroy();
            return;
        }

        this.animatingOut = true;
        this.ease({
            scale_x: 0,
            scale_y: 0,
            opacity: 0,
            duration: DASH_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.destroy(),
        });
    }
});

export const ShowAppsIcon = GObject.registerClass(
class ShowAppsIcon extends DashItemContainer {
    _init() {
        super._init();

        this.toggleButton = new St.Button({
            style_class: 'show-apps',
            track_hover: true,
            can_focus: true,
            toggle_mode: true,
        });
        this._iconActor = null;
        this.icon = new IconGrid.BaseIcon(_('Show Apps'), {
            setSizeManually: true,
            showLabel: false,
            createIcon: this._createIcon.bind(this),
        });
        this.icon.y_align = Clutter.ActorAlign.CENTER;

        this.toggleButton.child = this.icon;
        this.toggleButton._delegate = this;

        this.setChild(this.toggleButton);
        this.setDragApp(null);
    }

    _createIcon(size) {
        this._iconActor = new St.Icon({
            icon_name: 'view-app-grid-symbolic',
            icon_size: size,
            style_class: 'show-apps-icon',
            track_hover: true,
        });
        return this._iconActor;
    }

    _canRemoveApp(app) {
        if (app == null)
            return false;

        if (!global.settings.is_writable('favorite-apps'))
            return false;

        const id = app.get_id();
        const isFavorite = AppFavorites.getAppFavorites().isFavorite(id);
        return isFavorite;
    }

    setDragApp(app) {
        const canRemove = this._canRemoveApp(app);

        this.toggleButton.set_hover(canRemove);
        if (this._iconActor)
            this._iconActor.set_hover(canRemove);

        if (canRemove)
            this.setLabelText(_('Unpin'));
        else
            this.setLabelText(_('Show Apps'));
    }

    handleDragOver(source, _actor, _x, _y, _time) {
        if (!this._canRemoveApp(Dash.getAppFromSource(source)))
            return DND.DragMotionResult.NO_DROP;

        return DND.DragMotionResult.MOVE_DROP;
    }

    acceptDrop(source, _actor, _x, _y, _time) {
        const app = Dash.getAppFromSource(source);
        if (!this._canRemoveApp(app))
            return false;

        const id = app.get_id();

        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            AppFavorites.getAppFavorites().removeFavorite(id);
            return GLib.SOURCE_REMOVE;
        });

        return true;
    }
});

const DragPlaceholderItem = GObject.registerClass(
class DragPlaceholderItem extends DashItemContainer {
    _init() {
        super._init();
        this.setChild(new St.Bin({style_class: 'placeholder'}));
    }
});

const EmptyDropTargetItem = GObject.registerClass(
class EmptyDropTargetItem extends DashItemContainer {
    _init() {
        super._init();
        this.setChild(new St.Bin({style_class: 'empty-dash-drop-target'}));
    }
});

// turtle-shell: a dash separator: the line inside a handle whose side
// padding is the gap beside it, so the gap can be grabbed too (the dock
// resizes by dragging it, dockMenu.js). Dash.separatorHook, if set, is
// called with each new one.
export const DashSeparator = GObject.registerClass(
class DashSeparator extends St.Bin {
    _init(height) {
        super._init({
            style_class: 'dash-separator-handle',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.line = new St.Widget({
            style_class: 'dash-separator',
            height,
        });
        this.set_child(this.line);
    }
});

// turtle-shell: the separator between favorites and running apps, in a
// DashItemContainer so it grows in and shrinks out with the icons.
const SeparatorItem = GObject.registerClass(
class SeparatorItem extends DashItemContainer {
    _init(height) {
        super._init();
        this.setChild(new DashSeparator(height));
    }
});

const DashIconsLayout = GObject.registerClass(
class DashIconsLayout extends Clutter.BoxLayout {
    _init() {
        super._init({
            orientation: Clutter.Orientation.HORIZONTAL,
        });
    }

    vfunc_get_preferred_width(container, forHeight) {
        const [, natWidth] = super.vfunc_get_preferred_width(container, forHeight);
        return [0, natWidth];
    }
});

const baseIconSizes = [16, 22, 24, 32, 48, 64];

export const Dash = GObject.registerClass({
    Signals: {
        'icon-size-changed': {},
        // turtle-shell: lets the dock stay up while an app menu is open
        'menu-state-changed': {param_types: [GObject.TYPE_BOOLEAN]},
    },
}, class Dash extends St.Widget {
    /**
     * @param {object} source
     */
    static getAppFromSource(source) {
        if (source instanceof AppDisplay.AppIcon)
            return source.app;
        // turtle-shell: apps dragged out of Spotlight (turtle/spotlight.js)
        else if (source?.isTurtleAppSource)
            return source.app;
        else
            return null;
    }

    _init() {
        this._maxWidth = -1;
        this._maxHeight = -1;
        this._maxIconSize = -1;
        this.iconSize = 64;
        this._shownInitially = false;

        this._separator = null;
        this._dragPlaceholder = null;
        this._dragPlaceholderPos = -1;
        this._animatingPlaceholdersCount = 0;
        this._showLabelTimeoutId = 0;
        this._resetHoverTimeoutId = 0;
        this._labelShowing = false;
        // turtle-shell: the dock's dash is on screen outside the overview.
        this.animateOutsideOverview = false;
        // turtle-shell: called with each new DashSeparator (dockMenu.js).
        this.separatorHook = null;
        // turtle-shell: the class of the app icons' menus (turtle/appMenu.js).
        this.appMenuClass = null;

        super._init({
            name: 'dash',
            offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS,
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
        });

        this._dashContainer = new St.BoxLayout({
            x_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });

        this._box = new St.Widget({
            clip_to_allocation: true,
            layout_manager: new DashIconsLayout(),
            y_expand: true,
        });
        this._box._delegate = this;

        this._dashContainer.add_child(this._box);

        this._showAppsIcon = new ShowAppsIcon();
        this._showAppsIcon.show(false);
        this._showAppsIcon.icon.setIconSize(this.iconSize);
        this._hookUpLabel(this._showAppsIcon);
        this._dashContainer.add_child(this._showAppsIcon);

        this.showAppsButton = this._showAppsIcon.toggleButton;

        this._background = new St.Widget({
            style_class: 'dash-background',
        });

        const sizerBox = new Clutter.Actor();
        sizerBox.add_constraint(new Clutter.BindConstraint({
            source: this._showAppsIcon.icon,
            coordinate: Clutter.BindCoordinate.HEIGHT,
        }));
        sizerBox.add_constraint(new Clutter.BindConstraint({
            source: this._dashContainer,
            coordinate: Clutter.BindCoordinate.WIDTH,
        }));
        this._background.add_child(sizerBox);

        this.add_child(this._background);
        this.add_child(this._dashContainer);

        this._workId = Main.initializeDeferredWork(this._box, this._redisplay.bind(this));

        this._appSystem = Shell.AppSystem.get_default();
        this._appSystem.connectObject(
            'installed-changed', () => this._queueRedisplay(),
            'app-state-changed', () => this._queueRedisplay(),
            this);

        AppFavorites.getAppFavorites().connectObject('changed',
            () => this._queueRedisplay(), this);

        Main.overview.connectObject(
            'item-drag-begin', () => this._onItemDragBegin(),
            'item-drag-end', () => this._onItemDragEnd(),
            'item-drag-cancelled', () => this._onItemDragCancelled(),
            'window-drag-begin', () => this._onWindowDragBegin(),
            'window-drag-cancelled', () => this._onWindowDragEnd(),
            'window-drag-end', () => this._onWindowDragEnd(),
            this);

        // Translators: this is the name of the dock/favorites area on
        // the bottom of the overview
        Main.ctrlAltTabManager.addGroup(this, _('Dash'), 'shell-focus-dash-symbolic');

        this.connect('destroy', () => this._onDestroy());
    }

    _onDestroy() {
        if (this._showLabelTimeoutId > 0) {
            GLib.source_remove(this._showLabelTimeoutId);
            this._showLabelTimeoutId = 0;
        }
        if (this._resetHoverTimeoutId > 0) {
            GLib.source_remove(this._resetHoverTimeoutId);
            this._resetHoverTimeoutId = 0;
        }
    }

    _onItemDragBegin() {
        this._dragCancelled = false;
        this._dragMonitor = {
            dragMotion: this._onItemDragMotion.bind(this),
        };
        DND.addDragMonitor(this._dragMonitor);

        // turtle-shell: a full dash makes room for the drag placeholder
        // once, rather than each time it comes and goes (which moves the
        // icons under the pointer, and the placeholder with them).
        this._dragReserve = true;
        this._adjustIconSize();

        if (this._box.get_n_children() === 0) {
            this._emptyDropTarget = new EmptyDropTargetItem();
            this._box.insert_child_at_index(this._emptyDropTarget, 0);
            this._emptyDropTarget.show(true);
        }
    }

    _onItemDragCancelled() {
        this._dragCancelled = true;
        this._endItemDrag();
    }

    _onItemDragEnd() {
        if (this._dragCancelled)
            return;

        this._endItemDrag();
    }

    _endItemDrag() {
        this._clearDragPlaceholder();
        this._clearEmptyDropTarget();
        this._showAppsIcon.setDragApp(null);
        DND.removeDragMonitor(this._dragMonitor);
        // turtle-shell: the room goes with the redisplay that adds a
        // dropped app (in the same frame), so the icons don't grow first.
        this._dragReserve = false;
        this._queueRedisplay();
    }

    _onItemDragMotion(dragEvent) {
        const app = Dash.getAppFromSource(dragEvent.source);
        if (app == null)
            return DND.DragMotionResult.CONTINUE;

        const showAppsHovered =
                this._showAppsIcon.contains(dragEvent.targetActor);

        if (!this._box.contains(dragEvent.targetActor) || showAppsHovered)
            this._clearDragPlaceholder();

        if (showAppsHovered)
            this._showAppsIcon.setDragApp(app);
        else
            this._showAppsIcon.setDragApp(null);

        return DND.DragMotionResult.CONTINUE;
    }

    _onWindowDragBegin() {
        this.ease({
            opacity: 128,
            duration: Overview.ANIMATION_TIME / 2,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _onWindowDragEnd() {
        this.ease({
            opacity: 255,
            duration: Overview.ANIMATION_TIME / 2,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });
    }

    // turtle-shell: whether icons animate in, out and between sizes. Upstream
    // only while the overview is shown and still.
    _canAnimateItems() {
        if (this.animateOutsideOverview)
            return this.mapped && !Main.layoutManager._startingUp;
        return Main.overview.visible && !Main.overview.animationInProgress;
    }

    _appIdListToHash(apps) {
        const ids = {};
        for (let i = 0; i < apps.length; i++)
            ids[apps[i].get_id()] = apps[i];
        return ids;
    }

    _queueRedisplay() {
        Main.queueDeferredWork(this._workId);
    }

    _hookUpLabel(item, appIcon) {
        item.child.connect('notify::hover', () => {
            this._syncLabel(item, appIcon);
        });

        item.child.connect('clicked', () => {
            this._labelShowing = false;
            item.hideLabel();
        });

        Main.overview.connectObject('hiding', () => {
            this._labelShowing = false;
            item.hideLabel();
        }, item.child);

        if (appIcon) {
            appIcon.connect('sync-tooltip', () => {
                this._syncLabel(item, appIcon);
            });
        }
    }

    // turtle-shell: a section after Show Apps (the dock's pinned folders).
    // Its getIconItems() are DashItemContainers sized like the app icons,
    // and getFixedWidth() the width of the rest of it; call hookUpLabel()
    // for each, and queueIconSizeUpdate() when they change.
    setTrailingSection(section) {
        this._trailingSection = section;
        section.connectObject('destroy', () => {
            if (this._trailingSection === section)
                this._trailingSection = null;
        }, this);
        this._dashContainer.add_child(section);
        this.queueIconSizeUpdate();
    }

    // turtle-shell: shows or hides the Show Apps button (the dock's
    // dock-show-apps-button).
    setShowAppsVisible(visible) {
        if (this._showAppsIcon.visible === visible)
            return;
        this._showAppsIcon.visible = visible;
        this.queueIconSizeUpdate();
    }

    hookUpLabel(item, icon) {
        this._hookUpLabel(item, icon);
    }

    queueIconSizeUpdate() {
        this._queueRedisplay();
    }

    // turtle-shell: style(icon) restyles an app icon's running indicator
    // after the stock one (the dock's dots and focus highlight). Call
    // refreshRunningStyle() when what it shows may have changed.
    setRunningStyle(style) {
        this._runningStyle = style;
        this.refreshRunningStyle();
    }

    // turtle-shell: handler(icon, button) gets clicks on app icons first;
    // returning true skips the stock activation.
    setActivateHandler(handler) {
        this._activateHandler = handler;
    }

    // turtle-shell: handler(icon, stockActor) may return the actor dragged
    // out of an app icon (stockActor() makes the stock one); null for the
    // stock drag.
    setDragActorHandler(handler) {
        this._dragActorHandler = handler;
    }

    refreshRunningStyle() {
        for (const actor of this._box.get_children()) {
            const icon = actor.child?._delegate;
            if (icon instanceof DashIcon)
                icon._updateRunningStyle();
        }
    }

    _createAppItem(app) {
        const item = new DashItemContainer();
        const appIcon = new DashIcon(app, this);

        appIcon.connect('menu-state-changed', (o, opened) => {
            this._itemMenuStateChanged(item, opened);
        });

        item.setChild(appIcon);

        // Override default AppIcon label_actor, now the
        // accessible_name is set at DashItemContainer.setLabelText
        appIcon.label_actor = null;
        item.setLabelText(app.get_name());

        appIcon.icon.setIconSize(this.iconSize);
        this._hookUpLabel(item, appIcon);

        return item;
    }

    _itemMenuStateChanged(item, opened) {
        this.emit('menu-state-changed', opened);

        // When the menu closes, it calls sync_hover, which means
        // that the notify::hover handler does everything we need to.
        if (opened) {
            if (this._showLabelTimeoutId > 0) {
                GLib.source_remove(this._showLabelTimeoutId);
                this._showLabelTimeoutId = 0;
            }

            item.hideLabel();
        }
    }

    _syncLabel(item, appIcon) {
        const shouldShow = appIcon ? appIcon.shouldShowTooltip() : item.child.get_hover();

        if (shouldShow) {
            if (this._showLabelTimeoutId === 0) {
                const timeout = this._labelShowing ? 0 : DASH_ITEM_HOVER_TIMEOUT;
                this._showLabelTimeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, timeout,
                    () => {
                        this._labelShowing = true;
                        item.showLabel();
                        this._showLabelTimeoutId = 0;
                    });
                GLib.Source.set_name_by_id(this._showLabelTimeoutId, '[gnome-shell] item.showLabel');
                if (this._resetHoverTimeoutId > 0) {
                    GLib.source_remove(this._resetHoverTimeoutId);
                    this._resetHoverTimeoutId = 0;
                }
            }
        } else {
            if (this._showLabelTimeoutId > 0)
                GLib.source_remove(this._showLabelTimeoutId);
            this._showLabelTimeoutId = 0;
            item.hideLabel();
            if (this._labelShowing && this._resetHoverTimeoutId === 0) {
                this._resetHoverTimeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, DASH_ITEM_HOVER_TIMEOUT,
                    () => {
                        this._labelShowing = false;
                        this._resetHoverTimeoutId = 0;
                    });
                GLib.Source.set_name_by_id(this._resetHoverTimeoutId, '[gnome-shell] this._labelShowing');
            }
        }
    }

    _adjustIconSize() {
        // For the icon size, we only consider children which are "proper"
        // icons (i.e. ignoring drag placeholders) and which are not
        // animating out (which means they will be destroyed at the end of
        // the animation)
        const iconChildren = this._box.get_children().filter(actor => {
            return actor.child &&
                   actor.child._delegate &&
                   actor.child._delegate.icon &&
                   !actor.animatingOut;
        });

        // turtle-shell: unless the dock hides Show Apps.
        if (this._showAppsIcon.visible)
            iconChildren.push(this._showAppsIcon);
        // turtle-shell: the trailing section's icons share the size.
        iconChildren.push(...this._trailingSection?.getIconItems() ?? []);
        if (iconChildren.length === 0)
            iconChildren.push(this._showAppsIcon);

        if (this._maxWidth === -1 || this._maxHeight === -1)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const iconSizes = baseIconSizes.map(s => s * scaleFactor);

        let newIconSize = baseIconSizes[0];
        if (this._maxIconSize > 0) {
            // turtle-shell: styled for the size that fits (_fitStyle()),
            // in even sizes, so a full dash changes size half as often as
            // apps open and close.
            const availLogical = Math.floor(
                this._fitStyle(iconChildren) / scaleFactor / 2) * 2;
            newIconSize = Math.max(baseIconSizes[0],
                Math.min(this._maxIconSize, availLogical));
        } else {
            const maxIconSize = this._fitIconSize(iconChildren);
            for (let i = 0; i < iconSizes.length; i++) {
                if (iconSizes[i] <= maxIconSize)
                    newIconSize = baseIconSizes[i];
            }
        }

        if (newIconSize === this.iconSize)
            return;

        const oldIconSize = this.iconSize;
        this.iconSize = newIconSize;
        this.emit('icon-size-changed');

        const scale = oldIconSize / newIconSize;
        for (let i = 0; i < iconChildren.length; i++) {
            const icon = iconChildren[i].child._delegate.icon;

            // Set the new size immediately, to keep the icons' sizes
            // in sync with this.iconSize
            icon.setIconSize(this.iconSize);

            // Don't animate the icon size change when the overview
            // is transitioning, not visible or when initially filling
            // the dash
            if (!this._canAnimateItems() || !this._shownInitially)
                continue;

            const [targetWidth, targetHeight] = icon.icon.get_size();

            // Scale the icon's texture to the previous size and
            // tween to the new size
            icon.icon.set_size(
                icon.icon.width * scale,
                icon.icon.height * scale);

            icon.icon.ease({
                width: targetWidth,
                height: targetHeight,
                duration: DASH_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        if (this._separator) {
            this._separator.child.line.ease({
                height: this.iconSize,
                duration: DASH_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
        // turtle-shell: a drag placeholder takes an icon's place
        this._dragPlaceholder?.child.set_size(this.iconSize, this.iconSize / 2);
    }

    // turtle-shell: the largest icon size (physical px) that fits in the
    // dash's maximum size with its current style. Upstream counted only
    // the icons, so the separators and the background's side padding
    // made a full dash wider than its maximum and the icons' box clipped
    // its last icon. During an item drag, the drag placeholder counts as
    // an icon.
    _fitIconSize(iconChildren) {
        const themeNode = this.get_theme_node();
        const maxAllocation = new Clutter.ActorBox({
            x1: 0,
            y1: 0,
            x2: this._maxWidth,
            y2: 42, /* whatever */
        });
        const maxContent = themeNode.get_content_box(maxAllocation);
        let availWidth = maxContent.x2 - maxContent.x1;
        const spacing = themeNode.get_length('spacing');

        const firstButton = iconChildren[0].child;
        const firstIcon = firstButton._delegate.icon;

        // Enforce valid spacings during the size request
        // turtle-shell: the button's margins too (only applied when its
        // style is recomputed, which waits while the dash is unmapped)
        firstButton.ensure_style();
        firstIcon.icon.ensure_style();
        const [, , iconWidth, iconHeight] = firstIcon.icon.get_preferred_size();
        const [, , buttonWidth, buttonHeight] = firstButton.get_preferred_size();

        const nIcons = iconChildren.length + (this._dragReserve ? 1 : 0);

        // Subtract icon padding and box spacing from the available width
        availWidth -= nIcons * (buttonWidth - iconWidth) +
                       (nIcons - 1) * spacing;

        // turtle-shell: and everything else in the row
        const bg = this._background.get_theme_node();
        availWidth -= bg.get_horizontal_padding() +
            bg.get_border_width(St.Side.LEFT) + bg.get_border_width(St.Side.RIGHT);
        if (this._separator && !this._separator.animatingOut)
            availWidth -= this._separator.child.get_preferred_width(-1)[1];
        availWidth -= this._trailingSection?.getFixedWidth() ?? 0;

        let availHeight = this._maxHeight;
        availHeight -= this.margin_top + this.margin_bottom;
        availHeight -= this._background.get_theme_node().get_vertical_padding();
        availHeight -= themeNode.get_vertical_padding();
        availHeight -= buttonHeight - iconHeight;

        return Math.min(availWidth / nIcons, availHeight);
    }

    // turtle-shell: with setStyleForSize(), a dash too full for its
    // maximum icon size is styled like a dash made for smaller icons
    // (the dock's padding and spacing scale with its size), which leaves
    // more room for them: the largest even size from the smallest icon
    // size up whose style fits icons that big (the smallest when none
    // does). Returns _fitIconSize() with that style.
    _fitStyle(iconChildren) {
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const fit = () => this._fitIconSize(iconChildren);
        if (!this._styleForSize)
            return fit();

        const even = size => Math.round(size / 2) * 2;
        const min = baseIconSizes[0];
        const max = Math.max(min, even(this._maxIconSize));
        const fits = size => {
            if (size !== this._styledSize) {
                this._styledSize = size;
                this._styleForSize(size);
            }
            return fit() >= Math.min(size, this._maxIconSize) * scaleFactor;
        };

        // Usually it fits as it is.
        const current = Math.max(min, Math.min(max, this._styledSize ?? max));
        let lo, hi; // lo fits (or is the smallest), hi doesn't
        if (fits(current)) {
            if (current === max || fits(max))
                return fit();
            [lo, hi] = [current, max];
        } else {
            if (current === min || !fits(min))
                return fit();
            [lo, hi] = [min, current];
        }
        while (hi - lo > 2) {
            const mid = even((lo + hi) / 2);
            if (fits(mid))
                lo = mid;
            else
                hi = mid;
        }
        fits(lo);
        return fit();
    }

    // turtle-shell: styleForSize(size) restyles the dash for icons of
    // size logical px (the dock's size classes); _adjustIconSize() then
    // picks the style (_fitStyle()). Null: always the same style.
    setStyleForSize(styleForSize) {
        this._styleForSize = styleForSize;
        this._styledSize = null;
        this._adjustIconSize();
    }

    _redisplay() {
        const favorites = AppFavorites.getAppFavorites().getFavoriteMap();

        const running = this._appSystem.get_running();

        const children = this._box.get_children().filter(actor => {
            return actor.child &&
                   actor.child._delegate &&
                   actor.child._delegate.app;
        });
        // Apps currently in the dash
        const oldApps = children.map(actor => actor.child._delegate.app);
        // Apps supposed to be in the dash
        const newApps = [];

        for (const id in favorites)
            newApps.push(favorites[id]);

        for (let i = 0; i < running.length; i++) {
            const app = running[i];
            if (app.get_id() in favorites)
                continue;
            newApps.push(app);
        }

        // turtle-shell: an app that comes back while its icon still animates
        // out keeps that icon (it counts as present below).
        for (const actor of children) {
            if (actor.animatingOut && newApps.includes(actor.child._delegate.app)) {
                actor.animatingOut = false;
                actor.show(this._canAnimateItems());
            }
        }

        // Figure out the actual changes to the list of items; we iterate
        // over both the list of items currently in the dash and the list
        // of items expected there, and collect additions and removals.
        // Moves are both an addition and a removal, where the order of
        // the operations depends on whether we encounter the position
        // where the item has been added first or the one from where it
        // was removed.
        // There is an assumption that only one item is moved at a given
        // time; when moving several items at once, everything will still
        // end up at the right position, but there might be additional
        // additions/removals (e.g. it might remove all the launchers
        // and add them back in the new order even if a smaller set of
        // additions and removals is possible).
        // If above assumptions turns out to be a problem, we might need
        // to use a more sophisticated algorithm, e.g. Longest Common
        // Subsequence as used by diff.
        const addedItems = [];
        const removedActors = [];

        let newIndex = 0;
        let oldIndex = 0;
        while (newIndex < newApps.length || oldIndex < oldApps.length) {
            const oldApp = oldApps.length > oldIndex ? oldApps[oldIndex] : null;
            const newApp = newApps.length > newIndex ? newApps[newIndex] : null;

            // No change at oldIndex/newIndex
            if (oldApp === newApp) {
                oldIndex++;
                newIndex++;
                continue;
            }

            // App removed at oldIndex
            if (oldApp && !newApps.includes(oldApp)) {
                removedActors.push(children[oldIndex]);
                oldIndex++;
                continue;
            }

            // App added at newIndex
            if (newApp && !oldApps.includes(newApp)) {
                addedItems.push({
                    app: newApp,
                    item: this._createAppItem(newApp),
                    pos: newIndex,
                });
                newIndex++;
                continue;
            }

            // App moved
            const nextApp = newApps.length > newIndex + 1
                ? newApps[newIndex + 1] : null;
            const insertHere = nextApp && nextApp === oldApp;
            const alreadyRemoved = removedActors.reduce((result, actor) => {
                const removedApp = actor.child._delegate.app;
                return result || removedApp === newApp;
            }, false);

            if (insertHere || alreadyRemoved) {
                const newItem = this._createAppItem(newApp);
                addedItems.push({
                    app: newApp,
                    item: newItem,
                    pos: newIndex + removedActors.length,
                });
                newIndex++;
            } else {
                removedActors.push(children[oldIndex]);
                oldIndex++;
            }
        }

        for (let i = 0; i < addedItems.length; i++) {
            this._box.insert_child_at_index(
                addedItems[i].item,
                addedItems[i].pos);
        }

        for (let i = 0; i < removedActors.length; i++) {
            const item = removedActors[i];
            // turtle-shell: already on its way out
            if (item.animatingOut)
                continue;

            // Don't animate item removal when the overview is transitioning
            // or hidden
            if (this._canAnimateItems())
                item.animateOutAndDestroy();
            else
                item.destroy();
        }

        this._adjustIconSize();

        // Skip animations on first run when adding the initial set
        // of items, to avoid all items zooming in at once

        const animate = this._shownInitially && this._canAnimateItems();

        if (!this._shownInitially)
            this._shownInitially = true;

        for (let i = 0; i < addedItems.length; i++)
            addedItems[i].item.show(animate);

        // Update separator
        const nFavorites = Object.keys(favorites).length;
        const nIcons = children.length + addedItems.length - removedActors.length;
        if (nFavorites > 0 && nFavorites < nIcons) {
            if (!this._separator) {
                this._separator = new SeparatorItem(this.iconSize);
                this.separatorHook?.(this._separator.child);
                this._box.add_child(this._separator);
                this._separator.show(animate);
                // turtle-shell: it takes room from the icons too
                this._adjustIconSize();
            }
            let pos = nFavorites;
            let itemsBeforeSeparator = 0;
            for (const item of this._box.get_children()) {
                if (item.animatingOut)
                    pos++;
                itemsBeforeSeparator++;
                // Assuming only one icon is moved at a time
                // Or else we need to track removed favorite items
                if (itemsBeforeSeparator > nFavorites)
                    break;
            }
            if (this._dragPlaceholder)
                pos++;
            this._box.set_child_at_index(this._separator, pos);
        } else if (this._separator) {
            if (this._canAnimateItems())
                this._separator.animateOutAndDestroy();
            else
                this._separator.destroy();
            this._separator = null;
            this._adjustIconSize(); // turtle-shell: its room back
        }

        // Workaround for https://bugzilla.gnome.org/show_bug.cgi?id=692744
        // Without it, StBoxLayout may use a stale size cache
        this._box.queue_relayout();
    }

    _clearDragPlaceholder() {
        if (this._dragPlaceholder) {
            this._animatingPlaceholdersCount++;
            this._dragPlaceholder.connect('destroy', () => {
                this._animatingPlaceholdersCount--;
            });
            this._dragPlaceholder.animateOutAndDestroy();
            this._dragPlaceholder = null;
        }
        this._dragPlaceholderPos = -1;
    }

    _clearEmptyDropTarget() {
        if (this._emptyDropTarget) {
            this._emptyDropTarget.animateOutAndDestroy();
            this._emptyDropTarget = null;
        }
    }

    handleDragOver(source, actor, x, _y, _time) {
        const app = Dash.getAppFromSource(source);

        // Don't allow favoriting of transient apps
        if (app == null || app.is_window_backed())
            return DND.DragMotionResult.NO_DROP;

        if (!global.settings.is_writable('favorite-apps'))
            return DND.DragMotionResult.NO_DROP;

        const favorites = AppFavorites.getAppFavorites().getFavorites();
        const numFavorites = favorites.length;

        const favPos = favorites.indexOf(app);

        const children = this._box.get_children();
        let numChildren = children.length;
        let boxWidth = this._box.width;

        // Keep the placeholder out of the index calculation; assuming that
        // the remove target has the same size as "normal" items, we don't
        // need to do the same adjustment there.
        if (this._dragPlaceholder) {
            boxWidth -= this._dragPlaceholder.width;
            numChildren--;
        }

        // Same with the separator
        if (this._separator) {
            boxWidth -= this._separator.width;
            numChildren--;
        }

        let pos;
        if (this._emptyDropTarget)
            pos = 0; // always insert at the start when dash is empty
        else if (this.text_direction === Clutter.TextDirection.RTL)
            pos = numChildren - Math.floor(x * numChildren / boxWidth);
        else
            pos = Math.floor(x * numChildren / boxWidth);

        // Put the placeholder after the last favorite if we are not
        // in the favorites zone
        if (pos > numFavorites)
            pos = numFavorites;

        if (pos !== this._dragPlaceholderPos && this._animatingPlaceholdersCount === 0) {
            this._dragPlaceholderPos = pos;

            // Don't allow positioning before or after self
            if (favPos !== -1 && (pos === favPos || pos === favPos + 1)) {
                this._clearDragPlaceholder();
                return DND.DragMotionResult.CONTINUE;
            }

            // If the placeholder already exists, we just move
            // it, but if we are adding it, expand its size in
            // an animation
            let fadeIn;
            if (this._dragPlaceholder) {
                this._dragPlaceholder.destroy();
                fadeIn = false;
            } else {
                fadeIn = true;
            }

            this._dragPlaceholder = new DragPlaceholderItem();
            this._dragPlaceholder.child.set_width(this.iconSize);
            this._dragPlaceholder.child.set_height(this.iconSize / 2);
            this._box.insert_child_at_index(
                this._dragPlaceholder,
                this._dragPlaceholderPos);
            this._dragPlaceholder.show(fadeIn);
        }

        if (!this._dragPlaceholder)
            return DND.DragMotionResult.NO_DROP;

        return DND.DragMotionResult.MOVE_DROP;
    }

    // Draggable target interface
    acceptDrop(source, _actor, _x, _y, _time) {
        const app = Dash.getAppFromSource(source);

        // Don't allow favoriting of transient apps
        if (app == null || app.is_window_backed())
            return false;

        if (!global.settings.is_writable('favorite-apps'))
            return false;

        const id = app.get_id();

        const favorites = AppFavorites.getAppFavorites().getFavoriteMap();

        const srcIsFavorite = id in favorites;

        let favPos = 0;
        const children = this._box.get_children();
        for (let i = 0; i < this._dragPlaceholderPos; i++) {
            if (this._dragPlaceholder &&
                children[i] === this._dragPlaceholder)
                continue;

            const childId = children[i].child._delegate.app.get_id();
            if (childId === id)
                continue;
            if (childId in favorites)
                favPos++;
        }

        // No drag placeholder means we don't want to favorite the app
        // and we are dragging it to its original position
        if (!this._dragPlaceholder)
            return true;

        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            const appFavorites = AppFavorites.getAppFavorites();
            if (srcIsFavorite)
                appFavorites.moveFavoriteToPos(id, favPos);
            else
                appFavorites.addFavoriteAtPos(id, favPos);
            return GLib.SOURCE_REMOVE;
        });

        return true;
    }

    setMaxSize(maxWidth, maxHeight) {
        if (this._maxWidth === maxWidth &&
            this._maxHeight === maxHeight)
            return;

        this._maxWidth = maxWidth;
        this._maxHeight = maxHeight;
        this._queueRedisplay();
    }

    // turtle-shell: optional user-selected maximum icon size (logical px).
    setMaxIconSize(size) {
        if (this._maxIconSize === size)
            return;
        this._maxIconSize = size;
        this._adjustIconSize();
    }
});
