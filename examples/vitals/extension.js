// System Vitals: a Turtle Extension showing CPU, GPU, memory, network,
// power, temperature and disk activity in the top bar, with every sensor
// in its menu (like the Vitals GNOME extension).
//
// The top bar part is one custom indicator (createIndicatorActor) made of
// Cairo-drawn blocks (meters.js); the numbers come from /proc and /sys
// (sensors.js), read asynchronously every couple of seconds. What only the
// menu shows is read while the menu is open.
//
// Try it: turtle-ext link examples/vitals

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Format from './format.js';
import {
    Colors,
    CoreGraph,
    EmptyBlock,
    GaugeBlock,
    MeterBlock,
    RateBlock,
    StackBlock,
    ValueBlock,
    alertColor
} from './meters.js';
import {Sensors} from './sensors.js';

// What the top bar can show, in order.
const BLOCKS = ['cpu', 'cpuTemp', 'gpu', 'gpuTemp', 'memory', 'network', 'disk', 'power'];
const BLOCK_NAMES = {
    cpu: 'CPU',
    cpuTemp: 'CPU Temperature',
    gpu: 'GPU',
    gpuTemp: 'GPU Temperature',
    memory: 'Memory',
    network: 'Network',
    disk: 'Disk Activity',
    power: 'Power',
};

// How CPU, GPU and memory show.
const STYLES = [
    {value: 'bar', label: 'Bars'},
    {value: 'value', label: 'Value'},
    {value: 'precise', label: 'Precise Value'},
    {value: 'gauge', label: 'Gauge'},
];

const CPU_MODES = [
    {value: 'overall', label: 'Overall'},
    {value: 'cores', label: 'Per Core'},
];

const DEFAULTS = {
    show: {
        cpu: true,
        cpuTemp: true,
        gpu: true,
        gpuTemp: true,
        memory: true,
        network: true,
        disk: false,
        power: true,
    },
    style: 'bar',
    // Per core: a bar each; as a value, 100% is one core.
    cpuMode: 'overall',
    colors: true,
    swapBar: true,
    pressureDot: true,
    netUnits: 'bits', // 'bytes'
    tempUnit: 'c', // 'f'
    interval: 2,
};

const INTERVALS = [1, 2, 5];

// Memory pressure (PSI, % of the last 10 s some/all tasks waited for
// memory) → the dot's color.
function pressureColor(pressure) {
    if (!pressure)
        return null;
    if (pressure.some < 5)
        return Colors.green;
    if (pressure.some < 20 && pressure.full < 5)
        return Colors.yellow;
    return Colors.red;
}

function pressureText(pressure) {
    if (!pressure)
        return '—';
    const state = pressure.some < 5 ? 'Low' : pressure.some < 20 && pressure.full < 5 ? 'Moderate' : 'High';
    return `${state} (${pressure.some.toFixed(1)}% / ${pressure.full.toFixed(1)}%)`;
}

// hwmon chip names people know.
const CHIP_NAMES = {
    coretemp: 'CPU', k10temp: 'CPU', zenpower: 'CPU', cpu_thermal: 'CPU',
    amdgpu: 'GPU', radeon: 'GPU', nouveau: 'GPU', i915: 'GPU', xe: 'GPU',
    nvme: 'NVMe', drivetemp: 'Disk', acpitz: 'ACPI', iwlwifi_1: 'Wi-Fi',
    thinkpad: 'ThinkPad', dell_smm: 'Dell', asus: 'ASUS', BAT0: 'Battery',
};

