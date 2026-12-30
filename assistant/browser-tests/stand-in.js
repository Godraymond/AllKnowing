// A stand-in for claude.ai's artifact runtime, for the browser tests in this folder only. It gives the
// page window.claude.use() with a store (kept across a reload), Claude's answers as fixed replies,
// listening that only starts from a real click or key press and is driven by the test through
// window.__dict, the Outlook calendar (window.__cal) and downloads.
window.__events = [];
(() => {
  const store = new Map();
  const listeners = [];
  const nseg = (p) => p.split("/").length;
  const parentOf = (p) => p.split("/").slice(0, -1).join("/");
  const freeze = (o) => Object.freeze(JSON.parse(JSON.stringify(o)));
  function snapDoc(path) {
    const d = store.get(path);
    return { id: path.split("/").pop(), exists: !!d, data: () => (d ? freeze(d) : undefined), metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function queryDocs(col, q) {
    let docs = [...store.keys()].filter((p) => parentOf(p) === col).map(snapDoc);
    if (q.orderBy) docs.sort((a, b) => { const av = a.data()[q.orderBy.field], bv = b.data()[q.orderBy.field]; return (av > bv ? 1 : av < bv ? -1 : 0) * (q.orderBy.dir === "desc" ? -1 : 1); });
    else docs.sort((a, b) => (a.id < b.id ? -1 : 1));
    if (q.limit) docs = docs.slice(0, q.limit);
    return docs;
  }
  function fire(l) {
    if (l.kind === "doc") l.next(snapDoc(l.path));
    else { const docs = queryDocs(l.path, l.q); l.next({ docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }); }
  }
  const notify = () => listeners.forEach(fire);
  function docRef(path) {
    if (nseg(path) % 2) throw new TypeError("doc path needs an even number of segments: " + path);
    return {
      id: path.split("/").pop(), path,
      get: async () => snapDoc(path),
      set: async (data) => { if (JSON.stringify(data).length > 262144) throw { code: "invalid_argument", message: "too big" }; store.set(path, JSON.parse(JSON.stringify(data))); setTimeout(notify, 0); },
      update: async (data) => { if (!store.has(path)) throw { code: "invalid_argument" }; store.set(path, { ...store.get(path), ...data }); setTimeout(notify, 0); },
      delete: async () => { store.delete(path); setTimeout(notify, 0); },
      onSnapshot: (next) => { const l = { kind: "doc", path, next }; listeners.push(l); setTimeout(() => fire(l), 5); return () => null; },
      collection: (sub) => colRef(path + "/" + sub),
    };
  }
  function query(path, q) {
    return {
      where: () => query(path, q),
      orderBy: (field, dir = "asc") => query(path, { ...q, orderBy: { field, dir } }),
      limit: (n) => query(path, { ...q, limit: n }),
      get: async () => { const docs = queryDocs(path, q); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false } }; },
      onSnapshot: (next) => { const l = { kind: "col", path, q, next }; listeners.push(l); setTimeout(() => fire(l), 5); return () => null; },
    };
  }
  function colRef(path) {
    if (nseg(path) % 2 === 0) throw new TypeError("collection path needs an odd number of segments: " + path);
    return Object.assign(query(path, {}), { path, doc: (id) => docRef(path + "/" + (id || Math.random().toString(36).slice(2))) });
  }
  // Kept across a reload of the page, as claude.ai's own store is.
  try { for (const [k, v] of JSON.parse(localStorage.getItem("__mockdb") || "[]")) store.set(k, v); } catch { /* empty */ }
  const keep = () => { try { localStorage.setItem("__mockdb", JSON.stringify([...store])); } catch { /* full */ } };
  for (const name of ["set", "delete"]) { const real = store[name].bind(store); store[name] = (...a) => { const r = real(...a); keep(); return r; }; }
  window.__store = store;
  const db = { doc: docRef, collection: colRef };
  const user = { id: async () => "u_test123", me: async () => ({ id: "u_test123", name: "Alex Morgan", email: null, isOwner: true, canEdit: true }), isOwner: async () => true, canEdit: async () => true, can: async () => true };

  const visual = (t) => ({ title: t, conclusions: ["Pilot covers **3 sites**, starting in March", "Price holds at **$5.2** for now"], cards: [{ title: "Agreed", subtitle: "Pilot scope", bullets: ["**3 sites**", "Starts in **March**"] }, { title: "Open", subtitle: "Pricing", bullets: ["They proposed **$3-5**", "Our cost is **$5.2**"] }, { title: "Next", subtitle: "Before Friday", bullets: ["Send the **cost breakdown**", "Book the follow-up call"] }] });
  const R = {
    MEETING_PLAN: { title: "Pricing call", objective: "Hold the price at $5.2 and agree the pilot scope.", success: "Pilot signed at $5.2 or better", agenda: [{ item: "Recap pilot", minutes: 10, aim: "Agree scope" }, { item: "Pricing", minutes: 20, aim: "Hold $5.2" }], key_messages: ["Only team that can unlock **the new readers**"], questions_to_ask: ["What volume do you expect in year one?"], their_questions: [{ q: "Why not $3-5?", a: "Because cost alone is **$5.2**." }], numbers: ["Cost **$5.2-6.2**"], risks: ["They anchor at $3"], red_lines: ["No price below $5"], opening: "Thanks for making time. I'd like to agree the pilot scope first, then talk pricing.", people: [{ name: "Kim", angle: "Holds the input data" }] },
    LIVE_MEETING: { title: "Pricing call with Northwind", stage: "Pricing push-back", situation: "They opened at $3-5. You're holding at $5.2 and steering toward the pilot.", discussed: [{ topic: "Pilot scope", points: ["Three sites", "Starts in March"] }, { topic: "Pricing", points: ["They proposed **$3-5**", "Our cost is **$5.2**"] }], decisions: ["Pilot covers 3 sites"], open_questions: ["Who signs off the budget?"], actions: [{ task: "Send cost breakdown", owner: "Alex", due: "Friday" }], visual: visual("Pricing call"), say_next: [{ label: "Anchor on value", line: "Before we talk numbers, let's agree what a successful pilot looks like.", why: "Moves away from their anchor" }, { label: "Ask budget owner", line: "Who signs off the budget on your side?", why: "Find the decision maker" }], watch_out: ["Don't agree to $4 today"] },
    MINUTES: { title: "Pricing call with Northwind", summary: "We agreed the pilot scope and held pricing for now.", key_points: ["Pilot covers **3 sites**"], decisions: ["Pilot starts in March"], actions: [{ task: "Send cost breakdown to Kim", owner: "Alex", due: "2026-11-20", priority: "high" }, { task: "Book follow-up call", owner: "Kim", due: "", priority: "normal" }], open_questions: ["Budget owner?"], follow_up_email: { subject: "Pilot scope and next steps", body: "Hi all,\n\nThanks for today. We agreed the pilot covers three sites.\n\nNext steps: I'll send the cost breakdown by Friday." }, visual: visual("Pricing call"), zh_hant: { summary: "我們確定了試點範圍。", key_points: ["試點覆蓋三個站點"], decisions: ["三月開始"], actions: [{ task: "發送成本明細", owner: "Alex", due: "2026-11-20" }] } },
  };
  async function sample(_input, opts = {}) {
    window.__events.push({ kind: "sample", tier: opts.modelTier });
    const text = "**Say this:** Let's agree the pilot scope first, then pricing.\n\n**Or:**\n- Ask what volume they expect\n- Offer an annual plan\n\n**Ask:** Who signs off the budget?";
    if (opts.onText) { setTimeout(() => opts.onText({ text: text.slice(0, 12), delta: text.slice(0, 12) }), 20); await new Promise((r) => setTimeout(r, 60)); opts.onText({ text, delta: text.slice(12) }); }
    return { text, truncated: false, modelTierApplied: opts.modelTier || "default" };
  }
  sample.json = async (input, opts = {}) => {
    const p = String(input);
    window.__prompts = window.__prompts || [];
    window.__prompts.push(p);
    window.__events.push({ kind: "json", tier: opts.modelTier, bytes: new TextEncoder().encode(p).length, images: opts.images ? opts.images.length : 0 });
    await new Promise((r) => setTimeout(r, window.__jsonDelay || 50));
    if (window.__jsonFail) throw { code: window.__jsonFail, message: "stand-in failure" };
    if (p.includes("Turn this meeting into minutes")) return { ...R.MINUTES, ...(window.__minutesMore || {}) };
    if (window.__projectPick && /which project/i.test(p)) return window.__projectPick;
    if (p.includes("You are preparing")) return R.MEETING_PLAN;
    if (p.includes("real-time meeting assistant")) return R.LIVE_MEETING;
    if (p.includes("Turn this meeting into minutes")) return R.MINUTES;
    return {};
  };
  sample.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 5, maxInputBytes: 20000000, mediaTypes: ["image/png", "image/jpeg"] } });

  const dh = { partial: [], final: [], state: [] };
  // Dictation as the types describe it: start() only from a click or key press, state changes with a
  // reason on the way back to idle, start() while finishing waits. The test drives it through __dict.
  const D = { state: "idle", starts: [], rejected: [], finishing: null, needGesture: true, failStart: "", startMs: 40 };
  window.__dict = D;
  const setState = (s, reason) => { D.state = s; dh.state.forEach((f) => f(reason ? { state: s, reason } : { state: s })); };
  D.drop = (reason) => { if (D.state !== "idle") setState("idle", reason); };
  D.say = (text) => { if (D.state !== "listening") return false; dh.partial.forEach((f) => f({ text: text.slice(0, 4) })); dh.final.forEach((f) => f({ text })); dh.partial.forEach((f) => f({ text: "" })); return true; };
  const dictation = {
    start: (opts) => {
      const active = !!(navigator.userActivation && navigator.userActivation.isActive);
      D.starts.push({ active, lang: opts && opts.language, from: D.state, at: Date.now() });
      window.__events.push({ kind: "dict.start", lang: opts && opts.language, active });
      if (D.needGesture && !active) { D.rejected.push("no_gesture"); return Promise.reject({ code: "no_gesture", message: "start() needs a click" }); }
      if (D.state === "listening") return Promise.resolve();
      const begin = () => new Promise((res, rej) => {
        setState("starting");
        setTimeout(() => {
          if (D.state !== "starting") { rej({ code: "stopped", message: "stopped before it was listening" }); return; }
          if (D.failStart) { const code = D.failStart; D.rejected.push(code); setState("idle", code); rej({ code, message: code }); return; }
          setState("listening");
          res();
          (window.__dictScript || []).forEach((t, i) => setTimeout(() => {
            dh.partial.forEach((f) => f({ text: t.slice(0, 4) }));
            setTimeout(() => { dh.final.forEach((f) => f({ text: (i ? " " : "") + t })); dh.partial.forEach((f) => f({ text: "" })); }, 15);
          }, 40 + i * 50));
        }, D.startMs);
      });
      return D.finishing ? D.finishing.then(begin) : begin();
    },
    stop: () => {
      if (D.state === "idle") return Promise.resolve();
      setState("finishing");
      D.finishing = new Promise((r) => setTimeout(() => { setState("idle", "stopped"); D.finishing = null; r(); }, 20));
      return D.finishing;
    },
    active: () => D.state !== "idle",
    onPartial: (f) => { dh.partial.push(f); return () => null; },
    onFinal: (f) => { dh.final.push(f); return () => null; },
    onState: (f) => { dh.state.push(f); return () => null; },
  };
  const mcp = {
    // A watch as the types describe it: it answers once, again at each refetchInterval (30 s at the
    // least), hands failures to the handler, and never asks the viewer anything.
    watchTool: (server, tool, input, handler, opts = {}) => {
      window.__events.push({ kind: "mcp.watch", tool, input, every: opts.refetchInterval });
      let on = true;
      const run = async () => {
        if (!on) return;
        window.__watchRuns = (window.__watchRuns || 0) + 1;
        try { const result = await mcp.callTool(server, tool, input, { watch: true }); if (on) handler({ type: "data", result }); }
        catch (error) { if (on) handler({ type: "error", error }); }
      };
      setTimeout(run, 5);
      const id = opts.refetchInterval ? setInterval(run, Math.max(30000, opts.refetchInterval)) : null;
      return () => { on = false; clearInterval(id); };
    },
    callTool: async (server, tool, input, opts) => {
      if (!(opts && opts.watch)) window.__events.push({ kind: "mcp", tool, input, active: !!(navigator.userActivation && navigator.userActivation.isActive) });
      if (server !== "Microsoft 365") throw { code: "server_not_connected" };
      if (tool === "outlook_calendar_search" && window.__calFail) throw { code: window.__calFail, message: "stand-in failure" };
      if (tool === "outlook_calendar_search" && window.__cal) return { content: window.__cal.map((e) => ({ type: "text", text: JSON.stringify(e) })).concat([{ type: "text", text: JSON.stringify({ offset: window.__cal.length, totalResultCount: window.__cal.length }) }]) };
      if (tool === "outlook_calendar_search") return { content: [{ type: "text", text: JSON.stringify({ subject: "Pricing call with Northwind", start: { dateTime: "2026-11-16T01:30:00.0000000", timeZone: "UTC" }, end: { dateTime: "2026-11-16T02:30:00.0000000", timeZone: "UTC" }, namedAttendees: null, attendees: [{ name: "Kim Lee", email: "kim@example.com" }], location: "Teams", isCancelled: false }) }, { type: "text", text: JSON.stringify({ moreResults: false }) }], payload: { subject: "Pricing call with Northwind" } };
      if (tool === "outlook_create_event") return { content: [], payload: { id: "evt1", webLink: "https://outlook.office365.com/owa/?itemid=evt1" } };
      if (tool === "outlook_create_draft") return { content: [], payload: { id: "msg1", webLink: "https://outlook.office365.com/owa/?itemid=msg1" } };
      throw { code: "not_in_manifest" };
    },
  };
  const downloads = { save: async ({ filename, data }) => { window.__events.push({ kind: "download", filename, len: data instanceof Blob ? data.size : String(data).length, blob: data instanceof Blob, type: data instanceof Blob ? data.type : "" }); return { status: "saved" }; } };
  const caps = { db, user, sample, dictation, mcp, downloads };
  window.claude = { use: async (name) => { await new Promise((r) => setTimeout(r, 10)); if (name === "dictation" && window.__noDict) return null; if (name === "db" && window.__noDb) return null; if (name === "mcp" && window.__noMcp) return null; return caps[name] || null; } };
})();
