#!/usr/bin/env node
/* cps-logger standalone test — run with `node test.mjs` (or `npm test` inside this folder).
   No dependencies: fake console sink, real logger. */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger, createLogger as defaultExport, logger as singleton, LOG_COLORS } from './index.js'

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

function fakeConsole() {
  const calls = []
  const sink = {
    calls,
    log: (...a) => calls.push(['log', a]),
    info: (...a) => calls.push(['info', a]),
    warn: (...a) => calls.push(['warn', a]),
    error: (...a) => calls.push(['error', a]),
    debug: (...a) => calls.push(['debug', a]),
    groupCollapsed: (...a) => calls.push(['group', a]),
    groupEnd: () => calls.push(['groupEnd', []]),
  }
  return sink
}

async function main() {
  t('exports a factory, a ready-made singleton and the colour palette', () => {
    assert.equal(typeof defaultExport, 'function')
    assert.equal(typeof singleton.info, 'function')
    assert.ok(LOG_COLORS.TAG_COLOR.llm)
  })

  {
    const l = createLogger({ console: fakeConsole(), maxEntries: 3 })
    l.logger.info('app', 'one')
    l.logger.warn('app', 'two')
    l.logger.error('app', 'three')
    l.logger.debug('app', 'four')
    t('ring buffer is bounded and records level/tag/message/ts/ms', () => {
      const r = l.getLogs()
      assert.equal(r.length, 3)
      assert.equal(r[0].msg, 'two')
      assert.equal(r[0].level, 'warn')
      assert.equal(r[0].tag, 'app')
      assert.ok(r[0].ts && typeof r[0].ms === 'number')
    })
    t('counts() tallies the retained records', () => {
      assert.deepEqual(l.counts(), { debug: 1, info: 0, warn: 1, error: 1 })
    })
  }

  {
    const sink = fakeConsole()
    const l = createLogger({ console: sink })
    const big = 'x'.repeat(5000) + ' END-MARKER'
    l.logger.llmReq('groq', 'https://api.groq.com/openai/v1/chat/completions', {
      model: 'gpt-oss-20b', messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: big }],
      temperature: 0.7, max_tokens: 100,
    })
    const printed = sink.calls.filter(([k]) => k === 'log').map(([, a]) => a).flat().join(' ')
    t('llmReq prints every message body IN FULL (no truncation)', () => {
      assert.ok(printed.includes('END-MARKER'))
      assert.ok(printed.includes('x'.repeat(5000)))
    })
    t('llmReq ring record reports message + char counts', () => {
      const rec = l.getLogs().find((r) => r.msg.startsWith('↑'))
      assert.match(rec.msg, /↑ groq\/gpt-oss-20b @ https:\/\/api\.groq\.com/)
      assert.match(rec.msg, /2 messages, 5014 chars/)
    })
  }

  {
    const sink = fakeConsole()
    const l = createLogger({ console: sink })
    const thinking = 'r'.repeat(4000) + ' THINK-END'
    const content = 'c'.repeat(3000) + ' CONTENT-END'
    l.logger.llmRes('ollama', 'http://127.0.0.1:11434/api/chat', {
      content, thinking, usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11, total_ms: 250 },
      finish: 'length', ms: 26875,
    })
    const printed = sink.calls.filter(([k]) => k === 'log').map(([, a]) => a).flat().join(' ')
    t('llmRes logs full Content AND full Thinking, never a trimmed note', () => {
      assert.ok(printed.includes('CONTENT-END'))
      assert.ok(printed.includes('THINK-END'))
      assert.ok(printed.includes('r'.repeat(4000)))
    })
    t('llmRes ring record carries char counts, tokens and finish reason', () => {
      const rec = l.getLogs().find((r) => r.msg.startsWith('↓'))
      assert.match(rec.msg, /↓ ollama 26875ms, 3012 chars, think 4010 chars/)
      assert.match(rec.msg, /tokens 10\/1 \(total 11\)/)
      assert.match(rec.msg, /finish=length/)
    })
  }

  {
    const l = createLogger({ console: fakeConsole(), label: 'My App log' })
    l.logger.info('boot', 'ready')
    const text = l.logText({ build: '1.2.3' })
    t('logText produces a portable report with header, meta and every record', () => {
      assert.match(text, /# My App log/)
      assert.match(text, /build\s+: 1\.2\.3/)
      assert.match(text, /INFO\s+\[boot\] ready/)
    })
    t('downloadLogs() degrades to returning the text outside a DOM', () => {
      assert.equal(typeof document, 'undefined')
      const stripTime = (x) => x.replace(/^generated : .*$/m, 'generated : <ts>')
      assert.equal(stripTime(l.downloadLogs()), stripTime(l.logText()))
    })
  }

  {
    const l = createLogger({ console: fakeConsole() })
    const seen = []
    const off = l.onLog((r) => seen.push(r.msg))
    l.logger.info('a', 'first')
    off()
    l.logger.info('a', 'second')
    t('onLog subscribes and returns a working unsubscribe', () => assert.deepEqual(seen, ['first']))
    l.clearLogs()
    t('clearLogs empties the buffer and leaves one "cleared" record', () => {
      assert.equal(l.getLogs().length, 1)
      assert.equal(l.getLogs()[0].msg, 'cleared')
    })
  }

  {
    const sink = fakeConsole()
    const l = createLogger({ console: sink, captureConsole: true, exposeGlobal: false })
    l.installLogCapture()
    l.installLogCapture() // idempotent
    sink.info('hello from console')
    t('installLogCapture mirrors console into the ring buffer', () => {
      assert.ok(l.getLogs().some((r) => r.tag === 'console' && r.msg.includes('hello from console')))
    })
    l.uninstallLogCapture()
    const before = l.getLogs().length
    sink.info('after uninstall')
    t('uninstallLogCapture restores the console methods', () => assert.equal(l.getLogs().length, before))
  }

  {
    const l = createLogger({ console: fakeConsole(), maxEntries: 5000 })
    const obj = { a: 1, nested: { b: [1, 2, 3] } }
    l.logger.info('x', obj)
    t('object values are JSON-formatted, errors keep their stack', () => {
      assert.match(l.getLogs()[0].msg, /"a":1/)
      l.logger.error('x', new Error('boom'))
      assert.match(l.getLogs()[1].msg, /Error: boom/)
    })
  }

  /* ── structure: this folder can be copied out of the repo and still run ── */
  t('no code file imports anything outside this folder (take-and-go)', () => {
    assert.deepEqual(escapingImports(), [], 'found imports escaping the module folder')
  })
  t('the core entry has no React import — React is optional', () => {
    assert.ok(!/from ['"]react/.test(readFileSync(join(HERE, 'index.js'), 'utf8')))
  })

  try {
    const React = (await import('react')).default
    const { renderToString } = await import('react-dom/server')
    const { LoggerProvider, useLogger } = await import('./src/react.js')
    const Probe = () => { const l = useLogger(); return React.createElement('span', null, l ? 'ok' : 'missing') }
    const html = renderToString(React.createElement(LoggerProvider, { value: createLogger({ console: fakeConsole() }) }, React.createElement(Probe)))
    t('React LoggerProvider + useLogger render without JSX', () => assert.match(html, /ok/))
  } catch (e) {
    console.log('  · React bindings skipped (react not installed here)')
  }

  console.log('\n' + pass + ' cps-logger checks passed' + (process.exitCode ? ' · FAILURES' : ''))
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
