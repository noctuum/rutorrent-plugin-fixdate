# fixdate

A ruTorrent plugin that restores missing **Added On** and **Created On** dates from the torrent context menu.

A torrent can end up with either of these dates missing for a number of reasons. This plugin fills them back in.

## What it does

- **Added On** is restored from the modification time of the torrent's file in rTorrent's session directory — the moment rTorrent first wrote it. This is a real value, and the column, its sorting and its filters work with it as with any other.
- **Created On** cannot be restored for real: rTorrent exposes no setter for it, and the true creation date of somebody else's torrent is not knowable. The plugin shows a reconstructed date, marked with a `~` and carrying a tooltip that names where the value came from.

## What it never does

- It never writes to the filesystem, and never modifies `.torrent` files or metadata.
- It never overwrites a date that is already present.
- It never requires an rTorrent restart, and never re-adds a torrent.
- Everything it wrote is removed again by **Clear restored dates**.

## Install

Copy the `fixdate` folder into `ruTorrent/plugins/`, then reload the web UI.

Requires the stock `seedingtime` plugin for the Added On half; without it there is no Added On column to fix and only Created On is offered.

## Settings

`conf.php`:

| Setting                  | Default | Meaning                                                                                                                                                                                                           |
| ------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$fixdate_marker`        | `"~"`   | Prefix shown on a reconstructed **Created On** date. Added On is restored to a real value and is never marked. Set to an empty string to show reconstructed dates without a prefix; the tooltip stays either way. |
| `$fixdate_floor_year`    | `2001`  | Dates earlier than the start of this year are rejected as implausible.                                                                                                                                            |
| `$fixdate_debug_enabled` | `false` | Writes what the plugin restored to ruTorrent's log through `rtDbg()`. Off unless you are chasing a problem.                                                                                                       |

## Development

`npm install`, then `npm run check` — formatting, lint, `php -l` and both test suites. The plugin itself has no build step and no runtime dependencies; everything outside `fixdate/` exists only to check it.

## Updating

ruTorrent caches plugin files against its own version number, which does not change when a plugin is updated. After replacing the `fixdate` folder, reload the web UI with Ctrl+Shift+R, or the browser keeps running the previous version.

Settings → Plugins lists the version that is actually loaded, which is the quickest way to tell whether the reload took. ruTorrent reads a plugin's version as a number and shows it to two decimals, so a release like `0.1.2` appears there as `0.12`.

## Licence

MIT.
