#!/usr/bin/env node
/* cps-llm standalone test — run with `node test.mjs` (or `npm test` inside this folder).
   No dependencies: fake fetch, fake readers, real client. */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLLMClient, PROVIDERS, PROVIDER_UI, DEV_PROXY_BY_HOST, devProxyBase, classifyHttpError, applyFreeFilter } from './index.js'

/* This folder must be takeable on its own: no code file may import outside it. */
const HERE = resolve(dirname(fileURLToPath(import.meta.url)))
function escapingImports(dir = HERE) {
  const bad = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) { bad.push(...escapingImports(p)); continue }
    if (!/\.(mjs|js|jsx)$/.test(e.name)) continue
    const src = readFileSync(p, 'utf8')
    const re = /(?:import|export)[^;\n]*?from\s+['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)|import\s+['"](\.[^'"]+)['"]/g
    for (const m of src.matchAll(re)) {
      const spec = m[1] || m[2] || m[3]
      if (!spec) continue
      const target = resolve(dirname(p), spec)
      if (target !== HERE && !target.startsWith(HERE + '/')) bad.push(relative(HERE, p) + ' → ' + spec)
    }
  }
  return bad
}

let pass = 0
const t = (name, fn) => { try { fn(); console.log('  ✔ ' + name); pass++ } catch (e) { console.error('  ✘ ' + name + ' — ' + e.message); process.exitCode = 1 } }
const enc = new TextEncoder()

function resp(status, text, hdrs = {}) {
  return {
    status, ok: status >= 200 && status < 300, statusText: '',
    headers: { get: (k) => hdrs[String(k).toLowerCase()] ?? null },
    text: async () => text,
    clone() { return resp(status, text, hdrs) },
    body: { getReader: () => { let i = 0; const bytes = enc.encode(text); return { read: async () => (i++ ? { done: true } : { done: false, value: bytes }) } } },
  }
}
const jsonRes = (status, obj, hdrs) => resp(status, JSON.stringify(obj), hdrs)

let fetchImpl = async () => { throw new Error('fetchImpl not set') }
const client = (extra = {}) => createLLMClient({ fetchImpl: (...a) => fetchImpl(...a), ...extra })

