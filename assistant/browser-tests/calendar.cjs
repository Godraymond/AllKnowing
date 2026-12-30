// Browser test: a meeting in the Outlook calendar is about to start, and AllKnowing asks to record it.
const { chromium } = require("playwright-core");
const path = require("node:path");
const serve = require("./serve.cjs");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const STAND_IN = path.join(__dirname, "stand-in.js");
let failed = 0;
const errors = [];
const expect = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== "" && !ok ? " — " + String(detail).slice(0, 700) : ""}`); };
const NOW = new Date("2027-03-02T01:59:00Z").getTime();
const iso = (ms) => new Date(ms).toISOString().replace("Z", "0000");
const ev = (id, subject, startMs, more = {}) => ({ id, subject, start: { dateTime: iso(startMs), timeZone: "UTC" }, end: { dateTime: iso(startMs + 1800000), timeZone: "UTC" }, isAllDay: false, isCancelled: false, calendarOwnerResponse: "accepted", attendees: [], namedAttendees: [], location: "", summary: "", ...more });
const CAL = [
  ev("e-old", "Morning stand-up", NOW - 40 * 60000),
  ev("e-own", "quarterly review", NOW + 60000, { calendarOwnerResponse: "organizer" }),
  ev("e-inv", "Quarterly Review", NOW + 60000, { location: "Teams", namedAttendees: [{ name: "Dana Park", address: "dana@example.com" }, { name: "Sam Ortiz", address: "sam@example.com" }], summary: "Agenda: the pilot, then pricing.\n________________________________________________________________________________\nMicrosoft Teams meeting Join: https://teams.example/meet/1 Meeting ID: 123 Passcode: abc" }),
  ev("e-declined", "Vendor demo", NOW + 30000, { calendarOwnerResponse: "declined" }),
  ev("e-allday", "Leave", NOW - 3600000, { isAllDay: true }),
  ev("e-later", "Supplier catch-up", NOW + 3 * 3600000, { namedAttendees: [{ name: "Lee Marsh", address: "lee@example.com" }] }),
];
async function open(browser, before) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/fonts\.g|Failed to load resource|ERR_/.test(m.text())) errors.push("console: " + m.text()); });
  await page.clock.install({ time: new Date(NOW) });
  await page.addInitScript({ path: STAND_IN });
  await page.addInitScript((cal) => { window.__cal = cal; }, CAL);
  if (before) await page.addInitScript(before);
  return page;
}
(async () => {
  const site = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  const tools = (page) => ({
    until: async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await page.waitForTimeout(60); } return false; },
    dict: () => page.evaluate(() => ({ state: window.__dict.state, starts: window.__dict.starts.length, last: window.__dict.starts[window.__dict.starts.length - 1] })),
    modal: () => page.textContent(".modal").catch(() => ""),
    watches: () => page.evaluate(() => window.__events.filter((e) => e.kind === "mcp.watch" && e.tool === "outlook_calendar_search")),
    calls: () => page.evaluate(() => window.__events.filter((e) => e.kind === "mcp" && e.tool === "outlook_calendar_search")),
    runs: () => page.evaluate(() => window.__watchRuns || 0),
    note: () => page.textContent("#calNote").catch(() => ""),
    meetings: async () => { const s = await page.evaluate(() => Object.fromEntries(window.__store)); return Object.keys(s).filter((k) => k.startsWith(`data/users/u_test123/home/meetings/`) && !k.includes("/parts/")).map((k) => s[k]); },
  });

  // ---- the page is open on Home a minute before a meeting
  {
    const page = await open(browser);
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    const call = (await t.watches())[0];
    expect("it watches Outlook for today and tomorrow, with times that carry their zone, every 10 minutes", !!call && /Z$/.test(call.input.afterDateTime) && /Z$/.test(call.input.beforeDateTime) && call.input.order === "oldest" && call.every === 600000 && new Date(call.input.beforeDateTime) - new Date(call.input.afterDateTime) === 48 * 3600000, JSON.stringify(call));
    expect("…as a watch: nothing is asked of Outlook by a call nobody clicked for", (await t.calls()).length === 0, JSON.stringify(await t.calls()));
    expect("it asks to record the meeting that's about to start", await t.until(async () => /Start recording\?/.test(await t.modal())) && /Quarterly Review starts at .*, from your Outlook calendar\./.test(await t.modal()), await t.modal());
    expect("…the entry with the people on it, not one's own placeholder", /Dana Park, Sam Ortiz/.test(await t.modal()) && !/@example/.test(await t.modal()), await t.modal());
    expect("…and says to tell the room", /Let everyone in the meeting know it's listening\./.test(await t.modal()));
    await page.click(".modal button:text-is('Start recording')");
    expect("Start recording goes to Live and starts listening, from that one click", await t.until(async () => (await t.dict()).state === "listening") && (await t.dict()).last.active === true && (await page.isVisible("#view-live")), JSON.stringify(await t.dict()));
    await page.waitForTimeout(300);
    expect("no second question", !(await page.isVisible(".modal")));
    await page.clock.fastForward(9000);
    await page.waitForTimeout(200);
    let ms = await t.meetings();
    expect("the meeting is made from the invite: name, people, time, and the invite's own words without the join details", ms.length === 1 && ms[0].title === "Quarterly Review" && /Dana Park <dana@example.com>, Sam Ortiz/.test(ms[0].prep.attendees) && /Teams/.test(ms[0].prep.when) && /From the invite: Agenda: the pilot, then pricing\./.test(ms[0].prep.background) && !/Passcode|Meeting ID|teams\.example/.test(ms[0].prep.background) && ms[0].status === "live" && !!ms[0].event, JSON.stringify(ms[0]).slice(0, 600));
    expect("the top bar shows its name", (await page.textContent(".current-title")) === "Quarterly Review");
    // stop, wait: it isn't asked again, nor for the twin entry
    await page.click("#listenBtn");
    await t.until(async () => (await t.dict()).state === "idle");
    await page.clock.fastForward(45000);
    await page.waitForTimeout(300);
    expect("not asked again for that meeting or its twin entry", !(await page.isVisible(".modal")));
    await page.reload();
    await page.waitForTimeout(1000);
    await page.clock.fastForward(21000);
    await page.waitForTimeout(300);
    expect("nor after a reload", !(await page.isVisible(".modal")), await t.modal());
    await page.click(".nav button:text-is('Home')");
    await page.waitForTimeout(300);
    const card = await page.textContent("#comingUp");
    expect("Home lists what's coming up, once each, without the declined, all-day or long-gone ones", /Quarterly Review/.test(card) && /Supplier catch-up/.test(card) && !/quarterly review/.test(card) && !/Vendor demo|Leave|Morning stand-up/.test(card), card);
    // Record from the card, into a new meeting
    await page.click("#comingUp .mrow:has-text('Supplier catch-up') button:text-is('Record')");
    expect("Record on a later meeting asks first", /Supplier catch-up starts at/.test(await t.modal()), await t.modal());
    await page.click(".modal button:text-is('Not this one')");
    await page.waitForTimeout(200);
    ms = await t.meetings();
    expect("“Not this one” makes nothing", ms.length === 1 && (await t.dict()).state === "idle");
    expect("Settings says when the calendar was read, and what's ahead", /Calendar read at .*: 2 meetings in the next 24 hours\./.test(await t.note()), await t.note());
    // looking at a later meeting early and saying no doesn't stop the question when it starts
    await page.clock.fastForward(3 * 3600000 - 2 * 60000);
    await page.waitForTimeout(400);
    await page.clock.fastForward(21000);
    await page.waitForTimeout(400);
    expect("…and that meeting is still asked about when its time comes", /Supplier catch-up starts at/.test(await t.modal()), await t.modal());
    await page.context().close();
  }

  // ---- a plan is open and waiting: the recording goes into it
  {
    const page = await open(browser, () => { window.__cal = window.__cal.filter((e) => e.id !== "e-own"); });
    const t = tools(page);
    await page.addInitScript(() => { window.__calHold = true; });
    await page.goto(site.url);
    await page.waitForTimeout(900);
    // the prompt is up at load; say no for now, make the plan, then use the card
    await page.click(".modal button:text-is('Not this one')");
    await page.click("text=New meeting");
    await page.waitForTimeout(300);
    await page.fill("#pTitle", "Review: December");
    await page.fill("#pTitle", "Review: December");
    await page.click(".nav button:text-is('Home')");
    await page.waitForTimeout(300);
    await page.click("#comingUp .mrow:has-text('Quarterly Review') button:text-is('Record')");
    expect("with a plan open, it says the recording goes into it", /It will record into the meeting you have open, “Review: December”\./.test(await t.modal()), await t.modal());
    await page.click(".modal button:text-is('Start recording')");
    await t.until(async () => (await t.dict()).state === "listening");
    await page.clock.fastForward(9000);
    await page.waitForTimeout(200);
    const ms = await t.meetings();
    expect("…the same meeting, its own name kept, the people filled in", ms.length === 1 && ms[0].title === "Review: December" && /Dana Park/.test(ms[0].prep.attendees) && ms[0].status === "live", JSON.stringify(ms.map((x) => [x.title, x.prep.attendees])));
    await page.context().close();
  }

  // ---- already listening when a meeting starts: not interrupted, and not asked afterwards
  {
    const page = await open(browser, () => { window.__cal = window.__cal.map((e) => (e.id === "e-inv" || e.id === "e-own" ? { ...e, start: { ...e.start, dateTime: e.start.dateTime.replace("T02:00", "T02:05") } } : e)); });
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    expect("nothing is asked five minutes early", !(await page.isVisible(".modal")), await t.modal());
    await page.click("text=New meeting");
    await page.fill("#pTitle", "Something else");
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(300);
    await page.click(".modal button:text-is('Start recording')");
    await t.until(async () => (await t.dict()).state === "listening");
    await page.clock.fastForward(5 * 60000);
    await page.waitForTimeout(300);
    await page.clock.fastForward(21000);
    await page.waitForTimeout(300);
    expect("no question while it's listening to something else", !(await page.isVisible(".modal")));
    await page.click("#listenBtn");
    await t.until(async () => (await t.dict()).state === "idle");
    await page.clock.fastForward(41000);
    await page.waitForTimeout(300);
    expect("…and none when that stops", !(await page.isVisible(".modal")), await t.modal());
    await page.context().close();
  }

  // ---- switched off, Outlook failing, and a window that can't listen
  {
    const page = await open(browser);
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.click(".modal button:text-is('Not this one')");
    const before = await t.runs();
    await page.clock.fastForward(11 * 60000);
    await page.waitForTimeout(300);
    expect("while it's on, the calendar is read again every 10 minutes", (await t.runs()) === before + 1, `${before} -> ${await t.runs()}`);
    await page.uncheck("#setCal");
    await page.waitForTimeout(900);
    const n = await t.runs();
    await page.clock.fastForward(11 * 60000);
    await page.waitForTimeout(300);
    expect("switched off in Settings: Outlook isn't asked again and the card goes", (await t.runs()) === n && !(await page.isVisible("#comingUp")) && (await t.note()) === "", `${n} -> ${await t.runs()} | ${await t.note()}`);
    await page.context().close();
  }
  {
    const page = await open(browser, () => { window.__calFail = "needs_reauth"; });
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.clock.fastForward(21000);
    await page.waitForTimeout(300);
    expect("Outlook not answering: no question, no card, nothing breaks", !(await page.isVisible(".modal")) && !(await page.isVisible("#comingUp")));
    const t = tools(page);
    expect("…and Settings says why, in words", /Couldn't read your calendar: Reconnect Microsoft 365/.test(await t.note()), await t.note());
    // Outlook wants an OK: the watch never asks, the button does
    await page.evaluate(() => { window.__calFail = "approval_required"; });
    await page.clock.fastForward(11 * 60000);
    await page.waitForTimeout(300);
    expect("needing an OK is said, and nothing was asked without a click", /needs your approval/.test(await t.note()) && (await t.calls()).length === 0, await t.note());
    await page.evaluate(() => { window.__calFail = ""; });
    await page.click("#calCheck");
    await page.waitForTimeout(500);
    expect("“Check now” asks from the click, and the list comes back", (await t.calls()).length === 1 && (await t.calls())[0].active === true && /Calendar read at/.test(await t.note()) && (await page.isVisible("#comingUp")), `${JSON.stringify(await t.calls())} | ${await t.note()}`);
    await page.context().close();
  }
  {
    const page = await open(browser, () => { window.__noDict = true; });
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.clock.fastForward(21000);
    await page.waitForTimeout(300);
    expect("a window that can't listen isn't asked to record", !(await page.isVisible(".modal")) && !(await page.isVisible("#comingUp")));
    await page.context().close();
  }

  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "ERRORS: none");
  console.log(failed ? `${failed} FAILED` : "ALL PASS");
  await browser.close();
  site.close();
  process.exit(failed || errors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
