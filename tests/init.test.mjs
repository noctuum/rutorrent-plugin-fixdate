// Unit tests for the pure functions in fixdate/init.js.
//
// The shipped file cannot be a module: ruTorrent loads it into the page as a
// plain script, so an `export` would be a syntax error there. node:vm evaluates
// the real file as a script in a sandbox, where its top-level `function`
// declarations land on the sandbox's global object and can be read back off it.
// Nothing in fixdate/ changes to make this work.
//
// In the browser they are not globals: getplugins.php concatenates every
// plugin's init.js into `(function () { var plugin = ...; <file> })();`, so the
// declarations are local to that IIFE. Nothing crosses that boundary except
// what the plugin attaches to theWebUI, which is why every menu and dialog
// handler is named as `theWebUI.fixdate...` rather than bare.
//
// Zero dependencies: node:test, node:assert and node:vm are all stdlib.
//
// Only the pure functions are tested. The hooks that wrap ruTorrent methods are
// left alone deliberately: their interesting failures are ordering against
// other plugins, and a mock reproduces none of that.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "fixdate", "init.js");
const LANG = join(HERE, "..", "fixdate", "lang", "en.js");

// Read once, evaluated per test. Every test gets its own sandbox, so one that
// installs a torrent or a stub page cannot change what the next one sees.
const LANG_SRC = readFileSync(LANG, "utf8");
const INIT_SRC = readFileSync(SRC, "utf8");

// The ruTorrent surface init.js touches while it is being evaluated. When the
// plugin reaches for a new global at module scope this throws and a line has to
// be added here — the price of testing the shipped file unmodified.
export function loadPlugin() {
	const noop = () => {};
	const sandbox = {
		plugin: {
			loadLang: noop,
			loadMainCSS: noop,
			canChangeMenu: () => true,
			canChangeColumns: () => true,
			path: "plugins/fixdate/",
			enabled: true,
			allStuffLoaded: true,
		},
		thePlugins: { get: () => ({ langLoaded: noop }), isInstalled: () => true },
		theWebUI: {
			config: noop,
			createMenu: noop,
			updateDetails: noop,
			settings: {},
			torrents: {},
			dID: "",
			tables: {
				trt: {
					columns: [],
					format: (table, arr) => arr,
					getIdByCol: () => "created",
				},
			},
			getTable: () => ({ selCount: 1, rowSel: {} }),
		},
		// Patched at load time so the column formatter can learn which row it is
		// rendering; see the hooks section of init.js.
		dxSTable: { prototype: { setRowById: noop, setValue: noop } },
		theRequestManager: { addRequest: () => 0, map: (s) => s, removeRequest: noop },
		theContextMenu: { add: noop, get: () => null },
		theDialogManager: { make: noop, show: noop, hide: noop },
		theConverter: { date: (ts) => `date(${ts})` },
		theUILang: {},
		askYesNo: noop,
		noty: noop,
		iv: (v) => parseInt(v, 10) || 0,
		$: Object.assign(() => ({ text: noop, attr: noop, append: noop }), { ajax: noop }),
		CMENU_CHILD: " 1",
		CMENU_SEP: " 0",
		TYPE_NUMBER: 3,
		console: { warn: noop, log: noop },
		setTimeout: noop,
		// Rows painted by the plugin are looked up here. Tests that care about
		// the rendered cell install their own row; the default is an empty page.
		document: { getElementById: () => null },
	};
	sandbox.window = sandbox;
	vm.createContext(sandbox);
	// The real language file goes in first, so that theUILang holds the strings
	// the plugin actually ships. A key renamed in one file and not the other
	// then fails a test here instead of rendering as "undefined" in the UI.
	vm.runInContext(LANG_SRC, sandbox, { filename: LANG });
	vm.runInContext(INIT_SRC, sandbox, { filename: SRC });
	return sandbox;
}

test("init.js evaluates against the ruTorrent surface", () => {
	const sandbox = loadPlugin();
	assert.equal(typeof sandbox.fixdateParse, "function");
});

let P;
beforeEach(() => {
	P = loadPlugin();
});

