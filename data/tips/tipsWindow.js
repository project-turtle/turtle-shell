// turtle-shell: the Tips app's window: a sidebar with the groups, and pages
// with their tips. A tip opens on top of the page it was picked on.

import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {content, findTip, searchTips} from './content.js';
import * as Shell from './shellService.js';
import {QuickTip, TipPlayer, TipSteps, TipText, cardGrid, needsLabel, plainList} from './tipWidgets.js';

const VERTICAL = Gtk.Orientation.VERTICAL;
const PAGE_WIDTH = 640;

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const heading = text => new Gtk.Label({label: text, xalign: 0, css_classes: ['heading', 'tip-section']});

function title(text, about) {
    const box = new Gtk.Box({orientation: VERTICAL, spacing: 4, margin_bottom: 16});
    box.append(new Gtk.Label({label: text, xalign: 0, wrap: true, css_classes: ['title-1']}));
    if (about)
        box.append(new Gtk.Label({label: about, xalign: 0, wrap: true, css_classes: ['dimmed']}));
    return box;
}


// A page with a header bar and scrolling content. More goes in `body`.
const TipsPage = GObject.registerClass(class TipsPage extends Adw.NavigationPage {
    constructor({name, showTitle = false}) {
        super({title: name});
        this.header = new Adw.HeaderBar({show_title: showTitle});
        this.body = new Gtk.Box({orientation: VERTICAL, css_classes: ['tip-page']});
        const view = new Adw.ToolbarView({
            content: new Gtk.ScrolledWindow({
                hscrollbar_policy: Gtk.PolicyType.NEVER,
                child: new Adw.Clamp({maximum_size: PAGE_WIDTH, child: this.body}),
            }),
        });
        view.add_top_bar(this.header);
        this.child = view;
    }
});

