// turtle-shell: the GTK half of tests/shell/tipsApp.js. Opens the Tips app's
// windows (data/tips/) under the app's own name, and checks every page from
// the inside. See tipsApp.js for what the lines it prints mean.

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix?version=2.0';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {content, findTip} from '../../data/tips/content.js';
import {TipPicture} from '../../data/tips/tipPicture.js';
import {QuickTip, TipCard, TipPlayer, TipSteps, TipText} from '../../data/tips/tipWidgets.js';
import {TipsWindow} from '../../data/tips/tipsWindow.js';
import {WelcomeWindow} from '../../data/tips/welcomeWindow.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');

const TIPS = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../../data/tips');
const stdin = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0})});

const check = (condition, what) => print(`${condition ? 'ok' : 'FAIL'} ${what}`);
const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});
async function tell(line) {
    print(line);
    await stdin.read_line_async(GLib.PRIORITY_DEFAULT, null);
}
const shot = name => tell(`shot ${name}`);

// Every widget inside one that can be seen.
function* inside(widget) {
    for (const child of widget) {
        if (!child.get_mapped())
            continue;
        yield child;
        yield* inside(child);
    }
}
const all = (widget, type) => [...inside(widget)].filter(child => child instanceof type);
const texts = widget => all(widget, Gtk.Label).map(label => label.get_text());
const button = (widget, label) => all(widget, Gtk.Button).find(b => b.label === label || b.tooltip_text === label);

// What is wrong with how a page looks, if anything.
function looksWrong(page) {
    const wrong = [];
    for (const picture of all(page, TipPicture)) {
        const [w, h] = [picture.get_width(), picture.get_height()];
        if (Math.abs(w * 9 / 16 - h) > 1)
            wrong.push(`${picture.picture} is ${w}x${h}`);
    }
    for (const label of all(page, Gtk.Label)) {
        const [ok, area] = label.compute_bounds(page);
        if (!ok || area.get_x() < 0 || area.get_x() + area.get_width() > page.get_width() + 1)
            wrong.push(`"${label.label}" sticks out`);
        if (label.get_layout().is_ellipsized())
            wrong.push(`"${label.label}" is cut off`);
    }
    return wrong.join(', ');
}

async function testPages(window) {
    const theme = Gtk.IconTheme.get_for_display(window.get_display());
    const shown = () => window._pageView.visible_page;
    const items = [...Array(window._pages.length).keys()].map(i => window._sidebar.get_item(i));
    check(items.every(item => theme.has_icon(item.icon_name)), 'every page has an icon');
    const missing = content.groups.flatMap(group => group.quick).flatMap(section => section.tips)
        .filter(({icon}) => !theme.has_icon(icon)).map(({title, icon}) => `${title}: ${icon}`);
    check(!missing.length, `every quick tip has an icon (${missing})`);

    let cards = all(shown(), TipCard);
    check(cards.map(card => card.tip.id).join() === content.start.join(), 'it opens on Start Here');
    check(cards[0].get_height() === cards[1].get_height(), 'cards in a row are as high');
    check(!looksWrong(shown()), `Start Here looks right (${looksWrong(shown())})`);
    check(!all(shown(), TipPicture).some(picture => picture.playing), 'pictures on cards are still');
    await shot('start');

    /* eslint-disable no-await-in-loop */
    for (const group of content.groups) {
        window.openGroup(group.id);
        await sleep(400);
        cards = all(shown(), TipCard);
        const quick = group.quick.flatMap(section => section.tips);
        check(cards.length === group.tips.length && all(shown(), QuickTip).length === quick.length && !looksWrong(shown()) &&
            window._sidebar.selected_item.title === group.name, `${group.name} looks right (${looksWrong(shown())})`);
        await shot(`group-${group.id}`);
        const {vadjustment} = all(shown(), Gtk.ScrolledWindow)[0];
        vadjustment.value = vadjustment.upper;
        await sleep(200);
        await shot(`quick-${group.id}`);
        for (const tip of group.tips) {
            window.openTip(tip.id);
            await sleep(350);
            const [player] = all(shown(), TipPlayer);
            const words = texts(shown());
            check(player.picture.picture === tip.id && player.picture.playing && words.includes(tip.title) &&
                all(all(shown(), TipSteps)[0], TipText).length === tip.steps.length && !looksWrong(shown()),
            `the tip ${tip.id} looks right (${looksWrong(shown())})`);
        }
    }
    /* eslint-enable no-await-in-loop */
}

