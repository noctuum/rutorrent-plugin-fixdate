/*
 * PLUGIN fixdate
 *
 * Restores missing "Added On" and "Created On" dates.
 *
 * Layout: pure functions first, ruTorrent hooks second. Everything above the
 * "hooks" banner is free of DOM and RPC access, and is what tests/init.test.mjs
 * exercises.
 */

/* The ruTorrent globals this file uses. The list grows task by task: ESLint
   treats a declared-but-unreferenced global as an error, so it can only ever
   name what the file actually touches. */
/* global plugin, iv, theConverter, theUILang, theWebUI, theRequestManager,
   theContextMenu, theDialogManager, thePlugins, dxSTable, askYesNo, noty, $,
   document, setTimeout, CMENU_CHILD, CMENU_SEP */

plugin.loadLang();
plugin.loadMainCSS();

var FIXDATE_BLOB_VERSION = "v1";
var FIXDATE_BLOB_KEYS = ["created", "added", "src", "at"];

// Hashes per request. PHP accepts max_input_vars of them — 1000 unless an
// administrator says otherwise — and silently discards the rest, so this stays
// far enough below the default that a lowered limit is still survivable.
var FIXDATE_CHUNK = 200;

// Above this many torrents a restore asks first. Writing to a handful is what
// the menu entry looks like it does; writing to hundreds is not.
var FIXDATE_CONFIRM_ABOVE = 20;

/**
 * Mirror of fixdate_parse() in fixdate.php. Returns null for anything this
 * plugin did not write, so an unrelated custom field can never be mistaken for
 * our own record.
 */
function fixdateParse(blob) {
	if (typeof blob !== "string" || blob === "") {
		return null;
	}
	var parts = blob.split(";");
	if (parts.shift() !== FIXDATE_BLOB_VERSION) {
		return null;
	}
	var out = { created: null, added: null, src: null, at: null };
	for (var i = 0; i < parts.length; i++) {
		var eq = parts[i].indexOf("=");
		if (eq === -1) {
			continue;
		}
		var key = parts[i].substring(0, eq);
		var value = parts[i].substring(eq + 1);
		if (FIXDATE_BLOB_KEYS.indexOf(key) === -1) {
			continue;
		}
		out[key] = key === "src" ? value : parseInt(value, 10) || 0;
	}
	return out;
}

/**
 * Move a reconstructed creation date onto the torrent object so that sorting,
 * filtering and search operate on it like any real date.
 *
 * The real value is preserved on fixdateRealCreated: menu gating has to know
 * whether rTorrent supplied a date, and after substitution torrent.created can
 * no longer answer that.
 *
 * Call this only with a torrent whose `created` still holds the value rTorrent
 * just reported. Running it a second time over an already-substituted object
 * would record the substitution itself as the real date, and the marker would
 * vanish. The request-manager callback satisfies that: every poll rewrites
 * `created` from d.get_creation_date before this runs.
 *
 * Returns true when a substitution happened.
 */
function fixdateIngest(torrent, blob) {
	var record = fixdateParse(blob);
	torrent.fixdate = record;
	torrent.fixdateRealCreated = iv(torrent.created);

	if (torrent.fixdateRealCreated > 0) {
		return false;
	}
	if (!record || !record.created) {
		return false;
	}

	torrent.created = record.created;
	return true;
}

/**
 * Decorate an already-formatted date with the marker.
 *
 * This plugin must never format the value itself. ruTorrent's core formatter
 * turns the Created On column into a date by column index
 * (theFormatter.torrents, case 14), and it runs *after* the plugin wrappers.
 * Formatting first and delegating second fed it a display string, whose iv() is
 * the day number — theConverter.date(11) is "" — so the cell came out empty for
 * every torrent, including those with a genuine creation date.
 *
 * Marking the finished string is both correct and narrower: the raw value is
 * never touched, so sorting cannot be affected and no other plugin's formatting
 * can be undone.
 */
function fixdateMarkText(text, marked, marker) {
	if (!marked || !marker || !text) {
		return text;
	}
	return marker + text;
}

/** Inverse of fixdateMarkText, so a cell can be re-marked from a known state. */
function fixdateStripMarker(text, marker) {
	if (!marker || !text || text.indexOf(marker) !== 0) {
		return text;
	}
	return text.substring(marker.length);
}

/**
 * What the Created On cell should read, given the text ruTorrent produced.
 *
 * Stripping before marking keeps the operation idempotent: the reconciler below
 * runs on every row update, and a cell that is already correct must come out
 * unchanged rather than collecting a second marker.
 */
