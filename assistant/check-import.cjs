// Checks how index.html reads transcripts other tools wrote, without a browser. Run: node assistant/check-import.cjs
// Speakers a tool told apart without naming them (WhisperX's SPEAKER_00, Otter's "Speaker 2", AssemblyAI's
// "A", 说话人1) become voices, so the minutes can name them. Each file gets its own block of voice numbers,
// and one transcript added in several formats (WhisperX writes .json, .srt, .vtt, .txt and .tsv side by
// side) is read once. The WhisperX files in fixtures/whisperx were written by WhisperX 3.8.6's own writers
// (whisperx/utils.py) from a made-up meeting. This takes the import code out of the page by name and tries it.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const cut = (from, to) => {
	const a = page.indexOf(from);
	const b = page.indexOf(to, a);
	if (a < 0 || b < a) {
		console.log(`FAIL can't find the part of index.html from "${from}" to "${to}"`);
		process.exit(1);
	}
	return page.slice(a, b);
};
let n = 0;
const box = { uid: () => `id${++n}`, TextEncoder, state: {} };
vm.createContext(box);
vm.runInContext(cut("const obj =", "function tailByBytes("), box);
vm.runInContext(cut("const VOICE_STEP =", "const hasVoices ="), box);
vm.runInContext(cut("const CJK =", "let mammothP = null;"), box);
const get = (name) => vm.runInContext(name, box);

