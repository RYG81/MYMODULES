// ─────────────────────────────────────────────────────────────────────────────
// cps-llm — portable provider registry.
//
// This file has NO imports and NO framework/build-tool globals. It is plain data:
// copy the `cps-llm` folder into any React app and edit this object to add,
// remove or re-point a provider. `client.js` reads it; nothing else does.
//
// Provider ids, base URLs, free-tier sets, min gaps and the CORS proxy map were
// verified on 2026-11-16. `test.mjs` checks the registry shape and that no file
// in this folder imports anything outside it.
// ─────────────────────────────────────────────────────────────────────────────

/** Gateways that need a same-origin dev proxy (their OPTIONS preflight has no CORS headers).
 *  [hostFragment, localPath] — see docs/PROVIDERS.md. */

export const DEV_PROXY_BY_HOST = [
  [
    "api.z.ai",
    "/zai"
  ],
  [
    "integrate.api.nvidia.com",
    "/nvidia"
  ],
  [
    "dashscope-intl.aliyuncs.com",
    "/dashscope"
  ],
  [
    "dashscope.aliyuncs.com",
    "/dashscope"
  ],
  [
    "api.aionlabs.ai",
    "/aion"
  ],
  [
    "api.cohere.ai",
    "/cohere"
  ],
  [
    "api.cloudflare.com",
    "/cf"
  ],
  [
    "proxy.gonkabroker.com",
    "/gonka"
  ],
  [
    "api.kilo.ai",
    "/kilo"
  ],
  [
    "api.llm7.io",
    "/llm7"
  ],
  [
    "api-inference.modelscope.cn",
    "/modelscope"
  ],
  [
    "api.siliconflow.cn",
    "/siliconflow"
  ],
  [
    "apihub.agnes-ai.com",
    "/agnes"
  ]
]

/** Map a canonical provider base to a same-origin proxy path.
 *  Pure function: pass `dev`, `origin` and `proxies` in — nothing is read from
 *  `location` or `import.meta.env`, so it also works in SSR and tests.
 *  Cloudflare's account id lives in the path, so that one keeps its pathname. */
export function devProxyBase(base, { dev = false, origin = '', proxies = DEV_PROXY_BY_HOST } = {}) {
  if (!dev) return null
  const b = String(base || '')
  for (const [host, path] of proxies) {
    if (!b.includes(host)) continue
    if (path === '/cf') {
      try { return origin + '/cf' + new URL(b).pathname } catch (e) { return origin + path }
    }
    return origin + path
  }
  return null
}


/** Default bases for self-hosted inference servers (llama.cpp, vLLM, LM Studio). */

export const LOCAL_PRESETS = {
  "llama.cpp": "http://localhost:8080/v1",
  "vLLM": "http://localhost:8000/v1",
  "LM Studio": "http://localhost:1234/v1"
}

/** The registry. `base` is a STRING here (not a function) — the client resolves
 *  custom bases, keys and headers from the `getConfig` callback you supply.
 *  `keyName` is only a hint for storage-based config helpers; this module never
 *  reads localStorage itself. */
