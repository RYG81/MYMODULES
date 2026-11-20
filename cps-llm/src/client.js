// ─────────────────────────────────────────────────────────────────────────────
// cps-llm — the portable LLM client.
//
// Zero dependencies. No `import.meta.env`, no `localStorage`, no `location`, no
// React, no DOM. Everything the client needs is injected through createLLMClient:
// a config resolver, a logger, and (optionally) a fetch implementation. That is
// what makes this folder droppable into any React/Next/Vite/plain-JS project.
//
//   createLLMClient({ getConfig, logger, fetchImpl, dev, origin, ... })
//
// It implements, in one place:
//   · OpenAI-compatible SSE streaming (any provider, incl. Ollama /v1 compat)
//   · Ollama-native /api/chat NDJSON streaming
//   · live /models fetching with free-tier filtering
//   · a per-base whole-stream queue + min gap, so free tiers never 429 themselves
//   · waited Retry-After retries and actionable HTTP error messages
//   · full reasoning/thinking capture (logged, never yielded into the JSON parse)
//   · one-token model verification
//   · FULL request/response logging through the injected logger
// ─────────────────────────────────────────────────────────────────────────────
import { PROVIDERS, PROVIDER_UI, DEV_PROXY_BY_HOST, LOCAL_PRESETS, devProxyBase } from './providers.js'

