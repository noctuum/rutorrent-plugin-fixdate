<?php
// Plain-PHP test runner. Zero dependencies on purpose: the only thing the
// server side of this plugin needs to be testable is a PHP binary.
// Run with `php tests/php/run.php` from the repository root.

require_once __DIR__ . '/../../fixdate/fixdate.php';

$passed = 0;
$failed = 0;

function t(string $name, $actual, $expected): void
{
    global $passed, $failed;
    if ($actual === $expected) {
        $passed++;
        return;
    }
    $failed++;
    fwrite(STDERR, sprintf(
        "FAIL %s\n  expected: %s\n  actual:   %s\n",
        $name,
        var_export($expected, true),
        var_export($actual, true)
    ));
}

$now = 1756377600;   // 2026-08-28 12:00:00 UTC
$floor = 978307200;  // 2001-01-01 00:00:00 UTC

// --- fixdate_is_valid_hash ---
t('hash: valid uppercase', fixdate_is_valid_hash(str_repeat('A1', 20)), true);
t('hash: valid lowercase', fixdate_is_valid_hash(str_repeat('a1', 20)), true);
t('hash: too short', fixdate_is_valid_hash(str_repeat('A', 39)), false);
t('hash: too long', fixdate_is_valid_hash(str_repeat('A', 41)), false);
t('hash: non-hex', fixdate_is_valid_hash(str_repeat('Z', 40)), false);
t('hash: not a string', fixdate_is_valid_hash(null), false);

// --- fixdate_session_torrent_path ---
t(
    'path: uppercases the hash',
    fixdate_session_torrent_path('/data/.session', str_repeat('ab', 20)),
    '/data/.session/' . str_repeat('AB', 20) . '.torrent'
);
t(
    'path: tolerates a trailing slash',
    fixdate_session_torrent_path('/data/.session/', str_repeat('ab', 20)),
    '/data/.session/' . str_repeat('AB', 20) . '.torrent'
);
t('path: rejects a bad hash', fixdate_session_torrent_path('/data/.session', 'nope'), null);
t('path: rejects an empty dir', fixdate_session_torrent_path('', str_repeat('a', 40)), null);

// --- fixdate_is_plausible_ts ---
t('plausible: inside the window', fixdate_is_plausible_ts(1554987600, $floor, $now), true);
t('plausible: exactly the floor', fixdate_is_plausible_ts($floor, $floor, $now), true);
t('plausible: exactly now', fixdate_is_plausible_ts($now, $floor, $now), true);
t('plausible: before the floor', fixdate_is_plausible_ts(946684800, $floor, $now), false);
t('plausible: in the future', fixdate_is_plausible_ts($now + 1, $floor, $now), false);
t('plausible: zero', fixdate_is_plausible_ts(0, $floor, $now), false);
// filemtime() and XMLRPC both hand this function strings in production, which
// is the input it was written to accept and the one never exercised until now.
t('plausible: a numeric string', fixdate_is_plausible_ts('1554987600', $floor, $now), true);
t('plausible: a numeric string below the floor', fixdate_is_plausible_ts('946684800', $floor, $now), false);
t('plausible: a numeric string in the future', fixdate_is_plausible_ts((string) ($now + 1), $floor, $now), false);
t('plausible: words', fixdate_is_plausible_ts('yesterday', $floor, $now), false);
t('plausible: an empty string', fixdate_is_plausible_ts('', $floor, $now), false);
t('plausible: null', fixdate_is_plausible_ts(null, $floor, $now), false);
t('plausible: a float', fixdate_is_plausible_ts(1554987600.5, $floor, $now), false);
t('plausible: a negative integer', fixdate_is_plausible_ts(-1, $floor, $now), false);