export const PROVIDERS = {

  "ollama": {
    label: "Ollama (local)",
    short: "Ollama",
    needsKey: false,
    base: null,
    hint: "Local models are always free. Ollama Cloud went pay-as-you-go on 2026-11-09 \u2014 no free cloud tier anymore; use this for your own local server (a paid cloud key still works if you have one).",
  },

  "gemini": {
    label: "Google Gemini (AI Studio)",
    short: "Gemini",
    needsKey: true,
    keyName: "cps_gemini_key",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    freeOnly: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemma-4-31b-it", "gemma-4-26b-a4b-it"],
    hint: "Free tier as of Nov 2026: gemini-3.8-flash / 3.6-flash, 3.5 & 3.1 flash-lite, 3-flash-preview, gemma-4 \u2014 the list below shows only those. The 2.5 series is legacy-only (projects that used it before; ends 2026-12-01) \u2014 type its name manually if yours is one. Key at aistudio.google.com (no card).",
  },

  "groq": {
    label: "Groq",
    short: "Groq",
    needsKey: true,
    keyName: "cps_groq_key",
    base: "https://api.groq.com/openai/v1",
    freeOnly: ["gpt-oss-120b", "gpt-oss-20b", "qwen3.8-27b"],
    hint: "Free plan as of Nov 2026: gpt-oss-120b, gpt-oss-20b, qwen3.8-27b \u2014 30 RPM / 1,000 RPD / 200K TPD each (the list shows only those). Key at console.groq.com \u2014 very fast inference.",
  },

  "openrouter": {
    label: "OpenRouter",
    short: "OpenRouter",
    needsKey: true,
    keyName: "cps_openrouter_key",
    base: "https://openrouter.ai/api/v1",
    hint: "One key, 100+ hosted models \u2014 the list shows FREE (:free / zero-priced) models only, 20 RPM / 50 RPD (1,000 RPD after a $10 top-up). You can still type any model name in the Studio.",
    headers: { 'HTTP-Referer': '', 'X-Title': 'cps-llm' }  // override via getConfig(id).headers,
  },

  "nvidia": {
    label: "NVIDIA NIM (build.nvidia.com)",
    short: "NVIDIA",
    needsKey: true,
    keyName: "cps_nvidia_key",
    base: "https://integrate.api.nvidia.com/v1",
    hint: "Free for NVIDIA Developer Program members (email only, no card): 100+ hosted open models (Nemotron, DeepSeek, Qwen, Kimi, gpt-oss\u2026), ~40 RPM per model. Key (nvapi-\u2026) at build.nvidia.com. integrate.api.nvidia.com blocks browser CORS \u2014 `npm run dev` proxies it same-origin (/nvidia); a static build cannot.",
  },

  "mistral": {
    label: "Mistral AI",
    short: "Mistral",
    needsKey: true,
    keyName: "cps_mistral_key",
    base: "https://api.mistral.ai/v1",
    hint: "Experiment plan: ~1B tokens/month free (~1 request/s) across Mistral models incl. codestral. Key at console.mistral.ai \u2014 phone verification, no card.",
  },

  "zai": {
    label: "Z.ai (GLM)",
    short: "Z.ai",
    needsKey: true,
    keyName: "cps_zai_key",
    base: "https://api.z.ai/api/paas/v4",
    minGapMs: 1100,
    hint: "Free Flash tier as of Nov 2026: glm-4.7-flash, glm-4.5-flash, glm-4.6v-flash (~1 rps, ~1,000 req/day). Key at z.ai/manage-apikey. api.z.ai blocks browser CORS \u2014 `npm run dev` proxies it same-origin (/zai); a static build cannot.",
  },

  "dashscope": {
    label: "Alibaba Model Studio (Qwen)",
    short: "Qwen",
    needsKey: true,
    keyName: "cps_dashscope_key",
    base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    hint: "New international accounts get 1M in + 1M out tokens per model for 90 days (Singapore -intl endpoint only; China/US bill immediately). Models: qwen3.6-plus / qwen3.7-plus / qwen3.8-max\u2026. Key at dashscope.console.aliyun.com (phone verification). DashScope blocks browser CORS \u2014 `npm run dev` proxies it same-origin (/dashscope); a static build cannot.",
  },

  "aion": {
    label: "Aion Labs",
    short: "Aion",
    needsKey: true,
    keyName: "cps_aion_key",
    base: "https://api.aionlabs.ai/v1",
    freeOnly: ["aion-labs/aion-2.0", "aion-labs/aion-3.0", "aion-labs/aion-3.0-mini", "aion-labs/aion-rp-llama-3.1-8b"],
    minGapMs: 4000,
    hint: "Permanent free tier, no card: 15 RPM / 20K tokens/day (a 4 s gap between requests is enforced). Models: aion-labs/aion-2.0, aion-3.0, aion-3.0-mini, aion-rp-llama-3.1-8b. Key at aionlabs.ai. Browser CORS unverified \u2014 `npm run dev` proxies it same-origin (/aion); a static build may not reach it.",
  },

  "cohere": {
    label: "Cohere (OpenAI-compatible)",
    short: "Cohere",
    needsKey: true,
    keyName: "cps_cohere_key",
    base: "https://api.cohere.ai/compatibility/v1",
    freeOnly: ["command-r7b", "command-r", "command-a", "command-a-reasoning"],
    hint: "Free \"Trial\" key, no card: 1,000 API calls/month, non-commercial use, ~20 RPM. This app appends /chat/completions to the compatibility base (/compatibility/v1). Command R7B / R / A / A Reasoning. Key at dashboard.cohere.com. Browser CORS unverified \u2014 `npm run dev` proxies it same-origin (/cohere).",
  },

  "cloudflare": {
    label: "Cloudflare Workers AI",
    short: "Workers AI",
    needsKey: true,
    keyName: "cps_cf_key",
    base: "https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1",
    baseName: "cps_cf_account",
    freeOnly: ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-4-scout-17b-16e-instruct", "@cf/openai/gpt-oss-120b", "@cf/google/gemma-4-26b-a4b-it", "@cf/zai-org/glm-4.7-flash", "@cf/mistralai/mistral-small-3.1-24b-instruct", "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b"],
    hint: "10,000 Neurons/day free, no card \u2014 needs an API token AND your account id (both in \u2699\ufe0f Settings). 60+ free models: @cf/meta/llama-3.3-70b-instruct-fp8-fast, @cf/meta/llama-4-scout-17b-16e-instruct, @cf/openai/gpt-oss-120b, @cf/google/gemma-4-26b-a4b-it, @cf/zai-org/glm-4.7-flash, @cf/mistralai/mistral-small-3.1-24b-instruct\u2026 api.cloudflare.com blocks browser CORS (OPTIONS \u2192 405) \u2014 `npm run dev` proxies it same-origin (/cf); a static build cannot.",
  },

  "gonka": {
    label: "Gonka Broker",
    short: "Gonka",
    needsKey: true,
    keyName: "cps_gonka_key",
    base: "https://proxy.gonkabroker.com/v1",
    hint: "Permanent free tier, phone verification, no card: ~1M tokens/month shared, resets monthly. The lineup rotates with network governance \u2014 the live /v1/models list is authoritative (MiniMax-M2.7, DeepSeek-V4-Flash-0731, GLM-5.3-Flash\u2026). Browser CORS unverified \u2014 `npm run dev` proxies it same-origin (/gonka).",
  },

  "kilo": {
    label: "Kilo Code gateway (no key needed)",
    short: "Kilo",
    needsKey: false,
    keyName: "cps_kilo_key",
    base: "https://api.kilo.ai/api/gateway",
    freeOnly: ["kilo-auto/free"],
    hint: "Free models with NO API key: `kilo-auto/free` auto-routes to the free pool (Nemotron 3 family, dots-3-note-preview, cohere/north-mini-code\u2026), 200 req/hr. api.kilo.ai sends NO Access-Control-Allow-Origin \u2014 ONLY `npm run dev` works (proxy /kilo); a static build can never read it. Paste a Kilo key to raise limits.",
  },

  "llm7": {
    label: "LLM7.io",
    short: "LLM7",
    needsKey: false,
    keyName: "cps_llm7_key",
    base: "https://api.llm7.io/v1",
    freeOnly: ["gpt-oss:20b", "mistral-Nemo-Instruct-2407", "codestral-latest"],
    minGapMs: 1000,
    hint: "Free gateway \u2014 anonymous access needs no key and reaches the turbo models; a free token (token.llm7.io) lifts it to 1 RPS / 60 RPM / 250 req/hr / 100K tokens per day (a 1 s gap is enforced). The catalog rotates, so the live /v1/models list is authoritative (gpt-oss:20b, mistral-Nemo-Instruct-2407, codestral-latest\u2026). Browser CORS unverified \u2014 `npm run dev` proxies it (/llm7).",
  },

  "modelscope": {
    label: "ModelScope API-Inference",
    short: "ModelScope",
    needsKey: true,
    keyName: "cps_modelscope_key",
    base: "https://api-inference.modelscope.cn/v1",
    freeOnly: ["Qwen/Qwen3.5-35B-A3B", "Qwen/Qwen3.5-27B"],
    hint: "Free API-Inference for registered users (Alibaba Cloud account binding + real-name verification): 2,000 req/day total, \u2264500 req/day per model \u2014 Qwen/Qwen3.5-35B-A3B, Qwen/Qwen3.5-27B, plus every API-Inference-enabled model. Browser CORS unverified \u2014 `npm run dev` proxies it (/modelscope).",
  },

  "ovh": {
    label: "OVHcloud AI Endpoints (anonymous)",
    short: "OVH",
    needsKey: false,
    keyName: "cps_ovh_key",
    base: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    freeOnly: ["gpt-oss-120b", "gpt-oss-20b", "qwen3.5-397b-a17b", "qwen3.8-27b", "qwen3.6-27b", "qwen3.5-9b", "qwen2.5-vl-72b-instruct", "mistral-small-3.2-24b-instruct", "meta-llama-3.3-70b-instruct"],
    hint: "Free ANONYMOUS tier, no signup: 2 requests/minute per IP per model, 20+ open-weight models hosted in the EU (gpt-oss-120b/20b, Qwen3.x, Mistral-Small-3.2, Llama-3.3-70B\u2026). Sends Access-Control-Allow-Origin: * \u2014 the one free gateway verified browser-callable, so static builds work too, no proxy needed. A paid OVH token (paste as the API key) raises the limits.",
  },

  "siliconflow": {
    label: "SiliconFlow",
    short: "SiliconFlow",
    needsKey: true,
    keyName: "cps_siliconflow_key",
    base: "https://api.siliconflow.cn/v1",
    freeOnly: ["tencent/Hunyuan-MT-7B", "XingChenAGI/Xing4.0-29B"],
    hint: "Permanently free models in a 100+ model catalog \u2014 no card, but identity verification: tencent/Hunyuan-MT-7B, XingChenAGI/Xing4.0-29B. An international endpoint (api.siliconflow.com/v1) exists \u2014 paste it into the generic API provider. Browser CORS unverified \u2014 `npm run dev` proxies it (/siliconflow).",
  },

  "agnes": {
    label: "Agnes AI (Flash \u2014 free)",
    short: "Agnes",
    needsKey: true,
    keyName: "cps_agnes_key",
    base: "https://apihub.agnes-ai.com/v1",
    freeOnly: ["agnes-3.0-flash", "agnes-2.5-flash", "agnes-2.0-flash", "agnes-1.5-flash"],
    hint: "Permanent free tier, email signup \u2014 no card, no phone: the Flash TEXT models are $0 per token (agnes-3.0-flash, agnes-2.5-flash, 2.0, 1.5 \u2014 256K context, vision + tool calling). ~30 RPM per ACCOUNT (their FAQ also says 10 text RPM \u2014 assume the lower). The Pro text models and Video 2.5 are billed, so the freeOnly set is only the Flash family. Singapore-based (Sapiens AI), OpenAI-compatible chat + Responses on /v1. Browser CORS unverified \u2014 relay it through a same-origin proxy (/agnes) or use a server-side relay.",
  },

  "openai": {
    label: "OpenAI-compatible",
    short: "API",
    needsKey: true,
    keyName: "cps_oai_key",
    base: "https://api.openai.com/v1",
    baseName: "cps_oai_base",
    hint: "Any OpenAI-compatible API: OpenAI, OpenRouter, Together, Cloudflare Workers AI (account-scoped base), Cohere, SambaNova, LM Studio, vLLM\u2026",
  },

  "local": {
    label: "\ud83d\udda5\ufe0f Local inference",
    short: "Local",
    needsKey: false,
    keyName: "cps_local_key",
    base: "http://localhost:8080/v1",
    baseName: "cps_local_base",
    hint: "Run small quantized models (Q8/int8 GGUF or safetensors) on your own box: llama.cpp llama-server, vLLM, LM Studio. Fast, private, no Ollama needed.",
  },

}