export const TipsWindow = GObject.registerClass(class TipsWindow extends Adw.ApplicationWindow {
    constructor(application) {
        super({
            application, title: 'Tips',
            default_width: 880, default_height: 700, width_request: 340, height_request: 320,
        });

        const pages = [
            {name: 'Start Here', icon: 'starred-symbolic', show: () => this._startPage()},
            ...content.groups.map(group => ({
                name: group.name, icon: `tips-${group.id}-symbolic`, id: group.id, show: () => this._groupPage(group),
            })),
            {name: 'Shortcuts', icon: 'input-keyboard-symbolic', show: () => this._shortcutsPage()},
        ];
        this._pages = pages;
        this._sidebar = new Adw.Sidebar({vexpand: true});
        for (const some of [pages.slice(0, 1), pages.slice(1, -1), pages.slice(-1)]) {
            const section = new Adw.SidebarSection();
            some.forEach(({name, icon}) => section.append(new Adw.SidebarItem({title: name, icon_name: icon})));
            this._sidebar.append(section);
        }
        this._sidebar.connect('activated', (_sidebar, index) => this._openPage(index));

        this._search = new Gtk.SearchEntry({placeholder_text: 'Search tips', search_delay: 100});
        this._search.set_key_capture_widget(this);
        this._search.connect('search-changed', () => this._onSearch());
        // (in a narrow window the pages have their own, see _searchPage)
        this._search.connect('stop-search', () => (this._search.text = ''));

        const side = new Adw.ToolbarView({content: this._sidebar});
        side.add_top_bar(new Adw.HeaderBar());
        side.add_top_bar(new Adw.Clamp({
            child: this._search, margin_start: 8, margin_end: 8, margin_bottom: 6,
        }));

        this._pageView = new Adw.NavigationView();
        this._split = new Adw.NavigationSplitView({
            sidebar: new Adw.NavigationPage({title: 'Tips', child: side}),
            content: new Adw.NavigationPage({title: 'Tips', child: this._pageView}),
            min_sidebar_width: 210, max_sidebar_width: 240,
        });
        this._toasts = new Adw.ToastOverlay({child: this._split});
        this.content = this._toasts;

        const narrow = new Adw.Breakpoint({condition: Adw.BreakpointCondition.parse('max-width: 640sp')});
        narrow.add_setter(this._split, 'collapsed', true);
        narrow.add_setter(this._sidebar, 'mode', Adw.SidebarMode.PAGE);
        this.add_breakpoint(narrow);

        const keys = new Gtk.ShortcutController();
        keys.add_shortcut(new Gtk.Shortcut({
            trigger: Gtk.ShortcutTrigger.parse_string('<Control>f'),
            action: Gtk.CallbackAction.new(() => this._focusSearch()),
        }));
        this.add_controller(keys);

        this._openPage(0);
    }

    /** @param {string} id - the tip to show, on top of its group's page */
    openTip(id) {
        const {group, tip} = findTip(id);
        this.openGroup(group.id);
        this._pushTip(tip);
    }

    /** @param {string} id - the group to show */
    openGroup(id) {
        this._openPage(this._pages.findIndex(page => page.id === id));
    }

    _openPage(index) {
        this._searchPage = null;
        this._search.text = '';
        this._sidebar.selected = this._pageIndex = index;
        this._pageView.replace([this._pages[index].show()]);
        this._split.show_content = true;
    }

    _pushTip(tip) {
        this._pageView.push(this._tipPage(tip));
        this._split.show_content = true;
    }

    async _open(target) {
        try {
            await (target.spotlight ? Shell.openSpotlight(target.spotlight) : Shell.openSettings(target.settings));
        } catch (e) {
            // (Turtle Shell was updated, but still runs the old version.)
            console.warn(`Tips: can't open it: ${e.message}`);
            this._toasts.add_toast(new Adw.Toast({title: 'Couldn’t open that page. Log out and back in, then try again.'}));
        }
    }

    // --- pages ---------------------------------------------------------------

    _startPage() {
        const page = new TipsPage({name: 'Start Here'});
        page.body.append(title('Start Here', 'Key features to learn first.'));
        page.body.append(cardGrid(content.start.map(id => findTip(id).tip), tip => this._pushTip(tip)));
        return page;
    }

    _groupPage({name, tips, quick}) {
        const page = new TipsPage({name});
        page.body.append(title(name));
        page.body.append(cardGrid(tips, tip => this._pushTip(tip)));
        for (const section of quick) {
            page.body.append(heading(section.name ?? 'Quick Tips'));
            page.body.append(this._quickList(section.tips));
        }
        return page;
    }

    _quickList(tips) {
        return plainList(tips.map(tip => new QuickTip(tip, () => this._open(tip.opens))));
    }

    _tipPage(tip) {
        const {group, index} = findTip(tip.id);
        const page = new TipsPage({name: group.name, showTitle: true});

        // The tips before and after it in its group.
        const step = (icon, tooltip, other) => {
            const button = new Gtk.Button({icon_name: icon, tooltip_text: tooltip, sensitive: !!other});
            button.connect('clicked', () => {
                this._pageView.replace([this._pageView.navigation_stack.get_item(0), this._tipPage(other)]);
            });
            return button;
        };
        const buttons = new Gtk.Box();
        buttons.append(step('go-previous-symbolic', 'Previous Tip', group.tips[index - 1]));
        buttons.append(step('go-next-symbolic', 'Next Tip', group.tips[index + 1]));
        page.header.pack_end(buttons);

        const player = new TipPlayer(tip.id);
        const words = title(tip.title, tip.about);
        words.margin_top = 18;
        words.margin_bottom = 10;
        if (tip.needs)
            words.append(needsLabel(tip));
        page.body.append(player);
        page.body.append(words);
        page.body.append(new TipSteps(tip.steps, player.picture));
        if (tip.note)
            page.body.append(new TipText(tip.note, {css_classes: ['dimmed', 'tip-aside']}));
        if (tip.opens) {
            const button = new Gtk.Button({
                label: tip.opens.spotlight ? 'Open Spotlight' : 'Open Settings',
                tooltip_text: tip.opens.where ?? null,
                halign: Gtk.Align.START, css_classes: ['pill', 'suggested-action', 'tip-aside'],
            });
            button.connect('clicked', () => this._open(tip.opens));
            page.body.append(button);
        }
        return page;
    }

    _shortcutsPage() {
        const page = new TipsPage({name: 'Shortcuts'});
        page.body.append(title('Shortcuts', 'Shortcuts shown here reflect your current Settings.'));
        for (const {name, items} of content.shortcuts) {
            page.body.append(heading(name));
            page.body.append(plainList(items.map(item => {
                const row = new Gtk.Box({spacing: 12});
                row.append(new Gtk.Label({label: item.name, xalign: 0, hexpand: true, wrap: true}));
                row.append(new TipText(`{${item.key}}`, {hexpand: false}));
                return row;
            })));
        }
        const button = new Gtk.Button({
            label: 'Change Shortcuts', halign: Gtk.Align.START, margin_top: 24, css_classes: ['pill'],
        });
        button.connect('clicked', () => this._open({settings: 'keyboard shortcuts'}));
        page.body.append(button);
        return page;
    }

    // --- search --------------------------------------------------------------

    _focusSearch() {
        const entry = this._split.collapsed && this._split.show_content ? this._searchPage?.entry : this._search;
        if (!entry)
            this._split.show_content = false;
        (entry ?? this._search).grab_focus();
        return true;
    }

    _onSearch() {
        const query = this._search.text.trim();
        if (!query) {
            if (this._searchPage)
                this._openPage(this._pageIndex);
            return;
        }
        if (!this._searchPage) {
            this._searchPage = this._newSearchPage();
            this._pageView.replace([this._searchPage]);
            this._sidebar.selected = Gtk.INVALID_LIST_POSITION;
        } else {
            this._pageView.pop_to_page(this._searchPage);
        }
        this._searchPage.showResults(query);
        // In a narrow window the results have their own search field: typing
        // goes on there.
        if (this._split.collapsed && !this._split.show_content) {
            this._split.show_content = true;
            this._searchPage.entry.grab_focus();
            this._searchPage.entry.set_position(-1);
        }
    }

    _newSearchPage() {
        const page = new TipsPage({name: 'Search', showTitle: true});
        page.entry = new Gtk.SearchEntry({hexpand: true, placeholder_text: 'Search tips'});
        page.entry.text = this._search.text;
        page.entry.bind_property('text', this._search, 'text', GObject.BindingFlags.BIDIRECTIONAL);
        const updateHeader = () => page.header.set_title_widget(this._split.collapsed ? page.entry : null);
        const id = this._split.connect('notify::collapsed', updateHeader);
        page.connect('unrealize', () => this._split.disconnect(id));
        updateHeader();

        page.showResults = query => {
            const {tips, quick} = searchTips(query);
            const found = tips.length + quick.length;
            for (const child of [...page.body])
                page.body.remove(child);
            if (!found) {
                page.body.append(new Adw.StatusPage({
                    icon_name: 'edit-find-symbolic', title: 'No Tips Found', description: 'Try a different search term.', vexpand: true,
                }));
                return;
            }
            page.body.append(title(`“${query}”`, `${count(found, 'tip', 'tips')} found`));
            page.body.append(cardGrid(tips, tip => this._pushTip(tip)));
            if (quick.length) {
                page.body.append(heading('Quick Tips'));
                page.body.append(this._quickList(quick));
            }
        };
        return page;
    }
});
