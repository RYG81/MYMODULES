/* Runnable offline example: `node examples/vanilla.mjs` */
import { createLogger } from '../index.js'

/* A quiet sink so the demo prints only its own output. In a browser, omit `console`
   and installLogCapture() will mirror devtools into the ring buffer. */
const sink = { log() {}, info() {}, warn() {}, error() {}, debug() {}, groupCollapsed() {}, groupEnd() {} }
const logs = createLogger({ label: 'vanilla example', maxEntries: 50, console: sink, exposeGlobal: false })

logs.installLogCapture()
logs.logger.info('boot', 'app ready')
logs.logger.warn('ui', 'slow render', { ms: 812 })
logs.logger.error('api', new Error('502 from upstream'))

const content = 'c'.repeat(3000) + ' CONTENT-END'
const thinking = 'r'.repeat(2000) + ' THINK-END'
logs.logger.llmReq('ollama', 'http://127.0.0.1:11434/api/chat', {
  model: 'qwen3:8b', messages: [{ role: 'user', content: 'ping' }], options: { num_predict: 1 },
})
logs.logger.llmRes('ollama', 'http://127.0.0.1:11434/api/chat', {
  content, thinking,
  usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5, total_ms: 250 },
  finish: 'length', ms: 26875,
})

console.log('records :', logs.getLogs().length)
console.log('counts  :', logs.counts())
console.log('llm ↓   :', logs.getLogs().find((r) => r.msg.startsWith('↓')).msg)
console.log('installed:', logs.installed)
logs.uninstallLogCapture()
console.log('installed:', logs.installed)
console.log('---- logText (first lines) ----')
console.log(logs.logText({ demo: 'offline' }).split('\n').slice(0, 9).join('\n'))