function fixdateWantedCellText(currentText, marked, marker) {
	return fixdateMarkText(fixdateStripMarker(currentText, marker), marked, marker);
}

/**
 * The browser's UTC offset on a given YYYY-MM-DD, in minutes.
 *
 * Same sign as Date#getTimezoneOffset, which is what the server adds to that
 * date's midnight UTC to arrive at the reader's own midnight. A typed date is a
 * claim about a calendar day, and the column is drawn in browser time, so the
 * two have to be lined up somewhere; here is the only place that knows the
 * offset at all.
 *
 * Measured on the date itself rather than on today. The two can sit on opposite
 * sides of a daylight-saving change, and an hour is enough to move a midnight
 * onto the previous day.
 */
function fixdateTzOffset(ymd) {
	var parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
	if (!parts) {
		return 0;
	}
	var local = new Date(parseInt(parts[1], 10), parseInt(parts[2], 10) - 1, parseInt(parts[3], 10));
	return local.getTimezoneOffset();
}

/**
 * Whether one torrent is missing the Created On this plugin could reconstruct.
 *
 * Created On counts as settled when rTorrent supplies a date or this plugin
 * already reconstructed one. Testing d.creation_date alone would say "missing"
 * forever: that field stays zero by design, since rTorrent has no setter for it
 * and the plugin never writes there.
 */
function fixdateNeedsCreated(fact) {
	var record = fact.fixdate;
	return iv(fact.realCreated) <= 0 && !(record && record.created);
}

/**
 * Whether one torrent is missing an Added On this plugin could fill in.
 *
 * No equivalent of the record clause is needed: the plugin writes the real
 * addtime field, so a restored value is indistinguishable from an original one.
 * The column does have to exist — with no seedingtime there is no addtime on
 * the torrent object at all, and every torrent would look like it needed
 * repairing forever.
 */
function fixdateNeedsAdded(fact, hasAddedColumn) {
	return !!hasAddedColumn && iv(fact.addtime) <= 0;
}

/**
 * Whether a restore of `field` would have anything to do on this torrent.
 *
 * The menu gating and the list of hashes actually sent to the server are both
 * decided here, so the two cannot drift apart: an entry that is offered acts on
 * exactly the torrents the entry was offered for.
 */
function fixdateNeedsWork(fact, field, hasAddedColumn) {
	if (field === "created") {
		return fixdateNeedsCreated(fact);
	}
	if (field === "added") {
		return fixdateNeedsAdded(fact, hasAddedColumn);
	}
	return fixdateNeedsCreated(fact) || fixdateNeedsAdded(fact, hasAddedColumn);
}

/**
 * Pick the singular or the plural wording and fill in the number.
 *
 * English needs both forms, and "restored 1 torrents" in a toast is the kind of
 * detail that makes a plugin look unfinished.
 */
function fixdateCountText(n, one, many) {
	return n === 1 ? one : String(many).replace("%d", String(n));
}

/**
 * Fill named placeholders in a message.
 *
 * Named rather than numbered, because the confirmations carry two counts that
 * are easy to confuse: how many torrents are selected, and the smaller number
 * this plugin would actually touch. A positional placeholder invites a
 * translator to reorder the sentence and quietly swap the two.
 */
function fixdateFill(text, values) {
	var out = String(text);
	for (var key in values) {
		if (Object.prototype.hasOwnProperty.call(values, key)) {
			out = out.split("%" + key + "%").join(String(values[key]));
		}
	}
	return out;
}

/**
 * How a finished run describes itself.
 *
 * A clear and a restore both end by saying how many torrents they touched, and
 * they must not say the same thing about it: "restored 329 torrents" after a
 * clear names the opposite of what happened.
 */
function fixdateRunWording(mode) {
	if (mode === "clear") {
		return { one: theUILang.fixdateClearedOne, many: theUILang.fixdateClearedMany };
	}
	return { one: theUILang.fixdateDoneOne, many: theUILang.fixdateDoneMany };
}

/** How many torrents an answer reports as changed. */
function fixdateCountKeys(results) {
	if (!results || typeof results !== "object") {
		return 0;
	}
	var n = 0;
	for (var key in results) {
		if (Object.prototype.hasOwnProperty.call(results, key)) {
			n++;
		}
	}
	return n;
}