test("fixdateParse rejects anything the plugin did not write", () => {
	assert.equal(P.fixdateParse(""), null);
	assert.equal(P.fixdateParse(null), null);
	assert.equal(P.fixdateParse("v2;created=1"), null);
	assert.equal(P.fixdateParse("1554987600"), null);
});

test("fixdateParse round-trips the blob written by the server", () => {
	const parsed = P.fixdateParse(
		"v1;created=1554987600;added=1554987600;src=session_mtime;at=1756377600",
	);
	assert.equal(parsed.created, 1554987600);
	assert.equal(parsed.added, 1554987600);
	assert.equal(parsed.src, "session_mtime");
	assert.equal(parsed.at, 1756377600);
});

test("fixdateIngest substitutes only when the real date is absent", () => {
	const real = { created: 1400000000 };
	assert.equal(P.fixdateIngest(real, "v1;created=1554987600;src=session_mtime"), false);
	assert.equal(real.created, 1400000000, "a real creation date is never overwritten");

	const empty = { created: 0 };
	assert.equal(P.fixdateIngest(empty, "v1;created=1554987600;src=session_mtime"), true);
	assert.equal(empty.created, 1554987600);
});

test("fixdateIngest keeps the real value so menu gating can still see it", () => {
	const t = { created: 0 };
	P.fixdateIngest(t, "v1;created=1554987600;src=session_mtime");
	assert.equal(t.fixdateRealCreated, 0);
});

// The sorting invariant of the spec, §8.8. Substitution happens on ingest and
// must produce a Number; the marker is applied later, on render. A String here
// would sort the column lexicographically and put "~2019" next to "~1998".
test("fixdateIngest writes a Number, never a marked string", () => {
	const t = { created: 0 };
	P.fixdateIngest(t, "v1;created=1554987600;src=session_mtime");
	assert.equal(typeof t.created, "number");
	assert.doesNotMatch(String(t.created), /~/);
});

test("fixdateMarkText marks a reconstructed date and leaves a real one alone", () => {
	assert.equal(P.fixdateMarkText("11.04.2019 19:00:00", true, "~"), "~11.04.2019 19:00:00");
	assert.equal(P.fixdateMarkText("11.04.2019 19:00:00", false, "~"), "11.04.2019 19:00:00");
});

test("fixdateMarkText honours an empty marker", () => {
	assert.equal(P.fixdateMarkText("11.04.2019 19:00:00", true, ""), "11.04.2019 19:00:00");
});

test("fixdateMarkText leaves an empty cell empty", () => {
	assert.equal(P.fixdateMarkText("", true, "~"), "");
});

// The plugin must never format a value itself. ruTorrent's core formatter runs
// after the plugin wrappers and converts the Created On column by index; handed
// an already-formatted string it reads iv("11.04.2019 19:00:00") as 11 and
// theConverter.date(11) is "", blanking the cell for every torrent. Marking the
// finished text is the only safe move, so the marker must never be a date.
test("fixdateMarkText only decorates, never converts", () => {
	const marked = P.fixdateMarkText("11.04.2019 19:00:00", true, "~");
	assert.ok(marked.endsWith("11.04.2019 19:00:00"), "the original text survives intact");
	assert.equal(marked.length, "11.04.2019 19:00:00".length + 1);
});

test("fixdateStripMarker removes only a leading marker", () => {
	assert.equal(P.fixdateStripMarker("~11.04.2019", "~"), "11.04.2019");
	assert.equal(P.fixdateStripMarker("11.04.2019", "~"), "11.04.2019");
	assert.equal(P.fixdateStripMarker("11.04.2019~", "~"), "11.04.2019~");
	assert.equal(P.fixdateStripMarker("", "~"), "");
});

// The reconciler runs on every row update, so applying it twice must not stack
// a second marker.
test("fixdateWantedCellText is idempotent", () => {
	const once = P.fixdateWantedCellText("11.04.2019", true, "~");
	assert.equal(once, "~11.04.2019");
	assert.equal(P.fixdateWantedCellText(once, true, "~"), "~11.04.2019");
});