async function main() {
  /* ── registry & pure helpers ── */
  t('20 providers ship, each with an id, label and (except Ollama) a base URL', () => {
    assert.equal(Object.keys(PROVIDERS).length, 20)
    assert.ok(Object.entries(PROVIDERS).every(([id, d]) => d.label && d.short && (id === 'ollama' || d.base)))
  })
  t('PROVIDER_UI covers every provider with short taglines', () => {
    assert.equal(Object.keys(PROVIDER_UI).length, Object.keys(PROVIDERS).length)
    assert.ok(Object.values(PROVIDER_UI).every((m) => m.icon && m.tagline.length <= 70 && m.tier && m.group && m.build))
  })
  t('classifyHttpError gives actionable lines for 401/404/429/5xx', () => {
    assert.match(classifyHttpError(401, 'x', 'm', 'Groq'), /rejected the API key/)
    assert.match(classifyHttpError(404, 'x', 'm', 'NVIDIA'), /model not found/)
    assert.match(classifyHttpError(429, 'x', 'm', 'Z.ai'), /rate-limited/)
    assert.match(classifyHttpError(503, 'x', 'm', 'X'), /server error/)
  })
  t('applyFreeFilter keeps the curated order but never blanks on naming drift', () => {
    assert.deepEqual(applyFreeFilter('gemini', ['gemini-2.5-pro', 'gemini-3.8-flash', 'gemma-4-31b-it']), ['gemini-3.8-flash', 'gemma-4-31b-it'])
    assert.deepEqual(applyFreeFilter('gemini', ['brand-new']), ['brand-new'])
    assert.deepEqual(applyFreeFilter('openai', ['b', 'a', 'a']), ['a', 'b'])
  })
  t('an unknown provider id fails with a clear, actionable error', () => {
    const c = client()
    assert.throws(() => c.config('not-a-provider'), /Unknown provider/)
  })
  t('OpenRouter headers are resolved (Referer from origin, no empty header)', () => {
    const c = client({ config: { openrouter: { key: 'K' } }, origin: 'https://my.app' })
    assert.equal(c.config('openrouter').headers['HTTP-Referer'], 'https://my.app')
    assert.equal(c.config('openrouter').headers['X-Title'], 'cps-llm')
    const c2 = client({ config: { openrouter: { key: 'K' } } })
    assert.equal(c2.config('openrouter').headers['HTTP-Referer'], undefined)
  })
  t('devProxyBase keeps the Cloudflare account-id path and is inert when dev=false', () => {
    assert.equal(devProxyBase('https://api.z.ai/api/paas/v4'), null)
    assert.equal(devProxyBase('https://api.z.ai/api/paas/v4', { dev: true, origin: 'http://localhost:5174', proxies: DEV_PROXY_BY_HOST }), 'http://localhost:5174/zai')
    assert.equal(devProxyBase('https://api.cloudflare.com/client/v4/accounts/ABC/ai/v1', { dev: true, origin: 'http://x' }), 'http://x/cf/client/v4/accounts/ABC/ai/v1')
  })

  /* ── OpenAI-compatible SSE streaming ── */
  {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Hel"},"index":0}]}',
      'data: {"choices":[{"delta":{"reasoning_content":"think "},"index":0}]}',
      'data: {"choices":[{"delta":{"content":"lo"},"index":0}]}',
      'data: {"choices":[{"delta":{"content":""},"finish_reason":"length"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}',
      'data: [DONE]', '',
    ].join('\n') + '\n'
    fetchImpl = async () => resp(200, sse)
    const c = client({ config: { groq: { key: 'KEY' } } })
    let out = '', thinking = '', done = null
    for await (const d of c.streamChat({ provider: 'groq', model: 'gpt-oss-20b', messages: [{ role: 'user', content: 'hi' }], onThinking: (x) => { thinking += x }, onDone: (r) => { done = r } })) out += d
    t('SSE stream yields only CONTENT deltas, keeps thinking separate', () => {
      assert.equal(out, 'Hello')
      assert.equal(thinking, 'think ')
      assert.equal(done.content, 'Hello')
      assert.equal(done.thinking, 'think ')
      assert.equal(done.finish, 'stop')
      assert.equal(done.usage.total_tokens, 3)
    })
    const all = await c.chat({ provider: 'groq', model: 'gpt-oss-20b', messages: [{ role: 'user', content: 'hi' }] })
    t('chat() collects a whole stream into one result object', () => {
      assert.equal(all.content, 'Hello')
      assert.equal(all.finish, 'stop')
    })
  }

  /* ── Ollama NDJSON streaming + reasoning-only reply ── */
  {
    const ndjson = [
      JSON.stringify({ message: { role: 'assistant', content: 'A' } }),
      JSON.stringify({ message: { role: 'assistant', thinking: 'hmm' } }),
      JSON.stringify({ message: { role: 'assistant', content: 'B' } }),
      JSON.stringify({ done: true, done_reason: 'length', prompt_eval_count: 4, eval_count: 1, total_duration: 250000000 }),
    ].join('\n') + '\n'
    fetchImpl = async () => resp(200, ndjson)
    const c = client({ config: { ollama: { base: 'http://127.0.0.1:11434' } } })
    let out = '', done = null
    for await (const d of c.streamChat({ provider: 'ollama', model: 'qwen3:8b', messages: [{ role: 'user', content: 'hi' }], onDone: (r) => { done = r } })) out += d
    t('Ollama NDJSON yields content, logs thinking and reports usage', () => {
      assert.equal(out, 'AB')
      assert.equal(done.thinking, 'hmm')
      assert.equal(done.usage.completion_tokens, 1)
      assert.equal(done.usage.total_ms, 250)
      assert.equal(done.finish, 'length')
    })
  }

  /* ── 429 retry (chat) ── */
  {
    let calls = 0
    fetchImpl = async () => (++calls === 1
      ? resp(429, '{"error":{"message":"slow down"}}', { 'retry-after': '0.01' })
      : resp(200, 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'))
    const c = client({ config: { groq: { key: 'K' } }, retryCapMs: 500 })
    const r = await c.chat({ provider: 'groq', model: 'm', messages: [{ role: 'user', content: 'x' }] })
    t('a genuine 429 is waited out and retried, then verified', () => { assert.equal(r.content, 'ok'); assert.equal(calls, 2) })
  }

  /* ── error classification on a failed stream ── */
  {
    fetchImpl = async () => jsonRes(404, { error: { message: 'unknown model' } })
    const c = client({ config: { nvidia: { key: 'K' } } })
    let msg = ''
    try { for await (const d of c.streamChat({ provider: 'nvidia', model: 'bad/id', messages: [{ role: 'user', content: 'x' }] })) void d } catch (e) { msg = e.message }
    t('404 stream throws the classified, actionable error', () => assert.match(msg, /model not found \(HTTP 404\)/))
  }

  /* ── model list + free filter ── */
  {
    fetchImpl = async () => jsonRes(200, { data: [{ id: 'gemini-2.5-pro' }, { id: 'gemini-3.8-flash' }, { id: 'gemma-4-31b-it' }] })
    const c = client({ config: { gemini: { key: 'K' } } })
    const list = await c.listModels('gemini')
    t('listModels fetches /models and filters to the free-tier set', () => assert.deepEqual(list, ['gemini-3.8-flash', 'gemma-4-31b-it']))
  }
  {
    fetchImpl = async () => jsonRes(200, { models: [{ name: 'qwen3:8b', details: { family: 'qwen' } }, { name: 'llava:7b' }] })
    const c = client({ config: { ollama: { base: 'http://127.0.0.1:11434' } } })
    const list = await c.listModels('ollama')
    t('Ollama list comes from /api/tags', () => assert.deepEqual(list, ['qwen3:8b', 'llava:7b']))
  }

  /* ── one-token verification ── */
  {
    let seen = null
    fetchImpl = async (url, init) => { seen = { url, init }; return jsonRes(200, { choices: [{ message: { content: 'p' } }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }) }
    const c = client({ config: { groq: { key: 'K' } } })
    const r = await c.testModel({ provider: 'groq', model: 'gpt-oss-20b' })
    const b = JSON.parse(seen.init.body)
    t('testModel is the cheapest call: one message, ONE token, non-streaming', () => {
      assert.equal(r.ok, true)
      assert.equal(b.max_tokens, 1)
      assert.equal(b.stream, false)
      assert.equal(b.temperature, 0)
      assert.equal(b.messages.length, 1)
      assert.equal(seen.url, 'https://api.groq.com/openai/v1/chat/completions')
      assert.equal(seen.init.headers.Authorization, 'Bearer K')
      assert.equal(r.usage.total_tokens, 3)
    })
  }
  {
    fetchImpl = async () => jsonRes(200, { error: 'model not found' })
    const c = client({ config: { ollama: { base: 'http://127.0.0.1:11434' } } })
    const r = await c.testModel({ provider: 'ollama', model: 'nope:9b' })
    t('an HTTP-200 error body is NOT "verified"', () => assert.equal(r.ok, false))
  }
  {
    fetchImpl = async () => jsonRes(200, { message: { content: '', thinking: 'thinking…' }, done: true, eval_count: 1 })
    const c = client({ config: { ollama: { base: 'http://127.0.0.1:11434' } } })
    const r = await c.testModel({ provider: 'ollama', model: 'think:9b' })
    t('a reasoning-only (0 content chars) reply STILL verifies', () => assert.equal(r.ok, true))
  }

  /* ── queue: parallel tests never overlap ── */
  {
    let inFlight = 0, maxInFlight = 0
    fetchImpl = async () => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 20))
      inFlight--
      return jsonRes(200, { choices: [{ message: { content: 'ok' } }] })
    }
    const c = client({ config: { zai: { key: 'K' } } })
    await Promise.all([1, 2, 3].map((n) => c.testModel({ provider: 'zai', model: 'glm-' + n })))
    t('parallel calls to one base are serialized by the whole-request queue', () => assert.equal(maxInFlight, 1))
  }

  /* ── logger injection: ANY logger-shaped object works, no sibling module needed ── */
  {
    const lines = []
    const logger = {
      llmReq: (provider, endpoint, payload) => lines.push(`↑ ${provider}/${payload.model} @ ${endpoint} — ${payload.messages.length} messages`),
      llmRes: (provider, endpoint, r) => lines.push(`↓ ${provider} ${r.ms}ms, ${r.content.length} chars, think ${r.thinking.length} chars`),
    }
    const c = client({ logger, config: { groq: { key: 'K' } } })
    fetchImpl = async () => resp(200, 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
    await c.chat({ provider: 'groq', model: 'm', messages: [{ role: 'user', content: 'x' }] })
    t('an injected logger receives full ↑ and ↓ LLM traffic without any sibling package', () => {
      assert.match(lines.join('\n'), /↑ groq\/m @ https:\/\/api\.groq\.com/)
      assert.match(lines.join('\n'), /↓ groq .*2 chars, think 0 chars/)
    })
  }

  /* ── structure: this folder can be copied out of the repo and still run ── */
  t('no code file imports anything outside this folder (take-and-go)', () => {
    assert.deepEqual(escapingImports(), [], 'found imports escaping the module folder')
  })
  t('the core entry has no React import — React is optional', () => {
    assert.ok(!/from ['"]react/.test(readFileSync(join(HERE, 'index.js'), 'utf8')))
  })

  /* ── optional React bindings (skipped when React is absent) ── */
  try {
    const React = (await import('react')).default
    const { renderToString } = await import('react-dom/server')
    const { LLMProvider, useLLM } = await import('./src/react.js')
    const Probe = () => { const c = useLLM(); return React.createElement('span', null, c ? 'ok' : 'missing') }
    const html = renderToString(React.createElement(LLMProvider, { client: client() }, React.createElement(Probe)))
    t('React LLMProvider + useLLM render without JSX', () => assert.match(html, /ok/))
  } catch (e) {
    console.log('  · React bindings skipped (react not installed here)')
  }

  console.log('\n' + pass + ' cps-llm checks passed' + (process.exitCode ? ' · FAILURES' : ''))
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