/**
 * Split a list of hashes into requests of at most `size` each.
 *
 * PHP drops input variables past max_input_vars — 1000 by default — without
 * raising anything the caller can see, so a selection of several thousand
 * torrents arrives silently short. Staying well under that limit is the only
 * way to know the server received what was sent.
 */
function fixdateChunk(hashes, size) {
	var chunks = [];
	for (var i = 0; i < hashes.length; i += size) {
		chunks.push(hashes.slice(i, i + size));
	}
	return chunks;
}

/**
 * Decide which context-menu entries are live for the current selection.
 *
 * `facts` is one entry per selected torrent: {realCreated, addtime, fixdate}.
 * `hasSession` reports whether the server can reach rTorrent's session
 * directory — without it there is no trustworthy source and automatic mode has
 * nothing to offer.
 * `hasAddedColumn` reports whether Added On exists in this installation at all;
 * when it does not, the plugin offers Created On and nothing else.
 */
function fixdateMenuState(facts, hasSession, hasAddedColumn) {
	var single = facts.length === 1;
	var needsCreated = false;
	var needsAdded = false;
	var hasRestored = false;

	for (var i = 0; i < facts.length; i++) {
		if (fixdateNeedsCreated(facts[i])) {
			needsCreated = true;
		}
		if (fixdateNeedsAdded(facts[i], hasAddedColumn)) {
			needsAdded = true;
		}
		if (facts[i].fixdate) {
			hasRestored = true;
		}
	}

	var state = {
		auto: hasSession && (needsCreated || needsAdded),
		added: single && needsAdded,
		created: single && needsCreated,
		clear: hasRestored,
		root: false,
	};
	state.root = state.auto || state.added || state.created || state.clear;

	return state;
}

/**
 * Human name of a source, for the tooltip and the dialog rows.
 *
 * A record can reach here without a source: fixdate_serialize drops one it
 * cannot write, and the custom field is editable by anything with RPC access.
 * The fallback says so rather than naming a source, since the point of the
 * tooltip is to be honest about where a reconstructed date came from.
 */
function fixdateSourceName(src) {
	switch (src) {
		case "session_mtime":
			return theUILang.fixdateSourceSessionMtime;
		case "manual":
			return theUILang.fixdateSourceManual;
		case "timestamp_started":
			return theUILang.fixdateSourceTimestampStarted;
		case "timestamp_finished":
			return theUILang.fixdateSourceTimestampFinished;
		case "data_mtime":
			return theUILang.fixdateSourceDataMtime;
		default:
			return theUILang.fixdateSourceUnknown;
	}
}

/** Provenance line shown as the title of a reconstructed date. */
function fixdateTooltip(src) {
	return theUILang.fixdateRestoredFrom + fixdateSourceName(src);
}

/**
 * Whether this torrent's Created On is one the plugin reconstructed, and so
 * must be shown marked.
 *
 * Both halves matter: a record has to exist, and rTorrent has to have supplied
 * nothing of its own. A real creation date always wins and is never marked.
 */
function fixdateIsReconstructed(torrent) {
	return !!(
		torrent &&
		torrent.fixdate &&
		torrent.fixdate.created &&
		iv(torrent.fixdateRealCreated) <= 0
	);
}

/**
 * What automatic mode would pick from this list, or null when it would decline.
 *
 * The dialog shows this as a recommendation, so the user can see what the plugin
 * would have done before overriding it. Manual entry is trusted but can never be
 * a recommendation: there is nobody to type the date.
 */
function fixdateAutoPick(candidates) {
	for (var i = 0; i < candidates.length; i++) {
		if (candidates[i].confidence === "trusted" && candidates[i].id !== "manual") {
			return candidates[i];
		}
	}
	return null;
}

/** Split the list into the group the dialog shows first and the one it warns about. */
function fixdateGroupCandidates(candidates) {
	var groups = { trusted: [], demoted: [] };
	for (var i = 0; i < candidates.length; i++) {
		if (candidates[i].confidence === "trusted") {
			groups.trusted.push(candidates[i]);
		} else {
			groups.demoted.push(candidates[i]);
		}
	}
	return groups;
}

/* ------------------------------------------------------------------ hooks -- */

// Filled in by fixdate/action.php on the first capability probe. Until it
// answers, automatic mode stays withdrawn rather than guessing.
plugin.hasSession = false;
// Null until that same answer names the configured marker. A cell decorated
// before then would carry a prefix conf.php never chose, and the reconciler
// would afterwards be looking for the wrong string to strip — so the marker
// would stay on the cell for good. An empty string is a real answer, meaning
// reconstructed dates are shown without a prefix.
plugin.marker = null;