export default class VitalsExtension {
    enable(ctx) {
        this._ctx = ctx;
        ctx.loadStylesheet('stylesheet.css');
        const saved = ctx.store.get('settings', {});
        this._settings = {...DEFAULTS, ...saved, show: {...DEFAULTS.show, ...saved.show}};
        this._sensors = new Sensors();
        this._snapshot = null;
        this._bars = new Set();
        this._rows = new Map();
        this._settingItems = new Map();

        this._control = ctx.registerControl({
            id: 'vitals',
            name: 'System Vitals',
            icon: 'icons/vitals-symbolic.svg',
            hasMenu: true,
            placement: 'panel',
            createIndicatorActor: () => this._createBar(),
            buildMenu: menu => this._buildMenu(menu),
            getContextSettings: () => this._contextSettings(),
        });

        this._startTimer();
        // Rates need two samples: a second one right away.
        this._refresh();
        ctx.addTimeout(400, () => this._refresh());
    }

    disable() {
        // The control, the timers and the stylesheet go by themselves.
        this._bars.clear();
        this._rows.clear();
        this._settingItems.clear();
        this._summary = null;
        this._ctx = null;
        this._control = null;
        this._sensors = null;
    }

    // --- Sampling ---

    _startTimer() {
        if (this._timer)
            this._ctx.removeTimeout(this._timer);
        this._timer = this._ctx.addInterval(this._settings.interval * 1000, () => {
            this._refresh();
        });
    }

    async _refresh() {
        const sensors = this._sensors;
        if (!sensors)
            return;
        const detail = !!this._summary?.mapped || !this._snapshot?.sensors;
        const snapshot = await sensors.sample({detail});
        if (!snapshot || sensors !== this._sensors)
            return;
        // Keep the menu-only values between detailed samples.
        this._snapshot = {...this._snapshot, ...snapshot};
        this._sync();
    }

    _sync() {
        const s = this._snapshot;
        if (!s || !this._control)
            return;
        for (const bar of this._bars)
            bar.get_children().forEach(block => block.update());
        const mem = s.mem.total ? s.mem.used / s.mem.total : 0;
        this._control.subtitle = `CPU ${Format.percent(s.cpu.total)} · RAM ${Format.percent(mem)}`;
        if (this._summary?.mapped)
            this._syncMenu();
    }

    // --- The top bar ---

    _available(key) {
        const sensors = this._sensors;
        switch (key) {
        case 'gpu':
            return sensors.hasGpu;
        case 'cpuTemp':
            return sensors.hasTemperature;
        case 'gpuTemp':
            return sensors.hasGpu &&
                (!!sensors.gpus[0].temp || sensors.gpus[0].source === 'nvidia-smi');
        case 'power':
            return sensors.hasPower;
        default:
            return true;
        }
    }

    _createBar() {
        const bar = new St.BoxLayout({
            style_class: 'vitals-bar',
            y_align: Clutter.ActorAlign.FILL,
        });
        this._fillBar(bar);
        this._bars.add(bar);
        bar.connect('destroy', () => this._bars.delete(bar));
        return bar;
    }

    _fillBar(bar) {
        bar.destroy_all_children();
        const shown = BLOCKS.filter(key => this._settings.show[key] && this._available(key));
        // As values, a temperature shown with its usage joins it ("CPU" over
        // "7% 40°"); otherwise it's on its own ("CPU°C" over "40°").
        const joined = ['value', 'precise'].includes(this._settings.style)
            ? shown.filter(key => key.endsWith('Temp') && shown.includes(key.slice(0, -4)))
            : [];
        for (const key of shown) {
            if (!joined.includes(key))
                bar.add_child(this._makeBlock(key, {withTemp: joined.includes(`${key}Temp`)}));
        }
        // Nothing chosen: a sign, so the control can still be found.
        if (bar.get_n_children() === 0)
            bar.add_child(new EmptyBlock());
    }

