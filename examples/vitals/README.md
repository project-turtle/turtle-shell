# System Vitals: an example Turtle Extension

Shows how the system is doing in the top bar, as compact gauges or numbers,
with every reading in its menu. It's modeled on the
[Vitals](https://github.com/corecoding/Vitals) GNOME extension.

This copy stays on API 1.0 (its own `meters.js`) because the shell's tests use
it. The published System Vitals
([project-turtle/ext-vitals](https://github.com/project-turtle/ext-vitals))
uses the shared meters of API 1.1.

## Try it

```sh
turtle-ext link examples/vitals
turtle-ext logs com.example.vitals --follow
```

The first time, it's added to the top bar. Right-click it to choose what it
shows and its style. The **Top Bar** submenu in its menu has every setting,
and changing one there leaves the menu open.

## What it shows

| Top bar | What it is | Where it comes from |
|---|---|---|
| **CPU** | Overall usage, or per core | `/proc/stat` |
| **CPU°C** | The CPU temperature ("CPU°C" over "40°") | hwmon (`coretemp`, `k10temp`, `zenpower`) or the thermal zone |
| **GPU** | GPU busy % (AMD; NVIDIA through `nvidia-smi`) | `gpu_busy_percent`, `nvidia-smi` |
| **GPU°C** | The GPU temperature | the GPU's hwmon, `nvidia-smi` |
| **RAM** | Used memory (total minus available), a slim **swap** bar, and the **pressure dot** | `/proc/meminfo`, `/proc/pressure/memory` |
| **↑ ↓** | Upload and download on physical interfaces | `/proc/net/dev` |
| **R W** (off by default) | Disk read and write on whole disks | `/proc/diskstats` |
| **PWR / CHG** | Power drawn: the battery's rate (CHG while charging), or the CPU package plus the GPU on a desktop | `power_supply`, RAPL `energy_uj`, amdgpu `power1_average` |

CPU, GPU and RAM have four **styles**:

| Style | Looks like |
|---|---|
| **Bars** (default) | Stacked letters and a capsule that fills up; per core, one slim bar each |
| **Value** | "CPU" over "7%" |
| **Precise Value** | "CPU" over "7.0%" |
| **Gauge** | An arc filled up to the value, a needle pointing at it, and "CPU" under the needle's pivot |

Temperatures are separate items ("Show CPU Temperature"), so either can show
without the other. Next to bars or a gauge they read "CPU°C" over "40°". As
values, a temperature shown with its usage joins it: "CPU" over "7% 40°".

In Value, Precise Value and Gauge there's one meter per item, with no swap bar.
In Gauge, the pressure dot is the needle's pivot.
With **CPU Usage → Per Core**, the values add up per core: 100% is one full
core, so 4 busy cores read 400%. The gauge always shows the share of the whole
CPU.

**Colors** (on by default): fills are light blue, yellow at 60% and red at
85%. Numbers stay white until they reach yellow or red. With Colors off,
everything is white. The pressure dot keeps its colors because they're all it
shows. It's green while tasks wait for memory less than 5% of the time (PSI
`some avg10`), yellow below 20%, and red above that, or when every task is
stalled (`full avg10`) 5% of the time or more.

With nothing chosen, a + in a circle (also the extension's icon) stands in, so the control can still be
found and right-clicked.

The menu has a per-core graph and these submenus: **Processor** (usage,
frequency, fastest core, temperature, load), **Memory** (used, available,
cached, swap, pressure), **Graphics**, **Network** (rates, totals since boot,
Wi-Fi signal), **Storage** (read and write rates, free space on `/`),
**Power** (battery level, state, rate, time left, energy, health, cycles, CPU
package and GPU watts), **Sensors** (every hwmon temperature, fan, and
voltage), and **System** (uptime, processes, load average). It ends with
**System Monitor**.

Settings (kept in `ctx.store`) are what the top bar shows (each usage and each
temperature), the style, CPU usage (overall or per core), colors, the swap bar, the
pressure dot, network units (bits or bytes), °C or °F, and how often it updates
(1, 2, or 5 seconds; 2 by default).

## How it works

| File | What it holds |
|---|---|
| `extension.js` | The control (`ctx.registerControl`), its top bar indicator (`createIndicatorActor`), menu (`buildMenu`), and right-click settings (`getContextSettings`) |
| `sensors.js` | Finds the machine's sensors once, then reads them asynchronously each tick (rates are deltas between two samples) |
| `meters.js` | The top bar blocks: `St.DrawingArea`s drawn with Cairo and Pango in the theme's foreground color |
| `format.js` | Number formatting (`754Kb`, `12W`, `1.2 GB`, `52 °C`) |

The shell draws the top bar's shadow under a custom indicator, from what the
indicator draws, so it matches the bar's labels and icons. The extension draws
no shadow of its own.

To keep it light, it:

- reads files asynchronously, so a slow sensor never blocks the shell;
- reads values that only the menu shows (all hwmon sensors, frequencies, load,
  uptime, Wi-Fi, free space) only while the menu is open; and
- never reads a runtime-suspended device. Reading an idle hybrid laptop's
  discrete GPU could wake it.

## Not included

- **Intel GPU usage.** i915 and xe expose busyness only through perf, so the
  GPU meter is hidden on Intel-only machines.
- **Public IP.** Vitals looks it up on a web service, and this extension makes
  no network requests.
- **CPU package power** may need root. Many distributions make RAPL's
  `energy_uj` readable by root only. Without it, a desktop's power reading
  shows only what the GPU reports.