/**
 * Position of the Created On column inside a row's data and fmtdata arrays.
 *
 * Those arrays are indexed by table.ids — the order the columns were declared
 * in — as dxSTable.prototype.getIdByCol shows: it returns this.ids[col].
 * getColNoById() answers a different question, the position in colOrder, which
 * is the display order and which the user can rearrange by dragging a header.
 * Taking the display position would decorate whichever column happens to sit
 * there instead.
 */
function fixdateCreatedIndex(table) {
	if (!table.ids || typeof table.ids.indexOf !== "function") {
		return -1;
	}
	return table.ids.indexOf("created");
}

/**
 * Bring one Created On cell in line with the plugin's record for that torrent.
 *
 * The column formatter cannot do this. ruTorrent recomputes a cell's text only
 * when its raw value changes — dxSTable.prototype.setValue compares
 * rdata.data[col] before calling format — and the marker depends on data
 * outside the cell, namely whether a fixdate record exists. A restored date
 * settles on its value in the first cycle and never changes again, so a marker
 * missed on that first render would never appear. Measured on the stand: one
 * refresh made 208 setValue calls and not a single format call.
 *
 * Reconciling after every row update instead makes the cell self-correcting in
 * both directions — the marker appears when the record does, and goes away when
 * it is cleared.
 *
 * Returns true when the cell had to be changed.
 */
function fixdateSyncMarker(table, hash, marker, torrent) {
	// Nothing is decorated until the server has named the marker.
	if (marker === null || marker === undefined) {
		return false;
	}
	var row = table.rowdata[hash];
	if (!row || !row.fmtdata) {
		return false;
	}
	var col = fixdateCreatedIndex(table);
	if (col < 0) {
		return false;
	}

	// Prefer the object the caller is holding. ruTorrent fills a row from the
	// freshly parsed response and only then replaces theWebUI.torrents[hash],
	// so during that update the global still describes the previous poll —
	// without the record this plugin has just ingested. Reading it there put
	// the marker a whole poll interval behind the date it belongs to.
	var marked = fixdateIsReconstructed(torrent || theWebUI.torrents[hash]);
	var wanted = fixdateWantedCellText(row.fmtdata[col], marked, marker);
	if (wanted === row.fmtdata[col]) {
		return false;
	}

	row.fmtdata[col] = wanted;
	fixdatePaintCell(table, hash, wanted);
	table.markRowDirty(hash, "col", col);
	return true;
}

/**
 * Write the text straight into the rendered cell.
 *
 * markRowDirty() only queues a repaint, and ruTorrent performs it on its own
 * render tick — in practice one poll interval later. Updating the model alone
 * leaves the screen showing the previous text for several seconds, which is the
 * lag a user actually notices; the model is already correct by then, so it
 * cannot be seen by inspecting fmtdata.
 *
 * Note the second index: the DOM cell is addressed by display position
 * (colOrder), while fmtdata is addressed by declaration order. On a table whose
 * columns have been rearranged the two differ.
 */
function fixdatePaintCell(table, hash, text) {
	if (typeof document === "undefined" || typeof table.getColNoById !== "function") {
		return;
	}
	var tr = document.getElementById(hash);
	if (!tr) {
		return;
	}
	var td = tr.children[table.getColNoById("created")];
	// The text of a cell lives in a <div> the row builder appends to the <td>
	// (stable.js createRow), and every later repaint reaches it as
	// $(td.lastChild).text(value). Writing the <td> itself would collapse it to
	// a single text node, on which that assignment does nothing — the cell
	// would keep whatever it said at that moment for the rest of its life.
	if (td && td.lastChild) {
		td.lastChild.textContent = text;
	}
}

