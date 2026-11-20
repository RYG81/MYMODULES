# Changelog — cps-logger

## 1.0.0

First standalone release. Extracted from CinePrompt Studio's log capture layer.

- `createLogger()` factory (isolated instances) plus a ready-made singleton and convenience exports.
- Bounded ring buffer, `onLog` subscriptions, `counts`, `logText` report and `downloadLogs` (SSR-safe).
- Opt-in, reversible `installLogCapture()` for console, window errors/unhandled rejections and fetch.
- FULL LLM request/response console groups — content AND reasoning/thinking, never truncated — with char counts and usage in the ring records.
- Optional React bindings (`LoggerProvider`, `useLogger`, `useLogStream`, `useLogCounts`, `useLogText`), written without JSX.
- Full documentation (`README.md`, `docs/API.md`), runnable examples and a zero-dependency test suite with a take-and-go structure check.
