/* Runnable offline example: `node examples/vanilla.mjs`
   A mock fetch stands in for a real gateway so the snippet needs no key or network.
   Replace `fetchImpl` with global fetch (the default) for real use. */
import { createLLMClient } from '../index.js'

/* Any object with llmReq/llmRes works as the logger. If you also copy the
   optional cps-logger folder, just pass `createLogger()` here instead. */
const logLines = []
const logger = {
  llmReq: (provider, endpoint, payload) => logLines.push(`↑ ${provider}/${payload.model} @ ${endpoint} — ${payload.messages.length} messages`),
  llmRes: (provider, endpoint, r) => logLines.push(`↓ ${provider} ${r.ms}ms, ${r.content.length} chars, think ${r.thinking.length} chars`),
}

const enc = new TextEncoder()
const sse = [
  'data: {"choices":[{"delta":{"reasoning_content":"Let me think…"},"index":0}]}',
  'data: {"choices":[{"delta":{"content":"A "},"index":0}]}',
  'data: {"choices":[{"delta":{"content":"haiku."},"index":0}]}',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}',
  'data: [DONE]', '',
].join('\n') + '\n'

const res = (status, text) => ({
  status, ok: status >= 200 && status < 300, statusText: '',
  headers: { get: () => null },
  text: async () => text,
  clone() { return res(status, text) },
  body: { getReader: () => { let i = 0; const bytes = enc.encode(text); return { read: async () => (i++ ? { done: true } : { done: false, value: bytes }) } } },
})

const fetchImpl = async (url, init) => {
  if (url.endsWith('/models')) return res(200, JSON.stringify({ data: [{ id: 'gpt-oss-20b' }, { id: 'paid-model' }] }))
  if (url.endsWith('/chat/completions')) {
    const body = init && init.body ? JSON.parse(init.body) : {}
    // A non-streaming one-token verification gets a normal JSON reply.
    if (body.stream === false) return res(200, JSON.stringify({ choices: [{ message: { content: 'p' } }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }))
    return res(200, sse)
  }
  return res(404, '{"error":{"message":"not found"}}')
}

const llm = createLLMClient({ logger, fetchImpl, config: { groq: { key: 'DEMO-KEY' } } })

const models = await llm.listModels('groq')
console.log('models:', models)

let thinking = ''
const stream = llm.streamChat({
  provider: 'groq', model: models[0],
  messages: [{ role: 'user', content: 'Write a haiku about rain.' }],
  maxTokens: 64,
  onThinking: (t) => { thinking += t },
})
let out = ''
for await (const delta of stream) out += delta
console.log('content :', out)
console.log('thinking:', thinking)

const verified = await llm.testModel({ provider: 'groq', model: models[0] })
console.log('verified:', verified.ok, verified.status)

console.log('log lines:', logLines)