// --- fixdate_date_to_ts ---
t('date: rejects the 13th month', fixdate_date_to_ts('2019-13-01', $floor, $now), null);
t('date: rejects 31 February', fixdate_date_to_ts('2019-02-31', $floor, $now), null);
t('date: accepts a leap day', fixdate_date_to_ts('2020-02-29', $floor, $now) !== null, true);
t('date: rejects a non-leap 29 February', fixdate_date_to_ts('2019-02-29', $floor, $now), null);
t('date: rejects a malformed string', fixdate_date_to_ts('11.04.2019', $floor, $now), null);
t('date: rejects a unix timestamp', fixdate_date_to_ts('1554987600', $floor, $now), null);
t('date: rejects the future', fixdate_date_to_ts('2030-01-01', $floor, $now), null);
t('date: rejects below the floor', fixdate_date_to_ts('1999-01-01', $floor, $now), null);
t('date: rejects null', fixdate_date_to_ts(null, $floor, $now), null);

// --- fixdate_tz_offset ---
t('tz: no offset', fixdate_tz_offset(0), 0);
t('tz: UTC+2', fixdate_tz_offset(-120), -120);
t('tz: UTC-5', fixdate_tz_offset(300), 300);
t('tz: UTC+14, the eastern extreme', fixdate_tz_offset(-840), -840);
t('tz: UTC-12, the western extreme', fixdate_tz_offset(720), 720);
t('tz: past the eastern extreme', fixdate_tz_offset(-841), 0);
t('tz: past the western extreme', fixdate_tz_offset(721), 0);
t('tz: arrives from the request as a string', fixdate_tz_offset('-120'), -120);
t('tz: not a number', fixdate_tz_offset('abc'), 0);
t('tz: absent', fixdate_tz_offset(null), 0);

// A typed date is a calendar day, and the column is drawn in the reader's own
// timezone, so the offset the browser reports is what makes the two agree.
$aprilUtc = (int) gmmktime(0, 0, 0, 4, 11, 2019);
t('date: with no offset it is midnight UTC', fixdate_date_to_ts('2019-04-11', $floor, $now), $aprilUtc);
t(
    'date: UTC+2 midnight is two hours earlier',
    fixdate_date_to_ts('2019-04-11', $floor, $now, -120),
    $aprilUtc - 7200
);
t(
    'date: UTC-5 midnight is five hours later',
    fixdate_date_to_ts('2019-04-11', $floor, $now, 300),
    $aprilUtc + 18000
);
t(
    'date: an offset no browser could report is ignored',
    fixdate_date_to_ts('2019-04-11', $floor, $now, 99999),
    $aprilUtc
);

// --- fixdate_serialize / fixdate_parse ---
$blob = fixdate_serialize([
    'created' => 1554987600,
    'added' => 1554987600,
    'src' => 'session_mtime',
    'at' => $now,
]);
t('serialize: full record', $blob, 'v1;created=1554987600;added=1554987600;src=session_mtime;at=' . $now);
t('roundtrip: created', fixdate_parse($blob)['created'], 1554987600);
t('roundtrip: added', fixdate_parse($blob)['added'], 1554987600);
t('roundtrip: src', fixdate_parse($blob)['src'], 'session_mtime');
t('roundtrip: at', fixdate_parse($blob)['at'], $now);

$partial = fixdate_serialize(['created' => 1554987600, 'src' => 'manual', 'at' => $now]);
t('serialize: omits absent fields', $partial, 'v1;created=1554987600;src=manual;at=' . $now);
t('roundtrip: absent field is null', fixdate_parse($partial)['added'], null);

t('parse: empty string', fixdate_parse(''), null);
t('parse: null', fixdate_parse(null), null);
t('parse: unknown version', fixdate_parse('v2;created=1'), null);
t('parse: garbage', fixdate_parse('hello world'), null);
t('parse: ignores unknown keys', fixdate_parse('v1;created=5;bogus=9')['created'], 5);
t('serialize: drops a malformed src', fixdate_serialize(['created' => 5, 'src' => 'bad src!']), 'v1;created=5');

// --- fixdate_floor_ts ---
t('floor: 2001', fixdate_floor_ts(2001), 978307200);