test("fixdateWantedCellText takes the marker off when the record is gone", () => {
	assert.equal(P.fixdateWantedCellText("~11.04.2019", false, "~"), "11.04.2019");
});

// The display order deliberately disagrees with the data order here: fmtdata is
// indexed by `ids`, while getColNoById answers in colOrder, which a user can
// rearrange by dragging a column header. Reading the display position would
// decorate the neighbouring column instead — "Remaining", in the case that
// surfaced this.
function stubTable(cellText) {
	return {
		ids: ["name", "created", "remaining"],
		rowdata: { H: { fmtdata: ["a torrent", cellText, "0.00 KiB"] } },
		dirty: 0,
		getColNoById: () => 2,
		markRowDirty() {
			this.dirty++;
		},
	};
}

// A rendered cell is <td><div>text</div></td>: the row builder appends the div,
// and every repaint after that writes through td.lastChild. Assigning the <td>
// instead would replace the div with a bare text node and quietly cut the cell
// off from all further updates — a difference a stub of plain {textContent}
// objects cannot express, so the wrapper refuses the write outright.
function stubCell(text) {
	const cell = { lastChild: { textContent: text } };
	Object.defineProperty(cell, "textContent", {
		get: () => cell.lastChild.textContent,
		set() {
			throw new Error("wrote <td>.textContent, which discards the cell's <div>");
		},
	});
	return cell;
}

const CREATED_CELL = 1;
const NEIGHBOUR_CELL = 2;

// markRowDirty only queues a repaint that ruTorrent performs on its own tick,
// one poll interval later. The cell has to be written directly or the marker
// shows up seconds after the date it belongs to.
test("fixdateSyncMarker paints the rendered cell, not just the model", () => {
	const table = stubTable("11.04.2019");
	const cells = [stubCell("a torrent"), stubCell("x"), stubCell("0.00 KiB")];
	P.document.getElementById = (id) => (id === "H" ? { children: cells } : null);
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };

	P.fixdateSyncMarker(table, "H", "~");

	// getColNoById reports 2 for this table, which is where the DOM cell sits.
	assert.equal(cells[2].textContent, "~11.04.2019");
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "~11.04.2019");
});

test("fixdateSyncMarker survives a row that is not rendered yet", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "~"), true);
});

test("fixdateSyncMarker writes to the data column, not the display position", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	P.fixdateSyncMarker(table, "H", "~");
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "~11.04.2019");
	assert.equal(table.rowdata.H.fmtdata[NEIGHBOUR_CELL], "0.00 KiB", "the next column is untouched");
});

test("fixdateSyncMarker adds the marker when the record appears", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "~"), true);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "~11.04.2019");
	assert.equal(table.dirty, 1, "the row is repainted only when something changed");
});

test("fixdateSyncMarker leaves a correct cell untouched", () => {
	const table = stubTable("~11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "~"), false);
	assert.equal(table.dirty, 0);
});

test("fixdateSyncMarker removes the marker once the record is cleared", () => {
	const table = stubTable("~11.04.2019");
	P.theWebUI.torrents.H = { fixdate: null, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "~"), true);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "11.04.2019");
});

test("fixdateSyncMarker never marks a real creation date", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 1400000000 };
	assert.equal(P.fixdateSyncMarker(table, "H", "~"), false);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "11.04.2019");
});

const CANDIDATES = [
	{ id: "session_mtime", ts: 1554987600, confidence: "trusted" },
	{ id: "timestamp_started", ts: 1600000000, confidence: "unreliable" },
	{ id: "data_mtime", ts: 1610000000, confidence: "noisy" },
];

test("fixdateAutoPick chooses the trusted source", () => {
	assert.equal(P.fixdateAutoPick(CANDIDATES).id, "session_mtime");
});

test("fixdateAutoPick refuses to guess from demoted sources alone", () => {
	assert.equal(P.fixdateAutoPick(CANDIDATES.slice(1)), null);
	assert.equal(P.fixdateAutoPick([]), null);
});

