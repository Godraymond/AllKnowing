// Checks filing into Claude projects, the page's side, without a browser: the project a meeting is filed
// under, where it goes, the transcript cut into pieces, the entry kept ready to file, and the line that
// says where it stands. Run: node assistant/check-filing.cjs
// The functions are taken out of index.html by name (everything from CHUNK_CHARS up to filingField), and
// run against a store kept in memory that answers like the page's db.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const from = page.indexOf("const CHUNK_CHARS =");
const to = page.indexOf("function filingField(");
if (from < 0 || to < from) {
	console.log(
		"FAIL can't find the filing functions in index.html (from CHUNK_CHARS to filingField)",
	);
	process.exit(1);
}

let fails = 0;
const ok = (name, pass, detail = "") => {
	if (!pass) fails++;
	console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass || !detail ? "" : `\n   ${detail}`}`);
};

// A store like the page's db: documents at even-length paths, collections at odd ones.
function makeStore() {
	const docs = new Map();
	const doc = (p) => ({
		path: p,
		id: p.split("/").pop(),
		get: async () => ({
			exists: docs.has(p),
			data: () => (docs.has(p) ? JSON.parse(JSON.stringify(docs.get(p))) : undefined),
		}),
		set: async (data) => {
			docs.set(p, JSON.parse(JSON.stringify(data)));
		},
		delete: async () => {
			docs.delete(p);
		},
		collection: (name) => col(`${p}/${name}`),
	});
	const col = (p) => ({ path: p, doc: (id) => doc(`${p}/${id}`) });
	return { docs, doc, col };
}

const pad = (n) => String(n).padStart(2, "0");
function boxFor(opts = {}) {
	const store = makeStore();
	const H = "data/users/u1/home";
	const saved = [];
	const box = {
		window: opts.window || {},
		state: {
			meetings: opts.meetings || [],
			projects: opts.projects || [],
			cur: null,
			route: "home",
		},
		P: {
			mode: "db",
			archCol: store.col(`${H}/archive`),
			filedCol: store.col(`${H}/filed`),
			projCol: store.col(`${H}/projects`),
		},
		str: (v, max = 2000) =>
			(typeof v === "string" ? v : v == null ? "" : typeof v === "number" ? String(v) : "")
				.trim()
				.slice(0, max),
		obj: (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}),
		arr: (v, max = 50) => (Array.isArray(v) ? v : []).slice(0, max),
		normKey: (s) =>
			String(s || "")
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, " ")
				.trim(),
		safeName: (s) =>
			String(s || "untitled")
				.replace(/[\\/:*?"<>|]+/g, "-")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 80),
		titleOf: (m) => m.title || "Untitled meeting",
		localISODate: (d = new Date()) =>
			`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
		headByBytes: (s, n) => String(s).slice(0, n),
		fmtDate: (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " "),
		minutesMarkdown: (m) => `# ${m.title}\n\n## Summary\n\n${m.minutes.summary}\n`,
		transcriptText: (m) =>
			m.segs.map((s) => `[0:00] ${s.sp ? `${s.sp}: ` : ""}${s.text}`).join("\n"),
		serial: (_k, fn) => fn(),
		saveMeeting: async (m, keepTime) => {
			saved.push({ id: m.id, title: m.title, folder: m.folder, keepTime });
		},
		dbErr: (e) => {
			throw e;
		},
		$: () => null,
	};
	vm.createContext(box);
	// Its const helpers aren't properties of the context, so the ones checked here are handed out.
	vm.runInContext(`${page.slice(from, to)}\n;globalThis.servedBy = servedBy;`, box);
	return { box, store, H, saved };
}