// --- fixdate_merge_record ---
t(
    'merge: nothing existing, one field written',
    fixdate_merge_record(null, ['created' => 100], 'session_mtime', $now),
    ['src' => 'session_mtime', 'at' => $now, 'created' => 100]
);
t(
    'merge: the other field survives a later restore',
    fixdate_merge_record(
        ['created' => 100, 'added' => null, 'src' => 'session_mtime', 'at' => 1],
        ['added' => 200],
        'manual',
        $now
    ),
    ['src' => 'session_mtime', 'at' => $now, 'created' => 100, 'added' => 200]
);
t(
    'merge: an update overrides what was recorded',
    fixdate_merge_record(['created' => 100, 'added' => null], ['created' => 300], 'manual', $now),
    ['src' => 'manual', 'at' => $now, 'created' => 300]
);
t(
    'merge: no fields at all leaves only provenance',
    fixdate_merge_record(null, [], 'session_mtime', $now),
    ['src' => 'session_mtime', 'at' => $now]
);
t(
    'merge: a null in the existing record is not carried',
    fixdate_merge_record(['created' => null, 'added' => 200], ['created' => 400], 'manual', $now),
    ['src' => 'manual', 'at' => $now, 'created' => 400, 'added' => 200]
);

// src speaks about the created date, which is the only one shown as
// reconstructed. Filling in the added date afterwards must not rename it.
t(
    'merge: writing only the added date keeps the created date its source',
    fixdate_merge_record(
        ['created' => 100, 'added' => null, 'src' => 'timestamp_started', 'at' => 1],
        ['added' => 200],
        'session_mtime',
        $now
    ),
    ['src' => 'timestamp_started', 'at' => $now, 'created' => 100, 'added' => 200]
);
t(
    'merge: writing the created date names its new source',
    fixdate_merge_record(
        ['created' => 100, 'added' => 200, 'src' => 'timestamp_started', 'at' => 1],
        ['created' => 300],
        'manual',
        $now
    ),
    ['src' => 'manual', 'at' => $now, 'created' => 300, 'added' => 200]
);
t(
    'merge: an added date with no record at all still records where it came from',
    fixdate_merge_record(null, ['added' => 200], 'session_mtime', $now),
    ['src' => 'session_mtime', 'at' => $now, 'added' => 200]
);

// --- fixdate_count_intact ---
// PHP drops input variables past max_input_vars without raising anything the
// script can see, so the only way to notice is to be told the number first.
t('count: matches', fixdate_count_intact(200, 200), true);
t('count: matches as a string', fixdate_count_intact('200', 200), true);
t('count: truncated request', fixdate_count_intact(7703, 1000), false);
t('count: more than declared', fixdate_count_intact(5, 6), false);
t('count: none declared is taken at face value', fixdate_count_intact(null, 40), true);
t('count: empty string is no declaration', fixdate_count_intact('', 40), true);
t('count: nonsense is refused', fixdate_count_intact('lots', 40), false);
t('count: zero on an empty request', fixdate_count_intact(0, 0), true);

// --- fixdate_map_states ---
$hA = str_repeat('a', 40);
$hB = str_repeat('b', 40);
$answer = [
    $hA, '1554987600', 'v1;created=5;src=manual', '0',
    $hB, '0', '', '1400000000',
];
t(
    'map: lines each torrent up with its own answers',
    fixdate_map_states([$hA, $hB], $answer),
    [
        $hA => ['addtime' => 1554987600, 'fixdate' => 'v1;created=5;src=manual', 'created' => 0],
        $hB => ['addtime' => 0, 'fixdate' => '', 'created' => 1400000000],
    ]
);
t(
    'map: rTorrent answers in uppercase, the request may not',
    fixdate_map_states([strtolower($hA)], [strtoupper($hA), '0', '', '0']) !== null,
    true
);

// Everything below would silently write one torrent's date onto another if the
// mapping trusted position alone. Refusing is the whole point of asking each
// torrent for its own hash.
t('map: a short answer is refused', fixdate_map_states([$hA, $hB], array_slice($answer, 0, 4)), null);
t('map: a long answer is refused', fixdate_map_states([$hA], $answer), null);
t(
    'map: an answer for the wrong torrent is refused',
    fixdate_map_states([$hA, $hB], [$hA, '0', '', '0', $hA, '0', '', '0']),
    null
);
t(
    'map: one missing value shifting the rest is refused',
    fixdate_map_states([$hA, $hB], [$hA, '0', '', $hB, '0', '', '0', '0']),
    null
);
t('map: nothing asked for, nothing returned', fixdate_map_states([], []), []);