// Manual entry is trusted, but it is not something automatic mode could have
// chosen — there is nobody to type the date.
test("fixdateAutoPick never recommends manual entry", () => {
	assert.equal(P.fixdateAutoPick([{ id: "manual", ts: 1, confidence: "trusted" }]), null);
});

// Array.from lifts the sandbox's arrays into this realm; deepStrictEqual
// compares prototypes and would otherwise reject them despite equal contents.
const ids = (arr) => Array.from(arr, (c) => c.id);

test("fixdateGroupCandidates separates trusted from demoted", () => {
	const g = P.fixdateGroupCandidates(CANDIDATES);
	assert.deepEqual(ids(g.trusted), ["session_mtime"]);
	assert.deepEqual(ids(g.demoted), ["timestamp_started", "data_mtime"]);
});

test("fixdateGroupCandidates keeps the server's order inside each group", () => {
	const reordered = [CANDIDATES[2], CANDIDATES[1]];
	assert.deepEqual(ids(P.fixdateGroupCandidates(reordered).demoted), [
		"data_mtime",
		"timestamp_started",
	]);
});

// conf.php chooses the marker and the server reports it on the first probe.
// Decorating a cell before that answer would use a prefix the installation may
// not have chosen, and fixdateStripMarker would then be hunting for the wrong
// string — leaving the foreign marker on the cell permanently.
test("fixdateSyncMarker leaves the cell alone until the marker is known", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", null), false);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "11.04.2019");
	assert.equal(table.dirty, 0);
});

// conf.php takes a string, not a character. A multi-character marker has to
// survive the whole round trip, including being stripped back off again.
test("fixdateSyncMarker handles a marker of more than one character", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "* "), true);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "* 11.04.2019");

	P.theWebUI.torrents.H = { fixdate: null, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "* "), true);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "11.04.2019");
});

// An empty marker is an answer, not the absence of one: it means reconstructed
// dates are shown without a prefix. Nothing to write, so nothing is written.
test("fixdateSyncMarker accepts an empty marker as a real setting", () => {
	const table = stubTable("11.04.2019");
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", ""), false);
	assert.equal(table.rowdata.H.fmtdata[CREATED_CELL], "11.04.2019");
});

test("fixdateSyncMarker tolerates a row it does not know", () => {
	const table = stubTable("11.04.2019");
	assert.equal(P.fixdateSyncMarker(table, "MISSING", "~"), false);
});

// The column is located through table.ids, so a table without a Created On
// column is what drives this branch — patching getColNoById would not, since
// only the painting step consults it and that is already past by then.
test("fixdateSyncMarker tolerates a table with no Created On column", () => {
	const table = stubTable("11.04.2019");
	table.ids = ["name", "remaining", "eta"];
	P.theWebUI.torrents.H = { fixdate: { created: 1554987600 }, fixdateRealCreated: 0 };
	assert.equal(P.fixdateSyncMarker(table, "H", "~"), false);
	assert.equal(table.dirty, 0);
});

// Selecting everything is how people use a torrent list. Almost none of what
// they select needs repairing, and sending it all is what pushed the request
// past PHP's input limit and made the plugin do nothing at all on a real list.
test("fixdateChunk keeps every request well under the input-variable limit", () => {
	const hashes = Array.from({ length: 7703 }, (_, i) => String(i));
	const chunks = P.fixdateChunk(hashes, 200);
	assert.equal(chunks.length, 39);
	assert.ok(
		chunks.every((c) => c.length <= 200),
		"a chunk must never exceed the size it was given",
	);
	assert.equal(
		chunks.reduce((n, c) => n + c.length, 0),
		7703,
		"and nothing may be lost on the way",
	);
	assert.equal(chunks[38].length, 103, "the last chunk carries the remainder");
});

test("fixdateChunk has nothing to send for an empty selection", () => {
	assert.deepEqual(Array.from(P.fixdateChunk([], 200)), []);
});

test("fixdateChunk leaves a selection smaller than one chunk alone", () => {
	const chunks = P.fixdateChunk(["a", "b"], 200);
	assert.equal(chunks.length, 1);
	assert.deepEqual(Array.from(chunks[0]), ["a", "b"]);
});

