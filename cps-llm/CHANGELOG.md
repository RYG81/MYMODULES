# Changelog — cps-llm

## 1.0.0

First standalone release. Extracted from CinePrompt Studio's provider/LLM layer.

- `createLLMClient()` with injected config, logger and fetch — no `import.meta.env`, `localStorage`, `location` or `window`.
- 20-provider plain-data registry with free-tier filter sets, min-gap hints and CORS proxy map.
  (Agnes AI — free Flash text models, `https://apihub.agnes-ai.com/v1` — was added in the
  2026-11 audit of open-free-llm-api/awesome-freellm-apis and mirrored from the app.)
- OpenAI-compatible SSE + Ollama NDJSON streaming; content deltas only, full reasoning/thinking capture.
- Per-base whole-stream queue, waited `Retry-After` retries and actionable HTTP error classification.
- `listModels()`, `chat()`, one-token `testModel()` verification with full response logging.
- Optional React bindings (`LLMProvider`, `useLLM`, `useModels`, `useModelTest`, `useChat`), written without JSX.
- Full documentation (`README.md`, `docs/API.md`, `docs/PROVIDERS.md`, `docs/MIGRATION.md`), runnable examples and a zero-dependency test suite with a take-and-go structure check.
