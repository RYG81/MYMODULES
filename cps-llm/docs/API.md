# cps-llm — API reference

Every export is a named ESM export from `index.js` (or the subpath entries). Types below are JSDoc-style descriptions; the module ships plain JavaScript, no TypeScript build step.

---

## `createLLMClient(options?) → client`

Creates an isolated client. Each client owns its own queue maps — create **one** per shared API key.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `providers` | `Record<string, ProviderDef>` | `PROVIDERS` | Registry. Pass your own to replace or extend it. |
| `getConfig` | `(id, def) => Partial<Config>` | `null` | Resolves base/key/headers/minGap for an id. Called on every request. |
| `config` | `Record<string, Partial<Config>>` | `null` | Simpler alternative to `getConfig`; used only when `getConfig` is absent. |
| `logger` | `LoggerLike \| cps-logger instance` | `null` | Receives full LLM traffic. `null` = silent. |
| `fetchImpl` | `(url, init) => Promise<Response>` | global `fetch` | Inject a server-side fetch or a test stub. |
| `dev` | `boolean` | `false` | Map CORS-blocked hosts to same-origin proxy paths. |
| `origin` | `string` | `''` | `window.location.origin` — used when `dev: true`. |
| `devProxies` | `[hostFragment, path][]` | `DEV_PROXY_BY_HOST` | Override the proxy map. |
| `maxRetries` | `number` | `3` | Chat attempts on a genuine 429. |
| `retryCapMs` | `number` | `30000` | Upper bound for each waited retry. |

`Partial<Config>`: `{ base?, key?, headers?, minGapMs? }`. Omitted fields fall back to the registry definition.

```js
const llm = createLLMClient({
  getConfig: (id) => ({ key: keys[id] || '' }),
  logger: logs,
  dev: true,
  origin: location.origin,
  maxRetries: 3,
})
```

### Config precedence

1. `getConfig(id, def)` result, else `config[id]`, else `{}`.
2. `base`: custom value → `def.base` → `''`.
3. `dev: true` → `devProxyBase(base)` replaces the base with `origin + path`.
4. `headers`: `def.headers` (object or function) merged with custom `headers`; an empty `HTTP-Referer` is filled with `origin`.
5. `minGapMs`: custom → `def.minGapMs` → `0`.

---

## Client methods

### `client.config(id) → ResolvedConfig`

```ts
{
  id, label, base, key, headers, minGapMs, needsKey, freeOnly, def
}
```
Pure and synchronous. Useful for rendering a settings panel.

### `client.listModels(id) → Promise<string[]>`

Fetches `<base>/models` (or Ollama `<base>/api/tags`), applies the OpenRouter `:free` / zero-price filter, then `applyFreeFilter`. Waits out one 429. Throws a classified `Error` on failure, including `🔑 <label>: API key missing` when `needsKey` is true and no key was configured.

### `client.listOllamaModels(cfg?) → Promise<ModelEntry[]>`

`/api/tags` with details: `{ name, details: { family, parameter_size, quantization_level }, size, modified_at }`.

### Streaming

#### `client.streamChat(options) → AsyncGenerator<string>`

Yields **content deltas only**. Holds a per-base queue slot for the entire stream.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `provider` | `string` | `'ollama'` | Registry id. |
| `model` | `string` | — | Model id (namespaced ids are fine). |
| `messages` | `{ role, content, images? }[]` | — | OpenAI-style messages. |
| `temperature` | `number` | `0.7` | Passed through. |
| `maxTokens` | `number` | — | `max_tokens` / Ollama `num_predict`. |
| `numCtx` | `number` | — | Ollama `num_ctx` only. |
| `json` | `boolean` | `false` | `response_format: json_object` / Ollama `format: 'json'`. |
| `signal` | `AbortSignal` | — | Cancels the request; the queue slot is released. |
| `onThinking` | `(delta: string) => void` | — | Every reasoning delta. |
| `onDone` | `(result: StreamResult) => void` | — | Called once at the end (or on `[DONE]`). |

`StreamResult`:
```ts
{ content: string, thinking: string, usage: Usage | null, finish: string,
  ms: number, provider: string, model: string }
```
`Usage`: `{ prompt_tokens?, completion_tokens?, total_tokens?, total_ms? }`.

`finish` is `'stop'`, `'length'`, the provider's finish reason, or `'stream-end'` when the body ended without `[DONE]`.

```js
for await (const delta of llm.streamChat({ provider: 'groq', model: 'gpt-oss-20b', messages })) {
  setText((t) => t + delta)
}
```

> **Reasoning models.** `delta.reasoning_content` / `delta.reasoning` (SSE) and `message.thinking` (Ollama NDJSON) are accumulated into `thinking`, never yielded. If `content` is empty but thinking exists, a warning is emitted through the injected logger. Raise `maxTokens` or use a non-reasoning model.

#### `client.chat(options) → Promise<ChatResult>`

Convenience wrapper around `streamChat`; collects the deltas.

```ts
{ content, thinking, usage, finish, ms, provider, model }
```
`options` are identical to `streamChat` (a user-supplied `onDone` is still honored, and `onThinking` still fires).

