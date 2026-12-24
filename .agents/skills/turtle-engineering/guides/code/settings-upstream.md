# Updating Turtle Settings from upstream

`turtle-settings/` is Turtle's thin gnome-control-center fork. It lives in this repo as a plain folder, not a submodule. Its history starts at an untouched gnome-control-center 51.2.1 snapshot (`6e5caca`), not at upstream's own history. So `git merge` can't reach upstream gnome-control-center directly. The branch **`vendor/gnome-control-center`** stands in for it.

## The vendor branch

- `vendor/gnome-control-center` holds only `turtle-settings/`, with untouched upstream files: one commit per upstream version, starting at `6e5caca` (51.2.1).
- Never commit Turtle changes to it, and never merge anything into it. It only ever gets new upstream snapshots.
- Because every Turtle branch descends from a snapshot on it, merging it is a real three-way merge: git compares the last snapshot with the new one and applies upstream's changes on top of Turtle's. (Checked 2026-12-09: a snapshot of upstream `main`, 198 files changed, merged into Turtle without a conflict.)
- Snapshots leave out upstream's submodules (`.gitmodules`, `subprojects/gvc`). Turtle fetches gvc with `turtle-settings/subprojects/gvc.wrap`, the same way gnome-shell's own `subprojects/gvc.wrap` works.

## Updating to a new release (e.g. 52.0)

Usually done together with the gnome-shell rebase, since GNOME releases both at the same time.

```sh
git fetch origin
./turtle settings vendor 52.0                   # adds the 52.0 snapshot to vendor/gnome-control-center
git switch -c turtle-settings-52.0 main
git merge vendor/gnome-control-center           # resolve conflicts in turtle-settings/ as usual
```

1. `./turtle settings vendor <tag>` fetches the tag in a scratch repo under `_work/` (a depth-1 fetch in the main repo would make it shallow), copies the objects over, and adds one commit to the vendor branch. It doesn't touch any checkout, worktree, or index. It also prints upstream's gvc commit: put that in `turtle-settings/subprojects/gvc.wrap` (`revision=`) as part of the merge.
2. Resolve conflicts like any merge. Turtle's changes in upstream files are mostly in `panels/turtle/`, `panels/mouse/`, `panels/keyboard/`, `panels/search/`, and `shell/`.
3. Run `./turtle vm test settingsPages` (and `settingsLaunchers` if keyboard shortcuts changed) and inspect the screenshots before merging.
4. Push the vendor branch along with the PR: `git push origin vendor/gnome-control-center`. If it isn't pushed, the next update on another machine starts from an older snapshot.

**Trial runs:** `./turtle settings vendor <tag> --branch _try` extends a scratch branch instead (create it first: `git branch _try vendor/gnome-control-center`). Preview the merge without a checkout with `git merge-tree --write-tree --name-only --messages main _try`, then `git branch -D _try`.

## Turtle changes to upstream files

Most Turtle code is in `panels/turtle/`, but a few upstream files carry small Turtle changes. Expect merge conflicts there:

- `panels/common/cc-mask-paintable.c`: shows `…@2x.webm` files at half their pixel size (sharp pictures on scaled screens, see [settings-pages](settings-pages.md)).

- `panels/bluetooth/`: rewritten. It uses `gnome-bluetooth-3.0` directly instead of `BluetoothSettingsWidget` from `gnome-bluetooth-ui-3.0`, so pairing, PINs, and receiving files are here too (`cc-bluetooth-pairing.c`, `-pin.c`, `-obex.c`, ported from gnome-bluetooth). Keep Turtle's files; look at what upstream changed for airplane mode. `cc-bluetooth-lib.h` declares the functions Fedora ships no headers for: check it when gnome-bluetooth updates.

- `panels/multitasking/`: deleted (Workspaces and Windows replace it). When upstream changed it, git reports a modify/delete conflict: `git rm -r` it again.

Add a line here when you change another upstream file.

## What not to do

- Don't fetch gnome-control-center into this repo (`git fetch upstream-gcc`, `git fetch --depth`). Its history has no connection to ours, and a shallow fetch makes the whole repo shallow, which GitHub rejects on push.
- Don't copy a new upstream tarball over `turtle-settings/` on a Turtle branch. That records upstream's changes as a Turtle commit that silently undoes Turtle's changes; the merge through the vendor branch is what keeps them.
- Sending a fix to GNOME: `git format-patch --relative=turtle-settings <range>` gives patches that apply to a gnome-control-center checkout.
