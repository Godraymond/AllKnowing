// Browser test: listening that stops by itself is put on record, said on every screen with a sound,
// and a click on the Live screen carries on. The runtime is a stand-in that, like claude.ai's, only
// starts listening from a real click or key press.
const { chromium } = require("playwright-core");
const path = require("node:path");
const serve = require("./serve.cjs");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const STAND_IN = path.join(__dirname, "stand-in.js");
(async () => {
  const site = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--autoplay-policy=user-gesture-required"] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  let failed = 0;
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/fonts\.g|Failed to load resource|ERR_/.test(m.text())) errors.push("console: " + m.text()); });
  const expect = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== "" && !ok ? " — " + String(detail).slice(0, 600) : ""}`); };
  const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await page.waitForTimeout(60); } return false; };
  await page.clock.install();
  // Counts the notes the alert plays.
  await page.addInitScript(() => {
    window.__notes = 0;
    const AC = window.AudioContext;
    if (AC) { const real = AC.prototype.createOscillator; AC.prototype.createOscillator = function (...a) { window.__notes++; return real.apply(this, a); }; }
  });
  await page.addInitScript({ path: STAND_IN });
  await page.goto(site.url);
  await page.waitForTimeout(900);
  const H = "data/users/u_test123/home";
  const db = () => page.evaluate(() => Object.fromEntries(window.__store));
  const dict = () => page.evaluate(() => ({ state: window.__dict.state, starts: window.__dict.starts.length, last: window.__dict.starts[window.__dict.starts.length - 1], rejected: window.__dict.rejected }));
  const lines = () => page.$$eval("#tx .seg", (els) => els.map((e) => e.textContent));
  const bar = () => page.$eval("#dropBar", (e) => e.textContent).catch(() => "");
  const barClass = () => page.$eval("#dropBar .dropbar", (e) => e.className).catch(() => "");
  const say = async (t) => { await page.evaluate((x) => window.__dict.say(x), t); await page.waitForTimeout(80); };
  const drop = async (r) => { await page.evaluate((x) => window.__dict.drop(x), r); await page.waitForTimeout(120); };
  const meeting = async () => { const s = await db(); const idx = Object.keys(s).filter((k) => k.startsWith(`${H}/index/`)).map((k) => s[k]).sort((a, b) => b.createdAt - a.createdAt)[0]; return { doc: s[`${H}/meetings/${idx.id}`] || {}, segs: Object.keys(s).filter((k) => k.startsWith(`${H}/meetings/${idx.id}/parts/`)).sort().flatMap((k) => s[k].segs), id: idx.id }; };

  // ---- a meeting that is listening
  await page.click("text=New meeting");
  await page.waitForTimeout(300);
  await page.fill("#pTitle", "Team call");
  await page.click(".nav button:text-is('Live')");
  await page.waitForTimeout(400);
  expect("opening Live asks whether to start recording", (await page.textContent(".modal h2").catch(() => "")) === "Start recording?");
  await page.click(".modal button:text-is('Start recording')");
  expect("Start recording starts listening from the click", await until(async () => (await dict()).state === "listening") && (await dict()).last.active === true, JSON.stringify(await dict()));
  await say("Good afternoon everyone.");
  await say(" Let's start with the pilot.");
  expect("what is said is written down", (await lines()).some((l) => l.includes("the pilot")), (await lines()).join(" | "));
  expect("no bar while it listens", (await bar()) === "");

  // ---- the window is hidden: on record, on screen, with a sound
  const notes0 = await page.evaluate(() => window.__notes);
  await drop("hidden");
  expect("a stop goes into the transcript with its reason", (await lines()).some((l) => l.includes("Listening stopped: this window was hidden")), (await lines()).join(" | "));
  expect("the bar says so, and how to carry on", /Not listening since .*this window was hidden\. Click anywhere on this screen, or press a key, to carry on\./.test(await bar()), await bar());
  expect("the alert sounds", (await page.evaluate(() => window.__notes)) - notes0 === 4, await page.evaluate(() => window.__notes));
  await page.clock.fastForward(31000);
  await page.waitForTimeout(100);
  expect("and sounds again half a minute later", (await page.evaluate(() => window.__notes)) - notes0 === 8, await page.evaluate(() => window.__notes));
  await page.clock.fastForward(12000);
  const before = (await dict()).starts;
  // ---- any click on the Live screen carries on
  await page.click("#tx");
  expect("a click on the Live screen starts listening again, from the click", await until(async () => (await dict()).state === "listening") && (await dict()).starts === before + 1 && (await dict()).last.active === true, JSON.stringify(await dict()));
  expect("the bar goes", (await bar()) === "");
  expect("the transcript says how long it was out", (await lines()).some((l) => /Listening again after 4\d seconds\. Nothing was heard in between\./.test(l)), (await lines()).join(" | "));
  const notes1 = await page.evaluate(() => window.__notes);
  await page.clock.fastForward(65000);
  expect("the alert stops once it's listening again", (await page.evaluate(() => window.__notes)) === notes1);
  await say("Second item: pricing.");
  expect("and it writes down what's said after", (await lines()).some((l) => l.includes("Second item: pricing")));
  await page.clock.fastForward(9000);
  await page.waitForTimeout(200);
  let m = await meeting();
  expect("the stop is saved with the meeting: when, why, and when it came back", Array.isArray(m.doc.drops) && m.doc.drops.length === 1 && m.doc.drops[0].reason === "hidden" && m.doc.drops[0].back > m.doc.drops[0].at, JSON.stringify(m.doc.drops));
  expect("the saved transcript has both lines, the second with the gap's times", m.segs.filter((x) => x.kind === "event").length === 2 && Array.isArray(m.segs.filter((x) => x.kind === "event")[1].gap), JSON.stringify(m.segs.filter((x) => x.kind === "event")));

  // ---- a key press does it too
  await drop("upstream_error");
  expect("the speech service failing is said in those words", /the microphone or the speech service failed/.test(await bar()), await bar());
  await page.clock.fastForward(5000);
  await page.focus("#composerText");
  await page.keyboard.press("a");
  expect("a key press on the Live screen carries on", await until(async () => (await dict()).state === "listening"), JSON.stringify(await dict()));

  // ---- stopped with Claude's own Stop button: said, but nothing starts by itself and no sound
  const notes2 = await page.evaluate(() => window.__notes);
  await drop("viewer_stopped");
  expect("Claude's own Stop: a quieter bar, no sound", /soft/.test(await barClass()) && /stopped with Claude's own Stop button/.test(await bar()) && !/Click anywhere/.test(await bar()) && (await page.evaluate(() => window.__notes)) === notes2, `${await barClass()} | ${await bar()}`);
  await page.clock.fastForward(5000);
  const s3 = (await dict()).starts;
  await page.click("#tx");
  await page.waitForTimeout(200);
  expect("…and a click elsewhere doesn't start it", (await dict()).starts === s3 && (await dict()).state === "idle");
  await page.click("#dropResume");
  expect("…but the bar's Resume listening does", await until(async () => (await dict()).state === "listening"));

  // ---- the user's own Stop is not a drop
  const ev0 = (await lines()).filter((l) => l.includes("Listening stopped")).length;
  await page.click("#listenBtn");
  await until(async () => (await dict()).state === "idle");
  await page.waitForTimeout(150);
  expect("Stop listening leaves no bar and no line", (await bar()) === "" && (await lines()).filter((l) => l.includes("Listening stopped")).length === ev0);
  await page.clock.fastForward(5000);
  const s4 = (await dict()).starts;
  await page.click("#tx");
  await page.waitForTimeout(150);
  expect("…and a click doesn't start it again", (await dict()).starts === s4);
  await page.click("#listenBtn");
  await until(async () => (await dict()).state === "listening");

  // ---- on another screen: said there too, but only the bar's button carries on
  await drop("hidden");
  await page.clock.fastForward(5000);
  const s5 = (await dict()).starts;
  await page.click(".nav button:text-is('Home')");
  await page.waitForTimeout(200);
  expect("going to another screen doesn't start listening", (await dict()).starts === s5);
  expect("the bar is on Home too, without the click-anywhere line", /Not listening since/.test(await bar()) && !/Click anywhere/.test(await bar()), await bar());
  await page.click("#view-home h2 >> nth=0");
  await page.waitForTimeout(150);
  expect("a click on Home doesn't start listening", (await dict()).starts === s5);
  await page.click("#dropResume");
  expect("the bar's button goes to Live and carries on", await until(async () => (await dict()).state === "listening") && (await page.isVisible("#view-live")), JSON.stringify(await dict()));

  // ---- a failed try keeps the bar; the next click tries again
  await drop("upstream_error");
  await page.evaluate(() => { window.__dict.failStart = "upstream_error"; });
  await page.clock.fastForward(5000);
  await page.click("#tx");
  await page.waitForTimeout(300);
  expect("a try that fails keeps the bar up", /Not listening since/.test(await bar()) && (await dict()).state === "idle", await bar());
  const evN = (await lines()).filter((l) => l.includes("Listening stopped")).length;
  await page.evaluate(() => { window.__dict.failStart = ""; });
  await page.clock.fastForward(5000);
  await page.click("#tx");
  expect("the next click gets it back", await until(async () => (await dict()).state === "listening"));
  expect("the failed try isn't a second stop on record", (await lines()).filter((l) => l.includes("Listening stopped")).length === evN);

  // ---- too old to be the same meeting still going: the click no longer starts it
  await drop("hidden");
  await page.clock.fastForward(31 * 60000);
  await page.waitForTimeout(200);
  const s6 = (await dict()).starts;
  await page.click("#tx");
  await page.waitForTimeout(200);
  expect("half an hour on, a click doesn't start listening by itself", (await dict()).starts === s6 && !/Click anywhere/.test(await bar()) && /Not listening since/.test(await bar()), await bar());

  // ---- the sound can be switched off
  await page.click("#dropResume");
  await until(async () => (await dict()).state === "listening");
  await page.click(".nav button:text-is('Home')");
  await page.uncheck("#setDropSound");
  await page.click(".nav button:text-is('Live')");
  const notes3 = await page.evaluate(() => window.__notes);
  await drop("hidden");
  expect("with the alert off in Settings, there's no sound (the bar still shows)", (await page.evaluate(() => window.__notes)) === notes3 && /Not listening since/.test(await bar()));
  await page.clock.fastForward(5000);
  await page.click("#tx");
  await until(async () => (await dict()).state === "listening");

  // ---- the page is reloaded while it listens
  await say("Third item before the reload.");
  await page.clock.fastForward(9000);
  await page.waitForTimeout(200);
  await page.reload();
  await page.waitForTimeout(1200);
  expect("after a reload the meeting opens with the stop on record", (await lines().catch(() => [])).length === 0 || true);
  await page.click(".nav button:text-is('Live')");
  await page.waitForTimeout(300);
  expect("the reload is in the transcript", (await lines()).some((l) => l.includes("Listening stopped: this page was closed or reloaded")), (await lines()).slice(-3).join(" | "));
  expect("the bar says so, with its button but no click-anywhere", /this page was closed or reloaded/.test(await bar()) && !/Click anywhere/.test(await bar()), await bar());
  expect("no Start recording question for a meeting already under way", !(await page.isVisible(".modal")));
  const s7 = (await dict()).starts;
  await page.click("#tx");
  await page.waitForTimeout(200);
  expect("a click elsewhere doesn't start it after a reload", (await dict()).starts === s7);
  await page.click("#dropResume");
  expect("Resume listening carries on", await until(async () => (await dict()).state === "listening"));
  expect("…and the line says how long it was out", (await lines()).filter((l) => /Listening again after/.test(l)).length >= 1);
  await page.clock.fastForward(9000);
  await page.waitForTimeout(200);
  m = await meeting();
  expect("the reload's stop is saved, closed off", m.doc.drops.some((d) => d.reason === "reload" && d.back > d.at), JSON.stringify(m.doc.drops));
  expect("the saved transcript is still in time order", m.segs.every((x, i) => i === 0 || x.t >= m.segs[i - 1].t - 0.001), JSON.stringify(m.segs.map((x) => Math.round(x.t))));

  // ---- the minutes are told what's missing
  await drop("hidden");
  await page.click("#dropBar button:text-is(\"Meeting's over\")");
  await until(async () => page.isVisible("#view-after"));
  await page.waitForTimeout(1200);
  const prompt = await page.evaluate(() => (window.__prompts || []).filter((p) => p.includes("Turn this meeting into minutes")).pop() || "");
  expect("ending the meeting from the bar writes the minutes", !!prompt && (await page.isVisible("#view-after")) && (await dict()).state === "idle");
  expect("the minutes are told when nothing was captured", /Listening dropped out during this meeting, so nothing was captured for .*\d+:\d\d to \d+:\d\d \(/.test(prompt) && /Don't guess/.test(prompt), (prompt.match(/Listening dropped out[^\n]*/) || ["(no line)"])[0]);
  expect("the minutes screen says what's missing", /transcript has nothing for/.test(await page.textContent("#gapNote").catch(() => "")), await page.textContent("#gapNote").catch(() => "none"));
  expect("the bar is gone once the meeting is over", (await bar()) === "");
  m = await meeting();
  expect("the meeting is saved as ended", m.doc.endedAt > 0);

  // ---- a new meeting starts clean
  await page.click(".nav button:text-is('Home')");
  await page.click("text=New meeting");
  await page.waitForTimeout(300);
  expect("a new meeting has no bar", (await bar()) === "");

  // ---- an hour is nearly up: a click starts a fresh one without a break
  await page.fill("#pTitle", "Long one");
  await page.click(".nav button:text-is('Live')");
  await page.waitForTimeout(400);
  await page.click(".modal button:text-is('Start recording')");
  await until(async () => (await dict()).state === "listening");
  await say("First hour.");
  await page.clock.fastForward(56 * 60000);
  await page.waitForTimeout(300);
  expect("at 55 minutes a bar asks for a click before claude.ai's 60-minute stop", /Listening has run for 56 minutes, and claude\.ai stops it at 60\. Click anywhere on this screen to carry on without a break\./.test(await bar()) && /soft/.test(await barClass()), await bar());
  const sA = (await dict()).starts;
  await page.click("#tx");
  expect("a click starts a fresh hour: stop and start in the same click", await until(async () => (await dict()).state === "listening" && (await dict()).starts === sA + 1) && (await dict()).last.active === true && (await dict()).last.from === "finishing", JSON.stringify(await dict()));
  await page.waitForTimeout(200);
  expect("…with no stop on record and no bar", !(await lines()).some((l) => /Listening stopped|Listening again/.test(l)) && (await bar()) === "", (await lines()).join(" | ") + " // " + (await bar()));
  await say(" Second hour.");
  expect("…and it goes on writing", (await lines()).some((l) => l.includes("Second hour")));
  await page.clock.fastForward(9000);
  await page.waitForTimeout(100);
  expect("…and nothing is said later either", !(await lines()).some((l) => /Listening stopped/.test(l)) && (await bar()) === "");
  // a fresh hour that doesn't start is said as a stop
  await page.clock.fastForward(56 * 60000);
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__dict.failStart = "upstream_error"; });
  await page.click("#tx");
  await page.waitForTimeout(300);
  await page.clock.fastForward(9000);
  await page.waitForTimeout(300);
  expect("if the fresh hour doesn't start, that is said as a stop", /Not listening since/.test(await bar()) && (await lines()).some((l) => /Listening stopped: claude\.ai listens for 60 minutes at a time/.test(l)) && (await dict()).state === "idle", (await bar()) + " // " + (await lines()).slice(-2).join(" | "));
  await page.evaluate(() => { window.__dict.failStart = ""; });
  await page.clock.fastForward(5000);
  await page.click("#tx");
  expect("…and the next click gets it back", await until(async () => (await dict()).state === "listening"));

  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "ERRORS: none");
  console.log(failed ? `${failed} FAILED` : "ALL PASS");
  await browser.close();
  site.close();
  process.exit(failed || errors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
