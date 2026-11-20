// Public entry — framework-agnostic. React integration lives at `cps-llm/react`
// so a plain-JS/SSR consumer never needs React installed.
export * from './src/client.js'
export * from './src/providers.js'
export { default } from './src/client.js'
