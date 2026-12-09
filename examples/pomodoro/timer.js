// The Pomodoro timer itself: focus and break phases, no UI.
//
// Plain JavaScript (no GObject), so it reloads with the extension: edit it,
// then right-click the control → Reload Extension (or turn on Auto Reload).

export const Phase = {
    FOCUS: 'focus',
    SHORT_BREAK: 'short-break',
    LONG_BREAK: 'long-break',
};

export const PHASE_NAMES = {
    [Phase.FOCUS]: 'Focus',
    [Phase.SHORT_BREAK]: 'Short Break',
    [Phase.LONG_BREAK]: 'Long Break',
};

// A long break after this many focus sessions.
const SESSIONS_PER_LONG_BREAK = 4;

export class PomodoroTimer {
    /**
     * @param {object} durations - minutes per phase
     * @param {Function} onChange - called when anything changes
     * @param {Function} onPhaseEnd - (finished phase, next phase)
     */
    constructor(durations, onChange, onPhaseEnd) {
        this.durations = {...durations};
        this._onChange = onChange;
        this._onPhaseEnd = onPhaseEnd;
        this.phase = Phase.FOCUS;
        this.completed = 0;
        this.running = false;
        this._remainingMs = this.phaseLength();
        this._endsAt = 0;
    }

    phaseLength(phase = this.phase) {
        return Math.max(1, this.durations[phase] ?? 25) * 60 * 1000;
    }

    get remainingMs() {
        if (!this.running)
            return this._remainingMs;
        return Math.max(0, this._endsAt - Date.now());
    }

    // 0 at the start of the phase, 1 at its end.
    get progress() {
        return 1 - this.remainingMs / this.phaseLength();
    }

    start() {
        if (this.running)
            return;
        this.running = true;
        this._endsAt = Date.now() + this._remainingMs;
        this._onChange();
    }

    pause() {
        if (!this.running)
            return;
        this._remainingMs = this.remainingMs;
        this.running = false;
        this._onChange();
    }

    toggle() {
        if (this.running)
            this.pause();
        else
            this.start();
    }

    reset() {
        this.running = false;
        this.phase = Phase.FOCUS;
        this.completed = 0;
        this._remainingMs = this.phaseLength();
        this._onChange();
    }

    skip() {
        this._advance(false);
    }

    // Called every second while running.
    tick() {
        if (this.running && this.remainingMs <= 0)
            this._advance(true);
        else
            this._onChange();
    }

    _advance(finished) {
        const ended = this.phase;
        if (ended === Phase.FOCUS) {
            this.completed++;
            this.phase = this.completed % SESSIONS_PER_LONG_BREAK === 0
                ? Phase.LONG_BREAK : Phase.SHORT_BREAK;
        } else {
            this.phase = Phase.FOCUS;
        }
        this._remainingMs = this.phaseLength();
        if (this.running)
            this._endsAt = Date.now() + this._remainingMs;
        if (finished)
            this._onPhaseEnd(ended, this.phase);
        this._onChange();
    }

    setDuration(phase, minutes) {
        this.durations[phase] = minutes;
        if (phase === this.phase && !this.running)
            this._remainingMs = this.phaseLength();
        this._onChange();
    }

    // "24:15"
    get label() {
        const total = Math.ceil(this.remainingMs / 1000);
        const m = Math.floor(total / 60);
        const s = total % 60;
        return `${m}:${String(s).padStart(2, '0')}`;
    }

    // Saved in ctx.store, so a reload (or a restart) keeps the timer going.
    serialize() {
        return {
            phase: this.phase,
            completed: this.completed,
            running: this.running,
            remainingMs: this._remainingMs,
            endsAt: this._endsAt,
        };
    }

    restore(state) {
        if (!state || !Object.values(Phase).includes(state.phase))
            return;
        this.phase = state.phase;
        this.completed = state.completed ?? 0;
        this.running = !!state.running;
        this._remainingMs = state.remainingMs ?? this.phaseLength();
        this._endsAt = state.endsAt ?? 0;
        if (this.running && this._endsAt <= Date.now()) {
            this.running = false;
            this._remainingMs = this.phaseLength();
        }
    }
}
