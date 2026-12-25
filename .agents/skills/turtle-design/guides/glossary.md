# Glossary of Turtle Shell terms

Use these names consistently in code, Settings UI, docs, and replies:

- **Turtle Shell:** this GNOME Shell fork.
- **Turtle session:** the `turtle` session mode (`data/modes/turtle.json`, `allowUserExtensions: false`), run on the test device by the isolated `turtle` login.
- **Test device (laptop):** the real machine `./turtle laptop` deploys to (`laptop.host` in `.turtle.local.json`).
- **Dock:** the native bottom dock (`js/ui/turtle/dock.js`) wrapping stock `Dash`, with intellihide, running apps across workspaces, and pinned folders.
- **Window picker:** the popup of an app's window previews opened above its dock icon (`js/ui/turtle/dockApps.js`).
- **Drop helper:** the GTK4 `Meta.WaylandClient` subprocess (`data/turtle-dock-drop-helper.js`) handling real Wayland file DnD over the dock and drawing **folder popups**.
- **Folder popup:** the GTK4 file grid/list opened by clicking a pinned folder on the dock (`js/ui/turtle/dockFolders.js`).
- **Tag-along window:** a window put on every workspace (window menu "Tag Along"; `isTagAlongWindow()` in `virtualWorkspaces.js`). Follows to whichever workspace its monitor shows; glides between workspaces in the overview.
- **PiP window:** a picture-in-picture video window (Firefox, Chrome), matched by title (`js/ui/turtle/pip.js`); always on top, out of the dock and Super+Tab, floats above the overview when tagging along. **Dodge** and **Ghost** are what it can do under the pointer (Settings: **On Hover**). (In user-facing Settings copy, write "picture-in-picture windows" in full.)
- **Virtual workspaces / parking:** Turtle's per-monitor workspace engine (`js/ui/turtle/virtualWorkspaces.js`). Visible windows sit on Mutter workspace `0` (`STAGE`); hidden windows are parked on workspace `1` (`PARK`).
- **Top bar (panel):** the primary monitor's top bar: clock left, **workspace indicator** center, system menu right; clear by default, solid black behind maximized/full-width-tiled windows, slides away for fullscreen (`js/ui/turtle/panelLook.js`).
- **Workspace pill:** the floating workspace indicator at the top of each non-primary monitor (`js/ui/turtle/workspacePills.js`).
- **Workspace strip:** the per-monitor row of live workspace thumbnails ending with the trailing empty workspace, shown in the overview (`workspaceStrip.js`) and dropped below the indicator/pill during window drags (`windowDrop.js`). Dropping in a **gap** opens a **slot** and inserts a new workspace there.
- **Mini window:** the small translucent dragged window copy under the cursor over the workspace strip or dock (`windowDrop.js`, `dockApps.js`).
- **Seam:** the bar drawn between two workspaces during a desktop workspace switch (`js/ui/turtle/switchSeam.js`).
- **Bring Forward / Click Through / waiting window:** clicking a background window either only focuses and raises it (**Bring Forward**) or passes straight to the app (**Click Through**). A window whose next click only brings it forward is a **waiting** window; **Dim Background Windows** darkens or tints waiting windows. (Never say "First Click Brings Forward", "Dim Until Clicked", "focus-first", or "click shield".)
- **Companion window:** a window that goes with the one it was opened from, such as the preview Files opens with Space (`companion-apps`, `js/ui/turtle/backgroundClick.js`). It doesn't put that window in the background, so it isn't dimmed and takes clicks right away. (Never say "popup window" or "floating window".)
- **App indicators (tray icons):** StatusNotifierItem/AppIndicator and XEmbed tray icons in the top bar (`js/ui/turtle/appIndicators.js`).
- **Spotlight:** the search overlay (`js/ui/turtle/spotlight.js`) with three **views**: **Search** (`Super+Space`), **Apps** (`Super+A`, Show Apps, 3-finger swipe down), and **Clipboard** (`Super+V`).
- **Calculator:** Spotlight Search's answer row for math and unit conversions (`js/ui/turtle/spotlightCalc.js`); call it the calculator, not a "search provider".
- **Tips / full tip / quick tip / welcome:** the app that shows what Turtle Shell can do (`data/tips/`). A **full tip** has a picture and numbered steps, a **quick tip** has a title and a sentence or a few bullets, and the **welcome** is what opens by itself on the first login.
- **Clipboard history:** copied items shown in Spotlight's Clipboard view (`js/ui/turtle/clipboardHistory.js`).
- **Controls / Turtle Extensions:** placeable top-bar and quick-settings items (`js/ui/turtle/controls/`) and installable plugins that add them (`js/ui/turtle/extensions/`).
- **BudsLink / device card:** optional Flathub companion app (`io.github.maniacx.BudsLink`, never shipped by Turtle) used over D-Bus (`js/ui/turtle/bluetooth/budsLink.js`) for per-earbud batteries and **Noise Control** inside a Bluetooth **device card**.
- **VM pool / scenario:** throwaway Fedora KVM VMs (`_work/vms/vm1..vmN`) and quick starting states (`dual-side-by-side`, `overview-transition`, `real-apps`) run via `./turtle vm probe`.
