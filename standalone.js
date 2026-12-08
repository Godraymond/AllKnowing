/* AllKnowing as a web app, outside claude.ai.

   Inside claude.ai the page gets `window.claude` from the artifact runtime: Claude, dictation, storage,
   Outlook. Anywhere else this file stands in for the parts the page uses, on the user's own accounts:

   - sample      Claude: through Claude Code on the user's own Mac, signed in with their Claude plan
                 (relay/relay.cjs, reached over Tailscale), or through the Anthropic API with their own key
   - dictation   the microphone, streamed to a speech-to-text service that also says which voice spoke
                 (Soniox real-time API). That is what the claude.ai listener can't give: it hands the page
                 words only.
   - downloads   a file handed to the share sheet (iPhone) or saved by the browser

   There is no `db` or `mcp` here, so the page keeps meetings in this browser and hides the Outlook buttons.
   Keys are kept in this browser's storage on this device and sent only to the service they belong to.

   Served by the Mac mini (hub/hub.cjs, which marks the page with <meta name="allknowing-hub">), it works
   differently: the meetings live on the Mac mini (`db`, shared by every device that has the pairing code),
   and the keys stay there too. Claude is asked through the Mac mini, and listening gets a one-use key
   from it for each connection. It also takes recordings there (`transcribe`): the Mac mini has its own models or Soniox
   turn the file into text.
   The build (assistant/build-web.cjs) adds this file to the page; the artifact never loads it. */
