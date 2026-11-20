// ─────────────────────────────────────────────────────────────────────────────
// cps-llm/react — optional React bindings.
//
// Written WITHOUT JSX (React.createElement) so this file is valid plain .js and
// works in any React 18+ project without a JSX transform. Import it only if your
// app uses React; the core client (index.js) has no React dependency at all.
// ─────────────────────────────────────────────────────────────────────────────
import {
  createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react'
import { createLLMClient } from './client.js'

export const LLMContext = createContext(null)

/** Provide a client to the tree. Either pass `client` or `options` (a client is
 *  created once with useMemo). `client` wins when both are given. */
export function LLMProvider({ client, options, children }) {
  const made = useMemo(() => (client ? null : createLLMClient(options || {})), [client, options])
  const value = client || made
  return createElement(LLMContext.Provider, { value }, children)
}

/** The client from context. Throws a useful error instead of silently returning
 *  undefined when the provider is missing. */
export function useLLM() {
  const c = useContext(LLMContext)
  if (!c) throw new Error('useLLM: wrap this component in <LLMProvider client={…}>. Or call createLLMClient() directly for non-React code.')
  return c
}

/** Live model list for a provider. Returns { models, status, error, reload }.
 *  `status`: 'idle' | 'loading' | 'ok' | 'error'. */
export function useModels(providerId, { client, auto = true } = {}) {
  const ctx = useContext(LLMContext)
  const c = client || ctx
  const [models, setModels] = useState([])
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  const reload = useCallback(async () => {
    if (!c || !providerId) return
    setStatus('loading'); setError('')
    try {
      const list = await c.listModels(providerId)
      if (!alive.current) return
      setModels(list); setStatus('ok')
    } catch (e) {
      if (!alive.current) return
      setError((e && e.message) || String(e)); setStatus('error')
    }
  }, [c, providerId])

  useEffect(() => { if (auto) reload() }, [auto, reload])
  return { models, status, error, reload }
}

/** One-token model verification. Returns { result, testing, test, clear }. */
export function useModelTest({ client } = {}) {
  const ctx = useContext(LLMContext)
  const c = client || ctx
  const [result, setResult] = useState(null)
  const [testing, setTesting] = useState(false)
  const seq = useRef(0)
  const test = useCallback(async (model, providerId) => {
    if (!c || !model) return null
    const n = ++seq.current
    setTesting(true)
    setResult({ model, status: 'running' })
    const res = await c.testModel({ provider: providerId, model })
    if (n !== seq.current) return null
    setTesting(false)
    const out = res.ok
      ? { ...res, status: 'ok' }
      : { ...res, status: 'bad' }
    setResult(out)
    return out
  }, [c])
  const clear = useCallback(() => { seq.current++; setTesting(false); setResult(null) }, [])
  return { result, testing, test, clear }
}

/** Streaming chat. Returns { text, thinking, streaming, error, done, send, abort }.
 *  `send({ provider, model, messages, … })` streams content deltas into `text`. */
export function useChat({ client, onDelta, onDone } = {}) {
  const ctx = useContext(LLMContext)
  const c = client || ctx
  const [text, setText] = useState('')
  const [thinking, setThinking] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)
  const ctrl = useRef(null)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false; if (ctrl.current) ctrl.current.abort() }, [])

  const abort = useCallback(() => { if (ctrl.current) ctrl.current.abort() }, [])

  const send = useCallback(async (opts) => {
    if (!c) { setError('No LLM client — wrap in <LLMProvider>'); return null }
    if (ctrl.current) ctrl.current.abort()
    const ac = new AbortController()
    ctrl.current = ac
    setText(''); setThinking(''); setError(''); setDone(null); setStreaming(true)
    let full = '', think = ''
    try {
      const stream = c.streamChat({
        ...opts,
        signal: ac.signal,
        onThinking: (t) => { think += t; if (alive.current) setThinking(think) },
        onDone: (r) => { if (alive.current) setDone(r); if (onDone) onDone(r) },
      })
      for await (const delta of stream) {
        if (!alive.current || ac.signal.aborted) break
        full += delta
        if (alive.current) setText(full)
        if (onDelta) onDelta(delta, full)
      }
      if (!alive.current) return null
      setStreaming(false)
      return { content: full, thinking: think }
    } catch (e) {
      if (!alive.current) return null
      setStreaming(false)
      setError((e && e.message) || String(e))
      return null
    } finally {
      ctrl.current = null
    }
  }, [c, onDelta, onDone])

  return { text, thinking, streaming, error, done, send, abort }
}