const complete_ = { realCreated: 1400000000, addtime: 1400000000, fixdate: null };

test("fixdateNeedsWork asks only about the field being restored", () => {
	const noCreated = { realCreated: 0, addtime: 1400000000, fixdate: null };
	assert.equal(P.fixdateNeedsWork(noCreated, null, true), true);
	assert.equal(P.fixdateNeedsWork(noCreated, "created", true), true);
	assert.equal(P.fixdateNeedsWork(noCreated, "added", true), false);
	assert.equal(P.fixdateNeedsWork(complete_, null, true), false);
});

test("fixdateNeedsWork treats a reconstructed created date as done", () => {
	const restored_ = { realCreated: 0, addtime: 1400000000, fixdate: { created: 5 } };
	assert.equal(P.fixdateNeedsWork(restored_, "created", true), false);
});

test("fixdateNeedsWork ignores a missing addtime without the column", () => {
	const noAddtime = { realCreated: 1400000000, addtime: 0, fixdate: null };
	assert.equal(P.fixdateNeedsWork(noAddtime, null, true), true);
	assert.equal(P.fixdateNeedsWork(noAddtime, null, false), false);
});

test("fixdateCountText picks the wording the number needs", () => {
	assert.equal(P.fixdateCountText(1, "one torrent", "%d torrents"), "one torrent");
	assert.equal(P.fixdateCountText(37, "one torrent", "%d torrents"), "37 torrents");
	assert.equal(P.fixdateCountText(0, "one torrent", "%d torrents"), "0 torrents");
});

// Both forms of a message appear in the same log, one under the other, so they
// have to be the same sentence. Normalising the count and the noun away leaves
// exactly what must match; the pair that shipped as "restored the dates on one
// torrent" beside "restored dates on %d torrents" fails this.
test("the singular and plural of a message differ only in the count", () => {
	const normalise = (s) => s.replace(/\bone\b/, "%d").replace(/\btorrents\b/, "torrent");
	const pairs = [
		["fixdateDoneOne", "fixdateDoneMany"],
		["fixdateClearedOne", "fixdateClearedMany"],
		["fixdateFailedOne", "fixdateFailedMany"],
	];
	for (const [oneKey, manyKey] of pairs) {
		const one = P.theUILang[oneKey];
		const many = P.theUILang[manyKey];
		assert.ok(one && many, `${oneKey} and ${manyKey} must both exist`);
		assert.equal(normalise(one), normalise(many), `${oneKey} does not match ${manyKey}`);
	}
});

// Caught on the stand: a clear of 329 torrents announced "restored 329
// torrents", which names the opposite of what it did.
test("fixdateRunWording does not describe a clear as a restore", () => {
	const clear = P.fixdateRunWording("clear");
	const restore = P.fixdateRunWording("restore");
	assert.match(clear.one, /clear/i);
	assert.match(clear.many, /clear/i);
	assert.match(restore.one, /restor/i);
	assert.notEqual(clear.many, restore.many);
	for (const text of [clear.one, clear.many, restore.one, restore.many]) {
		assert.equal(typeof text, "string");
		assert.ok(text.length > 0, "every wording has to exist in en.js");
	}
});

// Selecting a whole list and being asked about a fraction of it reads like a
// mistake unless the question accounts for the number, so both counts appear.
test("fixdateFill puts both counts into a confirmation", () => {
	const text = P.fixdateFill(P.theUILang.fixdateConfirmMany, { selected: 7703, missing: 530 });
	assert.match(text, /7703/);
	assert.match(text, /530/);
	assert.doesNotMatch(text, /%/, "no placeholder may survive into the dialog");
});

test("fixdateFill fills the clear confirmation too", () => {
	const text = P.fixdateFill(P.theUILang.fixdateClearPrompt, { selected: 7703, restored: 530 });
	assert.match(text, /7703/);
	assert.match(text, /530/);
	assert.doesNotMatch(text, /%/);
});

