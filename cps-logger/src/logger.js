// ─────────────────────────────────────────────────────────────────────────────
// cps-logger — portable log capture.
//
// Zero dependencies, no DOM/framework globals at import time. A logger instance
// keeps a bounded ring buffer of every event, mirrors console/errors/fetch into
// it when you opt in, and logs LLM traffic IN FULL (requests, responses and
// reasoning streams are never truncated). Exportable as a text file for a bug
// report. Every instance is isolated — create one per app, per tenant, per test.
//
//   const log = createLogger({ maxEntries: 2000 })
//   log.installLogCapture()
//   log.logger.info('app', 'ready')
// ─────────────────────────────────────────────────────────────────────────────

const hrNow = () =>
  (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now()
const isoNow = () => new Date().toISOString()

const DEFAULTS = {
  maxEntries: 4000,
  formatLimit: 1200,
  label: 'App log',
  captureConsole: true,
  captureErrors: true,
  captureFetch: true,
  exposeGlobal: true,
  globalName: 'cpsLogs',
  /** Console sink. Defaults to the global console; pass a fake sink in tests. */
  console: null,
}

/* ── console styling (badges are optional — sink may be a plain object) ────── */
const style = (color, bg = 'transparent') =>
  `color:${color};background:${bg};font-weight:700;padding:1px 5px;border-radius:3px;font-family:ui-monospace,monospace`
const BRAND = style('#fff', '#6d28d9')
export const TAG_COLOR = {
  llm: '#22d3ee', vision: '#fbbf24', ollama: '#a3e635', fetch: '#7dd3fc',
  status: '#c4b5fd', console: '#94a3b8', window: '#f87171', promise: '#f87171',
  boot: '#6ee7b7', log: '#94a3b8',
}
export const LEVEL_BG = { error: '#7f1d1d', warn: '#78350f', info: '#1e3a5f', debug: '#334155' }
export const LOG_COLORS = { TAG_COLOR, LEVEL_BG }

/** Format one value for a ring-buffer record. Objects are JSON-stringified and
 *  capped (the FULL text still goes to the console group for LLM traffic). */
export function makeFormatter(limit = 1200) {
  return function fmt(v, depth = 0) {
    if (v instanceof Error) return `${v.name}: ${v.message}\n${v.stack || ''}`
    if (typeof v === 'string') return v
    if (typeof v === 'function') return `[fn ${v.name || 'anon'}]`
    if (v === undefined) return 'undefined'
    if (v === null) return 'null'
    if (typeof v !== 'object') return String(v)
    if (depth > 2) return '[…]'
    if (typeof HTMLElement !== 'undefined' && v instanceof HTMLElement) {
      return `<${v.tagName.toLowerCase()}${v.id ? '#' + v.id : ''}>`
    }
    try {
      const s = JSON.stringify(v, (k, val) => (typeof val === 'number' ? Math.round(val * 1e4) / 1e4 : val))
      return s && s.length > limit ? s.slice(0, limit) + `…(+${s.length - limit} chars)` : s
    } catch (e) { return Object.prototype.toString.call(v) }
  }
}

/**
 * Create an isolated logger.
 * @param {object} options see DEFAULTS
 * @returns {object} { logger, log, onLog, getLogs, clearLogs, counts, logText,
 *   downloadLogs, installLogCapture, uninstallLogCapture, installed, LOG_COLORS }
 */
export function createLogger(options = {}) {
  const opt = { ...DEFAULTS, ...options }
  const buf = []
  const listeners = new Set()
  let seq = 0
  const t0 = hrNow()
  const fmt = makeFormatter(opt.formatLimit)
  const sink = opt.console || (typeof console !== 'undefined' ? console : null)
  const rawConsole = {}
  const savedConsole = {}
  const handlers = {}
  let installed = false
  let originalFetch = null

  /** Push one record into the ring buffer and notify subscribers. */
  function log(level, tag, ...args) {
    const rec = {
      n: ++seq,
      ts: isoNow(),
      ms: Math.round(hrNow() - t0),
      level,
      tag,
      msg: args.map((a) => fmt(a)).join(' '),
    }
    buf.push(rec)
    if (buf.length > opt.maxEntries) buf.splice(0, buf.length - opt.maxEntries)
    listeners.forEach((f) => { try { f(rec) } catch (e) { /* a bad listener must not break logging */ } })
    return rec
  }

  /* Console groups use the captured original console after installLogCapture(),
     or the injected sink before it — so llmReq/llmRes work in tests and SSR too. */
  const groupConsole = () => (installed ? rawConsole : (sink || {}))

  const logger = {
    debug: (tag, ...a) => log('debug', tag, ...a),
    info: (tag, ...a) => log('info', tag, ...a),
    warn: (tag, ...a) => log('warn', tag, ...a),
    error: (tag, ...a) => log('error', tag, ...a),

    /** FULL request — every message body is printed verbatim, no slicing. */
    llmReq(provider, endpoint, payload) {
      const color = TAG_COLOR.llm
      const msgs = payload.messages || []
      const chars = msgs.reduce((a, m) => a + (typeof m.content === 'string' ? m.content.length : 0), 0)
      const imgCount = msgs.reduce((a, m) => a + ((m.images && m.images.length) || 0), 0)
      const c = groupConsole()
      if (c.groupCollapsed) {
        c.groupCollapsed(`%c CPS %c ${provider.toUpperCase()} ↑ %c ${payload.model || '—'} %c ${chars} chars${imgCount ? ' · ' + imgCount + ' img' : ''}`,
          BRAND, style('#000', color), style('#aaa'), style('#64748b'))
        msgs.forEach((m, i) => {
          const rc = m.role === 'system' ? '#a78bfa' : m.role === 'user' ? '#34d399' : '#fb923c'
          c.log(`%c  [${i}] ${String(m.role || '?').toUpperCase()}`, style(rc), String(m.content ?? ''))
          if (m.images && m.images.length) {
            m.images.forEach((b64, j) => c.log(`%c  [${i}] image ${j + 1}`, style('#fbbf24'),
              `base64 ${(b64 || '').length} chars (~${Math.round((b64 || '').length * 0.75 / 1024)} KB)`))
          }
        })
        const params = {}
        for (const k of ['temperature', 'max_tokens', 'top_p', 'stream', 'format', 'response_format', 'keep_alive']) {
          if (payload[k] !== undefined) params[k] = payload[k]
        }
        if (payload.options) Object.assign(params, payload.options)
        if (Object.keys(params).length) c.log('%cParams', style(color), params)
        c.groupEnd && c.groupEnd()
      }
      log('info', 'llm', `↑ ${provider}/${payload.model || '—'} @ ${endpoint} — ${msgs.length} messages, ${chars} chars` +
        (imgCount ? `, ${imgCount} image(s)` : '') + (payload.options ? `, opts ${JSON.stringify(payload.options)}` : ''))
    },

    /** FULL response — content AND reasoning/thinking are printed verbatim.
     *  Reasoning models can burn the whole output cap on thinking and emit ZERO
     *  content (finish=length); without the Thinking group there is nothing to
     *  inspect. The ring-buffer record carries the char counts and usage. */
    llmRes(provider, endpoint, { content = '', thinking = '', usage = null, finish = '', ms = 0 } = {}) {
      const color = TAG_COLOR.llm
      const c = groupConsole()
      if (c.groupCollapsed) {
        c.groupCollapsed(`%c CPS %c ${provider.toUpperCase()} ↓ %c ${ms}ms %c ${content.length} chars${thinking ? ` · think ${thinking.length} chars` : ''}${finish ? ' · ' + finish : ''}`,
          BRAND, style('#000', color), style('#6ee7b7', '#052e16'), style('#64748b'))
        c.log('%cContent', style(color), content)
        if (thinking) c.log('%cThinking', style('#a78bfa'), thinking)
        if (usage) c.log('%cTokens', style('#6ee7b7'),
          `prompt=${usage.prompt_tokens ?? '?'} completion=${usage.completion_tokens ?? '?'} total=${usage.total_tokens ?? '?'}` +
          (usage.total_ms ? ` · gen ${usage.total_ms}ms` : ''))
        c.groupEnd && c.groupEnd()
      }
      const tok = usage
        ? ` — tokens ${usage.prompt_tokens ?? '?'}/${usage.completion_tokens ?? '?'} (total ${usage.total_tokens ?? '?'})`
        : ''
      const th = thinking ? `, think ${thinking.length} chars` : ''
      log('info', 'llm', `↓ ${provider} ${ms}ms, ${content.length} chars${th}${tok}${finish && finish !== 'stop' ? `, finish=${finish}` : ''}`)
    },
  }

  /** Subscribe to new records. Returns an unsubscribe function. */
  function onLog(fn) { listeners.add(fn); return () => listeners.delete(fn) }
  /** Snapshot of the ring buffer (newest last). */
  function getLogs() { return buf.slice() }
  /** Empty the buffer and reset numbering. */
  function clearLogs() { buf.length = 0; seq = 0; log('info', 'log', 'cleared') }
  function counts() {
    const c = { debug: 0, info: 0, warn: 0, error: 0 }
    for (const r of buf) c[r.level] = (c[r.level] || 0) + 1
    return c
  }

  /** Render the whole buffer as a downloadable text report. */
  function logText(meta = {}) {
    const head = [
      `# ${opt.label}`,
      `generated : ${isoNow()}`,
      `userAgent : ${typeof navigator !== 'undefined' ? navigator.userAgent : 'n/a'}`,
      `url       : ${typeof location !== 'undefined' ? location.href : 'n/a'}`,
      ...Object.entries(meta).map(([k, v]) => `${k.padEnd(10)}: ${fmt(v)}`),
      `entries   : ${buf.length} (${JSON.stringify(counts())})`,
      ''.padEnd(78, '-'),
      '',
    ].join('\n')
    const body = buf.map((r) =>
      `${String(r.n).padStart(4, '0')} +${String(r.ms).padStart(7)}ms ${r.level.toUpperCase().padEnd(5)} [${r.tag}] ${r.msg}`
    ).join('\n')
    return head + body + '\n'
  }

  /** Download the report. In SSR / non-DOM runtimes this just returns the text. */
  function downloadLogs(filename) {
    const text = logText()
    if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return text
    const blob = new Blob([text], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename || (opt.label.toLowerCase().replace(/\s+/g, '-') + '-' + isoNow().replace(/[:.]/g, '-').slice(0, 19) + '.txt')
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    return text
  }

  /** Mirror console + window errors + fetch into the ring buffer.
   *  Idempotent. Safe in SSR (guards `window`/`document`). */
  function installLogCapture(overrides = {}) {
    if (installed) return
    const o = { ...opt, ...overrides }
    installed = true
    for (const level of ['log', 'info', 'warn', 'error', 'debug', 'group', 'groupCollapsed', 'groupEnd']) {
      rawConsole[level] = sink && sink[level] ? sink[level].bind(sink) : () => {}
      savedConsole[level] = sink && sink[level]
    }
    if (o.captureConsole && sink) {
      for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
        const orig = rawConsole[level]
        sink[level] = (...args) => {
          log(level === 'log' ? 'info' : level, 'console', ...args)
          orig(...args)
        }
      }
    }
    const w = typeof window !== 'undefined' ? window : null
    if (w && o.captureErrors && w.addEventListener) {
      handlers.error = (e) => log('error', 'window', e.message, `at ${e.filename}:${e.lineno}:${e.colno}`, e.error || '')
      handlers.rejection = (e) => log('error', 'promise', 'Unhandled rejection:', e.reason)
      w.addEventListener('error', handlers.error)
      w.addEventListener('unhandledrejection', handlers.rejection)
    }
    if (w && o.captureFetch && typeof w.fetch === 'function') {
      const of = w.fetch.bind(w)
      originalFetch = w.fetch
      w.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input)
        const method = ((init && init.method) || 'GET').toUpperCase()
        const s = hrNow()
        try {
          const r = await of(input, init)
          log(r.ok ? 'debug' : 'error', 'fetch',
            `${method} ${url} → ${r.status} ${r.statusText} (${Math.round(hrNow() - s)}ms)`)
          return r
        } catch (e) {
          log('error', 'fetch', `${method} ${url} → network error (${Math.round(hrNow() - s)}ms):`, e)
          throw e
        }
      }
    }
    if (w && o.exposeGlobal) w[o.globalName] = { get: getLogs, text: logText, clear: clearLogs, download: downloadLogs }
    log('info', 'boot', `log capture installed — ${o.globalName} available (get/text/clear/download)`)
  }

  /** Restore the console methods / fetch / listeners that installLogCapture changed. */
  function uninstallLogCapture() {
    if (!installed) return
    if (sink) {
      for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
        if (savedConsole[level]) sink[level] = savedConsole[level]
      }
    }
    const w = typeof window !== 'undefined' ? window : null
    if (w) {
      if (handlers.error) w.removeEventListener && w.removeEventListener('error', handlers.error)
      if (handlers.rejection) w.removeEventListener && w.removeEventListener('unhandledrejection', handlers.rejection)
      if (originalFetch) w.fetch = originalFetch
      delete w[opt.globalName]
    }
    originalFetch = null
    installed = false
  }

  return {
    logger, log, onLog, getLogs, clearLogs, counts, logText, downloadLogs,
    installLogCapture, uninstallLogCapture,
    get installed() { return installed },
    LOG_COLORS,
    options: opt,
  }
}

/* ── ready-made singleton for apps that want a drop-in, one-line import ───── */
export const defaultLogger = createLogger()
export const logger = defaultLogger.logger
export const log = defaultLogger.log
export const onLog = defaultLogger.onLog
export const getLogs = defaultLogger.getLogs
export const clearLogs = defaultLogger.clearLogs
export const counts = defaultLogger.counts
export const logText = defaultLogger.logText
export const downloadLogs = defaultLogger.downloadLogs
export const installLogCapture = defaultLogger.installLogCapture
export const uninstallLogCapture = defaultLogger.uninstallLogCapture

export default createLogger
