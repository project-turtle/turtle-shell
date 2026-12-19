// Pomodoro Timer: an example Turtle Extension.
//
// Shows how to:
//  - register a Control (ctx.registerControl): a toggle with a menu, text
//    in the top bar ("24:15") and a status icon;
//  - draw a custom indicator (createIndicatorActor) with an St.DrawingArea;
//  - build its menu (buildMenu) and right-click settings
//    (getContextSettings, with a submenu);
//  - keep settings and state in ctx.store (survives reloads and restarts);
//  - run a timer with ctx.addInterval (removed by itself on disable);
//  - split code over several modules (timer.js) that all reload together.
//
// Try it: turtle-ext link examples/pomodoro, then right-click the control →
// Reload Extension after editing (or turn on Auto Reload).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {PHASE_NAMES, Phase, PomodoroTimer} from './timer.js';

const FOCUS_CHOICES = [15, 25, 50];
const DEFAULT_DURATIONS = {
    [Phase.FOCUS]: 25,
    [Phase.SHORT_BREAK]: 5,
    [Phase.LONG_BREAK]: 15,
};

// A ring that fills up as the phase goes by. Defined with plain
// GObject.registerClass: Turtle gives it a GType name of its own per
// revision, so reloading never clashes.
const ProgressRing = GObject.registerClass(
class ProgressRing extends St.DrawingArea {
    constructor(getState) {
        super({
            style_class: 'pomodoro-ring',
            width: 16,
            height: 16,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._getState = getState;
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const color = this.get_theme_node().get_foreground_color();
        const {progress, running, phase} = this._getState();
        const r = Math.min(w, h) / 2 - 1.5;
        cr.translate(w / 2, h / 2);
        cr.setLineWidth(2);
        // The track.
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, 0.35);
        cr.arc(0, 0, r, 0, 2 * Math.PI);
        cr.stroke();
        // What's done.
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, 1);
        const start = -Math.PI / 2;
        cr.arc(0, 0, r, start, start + 2 * Math.PI * Math.max(0.001, progress));
        cr.stroke();
        // A dot in the middle while a break runs.
        if (running && phase !== Phase.FOCUS) {
            cr.arc(0, 0, r / 3, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }
});

export default class PomodoroExtension {
    enable(ctx) {
        this._ctx = ctx;
        this._rings = new Set();
        const durations = {...DEFAULT_DURATIONS, ...ctx.store.get('durations', {})};
        this._timer = new PomodoroTimer(durations,
            () => this._sync(),
            (ended, next) => this._phaseEnded(ended, next));
        this._timer.restore(ctx.store.get('state'));

        this._control = ctx.registerControl({
            id: 'timer',
            name: 'Pomodoro',
            icon: 'icons/pomodoro-symbolic.svg',
            toggleable: true,
            hasMenu: true,
            hasShortText: true,
            hasStatusIcon: true,
            // A click starts / pauses; the middle button opens the menu.
            defaultCompactClick: 'toggle',
            placement: 'qs',
            activate: () => this._timer.toggle(),
            buildMenu: menu => this._buildMenu(menu),
            createIndicatorActor: () => this._createRing(),
            getContextSettings: () => this._contextSettings(),
        });
        this._sync();

        ctx.addInterval(1000, () => {
            if (this._timer.running)
                this._timer.tick();
        });
        ctx.log('Pomodoro enabled');
    }

    disable() {
        // Controls, the interval and store listeners go by themselves; the
        // timer state is saved so a reload carries on.
        this._ctx.store.set('state', this._timer.serialize());
        this._rings.clear();
        this._ctx = null;
        this._timer = null;
        this._control = null;
    }

    _createRing() {
        const ring = new ProgressRing(() => ({
            progress: this._timer?.progress ?? 0,
            running: this._timer?.running ?? false,
            phase: this._timer?.phase ?? Phase.FOCUS,
        }));
        this._rings.add(ring);
        ring.connect('destroy', () => this._rings.delete(ring));
        return ring;
    }

    _sync() {
        const timer = this._timer;
        const control = this._control;
        if (!timer || !control)
            return;
        control.active = timer.running;
        control.shortText = timer.label;
        control.title = PHASE_NAMES[timer.phase];
        control.subtitle = timer.running ? timer.label : `${timer.label} · Paused`;
        this._rings.forEach(ring => ring.queue_repaint());
        this._startItem?.setLabel(timer.running ? 'Pause' : 'Start');
        this._startItem?.setIcon(timer.running
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        this._sessionsLabel?.set_text(this._sessionsText());
        this._ctx?.store.set('state', timer.serialize());
    }

    _sessionsText() {
        const n = this._timer.completed;
        return n === 1 ? '1 focus session done' : `${n} focus sessions done`;
    }

    _buildMenu(menu) {
        this._startItem = menu.addItem(this._timer.running ? 'Pause' : 'Start',
            () => this._timer.toggle(), {
                icon: this._timer.running
                    ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic',
            });
        menu.addItem('Skip to Next Phase', () => this._timer.skip(),
            {icon: 'media-skip-forward-symbolic'});
        menu.addItem('Reset', () => this._timer.reset(), {icon: 'view-refresh-symbolic'});
        menu.addSeparator('Focus Length');
        menu.addRadioGroup(FOCUS_CHOICES.map(m => ({value: m, label: `${m} Minutes`})),
            this._timer.durations[Phase.FOCUS], m => this._setFocus(m));
        this._sessionsLabel = new St.Label({
            text: this._sessionsText(),
            style_class: 'pomodoro-sessions',
        });
        menu.addWidget(this._sessionsLabel);
    }

    _contextSettings() {
        return [
            {
                type: 'toggle',
                label: 'Notify When a Phase Ends',
                value: this._ctx.store.get('notify', true),
                onChange: on => this._ctx.store.set('notify', on),
            },
            // A row that expands in place, naming the current length.
            {
                type: 'submenu',
                label: `Focus Length: ${this._timer.durations[Phase.FOCUS]} Minutes`,
                entries: [{
                    type: 'radio',
                    value: this._timer.durations[Phase.FOCUS],
                    options: FOCUS_CHOICES.map(m => ({value: m, label: `${m} Minutes`})),
                    onChange: m => this._setFocus(m),
                }],
            },
        ];
    }

    _setFocus(minutes) {
        this._timer.setDuration(Phase.FOCUS, minutes);
        this._ctx.store.set('durations', this._timer.durations);
        // The menu's radio group and the right-click menu show the new
        // length.
        this._control.rebuildMenu();
        this._control.notifyContextSettingsChanged();
    }

    _phaseEnded(ended, next) {
        if (this._ctx.store.get('notify', true)) {
            this._ctx.notify(`${PHASE_NAMES[ended]} is over`,
                `Next: ${PHASE_NAMES[next]} (${this._timer.durations[next]} min)`);
        }
        this._ctx.log(`${ended} → ${next}`);
    }
}