test("fixdateFill replaces every occurrence and leaves the rest alone", () => {
	assert.equal(P.fixdateFill("%n% and %n% of %m%", { n: 2, m: 9 }), "2 and 2 of 9");
	assert.equal(P.fixdateFill("nothing to fill", { n: 1 }), "nothing to fill");
	assert.equal(P.fixdateFill("%missing% left", {}), "%missing% left");
});

test("fixdateCountKeys counts what the server reports as changed", () => {
	assert.equal(P.fixdateCountKeys({ a: "v1;created=1", b: null }), 2);
	assert.equal(P.fixdateCountKeys({}), 0);
	assert.equal(P.fixdateCountKeys([]), 0);
	assert.equal(P.fixdateCountKeys(null), 0);
	assert.equal(P.fixdateCountKeys(undefined), 0);
});

const needsBoth = { realCreated: 0, addtime: 0, fixdate: null };
const complete = { realCreated: 1400000000, addtime: 1400000000, fixdate: null };
const restored = { realCreated: 0, addtime: 1554987600, fixdate: { created: 1554987600 } };

// Whether the installation has an Added On column, which is seedingtime's. It is
// spelled out at every call so the dependency reads as part of each case rather
// than as a default somebody has to remember.
const WITH_SEEDINGTIME = true;
const WITHOUT_SEEDINGTIME = false;

// Spread into a host object before comparing: the plugin builds its result
// inside the vm sandbox, so the object carries that realm's Object.prototype
// and deepStrictEqual rejects it as not reference-equal even when every field
// matches. Comparing the whole object rather than five separate fields is the
// point of this test — it also catches an entry that is unexpectedly live.
test("fixdateMenuState greys everything when there is nothing to do", () => {
	const s = P.fixdateMenuState([complete], true, WITH_SEEDINGTIME);
	assert.deepEqual(
		{ ...s },
		{ root: false, auto: false, added: false, created: false, clear: false },
	);
});

test("fixdateMenuState offers both repairs on an untouched torrent", () => {
	const s = P.fixdateMenuState([needsBoth], true, WITH_SEEDINGTIME);
	assert.equal(s.root, true);
	assert.equal(s.auto, true);
	assert.equal(s.added, true);
	assert.equal(s.created, true);
	assert.equal(s.clear, false);
});

test("fixdateMenuState withdraws automatic mode without a session directory", () => {
	const s = P.fixdateMenuState([needsBoth], false, WITH_SEEDINGTIME);
	assert.equal(s.auto, false);
	assert.equal(s.added, true, "manual entry still works with no filesystem access");
});

test("fixdateMenuState enables Clear only where the plugin actually wrote", () => {
	assert.equal(P.fixdateMenuState([restored], true, WITH_SEEDINGTIME).clear, true);
	assert.equal(P.fixdateMenuState([needsBoth], true, WITH_SEEDINGTIME).clear, false);
	assert.equal(P.fixdateMenuState([complete], true, WITH_SEEDINGTIME).clear, false);
});

test("fixdateMenuState withdraws the dialog entries on a multi-selection", () => {
	const s = P.fixdateMenuState([needsBoth, needsBoth], true, WITH_SEEDINGTIME);
	assert.equal(s.auto, true, "automatic mode is the multi-selection path");
	assert.equal(s.added, false);
	assert.equal(s.created, false);
});

test("fixdateMenuState never offers to fix a field that is already set", () => {
	const addedOnly = { realCreated: 1400000000, addtime: 0, fixdate: null };
	const s = P.fixdateMenuState([addedOnly], true, WITH_SEEDINGTIME);
	assert.equal(s.added, true);
	assert.equal(s.created, false);
});

// d.creation_date stays zero forever — rTorrent has no setter and the plugin
// never writes there — so a torrent whose Created On the plugin has already
// reconstructed must not be offered the repair a second time.
test("fixdateMenuState treats a reconstructed Created On as settled", () => {
	const done = {
		realCreated: 0,
		addtime: 1629700200,
		fixdate: { created: 1629700200, added: 1629700200 },
	};
	const s = P.fixdateMenuState([done], true, WITH_SEEDINGTIME);
	assert.equal(s.created, false, "already reconstructed");
	assert.equal(s.added, false, "addtime holds a real value now");
	assert.equal(s.auto, false, "nothing left to restore");
	assert.equal(s.clear, true, "but the undo must stay available");
	assert.equal(s.root, true);
});