const hrNow = () =>
  (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const noop = () => {}

/* ── pure helpers (also exported standalone) ──────────────────────────────── */

/** Turn a provider HTTP error into one actionable line. Same wording as the app's
 *  classifier so a user sees identical advice whichever project they are in. */
export function classifyHttpError(status, raw, model, providerLabel) {
  const s = Number(status) || 0
  const who = providerLabel || 'Provider'
  const m = model ? ' · model "' + model + '"' : ''
  const r = raw ? ' — ' + raw : ''
  if (s === 401 || s === 403) return '🔑 ' + who + ' rejected the API key (HTTP ' + s + ')' + m + ' — check the key in your config' + r
  if (s === 404) return '🔎 ' + who + ': model not found (HTTP 404)' + m + ' — this id is not served here; pick one from the fetched list or type the exact namespaced id (NVIDIA e.g. meta/…, Z.ai glm-…)' + r
  if (s === 429) return '⏳ ' + who + ' rate-limited the request (HTTP 429)' + m + ' — free tiers are small (Z.ai Flash ≈ 1 rps / ~1,000 req/day); the client already serialized this request and retried. Wait a minute, use fewer variants, or switch provider/model' + r
  if (s >= 500) return '🛠 ' + who + ' server error (HTTP ' + s + ')' + m + ' — retry in a moment' + r
  return 'HTTP ' + s + m + r
}

/** Curated free-tier list when a provider's /models endpoint is misleading.
 *  Never blanks the list: if the live ids stop intersecting, the full list wins. */
export function applyFreeFilter(id, fetched, providers = PROVIDERS) {
  const def = providers[id]
  const uniq = [...new Set((fetched || []).map(String))].filter(Boolean)
  if (!def || !Array.isArray(def.freeOnly) || !def.freeOnly.length) return uniq.sort()
  const hit = def.freeOnly.filter((x) => uniq.includes(x))
  return hit.length ? hit : uniq.sort()
}

/** Normalize an injected logger. Accepts:
 *    · a cps-logger instance ({ logger: {...} })
 *    · a bare logger object ({ info, warn, error, llmReq, llmRes })
 *    · null → no-op (the client never writes to console on its own) */
function normalizeLogger(input) {
  const base = { debug: noop, info: noop, warn: noop, error: noop, llmReq: noop, llmRes: noop }
  if (!input) return base
  return { ...base, ...(input.logger || input) }
}

/** Read a provider error body into one readable line (Gemini can answer with an
 *  ARRAY of errors, which a naive `.error.message` misses). */
export function httpErrorText(status, body) {
  const baseLine = 'HTTP ' + status
  let j = null
  try { j = JSON.parse(body) } catch (e) { /* not JSON */ }
  const e = j && (Array.isArray(j) ? (j[0] && j[0].error) : j.error)
  const m = e && (e.message || (typeof e === 'string' ? e : ''))
  if (m) return baseLine + ': ' + String(m)
  return body ? baseLine + ': ' + body.slice(0, 200) : baseLine
}

/* ── config helpers — explicit, never implicit ────────────────────────────── */

/** Build a config resolver from a plain Vite-style env object. Keys are the
 *  provider's `keyName` translated to SCREAMING_SNAKE (cps_gemini_key →
 *  VITE_GEMINI_KEY); you can also pass an explicit `keys` map. */
export function createEnvConfig(env = {}, keys = {}) {
  const canned = {
    gemini: 'VITE_GEMINI_KEY', groq: 'VITE_GROQ_KEY', openrouter: 'VITE_OPENROUTER_KEY',
    openai: 'VITE_OPENAI_KEY', nvidia: 'VITE_NVIDIA_KEY', mistral: 'VITE_MISTRAL_KEY',
    zai: 'VITE_ZAI_KEY', dashscope: 'VITE_DASHSCOPE_KEY', aion: 'VITE_AION_KEY',
    cohere: 'VITE_COHERE_KEY', cloudflare: 'VITE_CF_KEY', gonka: 'VITE_GONKA_KEY',
    kilo: 'VITE_KILO_KEY', llm7: 'VITE_LLM7_KEY', modelscope: 'VITE_MODELSCOPE_KEY',
    ovh: 'VITE_OVH_KEY', siliconflow: 'VITE_SILICONFLOW_KEY', agnes: 'VITE_AGNES_KEY',
  }
  return (id) => ({ key: env[keys[id] || canned[id]] || '' })
}

/** Build a config resolver from any Storage-like object (localStorage, a Map
 *  adapter, a test stub). Also picks up custom base URLs (`cps_oai_base`,
 *  `cps_local_base`, `cps_cf_account`). */
export function createStorageConfig(storage, overrides = {}) {
  const get = (k) => { try { return storage && storage.getItem(k) || '' } catch (e) { return '' } }
  return (id, def) => {
    const fromStore = {}
    if (def && def.keyName) fromStore.key = get(def.keyName)
    if (id === 'openai' || id === 'local') {
      const b = get(id === 'openai' ? 'cps_oai_base' : 'cps_local_base')
      if (b) fromStore.base = b
    }
    if (id === 'cloudflare') {
      const acc = get('cps_cf_account')
      if (acc) fromStore.base = 'https://api.cloudflare.com/client/v4/accounts/' + acc + '/ai/v1'
    }
    return { ...fromStore, ...(overrides[id] || {}) }
  }
}

/** Combine resolvers: later ones win field-by-field. */
export function combineConfig(...resolvers) {
  return (id, def) => resolvers.reduce((acc, fn) => ({ ...acc, ...(fn ? fn(id, def) || {} : {}) }), {})
}

const defaultFetch = (...args) => {
  if (typeof fetch === 'undefined') return Promise.reject(new Error('No fetch implementation — pass `fetchImpl` to createLLMClient'))
  return fetch(...args)
}
const headerGet = (r, name) => {
  try { return (r.headers && r.headers.get && r.headers.get(name)) || '' } catch (e) { return '' }
}

/* ── the client ───────────────────────────────────────────────────────────── */

/**
 * Create an isolated LLM client. Every client owns its own queue maps, so two
 * clients talking to the same base do NOT share a queue — put them behind one
 * client if they should share a rate limit.
 *
 * @param {object}  options
 * @param {object}  [options.providers]      registry (defaults to PROVIDERS)
 * @param {Function}[options.getConfig]      (id, def) => { base?, key?, headers?, minGapMs? }
 * @param {object}  [options.config]         simple per-id config map, used if getConfig is absent
 * @param {object}  [options.logger]         cps-logger instance or bare logger object
 * @param {Function}[options.fetchImpl]      defaults to global fetch
 * @param {boolean} [options.dev=false]      map CORS-blocked hosts to same-origin proxy paths
 * @param {string}  [options.origin='']      e.g. window.location.origin, required when dev=true
 * @param {Array}   [options.devProxies]     defaults to DEV_PROXY_BY_HOST
 * @param {number}  [options.maxRetries=3]   chat attempts on a genuine 429
 * @param {number}  [options.retryCapMs=30000]
 * @returns {object} client API (see docs/API.md)
 */
export function createLLMClient(options = {}) {
  const {
    providers = PROVIDERS,
    getConfig = null,
    config = null,
    logger = null,
    fetchImpl = defaultFetch,
    dev = false,
    origin = '',
    devProxies = DEV_PROXY_BY_HOST,
    maxRetries = 3,
    retryCapMs = 30000,
  } = options
  const log = normalizeLogger(logger)
  const qTail = new Map()
  const qLastAt = new Map()

  /* Per-base whole-stream queue. acquireBaseSlot returns a release() the caller
     MUST call when its stream is finished; enqueueBase wraps short, non-streaming
     calls and releases automatically. */
  async function acquireBaseSlot(base, minGapMs = 0) {
    const prev = qTail.get(base) || Promise.resolve()
    let released = false
    let releaseNow
    const done = new Promise((res) => { releaseNow = res })
    qTail.set(base, done)
    await prev
    const gap = (minGapMs || 0) - (hrNow() - (qLastAt.get(base) ?? -1e9))
    if (gap > 0) await sleep(gap)
    qLastAt.set(base, hrNow())
    const watchdog = setTimeout(() => release(), 300000)
    function release() {
      if (released) return
      released = true
      clearTimeout(watchdog)
      qLastAt.set(base, hrNow())
      if (qTail.get(base) === done) qTail.delete(base)
      releaseNow()
    }
    return release
  }

  async function enqueueBase(base, minGapMs, fn) {
    const release = await acquireBaseSlot(base, minGapMs)
    try { return await fn() } finally { release() }
  }

  function resolveConfig(id) {
    const requested = id || 'ollama'
    if (!providers[requested]) throw new Error('🔎 Unknown provider "' + requested + '" — add it to `providers` or pass a custom registry')
    const def = providers[requested]
    const custom = (getConfig ? getConfig(requested, def) : null) || (config && config[requested]) || {}
    let base = custom.base || (typeof def.base === 'function' ? def.base() : def.base) || ''
    base = String(base).replace(/\/$/, '')
    if (base && dev) base = devProxyBase(base, { dev, origin, proxies: devProxies }) || base
    const defHeaders = typeof def.headers === 'function' ? def.headers() : { ...(def.headers || {}) }
    if (defHeaders['HTTP-Referer'] === '') {
      if (origin) defHeaders['HTTP-Referer'] = origin
      else delete defHeaders['HTTP-Referer']
    }
    return {
      id: requested,
      label: def.label || requested,
      base,
      key: custom.key || '',
      headers: { ...defHeaders, ...(custom.headers || {}) },
      minGapMs: custom.minGapMs ?? def.minGapMs ?? 0,
      needsKey: !!def.needsKey,
      freeOnly: def.freeOnly || null,
      def,
    }
  }

  const authHeaders = (cfg) => ({
    'Content-Type': 'application/json',
    ...(cfg.key ? { Authorization: 'Bearer ' + cfg.key } : {}),
    ...cfg.headers,
  })

  async function nonStream(url, init, cfg, attempts) {
    const call = () => enqueueBase(cfg.base, cfg.minGapMs, async () => {
      const r = await fetchImpl(url, init)
      const text = await r.text().catch(() => '')
      return { status: r.status, ok: r.ok, headers: r.headers, text }
    })
    let res = await call()
    for (let attempt = 1; res.status === 429 && attempt < attempts; attempt++) {
      const ra = parseFloat(headerGet(res, 'retry-after'))
      const waitMs = Math.min(retryCapMs, Math.max(1500, (Number.isFinite(ra) && ra > 0 ? ra : 2 * attempt) * 1000))
      log.warn(cfg.id, 'HTTP 429 — attempt ' + (attempt + 1) + '/' + attempts + ' after a ' + Math.round(waitMs) + ' ms wait')
      await sleep(waitMs)
      res = await call()
    }
    return res
  }

  async function openStream(url, init, cfg, attempts) {
    let r = await fetchImpl(url, init)
    for (let attempt = 1; r.status === 429 && attempt < attempts; attempt++) {
      const ra = parseFloat(headerGet(r, 'retry-after'))
      const waitMs = Math.min(retryCapMs, Math.max(1500, (Number.isFinite(ra) && ra > 0 ? ra : 2 * attempt) * 1000))
      log.warn(cfg.id, 'HTTP 429 — attempt ' + (attempt + 1) + '/' + attempts + ' after a ' + Math.round(waitMs) + ' ms wait')
      await sleep(waitMs)
      r = await fetchImpl(url, init)
    }
    return r
  }

  /* ── OpenAI-compatible SSE ──────────────────────────────────────────────── */
  async function* streamOpenAIInner(cfg, opts) {
    const { model, messages, temperature = 0.7, maxTokens, json, signal, onDone, onThinking } = opts
    const url = cfg.base + '/chat/completions'
    const payload = {
      model, messages, temperature, stream: true, stream_options: { include_usage: true },
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { max_tokens: Math.round(maxTokens) } : {}),
    }
    const init = { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify(payload), ...(signal ? { signal } : {}) }
    log.llmReq(cfg.id, url, payload)
    const t0 = hrNow()
    let r = await openStream(url, init, cfg, maxRetries)
    /* Some strict servers reject stream_options — retry once without usage tracking. */
    if (r.status === 400) {
      const peek = await (r.clone ? r.clone() : r).text().catch(() => '')
      if (/stream_options|include_usage/i.test(peek)) {
        log.warn(cfg.id, 'server rejected stream_options — retrying without usage tracking')
        const body = { ...payload }
        delete body.stream_options
        r = await fetchImpl(url, { ...init, body: JSON.stringify(body) })
      }
    }
    if (!r.ok) {
      const raw = httpErrorText(r.status, await r.text().catch(() => ''))
      const msg = classifyHttpError(r.status, raw, model, cfg.label)
      log.error('llm', cfg.id + ' ' + model + ' → ' + msg)
      throw new Error(String(msg).slice(0, 400))
    }
    const reader = r.body.getReader()
    const dec = new TextDecoder()
    let buf = '', acc = '', thinkAcc = '', usage = null, finish = 'stop'
    let completed = false
    const complete = (f) => {
      if (completed) return
      completed = true
      finish = f || finish
      if (!acc && thinkAcc) log.warn(cfg.id, model + ': 0 content chars — the whole output cap went to reasoning (' + thinkAcc.length + ' think chars; full reasoning is in the ↓ log group). Raise maxTokens or pick a non-reasoning model.')
      const ms = Math.round(hrNow() - t0)
      log.llmRes(cfg.id, url, { content: acc, thinking: thinkAcc, usage, finish, ms })
      if (onDone) onDone({ content: acc, thinking: thinkAcc, usage, finish, ms, provider: cfg.id, model })
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop()
      for (const ln of lines) {
        const line = ln.trim()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') { complete('stop'); return }
        try {
          const j = JSON.parse(data)
          const ch = j.choices && j.choices[0]
          const delta = ch && ch.delta
          if (delta && delta.content) { acc += delta.content; yield delta.content }
          const rc = delta && (delta.reasoning_content || delta.reasoning)
          if (rc) { thinkAcc += rc; if (onThinking) onThinking(rc) }
          if (j.usage && (j.usage.total_tokens || j.usage.prompt_tokens)) usage = j.usage
          if (ch && ch.finish_reason) finish = ch.finish_reason
        } catch (e) { /* keep-alive / partial line */ }
      }
    }
    complete(finish === 'stop' ? 'stream-end' : finish)
  }

  /* ── Ollama-native /api/chat NDJSON ─────────────────────────────────────── */
  async function* streamOllamaInner(cfg, opts) {
    const { model, messages, temperature = 0.7, maxTokens, numCtx, json, signal, onDone, onThinking } = opts
    const url = cfg.base + '/api/chat'
    if (!cfg.base) throw new Error('🔌 Ollama: no base URL configured — pass getConfig("ollama").base (e.g. http://127.0.0.1:11434)')
    const options = { temperature }
    if (Number.isFinite(maxTokens) && maxTokens > 0) options.num_predict = Math.round(maxTokens)
    if (Number.isFinite(numCtx) && numCtx > 0) options.num_ctx = Math.round(numCtx)
    const payload = { model, messages, stream: true, options, ...(json ? { format: 'json' } : {}) }
    const init = { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify(payload), ...(signal ? { signal } : {}) }
    log.llmReq('ollama', url, payload)
    const t0 = hrNow()
    let r = await openStream(url, init, cfg, maxRetries)
    /* A server that refuses num_predict gets the same call again without the cap. */
    if (r.status === 400 && options.num_predict) {
      const peek = await (r.clone ? r.clone() : r).text().catch(() => '')
      if (/num_predict|num_ctx|option/i.test(peek)) {
        const body = { ...payload, options: { temperature } }
        log.warn('ollama', 'server rejected options.num_predict — retrying without the cap')
        r = await fetchImpl(url, { ...init, body: JSON.stringify(body) })
      }
    }
    if (!r.ok) {
      const raw = httpErrorText(r.status, await r.text().catch(() => ''))
      throw new Error(classifyHttpError(r.status, raw, model, cfg.label))
    }
    const reader = r.body.getReader()
    const dec = new TextDecoder()
    let buf = '', acc = '', thinkAcc = '', usage = null, finish = 'stream-end'
    let completed = false
    const complete = (f, u) => {
      if (completed) return
      completed = true
      finish = f || finish
      usage = u || usage
      if (!acc && thinkAcc) log.warn('ollama', model + ': 0 content chars — the whole output cap went to reasoning (' + thinkAcc.length + ' think chars; full reasoning is in the ↓ log group). Raise maxTokens or pick a non-reasoning model.')
      const ms = Math.round(hrNow() - t0)
      log.llmRes('ollama', url, { content: acc, thinking: thinkAcc, usage, finish, ms })
      if (onDone) onDone({ content: acc, thinking: thinkAcc, usage, finish, ms, provider: 'ollama', model })
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        let j
        try { j = JSON.parse(line) } catch (e) { continue }
        if (j.error) throw new Error('Ollama: ' + j.error)
        if (j.message && j.message.content) { acc += j.message.content; yield j.message.content }
        /* reasoning models stream into message.thinking — logged, NOT yielded */
        if (j.message && j.message.thinking) { thinkAcc += j.message.thinking; if (onThinking) onThinking(j.message.thinking) }
        if (j.done) {
          complete(j.done_reason || 'stop', {
            prompt_tokens: j.prompt_eval_count, completion_tokens: j.eval_count,
            total_tokens: (j.prompt_eval_count || 0) + (j.eval_count || 0),
            total_ms: j.total_duration ? Math.round(j.total_duration / 1e6) : null,
          })
          return
        }
      }
    }
    complete('stream-end')
  }

  /** Stream content deltas (strings). Holds the queue slot for the WHOLE stream. */
  function streamChat(opts = {}) {
    const cfg = resolveConfig(opts.provider)
    const inner = cfg.id === 'ollama' ? streamOllamaInner : streamOpenAIInner
    return (async function* () {
      const release = await acquireBaseSlot(cfg.base, cfg.minGapMs)
      try { yield* inner(cfg, opts) } finally { release() }
    })()
  }

  /** Convenience: collect a whole stream into one result object. */
  async function chat(opts = {}) {
    let content = '', done = null
    for await (const delta of streamChat({ ...opts, onDone: (r) => { done = r } })) content += delta
    return {
      content,
      thinking: (done && done.thinking) || '',
      usage: (done && done.usage) || null,
      finish: (done && done.finish) || 'stream-end',
      ms: (done && done.ms) || 0,
      provider: (done && done.provider) || (opts.provider || 'ollama'),
      model: opts.model || '',
    }
  }

  /** Live model list. Returns string[] (ids the API accepts). */
  async function listModels(id) {
    const cfg = resolveConfig(id)
    if (cfg.id === 'ollama') return (await listOllamaModels(cfg)).map((m) => m.name)
    if (cfg.needsKey && !cfg.key) throw new Error('🔑 ' + cfg.label + ': API key missing — supply it via getConfig')
    const url = cfg.base + '/models'
    const res = await nonStream(url, { method: 'GET', headers: { ...(cfg.key ? { Authorization: 'Bearer ' + cfg.key } : {}), ...cfg.headers } }, cfg, 2)
    if (!res.ok) throw new Error(classifyHttpError(res.status, httpErrorText(res.status, res.text), '', cfg.label))
    let entries = []
    try { const j = JSON.parse(res.text); entries = j.models || j.data || [] } catch (e) { /* fall through to empty */ }
    if (cfg.id === 'openrouter') {
      entries = entries.filter((m) => String(m.id || '').endsWith(':free') ||
        (m.pricing && String(m.pricing.prompt) === '0' && String(m.pricing.completion) === '0'))
    }
    return applyFreeFilter(cfg.id, entries.map((m) => m.id || m.name).filter(Boolean), providers)
  }

  /** Ollama /api/tags with details (size, family, quantization). */
  async function listOllamaModels(cfg = resolveConfig('ollama')) {
    if (!cfg.base) throw new Error('🔌 Ollama: no base URL configured')
    const res = await nonStream(cfg.base + '/api/tags', { method: 'GET' }, cfg, 2)
    if (!res.ok) throw new Error(classifyHttpError(res.status, httpErrorText(res.status, res.text), '', cfg.label))
    let j = {}
    try { j = JSON.parse(res.text) } catch (e) { /* empty */ }
    return (j.models || []).map((m) => ({
      name: m.name || m.model,
      details: m.details || { family: m.details?.family, parameter_size: m.details?.parameter_size, quantization_level: m.details?.quantization_level },
      size: m.size,
      modified_at: m.modified_at,
    }))
  }

  /** The cheapest possible call: one "ping" message, ONE token, non-streaming.
   *  Returns { ok, model, provider, ms, status, text, usage } or
   *          { ok:false, error, ms, status, model, provider }.
   *  An empty answer STILL verifies (a reasoning model may spend its one token on
   *  thinking); an error body with HTTP 200 or an empty choices array does NOT. */
  async function testModel({ provider: id = 'ollama', model } = {}) {
    const cfg = resolveConfig(id)
    const isOllama = cfg.id === 'ollama'
    if (isOllama && !cfg.base) return { ok: false, error: '🔌 Ollama: no base URL configured', ms: 0, status: 0, model, provider: id }
    const url = cfg.base + (isOllama ? '/api/chat' : '/chat/completions')
    const payload = isOllama
      ? { model, stream: false, options: { num_predict: 1, temperature: 0 }, messages: [{ role: 'user', content: 'ping' }] }
      : { model, stream: false, max_tokens: 1, temperature: 0, messages: [{ role: 'user', content: 'ping' }] }
    const init = { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify(payload) }
    const t0 = hrNow()
    log.llmReq('model-test', url, payload)
    try {
      const res = await nonStream(url, init, cfg, 2)
      let j = null
      try { j = JSON.parse(res.text) } catch (e) { /* non-JSON error page */ }
      const usage = (j && (j.usage || (j.eval_count !== undefined ? {
        prompt_tokens: j.prompt_eval_count, completion_tokens: j.eval_count,
        total_tokens: (j.prompt_eval_count || 0) + (j.eval_count || 0),
        total_ms: j.total_duration ? Math.round(j.total_duration / 1e6) : 0,
      } : null))) || null
      const thinking = (j && ((j.message && j.message.thinking) ||
        (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.reasoning_content))) || ''
      const text = isOllama
        ? String((j && j.message && (j.message.content || j.response)) || '')
        : String((j && j.choices && j.choices[0] &&
          ((j.choices[0].message && (j.choices[0].message.content || j.choices[0].message.reasoning_content)) ||
            j.choices[0].text || (j.choices[0].delta && j.choices[0].delta.content))) || '')
      /* FULL raw response in the log — never a trimmed preview. */
      log.llmRes('model-test', url, { content: res.text || '', thinking, usage, finish: res.ok ? 'ok' : 'HTTP ' + res.status, ms: Math.round(hrNow() - t0) })
      const wellFormed = isOllama
        ? !!(j && ((j.message && (j.message.content !== undefined || j.message.thinking !== undefined)) || j.response !== undefined || j.done === true))
        : !!(j && ((Array.isArray(j.choices) && j.choices.length) || j.output || j.candidates || j.content))
      if (!res.ok || !wellFormed) {
        const msg = classifyHttpError(res.status, httpErrorText(res.status, res.text), model, cfg.label)
        log.error('model-test', model + ' → ' + msg)
        return { ok: false, error: String(msg).slice(0, 400), ms: Math.round(hrNow() - t0), status: res.status, model, provider: cfg.id }
      }
      log.info('model-test', '✓ ' + model + ' verified in ' + Math.round(hrNow() - t0) + ' ms · 1-token answer')
      return { ok: true, model, provider: cfg.id, ms: Math.round(hrNow() - t0), status: res.status, text, usage }
    } catch (e) {
      const msg = '🔌 ' + cfg.label + ' could not be reached: ' + ((e && e.message) || e)
      log.error('model-test', model + ' → ' + msg)
      return { ok: false, error: msg, ms: Math.round(hrNow() - t0), status: 0, model, provider: cfg.id }
    }
  }

  return {
    // config & registry
    config: resolveConfig,
    providers,
    PROVIDERS: providers,
    PROVIDER_UI,
    DEV_PROXY_BY_HOST,
    LOCAL_PRESETS,
    // pure helpers
    classifyHttpError,
    applyFreeFilter: (id, fetched) => applyFreeFilter(id, fetched, providers),
    devProxyBase: (base) => devProxyBase(base, { dev, origin, proxies: devProxies }),
    // queue
    acquireBaseSlot,
    enqueueBase,
    // network
    listModels,
    listOllamaModels,
    streamChat,
    chat,
    testModel,
  }
}

export default createLLMClient
