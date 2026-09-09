<?php

require_once __DIR__ . '/../../php/util.php';
require_once __DIR__ . '/../../php/xmlrpc.php';
require_once __DIR__ . '/fixdate.php';

// ruTorrent's own settings mechanism, used the same way by the stock plugins:
// getPluginConf() returns the text of this plugin's conf.php, plus the
// administrator's per-user override of it if one exists. Both are files on the
// server's own filesystem, placed there by whoever installed ruTorrent; no part
// of this string comes from the request. There is no supported alternative —
// per-user plugin configuration is delivered only in this form.
eval(FileUtil::getPluginConf('fixdate'));

function fixdateDebug(string $str): void
{
    global $fixdate_debug_enabled;
    if ($fixdate_debug_enabled) {
        rtDbg('fixdate', $str);
    }
}

/**
 * Command names are handed to rXMLRPCCommand in their legacy form on purpose.
 *
 * Its constructor already resolves the name for the running rTorrent, and it
 * also calls patchDeprecatedCommand(), which prepends the empty target
 * parameter some renamed commands require. That lookup keys on the name we
 * pass, so resolving the name ourselves first would silently skip the patch.
 * ruTorrent's own core does the same — see rTorrent::getSource().
 */

/** rTorrent's session directory, or null when it cannot be reached. */
function fixdateSessionDir(): ?string
{
    $req = new rXMLRPCRequest(new rXMLRPCCommand('get_session'));
    if (!$req->run() || $req->fault || !isset($req->val[0])) {
        return null;
    }
    $dir = trim($req->val[0]);

    return ($dir !== '' && is_dir($dir) && is_readable($dir)) ? $dir : null;
}

/**
 * The one trustworthy source: rTorrent writes <HASH>.torrent once, when the
 * download is inserted, and periodic resume saves never rewrite it.
 */
function fixdateSessionMtime(?string $sessionDir, string $hash, int $floor, int $now): ?int
{
    $path = fixdate_session_torrent_path($sessionDir, $hash);
    if ($path === null || !is_file($path) || !is_readable($path)) {
        return null;
    }
    clearstatcache(true, $path);
    $mtime = filemtime($path);
    if ($mtime === false) {
        return null;
    }

    return fixdate_is_plausible_ts($mtime, $floor, $now) ? (int) $mtime : null;
}

/**
 * Current addtime, plugin record and creation date for one torrent.
 *
 * Null means the state is unknown. Every decision below rests on knowing which
 * fields are already filled, so a torrent whose state could not be read is
 * reported as a failure rather than carried forward with assumed values.
 */
function fixdateCurrentState(string $hash): ?array
{
    $req = new rXMLRPCRequest([
        new rXMLRPCCommand('d.get_custom', [$hash, 'addtime']),
        new rXMLRPCCommand('d.get_custom', [$hash, 'fixdate']),
        new rXMLRPCCommand('d.get_creation_date', $hash),
    ]);
    if (!$req->run() || $req->fault) {
        return null;
    }

    return [
        'addtime' => (int) ($req->val[0] ?? 0),
        'fixdate' => (string) ($req->val[1] ?? ''),
        'created' => (int) ($req->val[2] ?? 0),
    ];
}

/**
 * The same, for a whole list of torrents in one request.
 *
 * One request per torrent is what a selection of a few costs nothing and a
 * selection of hundreds cannot afford: the reads alone were the bulk of the
 * work, and none of them depends on any other. rXMLRPCRequest splits a long
 * command list into as many system.multicall requests as it needs, so handing
 * it the whole batch is the supported way to do this.
 *
 * Each torrent is asked for its own hash first. That answer is what
 * fixdate_map_states() uses to prove the flat list of values still lines up
 * with the torrents it was asked about; see the note there for why that matters
 * more than the speed does.
 *
 * Null means the answer could not be trusted, not that the torrents are
 * missing — the caller falls back to reading them one at a time.
 */