async function testTip(window) {
    const shown = () => window._pageView.visible_page;
    window.openGroup('dock');
    await sleep(400);
    all(shown(), TipCard).find(card => card.tip.id === 'window-pull-out').emit('clicked');
    await sleep(600);
    const {title} = findTip('window-pull-out').tip;
    check(texts(shown()).includes(title), 'a card opens its tip');
    const {picture} = all(shown(), TipPlayer)[0];
    const steps = all(all(shown(), TipSteps)[0], Gtk.Button);
    const lit = () => steps.map(step => step.has_css_class('current')).indexOf(true);
    steps[2].emit('clicked');
    check(picture.step === 2 && picture.playing && lit() === 2, 'clicking a step plays from there');
    button(shown(), 'Pause').emit('clicked');
    check(!picture.playing, 'the picture can be paused');
    await shot('tip');
    button(shown(), 'Next Tip').emit('clicked');
    await sleep(400);
    check(texts(shown()).includes(content.groups[0].tips[2].title), 'the next tip follows');
    button(shown(), 'Previous Tip').emit('clicked');
    await sleep(400);
    check(texts(shown()).includes(title), 'and back');
    window._pageView.pop();
    await sleep(600);
    check(all(shown(), TipCard).length === content.groups[0].tips.length, 'Back shows the group again');

    for (const id of ['pip-dodge', 'app-shortcut', 'screen-off']) {
        window.openTip(id);
        await sleep(1500); // eslint-disable-line no-await-in-loop
        await shot(`tip-${id}`); // eslint-disable-line no-await-in-loop
    }
}

async function testShellButtons(window) {
    const shown = () => window._pageView.visible_page;
    const tips = content.groups.flatMap(group => group.tips).filter(tip => tip.opens);
    window.openTip(tips.find(tip => tip.opens.spotlight).id);
    await sleep(400);
    button(shown(), 'Open Spotlight').emit('clicked');
    await tell(`spotlight ${tips.find(tip => tip.opens.spotlight).opens.spotlight}`);

    const {id, opens} = tips.find(tip => tip.opens.settings?.startsWith('turtle '));
    window.openTip(id);
    await sleep(400);
    button(shown(), 'Open Settings').emit('clicked');
    await tell(`settings ${opens.settings}`);
}

// A quick tip with a setting opens it from anywhere on its row.
async function testQuickTips(window) {
    const shown = () => window._pageView.visible_page;
    const isMouse = tip => tip.opens?.settings === 'mouse';
    const {id, quick} = content.groups.find(group => group.quick.some(({tips}) => tips.some(isMouse)));
    window.openGroup(id);
    await sleep(400);
    const {vadjustment} = all(shown(), Gtk.ScrolledWindow)[0];
    vadjustment.value = vadjustment.upper;
    await sleep(300);
    const tips = quick.flatMap(section => section.tips);
    const rows = all(shown(), QuickTip).map(tip => tip.get_ancestor(Gtk.ListBoxRow));
    check(rows.every((row, i) => row.activatable === !!tips[i].opens && row.focusable === row.activatable &&
        !all(row, Gtk.Button).length), 'only quick tips with a setting can be clicked, as a whole');

    const words = all(rows[tips.findIndex(isMouse)], Gtk.Label)[0];
    const [, area] = words.compute_bounds(window);
    await tell(`point ${Math.round(area.get_x() + 20)} ${Math.round(area.get_y() + area.get_height() / 2)}`);
    await shot('quick-hover');
    await tell('click');
    await tell('settings mouse');
    await tell('point 1 1');
}

async function testShortcuts(window) {
    const shown = () => window._pageView.visible_page;
    window._openPage(window._pages.length - 1);
    await sleep(400);
    const row = name => texts(shown())[texts(shown()).indexOf(name) + 1].replaceAll('\u00a0', ' ').trim();
    const first = content.shortcuts.flatMap(group => group.items).find(item => item.key === 'search');
    check(row(first.name).split(/ +/).join() === 'Super,Space', `shortcuts are shown (${row(first.name)})`);
    check(!looksWrong(shown()), `Shortcuts looks right (${looksWrong(shown())})`);
    await shot('shortcuts');
    const settings = new Gio.Settings({schema_id: 'org.gnome.shell.turtle'});
    settings.set_strv('toggle-spotlight', ['<Control><Alt>k']);
    await sleep(300);
    check(row(first.name).split(/ +/).join() === 'Ctrl,Alt,K', `they follow Settings (${row(first.name)})`);
    settings.set_strv('toggle-spotlight', []);
    await sleep(300);
    check(row(first.name) === 'Not Set', 'a removed one says so');
    settings.reset('toggle-spotlight');
    await sleep(300);
}