if (plugin.canChangeColumns()) {
	// setRowById is the single funnel for torrent rows — webui.js calls
	// table.setRowById(torrent, hash, ...) — so it is the one place that knows
	// both the table and which torrent a row belongs to.
	plugin.setRowById = dxSTable.prototype.setRowById;
	dxSTable.prototype.setRowById = function (ids, sId, icon, attr) {
		var result = plugin.setRowById.call(this, ids, sId, icon, attr);
		if (plugin.enabled && this === theWebUI.getTable("trt")) {
			// `ids` is the torrent object this update was built from — the one
			// carrying the record, unlike theWebUI.torrents[sId] at this point.
			fixdateSyncMarker(this, sId, plugin.marker, ids);
		}
		return result;
	};

	plugin.config = theWebUI.config;
	theWebUI.config = function () {
		plugin.config.call(this);
		if (!plugin.enabled) {
			return;
		}

		plugin.reqId = theRequestManager.addRequest(
			"trt",
			theRequestManager.map("d.get_custom=") + "fixdate",
			function (hash, torrent, value) {
				fixdateIngest(torrent, value);
				// Deferred to the end of the current task, because the cell this
				// marks is written later in the same pass over the response.
				// Marking inline would run against the previous text and do
				// nothing, leaving the date on screen unmarked until some later
				// update happened to touch the cell again.
				setTimeout(function () {
					fixdateSyncMarker(theWebUI.getTable("trt"), hash, plugin.marker);
				}, 0);
			}
		);
	};
}

// The details panel writes Created On as
// $("#co").text(theConverter.date(iv(d.created))) inside theWebUI.updateDetails.
// Wrapping rather than replacing keeps every other field, and any other
// plugin's wrap, intact.
plugin.updateDetails = theWebUI.updateDetails;
theWebUI.updateDetails = function () {
	plugin.updateDetails.call(this);

	// #co is a single element reused for every torrent, and the original only
	// ever writes its text. The tooltip is this plugin's alone to add, so it is
	// this plugin's to take off again — otherwise a claim about a reconstructed
	// date would stay attached to the next torrent's genuine one.
	var co = $("#co");
	var torrent = this.torrents[this.dID];
	if (!plugin.enabled || !fixdateIsReconstructed(torrent)) {
		co.removeAttr("title");
		return;
	}
	// Same rule as the column: the original has already written the date, so
	// only the marker is added on top of it.
	co.text(fixdateMarkText(co.text(), true, plugin.marker)).attr(
		"title",
		fixdateTooltip(torrent.fixdate.src)
	);
};

/**
 * Turning the plugin off in Settings reaches here on the live page — no reload —
 * because doneplugins.php answers with thePlugins.get('fixdate').remove().
 *
 * The wrappers around setRowById, config and updateDetails stay installed.
 * Unwinding them is not safe: another plugin may have wrapped ours since, and
 * restoring the original would drop theirs. They consult plugin.enabled instead,
 * which rPlugin.disable() clears the moment this returns.
 *
 * The cells are left as they are on purpose. The record is dropped with the
 * request, so the next poll rewrites `created` from d.creation_date and
 * ruTorrent reformats the cell on its own. Until then the date on screen is
 * still the reconstructed one, and it is better shown marked than bare.
 */
plugin.onRemove = function () {
	theRequestManager.removeRequest("trt", plugin.reqId);
};

/* ----------------------------------------------------------- menu, dialog -- */

/**
 * Whether this installation has an Added On column at all.
 *
 * addtime is seedingtime's custom field, and that plugin is what reads it back
 * onto the torrent object and renders the column. Without it an Added On this
 * plugin wrote would be a value nothing displays, so the whole half is withdrawn
 * rather than offered blind.
 *
 * Asked at the moment it is needed rather than once at load: plugins register in
 * runlevel order and this one may well run first.
 */
function fixdateHasAddedColumn() {
	return !!(thePlugins && thePlugins.isInstalled("seedingtime"));
}

/** What fixdateNeedsWork and fixdateMenuState read off a torrent. */
function fixdateFactOf(torrent) {
	return {
		realCreated: torrent.fixdateRealCreated,
		addtime: torrent.addtime,
		fixdate: torrent.fixdate,
	};
}

/** One {realCreated, addtime, fixdate} record per selected torrent. */
function fixdateSelectionFacts() {
	var facts = [];
	var sel = theWebUI.getTable("trt").rowSel;
	for (var hash in sel) {
		if (!sel[hash] || hash.length !== 40) {
			continue;
		}
		var torrent = theWebUI.torrents[hash];
		if (!torrent) {
			continue;
		}
		facts.push(fixdateFactOf(torrent));
	}
	return facts;
}

function fixdateSelectedHashes() {
	var hashes = [];
	var sel = theWebUI.getTable("trt").rowSel;
	for (var hash in sel) {
		if (sel[hash] && hash.length === 40) {
			hashes.push(hash);
		}
	}
	return hashes;
}

