# ABS Studio ComfyUI integration

A portable Node + React/Vite integration extracted from ABS Studio. The **backend** talks to ComfyUI, like Studio does; the browser calls the backend using relative same-origin URLs. The package has no runtime dependencies apart from Node 18+; the optional hook requires React 18+. ComfyUI and its models/custom nodes are separate installs.

## What is included

- The Studio ComfyUI transport: connection status, installed nodes and model/LoRA inventory, image upload, workflow submission, polling, output image retrieval, interrupt, model-path resolution, and safe GET retries (queue POST is **never retried**).
- Studio's API-workflow normalization and analysis, prompt/image/sampler bindings and injection, node graph editing and validation, automatic layout, workflow controls, LoRA and asset helpers, and second-pass recipes. These are exposed as server-side JavaScript exports as well as explicit HTTP operations.
- A framework-independent browser client and a React hook, plus a runnable Vite example.

This is the **ComfyUI integration**, not a copy of the Studio application. It does not include Studio's Photo Set director, project/session persistence, workflow manager/editor UI, catalog, model downloader, presets, bundled models or workflows. Host applications supply API-format workflows, persistence, and their own UI. Regular ComfyUI editor JSON is not an API workflow; export it with ComfyUI's API export. Some workflow operations rely on the installed node catalogue. Existing Studio workflows may rely on custom nodes or model files and will not work without them.

The Studio logic is vendored in `lib/` to make this folder independently installable; changes to the original Studio files will not automatically propagate. `lib/comfy.js` has a small change to report HTTP interrupt errors. When updating the vendored files, compare them with the upstream repository versions and rerun the tests.

## Try the example

Start ComfyUI on the backend machine (default `http://127.0.0.1:8188`). Then:

```sh
cd packages/comfyui-integration/example
npm install
npm run backend   # terminal 1; set COMFY_URL here if needed
npm run dev       # terminal 2
```

Open the Vite URL, paste an API workflow compatible with your installation, inspect it and queue it. The example does not bundle a workflow or models. `npm run build` verifies the Vite app. The package itself can be copied intact to another repository and installed with `npm install ../path/to/comfyui-integration`, or packaged with `npm pack`. It is not published to npm. When installing as a symlinked local folder, add `resolve: { dedupe: ['react', 'react-dom'] }` to your Vite config, as in the example, so the package and app share React.

## Add to an existing React + Vite app

1. Copy this package to your project or install its local tarball. Install React separately.
2. Mount the handler in a **Node server**, not in browser code:

```js
// backend.cjs
const http = require('node:http');
const { createComfyHandler } = require('@abs-studio/comfyui-integration/server');
const handler = createComfyHandler();
http.createServer((req, res) => handler(req, res, () => {
  res.writeHead(404); res.end('Not found');
})).listen(3001, '127.0.0.1');
```

Set `COMFY_URL` in the **backend** environment, e.g. `COMFY_URL=http://127.0.0.1:8188 node backend.cjs`. It is deliberately not supplied by the browser. For Express, mount the handler with `app.use(handler)` **before** JSON body-parsing middleware. Supply a `next` callback when the handler is mounted in an existing server.

3. In `vite.config.js`, proxy the relative API path to that backend (do not set `changeOrigin: true`; the handler compares the request Origin and Host):

```js
export default { server: { proxy: { '/api/comfy': { target: 'http://127.0.0.1:3001', changeOrigin: false } } } };
```

4. Use the hook:

```jsx
import { useComfyUI } from '@abs-studio/comfyui-integration/react';
function Generate({ workflow }) {
  const { client, status, images, error, run } = useComfyUI();
  return <section>
    <button onClick={() => run(workflow).catch(console.error)}>Generate</button>
    <p>{status} {error}</p>
    {images.map(img => <img key={`${img.subfolder}/${img.filename}`} src={client.imageUrl(img)} alt="Generated" />)}
  </section>;
}
```

`run()` queues once then polls. It resolves to the prompt ID after completion, including when ComfyUI reports an execution error; inspect `status` and `error`. A network error during queue submission has an **uncertain outcome**: check ComfyUI's queue before manually retrying. `stopWatching()` aborts polling, not generation. `client.interrupt()` interrupts ComfyUI's currently executing job **globally**, possibly another user's job; never expose it to untrusted users. Stopping observation or closing a browser does not cancel the queue.

## Client and workflow API

`createComfyClient({ base = '/api/comfy' })` from `/client` offers `status`, `nodes`, `catalog`, `assets`, `upload(dataUrls)`, `queue(workflow)`, `job(promptId)`, `imageUrl(image)`, `interrupt`, and `workflow(operation, data)`. All async calls except `imageUrl` accept an optional final AbortSignal. `upload` accepts PNG/JPEG/WebP/AVIF data URLs and returns ComfyUI filenames. Use `workflow('wireImages', { workflow, images })` or explicit bindings to place names into the graph; `wireImages` handles Studio's numbered image slots, while plain `LoadImage` inputs can be set via bindings. The handler does not implicitly change a submitted graph.

Workflow operations: `normalize`, `analyze`, `bind`, `inject`, `wireImages`, `imageCapacity`, `validate`, `layout`, `edit`, `controls`, `applyControls`, `loraCapability`, `insertLora`, `updateLora`, `removeLora`, `setAsset`, `detectPasses`, `addSecondPass`, `removeSecondPass`. Each accepts `{ workflow, ... }`; see the signatures of the corresponding vendored functions in `lib/` for `values`, `bindings`, `options`, schemas and returned shapes. For `controls` and `applyControls`, `schema` is the class-type map returned by `client.catalog()`. For graph validation/editing and recipes consult the corresponding function signatures, which may expect `{nodes: catalog}` or recipe options. Only explicit operations are available over HTTP; file-based workflow management is not exposed.

Server-side code may also import `{ comfy, workflow, graph, layout, catalog, controls, recipes }` from `/server`. These are the Studio functions and most operate on caller-provided objects. Workflow-map helpers that load/save files by name are Studio-specific and are not a portable persistence API: use your app's own storage. `comfy` uses the process-wide `COMFY_URL`, so all requests in one Node process target the same configured ComfyUI.

## Deployment and security

Vite's proxy is **development only**. In production, configure your web server/reverse proxy to route `/api/comfy/*` to the Node handler on the same origin. The browser must not use `localhost` to address the backend; that points to the visitor's computer. Use HTTPS where appropriate.

ComfyUI execution, uploads, model paths, outputs and interrupt are powerful capabilities. The example backend is for a trusted local development machine only; it has **no login**. Do not expose it or ComfyUI publicly. For shared deployments add host-app authentication/authorization, CSRF protection, rate limits, body limits, network isolation and a carefully scoped reverse proxy before enabling it. The handler rejects cross-origin browser requests and non-JSON POSTs but those are not authentication. It accepts an optional async `authorize(req)` callback, a `prefix`, and `maxBodyBytes` (default 24 MiB). Ensure your proxy preserves the external Host when forwarding requests with Origin, or implement equivalent origin protection at the trusted proxy. Output images are served with `nosniff` and a sandbox CSP. This package is not a multi-tenant isolation boundary.

## Tests

Run `npm test` in this directory. Tests use an in-process mock ComfyUI and do not require a GPU. A real ComfyUI/custom-node installation is needed to verify actual workflows and model compatibility.