// A record that only restored Added On leaves Created On genuinely open.
test("fixdateMenuState still offers Created On when the record has none", () => {
	const partial = { realCreated: 0, addtime: 1629700200, fixdate: { created: null, added: 1 } };
	const s = P.fixdateMenuState([partial], true, WITH_SEEDINGTIME);
	assert.equal(s.created, true);
	assert.equal(s.added, false);
});

// Without seedingtime there is no addtime on the torrent object at all. iv() of
// a missing field is 0, which reads exactly like an empty date, so an ungated
// menu would offer the Added On repair on every torrent forever and write a
// value nothing displays.
test("fixdateMenuState offers Created On only without seedingtime", () => {
	const s = P.fixdateMenuState([needsBoth], true, WITHOUT_SEEDINGTIME);
	assert.equal(s.added, false, "there is no column to repair");
	assert.equal(s.created, true);
	assert.equal(s.auto, true, "automatic mode still has the created date to fix");
	assert.equal(s.root, true);
});

test("fixdateMenuState greys the root when only Added On was missing", () => {
	const addedMissing = { realCreated: 1400000000, addtime: 0, fixdate: null };
	const s = P.fixdateMenuState([addedMissing], true, WITHOUT_SEEDINGTIME);
	assert.deepEqual(
		{ ...s },
		{ root: false, auto: false, added: false, created: false, clear: false },
	);
});

test("fixdateMenuState keeps Clear reachable without seedingtime", () => {
	const s = P.fixdateMenuState([restored], true, WITHOUT_SEEDINGTIME);
	assert.equal(s.clear, true, "an undo must never depend on another plugin");
});

// The server computes the timestamp as (midnight UTC of the date) + offset*60.
// Asserting that identity rather than a fixed number keeps the test true in any
// timezone, and pins both halves of the plugin to one convention.
function landsOnLocalMidnight(y, m, d) {
	const ymd = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
	const utcMidnight = Date.UTC(y, m - 1, d) / 1000;
	const localMidnight = new Date(y, m - 1, d).getTime() / 1000;
	return utcMidnight + P.fixdateTzOffset(ymd) * 60 === localMidnight;
}

test("fixdateTzOffset puts a typed date on the reader's own midnight", () => {
	assert.ok(landsOnLocalMidnight(2019, 4, 11));
});

// Six months apart, so wherever this runs with daylight saving one of the two
// dates falls inside it and the other outside. Reading the offset off today
// instead of off the date would fail one of them by an hour.
test("fixdateTzOffset follows daylight saving to the date it is asked about", () => {
	assert.ok(landsOnLocalMidnight(2019, 1, 15), "January");
	assert.ok(landsOnLocalMidnight(2019, 7, 15), "July");
});

test("fixdateTzOffset yields no offset for anything that is not a date", () => {
	assert.equal(P.fixdateTzOffset("11.04.2019"), 0);
	assert.equal(P.fixdateTzOffset(""), 0);
	assert.equal(P.fixdateTzOffset(null), 0);
});

test("fixdateTooltip names the source it was given", () => {
	assert.match(P.fixdateTooltip("session_mtime"), /session file/);
	assert.match(P.fixdateTooltip("manual"), /manual/);
});

const EVERY_SOURCE = [
	"session_mtime",
	"manual",
	"timestamp_started",
	"timestamp_finished",
	"data_mtime",
];

// Comparing against theUILang would pass even if a key were missing from
// en.js, since both sides would read undefined. Asserting the shape of the
// answer instead catches the renamed key that would otherwise reach the UI.
test("fixdateSourceName has distinct wording for every source the server returns", () => {
	const names = EVERY_SOURCE.map((src) => P.fixdateSourceName(src));
	names.forEach((name, i) => {
		assert.equal(typeof name, "string", `${EVERY_SOURCE[i]} is not a string`);
		assert.ok(name.length > 0, `${EVERY_SOURCE[i]} has no wording`);
	});
	assert.equal(new Set(names).size, EVERY_SOURCE.length, "two sources share a name");
});

