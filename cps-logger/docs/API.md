# cps-logger — API reference

All exports are named ESM exports from `index.js`. The module ships plain JavaScript (no build step, no TypeScript compile).

---

## `createLogger(options?) → LoggerInstance`

Creates an **isolated** logger. Every instance has its own buffer, listeners, sequence, console sink and capture state.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `maxEntries` | `number` | `4000` | Ring-buffer size; oldest records are dropped. |
| `formatLimit` | `number` | `1200` | Max chars of a JSON-formatted object **in a record** (console groups are never capped). |
| `label` | `string` | `'App log'` | First line of `logText()` and the default download filename. |
| `captureConsole` | `boolean` | `true` | Mirror `console.log/info/warn/error/debug`. |
| `captureErrors` | `boolean` | `true` | Mirror `window` `error` + `unhandledrejection`. |
| `captureFetch` | `boolean` | `true` | Mirror every `fetch` with method, URL, status and ms. |
| `exposeGlobal` | `boolean` | `true` | Publish `window[globalName]` (`get/text/clear/download`). |
| `globalName` | `string` | `'cpsLogs'` | Key used for the exposed global. |
| `console` | `object` | global `console` | Console sink. Inject a fake sink in tests/workers. |

```js
const logs = createLogger({ label: 'Checkout', maxEntries: 500, globalName: 'checkoutLogs' })
```

### `LoggerInstance`

| Member | Signature | Returns |
| --- | --- | --- |
| `logger` | object (below) | The `debug/info/warn/error/llmReq/llmRes` facade |
| `log` | `(level, tag, ...args) => rec` | The pushed record |
| `onLog` | `(fn) => unsubscribe` | Function — call it to stop listening |
| `getLogs` | `() => rec[]` | Snapshot of the buffer (newest last) |
| `clearLogs` | `() => void` | Empties the buffer; leaves one `cleared` record |
| `counts` | `() => { debug, info, warn, error }` | Level tallies |
| `logText` | `(meta?) => string` | Full text report |
| `downloadLogs` | `(filename?) => string` | Downloads in a DOM; always returns the text |
| `installLogCapture` | `(overrides?) => void` | Idempotent; see below |
| `uninstallLogCapture` | `() => void` | Restores console/fetch/listeners/global |
| `installed` | getter → `boolean` | Whether capture is active |
| `LOG_COLORS` | object | `{ TAG_COLOR, LEVEL_BG }` palettes |
| `options` | object | The resolved options |

---

## Record shape

```ts
{
  n: number,        // 1-based sequence, resets on clearLogs()
  ts: string,       // ISO timestamp
  ms: number,       // ms since this instance was created
  level: 'debug' | 'info' | 'warn' | 'error',
  tag: string,      // e.g. 'app', 'console', 'fetch', 'llm', 'window', 'promise', 'boot'
  msg: string,      // formatted, space-joined arguments
}
```

Value formatting (`makeFormatter(limit)` is exported):

| Value | Record |
| --- | --- |
| `string` | as-is |
| `Error` | `Name: message\nstack` |
| `function` | `[fn name]` |
| `undefined` / `null` / primitives | `'undefined'` / `'null'` / `String(v)` |
| `HTMLElement` | `<tag#id>` |
| object | `JSON.stringify` with numbers rounded to 4 decimals, capped at `formatLimit` + `…(+N chars)` |
| depth > 2 | `[…]` |

---

## `logger` facade

### `debug / info / warn / error(tag, ...args)`