    /**
     * A usage meter (CPU, GPU, memory) in the chosen style.
     *
     * @param {object} params
     * @param {string} params.label - 'CPU'
     * @param {Function} params.fraction - () → 0..1 (fills, gauges, colors)
     * @param {Function} [params.percent] - () → the value shown (100 per
     *   core can go past 100), fraction × 100 by default
     * @param {Function} [params.maxPercent] - () → the largest value
     * @param {Function} params.bars - () → {bars, gap} of the bars style
     * @param {Function} [params.temp] - () → °C or null, shown after the
     *   value (value styles only)
     * @param {Function} [params.dot] - () → a color or null
     * @returns {Clutter.Actor}
     */
    _usageBlock({label, fraction, percent, maxPercent, bars, temp, dot}) {
        const settings = this._settings;
        const common = () => ({
            label,
            dot: dot?.() ?? null,
            colors: settings.colors,
        });
        switch (settings.style) {
        case 'value':
        case 'precise': {
            const digits = settings.style === 'precise' ? 1 : 0;
            const text = p => `${p.toFixed(digits)}%`;
            return new ValueBlock(() => ({
                ...common(),
                ...(temp ? {temp: this._tempText(temp()), tempTemplate: this._tempTemplate()} : {}),
                caption: label,
                value: text(percent?.() ?? fraction() * 100),
                template: text(maxPercent?.() ?? 100).replace(/\d/g, '8'),
                color: settings.colors ? alertColor(fraction()) : null,
            }));
        }
        case 'gauge':
            return new GaugeBlock(() => ({...common(), value: fraction()}));
        default:
            return new MeterBlock(() => ({...common(), ...bars()}));
        }
    }

    _tempText(celsius) {
        return Format.temp(celsius, this._settings.tempUnit, {short: true});
    }

    _tempTemplate() {
        return this._settings.tempUnit === 'f' ? '188°' : '88°';
    }

    // "CPU°C" over "40°".
    _tempBlock(label, celsius) {
        return new StackBlock(() => ({
            caption: `${label}°${this._settings.tempUnit === 'f' ? 'F' : 'C'}`,
            value: this._tempText(celsius()),
            template: this._tempTemplate(),
        }));
    }

    _makeBlock(key, {withTemp = false} = {}) {
        const snap = () => this._snapshot;
        const cpuTemp = () => snap()?.cpu.temp ?? null;
        const gpuTemp = () => snap()?.gpu?.temp ?? null;
        const settings = this._settings;
        const units = () => settings.netUnits;
        switch (key) {
        case 'cpu': {
            const cores = () => snap()?.cpu.cores ?? [];
            const perCore = () => settings.cpuMode === 'cores' && cores().length > 1;
            return this._usageBlock({
                label: 'CPU',
                fraction: () => snap()?.cpu.total ?? 0,
                // Per core, 100% is one core.
                percent: () => (perCore()
                    ? cores().reduce((a, b) => a + b, 0)
                    : snap()?.cpu.total ?? 0) * 100,
                maxPercent: () => (perCore() ? cores().length : 1) * 100,
                bars: () => {
                    if (!perCore())
                        return {bars: [{value: snap()?.cpu.total ?? 0}]};
                    const many = cores().length > 8;
                    return {
                        gap: many ? 1.5 : 2,
                        bars: cores().map(value => ({value, slim: true, width: many ? 3 : 4})),
                    };
                },
                temp: withTemp ? cpuTemp : null,
            });
        }
        case 'gpu':
            return this._usageBlock({
                label: 'GPU',
                fraction: () => snap()?.gpu?.busy ?? 0,
                bars: () => ({bars: [{value: snap()?.gpu?.busy ?? 0}]}),
                temp: withTemp ? gpuTemp : null,
            });
        case 'cpuTemp':
            return this._tempBlock('CPU', cpuTemp);
        case 'gpuTemp':
            return this._tempBlock('GPU', gpuTemp);
        case 'memory': {
            const mem = () => snap()?.mem;
            const used = () => (mem()?.total ? mem().used / mem().total : 0);
            return this._usageBlock({
                label: 'RAM',
                fraction: used,
                bars: () => {
                    const bars = [{value: used()}];
                    if (settings.swapBar && mem()?.swapTotal > 0)
                        bars.push({value: mem().swapUsed / mem().swapTotal, slim: true});
                    return {bars};
                },
                dot: () => (settings.pressureDot && this._sensors.hasPressure
                    ? pressureColor(mem()?.pressure) ?? Colors.green : null),
            });
        }
        case 'network':
            return new RateBlock(() => {
                const net = snap()?.net;
                return {
                    lines: [
                        {prefix: '↑', text: Format.rateShort(net?.up ?? 0, units())},
                        {prefix: '↓', text: Format.rateShort(net?.down ?? 0, units())},
                    ],
                    template: units() === 'bits' ? '888Mb' : '888MB',
                    prefixGap: 1,
                };
            });
        case 'disk':
            return new RateBlock(() => {
                const disk = snap()?.disk;
                return {
                    lines: [
                        {prefix: 'R', text: Format.rateShort(disk?.read ?? 0, 'bytes')},
                        {prefix: 'W', text: Format.rateShort(disk?.write ?? 0, 'bytes')},
                    ],
                    template: '888MB',
                    prefixGap: 3,
                };
            });
        case 'power':
            return new StackBlock(() => this._powerModel());
        }
        return new EmptyBlock();
    }

