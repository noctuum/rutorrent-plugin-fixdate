<?php

/**
 * Pure helpers for the fixdate plugin.
 *
 * Nothing here performs I/O, reads configuration or touches ruTorrent, which is
 * what makes the server side testable without a web server. action.php is the
 * only file allowed to talk to the outside world.
 */

define('FIXDATE_BLOB_VERSION', 'v1');

/** Fields carried by the `fixdate` custom field, in serialisation order. */
function fixdate_blob_keys(): array
{
    return ['created', 'added', 'src', 'at'];
}

function fixdate_is_valid_hash($hash): bool
{
    return is_string($hash) && strlen($hash) === 40 && ctype_xdigit($hash);
}

/**
 * rTorrent names session files with the uppercase infohash, alongside their
 * .rtorrent and .libtorrent_resume siblings.
 */
function fixdate_session_torrent_path($sessionDir, $hash): ?string
{
    if (!fixdate_is_valid_hash($hash)) {
        return null;
    }
    if (!is_string($sessionDir) || $sessionDir === '') {
        return null;
    }

    return rtrim($sessionDir, '/') . '/' . strtoupper($hash) . '.torrent';
}

function fixdate_is_plausible_ts($ts, int $floor, int $now): bool
{
    if (!is_int($ts) && !ctype_digit((string) $ts)) {
        return false;
    }
    $ts = (int) $ts;

    return $ts >= $floor && $ts <= $now;
}

/** Start of the given year, UTC. */
function fixdate_floor_ts(int $year): int
{
    return (int) gmmktime(0, 0, 0, 1, 1, $year);
}

/**
 * A browser UTC offset in minutes, or 0 for anything that cannot be one.
 *
 * The range covers every real zone, from UTC+14 (-840) to UTC-12 (+720), with
 * the sign JavaScript's getTimezoneOffset() uses. A value outside it did not
 * come from a browser; falling back to 0 places the date at midnight UTC, which
 * is a whole date either way rather than an error the dialog cannot cause.
 */
function fixdate_tz_offset($minutes): int
{
    if (!is_int($minutes) && !preg_match('/^-?\d+$/', (string) $minutes)) {
        return 0;
    }
    $minutes = (int) $minutes;

    return ($minutes >= -840 && $minutes <= 720) ? $minutes : 0;
}

/**
 * Convert a YYYY-MM-DD string from the dialog into a timestamp.
 *
 * checkdate() is the point of this function: it rejects a 13th month and a
 * 31st of February, which a plain strtotime() would happily roll over into the
 * following month.
 *
 * Typing a date is a claim about a calendar day, not about a moment, and the
 * column renders in the reader's own timezone. The offset the browser reports
 * for that day is therefore applied here, so the date that comes back is the
 * date that was typed, and its time of day reads 00:00:00 — no time of day was
 * ever claimed. Without an offset the result is midnight UTC, as before.
 */
function fixdate_date_to_ts($ymd, int $floor, int $now, $tzOffsetMinutes = 0): ?int
{
    if (!is_string($ymd) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $ymd, $m)) {
        return null;
    }
    $year = (int) $m[1];
    $month = (int) $m[2];
    $day = (int) $m[3];

    if (!checkdate($month, $day, $year)) {
        return null;
    }

    $ts = (int) gmmktime(0, 0, 0, $month, $day, $year) + fixdate_tz_offset($tzOffsetMinutes) * 60;

    return fixdate_is_plausible_ts($ts, $floor, $now) ? $ts : null;
}

/**
 * How much a source is worth trusting.
 *
 * Only a `trusted` source is ever applied without the user picking it. The
 * others exist so that an installation with no access to rTorrent's session
 * directory has something to offer beyond a blank field — clearly labelled,
 * never automatic.
 */
function fixdate_confidence(string $src): ?string
{
    $table = [
        'session_mtime' => 'trusted',
        'manual' => 'trusted',
        'timestamp_started' => 'unreliable',
        'timestamp_finished' => 'unreliable',
        'data_mtime' => 'noisy',
    ];

    return $table[$src] ?? null;
}

/**
 * Whether the request carries as many hashes as the caller said it sent.
 *
 * PHP stops accepting input variables once a request holds more than
 * max_input_vars of them — 1000 by default — and discards the rest without
 * telling the script anything at all: $_POST simply has fewer entries than were
 * posted. A caller that states its count ahead of the list therefore makes the
 * loss detectable, because the count is not among the values that get dropped.
 *
 * A request naming no count is taken at face value; only this plugin's own
 * client sends one, and it always does.
 */
function fixdate_count_intact($declared, int $received): bool
{
    if ($declared === null || $declared === '') {
        return true;
    }
    if (!is_int($declared) && !preg_match('/^\d+$/', (string) $declared)) {
        return false;
    }

    return (int) $declared === $received;
}

/** The four values read per torrent, in the order they are asked for. */
function fixdate_state_stride(): int
{
    return 4;
}

