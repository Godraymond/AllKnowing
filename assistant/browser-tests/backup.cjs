// Browser test: the backup recording. Real Chrome with a stand-in microphone (a beeping tone), the
// page's real recorder and real IndexedDB. claude.ai's part is a stand-in: listening that only starts
// from a click, and a microphone that the first time says no and reloads the page, as the capability does.
const { chromium } = require("playwright-core");
const path = require("node:path");
const serve = require("./serve.cjs");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const STAND_IN = path.join(__dirname, "stand-in.js");
const ARGS = ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"];
let failed = 0;
const errors = [];
const expect = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== "" && !ok ? " — " + String(detail).slice(0, 700) : ""}`); };
// Runs before the page: the microphone's first-use consent, a window that can be "hidden", and storage that can fail.
function standIn(mode) {
  let vis = "visible";
  Object.defineProperty(Document.prototype, "visibilityState", { get() { return vis; }, configurable: true });
  window.__setVis = (v) => { vis = v; document.dispatchEvent(new Event("visibilitychange")); };
  const md = navigator.mediaDevices;
  const real = md.getUserMedia.bind(md);
  window.__mic = { calls: 0, streams: [] };
  md.getUserMedia = (c) => {
    window.__mic.calls++;
    window.__mic.active = !!(navigator.userActivation && navigator.userActivation.isActive);
    const err = (name) => Promise.reject(new DOMException("stand-in", name));
    if (mode === "denied") return err("NotAllowedError");
    if (mode === "nomic") return err("NotFoundError");
    if (mode === "consent" && !localStorage.getItem("__consent")) { localStorage.setItem("__consent", "1"); setTimeout(() => location.reload(), 300); return err("NotAllowedError"); }
    // The person takes a few seconds to answer claude.ai's question; the page reloads when they say yes.
    if (mode === "consent-slow" && !localStorage.getItem("__consent")) { localStorage.setItem("__consent", "1"); setTimeout(() => location.reload(), 4000); return err("NotAllowedError"); }
    return real(c).then((s) => { window.__mic.streams.push(s); return s; });
  };
  if (mode === "nostore") { const open = indexedDB.open.bind(indexedDB); indexedDB.open = (name, ...a) => { if (/allknowing/.test(name)) throw new DOMException("stand-in", "SecurityError"); return open(name, ...a); }; }
}
async function open(browser, mode, before) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[${mode}] pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/fonts\.g|Failed to load resource|ERR_/.test(m.text())) errors.push(`[${mode}] console: ${m.text()}`); });
  await page.addInitScript(standIn, mode);
  await page.addInitScript({ path: STAND_IN });
  if (before) await page.addInitScript(before);
  return { ctx, page };
}
(async () => {
  const site = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ARGS });
  const H = "data/users/u_test123/home";
  const tools = (page) => {
    const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await page.waitForTimeout(80); } return false; };
    return {
      until,
      dict: () => page.evaluate(() => ({ state: window.__dict.state, starts: window.__dict.starts.length, last: window.__dict.starts[window.__dict.starts.length - 1] })),
      lines: () => page.$$eval("#tx .seg", (els) => els.map((e) => e.textContent)),
      bar: () => page.$eval("#dropBar", (e) => e.textContent).catch(() => ""),
      pill: () => page.$eval("#recPill", (e) => (e.hidden ? "(hidden)" : e.textContent)).catch(() => "(none)"),
      say: async (t) => { await page.evaluate((x) => window.__dict.say(x), t); await page.waitForTimeout(80); },
      drop: async (r) => { await page.evaluate((x) => window.__dict.drop(x), r); await page.waitForTimeout(150); },
      takes: () => page.evaluate(() => new Promise((res) => { const r = indexedDB.open("allknowing-recordings"); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains("takes")) { res([]); return; } const q = db.transaction("takes").objectStore("takes").getAll(); q.onsuccess = () => res(q.result); }; r.onerror = () => res([]); })),
      rows: (id) => page.evaluate((takeId) => new Promise((res) => { const r = indexedDB.open("allknowing-recordings"); r.onsuccess = () => { const q = r.result.transaction("chunks").objectStore("chunks").getAll(IDBKeyRange.bound([takeId, 0], [takeId, Infinity])); q.onsuccess = () => res(q.result.map((x) => ({ seq: x.seq, size: x.data.size }))); }; }), id),
      db: () => page.evaluate(() => Object.fromEntries(window.__store)),
      modalText: () => page.textContent(".modal").catch(() => ""),
    };
  };

  // ================= a device being set up, then a meeting with the recording =================
  {
    const { page } = await open(browser, "consent");
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    expect("Settings says this device isn't set up", /Not set up on this device yet/.test(await page.textContent("#view-home")), "");
    await page.click("text=New meeting");
    await page.waitForTimeout(300);
    await page.fill("#pTitle", "Team call");
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(400);
    expect("before set-up, the question says a missed stretch would be lost and offers the set-up", /keeps the transcript, not the audio/.test(await t.modalText()) && /isn't set up on this device/.test(await t.modalText()) && /know it's listening/.test(await t.modalText()), await t.modalText());
    expect("the Live screen offers the set-up too", /Set up backup recording/.test(await t.pill()), await t.pill());
    await page.click("#setUpFirst");
    await page.waitForTimeout(300);
    expect("the check opens, with listening found", /Check this device/.test(await t.modalText()) && (await page.$eval(".chk-list li:nth-child(1)", (e) => e.className)).includes("ok"));
    await page.click(".modal button:text-is('Allow the microphone')");
    // claude.ai's first yes reloads the page: the check carries on by itself afterwards.
    await page.waitForTimeout(2500);
    expect("after the microphone's reload the check comes back and asks for one more click", /The page reloaded to switch the microphone on/.test(await t.modalText()) && (await page.isVisible(".modal button:text-is('Finish')")), await t.modalText());
    expect("nothing asked for the microphone without a click after the reload", (await page.evaluate(() => window.__mic.calls)) === 0);
    await page.click(".modal button:text-is('Finish')");
    expect("the microphone is allowed", await t.until(async () => (await page.$eval(".chk-list li:nth-child(2)", (e) => e.className)).includes("ok")), await t.modalText());
    expect("…asked for from the click", (await page.evaluate(() => window.__mic.active)) === true);
    await page.click(".modal button:text-is('Test them together')");
    await t.until(async () => (await t.dict()).state === "listening");
    expect("the test starts listening from its click", (await t.dict()).last.active === true, JSON.stringify(await t.dict()));
    await t.say("testing one two three");
    expect("listening and the recorder work together", await t.until(async () => (await page.$eval(".chk-list li:nth-child(3)", (e) => e.className)).includes("ok")), await t.modalText());
    expect("…and says what it heard", /listening heard “testing one two three”/.test(await t.modalText()), await t.modalText());
    // hidden for a few seconds: listening stops, the recorder doesn't
    await page.evaluate(() => window.__setVis("hidden"));
    await t.drop("hidden");
    await page.waitForTimeout(6500);
    await page.evaluate(() => window.__setVis("visible"));
    expect("hidden: the recording carried on and listening stopped, said in those words", await t.until(async () => /hidden for \d+ seconds: the recording carried on, and listening stopped \(this window was hidden\)/.test(await t.modalText())), await t.modalText());
    expect("the check ends by saying the device is set up", /This device is set up/.test(await t.modalText()));
    await page.click(".modal button:text-is('Done')");
    await page.waitForTimeout(400);
    const s0 = await t.db();
    const dev = Object.keys(s0).filter((k) => k.startsWith(`${H}/devices/`)).map((k) => s0[k])[0] || {};
    expect("the result is kept with the notes, so it can be read later", dev.listen === true && dev.mic === true && dev.both === true && dev.hidden === true && dev.hiddenListening === false && dev.hiddenSecs >= 6, JSON.stringify(dev));
    expect("nothing of the check went into the meeting", (await t.lines()).length === 0 && (await t.dict()).state === "idle");
    expect("the microphone is let go after the check", await page.evaluate(() => window.__mic.streams.every((s) => s.getTracks().every((x) => x.readyState === "ended"))));
    expect("the question comes back, now with the recording", /Keep the sound of this meeting on this device for 30 days/.test(await t.modalText()) && (await page.isChecked("#keepSound")) && /know it's being recorded/.test(await t.modalText()) && !/isn't set up/.test(await t.modalText()), await t.modalText());

    // ---- a meeting
    await page.click(".modal button:text-is('Start recording')");
    expect("Start recording starts listening and the recorder, both from the click", await t.until(async () => (await t.dict()).state === "listening" && /Backup recording \d\d:\d\d/.test(await t.pill())) && (await page.evaluate(() => window.__mic.active)) === true, await t.pill());
    await t.say("Good afternoon everyone.");
    await page.waitForTimeout(6000);
    let takes = await t.takes();
    expect("the sound is being saved on this device as it goes", takes.length === 1 && takes[0].chunks >= 1 && takes[0].bytes > 2000 && /webm/.test(takes[0].mime), JSON.stringify(takes));
    const first = takes[0];
    // ---- listening drops; the recording doesn't
    await t.drop("hidden");
    expect("the bar says the backup recording is still running", /Not listening since .*The backup recording is still running\./.test(await t.bar()), await t.bar());
    await page.waitForTimeout(6500);
    await page.click("#tx");
    await t.until(async () => (await t.dict()).state === "listening");
    expect("the line on return says the recording has the gap", (await t.lines()).some((l) => /Nothing was heard in between, but the backup recording on this device has it\./.test(l)), (await t.lines()).join(" | "));
    takes = await t.takes();
    expect("it is one recording, right through the drop", takes.length === 1 && takes[0].id === first.id && takes[0].chunks > first.chunks, JSON.stringify(takes));
    expect("no second microphone was asked for on resume", (await page.evaluate(() => window.__mic.streams.filter((s) => s.active).length)) === 1);
    // ---- play the gap
    await page.click("#tx .seg.event button:text-is('Play it')");
    expect("the missed stretch plays in the page", await t.until(async () => page.evaluate(() => { const a = document.querySelector("#recPlayer"); return !!a && !a.error && Number.isFinite(a.duration) && a.duration > 8 && a.currentTime > 2; }), 12000), await page.evaluate(() => { const a = document.querySelector("#recPlayer"); return a ? `dur ${a.duration} at ${a.currentTime} err ${a.error && a.error.code}` : document.querySelector(".modal")?.textContent; }));
    await page.click(".modal button:text-is('Close')");
    // ---- the user's own Stop stops the recording too; Resume makes a second part
    await page.click("#listenBtn");
    expect("Stop listening stops the recording", await t.until(async () => /Backup ready/.test(await t.pill()) && (await page.evaluate(() => window.__mic.streams.every((s) => !s.active)))), await t.pill());
    await page.click("#listenBtn");
    await t.until(async () => /Backup recording/.test(await t.pill()));
    await page.waitForTimeout(5600);
    // ---- Claude's own Stop: the recording stops with it
    await t.drop("viewer_stopped");
    expect("Claude's own Stop button stops the recording as well", await t.until(async () => /Backup ready/.test(await t.pill())), await t.pill());
    await page.click("#dropResume");
    await t.until(async () => /Backup recording/.test(await t.pill()));
    await page.waitForTimeout(5600);
    // ---- the microphone goes away
    await page.evaluate(() => { const s = window.__mic.streams.filter((x) => x.active).pop(); s.getAudioTracks()[0].dispatchEvent(new Event("ended")); });
    expect("a lost microphone is said, on the pill and in the transcript", await t.until(async () => /Backup stopped\. Click to restart/.test(await t.pill())) && (await t.lines()).some((l) => /Backup recording stopped: the microphone went away/.test(l)), await t.pill());
    expect("listening itself carries on", (await t.dict()).state === "listening");
    await page.click("#recPill");
    expect("a click on the pill starts the recording again", await t.until(async () => /Backup recording/.test(await t.pill())), await t.pill());
    await page.waitForTimeout(5600);
    // ---- minutes: the recording card
    await page.click("button:text-is('End meeting')");
    await t.until(async () => page.isVisible("#recCard"));
    await page.waitForTimeout(1200);
    takes = (await t.takes()).filter((x) => x.chunks > 0);
    expect("ending the meeting stops the recording and lets the microphone go", (await page.evaluate(() => window.__mic.streams.every((s) => !s.active))) && takes.length === 4, `${takes.length} parts`);
    const card = await page.textContent("#recCard");
    expect("the minutes screen lists what this device holds, and says when it goes", /Recording/.test(card) && /Part 1: /.test(card) && /Part 4: /.test(card) && /deleted 30 days after the meeting/.test(card) && /on this device only/.test(card), card);
    await page.click("#recCard button:text-is('Download') >> nth=0");
    await page.waitForTimeout(600);
    const dl = await page.evaluate(() => window.__events.filter((e) => e.kind === "download").pop());
    expect("Download hands over the recording as a .webm file", !!dl && dl.filename === "Team call - recording part 1.webm" && dl.blob === true && dl.len === takes[0].bytes, JSON.stringify(dl));
    const sizes = await t.rows(takes[0].id);
    expect("…made of every piece, in order", sizes.length === takes[0].chunks && sizes.every((r, i) => r.seq === i + 1) && sizes.reduce((n, r) => n + r.size, 0) === takes[0].bytes, JSON.stringify(sizes).slice(0, 200));
    await page.click("#recCard button:text-is('Play') >> nth=0");
    expect("Play plays it on the minutes screen", await t.until(async () => page.evaluate(() => { const a = document.querySelector("#recCard audio"); return !!a && !a.error && a.currentTime > 0.5; }), 10000));
    // ---- delete
    await page.click("#recCard button:text-is('Delete the recording')");
    expect("deleting asks first, and says it can't be undone", /can't be undone/.test(await t.modalText()), await t.modalText());
    await page.click(".modal button:text-is('Delete')");
    expect("then the recording is gone from this device, and the card with it", await t.until(async () => (await t.takes()).length === 0 && !(await page.isVisible("#recCard"))), JSON.stringify(await t.takes()));
    expect("the transcript and minutes stay", (await page.isVisible("#view-after")) && /Summary/.test(await page.textContent("#view-after")));

    // ---- recordings past their time go; "Until I delete them" keeps them; deleting a meeting takes its recording
    const put = (rows) => page.evaluate((list) => new Promise((res) => { const r = indexedDB.open("allknowing-recordings"); r.onsuccess = () => { const tx = r.result.transaction(["takes", "chunks"], "readwrite"); for (const x of list) { tx.objectStore("takes").put(x); tx.objectStore("chunks").put({ takeId: x.id, seq: 1, at: x.endedAt, data: new Blob(["x".repeat(x.bytes)]) }); } tx.oncomplete = () => res(); }; }), rows);
    const s1 = await t.db();
    const mid = Object.keys(s1).filter((k) => k.startsWith(`${H}/index/`)).map((k) => s1[k])[0].id;
    const day = 86400000, now = Date.now();
    await put([{ id: "old", meetingId: "gone", startedAt: now - 40 * day, endedAt: now - 40 * day + 60000, mime: "audio/webm", bytes: 10, chunks: 1 }, { id: "new", meetingId: mid, startedAt: now - 5 * day, endedAt: now - 5 * day + 60000, mime: "audio/webm", bytes: 10, chunks: 1 }]);
    await page.reload();
    await page.waitForTimeout(1500);
    expect("a recording older than 30 days is deleted when the page opens; a newer one stays", (await t.takes()).map((x) => x.id).join() === "new", JSON.stringify(await t.takes()));
    await page.click(".nav button:text-is('Home')");
    await page.waitForTimeout(300);
    expect("Settings counts what this device holds", /This device holds 1 recording/.test(await page.textContent("#recHeld")), await page.textContent("#recHeld"));
    await page.selectOption("#setKeep", "0");
    await put([{ id: "old2", meetingId: "gone", startedAt: now - 400 * day, endedAt: now - 400 * day + 60000, mime: "audio/webm", bytes: 10, chunks: 1 }]);
    await page.waitForTimeout(900);
    await page.reload();
    await page.waitForTimeout(1500);
    expect("with “Until I delete them”, nothing is deleted by itself", (await t.takes()).map((x) => x.id).sort().join() === "new,old2", JSON.stringify(await t.takes()));
    await page.click(".nav button:text-is('Home')");
    await page.waitForTimeout(300);
    await page.click("#view-home [aria-label='Delete Team call']");
    await page.click(".modal button:text-is('Delete')");
    expect("deleting a meeting deletes its recording on this device", await t.until(async () => (await t.takes()).map((x) => x.id).join() === "old2"), JSON.stringify(await t.takes()));
    await page.context().close();
  }

  // ================= the microphone is refused =================
  {
    const { page } = await open(browser, "denied");
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.click("#view-home button:text-is('Set up on this device')");
    await page.click(".modal button:text-is('Allow the microphone')");
    await page.waitForTimeout(6500);
    expect("a try that fails isn't called a refusal: claude.ai may still be asking", /claude\.ai should be asking whether AllKnowing may use the microphone/.test(await t.modalText()) && !(await page.$eval(".chk-list li:nth-child(2)", (e) => e.className)).includes("bad") && (await page.isVisible(".modal button:text-is('I said no')")) && (await page.isVisible(".modal button:text-is(\"I wasn't asked\")")), await t.modalText());
    await page.click(".modal button:text-is('I said no')");
    expect("“I said no” says how to allow it after all", (await page.$eval(".chk-list li:nth-child(2)", (e) => e.className)).includes("bad") && /switched off for AllKnowing\. To allow it, open this page's Permissions menu/.test(await t.modalText()) && /can't keep a backup recording/.test(await t.modalText()), await t.modalText());
    await page.click(".modal button:text-is('Done')");
    await page.click("#view-home button:text-is('Set up on this device')");
    await page.click(".modal button:text-is('Allow the microphone')");
    await page.click(".modal button:text-is(\"I wasn't asked\")");
    expect("“I wasn't asked” says where the microphone is and isn't given", /this window isn't given a microphone, or the browser is blocking it/.test(await t.modalText()) && /claude\.ai in Chrome does/.test(await t.modalText()), await t.modalText());
    await page.click(".modal button:text-is('Done')");
    await page.click("text=New meeting");
    await page.fill("#pTitle", "No mic");
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(400);
    const asked = await page.evaluate(() => window.__mic.calls);
    await page.click(".modal button:text-is('Start recording')");
    await t.until(async () => (await t.dict()).state === "listening");
    await t.say("Still listening without the recording.");
    const calls = await page.evaluate(() => window.__mic.calls);
    expect("without the microphone, listening works as before and nothing asks again", (await t.lines()).some((l) => l.includes("Still listening")) && calls === asked && /Set up backup recording/.test(await t.pill()), `${asked} -> ${calls} | ${await t.pill()}`);
    await page.context().close();
  }

  // ================= the answer to claude.ai's question takes a while, and the check is closed meanwhile =================
  {
    const { page } = await open(browser, "consent-slow");
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.click("#view-home button:text-is('Set up on this device')");
    await page.click(".modal button:text-is('Allow the microphone')");
    await page.waitForTimeout(600);
    expect("while claude.ai's question is open the check waits, with no verdict", /claude\.ai should be asking/.test(await t.modalText()));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(5200);
    expect("closed meanwhile, then allowed: after the reload the check still comes back", /The page reloaded to switch the microphone on/.test(await t.modalText()) && (await page.isVisible(".modal button:text-is('Finish')")), await t.modalText());
    await page.click(".modal button:text-is('Finish')");
    expect("…and finishes", await t.until(async () => (await page.$eval(".chk-list li:nth-child(2)", (e) => e.className)).includes("ok")), await t.modalText());
    await page.keyboard.press("Escape");
    await page.context().close();
  }

  // ================= a device that was set up, whose storage then fails =================
  {
    const { page } = await open(browser, "nostore", () => { try { localStorage.setItem("allknowing:mic", "ok"); } catch { /* none */ } });
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.click("text=New meeting");
    await page.fill("#pTitle", "No storage");
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(400);
    await page.click(".modal button:text-is('Start recording')");
    await t.until(async () => (await t.dict()).state === "listening");
    await t.say("Listening carries on.");
    expect("storage that can't be opened: listening carries on, and the pill says there's no backup", await t.until(async () => /Backup stopped|No backup/.test(await t.pill())) && (await t.lines()).some((l) => l.includes("Listening carries on")), await t.pill());
    expect("…and the microphone isn't left open", await page.evaluate(() => window.__mic.streams.every((s) => !s.active)));
    await page.click("button:text-is('End meeting')");
    await page.waitForTimeout(1500);
    expect("the minutes still come, with no recording card", (await page.isVisible("#view-after")) && !(await page.isVisible("#recCard")));
    await page.context().close();
  }

  // ================= the recording switched off in Settings =================
  {
    const { page } = await open(browser, "ok", () => { try { localStorage.setItem("allknowing:mic", "ok"); } catch { /* none */ } });
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.uncheck("#setBackup");
    await page.click("text=New meeting");
    await page.fill("#pTitle", "Words only");
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(400);
    expect("switched off: the question says it keeps the transcript, not the audio", /keeps the transcript, not the audio/.test(await t.modalText()) && !/set up/.test(await t.modalText()), await t.modalText());
    await page.click(".modal button:text-is('Start recording')");
    await t.until(async () => (await t.dict()).state === "listening");
    await page.waitForTimeout(600);
    expect("…and nothing is recorded", (await page.evaluate(() => window.__mic.calls)) === 0 && (await t.pill()) === "(hidden)" && (await t.takes()).length === 0, await t.pill());
    await page.context().close();
  }

  // ================= one meeting without the sound =================
  {
    const { page } = await open(browser, "ok", () => { try { localStorage.setItem("allknowing:mic", "ok"); } catch { /* none */ } });
    const t = tools(page);
    await page.goto(site.url);
    await page.waitForTimeout(900);
    await page.click("text=New meeting");
    await page.fill("#pTitle", "Sensitive one");
    await page.click(".nav button:text-is('Live')");
    await page.waitForTimeout(400);
    await page.uncheck("#keepSound");
    await page.click(".modal button:text-is('Start recording')");
    await t.until(async () => (await t.dict()).state === "listening");
    await t.say("Words only for this one.");
    await t.drop("hidden");
    await page.waitForTimeout(4200);
    await page.click("#tx");
    await t.until(async () => (await t.dict()).state === "listening");
    await page.waitForTimeout(8500);
    const s = await t.db();
    const doc = Object.keys(s).filter((k) => k.startsWith(`${H}/meetings/`) && !k.includes("/parts/")).map((k) => s[k])[0] || {};
    expect("unticking the box keeps the sound out of that meeting, on resume too", (await page.evaluate(() => window.__mic.calls)) === 0 && (await t.pill()) === "(hidden)" && (await t.takes()).length === 0 && doc.noAudio === true && (await t.lines()).some((l) => /Nothing was heard in between\.$|Nothing was heard in between\. —/.test(l)), `${await t.pill()} | ${JSON.stringify(doc).slice(0, 200)} | ${(await t.lines()).join(" / ")}`);
    await page.context().close();
  }

  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "ERRORS: none");
  console.log(failed ? `${failed} FAILED` : "ALL PASS");
  await browser.close();
  site.close();
  process.exit(failed || errors.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