#### `client.testModel({ provider, model }) → Promise<TestResult>`

```ts
// success
{ ok: true, model, provider, ms, status, text, usage }
// failure
{ ok: false, model, provider, ms, status, error }
```
One `ping` message, one output token, `stream: false`, `temperature: 0`. Uses the queue and one waited 429 retry. Full raw response is logged. An empty answer still verifies; error bodies with HTTP 200 or empty `choices` do not. Never throws for a network error — returns `{ ok:false, error }`.

#### `client.acquireBaseSlot(base, minGapMs) → Promise<() => void>`

Low-level. Reserve a slot and call the returned `release()` when finished. A 5-minute watchdog auto-releases an abandoned slot.

#### `client.enqueueBase(base, minGapMs, fn) → Promise<whatever fn returns>`

Wraps a short, non-streaming call in the queue and releases automatically in `finally`.

#### `client.devProxyBase(base) → string | null`

Bound version of the pure `devProxyBase` with this client's `dev` / `origin` / `devProxies`.

#### `client.classifyHttpError` / `client.applyFreeFilter`

Bound versions of the pure helpers (the latter uses this client's registry).

Also exposed on the client: `providers`, `PROVIDERS`, `PROVIDER_UI`, `DEV_PROXY_BY_HOST`, `LOCAL_PRESETS`.

---

## Pure module exports

### `classifyHttpError(status, raw, model, providerLabel) → string`

Actionable one-liner (401/403 key, 404 model, 429 quota, 5xx provider, else `HTTP n`). Pure, no network.

### `applyFreeFilter(id, fetched, providers?) → string[]`

Dedupes, drops empties, and intersects with `PROVIDERS[id].freeOnly` (curated order). Falls back to the full sorted live list when nothing intersects, so a model rename never blanks a dropdown.

### `httpErrorText(status, body) → string`

Reads a provider error body (including Gemini's array-of-errors shape) into one line, capped at 200 chars.

### `devProxyBase(base, { dev, origin, proxies }) → string | null`

Pure CORS-proxy mapping. Returns `null` when `dev` is false. Cloudflare keeps its pathname because the account id lives in the path.

### `createEnvConfig(env, keys?) → (id) => ({ key })`

Maps `VITE_*` keys to provider ids. Override with `keys: { myId: 'MY_KEY' }`.

### `createStorageConfig(storage, overrides?) → (id, def) => Partial<Config>`

Reads `def.keyName` from any `getItem`-capable storage, plus `cps_oai_base`, `cps_local_base`, `cps_cf_account`. `overrides[id]` wins.

### `combineConfig(...resolvers) → resolver`

Merges resolvers left-to-right, field by field (later wins).

### Registry exports

`PROVIDERS`, `PROVIDER_UI`, `DEV_PROXY_BY_HOST`, `LOCAL_PRESETS` — see [PROVIDERS.md](PROVIDERS.md).

---

## `cps-llm/react`

Import from `src/react.js` (or `cps-llm/react`). Requires React 18+. Written without JSX.

### `<LLMProvider client={…} | options={…}>`

Context provider. With `options`, a client is created once via `useMemo`. `client` wins when both are given.

### `useLLM() → client`

Returns the context client; throws a helpful error when the provider is missing.

### `useModels(providerId, { client?, auto? }) → { models, status, error, reload }`

`status`: `'idle' | 'loading' | 'ok' | 'error'`. `auto` (default `true`) loads on mount and whenever the id/client changes. Late results after unmount are ignored.

### `useModelTest({ client? }) → { result, testing, test, clear }`

`test(model, providerId)` → `TestResult & { status: 'ok'|'bad' }`. A sequence ref discards stale results when a second test starts. `result.status === 'running'` while pending.

### `useChat({ client?, onDelta?, onDone? }) → { text, thinking, streaming, error, done, send, abort }`

`send(options)` streams into `text`, accumulates `thinking`, sets `done` from `onDone`, and clears previous state. `abort()` cancels via `AbortController`. Returns `{ content, thinking }` or `null` on error/unmount.

---

## Logger contract

`logger` may be:

```ts
{ debug?, info?, warn?, error?, llmReq?, llmRes? }
// or a cps-logger instance: { logger: { ... } }
```

Missing methods become no-ops. `llmReq(provider, endpoint, payload)` and `llmRes(provider, endpoint, { content, thinking, usage, finish, ms })` receive **full, untruncated** values. The client never calls `console` directly.

---

## Error summary

| Situation | Behavior |
| --- | --- |
| Missing key for a keyed provider (`listModels`) | throws `🔑 <label>: API key missing — supply it via getConfig` |
| 401 / 403 / 404 / 5xx on a stream | throws classified `Error` |
| 429 on a stream | waited retries, then classified `Error` |
| `stream_options` rejected (400) | one retry without usage tracking |
| Ollama `num_predict` rejected (400) | one retry without the cap |
| `testModel` network failure | returns `{ ok:false, error }` |
| Aborted stream | queue slot released in `finally`; no leaked slot |
| Malformed SSE/NDJSON line | ignored (keep-alives tolerated) |