/**
 * Map a flat XMLRPC answer back onto the hashes it was asked about.
 *
 * rXMLRPCRequest returns every value in one list, with nothing tying a value to
 * the command that produced it, and it stops early when any command faults. A
 * list that is short or shifted by one would hand one torrent's dates to
 * another and write them there — the worst thing this plugin could do.
 *
 * So each torrent's group of four begins with its own hash, and this refuses
 * the entire answer unless every group starts with the hash it was asked for.
 * Being slow is recoverable; writing the wrong date to the wrong torrent is not.
 *
 * @return array<string,array>|null hash => state, or null if the answer cannot
 *                                  be trusted to line up
 */
function fixdate_map_states(array $hashes, array $values): ?array
{
    $hashes = array_values($hashes);
    $stride = fixdate_state_stride();

    if (count($values) !== count($hashes) * $stride) {
        return null;
    }

    $states = [];
    foreach ($hashes as $i => $hash) {
        $at = $i * $stride;
        if (strcasecmp((string) $values[$at], (string) $hash) !== 0) {
            return null;
        }
        $states[$hash] = [
            'addtime' => (int) $values[$at + 1],
            'fixdate' => (string) $values[$at + 2],
            'created' => (int) $values[$at + 3],
        ];
    }

    return $states;
}

/**
 * Whether a field read from rTorrent is known to hold no date.
 *
 * The type carries the meaning: an integer is a value that was read, anything
 * else is a read that did not happen. Comparing straight against 0 would not
 * tell the two apart, since null <= 0 holds.
 */
function fixdate_field_is_empty($value): bool
{
    return is_int($value) && $value <= 0;
}

/**
 * Decide which of the two dates a restore may write.
 *
 * A field is filled only when it is known to be empty, so a state this plugin
 * could not read leaves both dates alone: a guard that protects an existing
 * value has to fail closed, or it protects nothing.
 *
 * Created On is judged against this plugin's own record as well as rTorrent's
 * creation date. rTorrent has no setter for that date, so for the torrents this
 * plugin exists to serve it reads 0 forever and would re-qualify as empty on
 * every pass — which is what the record is consulted for. A date the plugin has
 * already reconstructed counts as present, exactly as the menu treats it.
 *
 * @param array       $state  addtime and created as read from rTorrent
 * @param array|null  $record the record this plugin wrote earlier, parsed
 * @param string|null $field  'added' or 'created'; null means whatever is missing
 * @param int         $ts     the timestamp being applied
 *
 * @return array<string,int> the subset of added/created that may be written
 */
function fixdate_plan_updates(array $state, ?array $record, ?string $field, int $ts): array
{
    $updates = [];

    if (($field === null || $field === 'added') && fixdate_field_is_empty($state['addtime'] ?? null)) {
        $updates['added'] = $ts;
    }

    if ($field === null || $field === 'created') {
        $reconstructed = $record !== null && (int) ($record['created'] ?? 0) > 0;
        if (!$reconstructed && fixdate_field_is_empty($state['created'] ?? null)) {
            $updates['created'] = $ts;
        }
    }

    return $updates;
}

/**
 * Combine an existing record with the fields a restore is writing now.
 *
 * A dialog restores one field at a time, so the other one has to survive:
 * restoring Added On after Created On must keep the created value the earlier
 * pass recorded. Anything named in $updates wins; anything absent falls back to
 * what the record already held.
 *
 * That applies to the source as well. src describes where the created date came
 * from — the only value this plugin shows as reconstructed, and the only one a
 * tooltip speaks about — so a pass that writes just the added date leaves it
 * standing rather than renaming the other date's origin.
 */
function fixdate_merge_record(?array $existing, array $updates, string $src, int $now): array
{
    $keepSrc = !isset($updates['created']) && $existing !== null && isset($existing['src']);
    $fields = ['src' => $keepSrc ? (string) $existing['src'] : $src, 'at' => $now];

    foreach (['created', 'added'] as $key) {
        if (isset($updates[$key])) {
            $fields[$key] = (int) $updates[$key];
        } elseif ($existing !== null && isset($existing[$key])) {
            $fields[$key] = (int) $existing[$key];
        }
    }

    return $fields;
}

function fixdate_serialize(array $fields): string
{
    $out = FIXDATE_BLOB_VERSION;

    foreach (fixdate_blob_keys() as $key) {
        if (!isset($fields[$key]) || $fields[$key] === '') {
            continue;
        }
        if ($key === 'src') {
            if (!is_string($fields[$key]) || !preg_match('/^[a-z_]+$/', $fields[$key])) {
                continue;
            }
            $value = $fields[$key];
        } else {
            $value = (string) (int) $fields[$key];
        }
        $out .= ';' . $key . '=' . $value;
    }

    return $out;
}

function fixdate_parse($blob): ?array
{
    if (!is_string($blob) || $blob === '') {
        return null;
    }

    $parts = explode(';', $blob);
    if (array_shift($parts) !== FIXDATE_BLOB_VERSION) {
        return null;
    }

    $out = array_fill_keys(fixdate_blob_keys(), null);

    foreach ($parts as $part) {
        $eq = strpos($part, '=');
        if ($eq === false) {
            continue;
        }
        $key = substr($part, 0, $eq);
        $value = substr($part, $eq + 1);
        if (!array_key_exists($key, $out)) {
            continue;
        }
        $out[$key] = ($key === 'src') ? $value : (int) $value;
    }

    return $out;
}
