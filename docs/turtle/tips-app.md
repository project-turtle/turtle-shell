# Tips and What's New

The pictures and their player are being built (`data/tips/`). The rest is still a plan. Mockups (open them in a browser):

- [Tips app](tips-mockup.html) (layout only, the picture style is being replaced)
- [First run](tips-first-run-mockup.html)
- [What's New in Settings](whats-new-mockup.html)
- [Picture styles](tips-picture-styles.html) (picked: 2, Spot)

## The short version

- **Tips is an app** that comes with Turtle Shell. **turtleos.org/tips** shows the same tips, made from the same files.
- **After a first install, Tips opens by itself** with a short welcome.
- **What's New is a page in Settings**, at the top of the sidebar until you've read it, and always in System → About.
- **Every full tip has a drawn, moving picture and two or three numbered steps.** The pictures are animated SVG files.
- **32 full tips and 54 quick tips** in eight groups, plus a page of shortcuts.

## App or website?

Both, with the app first.

| | App | Website |
|---|---|---|
| Works offline | Yes | No |
| Shows your own shortcuts and color | Yes | No, only the defaults |
| Can open the setting or feature for you | Yes | No |
| People can find it before they install | No | Yes |
| Easy to link to in a chat or bug report | No | Yes |

The app is a small GTK 4 and libadwaita app written in GJS, like the helpers already in `data/`. It needs no new dependency. Suggested id: `org.gnome.Shell.Turtle.Tips`. It only shows up in the Turtle Shell session.

## What's in the app

- **First run:** on the first login after installing, Tips opens by itself with a welcome, four basics (Spotlight, windows in the dock, workspaces, clipboard history), and a last page that leads to the rest. **Skip** is always there. It opens once. People who already use Turtle Shell when Tips ships don't get it; they see Tips in What's New.
- **No touchpad?** The workspaces step shows scrolling over the dots instead of a swipe.
- **Sidebar:** Search, Start Here, the eight groups, Shortcuts.
- **Start Here:** eight tips picked from the groups. The tips are not written twice.
- **A group:** cards for the full tips, then the quick tips as a plain list. Pointing at a card plays its picture.
- **A tip:** the picture, the steps, one "good to know" line at most, and a button when there is something to open (**Try It** or **Open Settings**).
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

**Size:** 2 to 9 KB each, about 1 KB compressed. All 32 should stay under 250 KB.

**Settings' current pictures** are WebM videos made by `make-illustrations.py`: 19 of them, 5 to 57 KB each, 531 KB together. Size isn't a problem. The limits are one color only, a fixed resolution, and a video player for each one. They could move to the same SVG format later, as separate work.

Drawn so far: seven tips, plus the welcome and the workspaces page of the first run. The rest of the tips still need one. Each picture has to show every numbered step of its tip. The old filled drawings in the app mockup can guide the motion.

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
  "title": "Snap a video to a corner",
  "text": "Throw a floating video and it finds its place.",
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
  pictures/            one SVG per full tip, and pictures.json with their step times
  make-pictures.py     draws the pictures
  tipPicture.js        plays one in the app
  changes/<date>-<name>.json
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
2. **Content files:** `data/tips/`, the checks, and the rule in the process guide.
3. **The app:** first run, sidebar, groups, tip pages, search, Shortcuts.
4. **The rest of the pictures.**
5. **What's New:** the "seen" list, the notification, the Settings page and sidebar item, the About row.
6. **Website:** the three pages.

Every step needs VM tests. Before the app ships, try every tip in a VM and correct any wording that doesn't match.

## The tips

**Full** tips get a picture and steps. **Quick** tips are one line.

### Dock

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Pick the right window** | See every window of an app before you switch to it. | Settings → Desktop & Dock → Dock | Drawn |
| **Pull a window out of the dock** | Bring a window from another workspace to where you are. | – | Drawn |
| **Minimize by dragging down** | Put any window away without looking for a button. | Settings → Desktop & Dock → Dock | To draw |
| **Keep a folder in the dock** | Open your files from anywhere, without opening Files. | – | To draw |
| **Resize the dock** | Make it bigger or smaller right where it is. | Settings → Desktop & Dock → Dock | To draw |
| **Drop files on the dock** | Open, move, or delete a file in one drag. | – | To draw |

Quick tips:

- Dots under an app are its windows. **Bright** ones are on screen, **dim** ones are minimized or on another workspace.
- Middle-click an app to open a new window.
- Right-click an app and choose **Quit** to close all its windows at once.
- Drag an app or folder to the trash to take it off the dock.
- Drag a drive to the trash to eject it.
- Scroll over the dock to switch workspaces.
- In full screen, push the pointer against the bottom edge to show the dock.
- Right-click a pinned folder for **Sort By**, **View As**, and how many files to show.
- Right-click an empty part of the dock to choose when it hides.
- Make a click always open the last window: **Settings → Desktop & Dock → Dock → Click Action**.

### Spotlight

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Open anything by typing** | Apps, settings, and commands like Restart are all here. | Spotlight | Drawn |
| **Do math and convert units** | The answer appears as you type. | Spotlight | Drawn |
| **Paste something you copied earlier** | Spotlight remembers the last things you copied. | Spotlight, Clipboard view | Drawn |
| **Give an app its own shortcut** | Open your favorite app with one key press. | Settings → Keyboard → Launchers | To draw |
| **Drag an app where you want it** | Pin it, or open it on the workspace you choose. | – | To draw |

Quick tips:

- Type **a** and a space to see all apps, or **v** and a space for the clipboard. Backspace goes back.
- `Super+A` shows all your apps. Click a category to see only those.
- Type **Empty Trash**, **Lock**, or **Restart** to do it right away.
- Type the name of a Settings page to jump straight to it.
- Pin a copied item from its **⋯** menu and it stays, even after you log out.
- Save pictures you copy too: **Settings → Spotlight → Clipboard History**.
- Pause the clipboard history from the **⋯** menu when you want privacy.
- Add **in rad** to a calculation to use radians instead of degrees.
- Make `Super` open Spotlight instead of the overview: **Settings → Keyboard → Super Key**.

### Workspaces

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **See every window at once** | The overview shows your windows, with your workspaces on top. | – | To draw |
| **Move a window to another workspace** | No need to open the overview first. | – | To draw |
| **Add a workspace in between** | Make room exactly where you want it. | – | To draw |
| **Switch one monitor at a time** (needs a second monitor) | Each monitor has its own workspaces. | – | To draw |
| **Keep a window with you** | One window, on every workspace. | – | To draw |
| **Make switching calmer** | For when a sliding screen is too much. | Settings → Workspaces → Switching | To draw |

Quick tips:

- Scroll over the dots in the top bar to switch workspaces.
- On a second monitor, push the pointer against the top edge to show its dots.
- Empty workspaces close by themselves when you leave them.
- Scroll through workspaces as fast as your wheel turns: **Quick Workspace Scroll**.
- Show only this workspace’s apps in `Super+Tab`: **Settings → Workspaces → App Switcher**.
- Let the wallpaper move along: **Slide Wallpaper**.

### Windows

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Drag a file from a window behind** | The window in front stays in front. | Settings → Windows → Dragging Files | To draw |
| **Reach a covered window while dragging** | Windows come forward when you hold a file over them. | Settings → Windows → Dragging Files | To draw |
| **Avoid clicking things by accident** | Let the first click only bring a window forward. | Settings → Windows → Background Windows | To draw |
| **Snap a video to a corner** | Throw a floating video and it finds its place. | Settings → Windows → Picture-in-Picture | Drawn |
| **Let a video get out of the way** | A floating video can move aside when you point at it. | Settings → Windows → Picture-in-Picture | To draw |

Quick tips:

- Make a floating video see-through when you point at it: **On Hover → Ghost**.
- Darken the windows you aren’t using: **Dim Background Windows**.
- Keep a window above the others: right-click its title bar, then **Pin to Top**.
- Choose between the **Genie** and **Scale** minimize animations.
- Move the close and minimize buttons to the other side: **Settings → Windows → Title Bar**.
- Choose what double-clicking a title bar does.
- Open your windows again after you log in: **Reopen Windows**.
- Log out without closing apps first. They get a chance to save, and you can cancel.

### Top Bar & Controls

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Rearrange quick settings** | Put the controls you use where you want them. | – | To draw |
| **Turn off the screen without locking** | Rest your eyes, not your work. | – | To draw |
| **Keep the screen awake** | Good for recipes, slides, and long downloads. | – | To draw |
| **Change the volume from the top bar** | Put the slider where you can reach it. | – | To draw |

Quick tips:

- Right-click any control for its size, its click action, and more.
- Middle-click a control to do its other action: turn it on, or open its menu.
- Switch speakers from the name next to the volume slider.
- Right-click **Power Off** to choose what’s in its menu.
- Right-click the clock to show seconds or the weekday.
- Right-click the battery to show its percentage.
- Playing a game? The **Touchpad** control keeps the touchpad on while you type.
- Show the top bar in full screen: **Settings → Desktop & Dock → Top Bar**.
- Add more controls with Turtle Extensions, from **extensions.turtleos.org**.

### Bluetooth & Sound

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Move the sound in one click** | Send it to your headphones, and back again. | – | To draw |
| **Give a device your own name and icon** | Tell two pairs of headphones apart. | Settings → Bluetooth | To draw |

Quick tips:

- Click a device’s round icon to disconnect it.
- Connected devices show their battery in the top bar.
- Right-click that battery to show percentages.
- Install **BudsLink** to see each earbud’s battery and use noise control.

### Look & Color

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Match your wallpaper** | The desktop and your apps can take their color from it. | Settings → Appearance | To draw |

Quick tips:

- Color everything or just the highlights: **Apply Color To**.
- Pick any color you like with **Custom**.
- Make the top bar solid, or give it a soft shadow: **Settings → Desktop & Dock → Top Bar**.
- Change the blur, borders, and shadows: **Appearance → Shell Appearance → Advanced**.
- Older computer? Turn off **Transparency & Blur** to make it faster.

### Touchpad & Pointer

| Full tip | What it's for | Opens | Picture |
|---|---|---|---|
| **Swipe with three fingers** (needs a touchpad) | Three directions, three things to do. | Settings → Mouse & Touchpad | Drawn |
| **Find a lost pointer** | It grows when you shake it. | Settings → Mouse & Touchpad | To draw |
| **Fit the speed to your touchpad** (needs a touchpad) | Three swipes set the scrolling and gesture speed. | Settings → Mouse & Touchpad | To draw |

Quick tips:

- Make swiping down open Search instead of your apps.
- Set the scrolling speed apart from the pointer speed.
- Tapping while you type doing nothing? Turn off **Disable While Typing**.

### Shortcuts page

- **Spotlight:** Search `Super+Space`, Apps `Super+A`, Clipboard `Super+V`
- **Windows & Workspaces:** Overview `Super`, Switch apps `Super+Tab`, Full screen `Super+F`, Hide the window `Super+H`
- **System:** Notifications `Super+N`, Turn off the screen `Ctrl+Super+L`, Next keyboard layout `Ctrl+Super+Space`
- **Open an App:** Home Folder `Super+E`, Calculator `Super+C`

### Left out on purpose

- **Things people find on their own:** clicking to open an app, the volume slider, connecting Wi-Fi.
- **Things that work without you:** tray icons, windows returning to their monitor (one line in a tip), no "Window is ready" messages.
- **Fine-tuning:** blur radius, border strength, seam color. One quick tip points to Advanced.
- **For developers:** the `turtle-ext` command and extension hot reload. These belong on the extensions site.
