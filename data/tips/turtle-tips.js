#!/usr/bin/env -S gjs -m
// turtle-shell: Tips, an app that shows what Turtle Shell can do.
//
//   turtle-tips                   the app (or its open window)
//   turtle-tips --tip pip-snap    the app, on that tip
//   turtle-tips --welcome         the short welcome (the shell opens it on
//                                 the first login, js/ui/turtle/tips.js)
//
// From a checkout, without installing: gjs -m data/tips/turtle-tips.js
//
//   tips.json          every text, and which tips there are (content.js)
//   pictures/          their pictures, drawn by make-pictures.py (tipPicture.js)
//   tipsWindow.js      the app's window and pages, made of tipWidgets.js
//   welcomeWindow.js   the welcome
//   shellService.js    asking the shell to open Spotlight and Settings

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {findTip} from './content.js';
import {hasTouchpad} from './shellService.js';
import {TipsWindow} from './tipsWindow.js';
import {WelcomeWindow} from './welcomeWindow.js';

const APP_ID = 'org.gnome.Shell.Turtle.Tips';
const FOLDER = Gio.File.new_for_uri(import.meta.url).get_parent();

const TipsApp = GObject.registerClass(class TipsApp extends Adw.Application {
    constructor() {
        super({application_id: APP_ID, flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});
        const option = (name, arg, description, argDescription = null) =>
            this.add_main_option(name, 0, GLib.OptionFlags.NONE, arg, description, argDescription);
        option('welcome', GLib.OptionArg.NONE, 'Show the welcome');
        option('tip', GLib.OptionArg.STRING, 'Show a tip', 'ID');
    }

    vfunc_startup() {
        super.vfunc_startup();
        const display = Gdk.Display.get_default();
        Gtk.IconTheme.get_for_display(display).add_search_path(FOLDER.get_child('icons').get_path());
        const provider = new Gtk.CssProvider();
        provider.load_from_file(FOLDER.get_child('style.css'));
        Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

        const quit = new Gio.SimpleAction({name: 'quit'});
        quit.connect('activate', () => this.quit());
        this.add_action(quit);
        this.set_accels_for_action('app.quit', ['<Control>q']);
        this.set_accels_for_action('window.close', ['<Control>w']);
    }

    vfunc_command_line(commandLine) {
        const options = commandLine.get_options_dict();
        const tip = options.lookup('tip', 's');
        if (options.contains('welcome'))
            this._showWelcome();
        else
            this._showTips(findTip(tip) ? tip : null);
        return 0;
    }

    _windowOf(type) {
        return this.get_windows().find(window => window instanceof type);
    }

    _showTips(tip = null) {
        const window = this._windowOf(TipsWindow) ?? new TipsWindow(this);
        if (tip)
            window.openTip(tip);
        window.present();
    }

    async _showWelcome() {
        this.hold();
        const touchpad = await hasTouchpad();
        const window = this._windowOf(WelcomeWindow) ??
            new WelcomeWindow(this, {touchpad, openTips: tip => this._showTips(tip)});
        window.present();
        this.release();
    }
});

GLib.set_prgname(APP_ID);
GLib.set_application_name('Tips');
System.exit(await new TipsApp().runAsync([System.programInvocationName, ...ARGV]));
