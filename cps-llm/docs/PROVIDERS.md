# cps-llm — provider registry

`src/providers.js` is **plain data** — no imports, no functions that read the environment. Edit it to add, remove or re-point a gateway; `test.mjs` verifies the registry shape. (In the source repository, an optional `scripts/module-parity.mjs` compares it against the app's own registry — that script is not part of this folder and is not needed elsewhere.)

## The 20 shipped providers

| id | Label | Base URL | Key | Free tier (short) | Browser CORS |
| --- | --- | --- | --- | --- | --- |
| `ollama` | Ollama (local) | *you supply* `http://127.0.0.1:11434` | none | unlimited (your hardware) | local |
| `local` | 🖥️ Local inference | `http://localhost:8080/v1` | optional | unlimited | local |
| `openai` | OpenAI-compatible | `https://api.openai.com/v1` (override via `config.openai.base`) | yes | per provider | custom URL |
| `gemini` | Google Gemini (AI Studio) | `https://generativelanguage.googleapis.com/v1beta/openai` | yes | free tier, 1M ctx | ✅ direct |
| `groq` | Groq | `https://api.groq.com/openai/v1` | yes | 30 RPM / 1,000 RPD | ✅ direct |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | yes | `:free` models, 20 RPM / 50 RPD | ✅ direct |
| `mistral` | Mistral AI | `https://api.mistral.ai/v1` | yes | ~1B tokens/month | ✅ direct |
| `ovh` | OVHcloud AI Endpoints | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | **none** (anonymous) | 2 RPM per IP per model | ✅ `ACAO: *` |
| `kilo` | Kilo Code gateway | `https://api.kilo.ai/api/gateway` | **none** | 200 req/hr | ❌ dev proxy |
| `llm7` | LLM7.io | `https://api.llm7.io/v1` | **none** (token optional) | 1 RPS / 250 req/hr | ⚠️ dev proxy |
| `zai` | Z.ai (GLM) | `https://api.z.ai/api/paas/v4` | yes | ~1 rps / ~1,000 req/day | ❌ dev proxy |
| `nvidia` | NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | yes | ~40 RPM per model | ❌ dev proxy |
| `dashscope` | Alibaba Model Studio (Qwen) | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | yes | 1M in + 1M out tokens/model | ❌ dev proxy |
| `aion` | Aion Labs | `https://api.aionlabs.ai/v1` | yes | 15 RPM / 20K tokens/day | ⚠️ dev proxy |
| `cohere` | Cohere (OpenAI-compatible) | `https://api.cohere.ai/compatibility/v1` | yes | 1,000 calls/month | ⚠️ dev proxy |
| `cloudflare` | Cloudflare Workers AI | `https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1` | yes (+ account id) | 10,000 neurons/day | ❌ dev proxy |
| `gonka` | Gonka Broker | `https://proxy.gonkabroker.com/v1` | yes | ~1M tokens/month | ⚠️ dev proxy |
| `modelscope` | ModelScope API-Inference | `https://api-inference.modelscope.cn/v1` | yes | 2,000 RPD total | ⚠️ dev proxy |
| `siliconflow` | SiliconFlow | `https://api.siliconflow.cn/v1` | yes | 2 permanently-free models | ⚠️ dev proxy |
| `agnes` | Agnes AI (Flash — free) | `https://apihub.agnes-ai.com/v1` | yes | free Flash text models, ~30 RPM | ⚠️ dev proxy |

Legend: ✅ browser-callable from any build · ❌ confirmed no usable CORS · ⚠️ unverified, relayed in dev to be safe.

`PROVIDERS[id].minGapMs` is set where the free tier is especially small: `zai: 1100`, `llm7: 1000`, `aion: 4000`. The client measures the gap from the **end** of the previous request.

### `freeOnly` sets

Some `/models` endpoints list paid, retired or legacy-restricted ids. `applyFreeFilter` shows only the verified free set, in curated order (so the default pick is the best free model). If the live list stops intersecting the curated set, the full live list is shown instead — a rename never blanks the picker.

Curated sets exist for `gemini`, `groq`, `aion`, `agnes`, `cohere`, `cloudflare`, `kilo`, `llm7`, `modelscope`, `ovh`, `siliconflow`. `gonka` deliberately has none: its lineup rotates with network governance, so the live list is authoritative.

### `PROVIDER_UI`

Optional presentation metadata (`icon`, `tagline`, `tier`, `group`, `build`) for a provider picker UI. `group` ∈ `local | custom | keyless | cloud`; `build` ∈ `local | custom | dev | static`. The core client ignores it.

---

## CORS & the dev-proxy recipe

Twelve gateways answer the browser's `OPTIONS` preflight without usable `Access-Control-*` headers (Kilo also sends `Cross-Origin-Resource-Policy: same-origin`; Cloudflare Workers AI answers `405`). A static build has no server to relay them. `DEV_PROXY_BY_HOST` maps a host fragment to a same-origin path:

```js
[
  ['api.z.ai', '/zai'], ['integrate.api.nvidia.com', '/nvidia'],
  ['dashscope-intl.aliyuncs.com', '/dashscope'], ['dashscope.aliyuncs.com', '/dashscope'],
  ['api.aionlabs.ai', '/aion'], ['api.cohere.ai', '/cohere'],
  ['api.cloudflare.com', '/cf'], ['proxy.gonkabroker.com', '/gonka'],
  ['api.kilo.ai', '/kilo'], ['api.llm7.io', '/llm7'],
  ['api-inference.modelscope.cn', '/modelscope'], ['api.siliconflow.cn', '/siliconflow'],
  ['apihub.agnes-ai.com', '/agnes'],
]
```

Enable it in dev only:

```js
const llm = createLLMClient({ dev: import.meta.env.DEV, origin: location.origin, getConfig })
// api.z.ai/api/paas/v4                          → http://localhost:5174/zai
// api.cloudflare.com/.../accounts/ABC/ai/v1     → http://localhost:5174/cf/.../accounts/ABC/ai/v1
```

Cloudflare keeps its pathname because the account id lives in it; every other gateway's path is baked into the proxy target.

**Vite dev-server config** (from CinePrompt Studio's `vite.config.js`):

```js
const cloudProxy = (target) => ({
  target, changeOrigin: true, secure: true,
  rewrite: (p) => p.replace(/^\/(zai|nvidia|dashscope|aion|cohere|cf|gonka|kilo|llm7|modelscope|siliconflow|agnes)/, ''),
})
export default {
  server: { proxy: {
    '/zai': cloudProxy('https://api.z.ai/api/paas/v4'),
    '/nvidia': cloudProxy('https://integrate.api.nvidia.com/v1'),
    '/dashscope': cloudProxy('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'),
    '/aion': cloudProxy('https://api.aionlabs.ai/v1'),
    '/cohere': cloudProxy('https://api.cohere.ai/compatibility/v1'),
    '/cf': cloudProxy('https://api.cloudflare.com'),
    '/gonka': cloudProxy('https://proxy.gonkabroker.com/v1'),
    '/kilo': cloudProxy('https://api.kilo.ai/api/gateway'),
    '/llm7': cloudProxy('https://api.llm7.io/v1'),
    '/modelscope': cloudProxy('https://api-inference.modelscope.cn/v1'),
    '/siliconflow': cloudProxy('https://api.siliconflow.cn/v1'),
    '/agnes': cloudProxy('https://apihub.agnes-ai.com/v1'),
  } },
}
```

For Next.js/Nuxt/SvelteKit, use rewrites or a route handler with the same mapping. In production the correct answer is a **server-side** call with the key kept off the client.

---

## Adding a provider

**Option A — edit the registry** (`src/providers.js`, plain data):

```js
myGateway: {
  label: 'My Gateway', short: 'Mine', needsKey: true,
  keyName: 'my_gateway_key',
  base: 'https://llm.example.com/v1',
  freeOnly: ['my-free-model'],
  minGapMs: 250,
  hint: 'Free tier: 60 RPM',
},
```

Add a matching `PROVIDER_UI.myGateway` entry if you render a picker. If the gateway blocks browser CORS, add `[hostFragment, '/mypath']` to `DEV_PROXY_BY_HOST` and a proxy route.

**Option B — pass a registry at runtime** (no file edits):

```js
const llm = createLLMClient({
  providers: { myGateway: { label: 'My Gateway', short: 'Mine', needsKey: true, base: 'https://llm.example.com/v1' } },
  getConfig: () => ({ key: 'sk-…' }),
})
```

`applyFreeFilter` accepts a third `providers` argument (and `client.applyFreeFilter` is already bound to the custom registry).

---

## Ollama specifics

* `listModels('ollama')` uses `/api/tags`; `streamChat({ provider: 'ollama' })` uses `/api/chat` with NDJSON lines.
* Supply a base via `config.ollama.base` or `getConfig('ollama').base` — there is no default (the app auto-detects its own server, a portable module should not guess).
* `numCtx` maps to `options.num_ctx`; `maxTokens` to `options.num_predict`; `json: true` to `format: 'json'`.
* A server that rejects `num_predict` with HTTP 400 gets one retry without the cap.
* `message.thinking` is captured into `thinking` and never yielded into content.

## Model-id gotchas

* NVIDIA ids are namespaced (`meta/llama-3.3-70b-instruct`); Z.ai uses `glm-…`; Cloudflare uses `@cf/…`. A 404 is classified with that hint.
* You can type any id — `listModels` is a convenience, not a whitelist.
* Gemini's free-only set excludes the legacy 2.5 series and paid 3.1-pro; typing one still works if your project has access.