/** Presentation metadata (icon, one-line tagline, free-tier badge, group, CORS verdict).
 *  Optional — the UI in the host app can use it to render a provider picker. */
export const PROVIDER_UI = {

  "ollama": { icon: "\ud83e\udd99", tagline: "Any model you pull, on your own machine.", tier: "Unlimited", group: "local", build: "local" },

  "local": { icon: "\ud83d\udda5\ufe0f", tagline: "llama.cpp \u00b7 vLLM \u00b7 LM Studio on your box.", tier: "Unlimited", group: "local", build: "local" },

  "openai": { icon: "\ud83d\udd0c", tagline: "Paste any OpenAI-compatible base URL.", tier: "Per provider", group: "custom", build: "custom" },

  "kilo": { icon: "\ud83c\udd93", tagline: "Keyless gateway with a free-model auto-router.", tier: "200 req/hr", group: "keyless", build: "dev" },

  "llm7": { icon: "7\ufe0f\u20e3", tagline: "Anonymous gateway; a free token lifts the cap.", tier: "1 RPS", group: "keyless", build: "dev" },

  "ovh": { icon: "\ud83c\uddea\ud83c\uddfa", tagline: "EU-hosted open models, no signup, works anywhere.", tier: "2 RPM", group: "keyless", build: "static" },

  "gemini": { icon: "\u2728", tagline: "Google AI Studio free tier, huge context.", tier: "Free tier", group: "cloud", build: "static" },

  "groq": { icon: "\u26a1", tagline: "Ultra-fast LPU inference.", tier: "30 RPM", group: "cloud", build: "static" },

  "openrouter": { icon: "\ud83d\udd00", tagline: "One key for every :free model.", tier: "20 RPM", group: "cloud", build: "static" },

  "mistral": { icon: "\ud83c\udf2c\ufe0f", tagline: "Experiment plan, about a billion tokens/month.", tier: "~1B/mo", group: "cloud", build: "static" },

  "nvidia": { icon: "\ud83d\udfe9", tagline: "100+ hosted open models, email-only key.", tier: "~40 RPM", group: "cloud", build: "dev" },

  "zai": { icon: "\ud83e\udde0", tagline: "GLM Flash reasoning models, 200K context.", tier: "1 req/s", group: "cloud", build: "dev" },

  "dashscope": { icon: "\ud83d\udfe0", tagline: "Qwen with 1M free tokens per model.", tier: "1M tokens", group: "cloud", build: "dev" },

  "aion": { icon: "\ud83c\udfad", tagline: "Roleplay & storytelling specialists.", tier: "15 RPM", group: "cloud", build: "dev" },

  "cohere": { icon: "\ud83d\udd24", tagline: "Command R / A on the free Trial plan.", tier: "1k calls/mo", group: "cloud", build: "dev" },

  "cloudflare": { icon: "\u2601\ufe0f", tagline: "Workers AI \u2014 60+ models, 10K neurons/day.", tier: "10k/day", group: "cloud", build: "dev" },

  "gonka": { icon: "\ud83d\udef0\ufe0f", tagline: "Rotating open-model network, ~1M tokens/month.", tier: "~1M/mo", group: "cloud", build: "dev" },

  "modelscope": { icon: "\ud83d\udd2c", tagline: "Qwen API-Inference, 2,000 requests/day.", tier: "2k RPD", group: "cloud", build: "dev" },

  "siliconflow": { icon: "\ud83d\udca7", tagline: "Two permanently-free models in a big catalog.", tier: "Free models", group: "cloud", build: "dev" },

  "agnes": { icon: "\ud83c\udf3a", tagline: "Free Flash text models, email signup, no card.", tier: "~30 RPM", group: "cloud", build: "dev" },

}
