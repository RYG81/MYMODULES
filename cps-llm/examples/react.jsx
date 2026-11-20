/* React example — copy ONLY this folder into your app and adjust the import paths.
   Requires React 18+. The module's own code contains no JSX; this example does,
   because it is an app component. cps-logger is NOT required. */
import React, { useMemo } from 'react'
import { createLLMClient } from '../index.js'                       // or 'cps-llm'
import { LLMProvider, useChat, useModels, useModelTest } from '../src/react.js'

const PROVIDER = 'ovh'   // keyless anonymous free tier — no signup, works from any build

function Composer() {
  const { models, status, error: modelError, reload } = useModels(PROVIDER)
  const { text, thinking, streaming, error, done, send, abort } = useChat()
  const { result, testing, test } = useModelTest()

  return (
    <section>
      <h2>LLM playground</h2>
      <button onClick={reload}>↻ Refresh models ({status})</button>
      {modelError && <p style={{ color: 'crimson' }}>{modelError}</p>}

      <ul>
        {models.map((m) => (
          <li key={m}>
            <button disabled={testing} onClick={() => test(m, PROVIDER)}>⚡ Test {m}</button>
          </li>
        ))}
      </ul>
      {result && (
        <p>
          {result.status === 'running' && '⏳ verifying with a 1-token call…'}
          {result.status === 'ok' && `✓ ${result.model} verified in ${result.ms} ms · ${(result.usage && result.usage.completion_tokens) || 1} token`}
          {result.status === 'bad' && `✕ ${result.error}`}
        </p>
      )}

      <button disabled={!models.length || streaming} onClick={() => send({
        provider: PROVIDER, model: models[0], maxTokens: 200,
        messages: [{ role: 'user', content: 'Describe a rainy street in one sentence.' }],
      })}>Generate</button>
      {streaming && <button onClick={abort}>Stop</button>}
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      <pre>{text}</pre>
      {thinking && <details><summary>Reasoning ({thinking.length} chars)</summary><pre>{thinking}</pre></details>}
      {done && <small>finish: {done.finish} · {done.ms} ms</small>}
    </section>
  )
}

/* Optional composition: if you ALSO copy the cps-logger folder, pass its instance
   as `logger` below and wrap the tree in its <LoggerProvider> — nothing in
   cps-llm imports it, so the folder works with or without it. */
export default function App() {
  const client = useMemo(() => createLLMClient({
    // logger: logs,                       // ← optional, any {llmReq,llmRes,...} object
    dev: typeof import.meta !== 'undefined' && import.meta.env ? !!import.meta.env.DEV : false,
    origin: typeof location !== 'undefined' ? location.origin : '',
    // Keys live wherever YOUR app keeps them — this module never reads storage implicitly.
    getConfig: () => ({ key: '' }),
  }), [])

  return <LLMProvider client={client}><Composer /></LLMProvider>
}
