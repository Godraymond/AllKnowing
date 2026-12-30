# Browser tests for the assistant page

These run `assistant/index.html` in real Chrome against a stand-in for claude.ai's runtime
(`stand-in.js`). They are not part of CI: they need Chrome and `playwright-core`.

```
npm i --no-save playwright-core
node assistant/browser-tests/drops.cjs      # listening that stops by itself: the record, the bar, the sound, click to resume, the hourly renewal
node assistant/browser-tests/backup.cjs     # the backup recording: set-up, a drop, playback, download, expiry, failures
node assistant/browser-tests/calendar.cjs   # the question when a calendar meeting starts
node assistant/browser-tests/tour.cjs       # a walk through the everyday flows; prints what it saw as OBS lines
```

`tour.cjs` is for comparing two versions of the page: run it once as it is and once with
`PAGE_ROOT=<a folder holding the other index.html>`, and diff the two outputs. On 30 Dec 2026 the page
before and after the capture work gave the same lines.

`CHROME=/path/to/chrome` picks the browser (default `/usr/bin/google-chrome`).

What they are and aren't:

- `stand-in.js` follows the capability types: `dictation.start()` is refused with `no_gesture` unless it
  is called inside a real click or key press, `start()` while the last session is finishing waits for
  it, and a stop arrives as `idle` with a reason. The tests drive it with `window.__dict.say()`,
  `.drop(reason)` and `.failStart`.
- `backup.cjs` uses Chrome's stand-in microphone (a beeping tone) with the page's real `MediaRecorder`
  and real IndexedDB. The microphone's first-use consent (refuse, then reload the page) is imitated in
  the test; a hidden window is imitated by changing `document.visibilityState`, because test libraries
  keep every tab "visible".
- A really hidden tab was tried once by driving Chrome over its debugging port: a tab in the
  background for 7 minutes went on handing over a piece of recording every second and saving it.
- Not covered by any of this: claude.ai itself, the Claude desktop app, a real microphone, and whether
  the window counts as hidden when a call covers it. The page's own "Check this device" answers those
  on the device.