/**
 * The selected torrents a restore of `field` would actually change.
 *
 * Selecting everything is how people use a torrent list, and most of what they
 * select already has both dates. Sending the whole selection makes the server
 * read the state of thousands of torrents to discover it has nothing to do to
 * almost all of them, and pushes the request past the limit on how many values
 * PHP will accept. The client already knows which ones are short a date — the
 * same test decides the menu — so it sends those and no others.
 */
function fixdateHashesNeedingWork(field) {
	var hashes = [];
	var sel = theWebUI.getTable("trt").rowSel;
	var hasAddedColumn = fixdateHasAddedColumn();
	for (var hash in sel) {
		if (!sel[hash] || hash.length !== 40) {
			continue;
		}
		var torrent = theWebUI.torrents[hash];
		if (torrent && fixdateNeedsWork(fixdateFactOf(torrent), field, hasAddedColumn)) {
			hashes.push(hash);
		}
	}
	return hashes;
}

/**
 * Re-mark every row already on screen.
 *
 * Needed the moment the marker becomes known: rows drawn before the probe
 * answered were deliberately left alone, and a probe carries no torrent data of
 * its own to trigger a redraw. Rows drawn afterwards are marked as they arrive.
 */
function fixdateSyncAll() {
	var table = theWebUI.tables && theWebUI.tables.trt ? theWebUI.getTable("trt") : null;
	if (!table || !table.rowdata) {
		return;
	}
	for (var hash in table.rowdata) {
		fixdateSyncMarker(table, hash, plugin.marker);
	}
}

/** Hashes in the selection this plugin has actually written to. */
function fixdateHashesWithRecord() {
	var hashes = [];
	var sel = theWebUI.getTable("trt").rowSel;
	for (var hash in sel) {
		if (!sel[hash] || hash.length !== 40) {
			continue;
		}
		var torrent = theWebUI.torrents[hash];
		if (torrent && torrent.fixdate) {
			hashes.push(hash);
		}
	}
	return hashes;
}

/** Send one request. `done` receives the parsed answer, or null if it failed. */
function fixdateSend(mode, hashes, date, src, field, done) {
	// Order matters. PHP stops accepting input variables once a request carries
	// more than max_input_vars of them and drops the rest, so everything the
	// server needs in order to notice that has to be sent ahead of the list
	// that would trigger it — the declared count most of all.
	var data = { mode: mode, count: hashes ? hashes.length : 0 };
	// Absent means "whatever is missing" — the automatic path. The dialogs name
	// the one field they are about, so that asking to restore Created On does
	// not quietly fill in Added On as well.
	if (field) {
		data.field = field;
	}
	if (date) {
		data.date = date;
		data.tzoffset = fixdateTzOffset(date);
	}
	if (src) {
		data.src = src;
	}
	data["hash[]"] = hashes;

	$.ajax({
		type: "POST",
		url: plugin.path + "action.php",
		dataType: "json",
		timeout: theWebUI.settings["webui.reqtimeout"],
		data: data,
		success: function (response) {
			var markerWasUnknown = plugin.marker === null;
			plugin.hasSession = !!response.hasSession;
			plugin.marker = typeof response.marker === "string" ? response.marker : "";
			// A probe changes no torrent, so there is nothing to refetch — but
			// the answer it carries is the marker, and rows already on screen
			// were left undecorated waiting for it.
			if (mode === "probe" && markerWasUnknown) {
				fixdateSyncAll();
			}
			if (done) {
				done(response);
			}
		},
		error: function () {
			if (done) {
				done(null);
			}
		},
	});
}

/**
 * Work through a selection one bounded request at a time.
 *
 * Sequential rather than parallel: every request has rTorrent at the other end
 * of it, and a selection of thousands fired at once would be a burst of load
 * for no gain in wall-clock time.
 *
 * The refresh happens once, at the end. theWebUI.update() refetches the whole
 * torrent list, which on a list of thousands costs more than the restore did,
 * and running it per request would make the plugin the slowest thing on the
 * page.
 */
function fixdateRun(mode, hashes, date, src, field) {
	var chunks = fixdateChunk(hashes, FIXDATE_CHUNK);
	var done = 0;
	var failed = 0;
	var incomplete = false;
	var index = 0;

	function finish() {
		theWebUI.update();
		if (incomplete) {
			noty(theUILang.fixdateIncomplete, "error");
		} else if (failed) {
			noty(
				fixdateCountText(failed, theUILang.fixdateFailedOne, theUILang.fixdateFailedMany),
				"error"
			);
		} else {
			var wording = fixdateRunWording(mode);
			noty(fixdateCountText(done, wording.one, wording.many), "information");
		}
	}

	function step() {
		if (index >= chunks.length) {
			finish();
			return;
		}
		var size = chunks[index].length;
		fixdateSend(mode, chunks[index], date, src, field, function (response) {
			if (!response) {
				failed += size;
			} else {
				if (response.incomplete) {
					incomplete = true;
				}
				done += response.results ? fixdateCountKeys(response.results) : 0;
				failed += response.errors ? response.errors.length : 0;
			}
			index++;
			step();
		});
	}

	step();
}

