// Checks the arithmetic behind "listening stopped": which stops are nobody's choice, how a gap is put
// into words, which stretches the minutes are told about, which recording holds a moment, and what is
// kept of a calendar invite. Without a browser.
// Run: node assistant/check-capture.cjs
// It takes these pieces out of index.html by name, so keep them where they are: the block from
// `const DROP_WORDS =` to `function addEvent(`, the line `const takeAt =`, and the block from
// `const evKey =` to `function calSeen(`.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const cut = (from, to, what) => {
	const a = page.indexOf(from);
	const b = page.indexOf(to, a);
	if (a < 0 || b < a) {
		console.log(`FAIL can't find ${what} in index.html (it sits between \`${from}\` and \`${to}\`)`);
		process.exit(1);
	}
	return page.slice(a, b);
};
const pad = (n) => String(n).padStart(2, "0");
// The helpers these lean on, as the page has them.
const box = {
	arr: (v, max = 50) => (Array.isArray(v) ? v : []).slice(0, max),
	plural: (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`,
	fmtClock: (sec) => {
		const s = Math.max(0, Math.floor(Number(sec) || 0));
		const hh = Math.floor(s / 3600);
		const mm = Math.floor((s % 3600) / 60);
		return hh ? `${hh}:${pad(mm)}:${pad(s % 60)}` : `${pad(mm)}:${pad(s % 60)}`;
	},
};
vm.createContext(box);
vm.runInContext(cut("const DROP_WORDS =", "function addEvent(", "the stops and gaps"), box);
vm.runInContext(cut("function evDate(", "function attendeesText(", "evDate"), box);
vm.runInContext(cut("const evKey =", "function calSeen(", "the calendar pieces"), box);
vm.runInContext(cut("const takeAt =", "\n", "takeAt"), box);
// consts don't land on the box by themselves
const get = (name) => vm.runInContext(name, box);

let fails = 0;
const ok = (name, pass, detail = "") => {
	if (!pass) fails++;
	console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass || detail === "" ? "" : `\n   ${detail}`}`);
};
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);

// ---- which stops sound the alert and let a click carry on
const dropIsAuto = get("dropIsAuto");
ok(
	"stops nobody chose: hidden, the 60-minute limit, a failed service, too many sessions, a reload",
	["hidden", "time_limit", "upstream_error", "rate_limited", "reload"].every(dropIsAuto),
);
ok(
	"stops someone chose, or that a click can't mend, aren't",
	!["viewer_stopped", "not_granted", "dismissed", "unavailable"].some(dropIsAuto),
);
ok("a reason nobody has heard of is treated as the service failing", dropIsAuto("something_new"));
const dropWhy = get("dropWhy");
ok(
	"…and worded that way",
	dropWhy("something_new") === dropWhy("upstream_error") && /hidden/.test(dropWhy("hidden")),
);

// ---- how long, in words
const spanWords = get("spanWords");
const spans = [
	[0, "0 seconds"],
	[1000, "1 second"],
	[41400, "41 seconds"],
	[89000, "89 seconds"],
	[90000, "2 minutes"],
	[621000, "10 minutes"],
	[59 * 60000, "59 minutes"],
	[90 * 60000, "1 hour 30 minutes"],
	[120 * 60000, "2 hours"],
];
const got = spans.map(([ms]) => spanWords(ms));
ok(
	"a gap in words",
	same(
		got,
		spans.map(([, w]) => w),
	),
	got.join(" | "),
);

// ---- the stretches the minutes are told about
const gapsOf = get("gapsOf");
const T0 = 1700000000000;
const at = (sec) => T0 + sec * 1000;
const m = {
	startedAt: T0,
	drops: [
		{ at: at(425), reason: "hidden", back: at(1010) },
		{ at: at(1500), reason: "upstream_error", back: at(1505) },
		{ at: at(2500), reason: "hidden", back: at(2950) },
		{ at: at(3300), reason: "hidden" },
	],
};
ok(
	"gaps are in seconds from the start; a few seconds' blip is left out; one still open has no end",
	same(gapsOf(m), [
		[425, 1010],
		[2500, 2950],
		[3300, null],
	]),
	JSON.stringify(gapsOf(m)),
);
ok(
	"once the meeting is ended, an open gap ends there (and is left out if it was short)",
	same(gapsOf({ ...m, endedAt: at(3310) }), [
		[425, 1010],
		[2500, 2950],
	]) &&
		same(gapsOf({ ...m, endedAt: at(4000) }).pop(), [3300, 4000]),
	JSON.stringify(gapsOf({ ...m, endedAt: at(4000) })),
);
ok("a meeting that never dropped has none", same(gapsOf({ startedAt: T0 }), []));
ok("nor one that never started", same(gapsOf({ drops: m.drops }), []));
const note = get("gapNote")({ ...m, endedAt: at(3310) });
ok(
	"the minutes are told when, how long, and not to guess",
	note.includes("07:05 to 16:50 (10 minutes)") &&
		note.includes("41:40 to 49:10 (8 minutes)") &&
		/Don't guess/.test(note),
	note,
);
ok(
	"a gap that's still open is said as open",
	/from 55:00 on/.test(get("gapSaid")(m)),
	get("gapSaid")(m),
);

// ---- which recording has a moment
const takeAt = get("takeAt");
const takes = [
	{ id: "a", startedAt: at(0), endedAt: at(1400) },
	{ id: "b", startedAt: at(1410), endedAt: at(3700) },
];
ok(
	"the recording that was running at a moment is the one that has it",
	takeAt(takes, at(425)).id === "a" && takeAt(takes, at(2500)).id === "b",
);
ok(
	"a moment between two recordings, or after the last, has none",
	takeAt(takes, at(1405)) === null && takeAt(takes, at(3800)) === null,
);
ok(
	"a recording that started in the same second counts",
	takeAt([{ id: "c", startedAt: at(425) + 900, endedAt: at(700) }], at(425)).id === "c",
);

// ---- a calendar entry
const evKey = get("evKey");
const evTime = get("evTime");
const inviteText = get("inviteText");
const ev = {
	id: "AAk",
	subject: "Quarterly review",
	start: { dateTime: "2027-03-02T02:00:00.0000000", timeZone: "UTC" },
};
ok(
	"a calendar time marked UTC is read as UTC",
	evTime(ev) === Date.UTC(2027, 2, 2, 2, 0, 0),
	String(evTime(ev)),
);
ok(
	"an entry is known by its id and start, so next week's is a different one",
	evKey(ev) === "AAk|2027-03-02T02:00:00.0000000" &&
		evKey({ ...ev, start: { dateTime: "2027-03-09T02:00:00.0000000", timeZone: "UTC" } }) !==
			evKey(ev),
);
ok("an entry with no time has none", evTime({ subject: "x" }) === 0);
const teams =
	"Agenda: the pilot, then pricing.\n________________________________________________________________________________\nMicrosoft Teams meeting Join: https://teams.example/meet/1 Meeting ID: 123 456 Passcode: abc";
ok(
	"an invite's own words are kept; the join link, meeting ID and passcode are not",
	inviteText({ summary: teams }) === "Agenda: the pilot, then pricing.",
	inviteText({ summary: teams }),
);
ok(
	"an invite that is only join details gives nothing",
	inviteText({ summary: teams.slice(teams.indexOf("____")) }) === "" && inviteText({}) === "",
);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