    // The power drawn: the battery's rate when it has one, else the CPU
    // package (RAPL) plus the GPU.
    _powerModel() {
        const power = this._snapshot?.power;
        const battery = power?.battery;
        const model = (value, caption = 'PWR') =>
            ({caption, value: value === null ? '—' : Format.wattsShort(value), template: '88.8W'});
        if (battery && battery.watts > 0.05)
            return model(battery.watts, battery.charging ? 'CHG' : 'PWR');
        const parts = [power?.cpuWatts, power?.gpuWatts].filter(w => w !== null && w !== undefined);
        if (parts.length)
            return model(parts.reduce((a, b) => a + b, 0));
        return model(battery ? 0 : null);
    }

    // --- Settings ---

    _set(key, value) {
        if (key.startsWith('show.'))
            this._settings.show = {...this._settings.show, [key.slice(5)]: value};
        else
            this._settings[key] = value;
        this._ctx.store.set('settings', this._settings);
        if (key === 'interval')
            this._startTimer();
        for (const bar of this._bars)
            this._fillBar(bar);
        this._sync();
        // The other place showing this setting follows.
        this._settingItems.get(key)?.(value);
        this._control.notifyContextSettingsChanged();
        if (['tempUnit', 'netUnits', 'colors'].includes(key))
            this._syncMenu();
    }

    _get(key) {
        return key.startsWith('show.') ? this._settings.show[key.slice(5)] : this._settings[key];
    }

    // What can be shown in the top bar (on this machine).
    _showKeys() {
        return BLOCKS.filter(key => this._available(key));
    }

    _contextSettings() {
        return [
            {type: 'separator', label: 'Show in Top Bar'},
            ...this._showKeys().map(key => ({
                type: 'toggle',
                label: BLOCK_NAMES[key],
                value: this._settings.show[key],
                onChange: on => this._set(`show.${key}`, on),
            })),
            {
                type: 'radio',
                label: 'Style',
                value: this._settings.style,
                options: STYLES,
                onChange: v => this._set('style', v),
            },
            {
                type: 'radio',
                label: 'CPU Usage',
                value: this._settings.cpuMode,
                options: CPU_MODES,
                onChange: v => this._set('cpuMode', v),
            },
        ];
    }

    // --- The menu ---

