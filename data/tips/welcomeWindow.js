// turtle-shell: the short welcome Tips opens with on the first login. Its
// pages are "welcome" in tips.json. The last one leads to the rest.

import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {content, findTip} from './content.js';
import {TipPicture} from './tipPicture.js';
import {TipCard, TipSteps, mayAnimate} from './tipWidgets.js';

// (its picture sets the height: four steps below it still fit a 1280x720 screen)
const WIDTH = 560;
const PICTURE_HEIGHT = WIDTH * 9 / 16;

export const WelcomeWindow = GObject.registerClass(class WelcomeWindow extends Adw.ApplicationWindow {
    /**
     * @param {Gtk.Application} application
     * @param {object} params
     * @param {boolean} params.touchpad - whether to show swipes
     * @param {Function} params.openTips - shows the whole app, on a tip when it gets one's id
     */
    constructor(application, {touchpad, openTips}) {
        super({application, title: 'Tips', resizable: false, default_width: WIDTH});
        this._openTips = tip => {
            openTips(tip);
            this.close();
        };

        this._carousel = new Adw.Carousel({allow_scroll_wheel: false, vexpand: true});
        this._pictures = content.welcome.map(page => this._addPage(
            touchpad ? page : {...page, ...page.withoutTouchpad}));

        this._back = new Gtk.Button({css_classes: ['pill']});
        this._back.connect('clicked', () => this._go(this._index ? this._index - 1 : this._carousel.n_pages - 1));
        this._next = new Gtk.Button({css_classes: ['pill', 'suggested-action']});
        this._next.connect('clicked', () => {
            if (this._index < this._carousel.n_pages - 1)
                this._go(this._index + 1);
            else
                this._openTips();
        });
        const bar = new Gtk.CenterBox({
            start_widget: this._back,
            center_widget: new Adw.CarouselIndicatorDots({carousel: this._carousel}),
            end_widget: this._next,
            css_classes: ['welcome-bar'],
        });

        const view = new Adw.ToolbarView({content: this._carousel});
        view.add_top_bar(new Adw.HeaderBar());
        view.add_bottom_bar(bar);
        this.content = view;
        this.default_widget = this._next;

        // (page-changed waits for the slide to end)
        this._carousel.connect('page-changed', (_carousel, index) => this._onPage(index));
        this._onPage(0);
        this._next.grab_focus();
    }

    _addPage({picture: name, title, about, steps, tips}) {
        const page = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, hexpand: true, width_request: WIDTH});
        const words = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 5, css_classes: ['welcome-page']});
        const align = steps ? {xalign: 0} : {justify: Gtk.Justification.CENTER};
        words.append(new Gtk.Label({label: title, wrap: true, css_classes: ['title-1'], ...align}));
        if (about)
            words.append(new Gtk.Label({label: about, wrap: true, css_classes: ['dimmed'], ...align}));

        let picture = null;
        if (name) {
            picture = new TipPicture({picture: name, css_classes: ['welcome-picture']});
            page.append(picture);
        } else {
            // (this spacing makes the three equally wide)
            const cards = new Gtk.Box({
                spacing: 10, homogeneous: true,
                margin_start: 18, margin_end: 18, height_request: PICTURE_HEIGHT,
                css_classes: ['welcome-cards'],
            });
            for (const id of tips) {
                const card = new TipCard(findTip(id).tip, {about: false});
                card.valign = Gtk.Align.END;
                card.connect('clicked', () => this._openTips(id));
                cards.append(card);
            }
            page.append(cards);
        }
        if (steps) {
            const list = new TipSteps(steps, picture);
            list.margin_top = 8;
            words.append(list);
        }
        page.append(words);
        this._carousel.append(page);
        return picture;
    }

    _go(index) {
        this._carousel.scroll_to(this._carousel.get_nth_page(index), mayAnimate());
        this._onPage(index);
    }

    // Only the picture on this page moves.
    _onPage(index) {
        if (index === this._index)
            return;
        this._index = index;
        this._pictures.forEach((picture, i) => {
            if (i === index && mayAnimate())
                picture?.play(0);
            else
                picture?.showStill();
        });
        const last = index === this._carousel.n_pages - 1;
        this._back.label = index ? 'Back' : 'Skip';
        this._next.label = last ? 'Open Tips' : index ? 'Next' : 'Start';
    }
});