function fixdateCurrentStates(array $hashes): ?array
{
    if (!$hashes) {
        return [];
    }

    $commands = [];
    foreach ($hashes as $hash) {
        $commands[] = new rXMLRPCCommand('d.get_hash', $hash);
        $commands[] = new rXMLRPCCommand('d.get_custom', [$hash, 'addtime']);
        $commands[] = new rXMLRPCCommand('d.get_custom', [$hash, 'fixdate']);
        $commands[] = new rXMLRPCCommand('d.get_creation_date', $hash);
    }

    $req = new rXMLRPCRequest($commands);
    if (!$req->run() || $req->fault) {
        return null;
    }

    return fixdate_map_states($hashes, $req->val);
}

/**
 * Write the custom fields and persist them.
 *
 * d.save_resume and never d.save_full_session: a full save rewrites
 * <HASH>.torrent, which would reset the very mtime this plugin reads.
 *
 * A null $addtime means "leave that field alone" — the difference between not
 * writing a value and writing an empty one matters here, because the field is
 * shared with the seedingtime plugin.
 */
function fixdateWrite(string $hash, ?int $addtime, string $blob): bool
{
    $commands = [];
    if ($addtime !== null) {
        $commands[] = new rXMLRPCCommand('d.set_custom', [$hash, 'addtime', (string) $addtime]);
    }
    $commands[] = new rXMLRPCCommand('d.set_custom', [$hash, 'fixdate', $blob]);
    $commands[] = new rXMLRPCCommand('d.save_resume', $hash);

    $req = new rXMLRPCRequest($commands);

    return $req->run() && !$req->fault;
}

/**
 * Everything that has an opinion about when this torrent arrived.
 *
 * The demoted sources travel in their own request: they are read by names that
 * are not present on every rTorrent build, and a fault there costs us those
 * candidates rather than the whole list.
 *
 * The data-file candidate stats d.base_path itself and does not walk the tree.
 * A recursive scan of a large torrent would be slow, and no more honest — the
 * number is noisy either way.
 */
function fixdateCandidates(?string $sessionDir, string $hash, int $floor, int $now): array
{
    $candidates = [];

    $mtime = fixdateSessionMtime($sessionDir, $hash, $floor, $now);
    if ($mtime !== null) {
        $candidates[] = ['id' => 'session_mtime', 'ts' => $mtime];
    }

    $req = new rXMLRPCRequest([
        new rXMLRPCCommand('d.get_timestamp_started', $hash),
        new rXMLRPCCommand('d.get_timestamp_finished', $hash),
        new rXMLRPCCommand('d.get_base_path', $hash),
    ]);

    if ($req->run() && !$req->fault) {
        $started = (int) ($req->val[0] ?? 0);
        $finished = (int) ($req->val[1] ?? 0);
        $basePath = (string) ($req->val[2] ?? '');

        if (fixdate_is_plausible_ts($started, $floor, $now)) {
            $candidates[] = ['id' => 'timestamp_started', 'ts' => $started];
        }
        if (fixdate_is_plausible_ts($finished, $floor, $now)) {
            $candidates[] = ['id' => 'timestamp_finished', 'ts' => $finished];
        }
        if ($basePath !== '' && file_exists($basePath) && is_readable($basePath)) {
            clearstatcache(true, $basePath);
            $dataMtime = filemtime($basePath);
            if ($dataMtime !== false && fixdate_is_plausible_ts($dataMtime, $floor, $now)) {
                $candidates[] = ['id' => 'data_mtime', 'ts' => (int) $dataMtime];
            }
        }
    }

    foreach ($candidates as &$candidate) {
        $candidate['confidence'] = fixdate_confidence($candidate['id']);
    }
    unset($candidate);

    return $candidates;
}

ignore_user_abort(true);

$now = time();
$floor = fixdate_floor_ts((int) $fixdate_floor_year);

$mode = $_POST['mode'] ?? 'probe';
$posted = (array) ($_POST['hash'] ?? []);
$hashes = array_values(array_filter($posted, 'fixdate_is_valid_hash'));
// The client states how many hashes it sent, ahead of the hashes themselves, so
// that PHP silently dropping the tail of a large request can be seen from here.
$intact = fixdate_count_intact($_POST['count'] ?? null, count($posted));
$date = $_POST['date'] ?? null;
// The browser's UTC offset on the date it is submitting: only the browser knows
// it, and a typed date belongs to the calendar the reader is looking at.
$tzOffset = $_POST['tzoffset'] ?? 0;
$chosen = $_POST['src'] ?? null;
// Which field the caller is asking about. Absent means "whatever is missing".
$field = $_POST['field'] ?? null;
if ($field !== 'added' && $field !== 'created') {
    $field = null;
}