// --- fixdate_field_is_empty ---
// The distinction the whole write guard rests on: an integer was read, anything
// else was not. null <= 0 holds in PHP, so a failed read must not be compared.
t('empty field: zero', fixdate_field_is_empty(0), true);
t('empty field: negative', fixdate_field_is_empty(-1), true);
t('empty field: a real date', fixdate_field_is_empty(1554987600), false);
t('empty field: a failed read', fixdate_field_is_empty(null), false);
t('empty field: a string is not a read value', fixdate_field_is_empty('0'), false);

// --- fixdate_plan_updates ---
$ts = 1554987600;
$blank = ['addtime' => 0, 'created' => 0, 'fixdate' => ''];
$hasCreatedRecord = ['created' => 1500000000, 'added' => null, 'src' => 'timestamp_started', 'at' => 1];

t(
    'plan: both dates missing, nothing asked for in particular',
    fixdate_plan_updates($blank, null, null, $ts),
    ['added' => $ts, 'created' => $ts]
);
t(
    'plan: asking for the created date leaves added alone',
    fixdate_plan_updates($blank, null, 'created', $ts),
    ['created' => $ts]
);
t(
    'plan: asking for the added date leaves created alone',
    fixdate_plan_updates($blank, null, 'added', $ts),
    ['added' => $ts]
);
t(
    'plan: an addtime that is already set is kept',
    fixdate_plan_updates(['addtime' => 1400000000, 'created' => 0], null, null, $ts),
    ['created' => $ts]
);
t(
    'plan: a real creation date is kept',
    fixdate_plan_updates(['addtime' => 0, 'created' => 1400000000], null, null, $ts),
    ['added' => $ts]
);

// rTorrent reports 0 for these torrents no matter what this plugin writes, so
// the record is the only thing that remembers a created date was chosen. An
// automatic pass fixing the other field must not walk over it.
t(
    'plan: a reconstructed created date survives an automatic pass',
    fixdate_plan_updates($blank, $hasCreatedRecord, null, $ts),
    ['added' => $ts]
);
t(
    'plan: a reconstructed created date is not replaced on request either',
    fixdate_plan_updates($blank, $hasCreatedRecord, 'created', $ts),
    []
);
t(
    'plan: a record holding only an added date does not block created',
    fixdate_plan_updates($blank, ['created' => null, 'added' => 1500000000], null, $ts),
    ['added' => $ts, 'created' => $ts]
);
t(
    'plan: a record with a zero created date does not block it',
    fixdate_plan_updates($blank, ['created' => 0, 'added' => null], null, $ts),
    ['added' => $ts, 'created' => $ts]
);

// A state that could not be read is not an empty state.
t(
    'plan: a failed read writes nothing',
    fixdate_plan_updates(['addtime' => null, 'created' => null], null, null, $ts),
    []
);
t(
    'plan: a half-read state writes only the field it knows',
    fixdate_plan_updates(['addtime' => 0, 'created' => null], null, null, $ts),
    ['added' => $ts]
);
t('plan: a state with no fields at all writes nothing', fixdate_plan_updates([], null, null, $ts), []);

// --- fixdate_confidence ---
t('confidence: session mtime is trusted', fixdate_confidence('session_mtime'), 'trusted');
t('confidence: manual is trusted', fixdate_confidence('manual'), 'trusted');
t('confidence: first start is unreliable', fixdate_confidence('timestamp_started'), 'unreliable');
t('confidence: finish time is unreliable', fixdate_confidence('timestamp_finished'), 'unreliable');
t('confidence: data mtime is noisy', fixdate_confidence('data_mtime'), 'noisy');
t('confidence: unknown source', fixdate_confidence('something_else'), null);

printf("\n%d passed, %d failed\n", $passed, $failed);
exit($failed === 0 ? 0 : 1);
