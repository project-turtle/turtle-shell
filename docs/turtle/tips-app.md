# Tips and What's New

The Tips app is built (`data/tips/`). What's New and the website are still a plan. Mockups (open them in a browser):

- [Tips app](tips-mockup.html) (layout only, with older pictures)
- [First run](tips-first-run-mockup.html)
- [What's New in Settings](whats-new-mockup.html)
- [Picture styles](tips-picture-styles.html) (picked: 2, Spot)

## The short version

- **Tips is an app** that comes with Turtle Shell. **turtleos.org/tips** shows the same tips, made from the same files.
- **After a first install, Tips opens by itself** with a short welcome.
- **What's New is a page in Settings**, at the top of the sidebar until you've read it, and always in System → About.
- **Every full tip has a drawn, moving picture and two to four numbered steps.** The pictures are animated SVG files.
- **31 full tips and 58 quick tips** in eight groups, plus a page of shortcuts.

## App or website?

Both, with the app first.

| | App | Website |
|---|---|---|
| Works offline | Yes | No |
| Shows your own shortcuts and color | Yes | No, only the defaults |
| Can open the setting or feature for you | Yes | No |
| People can find it before they install | No | Yes |
| Easy to link to in a chat or bug report | No | Yes |

The app is a small GTK 4 and libadwaita app written in GJS, like the helpers already in `data/`. It needs no new dependency. Its id is `org.gnome.Shell.Turtle.Tips`. It only shows up in the Turtle Shell session.

## What's in the app

- **First run:** on the first login after installing, Tips opens by itself with a welcome, four basics (Spotlight, windows in the dock, workspaces, clipboard history), and a last page that leads to the rest. **Skip** is always there. It opens once. People who already use Turtle Shell when Tips ships don't get it; they see Tips in What's New.
- **No touchpad?** The workspaces page shows scrolling over the dots instead of a swipe, and the Spotlight page leaves its swipe out.
- **Sidebar:** Search, Start Here, the eight groups, Shortcuts.
- **Start Here:** eight tips picked from the groups. The tips are not written twice.
- **A group:** cards for the full tips, then the quick tips, sorted under short headings, each with an icon for what it does (a pin for pinning, a funnel for filtering), not for how you do it. A quick tip with a setting opens it from anywhere on its row; the arrow only shows that it does. Pointing at a card plays its picture.
- **A tip:** the picture, the steps, a button when there is something to open (**Open Spotlight** or **Open Settings**), and below it one "good to know" line at most.
- **Steps follow the picture.** The step being shown lights up. Clicking a step plays that part.
- **Tips that need hardware** (a touchpad, a second monitor) stay visible and say what they need.
- **Shortcuts** are read from the user's settings, so changed ones are right.
- **Reduced motion:** pictures stand still until you press play.
- **Narrow windows:** the sidebar and the page become two separate screens.

## Pictures

Decided: drawn, not recorded, in the **Spot** style: outlines, flat, few details, related to the line pictures in Settings.

**Color:** everything is gray outlines except the one thing the current step is about. That gets the accent color.

**Format:** one plain animated SVG file per picture, used by both the app and the website. They move with SVG's own `<animate>` and `<animateTransform>`. No markup of our own, and no animation library.

**How they are made:** `data/tips/make-pictures.py` holds the shared parts (window, dock, pointer, keycap, popup) and one short description per picture, and writes the SVG files. The files are checked in, so nothing has to be drawn when Turtle Shell or the website is built. `gjs -m data/tips/view-pictures.js` shows them in a window.

**Step times** are in `pictures/pictures.json`, not in the SVG: GTK reports attributes it doesn't know as errors. The app and the website both read it.

**Colors come from outside the file.** The parts only have names, such as outline, surface, and highlight. The app fills them in with the user's accent color and light or dark. The website does it with its own CSS.

| | App | Website |
|---|---|---|
| Player | `Gtk.Svg`, part of GTK | The browser |
| Colors | A stylesheet set before loading | The page's CSS, with the SVG placed in the page (not as an `<img>`) |
| Jump to a step | Load it again with an earlier start time | `setCurrentTime()` |
| Reduced motion | Don't play until asked | A few lines of script, since SVG animations ignore that setting |

**Tested on 2026-12-24** in a VM (GTK 4.24.2, no graphics card) with `Gtk.Svg`:

- Movement, fades, resizing, clipping, and text came out the same as in a browser, with no errors.
- Nine pictures playing at once ran at about 47 frames a second.
- Colors: the file must have no `<style>` of its own, and the app must call `set_stylesheet()` *before* loading it. A file's own `<style>` wins over the app's, and a stylesheet set after loading does nothing. So when the accent color changes, load the picture again from the same moment.
- `Gtk.Svg` has no way to jump to a time, but `begin="-2s"` on every animation starts the picture two seconds in. That covers clicking a step and changing colors halfway.
- Text needs a `font-family` in the file, or GTK picks a wrong font.
- The player (`data/tips/tipPicture.js`) does all of this, and the VM test `tipsPictures` checks it.
- Not tested yet: a real computer, and power use.

**Size:** all 35 together are 202 KB.

**Settings' current pictures** are WebM videos made by `make-illustrations.py`: 19 of them, 5 to 57 KB each, 531 KB together. Size isn't a problem. The limits are one color only, a fixed resolution, and a video player for each one. They could move to the same SVG format later, as separate work.

All 35 are drawn: one per full tip, the welcome, the workspaces page of the first run with and without a touchpad, and its Spotlight page without one. Each picture has to show every numbered step of its tip; `pr-check.py` compares the numbers.

## What's New

### Where it shows up

1. **After an update:** one notification below the clock with a **See What's New** button.
2. **Settings sidebar:** What's New at the very top, with a dot. After you've opened it, it goes away when you move to another page or close Settings.
3. **Settings → System → About:** a What's New row, always there.

### When to notify

- Once per update, and only if the update has something listed.
- **Notify Me After Updates**, on the What's New page, turns it off. The sidebar item still appears.
- Never after a first install, since Tips opens then.

### What the page shows

1. **New:** the first one with its picture, the others with a small one. They open the matching tip in Tips.
2. **Improved** and **Fixed:** one line each.
3. **Earlier Updates:** by date.
4. **Notify Me After Updates.**
5. **Open Tips.**

With nothing listed it says so, with an **Open Tips** button. The list starts empty on the day this ships.

### One small file per change

Each pull request that changes something users can see adds one file:

```json
// data/tips/changes/2026-12-22-pip-snap.json
{
  "type": "new",
  "title": "Snap picture-in-picture windows to edges",
  "text": "Release a picture-in-picture window to glide it to a screen edge or corner.",
  "tip": "pip-snap"
}
```

- `type` is `new`, `improved`, or `fixed`. `tip` is optional.
- Separate files mean two branches never conflict over one changelog.
- `pr-check.py` checks the format and that `tip` exists. It should only warn when a change under `js/ui/turtle/` has no entry, because many changes aren't visible to users.

### Knowing what changed since last time

Nightly builds have a commit id but no number that goes up, so comparing versions doesn't work. Compare the lists instead:

1. Every build ships its full list of change files.
2. The shell keeps the names it has already seen in `$XDG_STATE_HOME/turtle-shell/`.
3. At login, any name it hasn't seen is new since the last update.

This also works after skipping builds, switching from nightly to a release, or going back to an older build (nothing is new, so nothing shows). Past updates are kept with their date for **Earlier Updates**, and Settings notes there when you've read the page.

## Files

```
data/tips/
  tips.json            groups, titles, steps, buttons, hardware
  icons/               the groups' icons, and quick tip icons that Adwaita doesn't have
  pictures/            one SVG per full tip, and pictures.json with their step times
  make-pictures.py     draws the pictures
  tipPicture.js        plays one in the app
  turtle-tips.js       the app (`--welcome`, `--tip ID`)
  welcomeWindow.js     the first run
  tipsWindow.js        sidebar, pages, search
  content.js           reads tips.json and fills in the user's shortcuts
  shellService.js      asks the shell to open Spotlight or a Settings page
  changes/<date>-<name>.json   (What's New, not built yet)
```

Shortcuts are written as a setting name with a default, so the app shows the user's keys and the website shows the default.

## Website

- `/tips`: every tip, with group filters.
- `/tips/<name>`: one page per tip, with its own preview image for links.
- `/whats-new`: every change by date.
- The site already rebuilds daily and fetches media at build time. It would fetch `data/tips/` the same way.

## Build order

Each step can be its own pull request.

1. **Pictures:** the script that makes them, and the player. Done.
2. **Content files:** `data/tips/`, the checks, and the rule in the process guide. Done.
3. **The app:** first run, sidebar, groups, tip pages, search, Shortcuts. Done, tested in VMs only.
4. **The rest of the pictures.** Done.
5. **What's New:** the "seen" list, the notification, the Settings page and sidebar item, the About row.
6. **Website:** the three pages.

Every step needs VM tests. Before the app ships, try every tip in a VM and correct any wording that doesn't match.

## The tips

All texts are in [`data/tips/tips.json`](../../data/tips/tips.json): 31 full tips and 58 quick ones, plus the welcome, Start Here, and Shortcuts. **Full** tips get a picture and steps. **Quick** tips have a title that says what you can do and one or two sentences that say how, with bullets where there are several cases. Every text was checked against the code.

**Writing:** plain instructions. Say what to do and what happens, use the names shown on screen, and leave out anything that is only there for flavor.

### Left out on purpose

- **Things people find on their own:** clicking to open an app, changing the volume, connecting Wi-Fi.
- **Things that work without you:** tray icons, windows returning to their monitor (one line in a tip), no "Window is ready" messages.
- **Fine-tuning:** blur radius, border strength, seam color. One quick tip points to Advanced.
- **For developers:** the `turtle-ext` command and extension hot reload. These belong on the extensions site.
