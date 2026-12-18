# Turtle Shell

A GNOME Shell 51.2 fork with a native dock, independent multi-monitor workspaces, Spotlight, live blur, and customizable controls built in. It runs on Fedora's stock Mutter alongside regular GNOME.

![Turtle Shell desktop](https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/hero.webp?v=bb57b0fc)

```sh
# Install and try out the nightly today! - Stable coming soon...

# 1. Enable the COPR repository
sudo dnf copr enable rylydou/turtle-shell-nightly -y
# 2. Install Turtle Shell
sudo dnf install turtle-shell -y
```

Installs side-by-side with stock GNOME on Fedora. Log out and pick **Turtle Shell** on the login screen; your normal GNOME session stays untouched.

> [!WARNING]
> Experimental software. Turtle Shell tracks one GNOME release at a time, currently 51.2 on Fedora.

## What you get

<table>
  <tr>
    <td width="50%" valign="top">
      <p><strong>A dock built for daily work</strong></p>
      <img src="https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/dock.webp?v=bb57b0fc" alt="Dock with window previews and pinned folders">
      <ul>
        <li>Hides automatically when windows need the space, and reveals at the bottom edge.</li>
        <li>Pin folders like on macOS to open file grids, drag files in or out, and manage drives and trash.</li>
        <li>Click an app with several windows for Windows-style live previews grouped by workspace.</li>
        <li>Drag any window to the bottom edge to minimize it into its icon with a genie animation.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p><strong>Better multi-monitor workspaces</strong></p>
      <img src="https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/multi-monitor.webp?v=bb57b0fc" alt="Independent workspaces across multiple monitors">
      <ul>
        <li>Switch workspaces on one monitor without moving windows on the others.</li>
        <li>Unplug a monitor and plug it back in, and its workspaces return intact.</li>
        <li>Extra monitors get floating workspace pills at the top, and every screen gets its own live workspace strip.</li>
        <li>Drag windows across monitors, or drop them between thumbnails to insert a new workspace.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p><strong>Spotlight for apps, commands, and clipboard</strong></p>
      <img src="https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/spotlight.webp?v=bb57b0fc" alt="Spotlight search, apps grid, and clipboard history">
      <ul>
        <li>Replaces GNOME's full-screen app grid with one fast macOS-style overlay.</li>
        <li>Press <code>Super+Space</code> to launch apps, jump to Settings pages, or run power commands.</li>
        <li>Press <code>Super+A</code> or swipe down with three fingers to browse apps by category.</li>
        <li>Press <code>Super+V</code> for clipboard history with image thumbnails and pinned items.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p><strong>Top bar and quick settings you can rearrange</strong></p>
      <img src="https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/controls.webp?v=bb57b0fc" alt="Adaptive top bar and quick settings editor">
      <ul>
        <li>The top bar stays transparent over your wallpaper and turns solid black behind maximized windows.</li>
        <li>Open Edit Mode to drag controls between the top bar and quick settings, or resize tiles.</li>
        <li>Includes tray icons, a built-in Caffeine toggle, and audio device names right above volume sliders.</li>
        <li>Bluetooth device cards show battery levels, with per-earbud readings and noise control when BudsLink is installed.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p><strong>Live blur and wallpaper-matched color</strong></p>
      <img src="https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/appearance.webp?v=bb57b0fc" alt="Live blur and wallpaper-tinted shell and apps">
      <ul>
        <li>Applies live blur behind the dock, popups, Spotlight, notifications, and the overview.</li>
        <li>Extracts colors from your wallpaper to tint the shell and supported apps.</li>
        <li>Adjust blur, tint intensity, or pick a custom hue in Turtle Settings with live updates.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p><strong>Mac-style window & drag-and-drop behavior</strong></p>
      <img src="https://raw.githubusercontent.com/project-turtle/turtle-media/main/shell/windows.webp?v=bb57b0fc" alt="Mac-style window and drag-and-drop behavior">
      <ul>
        <li>Optional Bring Forward clicks raise a background window first without pressing buttons inside it.</li>
        <li>Drag files out of a background window without bringing it in front of where you want to drop them.</li>
        <li>Picture-in-picture videos stay above fullscreen apps and float over the overview.</li>
        <li>Shake the cursor to enlarge it, and calibrate touchpad scroll and gesture speed.</li>
      </ul>
    </td>
  </tr>