// A record can be missing its src — fixdate_serialize drops one it cannot
// write, and a hand-edited custom field can arrive without it. Naming a
// specific source there would put a claim in the tooltip that nothing supports.
test("fixdateSourceName does not invent a source it was not told", () => {
	const unnamed = P.fixdateSourceName(null);
	assert.equal(unnamed, P.theUILang.fixdateSourceUnknown);
	assert.ok(unnamed && unnamed.length > 0);
	assert.equal(P.fixdateSourceName("something_this_build_predates"), unnamed);
	assert.notEqual(unnamed, P.fixdateSourceName("session_mtime"));
});

const HASH_A = "A".repeat(40);
const HASH_B = "B".repeat(40);

function withSelection(rowSel, torrents) {
	P.theWebUI.getTable = () => ({ rowSel });
	P.theWebUI.torrents = torrents;
}

test("fixdateSelectedHashes takes the selected rows only", () => {
	withSelection({ [HASH_A]: true, [HASH_B]: false }, {});
	assert.deepEqual(Array.from(P.fixdateSelectedHashes()), [HASH_A]);
});

// rowSel is keyed by row id, and ruTorrent's tables carry rows that are not
// torrents. Only a 40-character infohash is one.
test("fixdateSelectedHashes ignores a row id that is not an infohash", () => {
	withSelection({ [HASH_A]: true, "not-a-hash": true }, {});
	assert.deepEqual(Array.from(P.fixdateSelectedHashes()), [HASH_A]);
});

test("fixdateSelectionFacts reports what the menu needs about each selection", () => {
	withSelection(
		{ [HASH_A]: true, [HASH_B]: true },
		{
			[HASH_A]: { fixdateRealCreated: 0, addtime: 0, fixdate: { created: 5 } },
			[HASH_B]: { fixdateRealCreated: 1400000000, addtime: 1400000000, fixdate: null },
		},
	);
	const facts = Array.from(P.fixdateSelectionFacts(), (f) => ({ ...f }));
	assert.deepEqual(facts, [
		{ realCreated: 0, addtime: 0, fixdate: { created: 5 } },
		{ realCreated: 1400000000, addtime: 1400000000, fixdate: null },
	]);
});

// A row can outlive the torrent behind it — removed elsewhere, or filtered out
// between the selection and the menu opening.
test("fixdateSelectionFacts skips a selection with no torrent behind it", () => {
	withSelection(
		{ [HASH_A]: true, [HASH_B]: true },
		{
			[HASH_A]: { fixdateRealCreated: 0, addtime: 0, fixdate: null },
		},
	);
	assert.equal(P.fixdateSelectionFacts().length, 1);
});

// This predicate is what decides whether a cell gets the marker, in both the
// column and the details panel. Spec D9 and invariant 3 live here.
test("fixdateIsReconstructed requires a record and an absent real date", () => {
	assert.equal(
		P.fixdateIsReconstructed({ fixdate: { created: 1554987600 }, fixdateRealCreated: 0 }),
		true,
	);
});

test("fixdateIsReconstructed never marks a real creation date", () => {
	assert.equal(
		P.fixdateIsReconstructed({
			fixdate: { created: 1554987600 },
			fixdateRealCreated: 1400000000,
		}),
		false,
	);
});

test("fixdateIsReconstructed ignores torrents the plugin never touched", () => {
	assert.equal(P.fixdateIsReconstructed({ fixdate: null, fixdateRealCreated: 0 }), false);
	assert.equal(P.fixdateIsReconstructed(undefined), false);
});

// A record that only restored Added On carries no created value, so the
// Created On cell must stay unmarked and empty.
test("fixdateIsReconstructed ignores a record with no created value", () => {
	assert.equal(
		P.fixdateIsReconstructed({ fixdate: { created: null, added: 1 }, fixdateRealCreated: 0 }),
		false,
	);
});
