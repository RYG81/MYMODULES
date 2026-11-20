# Portable modules

Two **self-contained** ESM modules extracted from CinePrompt Studio. Copy a folder into any React (or plain JS) project — each one has no imports outside itself, no build step, no `import.meta.env`, no `localStorage`, no `location`, and no framework globals at import time.

**The app's own code is untouched.** Nothing under `src/` imports these folders; they are standalone deliverables for future projects, not a refactor of this one. The only repo-level extra is an optional parity script (`scripts/module-parity.mjs`), which you can delete when you take the folders elsewhere.

| Folder | What it is | React needed? |
| --- | --- | --- |
| [`cps-llm/`](cps-llm/README.md) | The whole AI/LLM API layer: provider registry, model lists, streaming (OpenAI-compatible SSE + Ollama NDJSON), rate-limit queue, waited 429 retries, actionable errors, reasoning/thinking capture, one-token model verification | Optional — only for `cps-llm/react` |
| [`cps-logger/`](cps-logger/README.md) | Log capture: bounded ring buffer, console/error/fetch mirroring, **full** LLM request/response logs (content + thinking), text export, optional React hooks | Optional — only for `cps-logger/react` |

Each folder works **alone**. They compose (pass a logger instance into the LLM client) but neither imports the other — a structural test inside each `test.mjs` fails if any code file ever grows an escaping import.

---

## Take one folder

```bash
cp -r packages/cps-llm   ../my-app/src/lib/
# and/or
cp -r packages/cps-logger ../my-app/src/lib/
```

```js
import { createLLMClient } from './lib/cps-llm/index.js'        // core: no React
import { LLMProvider }     from './lib/cps-llm/src/react.js'     // optional hooks
import { createLogger }    from './lib/cps-logger/index.js'
import { useLogStream }    from './lib/cps-logger/src/react.js'
```

If installed as a package (`npm install ./packages/cps-llm`), each folder's `package.json` exposes subpath entries: `cps-llm`, `cps-llm/react`, `cps-llm/providers`, `cps-llm/client` and `cps-logger`, `cps-logger/react`. React is an **optional** peer dependency — the core entries run in Node, workers and SSR without it.

Inside each folder:

| File | Purpose |
| --- | --- |
| `README.md` | Standalone guide — start here |
| `LICENSE` | MIT, ready to publish |
| `CHANGELOG.md` | Version history |
| `package.json` | exports map + `npm test` |
| `index.js` | Framework-free entry point |
| `src/` | Implementation |
| `docs/` | Full API / provider / migration reference |
| `examples/` | Runnable vanilla + React snippets |
| `test.mjs` | Zero-dependency test suite incl. the take-and-go structure check |

```bash
cd cps-llm && npm test && node examples/vanilla.mjs     # 22 checks
cd ../cps-logger && npm test && node examples/vanilla.mjs # 17 checks
```

No `npm install` is needed for either test suite (the optional React render check skips itself when React is absent).

---

## Optional: use both together

Only if you copy **both** folders. `cps-llm` never writes to `console`; it calls an injected logger. A `cps-logger` instance satisfies that contract directly:

```jsx
import React, { useMemo } from 'react'
import { createLogger } from './lib/cps-logger/index.js'
import { createLLMClient } from './lib/cps-llm/index.js'
import { LLMProvider, useChat, useModels, useModelTest } from './lib/cps-llm/src/react.js'
import { LoggerProvider, useLogStream } from './lib/cps-logger/src/react.js'

const logs = createLogger({ label: 'My app' })
const client = createLLMClient({
  logger: logs,                                      // FULL ↑/↓ LLM traffic
  getConfig: () => ({ key: '' }),                   // keyless provider, e.g. OVHcloud
})

function Panel() {
  const { models, reload } = useModels('ovh')
  const { text, streaming, send } = useChat()
  const { result, test } = useModelTest()
  const recent = useLogStream({ tail: 50 })
  return (
    <div>
      <button onClick={reload}>Refresh models</button>
      {models.map((m) => <button key={m} onClick={() => test(m, 'ovh')}>⚡ {m}</button>)}
      <button onClick={() => send({ provider: 'ovh', model: models[0], messages: [{ role: 'user', content: 'ping' }] })}>
        {streaming ? 'Streaming…' : 'Send'}
      </button>
      <pre>{text}</pre>
      <pre>{result && result.status}</pre>
      <small>{recent.length} log records</small>
    </div>
  )
}

export default function App() {
  return <LoggerProvider value={logs}><LLMProvider client={client}><Panel /></LLMProvider></LoggerProvider>
}
```

A **plain object** works as the logger too, so `cps-llm` needs no sibling at all:

```js
createLLMClient({ logger: { llmReq: console.log, llmRes: console.log } })
```

---

## Why two modules

* **`cps-llm` owns the network.** It never writes to `console` on its own, so it works in a worker, server action or CLI.
* **`cps-logger` owns visibility.** It never talks to a network, so it is useful in a project with no LLM at all.
* Both are **factory-first** (`createLLMClient`, `createLogger`) for isolated instances per tenant, tab or test, and both export a ready-made singleton for one-line drop-in use.

---

## Repo-level tooling (not part of the modules)

`scripts/module-parity.mjs` is an **optional** guard for the source repository. It compares the app's own `src/lib` provider registry, error wording, one-token test payload and log line formats against the portable modules, so a change to one side does not silently leave the other behind:

```bash
node scripts/module-parity.mjs     # 11 checks
```

It imports `src/lib` and both folders, so it obviously does **not** travel with a copied folder. Nothing inside either module references it. The app's regression suite is unchanged.

---

## Folder map

```
packages/
├── README.md                     ← this file (repo-level index)
├── cps-llm/
│   ├── README.md                 ← standalone guide
│   ├── LICENSE · CHANGELOG.md
│   ├── docs/API.md               ← every export, signature, return value
│   ├── docs/PROVIDERS.md         ← provider table, CORS/dev proxy, custom providers
│   ├── docs/MIGRATION.md         ← optional: coming from the app's src/lib
│   ├── examples/                 ← vanilla + React runnable snippets
│   ├── index.js                  ← framework-agnostic entry
│   ├── src/client.js             ← the client
│   ├── src/providers.js          ← plain-data registry (edit this to add a provider)
│   ├── src/react.js              ← optional React hooks
│   ├── package.json
│   └── test.mjs                  ← 22 checks incl. take-and-go
└── cps-logger/
    ├── README.md
    ├── LICENSE · CHANGELOG.md
    ├── docs/API.md
    ├── examples/
    ├── index.js
    ├── src/logger.js
    ├── src/react.js
    ├── package.json
    └── test.mjs                  ← 17 checks incl. take-and-go
```