</table>

Every shell option lives in **Turtle Settings**, a GNOME Settings fork included with the package. See the [full list of user-facing features](docs/features.md) for everything else built into Turtle Shell.

## GNOME extensions you no longer need

Turtle Shell turns GNOME extensions off so updates do not break your desktop, and builds these common tools straight into the shell.

| GNOME extension | Built into Turtle Shell |
|---|---|
| [Dash to Dock](https://extensions.gnome.org/extension/307/dash-to-dock/) | Bottom dock with intellihide, window previews, pinned folders, drives, and trash |
| [Blur my Shell](https://extensions.gnome.org/extension/3193/blur-my-shell/) | Live blur behind the dock, Spotlight, popovers, notifications, and overview |
| [AppIndicator and KStatusNotifierItem](https://extensions.gnome.org/extension/615/appindicator-support/) | Tray icons in the top bar |
| [Clipboard Indicator](https://extensions.gnome.org/extension/779/clipboard-indicator/) / [Pano](https://extensions.gnome.org/extension/5278/pano/) | Spotlight Clipboard view on `Super+V` with image previews and pinning |
| [Caffeine](https://extensions.gnome.org/extension/517/caffeine/) | Built-in Caffeine control with timer menu and countdown |
| [Quick Settings Tweaker](https://extensions.gnome.org/extension/5446/quick-settings-tweaker/) | Edit Mode with drag and drop between top bar and quick settings |
| [Bluetooth Battery Meter](https://extensions.gnome.org/extension/6670/bluetooth-battery-meter/) | Device battery cards, top bar battery indicators, and optional BudsLink support |
| [PiP on Top](https://extensions.gnome.org/extension/4691/pip-on-top/) | Picture-in-picture layer above fullscreen windows and the overview |
| [Compiz Magic Lamp](https://extensions.gnome.org/extension/3740/compiz-alike-magic-lamp-effect/) | Genie minimize animation into the app's dock icon |
| [Jiggle](https://extensions.gnome.org/extension/3438/jiggle/) | Shake to find pointer |
| [Just Perfection](https://extensions.gnome.org/extension/3843/just-perfection/) / [Transparent Top Bar](https://extensions.gnome.org/extension/3960/transparent-top-bar-adjustable-transparency/) | Adaptive transparent top bar, hide modes, no Activities button or hot corner |
| [NoAnnoyance](https://extensions.gnome.org/extension/2182/noannoyance/) / [Window Is Ready](https://extensions.gnome.org/extension/1007/window-is-ready-notification-remover/) | Focuses clicked launches directly and bounces the dock icon for background alerts |
| [Multi Monitors Add-On](https://extensions.gnome.org/extension/921/multi-monitors-add-on/) / [Space Bar](https://extensions.gnome.org/extension/5090/space-bar/) | Independent per-monitor workspaces, workspace strips, and floating pills |

## How it compares

| | 🐢 Turtle Shell | 🦶 GNOME | 🦎 KDE Plasma |
|---|---|---|---|
| Out-of-the-box readiness | 🟢 Dock, tray, blur, and clipboard built in | 🔴 Most users add extensions for core functionality | 🟡 Full-featured, takes tuning |
| Built-in customization | 🟡 Layout editor and curated settings | 🔴 Relies on extensions and Tweaks | 🟢 Customize almost every panel and widget |
| Extensions | 🔴 Quick settings and top bar controls API only. No support for GNOME extensions. | 🟢 High, large extension catalog | 🟢 Widgets, KWin scripts, and themes |
| Multi-monitor workspaces | 🟢 Independent per monitor | 🔴 Primary monitor only or spanned | 🔴 Spanned across monitors |
| Trackpad gestures | 🟢 1:1 workspaces, overview, and Spotlight | 🟢 1:1 workspaces and overview | 🟡 Basic swipe gestures |
| Visual defaults | 🟡 Live blur and wallpaper tinting | 🔴 Flat dark and light themes | 🟢 Configurable desktop effects |
| Distro support | 🟡 Fedora only for now | 🟢 All major distros | 🟢 All major distros |
| Stability | 🔴 Unstable nightly and limited testing | 🟢 Very stable | 🟢 Very stable |

## Install on Fedora

```sh
# Install and try out the nightly today! - Stable coming soon...

# 1. Enable the COPR repository
sudo dnf copr enable rylydou/turtle-shell-nightly -y
# 2. Install Turtle Shell
sudo dnf install turtle-shell -y
```

Log out and choose **Turtle Shell** from the login screen gear menu. Stock GNOME stays installed under its own session, so you can switch back or run `sudo dnf remove turtle-shell` at any time.

## Building and testing

GNOME Shell cannot run safely inside your active desktop session, so development builds and tests run in throwaway Fedora VMs via `./turtle`:

```sh
# All the command in the development CLI tool
./turtle help
# One time: Setup VMs, automatically based on system specs
./turtle vm init --count auto
# Sync, build and run a specific test
./turtle vm test dock
# Real Nautilus + Text Editor in a Turtle session
./turtle vm session
# All core tests, across every VM
./turtle vm suite
```

- First-time VM setup: [docs/turtle/vm-setup.md](docs/turtle/vm-setup.md)
- Trying it on a separate test machine and login: [docs/turtle/laptop-setup.md](docs/turtle/laptop-setup.md)
- Example Turtle Extensions: [examples/](examples/)

## Repo layout

| Path | What |
|---|---|
| `js/ui/turtle/` | Turtle's shell features (dock, workspaces, Spotlight, top bar, controls) |
| `js/ui/`, `src/`, `data/` | GNOME Shell, with small, marked hooks into Turtle's modules |
| `turtle-settings/` | Turtle Settings, a gnome-control-center fork ([updating it](.agents/skills/turtle-engineering/guides/code/settings-upstream.md)) |
| `tests/shell/` | Headless shell tests; `turtle-tools/tests.list` says how each one runs |
| `turtle-tools/` | `./turtle` (`turtle_cli/`), the VM test runner and scenarios, test-device tooling |
| `examples/` | Example Turtle Extensions |
| `docs/turtle/` | Setup guides, the redesign mockup, research notes |
| `AGENTS.md`, `.agents/skills/` | Agent instructions, [architecture](.agents/skills/turtle-engineering/guides/code/architecture.md), and [pitfalls](.agents/skills/turtle-engineering/guides/code/mutter-and-shell-pitfalls.md) |


## Credits & License

- [GNOME Shell](https://gitlab.gnome.org/GNOME/gnome-shell) by the GNOME Project ([GPL-2.0-or-later](COPYING)) — base Turtle Shell is forked from.
- [GNOME Settings](https://gitlab.gnome.org/GNOME/gnome-control-center) by the GNOME Project ([GPL-2.0-or-later](turtle-settings/COPYING)) — base for Turtle Settings.
- Vendored and ported code:
  - [AppIndicator and KStatusNotifierItem Support](https://github.com/ubuntu/gnome-shell-extension-appindicator) by Ubuntu (GPL-2.0-or-later) — tray icon protocol vendored in `js/ui/turtle/appIndicators/`.
  - [Blur my Shell](https://github.com/aunetx/blur-my-shell) by aunetx (GPL-3.0) — popup blur styles ported in `js/ui/turtle/blurPopupStyle.js` and reference for live surface blur.
- GNOME extensions and apps used as reference, inspiration, or integration:
  - [Dash to Dock](https://github.com/micheleg/dash-to-dock) by micheleg and Ubuntu contributors (GPL-2.0-or-later) — reference and inspiration for the native dock.
  - [PaperWM](https://github.com/paperwm/PaperWM) by the PaperWM team (GPL-3.0) — reference for per-monitor virtual workspaces and window parking.
  - [Desktop Icons NG (DING)](https://gitlab.com/rastersoft/desktop-icons-ng) by rastersoft (GPL-3.0) — reference for the `Meta.WaylandClient` GTK4 helper used for Wayland file drag-and-drop and folder popups.
  - [Bluetooth Battery Meter](https://github.com/maniacx/Bluetooth-Battery-Meter) and [BudsLink](https://flathub.org/apps/io.github.maniacx.BudsLink) by maniacx (GPL-3.0) — inspiration for Bluetooth battery cards and optional D-Bus integration for earbud batteries and noise control.

Turtle Shell is licensed under [GPL-2.0-or-later](COPYING) (vendored and ported files keep their original licenses in their headers).

## AI Use Disclaimer

Turtle Shell is mostly [vibe coded](https://en.wikipedia.org/wiki/Vibe_coding) using AI.