(async () => {
	// ---------- the transcript in pieces ----------
	{
		const { box } = boxFor();
		const lines = Array.from(
			{ length: 2000 },
			(_, i) =>
				`[0:${pad(i % 60)}] Speaker ${i % 3}: line number ${i} of the meeting, with some words.`,
		);
		const text = lines.join("\n");
		const pieces = box.chunkText(text, 30000);
		ok(
			"a long transcript is cut into pieces of at most 30,000 characters",
			pieces.length > 2 && pieces.every((p) => p.length <= 30000),
			pieces.map((p) => p.length).join(","),
		);
		ok("…cut between lines, and nothing lost or added", pieces.join("\n") === text);
		ok(
			"a short one is one piece",
			box.chunkText("one\ntwo").length === 1 && box.chunkText("one\ntwo")[0] === "one\ntwo",
		);
		ok("an empty transcript has no pieces", box.chunkText("").length === 0);
		const long = "x".repeat(70000);
		const cut = box.chunkText(long, 30000);
		ok(
			"a single very long line is still cut to size",
			cut.length === 3 &&
				cut.every((p) => p.length <= 30000) &&
				cut.join("").length === 70000,
			cut.map((p) => p.length).join(","),
		);
		const zh = Array.from(
			{ length: 3000 },
			(_, i) => `[0:00] 第${i}句：我们下周再确认交期和价格。`,
		).join("\n");
		ok(
			"Chinese is counted in characters too",
			box.chunkText(zh, 30000).every((p) => p.length <= 30000) &&
				box.chunkText(zh, 30000).join("\n") === zh,
		);
	}

	// ---------- the project's name ----------
	{
		const { box } = boxFor({
			projects: [
				{ name: "Northwind", about: "NWD board, budgets, hiring", aliases: ["NWD board"] },
				{ name: "Lakeside Studio", about: "client work, proposals" },
			],
			meetings: [
				{ id: "a", project: "Orchard survey" },
				{ id: "b", project: "northwind" },
				{ id: "c", project: "" },
			],
		});
		const names = box.knownProjects().map((p) => p.name);
		ok(
			"known projects: the Claude projects first, then names used before, each once",
			JSON.stringify(names) ===
				JSON.stringify(["Northwind", "Lakeside Studio", "Orchard survey"]),
			JSON.stringify(names),
		);
		ok(
			"the same project once case and punctuation are set aside",
			box.sameProject("Northwind", "NORTHWIND") &&
				box.sameProject("Lakeside Studio", "lakeside-studio"),
		);
		ok(
			"…or one name inside the other",
			box.sameProject("Northwind", "Northwind (NWD)") && !box.sameProject("NWD", "Northwind"),
		);
		ok(
			"short names don't match by accident",
			!box.sameProject("AI", "Mail") && !box.sameProject("", "x"),
		);
		ok(
			"a name the project has taken before finds it",
			box.servedBy("NWD board")?.name === "Northwind" &&
				box.servedBy("northwind")?.name === "Northwind" &&
				box.servedBy("Lantern") === null,
		);

		const plain = { prep: { project: "" } };
		const rule = box.projectRule(plain);
		ok(
			"Claude is given the projects to pick from, with what each is about",
			rule.includes('"Northwind" (NWD board, budgets, hiring)') &&
				rule.includes('"Lakeside Studio"') &&
				rule.includes("a short new name"),
			rule,
		);
		const own = box.projectRule({ prep: { project: "Bluebird" } });
		ok(
			"a project named in the plan is the one Claude is told to use",
			own.includes('"Bluebird"') && own.includes("exactly"),
			own,
		);
		const none = boxFor().box.projectRule(plain);
		ok(
			"with no projects yet, Claude names one",
			none.includes("short new name") && !none.includes("Pick one"),
			none,
		);

		const m = { prep: { project: "" }, project: null };
		box.takeProject(m, { project: { name: "“Northwind”", why: "Board meeting of Northwind" } });
		ok(
			"Claude's pick is kept, with why",
			m.project?.name === "Northwind" &&
				m.project.by === "claude" &&
				m.project.why.startsWith("Board"),
			JSON.stringify(m.project),
		);
		const m2 = { prep: { project: "Lakeside Studio" }, project: null };
		box.takeProject(m2, { project: { name: "Northwind" } });
		ok(
			"the plan's project wins over Claude's pick",
			m2.project?.name === "Lakeside Studio" && m2.project.by === "you",
		);
		const m3 = { prep: { project: "" }, project: { name: "Lantern", by: "you", why: "" } };
		box.takeProject(m3, { project: { name: "Northwind" } });
		ok(
			"a project the user chose stays when the minutes are written again",
			m3.project.name === "Lantern",
		);
		const m4 = { prep: { project: "" }, project: null };
		box.takeProject(m4, {});
		ok("no pick, no project", m4.project === null);
	}

	// ---------- where it goes ----------
	{
		const day = new Date(2026, 11, 1, 13, 30).getTime();
		const { box } = boxFor({
			meetings: [{ id: "x", folder: "meetings/2026-12-01 NWD board meeting" }],
		});
		const m = { id: "m1", title: "NWD board meeting", startedAt: day, prep: {} };
		ok(
			"a second meeting with the same date and title gets a folder of its own",
			box.folderFor(m) === "meetings/2026-12-01 NWD board meeting (2)",
			m.folder,
		);
		m.title = "Renamed afterwards";
		ok(
			"…and keeps it when the title changes, so it isn't filed twice",
			box.folderFor(m) === "meetings/2026-12-01 NWD board meeting (2)",
		);
		const odd = { id: "m2", title: 'Q3: "cash" / plan?', createdAt: day, prep: {} };
		ok(
			"characters a folder can't have are replaced",
			box.folderFor(odd) === "meetings/2026-12-01 Q3- -cash- - plan-",
			odd.folder,
		);
		ok(
			"an untitled meeting still has a name",
			box.folderFor({ id: "m3", createdAt: day, prep: {} }) ===
				"meetings/2026-12-01 Untitled meeting",
		);
	}

	// ---------- renamed after the minutes ----------
	{
		const day = new Date(2026, 11, 7, 11, 52).getTime();
		const meeting = (id, title) => ({
			id,
			title,
			startedAt: day,
			prep: {},
			segs: [{ sp: "Me", text: "Hello." }],
			minutes: { summary: "Cost sharing." },
			project: { name: "NWD", by: "you", why: "" },
		});
		const wait = () => new Promise((r) => setTimeout(r, 5));
		const { box, store, H, saved } = boxFor();
		const m = meeting("r1", "Untitled meeting (not started)");
		await box.queueFiling(m);
		const first = store.docs.get(`${H}/archive/r1`);
		m.title = "Depot cost sharing discussion";
		await wait();
		await box.refileName(m);
		const e = store.docs.get(`${H}/archive/r1`);
		ok(
			"renamed before its first filing: the folder follows the new name",
			e.folder === "meetings/2026-12-07 Depot cost sharing discussion" &&
				m.folder === e.folder,
			`${e.folder} / ${m.folder}`,
		);
		ok(
			"…the entry has the new name and a new version",
			e.title === "Depot cost sharing discussion" && e.version > first.version,
			JSON.stringify(e),
		);
		ok(
			"…the minutes waiting to be filed have it too",
			store.docs
				.get(`${H}/archive/r1/chunks/minutes`)
				.text.startsWith("# Depot cost sharing discussion\n"),
		);
		ok(
			"…and the meeting is saved with its new folder, keeping its place in Recent",
			saved.some((x) => x.id === "r1" && x.folder === e.folder && x.keepTime === true),
			JSON.stringify(saved),
		);

		// The filing run files it, then it's renamed again: the folder stays.
		store.docs.set(`${H}/filed/r1`, {
			project: "NWD",
			tag: "NWD",
			folder: e.folder,
			version: e.version,
			at: Date.now(),
		});
		m.title = "Depot costs";
		await wait();
		await box.refileName(m);
		const e2 = store.docs.get(`${H}/archive/r1`);
		ok(
			"renamed after it was filed: the folder stays, so it isn't filed twice",
			e2.folder === e.folder && m.folder === e.folder,
			e2.folder,
		);
		ok(
			"…but the name and version change, so the filed copy is brought up to date",
			e2.title === "Depot costs" &&
				e2.version > e.version &&
				store.docs
					.get(`${H}/archive/r1/chunks/minutes`)
					.text.startsWith("# Depot costs\n"),
		);

		// Whether it was filed can't be read: the folder stays.
		const b = boxFor();
		const m2 = meeting("r2", "Old name");
		await b.box.queueFiling(m2);
		const before = m2.folder;
		b.box.P.filedCol = {
			doc: () => ({
				get: async () => {
					throw new Error("offline");
				},
			}),
		};
		m2.title = "New name";
		await wait();
		await b.box.refileName(m2);
		ok(
			"can't tell whether it was filed: the folder stays",
			m2.folder === before &&
				b.store.docs.get(`${b.H}/archive/r2`).folder === before &&
				b.store.docs.get(`${b.H}/archive/r2`).title === "New name",
		);

		// The new name's folder belongs to another meeting already.
		const c = boxFor({
			meetings: [{ id: "other", folder: "meetings/2026-12-07 Pricing call" }],
		});
		const m3 = meeting("r3", "Untitled");
		await c.box.queueFiling(m3);
		m3.title = "Pricing call";
		await c.box.refileName(m3);
		ok(
			"a name another meeting's folder has: this one gets a folder of its own",
			m3.folder === "meetings/2026-12-07 Pricing call (2)",
			m3.folder,
		);

		// No minutes yet: nothing is waiting, and nothing is written.
		const d = boxFor();
		const m4 = { ...meeting("r4", "Prep only"), minutes: null };
		await d.box.refileName(m4);
		ok(
			"renamed before the minutes: nothing is written for filing",
			d.store.docs.size === 0 && !m4.folder,
		);
	}

	// ---------- kept ready to file, and what the line says ----------
	{
		const { box, store, H } = boxFor({
			projects: [{ name: "Northwind", about: "NWD", schedule: "every evening at 6:40 pm" }],
		});
		const segs = Array.from({ length: 1500 }, (_, i) => ({
			sp: i % 2 ? "Tom" : "Me",
			text: `Line ${i}: the price holds until June and the order is confirmed this month.`,
		}));
		const m = {
			id: "m1",
			title: "NWD board meeting",
			startedAt: new Date(2026, 11, 1, 13, 30).getTime(),
			prep: { attendees: "Board" },
			segs,
			minutes: { summary: "The board approved the budget." },
			project: { name: "Northwind", by: "claude", why: "NWD board" },
		};
		await box.queueFiling(m);
		const entry = store.docs.get(`${H}/archive/m1`);
		const pieces = [...store.docs.keys()]
			.filter((k) => k.startsWith(`${H}/archive/m1/chunks/c`))
			.sort();
		ok(
			"the entry says what it is and where it goes",
			entry &&
				entry.project === "Northwind" &&
				entry.projectBy === "claude" &&
				entry.folder === "meetings/2026-12-01 NWD board meeting" &&
				entry.date === "2026-12-01" &&
				entry.lines === 1500 &&
				entry.version > 0,
			JSON.stringify(entry),
		);
		ok(
			"…and stays small: the minutes and transcript are in its pieces",
			!("minutes" in entry) && JSON.stringify(entry).length < 1000,
		);
		ok(
			"the minutes are a document of their own, with the project",
			store.docs
				.get(`${H}/archive/m1/chunks/minutes`)
				.text.includes("The board approved the budget.") &&
				store.docs.get(`${H}/archive/m1/chunks/minutes`).text.includes("Project: Northwind"),
		);
		ok(
			"the transcript pieces are all there, in order, as the entry counts them",
			pieces.length === entry.chunks &&
				entry.chunks > 1 &&
				pieces.map((k) => store.docs.get(k).text).join("\n") === box.transcriptText(m),
		);
		ok("the meeting now has its folder", m.folder === entry.folder);

		box.window = {};
		box.P.mode = "db";
		let line = await box.filingStatus(m);
		ok(
			"waiting: says which Claude project it goes into, and when",
			line ===
				"Goes into your Claude project “Northwind” with its next filing (every evening at 6:40 pm).",
			line,
		);

		// The filing run files it.
		store.docs.set(`${H}/filed/m1`, {
			project: "Northwind",
			tag: "Northwind",
			folder: entry.folder,
			version: entry.version,
			at: Date.UTC(2026, 11, 1, 10, 40),
		});
		line = await box.filingStatus(m);
		ok(
			"filed: says where",
			line.startsWith(
				"Filed in your Claude project “Northwind”, in meetings/2026-12-01 NWD board meeting,",
			),
			line,
		);

		// The transcript gets shorter (lines deleted) and the minutes are written again: a new version, fewer pieces.
		m.segs = segs.slice(0, 10);
		await new Promise((r) => setTimeout(r, 5));
		await box.queueFiling(m);
		const entry2 = store.docs.get(`${H}/archive/m1`);
		const left = [...store.docs.keys()].filter((k) => k.startsWith(`${H}/archive/m1/chunks/c`));
		ok(
			"written again: a new version, and pieces no longer needed are gone",
			entry2.version > entry.version && entry2.chunks === 1 && left.length === 1,
			`${entry2.chunks} ${left.length}`,
		);
		line = await box.filingStatus(m);
		ok(
			"…and the line says the latest version goes in next time",
			line ===
				"In your Claude project “Northwind”. The latest version goes in with its next filing (every evening at 6:40 pm).",
			line,
		);

		// Moved to a project nobody files yet.
		m.project = { name: "Lantern", by: "you", why: "" };
		await box.queueFiling(m);
		line = await box.filingStatus(m);
		ok(
			"moved to a project with no filing: says how to set one up",
			line ===
				"In your Claude project “Northwind” for now. No Claude project is filing “Lantern” yet: open that project in Claude and say “set up AllKnowing filing”.",
			line,
		);
		box.state.projects.push({ name: "Lantern", about: "the photo app" });
		line = await box.filingStatus(m);
		ok(
			"…and once that project files meetings, that it moves there",
			line ===
				"In your Claude project “Northwind” for now. It moves to “Lantern” with that project's next filing.",
			line,
		);

		// Deleted in AllKnowing: the entry and every piece go.
		await box.dropFiling("m1");
		ok(
			"deleting the meeting takes away what was waiting to be filed",
			![...store.docs.keys()].some((k) => k.startsWith(`${H}/archive/m1`)),
		);
		ok("…but not the record of what was filed", store.docs.has(`${H}/filed/m1`));

		// Where filing can't reach.
		const never = { project: { name: "Northwind" } };
		box.window = { claude: { standalone: true, hub: true } };
		ok(
			"on the Mac mini: says its meetings aren't filed yet",
			(await box.filingStatus(never)) ===
				"Meetings kept on your Mac mini aren't filed into Claude projects yet.",
		);
		box.window = { claude: { standalone: true } };
		box.P.mode = "local";
		ok(
			"in a browser on its own: says filing needs the claude.ai version",
			(await box.filingStatus(never)) ===
				"Filing into Claude projects works in the claude.ai version of AllKnowing.",
		);
		box.P.mode = "db";
		box.window = {};
		ok("no project, no line", (await box.filingStatus({ project: null })) === "");
		const noMinutes = { id: "m9", project: { name: "X" }, segs: [], prep: {} };
		await box.queueFiling(noMinutes);
		ok(
			"a meeting without minutes isn't made ready to file",
			!store.docs.has(`${H}/archive/m9`),
		);
	}

	console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
	process.exit(fails ? 1 : 0);
})().catch((e) => {
	console.log(`FAIL ${e.stack || e}`);
	process.exit(1);
});