    _buildMenu(menu) {
        this._rows.clear();
        this._settingItems.clear();

        // At the top: every core's usage (its being on screen also means
        // the menu is open: menu-only values are read then).
        const summary = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'vitals-summary',
            x_expand: true,
        });
        this._summaryLabel = new St.Label({style_class: 'vitals-summary-label'});
        this._coreGraph = new CoreGraph(() => this._snapshot?.cpu.cores ?? [],
            () => this._settings.colors);
        summary.add_child(this._summaryLabel);
        summary.add_child(this._coreGraph);
        menu.addWidget(summary);
        this._summary = summary;
        summary.connect('notify::mapped', () => {
            if (summary.mapped) {
                this._syncMenu();
                this._refresh();
            }
        });
        summary.connect('destroy', () => {
            if (this._summary === summary)
                this._summary = null;
        });

        const sensors = this._sensors;
        const row = (builder, key, label) => this._row(builder, key, label);

        menu.addSubMenu('Processor', b => {
            row(b, 'cpu.usage', 'Usage');
            row(b, 'cpu.freq', 'Frequency');
            row(b, 'cpu.maxFreq', 'Fastest Core');
            if (sensors.hasTemperature)
                row(b, 'cpu.temp', 'Temperature');
            row(b, 'cpu.load', 'Load (1, 5, 15 min)');
            row(b, 'cpu.cores', 'Cores');
        }, {icon: 'computer-symbolic'});

        menu.addSubMenu('Memory', b => {
            row(b, 'mem.usage', 'Usage');
            row(b, 'mem.used', 'Used');
            row(b, 'mem.available', 'Available');
            row(b, 'mem.cached', 'Cached');
            row(b, 'mem.total', 'Total');
            row(b, 'mem.swap', 'Swap');
            if (sensors.hasPressure)
                row(b, 'mem.pressure', 'Pressure (some / full)');
        }, {icon: 'drive-multidisk-symbolic'});

        if (sensors.hasGpu) {
            menu.addSubMenu('Graphics', b => {
                row(b, 'gpu.name', 'Device');
                row(b, 'gpu.usage', 'Usage');
                row(b, 'gpu.vram', 'Video Memory');
                row(b, 'gpu.temp', 'Temperature');
                row(b, 'gpu.power', 'Power');
            }, {icon: 'video-display-symbolic'});
        }

        menu.addSubMenu('Network', b => {
            row(b, 'net.down', 'Download');
            row(b, 'net.up', 'Upload');
            row(b, 'net.totalDown', 'Received');
            row(b, 'net.totalUp', 'Sent');
            row(b, 'net.wifi', 'Wi-Fi Signal');
        }, {icon: 'network-transmit-receive-symbolic'});

        menu.addSubMenu('Storage', b => {
            row(b, 'disk.read', 'Read');
            row(b, 'disk.write', 'Write');
            row(b, 'disk.free', 'Free on /');
            row(b, 'disk.size', 'Size of /');
        }, {icon: 'drive-harddisk-symbolic'});

        if (sensors.hasPower) {
            menu.addSubMenu('Power', b => {
                if (sensors.hasBattery) {
                    row(b, 'bat.level', 'Battery');
                    row(b, 'bat.status', 'State');
                    row(b, 'bat.rate', 'Rate');
                    row(b, 'bat.time', 'Time Left');
                    row(b, 'bat.energy', 'Energy');
                    row(b, 'bat.health', 'Health');
                    row(b, 'bat.cycles', 'Cycles');
                }
                if (sensors.hasRapl)
                    row(b, 'pwr.cpu', 'CPU Package');
                if (sensors.gpus.some(g => g.power) || sensors.gpus.some(g => g.source === 'nvidia-smi'))
                    row(b, 'pwr.gpu', 'GPU');
            }, {icon: 'battery-level-80-symbolic'});
        }

        const chips = sensors.chips;
        if (chips.length) {
            menu.addSubMenu('Sensors', b => {
                for (const type of ['temp', 'fan', 'voltage']) {
                    const list = this._sensorList(type);
                    if (!list.length)
                        continue;
                    b.addSeparator({temp: 'Temperatures', fan: 'Fans', voltage: 'Voltages'}[type]);
                    list.forEach(({key, label}) => row(b, `sensor:${key}`, label));
                }
            }, {icon: 'power-profile-performance-symbolic'});
        }

        menu.addSubMenu('System', b => {
            row(b, 'sys.uptime', 'Uptime');
            row(b, 'sys.processes', 'Processes (running / all)');
            row(b, 'sys.load', 'Load Average');
        }, {icon: 'system-run-symbolic'});

        menu.addSubMenu('Top Bar', b => this._buildSettings(b),
            {icon: 'preferences-system-symbolic'});

        const monitor = Shell.AppSystem.get_default().lookup_app('org.gnome.SystemMonitor.desktop');
        if (monitor)
            menu.setFooterAction('System Monitor', () => monitor.activate());

        this._syncMenu();
    }

    // Every hwmon sensor of a type, named after its chip ("CPU Tctl",
    // "NVMe 2 Composite").
    _sensorList(type) {
        const counts = new Map();
        const out = [];
        for (const chip of this._sensors.chips) {
            const sensors = chip.sensors.filter(s => s.type === type);
            if (!sensors.length)
                continue;
            const base = CHIP_NAMES[chip.chip] ?? (/phy\d/.test(chip.chip) ? 'Wi-Fi' : chip.chip);
            const n = (counts.get(base) ?? 0) + 1;
            counts.set(base, n);
            const name = n > 1 ? `${base} ${n}` : base;
            for (const s of sensors)
                out.push({key: s.path, label: `${name} ${s.label}`});
        }
        return out;
    }

    _row(builder, key, label) {
        const box = new St.BoxLayout({style_class: 'vitals-row', x_expand: true});
        box.add_child(new St.Label({
            text: label,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const value = new St.Label({
            text: '—',
            style_class: 'vitals-row-value',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(value);
        builder.addWidget(box);
        this._rows.set(key, value);
    }

    _buildSettings(b) {
        for (const key of this._showKeys()) {
            const item = b.addToggle(`Show ${BLOCK_NAMES[key]}`, this._settings.show[key],
                on => this._set(`show.${key}`, on));
            this._settingItems.set(`show.${key}`, v => item.setToggleState(v));
        }
        const toggle = (key, label) => {
            const item = b.addToggle(label, this._get(key), on => this._set(key, on));
            this._settingItems.set(key, v => item.setToggleState(v));
        };
        b.addSeparator();
        toggle('colors', 'Colors');
        toggle('swapBar', 'Swap Bar Next to Memory');
        if (this._sensors.hasPressure)
            toggle('pressureDot', 'Memory Pressure Dot');
        const radio = (key, title, options) => {
            b.addSeparator(title);
            const group = b.addRadioGroup(options, this._get(key), v => this._set(key, v));
            this._settingItems.set(key, v => group.setActive(v));
        };
        radio('style', 'Style', STYLES);
        radio('cpuMode', 'CPU Usage', CPU_MODES);
        radio('netUnits', 'Network Units', [
            {value: 'bits', label: 'Bits (Kb/s)'},
            {value: 'bytes', label: 'Bytes (KB/s)'},
        ]);
        radio('tempUnit', 'Temperature', [
            {value: 'c', label: 'Celsius'},
            {value: 'f', label: 'Fahrenheit'},
        ]);
        radio('interval', 'Update Every', INTERVALS.map(sec => ({
            value: sec,
            label: sec === 1 ? '1 Second' : `${sec} Seconds`,
        })));
    }

    _syncMenu() {
        const s = this._snapshot;
        if (!s || !this._rows.size)
            return;
        const unit = this._settings.tempUnit;
        const units = this._settings.netUnits;
        const {cpu, mem, net, disk, gpu, power} = s;
        const battery = power.battery;
        const values = {
            'cpu.usage': Format.percent(cpu.total),
            'cpu.freq': s.cpuFreq ? Format.mhz(s.cpuFreq.avg) : '—',
            'cpu.maxFreq': s.cpuFreq ? Format.mhz(s.cpuFreq.max) : '—',
            'cpu.temp': Format.temp(cpu.temp, unit),
            'cpu.load': s.load ? s.load.map(l => l.toFixed(2)).join(', ') : '—',
            'cpu.cores': String(cpu.cores.length),
            'mem.usage': Format.percent(mem.total ? mem.used / mem.total : 0),
            'mem.used': Format.bytes(mem.used),
            'mem.available': Format.bytes(mem.available),
            'mem.cached': Format.bytes(mem.cached),
            'mem.total': Format.bytes(mem.total),
            'mem.swap': mem.swapTotal
                ? `${Format.bytes(mem.swapUsed)} of ${Format.bytes(mem.swapTotal)}` : 'None',
            'mem.pressure': pressureText(mem.pressure),
            'gpu.name': gpu ? `${gpu.name}${gpu.suspended ? ' (asleep)' : ''}` : '—',
            'gpu.usage': gpu ? Format.percent(gpu.busy) : '—',
            'gpu.vram': gpu?.vramUsed !== null && gpu?.vramTotal
                ? `${Format.bytes(gpu.vramUsed)} of ${Format.bytes(gpu.vramTotal)}` : '—',
            'gpu.temp': Format.temp(gpu?.temp, unit),
            'gpu.power': Format.wattsLong(gpu?.watts),
            'net.down': Format.rateLong(net.down, units),
            'net.up': Format.rateLong(net.up, units),
            'net.totalDown': Format.bytes(net.totalDown),
            'net.totalUp': Format.bytes(net.totalUp),
            'net.wifi': s.wifi ? `${Format.percent(s.wifi.quality)} (${s.wifi.iface})` : '—',
            'disk.read': Format.rateLong(disk.read, 'bytes'),
            'disk.write': Format.rateLong(disk.write, 'bytes'),
            'disk.free': s.rootFs ? Format.bytes(s.rootFs.free) : '—',
            'disk.size': s.rootFs ? Format.bytes(s.rootFs.size) : '—',
            'bat.level': battery ? Format.percent(battery.percent) : '—',
            'bat.status': battery?.status ?? '—',
            'bat.rate': Format.wattsLong(battery?.watts),
            'bat.time': battery?.charging
                ? `${Format.duration(battery.secondsLeft)} to full`
                : Format.duration(battery?.secondsLeft),
            'bat.energy': battery
                ? `${battery.energyNow.toFixed(1)} of ${battery.energyFull.toFixed(1)} Wh` : '—',
            'bat.health': battery?.health ? Format.percent(battery.health) : '—',
            'bat.cycles': battery?.cycles ? String(battery.cycles) : '—',
            'pwr.cpu': Format.wattsLong(power.cpuWatts),
            'pwr.gpu': Format.wattsLong(power.gpuWatts),
            'sys.uptime': Format.duration(s.uptime),
            'sys.processes': s.processes ? `${s.processes.running} / ${s.processes.total}` : '—',
            'sys.load': s.load ? s.load[0].toFixed(2) : '—',
        };
        for (const sensor of s.sensors ?? []) {
            values[`sensor:${sensor.key}`] = sensor.type === 'temp'
                ? Format.temp(sensor.value, unit)
                : sensor.type === 'fan' ? `${Math.round(sensor.value)} RPM`
                    : `${sensor.value.toFixed(2)} V`;
        }
        for (const [key, label] of this._rows)
            label.text = values[key] ?? '—';

        // (The header already says CPU and RAM usage.)
        const parts = [`${cpu.cores.length} Cores`];
        if (s.cpuFreq)
            parts.push(Format.mhz(s.cpuFreq.avg));
        if (cpu.temp !== null)
            parts.push(Format.temp(cpu.temp, unit));
        this._summaryLabel.text = parts.join('  ·  ');
        this._coreGraph.queue_repaint();
    }
}
