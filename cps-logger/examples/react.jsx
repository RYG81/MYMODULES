/* React example — copy the folder into your app and adjust the import paths. */
import React, { useMemo } from 'react'
import { createLogger } from '../index.js'                       // or 'cps-logger'
import { LoggerProvider, useLogStream, useLogCounts, useLogText } from '../src/react.js'

function LogPanel() {
  const records = useLogStream({ tail: 100 })
  const counts = useLogCounts()
  const text = useLogText({ meta: { route: 'studio' } })

  const copy = () => navigator.clipboard && navigator.clipboard.writeText(text)

  return (
    <section>
      <h2>Diagnostics</h2>
      <p>{counts.error} errors · {counts.warn} warnings · {counts.info} info</p>
      <button onClick={copy}>Copy log</button>
      <div style={{ maxHeight: 320, overflow: 'auto', fontFamily: 'monospace', fontSize: 12 }}>
        {records.map((r) => (
          <div key={r.n} style={{ color: r.level === 'error' ? 'crimson' : undefined }}>
            +{r.ms}ms {r.level.toUpperCase()} [{r.tag}] {r.msg}
          </div>
        ))}
      </div>
    </section>
  )
}

export default function App() {
  const logs = useMemo(() => {
    const l = createLogger({ label: 'My React app', maxEntries: 2000 })
    l.installLogCapture()   // mirror console + errors + fetch into the ring buffer
    return l
  }, [])
  return <LoggerProvider value={logs}><LogPanel /></LoggerProvider>
}