/** Stash the work a confirmation dialog is about to ask permission for. */
function fixdateQueue(mode, hashes, field) {
	plugin.pending = { mode: mode, hashes: hashes, field: field };
}

theWebUI.fixdateRunPending = function () {
	var pending = plugin.pending;
	plugin.pending = null;
	if (pending) {
		fixdateRun(pending.mode, pending.hashes, null, null, pending.field);
	}
};

theWebUI.fixdateAuto = function () {
	// With no Added On column there is nothing to fill there, so the automatic
	// pass is narrowed to the one date this installation can actually show.
	var field = fixdateHasAddedColumn() ? null : "created";
	var hashes = fixdateHashesNeedingWork(field);
	if (!hashes.length) {
		noty(theUILang.fixdateNothingToRestore, "information");
		return;
	}
	fixdateQueue("restore", hashes, field);
	if (hashes.length > FIXDATE_CONFIRM_ABOVE) {
		// Both counts, because they are rarely the same number and the smaller
		// one arrives out of nowhere otherwise: selecting a whole list of
		// thousands and being asked about a few hundred reads like a mistake
		// unless the question says where the few hundred came from.
		askYesNo(
			theUILang.fixdateMenu,
			fixdateFill(theUILang.fixdateConfirmMany, {
				selected: fixdateSelectedHashes().length,
				missing: hashes.length,
			}),
			theWebUI.fixdateRunPending
		);
		return;
	}
	theWebUI.fixdateRunPending();
};

theWebUI.fixdateClear = function () {
	var hashes = fixdateHashesWithRecord();
	if (!hashes.length) {
		noty(theUILang.fixdateNothingToClear, "information");
		return;
	}
	fixdateQueue("clear", hashes, null);
	if (hashes.length > 1) {
		askYesNo(
			theUILang.fixdateMenu,
			fixdateFill(theUILang.fixdateClearPrompt, {
				selected: fixdateSelectedHashes().length,
				restored: hashes.length,
			}),
			theWebUI.fixdateRunPending
		);
		return;
	}
	theWebUI.fixdateRunPending();
};

/* Menu command for a theWebUI method. The click event jQuery passes stays out
   of the method's arguments. */
function fixdateCommand(method, arg) {
	return function () {
		method.call(theWebUI, arg);
	};
}

if (plugin.canChangeMenu()) {
	plugin.createMenu = theWebUI.createMenu;
	theWebUI.createMenu = function (e, id) {
		plugin.createMenu.call(this, e, id);
		if (!plugin.enabled) {
			return;
		}

		// The capability probe runs once at load. If it happened while rTorrent
		// was still starting — the container reports itself healthy well before
		// its RPC socket accepts anything — the answer was a false negative that
		// would otherwise stick until the page is reloaded. Ask again, cheaply,
		// whenever the menu opens without a session; this menu still shows the
		// entry greyed, the next one will not.
		if (!plugin.hasSession) {
			fixdateSend("probe", [], null);
		}

		var state = fixdateMenuState(
			fixdateSelectionFacts(),
			plugin.hasSession,
			fixdateHasAddedColumn()
		);
		if (!state.root) {
			return;
		}

		// ruTorrent 5.3.17 and later run a menu command only when it is a
		// function, and draw an entry that carries a string greyed out.
		var children = [
			[theUILang.fixdateAuto, state.auto ? fixdateCommand(theWebUI.fixdateAuto) : null],
			[
				theUILang.fixdateAdded,
				state.added ? fixdateCommand(theWebUI.fixdateDialog, "added") : null,
			],
			[
				theUILang.fixdateCreated,
				state.created ? fixdateCommand(theWebUI.fixdateDialog, "created") : null,
			],
			[CMENU_SEP],
			[theUILang.fixdateClear, state.clear ? fixdateCommand(theWebUI.fixdateClear) : null],
		];

		theContextMenu.add([CMENU_CHILD, theUILang.fixdateMenu, children]);
	};
}

