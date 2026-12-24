#!/usr/bin/env -S gjs -m
// turtle-shell: shows the Tips pictures in a window, to look at them while
// drawing (make-pictures.py). For developers; not installed.
//
//   gjs -m data/tips/view-pictures.js [name...]
//
// The numbers under a picture are its steps: the one being shown lights up,
// and clicking one plays from there. The buttons on top pause them all and
// switch between light and dark.

import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {TipPicture, getPictures} from './tipPicture.js';

Adw.init();

const names = ARGV.length ? ARGV : Object.keys(getPictures());
const loop = new GLib.MainLoop(null, false);
const pictures = [];

function card(name) {
    const picture = new TipPicture({picture: name, overflow: Gtk.Overflow.HIDDEN, css_classes: ['card']});
    pictures.push(picture);

    const row = new Gtk.Box({spacing: 6});
    row.append(new Gtk.Label({label: name, xalign: 0, hexpand: true, css_classes: ['heading']}));
    const buttons = getPictures()[name].steps.map((_start, i) => {
        const button = new Gtk.Button({label: `${i + 1}`, css_classes: ['circular']});
        button.connect('clicked', () => picture.play(i));
        row.append(button);
        return button;
    });
    const light = () => buttons.forEach((button, i) =>
        button[i === picture.step ? 'add_css_class' : 'remove_css_class']('suggested-action'));
    picture.connect('notify::step', light);
    light();

    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6, width_request: 320});
    box.append(picture);
    box.append(row);
    return box;
}

const grid = new Gtk.FlowBox({
    selection_mode: Gtk.SelectionMode.NONE,
    max_children_per_line: 3,
    column_spacing: 18, row_spacing: 18,
    margin_top: 18, margin_bottom: 18, margin_start: 18, margin_end: 18,
    valign: Gtk.Align.START,
});
names.forEach(name => grid.append(card(name)));

const play = new Gtk.ToggleButton({icon_name: 'media-playback-pause-symbolic', tooltip_text: 'Pause'});
play.connect('toggled', () => pictures.forEach(p => (play.active ? p.pause() : p.play())));
const dark = new Gtk.ToggleButton({icon_name: 'weather-clear-night-symbolic', tooltip_text: 'Light or dark'});
const style = Adw.StyleManager.get_default();
dark.connect('clicked', () => {
    style.color_scheme = style.dark ? Adw.ColorScheme.FORCE_LIGHT : Adw.ColorScheme.FORCE_DARK;
});

const header = new Adw.HeaderBar();
header.pack_start(play);
header.pack_end(dark);
const view = new Adw.ToolbarView({content: new Gtk.ScrolledWindow({child: grid})});
view.add_top_bar(header);

const window = new Adw.Window({title: 'Tips pictures', content: view, default_width: 1080, default_height: 800});
window.connect('close-request', () => {
    loop.quit();
    return false;
});

// Hold still for people who turned animations off, like the Tips app will.
if (Adw.get_enable_animations(window))
    pictures.forEach(p => p.play());
else
    play.active = true;
window.present();
loop.run();