Call `log(level, tag, ...args)`. No console output of their own (console mirroring is `installLogCapture`'s job).

### `logger.llmReq(provider, endpoint, payload)`

Logs a **full** LLM request.

* Console: collapsed group `CPS <PROVIDER> ↑ <model> <chars> chars [· N img]`, then one line per message with its **entire** body, image sizes, and a `Params` line (`temperature`, `max_tokens`, `top_p`, `stream`, `format`, `response_format`, `keep_alive`, `options`).
* Ring: `↑ <provider>/<model> @ <endpoint> — <N> messages, <chars> chars[, <N> image(s)][, opts <json>]`.

### `logger.llmRes(provider, endpoint, { content, thinking, usage, finish, ms })`

| Field | Type | Default |
| --- | --- | --- |
| `content` | `string` | `''` |
| `thinking` | `string` | `''` |
| `usage` | `{ prompt_tokens?, completion_tokens?, total_tokens?, total_ms? } \| null` | `null` |
| `finish` | `string` | `''` |
| `ms` | `number` | `0` |

* Console: collapsed group `CPS <PROVIDER> ↓ <ms>ms <content.length> chars [· think N chars] [· finish]`, then `Content` (full), `Thinking` (full, only when non-empty), `Tokens`.
* Ring: `↓ <provider> <ms>ms, <N> chars[, think M chars][ — tokens P/C (total T)][, finish=…]`. `finish=stop` is omitted.

> **Nothing is truncated.** A reasoning model that emits 1500 tokens into `thinking` and zero `content` still yields a full `Thinking` group and a `finish=length` record. That is the whole point of this module.

---

## `installLogCapture(overrides?)`

Idempotent. `overrides` accepts the same keys as `createLogger` options (except `maxEntries`/`formatLimit`/`label`/`console`).

Behavior, in order:

1. Bind the original console methods (`log`, `info`, `warn`, `error`, `debug`, `group`, `groupCollapsed`, `groupEnd`) into a private `rawConsole` so console groups keep their original styling and are never intercepted twice.
2. If `captureConsole`, wrap `log/info/warn/error/debug` on the sink: each call pushes a `console`-tagged record then calls the original.
3. If `captureErrors` and `window` exists, add `error` → tag `window`, `unhandledrejection` → tag `promise`.
4. If `captureFetch` and `window.fetch` exists, wrap it: `debug` record on success (`METHOD url → status (Nms)`), `error` record on a network failure; the original error is rethrown.
5. If `exposeGlobal`, set `window[globalName] = { get, text, clear, download }`.
6. Push a `boot` record.

`uninstallLogCapture()` restores all console methods, removes both listeners, restores `window.fetch`, deletes the global and flips `installed` to `false`. It is safe to call when capture was never installed.

**SSR:** steps 3–5 are skipped when `window` is undefined; step 2 still works against the injected sink. No `document` is touched.

---

## `logText(meta?) → string`

```
# <label>
generated : <ISO>
userAgent : <navigator.userAgent | n/a>
url       : <location.href | n/a>
<key>     : <formatted value>          ← one line per meta entry
entries   : <N> ({"debug":…,"info":…})
------------------------------------------------------------------------------
0001 +      0ms INFO  [boot] ready
0002 +    812ms WARN  [ui]   slow render {"ms":812}
```

## `downloadLogs(filename?) → string`

Creates a `Blob`, an `<a download>`, clicks it, revokes the URL after 5 s. Outside a DOM (`typeof document === 'undefined'` or no `URL.createObjectURL`) it returns `logText()` without throwing. Default filename: `<label>-<ISO>.txt` with `:`/`.` replaced.

---

## Default singleton

For one-line drop-in use, the module also exports a ready-made instance's members:

```js
import {
  logger, log, onLog, getLogs, clearLogs, counts, logText, downloadLogs,
  installLogCapture, uninstallLogCapture, defaultLogger,
} from 'cps-logger'

installLogCapture()
logger.info('app', 'ready')
```

`defaultLogger` is the full `LoggerInstance` (so `defaultLogger.installed` etc. work). `createLogger` is also the default export.

---

## Palettes

```js
import { LOG_COLORS, TAG_COLOR, LEVEL_BG, makeFormatter } from 'cps-logger'
```

`TAG_COLOR` maps tags (`llm`, `vision`, `ollama`, `fetch`, `status`, `console`, `window`, `promise`, `boot`, `log`) to CSS colours; `LEVEL_BG` maps levels to badge backgrounds. Use them to build a log panel that matches the console groups.

`makeFormatter(limit)` returns the same `fmt(value, depth)` used for records — handy for rendering arbitrary values consistently.

---

## `cps-logger/react`

Requires React 18+; import from `src/react.js` or `cps-logger/react`. No JSX in the shipped code.

### `<LoggerProvider value={instance}>`

Context provider; `value` defaults to `defaultLogger`.

### `useLogger() → LoggerInstance`

Returns the context instance (or the default singleton when no provider exists).

### `useLogStream({ logger?, tail?, level? }) → rec[]`

`tail` (default `200`) bounds the returned array; `level` (e.g. `'error'`) filters. Subscribes on mount, resets from the buffer when the instance/tail/level changes, unsubscribes on unmount.

### `useLogCounts({ logger? }) → { debug, info, warn, error }`

Recomputes on every new record.

### `useLogText({ logger?, meta? }) → string`

The full report, recomputed on every new record. `meta` is serialized for the dependency key.

---

## Use as an LLM client's logger

Any object with `debug/info/warn/error/llmReq/llmRes` works; a `cps-logger` **instance** also works because it exposes `.logger`:

```js
createLLMClient({ logger: logs })   // cps-llm normalizes { logger: … } automatically
```

Missing methods become no-ops, so a bare `{ info: console.info }` is also valid.
