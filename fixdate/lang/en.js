/*
 * PLUGIN fixdate
 *
 * English language file.
 */

/* global theUILang, thePlugins */

theUILang.fixdateMenu = "Fix dates";
theUILang.fixdateAuto = "Restore automatically";
theUILang.fixdateAdded = "Restore added date...";
theUILang.fixdateCreated = "Restore created date...";
theUILang.fixdateClear = "Clear restored dates";
// "Remove" sits next to a count of torrents, and ruTorrent's own menu uses that
// word for deleting one. Name what is being removed, and say what is not.
theUILang.fixdateClearPrompt =
	"%selected% torrents are selected. %restored% of them carry dates this plugin restored. Remove those dates? The torrents themselves are not touched.";
theUILang.fixdateRestoredFrom = "Restored from ";
theUILang.fixdateSourceSessionMtime = "the session file timestamp";
theUILang.fixdateSourceManual = "manual entry";
theUILang.fixdateFailed = "fixdate: could not restore dates";
theUILang.fixdateNothingToRestore = "fixdate: nothing in the selection is missing a date";
theUILang.fixdateNothingToClear = "fixdate: no dates in the selection were restored by this plugin";
// What is restored and cleared is dates. The torrents are only where they live,
// and a message that says otherwise is alarming in a torrent client.
// Each pair reads one under the other in the log, so the singular and the plural
// must differ in nothing but the count and the noun.
theUILang.fixdateDoneOne = "fixdate: restored dates on one torrent";
theUILang.fixdateDoneMany = "fixdate: restored dates on %d torrents";
theUILang.fixdateClearedOne = "fixdate: cleared dates on one torrent";
theUILang.fixdateClearedMany = "fixdate: cleared dates on %d torrents";
theUILang.fixdateFailedOne = "fixdate: could not update dates on one torrent";
theUILang.fixdateFailedMany = "fixdate: could not update dates on %d torrents";
theUILang.fixdateConfirmMany =
	"%selected% torrents are selected. %missing% of them are missing at least one date. Restore dates on those %missing%?";
theUILang.fixdateIncomplete =
	"fixdate: the request did not arrive intact and nothing was changed. PHP's max_input_vars is lower than this plugin expects.";
theUILang.fixdateCandidates = "Where this date could come from";
theUILang.fixdateDemoted = "Unreliable sources";
theUILang.fixdateDemotedNote =
	"These record when the torrent was first started or finished, not when it was added. A torrent loaded by autoload and started weeks later will report the wrong date.";
theUILang.fixdateRecommended = "recommended";
theUILang.fixdateManualEntry = "Enter a date";
theUILang.fixdateSourceTimestampStarted = "the first start timestamp";
theUILang.fixdateSourceTimestampFinished = "the finish timestamp";
theUILang.fixdateSourceDataMtime = "the data file timestamp";
theUILang.fixdateSourceUnknown = "an unnamed source";

thePlugins.get("fixdate").langLoaded();
