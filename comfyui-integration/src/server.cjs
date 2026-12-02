'use strict';
// Node HTTP handler. Reuses Studio's workflow and transport code, with a deliberately
// narrow API; never accepts a ComfyUI URL or filesystem path from a request.
const comfy = require('../lib/comfy');
const maps = require('../lib/workflow_map');
const graph = require('../lib/graph_edit');
const layout = require('../lib/graph_layout');
const catalog = require('../lib/node_catalog');
const controls = require('../lib/workflow_controls');
const recipes = require('../lib/recipes');

const actions = {
  analyze: b => maps.analyzeWorkflow(maps.normalizeApiWorkflow(b.workflow)),
  normalize: b => maps.normalizeApiWorkflow(b.workflow),
  bind: b => maps.applyBindings(maps.normalizeApiWorkflow(b.workflow), b.bindings || {}, b.values || {}),
  wireImages: b => comfy.wireImages(maps.normalizeApiWorkflow(b.workflow), b.images || []),
  imageCapacity: b => comfy.imageCapacity(maps.normalizeApiWorkflow(b.workflow)),
  inject: b => comfy.inject(maps.normalizeApiWorkflow(b.workflow), b.values || {}),
  validate: b => graph.validate(maps.normalizeApiWorkflow(b.workflow), b.options || {}),
  layout: b => layout.layoutGraph(maps.normalizeApiWorkflow(b.workflow)),
  edit: b => { const operations = { add: graph.addNode, remove: graph.removeNode, connect: graph.connect, disconnect: graph.disconnect, value: graph.setValue, rename: graph.renameNode }; if (!Object.hasOwn(operations, b.operation)) throw new Error('Unsupported graph operation.'); return operations[b.operation](maps.normalizeApiWorkflow(b.workflow), b.options || {}); },
  controls: b => controls.describe(maps.normalizeApiWorkflow(b.workflow), b.schema || {}),
  applyControls: b => controls.apply(maps.normalizeApiWorkflow(b.workflow), controls.validate(maps.normalizeApiWorkflow(b.workflow), b.schema || {}, b.overrides || [])),
  addSecondPass: b => recipes.addSecondPass(maps.normalizeApiWorkflow(b.workflow), b.options || {}),
  removeSecondPass: b => recipes.removeSecondPass(maps.normalizeApiWorkflow(b.workflow)),
  detectPasses: b => recipes.detectPasses(maps.normalizeApiWorkflow(b.workflow)),
  loraCapability: b => maps.loraCapability(maps.normalizeApiWorkflow(b.workflow)),
  insertLora: b => maps.insertLoraNode(maps.normalizeApiWorkflow(b.workflow), b.options || {}),
  updateLora: b => maps.loraSettings(maps.normalizeApiWorkflow(b.workflow), b.options || {}),
  removeLora: b => maps.removeLoraNode(maps.normalizeApiWorkflow(b.workflow), b.nodeId),
  setAsset: b => maps.setWorkflowAsset(maps.normalizeApiWorkflow(b.workflow), b.options || {}),
};
function send(res, status, data) { const body = JSON.stringify(data); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body); }
async function readJson(req, limit) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > limit) { const error = new Error('Request is too large.'); error.statusCode = 413; throw error; } chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { const error = new Error('Invalid JSON.'); error.statusCode = 400; throw error; }
}
function createComfyHandler({ prefix = '/api/comfy', maxBodyBytes = 24 * 1024 * 1024, authorize } = {}) {
  if (!prefix.startsWith('/') || prefix.endsWith('/')) throw new Error('prefix must start with / and have no trailing slash');
  return async function comfyHandler(req, res, next) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) { if (next) return next(); return false; }
    try {
      // Same-origin by default; host applications should also implement authentication.
      if (req.headers.origin) { const origin = new URL(req.headers.origin); if (origin.host !== req.headers.host) return send(res, 403, { error: 'Cross-origin requests are not allowed.' }); }
      if (authorize && !(await authorize(req))) return send(res, 403, { error: 'Forbidden.' });
      const route = url.pathname.slice(prefix.length);
      if (req.method === 'GET' && route === '/status') return send(res, 200, await comfy.ping());
      if (req.method === 'GET' && route === '/nodes') return send(res, 200, await comfy.objectInfo());
      if (req.method === 'GET' && route === '/catalog') return send(res, 200, catalog.normalizeCatalog(await comfy.objectInfo()));
      if (req.method === 'GET' && route === '/assets') return send(res, 200, await comfy.assetCatalog());
      if (req.method === 'GET' && route.startsWith('/jobs/')) { const id = decodeURIComponent(route.slice(6)); if (!id || id.length > 200) throw new Error('Invalid job ID.'); return send(res, 200, await comfy.job(id)); }
      if (req.method === 'GET' && route === '/image') {
        const filename = url.searchParams.get('filename'); const type = url.searchParams.get('type') || 'output'; const subfolder = url.searchParams.get('subfolder') || '';
        if (!filename || filename.length > 512 || subfolder.length > 512 || /[\\/]/.test(filename) || filename === '.' || filename === '..' || subfolder.split(/[\\/]/).some(part => part === '..') || !['output', 'temp'].includes(type)) throw new Error('Invalid image reference.');
        const response = await comfy.view({ filename, subfolder, type }); if (!response.ok) return send(res, response.status, { error: 'Could not retrieve ComfyUI image.' });
        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" });
        res.end(Buffer.from(await response.arrayBuffer())); return;
      }
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'Content-Type must be application/json.' });
        const body = await readJson(req, maxBodyBytes);
        if (route === '/upload') return send(res, 200, { images: await comfy.uploadImages(body.images) });
        if (route === '/jobs') {
          const workflow = maps.normalizeApiWorkflow(body.workflow);
          // Queueing is never retried; its result can be uncertain after a network failure.
          return send(res, 200, { promptId: await comfy.queue(workflow) });
        }
        if (route === '/interrupt') { await comfy.interrupt(); return send(res, 200, { ok: true }); }
        if (route.startsWith('/workflow/')) { const name = route.slice('/workflow/'.length); if (!Object.hasOwn(actions, name)) return send(res, 404, { error: 'Unknown workflow operation.' }); return send(res, 200, { result: await actions[name](body) }); }
      }
      return send(res, 404, { error: 'Unknown ComfyUI integration endpoint.' });
    } catch (error) { if (!res.headersSent) return send(res, error.statusCode || 400, { error: String(error.message || error) }); res.destroy(); }
  };
}
module.exports = { createComfyHandler, comfy, workflow: maps, graph, layout, catalog, controls, recipes };