async function testSearch(window) {
    const shown = () => window._pageView.visible_page;
    window.openGroup('windows');
    await sleep(300);
    const search = async query => {
        window._search.text = query;
        await sleep(500);
    };
    await search('monitor');
    check(all(shown(), TipCard).some(card => card.tip.id === 'monitors') && !looksWrong(shown()), 'search finds tips');
    await shot('search');
    await search('zzz');
    check(texts(shown()).includes('No Tips Found'), 'search says when it finds nothing');
    await shot('search-nothing');
    await search('monitor');
    all(shown(), TipCard)[0].emit('clicked');
    await sleep(500);
    check(all(shown(), TipPlayer).length === 1, 'a found tip opens');
    await search('');
    check(window._sidebar.selected_item.title === 'Windows' && all(shown(), TipCard).length > 3,
        'clearing the search goes back to the page before it');
}

async function testNarrow(window) {
    window.unmaximize();
    window.set_default_size(360, 640);
    await sleep(700);
    check(window._split.collapsed, 'a narrow window shows one thing at a time');
    window._split.show_content = false;
    await sleep(500);
    await shot('narrow-sidebar');
    window._sidebar.emit('activated', 1);
    await sleep(600);
    const shown = () => window._pageView.visible_page;
    check(window._split.show_content && !looksWrong(shown()), `a narrow page looks right (${looksWrong(shown())})`);
    await shot('narrow-group');
    window.openTip('app-shortcut');
    await sleep(600);
    check(!looksWrong(shown()), `a narrow tip looks right (${looksWrong(shown())})`);
    await shot('narrow-tip');
    window._split.show_content = false;
    await sleep(500);
    window._search.text = 'picture';
    await sleep(900);
    check(window._split.show_content && window._searchPage.entry.get_mapped() &&
        window._searchPage.entry.text === 'picture' && !looksWrong(shown()), `narrow search shows results and its field (${looksWrong(shown())})`);
    await shot('narrow-search');
    window._searchPage.entry.text = '';
    await sleep(500);
}

async function testWelcome(app) {
    for (const touchpad of [true, false]) {
        let opened = null;
        const welcome = new WelcomeWindow(app, {touchpad, openTips: id => (opened = id ?? 'all')});
        welcome.present();
        /* eslint-disable no-await-in-loop */
        await sleep(900);
        const height = welcome.get_height();
        check(height <= 688, `the welcome fits below the top bar of a small screen (${height})`);
        const names = [];
        for (let i = 0; i < content.welcome.length; i++) {
            const page = welcome._carousel.get_nth_page(i);
            const playing = all(page, TipPicture).filter(picture => picture.playing);
            names.push(...playing.map(picture => picture.picture));
            check(!looksWrong(page), `page ${i + 1} of the welcome looks right (${looksWrong(page)})`);
            if (touchpad && all(page, TipPicture).some(picture => ['search', 'workspaces'].includes(picture.picture)))
                await shot(`welcome-touchpad-${i + 1}`);
            if (i === content.welcome.length - 1)
                break;
            welcome._next.emit('clicked');
            await sleep(800);
        }
        const [search, workspaces] = touchpad ? ['search', 'workspaces'] : ['search-keys', 'workspaces-scroll'];
        check(names.join() === `welcome,${search},window-picker,${workspaces},clipboard`,
            `only the page's own picture moves (${names.join()})`);
        const heights = all(welcome, TipCard).map(card => card.get_height());
        check(new Set(heights).size === 1, `the cards on the last page are as high (${heights})`);
        if (touchpad)
            welcome._next.emit('clicked');
        else
            all(welcome, TipCard)[0].emit('clicked');
        check(opened === (touchpad ? 'all' : content.welcome.at(-1).tips[0]), `the last page opens the app (${opened})`);
        await sleep(300);
        /* eslint-enable no-await-in-loop */
    }
}

async function run(app) {
    const display = Gdk.Display.get_default();
    Gtk.IconTheme.get_for_display(display).add_search_path(TIPS.get_child('icons').get_path());
    const provider = new Gtk.CssProvider();
    provider.load_from_file(TIPS.get_child('style.css'));
    Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

    const window = new TipsWindow(app);
    window.present();
    await sleep(1200);
    await testPages(window);
    await testTip(window);
    await testShellButtons(window);
    await testQuickTips(window);
    await testShortcuts(window);
    await testSearch(window);

    const style = Adw.StyleManager.get_default();
    style.color_scheme = Adw.ColorScheme.FORCE_DARK;
    window.openGroup(findTip('pip-snap').group.id);
    await sleep(600);
    await shot('dark-group');
    window.openTip('wallpaper-color');
    await sleep(1500);
    await shot('dark-tip');
    style.color_scheme = Adw.ColorScheme.DEFAULT;

    await testNarrow(window);
    window.close();
    await testWelcome(app);
    print('done');
}

const Driver = GObject.registerClass(class Driver extends Adw.Application {
    vfunc_activate() {
        this.hold();
        run(this).catch(e => print(`FAIL ${e.message}\n${e.stack}`)).finally(() => this.quit());
    }
});
await new Driver({application_id: 'org.gnome.Shell.Turtle.Tips'}).runAsync([]);
