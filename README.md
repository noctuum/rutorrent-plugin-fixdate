# fixdate

fixdate restores missing **Added On** and **Created On** dates in ruTorrent, from the torrent context menu.

## How it works

- **Added On** takes the modification time of the torrent's file in rTorrent's session directory, the time rTorrent first wrote that file. The value is real, and the column sorts and filters on it as on any other.
- **Created On** has no setter in rTorrent, and the real creation date of somebody else's torrent is unknown. The plugin shows a reconstructed date with a `~` prefix and a tooltip that names its source.

## Menu

**Fix dates** in the torrent context menu holds four entries:

- **Restore automatically** fills the missing dates of every selected torrent from its session file.
- **Restore added date...** and **Restore created date...** open a dialog for one torrent with candidate dates: session file, start and finish times, data files, or a typed date.
- **Clear restored dates** removes everything the plugin wrote.

## What it changes

- The plugin writes only two rTorrent custom fields: `addtime`, shared with `seedingtime`, and `fixdate`.
- `.torrent` files stay untouched.
- Dates that are already set stay as they are.
- rTorrent keeps running, and no torrent is re-added.

## Install

Copy the `fixdate` folder into `ruTorrent/plugins/` and reload the web UI with Ctrl+Shift+R. ruTorrent caches plugin files against its own version, so a plain reload keeps the old code. The Plugins tab of Settings shows the loaded version as a number with two decimals: release 0.1.2 appears as 0.12.

Added On needs the stock `seedingtime` plugin, which adds that column. Without it the menu offers Created On only.

## Settings

`fixdate/conf.php`:

- `$fixdate_marker = '~'` prefixes reconstructed Created On dates. With `''` the prefix goes, and the tooltip stays.
- `$fixdate_floor_year = 2001` rejects dates before that year.
- `$fixdate_debug_enabled = true` writes diagnostics through `rtDbg()`. Default `false`.

## Development

`npm install`, then `npm run check`: Prettier, ESLint, `php -l` and both test suites. The plugin has no build step and no runtime dependencies.

## License

[MIT License](LICENSE)