function fixdateCandidateRow(candidate, recommended) {
	var label = theConverter.date(candidate.ts) + " — " + fixdateSourceName(candidate.id);
	if (recommended) {
		label += " (" + theUILang.fixdateRecommended + ")";
	}
	return $("<div>").append(
		$("<label>").append(
			$("<input>").attr({ type: "radio", name: "fixdate_src", value: candidate.id }),
			$("<span>").text(" " + label)
		)
	);
}

function fixdateRenderCandidates(candidates) {
	var groups = fixdateGroupCandidates(candidates);
	var pick = fixdateAutoPick(candidates);
	var list = $("#fixdate_candidates").empty();
	var i;

	for (i = 0; i < groups.trusted.length; i++) {
		list.append(fixdateCandidateRow(groups.trusted[i], !!pick && groups.trusted[i].id === pick.id));
	}

	// Pre-select the recommendation so the dialog is immediately actionable and
	// the suggested answer is visible rather than merely labelled.
	if (pick) {
		$("input[name=fixdate_src][value=" + pick.id + "]").prop("checked", true);
	}

	if (groups.demoted.length) {
		list.append(
			$("<div>")
				.addClass("fixdate-demoted")
				.append(
					$("<strong>").text(theUILang.fixdateDemoted),
					$("<div>").text(theUILang.fixdateDemotedNote)
				)
		);
		for (i = 0; i < groups.demoted.length; i++) {
			list.append(fixdateCandidateRow(groups.demoted[i], false));
		}
	}
}

theWebUI.fixdateDialog = function (field) {
	plugin.dialogField = field;
	var hashes = fixdateSelectedHashes();
	if (hashes.length !== 1) {
		return;
	}

	$.ajax({
		type: "POST",
		url: plugin.path + "action.php",
		dataType: "json",
		timeout: theWebUI.settings["webui.reqtimeout"],
		data: { mode: "candidates", "hash[]": hashes },
		success: function (response) {
			plugin.hasSession = !!response.hasSession;
			plugin.marker = response.marker;
			fixdateRenderCandidates(response.candidates || []);
			theDialogManager.show("dlg_fixdate");
		},
		error: function () {
			noty(theUILang.fixdateFailed, "error");
		},
	});
};

theWebUI.fixdateApplyDialog = function () {
	var src = $("input[name=fixdate_src]:checked").val();
	if (!src) {
		return;
	}

	// Manual entry is one of the options in the same radio group, so the choice
	// between a discovered source and a typed date is a single decision rather
	// than two controls competing for the OK button.
	if (src === "manual") {
		var date = $("#fixdate_date").val();
		if (!date) {
			return;
		}
		theDialogManager.hide("dlg_fixdate");
		fixdateSend("restore", fixdateSelectedHashes(), date, null, plugin.dialogField);
		return;
	}

	theDialogManager.hide("dlg_fixdate");
	fixdateSend("restore", fixdateSelectedHashes(), null, src, plugin.dialogField);
};

plugin.onLangLoaded = function () {
	// The manual row lives outside #fixdate_candidates, which is emptied and
	// rebuilt on every open, but shares the radio group so it reads as one more
	// option rather than a second, competing control.
	var manualRow = $("<div>")
		.addClass("fixdate-manual")
		.append(
			$("<label>").append(
				$("<input>").attr({ type: "radio", name: "fixdate_src", value: "manual" }),
				$("<span>").text(" " + theUILang.fixdateManualEntry + " "),
				$("<input>")
					.attr({ type: "date", id: "fixdate_date" })
					.on("focus change", function () {
						$("input[name=fixdate_src][value=manual]").prop("checked", true);
					})
			)
		);

	var content = $("<div>")
		.addClass("cont")
		.append(
			$("<div>").addClass("fixdate-heading").text(theUILang.fixdateCandidates),
			$("<div>").attr({ id: "fixdate_candidates" }),
			manualRow
		);
	var buttons = $("<div>").append(
		$("<button>")
			.attr({ type: "button" })
			.addClass("OK")
			.on("click", function () {
				theWebUI.fixdateApplyDialog();
				return false;
			})
			.text(theUILang.ok),
		$("<button>").attr({ type: "button" }).addClass("Cancel").text(theUILang.Cancel)
	);
	theDialogManager.make("dlg_fixdate", theUILang.fixdateMenu, [content, buttons], true);
};

// Ask once at load whether the session directory is reachable, so the menu can
// be gated correctly the first time it is opened.
fixdateSend("probe", [], null);