let fails = 0;
const ok = (name, pass, detail = "") => {
	if (!pass) fails++;
	console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass || !detail ? "" : `\n   ${detail}`}`);
};
const dir = path.join(__dirname, "fixtures", "whisperx");
const file = (name) => ({ name, text: fs.readFileSync(path.join(dir, name), "utf8") });
const parse = (f) => box.parseTranscript(f.text, f.name);
const show = (segs) => segs.map((s) => `${s.v ? `v${s.v}` : s.sp || "-"}: ${s.text}`).join(" | ");
const imported = (files, text = "") => {
	box.state.imp = { files, text };
	box.reparseImport();
	return box.state.imp.parsed;
};

// ---- one WhisperX file on its own, in each format
// The meeting: SPEAKER_00 opens (two segments), SPEAKER_01 on cash (two), SPEAKER_02 asks, an "Mm." the
// diarization gave no speaker, then SPEAKER_00, SPEAKER_02 and SPEAKER_01 once each.
const want = [
	[1, "Good morning"],
	[2, "480 thousand"],
	[3, "where are we with the brokers"],
	[0, "Mm."],
	[1, "Argonaut wants a cornerstone"],
	[3, "signed by Friday"],
	[2, "send the draft terms"],
];
for (const ext of ["json", "srt", "vtt", "txt"]) {
	const segs = parse(file(`board meeting.${ext}`));
	const voiced = segs.filter((s) => s.v > 0);
	ok(
		`${ext}: every labelled line is a voice, with no name and no label left in its words`,
		voiced.length > 0 && voiced.every((s) => !s.sp && !/SPEAKER/.test(s.text)),
		show(segs),
	);
	ok(
		`${ext}: SPEAKER_00, 01 and 02 are voices 1, 2 and 3, in the order heard`,
		JSON.stringify(Array.from(new Set(voiced.map((s) => s.v)))) === "[1,2,3]",
		show(segs),
	);
	// Each phrase is on a line of its own speaker's voice: two speakers were never merged into one line.
	const wrong = want.filter(([v, words]) => {
		const s = segs.find((x) => x.text.includes(words));
		return !s || (v ? s.v !== v : ext !== "txt" && s.v > 0);
	});
	ok(
		`${ext}: each speaker's words are on that speaker's lines`,
		!wrong.length,
		`${wrong.map((w) => w[1]).join(", ")} :: ${show(segs)}`,
	);
	if (ext !== "txt")
		ok(
			`${ext}: times kept (first line at 0.5 s)`,
			Math.abs(segs[0].t - 0.5) < 0.01,
			`t=${segs[0].t}`,
		);
}
const fromJson = parse(file("board meeting.json"));
ok(
	"json: the line the diarization gave no speaker stays without a voice",
	fromJson.some((s) => s.text === "Mm." && !s.v && !s.sp),
	show(fromJson),
);
ok(
	"json: consecutive lines of one voice are joined (7 lines)",
	fromJson.length === 7,
	`${fromJson.length} lines: ${show(fromJson)}`,
);
const tsv = parse(file("board meeting.tsv"));
ok(
	"tsv: read with its times (in milliseconds) and no voices",
	tsv.length >= 1 &&
		Math.abs(tsv[0].t - 0.5) < 0.01 &&
		tsv.every((s) => !s.v) &&
		tsv[0].text.startsWith("Good morning"),
	show(tsv),
);

// ---- everything WhisperX wrote, added together
const all = imported(["json", "srt", "vtt", "txt", "tsv"].map((e) => file(`board meeting.${e}`)));
ok(
	"all five formats together: only the .json is read",
	JSON.stringify(all.used) === '["board meeting.json"]',
	JSON.stringify(all.used),
);
ok(
	"…and the other four are said to be the same transcript as it",
	all.left.length === 4 && all.left.every((x) => x.as === "board meeting.json"),
	JSON.stringify(all.left),
);
ok(
	"…so the meeting is in it once, with 3 voices",
	all.segs.length === fromJson.length && all.voices === 3,
	`${all.segs.length} lines, ${all.voices} voices`,
);
const noJson = imported(["srt", "txt"].map((e) => file(`board meeting.${e}`)));
ok(
	"an .srt and a .txt of one recording: the .srt (with times) is read",
	JSON.stringify(noJson.used) === '["board meeting.srt"]',
	JSON.stringify(noJson.used),
);

// ---- two recordings: each file numbers its own speakers from SPEAKER_00
const two = imported([file("board meeting.json"), file("part 2.json")]);
const vs = Array.from(new Set(two.segs.filter((s) => s.v > 0).map((s) => s.v)));
ok(
	"two files: the second file's voices get their own block (21, 22), not 1 and 2 again",
	JSON.stringify(vs) === "[1,2,3,21,22]",
	JSON.stringify(vs),
);
ok(
	"…5 voices, shown as Voice 1 to Voice 5",
	two.voices === 5 && two.vOrd.get(21) === 4 && two.vOrd.get(22) === 5,
	`${two.voices} ${JSON.stringify(Array.from(two.vOrd))}`,
);
ok(
	"…and the Chinese lines join without spaces",
	two.segs.some((s) => s.v === 21 && s.text === "我们下周再确认交期。"),
	show(two.segs),
);

// ---- files that only share a name are both read
const notes = {
	name: "board meeting.txt",
	text: "Raymond: Remember to chase the auditors.\nRaymond: Book the room for March.\nNora: Done.",
};
const both = imported([file("board meeting.json"), notes]);
ok(
	"a .txt with other words, named like the .json: both are read",
	both.used.length === 2 && !both.left.length,
	JSON.stringify(both.used),
);

// ---- other tools' labels
const otter = parse({
	name: "otter.txt",
	text: "Speaker 1  0:03\nThanks for joining.\n\nSpeaker 2  0:09\nHappy to be here.\n\nSpeaker 1  0:15\nLet's begin.\n\nRaymond Chen  0:20\nOne thing first.",
});
ok(
	"Otter: Speaker 1 and Speaker 2 are voices, a real name stays a name",
	otter.filter((s) => s.v === 1).length === 2 &&
		otter.some((s) => s.v === 2) &&
		otter.some((s) => s.sp === "Raymond Chen" && !s.v),
	show(otter),
);
const aai = parse({
	name: "aai.json",
	text: JSON.stringify({
		utterances: [
			{ speaker: "A", start: 1000, end: 3000, text: "Hello there." },
			{ speaker: "B", start: 3500, end: 5000, text: "Hi." },
			{ speaker: "A", start: 5200, end: 7000, text: "Shall we start?" },
		],
	}),
});
ok(
	"AssemblyAI: speakers A and B are voices 1 and 2",
	aai.length === 3 && aai[0].v === 1 && aai[1].v === 2 && aai[2].v === 1,
	show(aai),
);
const zh = parse({
	name: "xunfei.txt",
	text: "说话人1：大家好，我们开始吧。\n说话人2：好的。\n说话人1：先看现金流。",
});
ok(
	"讯飞: 说话人1 and 说话人2 are voices",
	zh.length === 3 && zh[0].v === 1 && zh[1].v === 2 && zh[2].v === 1 && !zh[0].sp,
	show(zh),
);
const unknown = parse({
	name: "x.txt",
	text: "Unknown Speaker: First point.\nUnknown Speaker: Second point.\nMori: Agreed.",
});
ok(
	'"Unknown Speaker" stays a name (it isn\'t one voice)',
	unknown.every((s) => !s.v) && unknown.some((s) => s.sp === "Unknown Speaker"),
	show(unknown),
);
const teams = parse({
	name: "teams.vtt",
	text: "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Raymond Chen>Morning all.</v>\n\n00:00:04.000 --> 00:00:06.000\n<v Speaker 2>Morning.</v>\n",
});
ok(
	"Teams VTT: named voice tags stay names, an unnamed one is a voice",
	teams[0].sp === "Raymond Chen" && !teams[0].v && teams[1].v === 1 && !teams[1].sp,
	show(teams),
);
const anon = get("ANON_SPEAKER");
const isAnon = ["SPEAKER_00", "SPEAKER_12", "speaker 3", "Speaker-4", "Speaker A", "发言人 2"];
const notAnon = [
	"Speakers",
	"Speaker",
	"Speaker Smith",
	"Unknown",
	"Guest",
	"Raymond",
	"SPEAKER_1234",
	"Speakerphone",
];
ok(
	"the unnamed-speaker pattern takes the usual labels",
	isAnon.every((x) => anon.test(x)),
	isAnon.filter((x) => !anon.test(x)).join(", "),
);
ok(
	"…and nothing that could be a name or a word",
	notAnon.every((x) => !anon.test(x)),
	notAnon.filter((x) => anon.test(x)).join(", "),
);

// ---- pasted text with labels is read too
const pasted = imported([], "[SPEAKER_00]: First.\n[SPEAKER_01]: Second.\n[SPEAKER_00]: Third.");
ok(
	"pasted WhisperX text: voices 1 and 2",
	JSON.stringify(pasted.segs.map((s) => s.v)) === "[1,2,1]" && pasted.voices === 2,
	show(pasted.segs),
);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
