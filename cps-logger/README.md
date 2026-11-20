# cps-logger

> Portable, zero-dependency log capture: a bounded ring buffer, console/error/fetch
> mirroring, **full** LLM request/response logs (content *and* reasoning), a
> downloadable text report, and optional React hooks. One folder, no build step.

**No dependencies. No globals at import time.** Works in a browser, Node, a worker and SSR. The core entry has no React import; `src/react.js` is optional and written without JSX.

---

## Contents

- [Why this exists](#why-this-exists)
- [Install](#install)
- [Quick start](#quick-start)
- [Quick start — React](#quick-start--react)
- [Full LLM traffic logging](#full-llm-traffic-logging)
- [Console / errors / fetch capture](#console--errors--fetch-capture)
- [Ring buffer & subscriptions](#ring-buffer--subscriptions)
- [Text export & download](#text-export--download)
- [Multiple instances & SSR](#multiple-instances--ssr)
- [Use with cps-llm](#use-with-cps-llm)
- [Testing](#testing)
- [Full reference](#full-reference)

---

## Why this exists

CinePrompt Studio needed a log you could hand over verbatim when a generation went wrong: every console line, every unhandled error, every fetch, and the **entire** LLM request and response — including the reasoning stream of models that emit `message.thinking` instead of `content`. The result was a singleton tied to `window` and the global `console`.

`cps-logger` is the same behavior as an isolated, injectable instance:

| The app did | The module does |
| --- | --- |
| one module-level buffer for the whole app | `createLogger()` → an isolated instance per app/tenant/test |
| patched the global `console` at import time | `installLogCapture()` on demand, `uninstallLogCapture()` to restore |
| `document.createElement('a')` unconditionally | `downloadLogs()` returns text when there is no DOM |
| `performance.now()` unconditionally | falls back to `Date.now()` |
| `window.addEventListener('error', …)` unconditionally | guarded, opt-in, and removable |

---

## Install

```bash
# run from the folder that CONTAINS cps-logger (i.e. `packages/` in this repo)
cp -r cps-logger ../my-app/src/lib/
```

```js
import { createLogger } from './lib/cps-logger/index.js'
// or, if installed as a package: import { createLogger } from 'cps-logger'
// React hooks: './lib/cps-logger/src/react.js'  or  'cps-logger/react'
```

`react >=18` is an **optional** peer dependency, needed only for the `…/react` entry.

### Taking this folder elsewhere — checklist

The folder is **self-contained**: no file in it imports anything outside it, and nothing in it references the parent repository. `test.mjs` enforces that (a "take-and-go" check fails if anyone adds an escaping import). You do **not** need the sibling `cps-llm/` folder.

```
cps-logger/
├── README.md            ← start here (this file)
├── LICENSE              ← MIT, ready to publish
├── CHANGELOG.md
├── package.json         ← exports map, npm test
├── index.js             ← framework-free entry
├── src/{logger,react}.js
├── docs/API.md
├── examples/{vanilla.mjs,react.jsx}
└── test.mjs             ← 17 checks, zero dependencies
```

1. `cp -r cps-logger <your-app>/src/lib/`
2. `cd cps-logger && npm test` — 17 checks, no install needed (the optional React check skips itself when React is absent).
3. `node examples/vanilla.mjs` — runnable offline demo.
4. Import `index.js` (or `src/react.js` for hooks). Nothing else to wire up.

---

## Quick start

```js
import { createLogger, installLogCapture } from './lib/cps-logger/index.js'

// One-line drop-in: the ready-made singleton
installLogCapture()                 // mirrors console + errors + fetch
console.info('app ready')           // devtools AND the ring buffer

// Or an isolated instance (recommended for apps/tests)
const logs = createLogger({ label: 'My app', maxEntries: 2000 })
logs.installLogCapture()
logs.logger.info('boot', 'ready')
logs.logger.warn('ui', 'slow render', { ms: 812 })

const records = logs.getLogs()      // [{ n, ts, ms, level, tag, msg }, …]
const text = logs.logText({ build: '1.2.3' })   // downloadable report
logs.downloadLogs()                 // triggers a .txt download (or returns text in SSR)
```

Add `window.cpsLogs` (or your own `globalName`) for debugging from devtools:

```js
window.cpsLogs.get()        // records
window.cpsLogs.text()       // report
window.cpsLogs.download()   // save it
window.cpsLogs.clear()      // empty the buffer
```

---

## Quick start — React

```jsx
import React, { useMemo } from 'react'
import { createLogger } from './lib/cps-logger/index.js'
import { LoggerProvider, useLogStream, useLogCounts, useLogText } from './lib/cps-logger/src/react.js'

function LogPanel() {
  const records = useLogStream({ tail: 100 })
  const counts = useLogCounts()
  const text = useLogText({ meta: { route: 'studio' } })
  return (
    <div>
      <span>{counts.error} errors · {counts.warn} warnings</span>
      <button onClick={() => navigator.clipboard.writeText(text)}>Copy log</button>
      {records.map((r) => <div key={r.n}><code>{r.level}</code> {r.msg}</div>)}
    </div>
  )
}

export default function App() {
  const logs = useMemo(() => createLogger({ label: 'My React app' }), [])
  return <LoggerProvider value={logs}><LogPanel /></LoggerProvider>
}
```

`useLogStream` re-renders only on new matching records (optional `level` filter); `useLogText` recomputes the report on every new record. Hooks fall back to the default singleton if no provider is present.

---

## Full LLM traffic logging

`logger.llmReq` / `logger.llmRes` write **complete, untruncated** bodies into collapsed, colour-badged console groups, and a one-line summary into the ring buffer:

```js
logs.logger.llmReq('groq', 'https://api.groq.com/openai/v1/chat/completions', {
  model: 'gpt-oss-20b',
  messages: [{ role: 'system', content: veryLongSystemPrompt }, { role: 'user', content: userText }],
  temperature: 0.7, max_tokens: 800,
})

logs.logger.llmRes('groq', 'https://api.groq.com/openai/v1/chat/completions', {
  content: fullAnswer,
  thinking: fullReasoningStream,    // reasoning models
  usage: { prompt_tokens: 4938, completion_tokens: 1500, total_tokens: 6438, total_ms: 26872 },
  finish: 'length', ms: 26875,
})
```

Console output:

```
CPS GROQ ↑ gpt-oss-20b  22348 chars     (expandable — every message in FULL)
CPS GROQ ↓ 26875ms 0 chars · think 1500 chars · length
   Content  (full)
   Thinking (full)
   Tokens   prompt=4938 completion=1500 total=6438 · gen 26872ms
```

Ring-buffer lines:

```
↑ groq/gpt-oss-20b @ … — 2 messages, 22348 chars
↓ groq 26875ms, 0 chars, think 5011 chars — tokens 4938/1500 (total 6438), finish=length
```

That second case is the important one: a reasoning model can burn the whole output cap on `thinking` and return **zero content**. Without the `Thinking` group there is literally nothing to inspect. `cps-logger` never trims it.

---

## Console / errors / fetch capture

`installLogCapture(overrides?)` is idempotent and opt-in per concern:

```js
logs.installLogCapture({
  captureConsole: true,   // console.log/info/warn/error/debug → ring buffer (devtools output preserved)
  captureErrors: true,    // window 'error' + 'unhandledrejection'
  captureFetch: true,     // every fetch: method, URL, status, duration, network errors
  exposeGlobal: true,     // window.cpsLogs
  globalName: 'myAppLogs',
})
logs.uninstallLogCapture()   // restores console methods, fetch and listeners
```

Records use tags `console`, `window`, `promise`, `fetch` and `boot`. `logs.installed` reports the state. Call it once at app boot (e.g. in `main.jsx`); in SSR simply skip it — the module guards `window`/`document`.

---

## Ring buffer & subscriptions

```js
const off = logs.onLog((rec) => {
  // { n, ts, ms, level, tag, msg }
  if (rec.level === 'error') sendToSentry(rec)
})
off()                        // unsubscribe

logs.getLogs()               // snapshot (newest last), bounded by maxEntries
logs.counts()                // { debug, info, warn, error }
logs.clearLogs()             // empties; leaves one 'cleared' record
```

Values are formatted: strings pass through, `Error` keeps name/message/stack, functions become `[fn name]`, objects are JSON-stringified and capped at `formatLimit` (default 1200 chars) **for the record only** — LLM console groups always contain the full text.

---

## Text export & download

```js
const text = logs.logText({ userId: '42', build: '1.2.3' })
```

```
# My app
generated : 2026-11-16T…
userAgent : …
url       : …
userId    : 42
build     : 1.2.3
entries   : 128 ({"debug":…})
------------------------------------------------------------------------------
0001 +      0ms INFO  [boot] ready
0002 +    812ms WARN  [ui]   slow render {"ms":812}
…
```

`downloadLogs(filename?)` creates a Blob and clicks a temporary anchor; outside a DOM it just returns the same text, so it is safe to call from a server action or a test.

---

## Multiple instances & SSR

* Every `createLogger()` has its own buffer, listeners, sequence and capture state. Two instances never pollute each other.
* The module touches **no** `window`, `document`, `localStorage`, `location` or `import.meta` at import time.
* `performance.now()` → `Date.now()` fallback; `navigator`/`location` are reported as `n/a` in `logText` when absent.
* Console groups work before `installLogCapture()` too (they use the injected `console` sink), which makes SSR and unit tests quiet and predictable. Pass a fake sink in tests:

```js
const calls = []
const logs = createLogger({ console: {
  log: (...a) => calls.push(a), info() {}, warn() {}, error() {}, debug() {},
  groupCollapsed() {}, groupEnd() {},
} })
```

* The default singleton (`logger`, `log`, `getLogs`, `installLogCapture`, …) is exported for one-line drop-in use; prefer a factory instance in libraries and tests.

---

## Use with cps-llm

The optional **`cps-llm`** module (a separate, independent folder) never writes to `console`; it calls an injected logger. A `cps-logger` instance satisfies that contract directly:

```js
import { createLogger } from './lib/cps-logger/index.js'
import { createLLMClient } from './lib/cps-llm/index.js'   // only if you copied that folder too

const logs = createLogger({ label: 'My app' })
const llm = createLLMClient({ logger: logs, getConfig: () => ({ key: '' }) })
```

Every streaming request/response, every `testModel` raw response and every 429 retry is then visible in `logs.getLogs()` / `logText()` / the console groups — without either module importing the other. `cps-logger` is equally useful on its own, with no LLM at all.

---

## Testing

```bash
cd cps-logger
npm test             # 17 checks, zero dependencies, no install needed
node examples/vanilla.mjs
```

The tests use a fake console sink and never need a DOM or network. The only optional external import is React (for a hook-render smoke check); when React is absent that one check skips itself and the suite reports 16. No install is needed either way. A **take-and-go** assertion scans every code file in the folder and fails if any relative import escapes it — so this folder can never silently grow a dependency on the parent repo.

---

## Full reference

[docs/API.md](docs/API.md) — every option, method, hook, record shape and console-group detail.

See also [examples/vanilla.mjs](examples/vanilla.mjs) and [examples/react.jsx](examples/react.jsx).