$sessionDir = fixdateSessionDir();
$results = [];
$errors = [];
$candidates = [];

if (($mode === 'restore' || $mode === 'clear') && !$intact) {
    // Part of the request never arrived. Acting on what did would restore some
    // unpredictable subset and report it as a success, which is how this went
    // unnoticed in the first place.
    $mode = 'probe';
}

if ($mode === 'restore' || $mode === 'clear') {
    $states = fixdateCurrentStates($hashes);
    if ($states === null) {
        // A single unreadable torrent — removed between the click and the
        // request, say — faults the whole batch. Reading one at a time costs a
        // round trip each but names the torrent that actually failed instead of
        // condemning the other hundred and ninety-nine.
        $states = [];
        foreach ($hashes as $hash) {
            $states[$hash] = fixdateCurrentState($hash);
        }
    }

    foreach ($hashes as $hash) {
        $state = $states[$hash] ?? null;
        if ($state === null) {
            $errors[] = ['desc' => 'theUILang.fixdateFailed', 'prm' => $hash];
            continue;
        }
        $record = fixdate_parse($state['fixdate']);

        if ($mode === 'clear') {
            if ($record === null) {
                continue;
            }
            // Clear only what this plugin actually wrote. An addtime it never
            // set belongs to somebody else — seedingtime, or a restore from an
            // earlier session — and wiping it would be data loss, not an undo.
            $addtime = $record['added'] !== null ? 0 : null;
            // A torrent appears in results or in errors, never in both: the
            // client counts one against the other to report what happened.
            if (fixdateWrite($hash, $addtime, '')) {
                $results[$hash] = null;
            } else {
                $errors[] = ['desc' => 'theUILang.fixdateFailed', 'prm' => $hash];
            }
            continue;
        }

        $ts = null;
        $src = null;
        if ($date !== null && count($hashes) === 1) {
            $ts = fixdate_date_to_ts($date, $floor, $now, $tzOffset);
            $src = 'manual';
        } elseif ($chosen !== null && count($hashes) === 1) {
            // The dialog names a source; its value is read here rather than
            // taken from the request. The browser may say which source to use,
            // it never says what that source contains.
            foreach (fixdateCandidates($sessionDir, $hash, $floor, $now) as $candidate) {
                if ($candidate['id'] === $chosen) {
                    $ts = $candidate['ts'];
                    $src = $candidate['id'];
                    break;
                }
            }
        } else {
            $ts = fixdateSessionMtime($sessionDir, $hash, $floor, $now);
            $src = 'session_mtime';
        }

        if ($ts === null) {
            $errors[] = ['desc' => 'theUILang.fixdateFailed', 'prm' => $hash];
            continue;
        }

        $updates = fixdate_plan_updates($state, $record, $field, $ts);
        if (!$updates) {
            continue;
        }

        // The custom field this plugin owns records both dates; addtime is the
        // one it shares with seedingtime, so it is written only when the plan
        // says so and left untouched otherwise.
        $addtime = isset($updates['added']) ? $ts : null;
        $blob = fixdate_serialize(fixdate_merge_record($record, $updates, $src, $now));
        fixdateDebug("restore $hash -> $blob");

        if (fixdateWrite($hash, $addtime, $blob)) {
            $results[$hash] = $blob;
        } else {
            $errors[] = ['desc' => 'theUILang.fixdateFailed', 'prm' => $hash];
        }
    }
}

if ($mode === 'candidates' && count($hashes) === 1) {
    $candidates = fixdateCandidates($sessionDir, $hashes[0], $floor, $now);
}

CachedEcho::send(
    JSON::safeEncode([
        'hasSession' => $sessionDir !== null,
        'marker' => (string) $fixdate_marker,
        'results' => $results,
        'errors' => $errors,
        'candidates' => $candidates,
        'incomplete' => !$intact,
    ]),
    'application/json'
);
