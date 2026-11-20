# cps-llm

> A portable, zero-dependency LLM client for React apps (and any JS runtime).
> Streaming, a 20-provider registry, free-tier model lists, a per-base rate-limit
> queue, waited 429 retries, actionable errors, reasoning/thinking capture and
> one-token model verification — in one folder you can copy into another project.

**No dependencies. No globals. No JSX in the shipped code.** The core entry has no React import at all; the optional `src/react.js` bindings are written with `React.createElement` so they work without a JSX transform.

---

## Contents

- [Why this exists](#why-this-exists)
- [Install](#install)
- [Folder map](#folder-map)
- [Quick start — plain JS](#quick-start--plain-js)
- [Quick start — React](#quick-start--react)
- [Configuration](#configuration)
- [Streaming & reasoning](#streaming--reasoning)
- [Rate limits & retries](#rate-limits--retries)
- [Error handling](#error-handling)
- [Model verification](#model-verification)
- [Logging](#logging)
- [CORS & dev proxies](#cors--dev-proxies)
- [SSR / Next.js / workers](#ssr--nextjs--workers)
- [Registering a custom provider](#registering-a-custom-provider)
- [Testing](#testing)
- [Full reference](#full-reference)

---

## Why this exists

CinePrompt Studio's provider layer grew into a genuinely reusable piece: one streaming client for 20 free-tier gateways, a queue that stops tiny free tiers from 429-ing themselves, `Retry-After` handling, classified errors, full request/response logging (including the `thinking` stream of reasoning models) and a one-token "does this model actually work?" probe. All of it was tied to `import.meta.env`, `localStorage` and `location`, so no other app could use it.

`cps-llm` is that layer with **every environment dependency injected**:

| The app used | The module takes |
| --- | --- |
| `import.meta.env.VITE_…` | `createEnvConfig(env)` or your own `getConfig` |
| `localStorage` | `createStorageConfig(storage)` or your own `getConfig` |
| `location.origin` + `import.meta.env.DEV` | `{ dev, origin, devProxies }` |
| `src/lib/logger.js` singleton | `logger` option (any object, or a `cps-logger` instance) |
| global `fetch` | `fetchImpl` option |

---

## Install

Copy the folder:

```bash
# run from the folder that CONTAINS cps-llm (i.e. `packages/` in this repo)
cp -r cps-llm ../my-app/src/lib/
```

```js
import { createLLMClient } from './lib/cps-llm/index.js'
```

Or install the folder as a package (`npm install ./path/to/cps-llm`) and use the export map: `cps-llm`, `cps-llm/react`, `cps-llm/providers`, `cps-llm/client`. The optional peer dependency `react >=18` is only needed when you import `cps-llm/react`.

### Taking this folder elsewhere — checklist

The folder is **self-contained**: no file in it imports anything outside it, and nothing in it references the parent repository. `test.mjs` enforces that (a "take-and-go" check fails if anyone adds an escaping import). You can copy just `cps-llm/` — the sibling `cps-logger/` folder is optional.

```
cps-llm/
├── README.md            ← start here (this file)
├── LICENSE              ← MIT, ready to publish
├── CHANGELOG.md
├── package.json         ← exports map, npm test
├── index.js             ← framework-free entry
├── src/{client,providers,react}.js
├── docs/{API,PROVIDERS,MIGRATION}.md
├── examples/{vanilla.mjs,react.jsx}
└── test.mjs             ← 22 checks, zero dependencies
```

1. `cp -r cps-llm <your-app>/src/lib/`
2. `cd cps-llm && npm test` — 22 checks, no install needed (the optional React check skips itself when React is absent).
3. `node examples/vanilla.mjs` — runnable offline demo.
4. Import `index.js` (or `src/react.js` for hooks). Nothing else to wire up.
5. Delete `docs/MIGRATION.md` if you are not coming from the CinePrompt Studio app — it is the only doc that mentions the source project.

---

## Folder map

| File | Role |
| --- | --- |
| `index.js` | Framework-agnostic public entry |
| `src/client.js` | `createLLMClient`, pure helpers, config resolvers |
| `src/providers.js` | Plain-data registry — **edit this to add/remove a provider** |
| `src/react.js` | `LLMProvider`, `useLLM`, `useModels`, `useModelTest`, `useChat` |
| `docs/API.md` | Every export with signatures and return shapes |
| `docs/PROVIDERS.md` | Provider table, free tiers, CORS verdicts, custom providers |
| `docs/MIGRATION.md` | `src/lib/providers.js` → module mapping |
| `examples/` | Runnable vanilla + React snippets |
| `test.mjs` | 20 dependency-free checks |

---

## Quick start — plain JS

```js
import { createLLMClient } from './lib/cps-llm/index.js'

const llm = createLLMClient({
  getConfig: (id) => ({
    key: id === 'groq' ? process.env.GROQ_KEY : '',
  }),
})

// 1 · live model list (free-tier-filtered)
const models = await llm.listModels('groq')
console.log(models) // ['gpt-oss-120b', 'gpt-oss-20b', 'qwen3.8-27b']

// 2 · stream content deltas
for await (const delta of llm.streamChat({
  provider: 'groq',
  model: models[0],
  messages: [{ role: 'user', content: 'Write a haiku about rain.' }],
  temperature: 0.7,
  maxTokens: 256,
})) {
  process.stdout.write(delta)
}

// 3 · or collect the whole reply
const reply = await llm.chat({ provider: 'groq', model: models[0], messages: [{ role: 'user', content: 'ping' }] })
console.log(reply.content, reply.usage, reply.finish)
```

Ollama is just another provider id — no second client:

```js
const local = createLLMClient({ config: { ollama: { base: 'http://127.0.0.1:11434' } } })
for await (const d of local.streamChat({ provider: 'ollama', model: 'qwen3:8b', messages: [{ role: 'user', content: 'hi' }] })) {
  process.stdout.write(d)
}
```

---

## Quick start — React

```jsx
import React from 'react'
import { createLLMClient } from './lib/cps-llm/index.js'
import { LLMProvider, useChat, useModels, useModelTest } from './lib/cps-llm/src/react.js'

const client = createLLMClient({ getConfig: () => ({ key: '' }) }) // keyless: OVHcloud / Kilo / LLM7

function Composer() {
  const { models, status, reload } = useModels('ovh')
  const { text, thinking, streaming, error, send, abort } = useChat()
  const { result, testing, test } = useModelTest()

  return (
    <>
      <button onClick={reload}>↻ models ({status})</button>
      {models.map((m) => <button key={m} disabled={testing} onClick={() => test(m, 'ovh')}>⚡ {m}</button>)}
      {result && <p>{result.status === 'ok' ? `✓ verified in ${result.ms} ms` : `✕ ${result.error}`}</p>}
      <button onClick={() => send({ provider: 'ovh', model: models[0], messages: [{ role: 'user', content: 'ping' }] })}>Generate</button>
      {streaming && <button onClick={abort}>Stop</button>}
      {error && <p>{error}</p>}
      <pre>{text}</pre>
      {thinking && <details><summary>Reasoning</summary><pre>{thinking}</pre></details>}
    </>
  )
}

export default () => <LLMProvider client={client}><Composer /></LLMProvider>
```

`LLMProvider` also accepts `options` instead of `client` and creates one client with `useMemo`. Hooks can be given a `client` directly if you don't want a context at all.

---

## Configuration

`createLLMClient` resolves a config **per provider id** on every call:

```js
const client = createLLMClient({
  getConfig: (id, def) => ({
    base: 'https://my-gateway.example/v1',   // overrides def.base
    key: readKeyFor(id),                     // Bearer token; omit for keyless gateways
    headers: { 'X-App': 'my-app' },         // merged over def.headers
    minGapMs: 500,                           // overrides the provider's default gap
  }),
})
```

Three ready-made resolvers:

```js
import { createEnvConfig, createStorageConfig, combineConfig } from './lib/cps-llm/index.js'

// Vite / Next env → keys (cps_gemini_key → VITE_GEMINI_KEY, etc.)
createEnvConfig(import.meta.env)

// localStorage → keys + custom bases
createStorageConfig(window.localStorage)

// both, storage wins
const getConfig = combineConfig(createEnvConfig(import.meta.env), createStorageConfig(localStorage))
```

`client.config('groq')` returns the fully resolved `{ id, label, base, key, headers, minGapMs, needsKey, freeOnly, def }` — handy for a settings panel. Nothing is read implicitly: no `localStorage`, no `location`, no `import.meta.env` inside the module.

---

## Streaming & reasoning

`streamChat()` yields **content deltas only** (strings), so a JSON parser downstream never sees reasoning text. Thinking is captured separately:

```js
let thinking = ''
const reply = await llm.chat({
  provider: 'zai', model: 'glm-4.7-flash',
  messages: [{ role: 'user', content: 'Return JSON' }],
  onThinking: (t) => { thinking += t },     // every reasoning delta
  onDone: (r) => console.log(r.finish, r.usage, r.ms),
})
// reply.content  → model answer
// reply.thinking → full reasoning stream
```

If a reasoning model burns its whole output cap on thinking and returns **zero content**, the client logs a warning with the think-char count instead of silently handing you an empty string. Raise `maxTokens` or pick a non-reasoning model. See [docs/API.md](docs/API.md#streaming).

Both wire formats are supported:

| Provider | Wire | Endpoint |
| --- | --- | --- |
| OpenAI-compatible | SSE `data: {...}` / `[DONE]` | `<base>/chat/completions` |
| Ollama native | NDJSON lines | `<base>/api/chat` |

`delta.reasoning_content` / `delta.reasoning` and `message.thinking` are captured; `stream_options.include_usage` is sent when supported, and a server that rejects it gets one retry without it. Ollama servers that reject `num_predict` are retried without the cap.

---

## Rate limits & retries

Free tiers are tiny (Z.ai ≈ 1 concurrent request / ~1 rps, OVHcloud anonymous 2 RPM, LLM7 1 RPS, Aion 15 RPM, OpenRouter 20 RPM). Overlapping calls 429 **each other**. The client prevents that:

* **Whole-stream queue** — `acquireBaseSlot(base, minGapMs)` reserves a slot until the streaming body is fully consumed, not merely until `fetch()` resolves. `yield*` + `try/finally` releases on normal end, early `break`, errors and aborts; a 5-minute watchdog prevents a wedge.
* **Minimum gap** measured from the *end* of the previous request (`PROVIDERS[id].minGapMs`: Z.ai 1100 ms, LLM7 1000 ms, Aion 4000 ms).
* **Waited retries** — chat: up to `maxRetries` (default 3); model list and model test: up to 2. `Retry-After` is honored, capped at `retryCapMs` (default 30 s), floor 1.5 s. Waits hold the slot so nothing slips into the window.

Every client owns its own queue maps. If two parts of your app share one API key, create **one** client and pass it around (or use `LLMProvider`).

---

## Error handling

`classifyHttpError(status, raw, model, providerLabel)` returns one actionable line:

| Status | Says |
| --- | --- |
| 401 / 403 | key rejected → check your config |
| 404 | model not found → namespaced-id hint (NVIDIA `meta/…`, Z.ai `glm-…`) |
| 429 | rate-limited, already serialized + retried → fewer variants / switch provider |
| 5xx | provider-side → retry in a moment |
| other | `HTTP <n>` plus the raw body |

Failed streams throw an `Error` with that message; `testModel()` returns `{ ok:false, error }` rather than throwing. Non-JSON error pages and Gemini's array-of-errors bodies are handled.

---

## Model verification

`testModel({ provider, model })` sends the cheapest call any gateway can answer:

```jsonc
// OpenAI-compatible
{ "model": "…", "stream": false, "max_tokens": 1, "temperature": 0,
  "messages": [{ "role": "user", "content": "ping" }] }
// Ollama
{ "model": "…", "stream": false, "options": { "num_predict": 1, "temperature": 0 },
  "messages": [{ "role": "user", "content": "ping" }] }
```

Returns `{ ok:true, model, provider, ms, status, text, usage }` or `{ ok:false, error, ms, status, model, provider }`. An empty answer **still verifies** (a reasoning model may spend its one token on thinking); an HTTP-200 error body, an empty `choices` array or a non-JSON page does **not**. The full raw response is logged.

---

## Logging

The client never writes to `console`. Pass **any** object with `debug/info/warn/error/llmReq/llmRes`:

```js
const logger = {
  llmReq: (provider, endpoint, payload) => myLog('↑', provider, payload),
  llmRes: (provider, endpoint, r) => myLog('↓', provider, r.content, r.thinking, r.usage),
}
const llm = createLLMClient({ logger })
```

If you also copy the optional **`cps-logger`** folder, pass its `createLogger()` instance directly (the client accepts either a bare logger or `{ logger: {...} }`). No import of that folder exists anywhere inside `cps-llm`.

`logger.llmReq` / `logger.llmRes` receive the **full** request payload and the **full** response (content + thinking + usage + timing). No trimmed previews, no "see console" notes. Omit `logger` for a silent client.

---

## CORS & dev proxies

Eleven gateways do not send usable CORS headers (Z.ai, NVIDIA, DashScope, Aion, Cohere, Cloudflare Workers AI, Gonka, Kilo, LLM7, ModelScope, SiliconFlow). In a browser app they need a same-origin relay. The module maps them for you when `dev: true`:

```js
const llm = createLLMClient({ dev: true, origin: window.location.origin, getConfig })
// api.z.ai/api/paas/v4 → http://localhost:5174/zai
// api.cloudflare.com/client/v4/accounts/ABC/ai/v1 → http://localhost:5174/cf/client/v4/accounts/ABC/ai/v1
```

Your dev server must expose those paths (Vite example in [docs/PROVIDERS.md](docs/PROVIDERS.md#dev-proxy-recipe)). **OVHcloud, Gemini, Groq, OpenRouter and Mistral are browser-callable directly** and work from a static build. `devProxyBase(base, { dev, origin, proxies })` is exported as a pure function.

---

## SSR / Next.js / workers

* No `window`, `document`, `localStorage`, `location` or `import.meta.env` is touched at import time.
* `performance.now()` falls back to `Date.now()`.
* `fetchImpl` can be your server-side fetch (with auth/secrets); never put a key in a client bundle.
* `TextDecoder` and response `body.getReader()` are required for streaming (all modern runtimes have them). For environments without streams, use `testModel()` / `listModels()` which are non-streaming.
* `dev` should be `false` on the server — the proxy mapping is a browser-dev concern.

---

## Registering a custom provider

Edit `src/providers.js` (plain data, no code) or pass your own registry:

```js
import { createLLMClient } from './lib/cps-llm/index.js'
const llm = createLLMClient({
  providers: {
    myGateway: {
      label: 'My Gateway', short: 'Mine', needsKey: true,
      keyName: 'my_key', base: 'https://llm.internal/v1',
      freeOnly: ['my-model-free'], minGapMs: 250,
    },
  },
  getConfig: () => ({ key: 'sk-…' }),
})
const models = await llm.listModels('myGateway')
```

See [docs/PROVIDERS.md](docs/PROVIDERS.md) for the full table and CORS notes.

---

## Testing

```bash
cd cps-llm
npm test             # 22 checks, zero dependencies, no install needed
node examples/vanilla.mjs
```

The tests use a fake `fetch` and a fake stream reader. The only optional external import is React (for a hook-render smoke check); when React is absent that one check skips itself and the suite reports 21. No install is needed either way. A **take-and-go** assertion scans every code file in the folder and fails if any relative import escapes it — so this folder can never silently grow a dependency on the parent repo.

---

## Full reference

* [docs/API.md](docs/API.md) — every export, signature, option and return shape
* [docs/PROVIDERS.md](docs/PROVIDERS.md) — provider table, free tiers, CORS/dev-proxy recipe
* [docs/MIGRATION.md](docs/MIGRATION.md) — mapping from the app's `src/lib` functions
* [examples/vanilla.mjs](examples/vanilla.mjs), [examples/react.jsx](examples/react.jsx)
