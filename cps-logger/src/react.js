// ─────────────────────────────────────────────────────────────────────────────
// cps-logger/react — optional React bindings (no JSX, React 18+).
// The core logger (index.js) has no React dependency.
// ─────────────────────────────────────────────────────────────────────────────
import { createContext, createElement, useContext, useEffect, useState } from 'react'
import { defaultLogger } from './logger.js'

export const LoggerContext = createContext(defaultLogger)

/** Provide a logger instance to the tree. */
export function LoggerProvider({ value, children }) {
  return createElement(LoggerContext.Provider, { value: value || defaultLogger }, children)
}

/** The logger instance from context (falls back to the default singleton). */
export function useLogger() { return useContext(LoggerContext) || defaultLogger }

/** Subscribe to a bounded tail of the ring buffer. Re-renders on every matching
 *  record. `level` optionally filters (e.g. 'error'). */
export function useLogStream({ logger, tail = 200, level = '' } = {}) {
  const ctx = useLogger()
  const inst = logger || ctx
  const [records, setRecords] = useState(() => inst.getLogs().slice(-tail))
  useEffect(() => {
    setRecords(inst.getLogs().slice(-tail))
    return inst.onLog((rec) => {
      if (level && rec.level !== level) return
      setRecords((r) => [...r, rec].slice(-tail))
    })
  }, [inst, tail, level])
  return records
}

/** Live level counts for a status pill. */
export function useLogCounts({ logger } = {}) {
  const ctx = useLogger()
  const inst = logger || ctx
  const [c, setC] = useState(() => inst.counts())
  useEffect(() => {
    setC(inst.counts())
    return inst.onLog(() => setC(inst.counts()))
  }, [inst])
  return c
}

/** The whole buffer as text — for a "copy log" / "download log" button.
 *  Recomputed whenever a new record arrives. */
export function useLogText({ logger, meta = {} } = {}) {
  const ctx = useLogger()
  const inst = logger || ctx
  const key = JSON.stringify(meta)
  const [text, setText] = useState(() => inst.logText(meta))
  useEffect(() => {
    setText(inst.logText(meta))
    return inst.onLog(() => setText(inst.logText(meta)))
  }, [inst, key])
  return text
}
