// Browser test: a walk through the page's everyday flows, from a plan to minutes, follow-ups, downloads
// and an import. It prints what it saw as OBS lines, so the same walk on two versions of the page
// (PAGE_ROOT=<folder with an index.html>) can be compared line by line, and fails on a page error.
const { chromium } = require("playwright-core");
const path = require("node:path");
const serve = require("./serve.cjs");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const STAND_IN = path.join(__dirname, "stand-in.js");
(async () => {
  const site = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = [];
  const obs = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/fonts\.g|Failed to load resource|ERR_/.test(m.text())) errors.push("console: " + m.text()); });
  const see = (name, value) => obs.push(`OBS ${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  const step = async (name, fn) => { try { await fn(); } catch (e) { see(`${name} (step failed)`, e.message.split("\n")[0].slice(0, 120)); } };
  const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await page.waitForTimeout(80); } return false; };
  const downloads = () => page.evaluate(() => window.__events.filter((e) => e.kind === "download").map((e) => `${e.filename.replace(/\d{4}-\d\d-\d\d/, "<date>")} (${e.len > 200 ? "long" : "short"})`));
  const modalTitle = () => page.textContent(".modal h2").catch(() => "(none)");
  await page.addInitScript({ path: STAND_IN });
  await page.goto(site.url);
  await page.waitForTimeout(900);
  see("home is up", await page.isVisible("#view-home"));

  // ---- prepare: from the calendar, then a plan
  await step("new meeting", async () => { await page.click("text=New meeting"); await page.waitForTimeout(300); });
  await step("calendar picker", async () => {
    await page.click("button:text-is('Fill from Outlook calendar')");
    await until(async () => (await page.$$(".ev")).length > 0);
    see("picker title", await modalTitle());
    see("picker rows", (await page.$$(".ev")).length);
    await page.click(".ev >> nth=0");
    await page.waitForTimeout(300);
    see("title from the calendar", await page.inputValue("#pTitle"));
    see("picker closed", !(await page.isVisible(".modal")));
  });
  await step("plan", async () => {
    await page.fill("#pGoal", "Agree the pilot scope and hold the price.");
    await page.click("button:text-is('Write my plan')");
    see("plan written", await until(async () => /Hold the price/.test(await page.textContent("#view-prep"))));
  });

  // ---- live
  await step("start", async () => {
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(400);
    see("start question", await modalTitle());
    await page.click(".modal button:text-is('Start recording')");
    see("listening", await until(async () => (await page.evaluate(() => window.__dict.state)) === "listening"));
    see("button says stop", (await page.textContent("#listenBtn")).trim());
  });
  await step("talk", async () => {
    for (const t of ["Thanks for making time.", " Let's agree the pilot scope first.", " Then we can talk about pricing."]) { await page.evaluate((x) => window.__dict.say(x), t); await page.waitForTimeout(80); }
    await page.fill("#composerText", "They seem keen on March");
    await page.selectOption("#composerKind", "note");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    see("transcript lines", await page.$$eval("#tx .seg", (els) => els.map((e) => e.textContent.replace(/^\d\d:\d\d/, "")).join(" | ")));
  });
  await step("update", async () => {
    await page.click("button:text-is('Update now')");
    see("say next shown", await until(async () => /Anchor on value/i.test(await page.textContent("#sayBody"))));
    see("mind map shown", /Pilot scope/.test(await page.textContent("#mapBody")));
    await page.click("button:text-is('What should I say?')");
    see("what to say shown", await until(async () => /Say this/.test(await page.textContent("#sayNow"))));
  });
  await step("pause and resume", async () => {
    await page.click("#listenBtn");
    await until(async () => (await page.evaluate(() => window.__dict.state)) === "idle");
    see("paused pill", (await page.textContent("#listenPill")).trim());
    see("button says resume", (await page.textContent("#listenBtn")).trim());
    await page.click("#listenBtn");
    see("listening again", await until(async () => (await page.evaluate(() => window.__dict.state)) === "listening"));
  });

  // ---- minutes
  await step("end", async () => {
    await page.click("button:text-is('End meeting')");
    see("minutes written", await until(async () => /We agreed the pilot scope/.test(await page.textContent("#view-after")), 9000));
    see("listening stopped", (await page.evaluate(() => window.__dict.state)) === "idle");
    see("action rows", (await page.$$("#actionsTable tr")).length);
    see("heading", (await page.textContent("#view-after h1")).trim());
  });
  await step("rename", async () => {
    await page.click("#view-after h1");
    await page.keyboard.press("Control+A");
    await page.keyboard.type("Pilot review with Northwind");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    see("renamed in the top bar", (await page.textContent(".current-title")).trim());
  });
  await step("downloads", async () => {
    await page.click("#view-after button:text-is('Download') >> nth=0");
    await page.waitForTimeout(300);
    await page.click("#view-after button:text-is('Transcript')");
    await page.waitForTimeout(300);
    see("files offered", await downloads());
  });
  await step("outlook", async () => {
    await page.click("#actionsTable td button >> nth=0");
    await page.waitForTimeout(300);
    see("calendar form", await modalTitle());
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    await page.click("button:text-is('Draft it in Outlook')");
    await page.waitForTimeout(300);
    see("email form", await modalTitle());
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    see("forms close with Escape", !(await page.isVisible(".modal")));
  });
  await step("transcript details", async () => {
    await page.click("#view-after details summary");
    see("full transcript lines", (await page.$$("#view-after details .seg")).length);
  });

  // ---- follow-ups, notes file, delete
  await step("follow-ups", async () => {
    await page.click(".nav button:text-is('Follow-ups')");
    await page.waitForTimeout(300);
    see("follow-ups listed", /Send cost breakdown/.test(await page.textContent("#view-todos")));
  });
  await step("notes file", async () => {
    await page.click(".nav button:text-is('Home')");
    await page.waitForTimeout(300);
    see("recent", await page.$$eval("#view-home .mtitle", (els) => els.map((e) => e.textContent)));
    await page.click("button:text-is('Download all notes')");
    await page.waitForTimeout(600);
    see("notes file offered", (await downloads()).pop());
  });

  // ---- import
  await step("import", async () => {
    await page.click(".nav button:text-is('Import')");
    await page.fill("#impText", "Kim: The pilot covers three sites.\nAlex: Then pricing holds for now.\nKim: I'll send the cost breakdown.");
    await page.waitForTimeout(600);
    await page.fill("#iTitle", "Imported call");
    await page.click("button:text-is('Import and write the minutes')");
    see("import: minutes", await until(async () => /We agreed the pilot scope/.test(await page.textContent("#view-after")), 9000));
    see("import: heading", (await page.textContent("#view-after h1")).trim());
    see("import: no start question", !(await page.isVisible(".modal")));
  });
  await step("delete", async () => {
    await page.click(".nav button:text-is('Home')");
    await page.waitForTimeout(300);
    await page.click("#view-home [aria-label='Delete Imported call']");
    see("delete asks", await modalTitle());
    await page.click(".modal button:text-is('Delete')");
    await page.waitForTimeout(700);
    see("recent after delete", await page.$$eval("#view-home .mtitle", (els) => els.map((e) => e.textContent)));
  });
  see("nothing left hidden but shown", await page.$$eval("[hidden]", (els) => els.filter((e) => e.getClientRects().length > 0).map((e) => e.id || e.className)));

  console.log(obs.join("\n"));
  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "ERRORS: none");
  await browser.close();
  site.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
