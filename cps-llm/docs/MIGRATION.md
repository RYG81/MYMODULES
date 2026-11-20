# Migrating from CinePrompt Studio's `src/lib`

> **Optional reading.** This is the only document in the folder that mentions the
> source project. If you are starting a new app, skip it — `README.md` and
> `docs/API.md` are all you need. Delete this file when you copy the folder out.

This maps the app's provider/LLM functions to `cps-llm`. The behavior is the same; the difference is that **every environment dependency is injected** instead of read from `import.meta.env` / `localStorage` / `location`.

## Side-by-side

| App (`src/lib/providers.js`, `src/lib/ollama.js`) | `cps-llm` | Notes |
| --- | --- | --- |
| `PROVIDERS` | `PROVIDERS` | Same 20 ids and base URLs. In the module `base` is a **string**, not a function. |
| `PROVIDER_UI` | `PROVIDER_UI` | Identical metadata. |
| `DEV_PROXY_BY_HOST` | `DEV_PROXY_BY_HOST` | Identical. |
| `LOCAL_PRESETS` | `LOCAL_PRESETS` | Identical. |
| `ENV` (reads `import.meta.env`) | `createEnvConfig(env)` | Pass the env object explicitly. |
| `providerConfig(p)` (reads `localStorage`) | `client.config(p)` / `createStorageConfig(storage)` | Pure resolution; `config()` also applies dev-proxy mapping. |
| `devProxyBase(base)` (reads `import.meta.env.DEV` + `location`) | `devProxyBase(base, { dev, origin, proxies })` | Pure function. |
| `classifyHttpError` | `classifyHttpError` | Same action lines (host-specific hint wording differs slightly). |
| `applyFreeFilter(p, fetched)` | `applyFreeFilter(p, fetched, providers?)` | Same algorithm; fallback never blanks the list. |
| `fetchProviderModels(p)` | `client.listModels(p)` | Returns `string[]`; one waited 429 retry; Ollama via `/api/tags`. |
| `streamOpenAIChat(cfg, model, messages, temp, opts)` | `client.streamChat({ provider, model, messages, temperature, maxTokens, json, signal })` | Yields content deltas; `onDone`/`onThinking` replace reliance on the logger for metadata. |
| `streamChat(base, model, messages, temp, opts)` (ollama.js) | `client.streamChat({ provider: 'ollama', … })` | Same NDJSON handling, `message.thinking` captured, usage from `eval_count` / `total_duration`. |
| `testProviderModel(conn, model)` | `client.testModel({ provider, model })` | Same one-token payload; returns a result object rather than throwing on network failure. |
| `acquireBaseSlot` / `enqueueBase` (module-level maps) | `client.acquireBaseSlot` / `client.enqueueBase` | Per-client queue maps instead of module globals. |
| `logger` import from `./logger.js` | `logger` option | Accepts a `cps-logger` instance or any `{ info, warn, error, llmReq, llmRes }`. |

## Before / after

### App

```js
import { fetchProviderModels, providerConfig, streamOpenAIChat, testProviderModel } from './lib/providers.js'

const cfg = providerConfig('groq')          // reads localStorage + import.meta.env
const names = await fetchProviderModels('groq')
const stream = streamOpenAIChat(cfg, names[0], messages, 0.7, { json: true, maxTokens: 800 })
let acc = ''
for await (const d of stream) acc += d
```

### Portable module

```js
import { createLLMClient, createStorageConfig } from './lib/cps-llm/index.js'

const llm = createLLMClient({
  getConfig: createStorageConfig(localStorage),           // explicit
  logger: logs,                                          // cps-logger instance
  dev: import.meta.env.DEV, origin: location.origin,      // explicit
})
const names = await llm.listModels('groq')
const result = await llm.chat({
  provider: 'groq', model: names[0], messages, temperature: 0.7,
  json: true, maxTokens: 800,
})
// result.content · result.thinking · result.usage · result.finish · result.ms
```

### React

The app wires `conn`, `setModel`, `detect` and `toast` through `App.jsx` → `SettingsModal`. In another project, replace that with the hooks:

```jsx
<LLMProvider client={llm}>
  <MySettings />   {/* useModels, useModelTest, useChat */}
</LLMProvider>
```

## Behavioral parity

In the source repository only, `node scripts/module-parity.mjs` (a repo-level, optional script — **not** part of this folder) asserts:

* identical provider ids, base URLs, `keyName`, `needsKey`, `freeOnly`, `minGapMs`;
* identical `PROVIDER_UI`, `DEV_PROXY_BY_HOST`, `LOCAL_PRESETS`;
* identical `devProxyBase` behavior outside dev;
* identical `classifyHttpError` action lines for 401/403/404/429/5xx/other;
* identical `applyFreeFilter` results (including the naming-drift fallback);
* byte-identical one-token `testModel` / `testProviderModel` request (endpoint, payload, bearer key);
* identical ring-buffer record shape and `llmReq` / `llmRes` line formats.

If you keep this folder inside that repository and fix a bug in the app's provider layer, mirror it here (or vice versa) — the parity script tells you which side is behind. Outside that repository there is nothing to compare against.

## What is deliberately NOT ported

* **App-specific prompt/chain/template logic** — `syscompose.js`, `chainplan.js`, `offline.js`, `contracts.js`, `fitctx.js`. This module only moves bytes to and from an LLM.
* **Vision / contact-sheet frame reading** (`ollama.js` `readImage`, `readImageGroup`) — those are app features. You can build them on `client.enqueueBase` + `fetchImpl` if needed.
* **The Settings UI** — `SettingsModal.jsx` is app UI. `PROVIDER_UI` gives you the data to build your own picker.
* **Window fitting / output-cap estimation** (`fitctx.js`) — pass `maxTokens` explicitly.