(() => {
	if (window.claude) return;

	const VERSION = "2026-12-08.b10464c";
	const STORE = "allknowing:keys:v1";
	const HUB = !!document.querySelector('meta[name="allknowing-hub"]');
	const HUB_STORE = "allknowing:hub:v1";
	const CLAUDE_API = "https://api.anthropic.com/v1";
	const SPEECH_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
	const RATE = 16000;
	const WHERE = HUB
		? "in the “Mac mini” box on the Home screen"
		: "under “This device” on the Home screen";
	const DEFAULTS = {
		claudeVia: "",
		macLink: "",
		claudeKey: "",
		speechKey: "",
		quick: "claude-haiku-5-5",
		thorough: "claude-sonnet-5-5",
		speechModel: "stt-rt-v6",
		// Which devices listen with Soniox (paid): "phones" (iPhone, iPad, Android), "all" or "never".
		// The others use the browser's own speech recognition, which is free.
		soniox: "phones",
	};
	const MODELS = [
		["claude-haiku-5-5", "Claude Haiku 5.5 (fastest, cheapest)"],
		["claude-sonnet-5-5", "Claude Sonnet 5.5"],
		["claude-opus-5-5", "Claude Opus 5.5 (best, dearest)"],
	];

	/* ---------- small helpers ---------- */
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const fail = (code, userMessage, extra) =>
		Object.assign(new Error(userMessage || code), { code, userMessage }, extra);
	function el(tag, props, ...kids) {
		const node = document.createElement(tag);
		for (const [k, v] of Object.entries(props || {})) {
			if (v == null || v === false) continue;
			if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
			else if (k === "class") node.className = v;
			else node.setAttribute(k, v === true ? "" : String(v));
		}
		for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
		return node;
	}
	const isIOS = () =>
		/iPad|iPhone|iPod/.test(navigator.userAgent) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
	const isPhone = () => isIOS() || /Android/i.test(navigator.userAgent);
	const isInstalled = () =>
		window.navigator.standalone === true ||
		(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);

	/* ---------- keys and choices, kept on this device ---------- */
	const cfg = { ...DEFAULTS };
	try {
		Object.assign(cfg, JSON.parse(localStorage.getItem(STORE) || "{}"));
	} catch {
		/* first run, or storage is off */
	}
	for (const k of Object.keys(DEFAULTS))
		if (typeof cfg[k] !== "string" || (!cfg[k] && DEFAULTS[k])) cfg[k] = DEFAULTS[k];
	// Where Claude runs: "mac" (the relay on the user's Mac, their Claude plan) or "key" (an API key).
	if (cfg.claudeVia !== "mac" && cfg.claudeVia !== "key")
		cfg.claudeVia = cfg.claudeKey ? "key" : "mac";
	const viaMac = () => cfg.claudeVia === "mac";
	// The Mac link the installer prints: https://<mac>.<tailnet>.ts.net:8443/#<pairing code>
	function macTarget() {
		const raw = String(cfg.macLink || "").trim();
		const url = raw.match(/https?:\/\/[^\s/#?]+/i);
		const code = raw.match(/#\s*([A-Za-z0-9][A-Za-z0-9 -]{10,}?)\s*$/);
		return url && code ? { base: url[0], code: code[1] } : null;
	}
	const claudeReady = () =>
		HUB
			? hub.state !== "ok" || hub.status.claude
			: viaMac()
				? !!macTarget()
				: !!cfg.claudeKey.trim();
	function saveCfg() {
		try {
			localStorage.setItem(STORE, JSON.stringify(cfg));
		} catch {
			/* private mode: the keys last until the page closes */
		}
		tell(missing());
	}
	// What the page should say at the top while something is missing.
	function missing() {
		if (HUB) return hubMissing();
		const needKey = listener() === "soniox" && !cfg.speechKey;
		if (!claudeReady() && needKey)
			return "To get going, open the “This device” box on the Home screen: connect Claude and add your speech key.";
		if (needKey)
			return "Add a speech key in the “This device” box on the Home screen to switch on listening.";
		if (!claudeReady())
			return viaMac()
				? "Paste the Mac link in the “This device” box on the Home screen to switch on summaries and “what to say”."
				: "Add a Claude API key in the “This device” box on the Home screen to switch on summaries and “what to say”.";
		return "";
	}
	let lastTold = null;
	function tell(text) {
		if (text === lastTold) return;
		lastTold = text;
		window.dispatchEvent(new CustomEvent("allknowing:notice", { detail: text }));
	}

	/* ---------- the Mac mini: pairing, its status, and the notes it keeps ---------- */
	const hub = { code: "", state: "", status: null, app: "", told: false };
	try {
		hub.code = String(JSON.parse(localStorage.getItem(HUB_STORE) || "{}").code || "");
	} catch {
		/* first run, or storage is off */
	}
	function saveHub() {
		try {
			localStorage.setItem(HUB_STORE, JSON.stringify({ code: hub.code }));
		} catch {
			/* private mode: the code lasts until the page closes */
		}
	}
	// A pairing link (…/#pair=XXXX-XXXX-XXXX) connects this device in one tap.
	if (HUB) {
		const m = location.hash.match(/(?:^#|&)pair=([A-Za-z0-9-]{8,40})/);
		if (m) {
			hub.code = m[1];
			saveHub();
			try {
				history.replaceState(null, "", location.pathname + location.search);
			} catch {
				/* leave the address as it is */
			}
		}
	}
	function hubMissing() {
		if (hub.state === "unpaired")
			return "Connect this device to your Mac mini: enter its code in the “Mac mini” box on the Home screen.";
		if (hub.state === "locked")
			return "Too many wrong codes were tried from here. Wait 10 minutes, then enter the Mac mini's code again.";
		if (hub.state === "down")
			return "Can't reach your Mac mini. Check it's on, and that this device is on the home Wi-Fi or connected to Tailscale.";
		if (hub.state !== "ok") return "";
		const st = hub.status;
		const needKey = listener() === "soniox" && !st.speech;
		const plan = st.claudeVia === "plan";
		if (!st.claude && needKey)
			return plan
				? "Two things to finish in the “Mac mini” box on the Home screen: Claude Code on the Mac mini, and the speech key for listening on this device."
				: "Add your Claude and speech keys in the “Mac mini” box on the Home screen. It's once, for all your devices.";
		if (needKey)
			return "Add a speech key in the “Mac mini” box on the Home screen to switch on listening on this device.";
		if (!st.claude)
			return plan
				? "Claude Code on your Mac mini isn't ready yet, so summaries and “what to say” are off. The “Mac mini” box on the Home screen says what to do."
				: "Add a Claude API key in the “Mac mini” box on the Home screen to switch on summaries and “what to say”.";
		return "";
	}
	const hubHeaders = (extra) => ({ ...extra, ...(hub.code ? { "x-api-key": hub.code } : {}) });
	async function hubFetch(url, opts = {}) {
		let res;
		try {
			res = await fetch(url, {
				...opts,
				headers: hubHeaders(opts.headers),
				cache: "no-store",
			});
		} catch (e) {
			if (e && e.name === "AbortError") throw e;
			throw fail(
				"unavailable",
				"Can't reach your Mac mini. Check it's on, and that this device is on the home Wi-Fi or connected to Tailscale.",
			);
		}
		if (res.status === 401) {
			if (hub.state !== "unpaired") {
				hub.state = "unpaired";
				tell(missing());
			}
			throw fail("unauthenticated", "This device isn't connected to your Mac mini yet.");
		}
		if (res.status === 429)
			throw fail("rate_limited", "Too many wrong codes. Wait 10 minutes, then try again.");
		return res;
	}
	async function hubOk(url, opts) {
		const res = await hubFetch(url, opts);
		if (res.ok) return res;
		let said = "";
		try {
			said = String((await res.json()).error.message || "");
		} catch {
			/* no body */
		}
		throw fail(
			res.status === 413 ? "too_big" : res.status >= 500 ? "unavailable" : "invalid_argument",
			said || `Your Mac mini said no (${res.status}).`,
		);
	}
	async function refreshStatus() {
		if (!hub.code) hub.state = "unpaired";
		else {
			try {
				const res = await fetch("/api/status", {
					headers: hubHeaders(),
					cache: "no-store",
				});
				if (res.status === 401) hub.state = "unpaired";
				else if (res.status === 429) hub.state = "locked";
				else if (res.ok) {
					hub.status = await res.json();
					hub.state = "ok";
					if (!hub.app) hub.app = hub.status.app || "";
				} else hub.state = "down";
			} catch {
				hub.state = "down";
			}
		}
		tell(missing());
		redrawCard();
	}
	let hubInit = null;
	function hubStart() {
		if (!hubInit)
			hubInit = (async () => {
				// This Mac's own browser (http://localhost) is let in without the code.
				if (!hub.code) {
					try {
						const res = await fetch("/api/pair/local", { cache: "no-store" });
						if (res.ok) {
							const j = await res.json();
							if (j.code) {
								hub.code = j.code;
								saveHub();
							}
						}
					} catch {
						/* not this Mac */
					}
				}
				await refreshStatus();
			})();
		return hubInit;
	}

	// The notes, kept on the Mac mini: documents and collections, as the page uses them inside claude.ai.
	const enc = encodeURIComponent;
	const docSnap = (id, j) => ({
		id,
		exists: !!j.exists,
		data: () => (j.exists ? j.data : undefined),
		metadata: { fromCache: false, hasPendingWrites: false },
	});
	const colSnap = (list) => {
		const docs = list.map((d) => docSnap(d.id, { exists: true, data: d.data }));
		return {
			docs,
			size: docs.length,
			empty: !docs.length,
			metadata: { fromCache: false, hasPendingWrites: false },
		};
	};
	function docRef(p) {
		const url = `/api/db/doc?p=${enc(p)}`;
		return {
			id: p.split("/").pop(),
			path: p,
			get: async () => docSnap(p.split("/").pop(), await (await hubOk(url)).json()),
			set: async (data) => {
				await hubOk(url, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ data }),
				});
			},
			delete: async () => {
				await hubOk(url, { method: "DELETE" });
			},
			collection: (name) => colRef(`${p}/${name}`),
		};
	}
	async function fetchCol(p, q) {
		const qs = [`p=${enc(p)}`];
		if (q.order) qs.push(`order=${enc(q.order)}`, `dir=${q.dir === "desc" ? "desc" : "asc"}`);
		if (q.limit) qs.push(`limit=${Number(q.limit) || 0}`);
		return (await (await hubOk(`/api/db/col?${qs.join("&")}`)).json()).docs || [];
	}
	function query(p, q) {
		return {
			orderBy: (field, dir = "asc") => query(p, { ...q, order: field, dir }),
			limit: (n) => query(p, { ...q, limit: n }),
			get: async () => colSnap(await fetchCol(p, q)),
			onSnapshot: (next, onError) => subscribe(p, q, next, onError),
		};
	}
	const colRef = (p) =>
		Object.assign(query(p, {}), { path: p, doc: (id) => docRef(`${p}/${id}`) });
	const hubDb = { doc: docRef, collection: colRef };
	const hubUser = { id: async () => "owner", me: async () => null };

	// Open lists follow changes made on any device: the Mac mini says what changed, and the list is read again.
	const subs = new Set();
	function subscribe(p, q, next, onError) {
		const sub = { p, q, next, onError, busy: false, again: false, timer: null };
		subs.add(sub);
		refreshSub(sub);
		watch();
		return () => subs.delete(sub);
	}
	async function refreshSub(sub) {
		if (sub.busy) {
			sub.again = true;
			return;
		}
		sub.busy = true;
		try {
			const snap = colSnap(await fetchCol(sub.p, sub.q));
			if (subs.has(sub)) sub.next(snap);
		} catch (e) {
			if (sub.onError && subs.has(sub)) sub.onError(e);
		} finally {
			sub.busy = false;
			if (sub.again) {
				sub.again = false;
				refreshSub(sub);
			}
		}
	}
	function soon(sub) {
		clearTimeout(sub.timer);
		sub.timer = setTimeout(() => refreshSub(sub), 120);
	}
	function onHubEvent(ev) {
		if (ev.p) {
			const parent = String(ev.p).split("/").slice(0, -1).join("/");
			for (const sub of subs) if (sub.p === parent) soon(sub);
		}
		if (ev.app) {
			if (!hub.app) hub.app = ev.app;
			else if (ev.app !== hub.app && !hub.told) {
				hub.told = true;
				window.dispatchEvent(
					new CustomEvent("allknowing:notice", {
						detail: "AllKnowing was updated on your Mac mini. Reload this page when you're free to get the new version.",
					}),
				);
			}
		}
	}
	let watching = false;
	async function watch() {
		if (watching || !HUB) return;
		watching = true;
		let wait = 1000;
		while (subs.size) {
			try {
				const res = await hubFetch("/api/db/watch", {
					headers: { accept: "text/event-stream" },
				});
				if (!res.ok || !res.body) throw new Error(`watch ${res.status}`);
				wait = 1000;
				for (const sub of subs) soon(sub); // catch up on anything missed while the connection was down
				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buf = "";
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					buf += decoder.decode(value, { stream: true });
					let end = buf.indexOf("\n\n");
					while (end >= 0) {
						for (const line of buf.slice(0, end).split("\n")) {
							if (!line.startsWith("data:")) continue;
							try {
								onHubEvent(JSON.parse(line.slice(5)));
							} catch {
								/* not an event */
							}
						}
						buf = buf.slice(end + 2);
						end = buf.indexOf("\n\n");
					}
				}
			} catch (e) {
				if (e && e.code === "unauthenticated") break;
			}
			await sleep(wait);
			wait = Math.min(wait * 2, 30000);
		}
		watching = false;
	}
	// A phone that was put away misses changes: read the lists again when it comes back.
	document.addEventListener("visibilitychange", () => {
		if (!HUB || document.visibilityState !== "visible") return;
		for (const sub of subs) soon(sub);
		watch();
		refreshStatus();
	});
	// A one-use key for the speech service, made by the Mac mini with the key it keeps.
	async function hubSpeechKey() {
		const res = await hubFetch("/api/speech-key", { method: "POST" });
		const j = await res.json().catch(() => ({}));
		if (!res.ok || !j.api_key)
			throw fail(
				"upstream_error",
				(j.error && j.error.message) ||
					`Your Mac mini couldn't get a speech key (${res.status}).`,
			);
		return j.api_key;
	}

	/* ---------- recordings: the Mac mini turns them into text ----------
	   A recording goes to the Mac mini a few megabytes at a time, so a phone on a patchy connection carries
	   on from where it got to. From there the Mac mini does the rest by itself, and the page asks how it's
	   going, then takes the text. The Mac mini has two ways: its own free speech models, which check each
	   other and keep the audio at home ("local"), and Soniox with the key it keeps, which is quicker and
	   costs a little ("soniox"). */
	const txUrl = (id, rest = "") => `/api/transcribe/${enc(id)}${rest}`;
	// Says which open page took a transcript to save, so the same page can take it again if it has to.
	const THIS_PAGE = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
	// The languages to expect, as for listening: Chinese meetings drop English words in all the time.
	function speechHints(language) {
		const lang = String(language || "").toLowerCase();
		if (!lang) return [];
		return lang.startsWith("zh") ? ["zh", "en"] : [lang.slice(0, 2)];
	}
	const stoppedByUser = () => {
		const e = new Error("Stopped.");
		e.name = "AbortError";
		return e;
	};
	const transcribe = {
		// Why a recording can't be sent right now, in words for the user ("" when it can).
		get unavailable() {
			if (hub.state !== "ok" || !hub.status)
				return hubMissing() || "Checking with your Mac mini…";
			if ((Number(hub.status.api) || 1) < 2)
				return "Your Mac mini needs the latest version of AllKnowing before it can turn recordings into text. Get it in the “Mac mini” box on the Home screen.";
			const w = transcribe.ways;
			if (w.local || w.soniox) return "";
			const l = hub.status.local || {};
			if (w.getting >= 0)
				return `Your Mac mini is still getting its free speech models ready${l.state === "getting" && l.progress ? ` (${Math.round(l.progress * 100)}% fetched)` : ""}. It's a one-off; come back in a little while.`;
			if (l.state === "error")
				return `${l.error} Look at the “Mac mini” box on the Home screen.`;
			// Its own models aren't there (an older Mac mini, or switched off): Soniox is the way.
			return "Add your Soniox speech key in the “Mac mini” box on the Home screen first. It's what turns recordings into text.";
		},
		// The ways a recording can be turned into text right now.
		//   local: seconds of work for an hour of recording with the Mac mini's own free models (0: not ready)
		//   soniox: whether a speech key is saved
		//   getting: how far the free models' download is, 0 to 1 (-1: not under way)
		get ways() {
			const st = hub.status || {};
			const l = st.local || {};
			return {
				local: l.state === "ready" ? Number(l.perHour) || 1800 : 0,
				soniox: !!st.speech,
				getting: ["getting", "checking", "none"].includes(l.state)
					? Number(l.progress) || 0
					: -1,
				models: l.models || [],
			};
		},
		// Ask the Mac mini again how things stand (its models may have finished downloading).
		refresh: () => refreshStatus(),
		// Sends the file and starts the work. Resolves with the job once the Mac mini has all of it.
		async send(file, { language = "", terms = [], topic = "", engine = "", onProgress, signal } = {}) {
			const made = await (
				await hubOk("/api/transcribe", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						name: file.name || "recording",
						size: file.size,
						hints: speechHints(language),
						terms,
						topic,
						...(engine ? { engine } : {}),
					}),
					signal,
				})
			).json();
			const id = made.id;
			const step = Math.max(64 * 1024, Number(made.chunk) || 4 * 1024 * 1024);
			try {
				let at = 0;
				let stuck = 0;
				while (at < file.size) {
					if (signal && signal.aborted) throw stoppedByUser();
					const piece = file.slice(at, Math.min(file.size, at + step));
					let res = null;
					try {
						res = await hubFetch(txUrl(id, `/data?at=${at}`), {
							method: "PUT",
							headers: { "content-type": "application/octet-stream" },
							body: piece,
							signal,
						});
					} catch (e) {
						if (e && (e.name === "AbortError" || e.code === "unauthenticated")) throw e;
						if (e && e.code === "rate_limited") throw e;
					}
					const j = res ? await res.json().catch(() => ({})) : {};
					// The Mac mini says how much it has, whether or not this piece went in: carry on from there.
					const have = Number(j.received);
					const moved = Number.isFinite(have) && have !== at;
					if (Number.isFinite(have)) at = Math.max(0, Math.min(file.size, have));
					else if (res && res.ok) at += piece.size;
					if (res && (res.ok || moved)) {
						stuck = 0;
						if (onProgress) onProgress(at, file.size);
						continue;
					}
					if (res && res.status === 404)
						throw fail(
							"not_found",
							"Your Mac mini lost track of this recording. Send it again.",
						);
					if (res && res.status === 413)
						throw fail("too_big", (j.error && j.error.message) || "That's too big.");
					if (++stuck > 6)
						throw fail(
							"unavailable",
							(j.error && j.error.message) ||
								"Couldn't get the recording to your Mac mini. Check the connection, then try again.",
						);
					await sleep(500 * 2 ** stuck);
				}
				return await (await hubOk(txUrl(id, "/start"), { method: "POST", signal })).json();
			} catch (e) {
				// Stopped or failed part way: the Mac mini needn't keep half a recording.
				hubFetch(txUrl(id), { method: "DELETE" }).catch(() => null);
				throw e;
			}
		},
		// How it's going: { state: "queued" | "preparing" | "sending" | "transcribing" | "done" | "error" | "missing", … }
		async status(id) {
			const res = await hubFetch(txUrl(id));
			if (res.status === 404) return { id, state: "missing" };
			if (!res.ok) throw fail("unavailable", `Your Mac mini said no (${res.status}).`);
			return res.json();
		},
		// After an error: once more from where it stopped, or the other way ("soniox" or "local").
		retry: async (id, engine) =>
			(
				await hubOk(txUrl(id, "/start"), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(engine ? { engine } : {}),
				})
			).json(),
		// The text, for the one device that saves it. { claimed: true } when another device is doing that.
		async claim(id) {
			const res = await hubFetch(txUrl(id, "/claim"), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ by: THIS_PAGE }),
			});
			const j = await res.json().catch(() => ({}));
			if (res.ok) return j;
			if (res.status === 409 && j.claimed) return { claimed: true };
			throw fail(
				res.status === 404 || res.status === 410 ? "not_found" : "unavailable",
				(j.error && j.error.message) || `Your Mac mini said no (${res.status}).`,
			);
		},
		// Saved, or not wanted: the Mac mini drops its copy (and stops, if it was still going).
		async forget(id) {
			const res = await hubFetch(txUrl(id), { method: "DELETE" });
			return res.ok || res.status === 404;
		},
	};

	/* ---------- Claude (Anthropic Messages API) ---------- */
	// The relay on the Mac answers like the API, so both go the same way; the Mac takes its pairing code as the key.
	const claudeBase = () => (HUB ? "/v1" : viaMac() ? `${macTarget().base}/v1` : CLAUDE_API);
	const claudeHeaders = () =>
		HUB
			? hubHeaders({ "content-type": "application/json", "anthropic-version": "2023-06-01" })
			: {
					"content-type": "application/json",
					"x-api-key": viaMac() ? macTarget().code : cfg.claudeKey.trim(),
					"anthropic-version": "2023-06-01",
					// The API only answers a browser directly when the page says it knows it is sending the user's own key.
					"anthropic-dangerous-direct-browser-access": "true",
				};
	function imageBlock(blob) {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onerror = () => reject(fail("bad_image", "Couldn't read one of the pictures."));
			reader.onload = () =>
				resolve({
					type: "image",
					source: {
						type: "base64",
						media_type: blob.type || "image/png",
						data: String(reader.result).split(",")[1] || "",
					},
				});
			reader.readAsDataURL(blob);
		});
	}
	function relayCode(status, type) {
		if (status === 401 || type === "authentication_error") return "bad_key";
		if (status === 429 || status === 529 || /rate_limit|overloaded/.test(type))
			return "rate_limited";
		if (status === 402) return "no_credit";
		if (status === 404) return "bad_model";
		if (status === 400) return "bad_request";
		return "upstream_error";
	}
	async function claudeError(res, model) {
		let info = {};
		try {
			info = await res.json();
		} catch {
			/* no body */
		}
		const type = (info.error && info.error.type) || "";
		const said = String((info.error && info.error.message) || "").slice(0, 200);
		// The relay on the Mac writes its errors for the user.
		if (info.error && info.error.relay && said) return fail(relayCode(res.status, type), said);
		if (res.status === 401)
			return fail("bad_key", `Claude didn't accept that API key. Check it ${WHERE}.`);
		if (/credit balance/i.test(said))
			return fail(
				"no_credit",
				"The Claude API account is out of credit. Top it up at console.anthropic.com, then try again.",
			);
		if (res.status === 403)
			return fail("not_allowed", `That API key isn't allowed to do this. ${said}`);
		if (res.status === 404)
			return fail(
				"bad_model",
				`Claude doesn't have a model called “${model}”. Pick another ${WHERE}.`,
			);
		if (res.status === 400 && /max_tokens/i.test(said)) {
			// "max_tokens: 12000 > 8192, which is the maximum allowed…": this model answers in fewer tokens than asked for.
			const cap = said.match(/>\s*(\d+)/);
			return fail("max_tokens", `Claude turned the request down: ${said}`, {
				limit: cap ? Number(cap[1]) : 4096,
			});
		}
		if (res.status === 400 && /output_config|effort/i.test(said))
			return fail("no_effort", `Claude turned the request down: ${said}`);
		if (res.status === 413 || /too long|too large|maximum/i.test(said))
			return fail("prompt_too_large");
		if (res.status === 429)
			return fail(
				"rate_limited",
				"Claude's API is rate-limiting this key. Auto-updates pause for 2 minutes.",
			);
		if (res.status === 529 || type === "overloaded_error")
			return fail(
				"rate_limited",
				"Claude is overloaded right now. Auto-updates pause for 2 minutes.",
			);
		if (res.status === 400)
			return fail("bad_request", `Claude turned the request down: ${said}`);
		return fail("upstream_error");
	}
	// Reads a streamed answer: lines of `data: {json}` separated by blank lines.
	async function readEvents(res, onEvent) {
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buf = "";
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			let nl = buf.indexOf("\n");
			while (nl >= 0) {
				const line = buf.slice(0, nl).replace(/\r$/, "");
				buf = buf.slice(nl + 1);
				if (line.startsWith("data:")) {
					const raw = line.slice(5).trim();
					if (raw && raw !== "[DONE]") {
						let ev = null;
						try {
							ev = JSON.parse(raw);
						} catch {
							/* a partial or odd line: skip it */
						}
						if (ev) onEvent(ev);
					}
				}
				nl = buf.indexOf("\n");
			}
		}
	}
	async function ask(prompt, opts = {}, json = false) {
		if (HUB && hub.state === "unpaired")
			throw fail("no_key", `Connect this device to your Mac mini ${WHERE} first.`);
		if (!claudeReady())
			throw fail(
				"no_key",
				viaMac() && !HUB
					? `Paste the Mac link ${WHERE} first.`
					: `Add your Claude API key ${WHERE} first.`,
			);
		const model = (opts.modelTier === "quick" ? cfg.quick : cfg.thorough).trim();
		const content = [];
		for (const img of opts.images || []) content.push(await imageBlock(img));
		content.push({ type: "text", text: String(prompt) });
		const body = {
			model,
			max_tokens: json ? 12000 : 2048,
			stream: true,
			messages: [{ role: "user", content }],
			// Less thinking than the models' default: answers arrive sooner and cost less, which matters
			// more for a live coach than the last bit of depth. Thinking counts as output and toward max_tokens.
			output_config: { effort: opts.modelTier === "quick" ? "low" : "medium" },
		};
		if (json)
			body.system =
				"Reply with one JSON object and nothing else: no words before or after it, and no code fences.";
		let text = "";
		let stop = "";
		try {
			const send = () =>
				fetch(`${claudeBase()}/messages`, {
					method: "POST",
					headers: claudeHeaders(),
					body: JSON.stringify(body),
					signal: opts.signal,
				});
			let res = await send();
			// Two things a model may turn down and that are worth one more try without: the answer limit, and the effort setting.
			for (let tries = 0; !res.ok && tries < 2; tries++) {
				const err = await claudeError(res, model);
				if (err.code === "max_tokens" && err.limit < body.max_tokens)
					body.max_tokens = err.limit;
				else if (err.code === "no_effort" && body.output_config)
					body.output_config = undefined;
				else throw err;
				res = await send();
			}
			if (!res.ok) throw await claudeError(res, model);
			await readEvents(res, (ev) => {
				if (
					ev.type === "content_block_delta" &&
					ev.delta &&
					ev.delta.type === "text_delta"
				) {
					text += ev.delta.text;
					if (opts.onText) opts.onText({ text });
				} else if (ev.type === "message_delta" && ev.delta && ev.delta.stop_reason)
					stop = ev.delta.stop_reason;
				else if (ev.type === "error") {
					const kind = (ev.error && ev.error.type) || "";
					if (ev.error && ev.error.relay && ev.error.message)
						throw fail(relayCode(0, kind), ev.error.message);
					throw kind === "overloaded_error"
						? fail(
								"rate_limited",
								"Claude is overloaded right now. Auto-updates pause for 2 minutes.",
							)
						: fail("upstream_error");
				}
			});
		} catch (e) {
			if (e && e.code) throw Object.assign(e, { text });
			if (e && e.name === "AbortError") throw fail("cancelled", "", { text });
			throw fail(
				"upstream_error",
				HUB
					? "Couldn't reach your Mac mini. Check it's on, and that this device is on the home Wi-Fi or connected to Tailscale."
					: viaMac()
						? "Couldn't reach your Mac. Check that it's on, and that Tailscale is connected on this phone."
						: "Couldn't reach Claude. Check the internet connection and try again.",
				{ text },
			);
		}
		if (stop === "refusal") throw fail("refused", "", { text });
		if (!text.trim()) throw fail("empty_completion");
		return { text, cut: stop === "max_tokens" };
	}
	function parseJson(text) {
		const t = String(text)
			.replace(/^\s*```(?:json)?/i, "")
			.replace(/```\s*$/, "");
		const a = t.indexOf("{");
		const b = t.lastIndexOf("}");
		if (a < 0 || b <= a) return undefined;
		try {
			return JSON.parse(t.slice(a, b + 1));
		} catch {
			return undefined;
		}
	}
	const sample = async (prompt, opts) => ({ text: (await ask(prompt, opts, false)).text });
	sample.json = async (prompt, opts) => {
		const got = await ask(prompt, opts, true);
		const data = parseJson(got.text);
		if (data === undefined) throw fail("invalid_json");
		return data;
	};
	sample.limits = async () => ({ images: true });

	/* ---------- listening: microphone → 16 kHz PCM → speech service ---------- */
	const heard = { partial: [], final: [], state: [] };
	const emit = (kind, payload) => {
		for (const fn of heard[kind]) {
			try {
				fn(payload);
			} catch (e) {
				console.error(e);
			}
		}
	};
	let phase = "idle";
	let run = null; // everything belonging to one Start…Stop
	// `userMessage` is said to the user as it is; without it the page uses its own words for `reason`.
	const setPhase = (s, reason, userMessage) => {
		phase = s;
		emit("state", { state: s, reason, userMessage });
	};

	// Runs on the audio thread: averages the microphone down to 16 kHz and posts 100 ms of 16-bit samples at a time.
	const WORKLET = `class AkPcm extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.ratio = sampleRate / o.processorOptions.rate;
    this.pos = 0; this.sum = 0; this.n = 0;
    this.out = new Int16Array(Math.round(o.processorOptions.rate / 10));
    this.len = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.n++; this.pos++;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.sum / this.n));
        this.out[this.len++] = s < 0 ? s * 32768 : s * 32767;
        this.sum = 0; this.n = 0;
        if (this.len === this.out.length) { this.port.postMessage(this.out.buffer.slice(0)); this.len = 0; }
      }
    }
    return true;
  }
}
registerProcessor("ak-pcm", AkPcm);`;
	// The same averaging for browsers without audio worklets.
	function downsample(input, ratio, carry) {
		const out = new Int16Array(Math.ceil(input.length / ratio) + 1);
		let len = 0;
		for (let i = 0; i < input.length; i++) {
			carry.sum += input[i];
			carry.n++;
			carry.pos++;
			if (carry.pos >= ratio) {
				carry.pos -= ratio;
				const s = Math.max(-1, Math.min(1, carry.sum / carry.n));
				out[len++] = s < 0 ? s * 32768 : s * 32767;
				carry.sum = 0;
				carry.n = 0;
			}
		}
		return out.buffer.slice(0, len * 2);
	}
	function micError(e) {
		const name = (e && e.name) || "";
		if (name === "NotAllowedError" || name === "SecurityError")
			return fail(
				"not_granted",
				isIOS()
					? "The microphone is blocked for AllKnowing. Allow it when asked, or in Settings → Apps → Safari → Microphone, then tap Resume listening."
					: "The microphone is blocked for this page. Allow it from the padlock in the address bar, then tap Resume listening.",
			);
		if (name === "NotFoundError" || name === "OverconstrainedError")
			return fail("unavailable", "No microphone was found on this device.");
		if (name === "NotReadableError" || name === "AbortError")
			return fail(
				"upstream_error",
				"Another app is using the microphone. Close it (or end the call), then tap Resume listening.",
			);
		return fail("upstream_error", "Couldn't open the microphone. Tap Resume listening to try again.");
	}
	function speechConfig(r) {
		const lang = String(r.opts.language || "").toLowerCase();
		const hints = r.opts.hints || {};
		const context = {};
		if (hints.topic)
			context.general = [{ key: "topic", value: String(hints.topic).slice(0, 400) }];
		const terms = Array.isArray(hints.terms)
			? hints.terms.map((t) => String(t).trim()).filter(Boolean)
			: [];
		if (terms.length) context.terms = Array.from(new Set(terms)).slice(0, 200);
		const config = {
			model: cfg.speechModel.trim() || DEFAULTS.speechModel,
			audio_format: "pcm_s16le",
			sample_rate: r.rate,
			num_channels: 1,
			enable_speaker_diarization: true,
			enable_language_identification: true,
			enable_endpoint_detection: true,
		};
		// Chinese tables drop English words in all the time, so both are expected.
		if (lang) config.language_hints = lang.startsWith("zh") ? ["zh", "en"] : [lang.slice(0, 2)];
		if (Object.keys(context).length) config.context = context;
		return config;
	}
	// Opens the socket and sends the settings. The key goes in the handshake; if that handshake fails,
	// one more try sends it with the settings instead (the service's older way). On the Mac mini every
	// try gets its own one-use key.
	async function openSocket(config, keyInMessage = false) {
		const key = HUB ? await hubSpeechKey() : cfg.speechKey.trim();
		return new Promise((resolve, reject) => {
			let ws;
			try {
				ws = keyInMessage
					? new WebSocket(SPEECH_URL)
					: new WebSocket(SPEECH_URL, ["soniox-api-key", key]);
			} catch {
				if (keyInMessage)
					reject(fail("upstream_error", "Couldn't connect to the speech service."));
				else openSocket(config, true).then(resolve, reject);
				return;
			}
			ws.binaryType = "arraybuffer";
			let open = false;
			const timer = setTimeout(() => {
				if (!open) ws.close();
			}, 12000);
			ws.onopen = () => {
				open = true;
				clearTimeout(timer);
				ws.onclose = null;
				ws.send(JSON.stringify(keyInMessage ? { api_key: key, ...config } : config));
				resolve(ws);
			};
			ws.onclose = () => {
				clearTimeout(timer);
				if (open) return;
				if (keyInMessage)
					reject(
						fail(
							"upstream_error",
							"Couldn't connect to the speech service. Check the internet connection, then tap Resume listening.",
						),
					);
				else openSocket(config, true).then(resolve, reject);
			};
		});
	}
	function speechError(msg) {
		const code = Number(msg.error_code) || 0;
		const said = String(msg.error_message || "").slice(0, 200);
		if (code === 401)
			return {
				fatal: true,
				reason: "bad_key",
				message: `The speech service didn't accept that key. Check it ${WHERE}.`,
			};
		if (code === 402)
			return {
				fatal: true,
				reason: "no_credit",
				message:
					"The speech account is out of credit. Top it up at console.soniox.com, then tap Resume.",
			};
		if (code === 429)
			return {
				fatal: true,
				reason: "rate_limited",
				message: `The speech service is at this account's limit. ${said}`,
			};
		if (code === 400)
			return {
				fatal: true,
				reason: "bad_request",
				message: `The speech service turned the request down: ${said}`,
			};
		return { fatal: false, reason: "upstream_error", message: said };
	}

	// The service labels speakers "1", "2"… per connection. The label is only a name, so each new one gets
	// the next number here (1-19), whatever it looks like.
	function speakerId(r, label) {
		if (label == null || label === "") return 0;
		const key = String(label);
		if (!r.speakers.has(key)) r.speakers.set(key, Math.min(19, r.speakers.size + 1));
		return r.speakers.get(key);
	}
	// Tokens from the service → phrases for the page. Final tokens are grouped into runs of one voice.
	// A run goes out when another voice starts, at the end of an utterance, at the end of a sentence, or when it gets long.
	function onTokens(r, msg) {
		let ended = msg.finished === true;
		const tail = [];
		for (const t of Array.isArray(msg.tokens) ? msg.tokens : []) {
			if (!t || typeof t.text !== "string") continue;
			if (t.text === "<end>" || t.text === "<fin>") {
				ended = true;
				continue;
			}
			const tok = {
				text: t.text,
				sp: speakerId(r, t.speaker),
				start: t.start_ms,
				end: t.end_ms,
			};
			if (t.is_final) r.pend.push(tok);
			else tail.push(tok);
		}
		r.tail = tail;
		drain(r, ended);
		const text = r.pend.map((t) => t.text).join("") + tail.map((t) => t.text).join("");
		const last = tail[tail.length - 1] || r.pend[r.pend.length - 1];
		emit("partial", { text, voice: last && last.sp ? r.voiceBase + last.sp : 0 });
		clearTimeout(r.idle);
		if (r.pend.length)
			r.idle = setTimeout(() => {
				if (run === r) {
					drain(r, true);
					emit("partial", { text: r.tail.map((t) => t.text).join("") });
				}
			}, 2500);
	}
	function drain(r, all) {
		while (r.pend.length) {
			const sp = r.pend[0].sp;
			let n = 1;
			while (n < r.pend.length && r.pend[n].sp === sp) n++;
			if (n === r.pend.length && !all) {
				const text = r.pend.map((t) => t.text).join("");
				const sentence =
					/[。！？…]["”’」』）)]?\s*$/.test(text) ||
					(/[.!?]["”’)]?\s*$/.test(text) && text.trim().length >= 12);
				if (!sentence && text.length < 140) break;
			}
			const toks = r.pend.splice(0, n);
			const text = toks.map((t) => t.text).join("");
			if (!text.trim()) continue;
			const first = toks.find((t) => typeof t.start === "number");
			const final = [...toks].reverse().find((t) => typeof t.end === "number");
			const gap =
				first && r.lastEnd != null
					? Math.max(0, (first.start - r.lastEnd) / 1000)
					: undefined;
			if (final) r.lastEnd = final.end;
			emit("final", { text, voice: sp ? r.voiceBase + sp : 0, gap });
		}
	}
	function wire(r, ws) {
		r.ws = ws;
		r.pend = [];
		r.tail = [];
		r.lastEnd = null;
		r.speakers = new Map();
		let answered = false;
		ws.onmessage = (e) => {
			if (r.ws !== ws || typeof e.data !== "string") return;
			let msg;
			try {
				msg = JSON.parse(e.data);
			} catch {
				return;
			}
			if (msg.error_code !== undefined || msg.error_message !== undefined) {
				const err = speechError(msg);
				r.lastSaid = err.message;
				if (err.fatal) halt(r, err.reason, err.message);
				else ws.close();
				return;
			}
			answered = true;
			r.flaps = 0;
			onTokens(r, msg);
			if (msg.finished === true && r.done) r.done();
		};
		ws.onclose = () => {
			if (r.ws !== ws) return;
			r.ws = null;
			if (r.done) r.done();
			if (run !== r || r.stopping) return;
			// A connection that keeps dying before it says anything useful isn't going to get better by itself.
			if (!answered) r.flaps = (r.flaps || 0) + 1;
			if (r.flaps >= 4) halt(r, "upstream_error", lostMessage(r));
			else reconnect(r);
		};
		// Sound that arrived while the socket was down goes first.
		for (const chunk of r.queue.splice(0)) ws.send(chunk);
	}
	async function reconnect(r) {
		if (r.reconnecting) return;
		r.reconnecting = true;
		drain(r, true);
		emit("partial", { text: "" });
		for (let attempt = 0; attempt < 6 && run === r && !r.stopping; attempt++) {
			tell("Reconnecting to the speech service…");
			await sleep(Math.min(8000, 500 * 2 ** attempt));
			if (run !== r || r.stopping) break;
			try {
				const ws = await openSocket(speechConfig(r));
				if (run !== r || r.stopping) {
					ws.close();
					break;
				}
				r.voiceBase += 20; // the service numbers voices afresh on every connection
				wire(r, ws);
				r.reconnecting = false;
				tell(missing());
				return;
			} catch {
				/* try again */
			}
		}
		r.reconnecting = false;
		if (run === r && !r.stopping) halt(r, "upstream_error", lostMessage(r));
	}
	const lostMessage = (r) =>
		`Lost the connection to the speech service${r.lastSaid ? ` (it said: ${r.lastSaid})` : ""}. Tap Resume to carry on.`;
	function onPcm(r, buffer) {
		if (run !== r || r.stopping) return;
		r.lastAudioAt = Date.now();
		if (!r.loud) {
			const pcm = new Int16Array(buffer);
			for (let i = 0; i < pcm.length; i += 16) {
				if (pcm[i] > 60 || pcm[i] < -60) {
					r.loud = true;
					break;
				}
			}
		}
		if (r.ws && r.ws.readyState === 1) r.ws.send(buffer);
		else {
			r.queue.push(buffer);
			if (r.queue.length > 80) r.queue.shift(); // keep the last 8 seconds
		}
	}
	function closeAudio(r) {
		clearInterval(r.watch);
		clearTimeout(r.idle);
		try {
			if (r.node) {
				r.node.disconnect();
				if (r.node.port) r.node.port.onmessage = null;
				r.node.onaudioprocess = null;
			}
			if (r.source) r.source.disconnect();
		} catch {
			/* already gone */
		}
		if (r.stream) for (const t of r.stream.getTracks()) t.stop();
		if (r.ctx && r.ctx.state !== "closed") r.ctx.close().catch(() => null);
		if (r.blobUrl) URL.revokeObjectURL(r.blobUrl);
	}
	// Stops everything and tells the page why (it shows `message`, or its own words for `reason`).
	function halt(r, reason, message) {
		if (run !== r) return;
		if (r.kind === "browser") return haltBrowser(r, reason, message);
		r.stopping = true;
		drain(r, true);
		closeAudio(r);
		if (r.ws) {
			try {
				r.ws.close();
			} catch {
				/* already closed */
			}
		}
		run = null;
		keepAwake(false);
		tell(missing());
		setPhase("idle", reason, message);
	}
	async function openAudio(r) {
		const Ctx = window.AudioContext || window.webkitAudioContext;
		r.ctx = new Ctx({ latencyHint: "interactive" });
		// resume() can stay pending for ever when the browser wants a tap first, so it is never awaited without a limit.
		r.ctx.resume().catch(() => null);
		for (let i = 0; i < 8 && r.ctx.state !== "running"; i++) await sleep(100);
		if (r.ctx.state !== "running") throw fail("no_gesture");
		// Bluetooth headsets can run slower than 16 kHz: then send what the microphone gives.
		r.rate = Math.min(RATE, r.ctx.sampleRate);
		r.source = r.ctx.createMediaStreamSource(r.stream);
		if (r.ctx.audioWorklet && window.AudioWorkletNode) {
			try {
				r.blobUrl = URL.createObjectURL(
					new Blob([WORKLET], { type: "application/javascript" }),
				);
				await r.ctx.audioWorklet.addModule(r.blobUrl);
				r.node = new AudioWorkletNode(r.ctx, "ak-pcm", {
					numberOfInputs: 1,
					numberOfOutputs: 1,
					channelCount: 1,
					processorOptions: { rate: r.rate },
				});
				r.node.port.onmessage = (e) => onPcm(r, e.data);
			} catch (e) {
				console.warn("Audio worklet unavailable, using the older audio path", e);
				r.node = null;
			}
		}
		if (!r.node) {
			const carry = { sum: 0, n: 0, pos: 0 };
			const ratio = r.ctx.sampleRate / r.rate;
			r.node = r.ctx.createScriptProcessor(4096, 1, 1);
			r.node.onaudioprocess = (e) =>
				onPcm(r, downsample(e.inputBuffer.getChannelData(0), ratio, carry));
		}
		// The graph has to end at the speakers to keep running; the gain of 0 keeps it silent.
		const mute = r.ctx.createGain();
		mute.gain.value = 0;
		r.source.connect(r.node);
		r.node.connect(mute);
		mute.connect(r.ctx.destination);
		const track = r.stream.getAudioTracks()[0];
		if (track)
			track.addEventListener("ended", () =>
				halt(
					r,
					"upstream_error",
					"The microphone was taken by something else (a call, or another app). Tap Resume to carry on.",
				),
			);
	}
	async function start(opts = {}) {
		if (phase !== "idle") throw fail("busy", "Already listening.");
		if (HUB && !window.isSecureContext) throw fail("insecure", insecureNote());
		if (HUB && hub.state === "unpaired")
			throw fail("no_key", `To listen, connect this device to your Mac mini ${WHERE}.`);
		const via = listener();
		if (via === "browser") return startBrowser(opts);
		if (!via) throw fail("unavailable", noListenerNote());
		if (HUB ? hub.state === "ok" && !hub.status.speech : !cfg.speechKey.trim())
			throw fail("no_key", `To listen, add your speech key ${WHERE}.`);
		if (
			!navigator.mediaDevices ||
			!navigator.mediaDevices.getUserMedia ||
			!(window.AudioContext || window.webkitAudioContext) ||
			!window.WebSocket
		)
			throw fail(
				"unavailable",
				isIOS()
					? "This browser can't use the microphone here. Open AllKnowing in Safari, or from its Home Screen icon."
					: "This browser can't use the microphone here. Try Chrome, Edge or Safari.",
			);
		const r = {
			opts,
			queue: [],
			pend: [],
			tail: [],
			speakers: new Map(),
			voiceBase: 0,
			lastAudioAt: 0,
			startedAt: Date.now(),
			loud: false,
			stopping: false,
		};
		run = r;
		setPhase("starting");
		keepAwake(true); // asked for now, while the tap still counts
		try {
			try {
				// A phone lying on a table: no echo cancelling or noise gate (they favour one near voice and thin out the rest).
				r.stream = await navigator.mediaDevices.getUserMedia({
					audio: {
						channelCount: 1,
						echoCancellation: false,
						noiseSuppression: false,
						autoGainControl: true,
					},
				});
			} catch (e) {
				throw micError(e);
			}
			if (run !== r) throw fail("stopped");
			await openAudio(r);
			const ws = await openSocket(speechConfig(r));
			if (run !== r) {
				ws.close();
				throw fail("stopped");
			}
			wire(r, ws);
		} catch (e) {
			closeAudio(r);
			if (run === r) {
				run = null;
				keepAwake(false);
				setPhase("idle");
			}
			throw e && e.code
				? e
				: fail("upstream_error", "Couldn't start listening. Tap Resume listening to try again.");
		}
		r.startedAt = Date.now();
		// If the microphone goes quiet on us (not just a silent room), say so instead of sitting there.
		r.watch = setInterval(() => {
			if (run !== r || document.visibilityState !== "visible") return;
			if (Date.now() - (r.lastAudioAt || r.startedAt) > 6000)
				halt(
					r,
					"upstream_error",
					"The microphone stopped sending sound. Tap Resume to carry on.",
				);
			else if (!r.loud && Date.now() - r.startedAt > 12000)
				tell(
					"The microphone is on but hearing nothing at all. Check it isn't muted or covered, and that no call is using it.",
				);
			else if (r.loud && lastTold && lastTold.startsWith("The microphone is on"))
				tell(missing());
		}, 3000);
		setPhase("listening");
	}
	async function stop() {
		const r = run;
		if (!r || phase === "idle" || r.stopping) return;
		if (r.kind === "browser") return stopBrowser(r);
		r.stopping = true;
		setPhase("finishing");
		closeAudio(r);
		const ws = r.ws;
		if (ws && ws.readyState === 1) {
			// An empty message asks the service for the last words; it answers with `finished` and closes.
			const finished = new Promise((resolve) => {
				r.done = resolve;
			});
			try {
				ws.send("");
			} catch {
				/* closed under us */
			}
			await Promise.race([finished, sleep(2500)]);
			try {
				ws.close();
			} catch {
				/* already closed */
			}
		}
		drain(r, true);
		emit("partial", { text: "" });
		if (run === r) run = null;
		keepAwake(false);
		tell(missing());
		setPhase("idle", "stopped");
	}

	/* ---------- keep the screen on while listening; notice when the page was put away ---------- */
	let lock = null;
	async function keepAwake(on) {
		try {
			if (on && !lock && navigator.wakeLock) {
				lock = await navigator.wakeLock.request("screen");
				lock.addEventListener("release", () => {
					lock = null;
				});
			} else if (!on && lock) {
				const l = lock;
				lock = null;
				await l.release();
			}
		} catch {
			/* not allowed right now, or not supported: the phone's own Auto-Lock setting decides */
		}
	}
	document.addEventListener("visibilitychange", async () => {
		const r = run;
		if (document.visibilityState !== "visible" || !r || phase !== "listening" || r.kind === "browser")
			return;
		// Back in front. Phones stop the microphone while a page is hidden; computers usually don't.
		keepAwake(true);
		if (r.ctx.state !== "running") r.ctx.resume().catch(() => null);
		const before = r.lastAudioAt;
		const silentFor = Date.now() - before;
		await sleep(1200);
		if (run !== r || r.stopping) return;
		const track = r.stream.getAudioTracks()[0];
		if (
			!track ||
			track.readyState !== "live" ||
			r.ctx.state !== "running" ||
			r.lastAudioAt === before
		)
			halt(r, "hidden");
		else if ((silentFor > 10000 || !r.ws) && !r.reconnecting) {
			// The sound stopped for a while, so the service has given up on the old connection: start a new one.
			const old = r.ws;
			r.ws = null;
			if (old) {
				try {
					old.close();
				} catch {
					/* already closed */
				}
			}
			reconnect(r);
		}
	});

	/* ---------- listening with the browser's own speech recognition (free) ----------
	   Chrome, Edge and Safari turn speech into text themselves at no cost: Chrome through Google, Edge
	   through Microsoft, Safari through Apple. Words only, no voices, one language at a time, and it
	   stops by itself after a quiet spell or a minute or so, so it is started again until Stop. The
	   owner wanted to pay for Soniox only on the iPhone: phones use Soniox and computers this, unless
	   the choice in the box says otherwise. */
	function recognizer() {
		return window.SpeechRecognition || window.webkitSpeechRecognition || null;
	}
	function sonioxWhere() {
		return ["phones", "all", "never"].includes(cfg.soniox) ? cfg.soniox : "phones";
	}
	// What this device listens with: "soniox", "browser", or "" when it can't.
	function listener() {
		const where = sonioxWhere();
		if (where === "all" || (where === "phones" && isPhone())) return "soniox";
		return recognizer() ? "browser" : "";
	}
	function noListenerNote() {
		return `This browser can't turn speech into text by itself. Open AllKnowing in Chrome, Edge or Safari, or let this device use Soniox (${WHERE}).`;
	}
	function recognizerLang(code) {
		const c = String(code || "").trim();
		const own = navigator.language || "";
		if (!c) return own || "en-AU";
		if (/^en$/i.test(c)) return /^en-/i.test(own) ? own : "en-AU";
		if (/^zh$/i.test(c)) return "zh-CN";
		return c;
	}
	function recognizerError(err) {
		if (err === "not-allowed" || err === "service-not-allowed")
			return fail(
				"not_granted",
				isIOS()
					? "Speech recognition is blocked for AllKnowing. Allow the microphone and speech recognition when asked, and check Dictation is on (Settings → General → Keyboard), then tap Resume listening."
					: "The microphone is blocked for this page. Allow it from the padlock in the address bar, then tap Resume listening.",
			);
		if (err === "audio-capture") return fail("unavailable", "No microphone was found on this device.");
		if (err === "network")
			return fail(
				"upstream_error",
				"The browser's speech service couldn't be reached. Check the internet connection, then tap Resume listening.",
			);
		if (err === "language-not-supported")
			return fail("unavailable", "This browser can't listen in that language. Pick another in the list.");
		return fail("upstream_error", "Couldn't start listening. Tap Resume listening to try again.");
	}
	const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
	// Phrases come without the space between them; Chinese, Japanese and Korean want none.
	function spaced(before, text) {
		const t = String(text || "");
		if (!before || !t || /\s$/.test(before) || /^\s/.test(t)) return t;
		if (CJK.test(before.slice(-1)) || CJK.test(t[0])) return t;
		return ` ${t}`;
	}
	// Called straight from the tap: the recognizer has to be started inside it.
	function startBrowser(opts) {
		const SR = recognizer();
		const r = { kind: "browser", opts, stopping: false, said: "", lastAt: 0, error: "", fast: 0 };
		run = r;
		setPhase("starting");
		keepAwake(true);
		return new Promise((resolve, reject) => {
			let begun = false;
			const begin = () => {
				const rec = new SR();
				r.rec = rec;
				r.beganAt = Date.now();
				rec.lang = recognizerLang(opts.language);
				rec.continuous = true;
				rec.interimResults = true;
				rec.maxAlternatives = 1;
				rec.onstart = () => {
					if (run !== r || begun) return;
					begun = true;
					setPhase("listening");
					resolve();
				};
				rec.onresult = (ev) => {
					if (run !== r || r.rec !== rec) return;
					r.fast = 0;
					let interim = "";
					for (let i = ev.resultIndex; i < ev.results.length; i++) {
						const res = ev.results[i];
						const text = ((res && res[0] && res[0].transcript) || "").replace(/\s+/g, " ");
						if (!text.trim()) continue;
						if (res.isFinal) {
							const out = spaced(r.said, text);
							r.said = (r.said + out).slice(-200);
							const now = Date.now();
							emit("final", { text: out, voice: 0, gap: r.lastAt ? now - r.lastAt : 0 });
							r.lastAt = now;
						} else interim += text;
					}
					emit("partial", { text: interim ? spaced(r.said, interim).trim() : "" });
				};
				rec.onerror = (ev) => {
					if (r.rec === rec) r.error = (ev && ev.error) || "error";
				};
				rec.onend = () => {
					if (r.rec !== rec) return;
					const err = r.error;
					r.error = "";
					if (run !== r) return;
					if (r.stopping) {
						if (r.ended) r.ended();
						return;
					}
					if (!begun) {
						run = null;
						keepAwake(false);
						setPhase("idle");
						reject(recognizerError(err));
						return;
					}
					if (err === "not-allowed" || err === "service-not-allowed" || err === "audio-capture") {
						const e = recognizerError(err);
						haltBrowser(r, e.code, e.userMessage);
						return;
					}
					// A phone puts a hidden page's microphone away: say so, as with Soniox.
					if (document.visibilityState !== "visible" && isPhone()) {
						haltBrowser(r, "hidden");
						return;
					}
					// Ending again and again straight after starting: the service isn't there.
					r.fast = Date.now() - r.beganAt < 1500 ? r.fast + 1 : 0;
					if (r.fast > 5) {
						haltBrowser(
							r,
							"upstream_error",
							"The browser's speech service keeps stopping. Check the internet connection, then tap Resume.",
						);
						return;
					}
					// It stopped by itself (a quiet spell, its time limit, a network blip): carry on.
					setTimeout(
						() => {
							if (run !== r || r.stopping) return;
							try {
								begin();
							} catch {
								haltBrowser(r, "upstream_error", "Listening stopped. Tap Resume to carry on.");
							}
						},
						err === "network" ? 1500 : 200,
					);
				};
				rec.start();
			};
			try {
				begin();
			} catch {
				run = null;
				keepAwake(false);
				setPhase("idle");
				reject(fail("unavailable", noListenerNote()));
			}
		});
	}
	function haltBrowser(r, reason, message) {
		if (run !== r) return;
		r.stopping = true;
		try {
			if (r.rec) r.rec.abort();
		} catch {
			/* already stopped */
		}
		emit("partial", { text: "" });
		run = null;
		keepAwake(false);
		tell(missing());
		setPhase("idle", reason, message);
	}
	async function stopBrowser(r) {
		r.stopping = true;
		setPhase("finishing");
		const ended = new Promise((resolve) => {
			r.ended = resolve;
		});
		try {
			r.rec.stop();
		} catch {
			/* already stopped */
		}
		await Promise.race([ended, sleep(2500)]);
		emit("partial", { text: "" });
		if (run === r) run = null;
		keepAwake(false);
		tell(missing());
		setPhase("idle", "stopped");
	}

	// Browsers only let a page use the microphone over a secure link (https, or this computer itself).
	function insecureNote() {
		const ts = hub.status && hub.status.links && hub.status.links.ts;
		return `This link can't use the microphone: browsers only allow it over a secure link. To listen on this device, open ${ts || "the Mac mini's Tailscale link (https://…ts.net)"} instead${ts ? " (it needs Tailscale on this device)" : ""}. Reading, preparing and importing work here.`;
	}
	const dictation = {
		// Soniox tells the voices apart; the browser's own recognition doesn't.
		get voices() {
			return listener() === "soniox";
		},
		// What this device listens with, so the page can say whether it costs anything.
		get via() {
			return listener();
		},
		get unavailable() {
			if (HUB && !window.isSecureContext) return insecureNote();
			return listener() ? "" : noListenerNote();
		},
		onPartial: (fn) => heard.partial.push(fn),
		onFinal: (fn) => heard.final.push(fn),
		onState: (fn) => heard.state.push(fn),
		start,
		stop,
	};

	/* ---------- saving a file ---------- */
	const MIME = {
		md: "text/markdown",
		txt: "text/plain",
		csv: "text/csv",
		json: "application/json",
		srt: "text/plain",
		ics: "text/calendar",
	};
	const downloads = {
		async save({ filename, data }) {
			const name = String(filename || "allknowing.txt");
			const type = MIME[name.split(".").pop().toLowerCase()] || "text/plain";
			const blob =
				data instanceof Blob
					? data
					: new Blob([String(data)], { type: `${type};charset=utf-8` });
			// On iPhone a web app can't drop a file into Downloads, so hand it to the share sheet (Files, AirDrop, Mail).
			if (isIOS() && navigator.canShare) {
				const file = new File([blob], name, { type });
				if (navigator.canShare({ files: [file] })) {
					try {
						await navigator.share({ files: [file] });
						return;
					} catch (e) {
						if (e && e.name === "AbortError") throw fail("cancelled");
					}
				}
			}
			const url = URL.createObjectURL(blob);
			const a = el("a", { href: url, download: name, style: "display:none" });
			document.body.append(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 30000);
		},
	};

	/* ---------- the “This device” box on the Home screen ---------- */
	async function testClaude() {
		if (HUB) {
			if (hub.state === "ok" && !hub.status.claude)
				return hub.status.claudeVia === "plan"
					? "Claude Code on the Mac mini isn't ready yet: see above."
					: "Paste a key first.";
		} else if (viaMac()) {
			const mac = macTarget();
			if (!mac)
				return "Paste the Mac link first (it starts with https:// and ends with # and the code).";
			let info = {};
			try {
				const res = await fetch(`${mac.base}/health`, {
					headers: { "x-api-key": mac.code },
				});
				info = await res.json().catch(() => ({}));
				if (!res.ok)
					return (
						(info.error && info.error.message) || `Your Mac said no (${res.status}).`
					);
			} catch {
				return "Couldn't reach your Mac. Check that it's on, that the relay is installed, and that Tailscale is connected on this phone.";
			}
			const cc = info.claude || {};
			if (!cc.found)
				return "Reached your Mac, but Claude Code isn't installed there. Run the installer on the Mac again.";
			if (!cc.loggedIn)
				return "Reached your Mac, but Claude Code there isn't signed in. On the Mac, run: claude auth login";
		} else if (!cfg.claudeKey.trim()) return "Paste a key first.";
		try {
			await ask("Reply with the single word OK.", { modelTier: "quick" });
			if (HUB && hub.status.claudeVia === "plan")
				return "Works. Claude answers through Claude Code on your Mac mini, on your plan.";
			return !HUB && viaMac() ? "Works. Claude answers through your Mac, on your plan." : "Works.";
		} catch (e) {
			return (e && e.userMessage) || `Didn't work (${(e && e.code) || "error"}).`;
		}
	}
	function testSpeech() {
		if (!HUB && !cfg.speechKey.trim()) return Promise.resolve("Paste a key first.");
		return new Promise((resolve) => {
			let settled = false;
			const done = (text, ws) => {
				if (settled) return;
				settled = true;
				try {
					if (ws) ws.close();
				} catch {
					/* closed */
				}
				resolve(text);
			};
			openSocket(speechConfig({ opts: {}, rate: RATE })).then(
				(ws) => {
					ws.onmessage = (e) => {
						let msg = {};
						try {
							msg = JSON.parse(e.data);
						} catch {
							/* not json */
						}
						if (msg.error_code !== undefined || msg.error_message !== undefined)
							done(speechError(msg).message || "The speech service said no.", ws);
						else done("Works.", ws);
					};
					ws.onclose = () =>
						done("The speech service hung up without saying why. Check the key.", null);
					ws.send(""); // no audio: just ask it to finish, which it only does for a key it accepts
					setTimeout(
						() => done("No answer from the speech service. Try again.", ws),
						8000,
					);
				},
				(e) => done((e && e.userMessage) || "Couldn't connect.", null),
			);
		});
	}
	function keyField(id, label, key, hint, test, placeholder = "Paste it here") {
		const status = el("span", { class: "small-text muted", role: "status" });
		const input = el("input", {
			id,
			type: "password",
			value: cfg[key],
			autocomplete: "off",
			autocapitalize: "off",
			spellcheck: "false",
			placeholder,
			oninput: (e) => {
				cfg[key] = e.target.value.trim();
				saveCfg();
				status.textContent = cfg[key] ? "Saved on this device." : "";
			},
		});
		const show = el(
			"button",
			{
				type: "button",
				class: "btn small ghost",
				onclick: () => {
					input.type = input.type === "password" ? "text" : "password";
					show.textContent = input.type === "password" ? "Show" : "Hide";
				},
			},
			"Show",
		);
		const check = el(
			"button",
			{
				type: "button",
				class: "btn small",
				onclick: async () => {
					check.disabled = true;
					status.textContent = "Checking…";
					status.textContent = await test();
					check.disabled = false;
				},
			},
			"Check",
		);
		return el(
			"div",
			{ class: "field" },
			el("label", { for: id }, label),
			input,
			el("div", { class: "row" }, check, show, status),
			el("span", { class: "hint" }, hint),
		);
	}
	function modelField(id, label, key) {
		const options = MODELS.some(([v]) => v === cfg[key])
			? MODELS
			: [[cfg[key], cfg[key]], ...MODELS];
		const select = el(
			"select",
			{
				id,
				onchange: (e) => {
					cfg[key] = e.target.value;
					saveCfg();
				},
			},
			options.map(([v, text]) => el("option", { value: v }, text)),
		);
		select.value = cfg[key];
		return el("div", { class: "field" }, el("label", { for: id }, label), select);
	}
	const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);
	// Where Claude runs: the user's Mac (their Claude plan, through the relay) or an API key.
	function claudeSection() {
		const box = el("div", { class: "stack", style: "gap:10px" });
		const draw = () => {
			const choice = (value, label) =>
				el(
					"label",
					{ class: "check" },
					el("input", {
						type: "radio",
						name: "akClaudeVia",
						style: "width:auto;margin:0",
						value,
						checked: cfg.claudeVia === value,
						onchange: () => {
							cfg.claudeVia = value;
							saveCfg();
							draw();
						},
					}),
					label,
				);
			const field = viaMac()
				? keyField(
						"akMacLink",
						"Mac link",
						"macLink",
						el(
							"span",
							null,
							"The installer on your Mac prints it and copies it for you. Claude Code on the Mac answers, on your Claude plan, so keep the Mac on and Tailscale connected on this phone. Setup: ",
							link(
								"https://github.com/Godraymond/AllKnowing/blob/main/assistant/relay/README.md",
								"Claude on your Mac",
							),
							".",
						),
						testClaude,
						"https://your-mac….ts.net:8443/#XXXX-XXXX-XXXX-XXXX",
					)
				: keyField(
						"akClaudeKey",
						"Claude API key",
						"claudeKey",
						el(
							"span",
							null,
							"Writes the summaries, reads and “what to say”. From ",
							link(
								"https://console.anthropic.com/settings/keys",
								"console.anthropic.com",
							),
							", pay as you go (Max, Ultra and Team plans include monthly API credits). It sees what was said and your notes.",
						),
						testClaude,
					);
			box.replaceChildren(
				el(
					"div",
					{ class: "stack", style: "gap:6px" },
					el("span", { class: "small-text", style: "font-weight:600" }, "Claude runs on"),
					el(
						"div",
						{ class: "row", style: "gap:18px" },
						choice("mac", "My Mac, on my Claude plan"),
						choice("key", "An API key"),
					),
				),
				field,
			);
		};
		draw();
		return box;
	}
	function homeCard() {
		const tips = [];
		if (isIOS() && !isInstalled())
			tips.push(
				"To install on iPhone: tap Share, then Add to Home Screen. The installed app keeps its own keys and meetings, so add the keys there.",
			);
		tips.push(
			"While it listens, keep AllKnowing on screen. A phone stops the microphone when the screen locks or you switch apps.",
		);
		tips.push("Listening sends about 115 MB of sound an hour, so use Wi-Fi where you can.");
		return el(
			"div",
			{ class: "card" },
			el(
				"div",
				{ class: "card-head" },
				el("h2", null, "This device"),
				el(
					"span",
					{ class: "muted small-text" },
					`Web app${VERSION.startsWith("__") ? "" : ` · ${VERSION}`}`,
				),
			),
			el(
				"div",
				{ class: "form" },
				el(
					"p",
					{ class: "small-text muted" },
					"Outside claude.ai, AllKnowing needs Claude and a speech service of your own. What you enter here stays on this device, and each is sent only to its own service.",
				),
				claudeSection(),
				keyField(
					"akSpeechKey",
					"Speech key (Soniox)",
					"speechKey",
					el(
						"span",
						null,
						"Soniox turns sound into words and tells the voices apart, about US$0.12 an hour. It listens on the devices chosen below (phones, to start with); the others use the browser's own speech recognition, free. From ",
						link("https://console.soniox.com", "console.soniox.com"),
						". It hears the audio.",
					),
					testSpeech,
				),
				listenChoice(),
				el(
					"div",
					{ class: "two" },
					modelField("akQuick", "Model for “Fast” and “What should I say?”", "quick"),
					modelField("akThorough", "Model for “Thorough”, plans and minutes", "thorough"),
				),
				el(
					"ul",
					{ class: "small-text muted", style: "margin:0;padding-left:18px" },
					tips.map((t) => el("li", null, t)),
				),
				el(
					"p",
					{ class: "small-text muted" },
					"Meetings are saved on this device only. To share them with your other devices, ",
					link(
						"https://github.com/Godraymond/AllKnowing/blob/main/assistant/hub/README.md",
						"set AllKnowing up on your Mac mini",
					),
					", then move them there with “Download all notes” in Settings. Outlook and Teams are in the claude.ai version.",
				),
				// Only needed if a service retires a model name before this app is updated.
				el(
					"details",
					{ class: "small-text muted" },
					el("summary", null, "Advanced"),
					el(
						"div",
						{ class: "field", style: "margin-top:8px" },
						el("label", { for: "akSpeechModel" }, "Speech model"),
						el("input", {
							id: "akSpeechModel",
							value: cfg.speechModel,
							autocapitalize: "off",
							spellcheck: "false",
							oninput: (e) => {
								cfg.speechModel = e.target.value.trim() || DEFAULTS.speechModel;
								saveCfg();
							},
						}),
					),
				),
			),
		);
	}

	// Which devices listen with Soniox. Kept on each device, since it's about the device in hand; the
	// page reads the listener once when it opens, so a change reloads it.
	function listenChoice() {
		const now = listener();
		const says = el(
			"span",
			{ class: "small-text muted" },
			now === "soniox"
				? "This device listens with Soniox."
				: now === "browser"
					? "This device listens with the browser's own speech recognition, free (the browser's maker, such as Google, Apple or Microsoft, turns the sound into words)."
					: "This browser can't listen by itself: choose Soniox for it, or use Chrome, Edge or Safari.",
		);
		const sel = el(
			"select",
			{ id: "akSonioxWhere" },
			[
				["phones", "On phones and iPads only"],
				["all", "On every device"],
				["never", "Never"],
			].map(([v, l]) => el("option", { value: v, selected: sonioxWhere() === v }, l)),
		);
		sel.addEventListener("change", () => {
			if (phase !== "idle") {
				sel.value = sonioxWhere();
				says.textContent = "Stop listening first, then change this.";
				return;
			}
			cfg.soniox = sel.value;
			saveCfg();
			location.reload();
		});
		return el(
			"div",
			{ class: "field" },
			el("label", { for: "akSonioxWhere" }, "Use Soniox for listening"),
			sel,
			says,
		);
	}

	/* ---------- the “Mac mini” box on the Home screen ---------- */
	let cardEl = null;
	function redrawCard() {
		if (!HUB || !cardEl || !cardEl.isConnected) return;
		const next = hubCard();
		cardEl.replaceWith(next);
		cardEl = next;
	}
	function pairForm() {
		const status = el("span", { class: "small-text muted", role: "status" });
		const input = el("input", {
			id: "akHubCode",
			autocomplete: "off",
			autocapitalize: "characters",
			spellcheck: "false",
			placeholder: "XXXX-XXXX-XXXX",
		});
		const btn = el("button", { type: "button", class: "btn small primary" }, "Connect");
		const connect = async () => {
			const code = input.value.trim();
			if (!code) return;
			btn.disabled = true;
			status.textContent = "Connecting…";
			try {
				const res = await fetch("/api/status", {
					headers: { "x-api-key": code },
					cache: "no-store",
				});
				if (res.ok) {
					hub.code = code;
					saveHub();
					status.textContent = "Connected.";
					location.reload();
					return;
				}
				status.textContent =
					res.status === 401
						? "That code isn't right. Check it on the Mac mini."
						: res.status === 429
							? "Too many wrong codes. Wait 10 minutes, then try again."
							: `Your Mac mini said no (${res.status}).`;
			} catch {
				status.textContent = "Can't reach your Mac mini from here.";
			}
			btn.disabled = false;
		};
		btn.addEventListener("click", connect);
		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") connect();
		});
		return el(
			"div",
			{ class: "field" },
			el("label", { for: "akHubCode" }, "The Mac mini's code"),
			input,
			el("div", { class: "row" }, btn, status),
			el(
				"span",
				{ class: "hint" },
				"Open AllKnowing on the Mac mini itself (http://localhost:4790): the code is in this box there. It's also at the end of what the installer printed. Each device needs it once.",
			),
		);
	}
	function hubKeyField(id, label, prop, has, hint, test) {
		const status = el(
			"span",
			{ class: "small-text muted", role: "status" },
			has ? "Saved on the Mac mini." : "Not added yet.",
		);
		const input = el("input", {
			id,
			type: "password",
			autocomplete: "off",
			autocapitalize: "off",
			spellcheck: "false",
			placeholder: has ? "Saved. Paste a new one to replace it." : "Paste it here",
		});
		const save = el("button", { type: "button", class: "btn small" }, "Save");
		save.addEventListener("click", async () => {
			const key = input.value.trim();
			if (!key) {
				status.textContent = "Paste the key first.";
				return;
			}
			save.disabled = true;
			status.textContent = "Saving…";
			try {
				const res = await hubOk("/api/keys", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ [prop]: key }),
				});
				hub.status = { ...hub.status, ...(await res.json()) };
				input.value = "";
				input.placeholder = "Saved. Paste a new one to replace it.";
				tell(missing());
				status.textContent = "Saved on the Mac mini. Checking it…";
				status.textContent = `Saved on the Mac mini. ${await test()}`;
			} catch (e) {
				status.textContent = (e && e.userMessage) || "Couldn't save it.";
			}
			save.disabled = false;
		});
		const check = el("button", { type: "button", class: "btn small ghost" }, "Check");
		check.addEventListener("click", async () => {
			check.disabled = true;
			status.textContent = "Checking…";
			status.textContent = await test();
			check.disabled = false;
		});
		return el(
			"div",
			{ class: "field" },
			el("label", { for: id }, label),
			input,
			el("div", { class: "row" }, save, check, status),
			el("span", { class: "hint" }, hint),
		);
	}
	function copyButton(text, label = "Copy") {
		const b = el("button", { type: "button", class: "btn small ghost" }, label);
		b.addEventListener("click", () =>
			navigator.clipboard.writeText(text).then(
				() => {
					b.textContent = "Copied";
					setTimeout(() => {
						b.textContent = label;
					}, 1800);
				},
				() => {
					b.textContent = "Select and copy it";
				},
			),
		);
		return b;
	}
	function linksBlock(st) {
		const L = st.links || {};
		const row = (label, url, note) =>
			url
				? el(
						"li",
						null,
						`${label} `,
						el("a", { href: url }, url),
						note ? el("span", { class: "muted" }, ` · ${note}`) : null,
					)
				: null;
		return el(
			"div",
			{ class: "stack", style: "gap:4px" },
			el(
				"span",
				{ class: "small-text", style: "font-weight:600" },
				"Open AllKnowing on any of your devices",
			),
			el(
				"ul",
				{ class: "small-text", style: "margin:0;padding-left:18px;display:grid;gap:4px" },
				row("Anywhere, with listening:", L.ts, "needs Tailscale on that device"),
				row(
					"At home, on the same Wi-Fi:",
					L.lan,
					L.ts
						? "reading, preparing and importing; to listen, use the link above"
						: "reading, preparing and importing; listening needs a secure link (Tailscale, see the setup notes)",
				),
				row("On the Mac mini itself:", L.mac, "everything, listening too"),
			),
		);
	}
	function updateBlock(st) {
		const up = st.update || {};
		const status = el(
			"span",
			{ class: "small-text muted", role: "status" },
			up.hub
				? "A new version is ready."
				: up.page
					? `A new version of the page is ready${up.auto ? "; it goes in by itself when nothing is happening" : ""}.`
					: up.error
						? "Couldn't check for updates just now."
						: up.checkedAt
							? "Up to date."
							: "",
		);
		const btn = el("button", { type: "button", class: "btn small" }, "Get the latest version");
		btn.addEventListener("click", async () => {
			btn.disabled = true;
			status.textContent = "Updating…";
			try {
				const res = await hubFetch("/api/update", { method: "POST" });
				const j = await res.json().catch(() => ({}));
				status.textContent =
					j.message || (res.ok ? "Done." : `Didn't work (${res.status}).`);
				if (j.restart) {
					await sleep(5000);
					location.reload();
					return;
				}
				if (res.ok && /^Updated/.test(j.message || ""))
					status.textContent += " Reload this page to use it.";
			} catch (e) {
				status.textContent = (e && e.userMessage) || "Couldn't update.";
			}
			btn.disabled = false;
		});
		return el(
			"div",
			{ class: "row" },
			el("span", { class: "small-text" }, `Version ${st.app || VERSION}`),
			btn,
			status,
		);
	}
	function hubTips() {
		const tips = [];
		if (isIOS() && !isInstalled())
			tips.push(
				"To install on iPhone: tap Share, then Add to Home Screen. The installed app asks for the Mac mini's code once more.",
			);
		tips.push(
			"While it listens, keep AllKnowing on screen. A phone stops the microphone when the screen locks or you switch apps.",
		);
		tips.push("Listening sends about 115 MB of sound an hour, so use Wi-Fi where you can.");
		return el(
			"ul",
			{ class: "small-text muted", style: "margin:0;padding-left:18px" },
			tips.map((t) => el("li", null, t)),
		);
	}
	// The Mac mini's own speech models, for recordings: fetched once, then free to use.
	let speechTimer = 0;
	function speechBlock(st) {
		const l = st.local;
		clearTimeout(speechTimer);
		if (!l || l.state === "off") return null;
		const title = el(
			"span",
			{ class: "small-text", style: "font-weight:600" },
			"Recordings, turned into text for free",
		);
		const box = el("div", { class: "stack", style: "gap:4px" }, title);
		if (l.state === "ready") {
			const mins = Math.max(1, Math.round((Number(l.perHour) || 1800) / 60));
			box.append(
				el(
					"span",
					{ class: "small-text muted" },
					`Ready. Three free speech models on this Mac mini hear every recording you import and check each other, so it costs nothing and the audio stays here. An hour of recording takes about ${mins} minutes.`,
				),
			);
			return box;
		}
		if (l.state === "error") {
			const again = el("button", { type: "button", class: "btn small" }, "Try again");
			again.addEventListener("click", async () => {
				again.disabled = true;
				await hubFetch("/api/speech/setup", { method: "POST" }).catch(() => null);
				refreshStatus();
			});
			box.append(
				el("span", { class: "small-text" }, l.error || "The speech models aren't set up."),
				el("div", { class: "row" }, again),
			);
			// What the engine said, for whoever is asked to look into it.
			if (l.detail)
				box.append(
					el(
						"span",
						{ class: "small-text muted", style: "word-break:break-word" },
						`Details: ${l.detail}`,
					),
				);
			return box;
		}
		const pct = Math.round((Number(l.progress) || 0) * 100);
		const gb = l.bytes ? ` of ${(l.bytes / 1e9).toFixed(1)} GB` : "";
		box.append(
			el(
				"span",
				{ class: "small-text muted", role: "status" },
				l.state === "checking"
					? "Trying the speech models out on this Mac mini…"
					: l.state === "getting"
						? `Fetching the free speech models, once: ${pct}%${gb}${l.item ? ` (${l.item})` : ""}. Recordings can be imported when it's done.`
						: "Getting ready to fetch the free speech models…",
			),
		);
		// While it's under way the box keeps itself up to date.
		speechTimer = setTimeout(() => {
			if (cardEl && cardEl.isConnected) refreshStatus();
		}, 4000);
		return box;
	}
	// Claude on the Mac mini: through the owner's Claude plan (Claude Code there), or an API key.
	// What the last Check of Claude Code on the Mac mini said. Checking refreshes the box, which draws it
	// afresh, so the answer is kept here and shown for a minute in place of the usual line.
	let planNote = null;
	function hubClaudeBlock(st) {
		const via = st.claudeVia === "key" ? "key" : "plan";
		const choose = (value) => async () => {
			planNote = null;
			try {
				const res = await hubOk("/api/keys", {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ claudeVia: value }),
				});
				hub.status = { ...hub.status, ...(await res.json()) };
			} catch {
				/* the Mac mini kept the old choice */
			}
			tell(missing());
			redrawCard();
		};
		const radio = (value, label) =>
			el(
				"label",
				{ class: "check" },
				el("input", {
					type: "radio",
					name: "akClaudeOn",
					value,
					checked: via === value,
					onchange: choose(value),
				}),
				label,
			);
		const head = el(
			"div",
			{ class: "field" },
			el("span", { class: "label" }, "Claude"),
			el(
				"div",
				{ class: "stack", style: "gap:6px" },
				radio("plan", "Through your Claude plan, with Claude Code on the Mac mini: nothing extra to pay"),
				radio("key", "With a Claude API key: pay as you go"),
			),
		);
		if (via === "key")
			return [
				head,
				hubKeyField(
					"akHubClaude",
					"Claude API key",
					"claudeKey",
					!!st.claudeKeySaved,
					el(
						"span",
						null,
						"Writes the summaries, reads and “what to say”. From ",
						link("https://console.anthropic.com/settings/keys", "console.anthropic.com"),
						", pay as you go. It sees what was said and your notes.",
					),
					testClaude,
				),
			];
		const p = st.plan || null;
		const apiAuth = !!p && /api|console/i.test(p.authMethod || "");
		const line = !p
			? "The Mac mini hasn't checked Claude Code yet. Tap Check."
			: p.running === false
				? "The Mac mini's link to Claude Code isn't running. Tap “Get the latest version” below, or run the install line on the Mac mini again."
				: !p.found
					? "Claude Code isn't installed on the Mac mini. In Terminal there, run: curl -fsSL https://claude.ai/install.sh | bash   then: claude auth login --claudeai"
					: !p.loggedIn
						? "Claude Code on the Mac mini isn't signed in. In Terminal there, run: claude auth login --claudeai"
						: apiAuth
							? "Claude Code on the Mac mini is signed in with an API account, so it would bill the API. In Terminal there, run: claude auth logout   then: claude auth login --claudeai"
							: `Ready: Claude Code${p.version ? ` ${p.version}` : ""} on the Mac mini, signed in with your plan.`;
		const noted = planNote && Date.now() - planNote.at < 60000 ? planNote.text : "";
		const status = el("span", { class: "small-text", role: "status" }, noted || line);
		const check = el("button", { type: "button", class: "btn small ghost" }, "Check");
		check.addEventListener("click", async () => {
			check.disabled = true;
			planNote = { text: "Checking…", at: Date.now() };
			status.textContent = planNote.text;
			await refreshStatus();
			planNote = { text: await testClaude(), at: Date.now() };
			redrawCard();
		});
		return [
			head,
			el(
				"div",
				{ class: "stack", style: "gap:6px" },
				el(
					"p",
					{ class: "small-text muted", style: "margin:0" },
					"Writes the summaries, reads and “what to say” from your plan's usage, through Claude Code on the Mac mini. Updates every 30 seconds in a long meeting use a fair bit of it.",
				),
				el("div", { class: "row" }, status, check),
			),
		];
	}
	function hubCard() {
		const st = hub.status || {};
		const head = el(
			"div",
			{ class: "card-head" },
			el("h2", null, "Mac mini"),
			el(
				"span",
				{ class: "muted small-text" },
				hub.state === "ok"
					? "Connected"
					: hub.state === "down"
						? "Not reachable"
						: hub.state === ""
							? "Connecting…"
							: "Not connected",
			),
		);
		const body = el("div", { class: "form" });
		if (!window.isSecureContext)
			body.append(el("div", { class: "banner" }, el("span", null, insecureNote())));
		if (hub.state === "")
			body.append(el("p", { class: "small-text muted" }, "Connecting to your Mac mini…"));
		else if (hub.state === "down") {
			const again = el("button", { type: "button", class: "btn small" }, "Try again");
			again.addEventListener("click", () => refreshStatus());
			body.append(
				el("p", { class: "small-text" }, hubMissing()),
				el("div", { class: "row" }, again),
			);
		} else if (hub.state !== "ok") {
			body.append(
				el(
					"p",
					{ class: "small-text muted" },
					hub.state === "locked"
						? hubMissing()
						: "Your meetings are kept on your Mac mini. Enter its code once to see them here and to add to them.",
				),
				pairForm(),
			);
		} else {
			const code = st.code || hub.code;
			const L = st.links || {};
			const pairLink = `${L.ts || L.lan || location.origin}/#pair=${code}`;
			// Once Claude and the speech key are in, the details fold away so the box doesn't push everything
			// else down a phone screen. The speech key counts even where this device doesn't use Soniox, because
			// the phones do (unless this device says never).
			const ready = !!(st.claude && (st.speech || sonioxWhere() === "never"));
			const parts = [];
			const models = speechBlock(st);
			if (models && (st.local || {}).state !== "ready") body.append(models);
			body.append(
				el(
					"p",
					{ class: "small-text muted" },
					ready
						? "Every device you connect sees the same meetings. The Mac mini asks Claude for you and keeps the speech key, handing out a one-use key each time a device starts listening with Soniox."
						: "Every device you connect sees the same meetings, and the keys stay on the Mac mini: it asks Claude for you, and hands out a one-use speech key each time a device starts listening.",
				),
			);
			parts.push(
				...hubClaudeBlock(st),
				hubKeyField(
					"akHubSpeech",
					"Speech key (Soniox)",
					"speechKey",
					!!st.speech,
					el(
						"span",
						null,
						"Soniox turns sound into words and tells the voices apart, about US$0.12 an hour. It listens on the devices chosen below (phones, to start with); the others use the browser's own speech recognition, free. Recordings you import don't need it: the Mac mini's own free models do those. From ",
						link("https://console.soniox.com", "console.soniox.com"),
						". It hears the audio.",
					),
					testSpeech,
				),
				listenChoice(),
				el(
					"div",
					{ class: "two" },
					modelField("akQuick", "Model for “Fast” and “What should I say?”", "quick"),
					modelField("akThorough", "Model for “Thorough”, plans and minutes", "thorough"),
				),
				...(models && (st.local || {}).state === "ready" ? [models] : []),
				linksBlock(st),
				el(
					"div",
					{ class: "stack", style: "gap:4px" },
					el(
						"span",
						{ class: "small-text", style: "font-weight:600" },
						"Connect another device",
					),
					el(
						"div",
						{ class: "row" },
						el(
							"span",
							{ class: "small-text" },
							"Open a link above on it and enter ",
							el("code", null, code),
						),
						copyButton(code, "Copy code"),
						copyButton(pairLink, "Copy pairing link"),
					),
				),
				updateBlock(st),
				el(
					"p",
					{ class: "small-text muted" },
					st.backup && st.backup.last
						? `The Mac mini keeps a copy of every note each day (last one ${st.backup.last}, in the AllKnowing folder's backups). Outlook and Teams are in the claude.ai version.`
						: "The Mac mini keeps a copy of every note each day, in the AllKnowing folder's backups. Outlook and Teams are in the claude.ai version.",
				),
				hubTips(),
			);
			if (ready)
				body.append(
					el(
						"details",
						{ class: "small-text" },
						el("summary", null, "Keys, links, other devices and updates"),
						el("div", { class: "form", style: "margin-top:10px" }, parts),
					),
				);
			else body.append(...parts);
		}
		return el("div", { class: "card" }, head, body);
	}

	window.claude = {
		standalone: true,
		hub: HUB,
		version: VERSION,
		savedWhere: HUB ? "Saved on your Mac mini" : "",
		use: async (name) => {
			if (!HUB) return { sample, dictation, downloads }[name] || null;
			await hubStart();
			return (
				{ sample, dictation, downloads, db: hubDb, user: hubUser, transcribe }[name] || null
			);
		},
		homeCard: () => {
			if (!HUB) return homeCard();
			cardEl = hubCard();
			return cardEl;
		},
		get notice() {
			return missing();
		},
	};
	lastTold = missing();
})();
