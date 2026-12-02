'use strict';
// Local ComfyUI HTTP API client.

const crypto = require('node:crypto');

const CLIENT_ID = crypto.randomUUID();
const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ComfyUI may close idle keep-alive connections or briefly stall while a model is loading.
// Retry only safe GET requests; never replay a prompt-queue POST where the first response may be lost.
async function getWithRetry(url, timeoutMs = 8000, retries = 1) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
      if (!RETRYABLE_HTTP.has(response.status) || attempt === retries) return response;
      lastError = new Error(`ComfyUI answered HTTP ${response.status}`);
      if (response.body) await response.body.cancel().catch(() => {});
    } catch (error) {
      lastError = error;
      if (attempt === retries) throw error;
    }
    await sleep(200 * (attempt + 1));
  }
  throw lastError || new Error('ComfyUI request failed.');
}

function mode() {
  return 'local';
}

function base() {
  return (process.env.COMFY_URL || 'http://127.0.0.1:8188').replace(/\/+$/, '');
}

async function ping() {
  const url = base();
  try {
    const res = await getWithRetry(`${url}/system_stats`, 8000, 1);
    if (!res.ok) return { ok: false, mode: 'local', url, error: `ComfyUI answered HTTP ${res.status}` };
    const stats = await res.json();
    const device = stats && stats.devices && stats.devices[0] ? stats.devices[0].name : '';
    return { ok: true, mode: 'local', url, device };
  } catch (err) {
    const detail = String(err && err.message || err || 'request failed');
    return { ok: false, mode: 'local', url, code: 'unreachable', error: `Cannot reach ComfyUI at ${url}. Is it running? (${detail})` };
  }
}

function comboValues(definition) {
  if (!Array.isArray(definition)) return [];
  const values = Array.isArray(definition[0]) ? definition[0] : [];
  return values.filter((value) => typeof value === 'string' && value.trim());
}

// The API's object_info is the authoritative list of installed node classes.
async function objectInfo() {
  const response = await getWithRetry(`${base()}/object_info`, 20000, 1);
  if (!response.ok) throw new Error(`ComfyUI answered HTTP ${response.status} while listing nodes.`);
  const info = await response.json();
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('ComfyUI returned an invalid node inventory.');
  return info;
}

// The same inventory, reduced to the model and LoRA filenames the app offers.
async function assetCatalog() {
  const info = await objectInfo();
  const assets = { checkpoint: [], unet: [], clip: [], vae: [], lora: [] };
  const groups = [
    ['checkpoint', ['CheckpointLoaderSimple', 'CheckpointLoader'], ['ckpt_name']],
    ['unet', ['UNETLoader', 'UnetLoader', 'DiffusionModelLoader'], ['unet_name', 'model_name']],
    ['clip', ['CLIPLoader', 'DualCLIPLoader', 'TripleCLIPLoader', 'QuadrupleCLIPLoader'], ['clip_name', 'clip_name1', 'clip_name2', 'clip_name3', 'clip_name4']],
    ['vae', ['VAELoader'], ['vae_name']],
    ['lora', ['LoraLoader', 'LoraLoaderModelOnly'], ['lora_name']],
  ];
  for (const [kind, classTypes, fields] of groups) {
    const values = new Set();
    for (const classType of classTypes) {
      const node = info[classType];
      const inputs = node && node.input || {};
      for (const section of ['required', 'optional']) {
        for (const field of fields) {
          for (const value of comboValues(inputs[section] && inputs[section][field])) values.add(value);
        }
      }
    }
    assets[kind] = [...values].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }
  return {
    source: 'ComfyUI',
    assets,
    counts: Object.fromEntries(Object.entries(assets).map(([kind, values]) => [kind, values.length])),
    support: { lora: Boolean(info.LoraLoader), loraModelOnly: Boolean(info.LoraLoaderModelOnly) },
  };
}

// A node that exists only to hold a written prompt (PrimitiveStringMultiline, PrimitiveString):
// the words are a plain value and a conditioning node downstream turns them into conditioning.
function isTextPrimitive(node) {
  return /PrimitiveString|StringPrimitive|PrimitiveText/i.test((node && node.class_type) || '') &&
    typeof ((node.inputs || {}).value) === 'string';
}

// Where a node keeps the words: "text" (CLIPTextEncode), "prompt" (TextEncodeQwenImage21,
// TextEncodeMOSSImageEdit), or "value" when the prompt is written in a string primitive.
function promptField(node) {
  const inputs = (node && node.inputs) || {};
  for (const key of ['text', 'prompt', 'value']) if (typeof inputs[key] === 'string') return key;
  for (const key of ['text', 'prompt', 'value']) if (key in inputs) return key;
  return 'text';
}

// Walks back from a conditioning link to the node that holds the text.
function findTextNode(workflow, nodeId, seen = new Set()) {
  if (seen.has(nodeId)) return null;
  seen.add(nodeId);
  const node = workflow[nodeId];
  if (!node || !node.inputs) return null;
  if (typeof node.inputs.text === 'string') return node;
  // A text encoder fed by upstream nodes: our prompt goes straight in.
  // Its field is "text", or "prompt" for some (TextEncodeQwenImage21).
  if (/TextEncode/.test(node.class_type || '') && ('text' in node.inputs || 'prompt' in node.inputs)) return node;
  // MiniMax H3 writes the prompt in a string primitive that feeds its conditioning node.
  if (isTextPrimitive(node)) return node;
  for (const value of Object.values(node.inputs)) {
    if (Array.isArray(value) && typeof value[0] === 'string') {
      const found = findTextNode(workflow, value[0], seen);
      if (found) return found;
    }
  }
  return null;
}

// Puts our values into a workflow in ComfyUI "API format".
// It finds the right nodes by what they are, so any similar workflow works.
// Image inputs: "images.image0", "images.image1"... (FLUX 3) or "images.image_1"... (Qwen 2.1).
const IMAGE_SLOT = /^images\.image(_?)(\d+)$/;
const takesImages = (template) => Object.values(template || {}).some((node) => node && node.inputs && (
  /LoadImage/i.test(node.class_type || '') ||
  Object.keys(node.inputs).some((key) => IMAGE_SLOT.test(key))
));

// Sends reference images (data URLs) to ComfyUI's input folder; returns names for LoadImage nodes.
async function uploadImages(refs) {
  const names = [];
  const parsed = (refs || []).map((ref, index) => {
    const match = /^data:(image\/(png|jpeg|webp|avif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(ref));
    if (!match) throw new Error(`Reference image ${index + 1} has an unsupported or invalid format. Use PNG, JPEG, WebP, or AVIF; no images were sent.`);
    return match;
  });
  for (const [i, m] of parsed.entries()) {
    const form = new FormData();
    form.append('image', new Blob([Buffer.from(m[3], 'base64')], { type: m[1] }), `asb_ref_${Date.now()}_${i}.${m[2] === 'jpeg' ? 'jpg' : m[2]}`);
    form.append('overwrite', 'true');
    let res;
    try {
      res = await fetch(`${base()}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
    } catch (err) {
      throw new Error(`Cannot reach ComfyUI at ${base()}. Is it running?`);
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || !body.name) throw new Error('ComfyUI did not accept the reference image.');
    names.push(body.subfolder ? `${body.subfolder}/${body.name}` : body.name);
  }
  return names;
}

const isLink = (value) => Array.isArray(value) && typeof value[0] === 'string' && Number.isInteger(Number(value[1]));

// The picture input a slot already reads: walking back from its link stops at the first LoadImage
// on every path. A mask input is not followed, so a graph that loads a mask from another file
// keeps reading that file.
function upstreamLoadImages(wf, nodeId) {
  const found = [];
  const seen = new Set();
  const stack = [String(nodeId)];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const node = wf[id];
    if (!node || !node.inputs) continue;
    if (/LoadImage/i.test(node.class_type || '') && !/Mask/i.test(node.class_type || '')) {
      found.push(id);
      continue;
    }
    for (const [key, value] of Object.entries(node.inputs)) {
      if (/mask/i.test(key)) continue;
      if (isLink(value)) stack.push(String(value[0]));
    }
  }
  return found;
}

// Each picture replaces the file in the LoadImage that already feeds its slot, so the graph's own
// scaling - and the latent size it derives from the picture - keep working. A slot with no
// LoadImage behind it gets one, with a collision-safe ID.
function wireImages(wf, images) {
  if (!wf || typeof wf !== 'object') return wf;
  const names = Array.isArray(images) ? images : [];
  const slotKeys = (node) => Object.keys(node.inputs).filter((key) => IMAGE_SLOT.test(key));
  const slotNodes = Object.values(wf).filter((node) => node && node.inputs && slotKeys(node).length);
  if (!names.length || !slotNodes.length) return wf;

  const indexes = new Set();
  for (const node of slotNodes) for (const key of slotKeys(node)) indexes.add(Number(IMAGE_SLOT.exec(key)[2]));
  const start = Math.min(...indexes);
  const pictureFor = (index) => names[index - start];

  const used = new Set(Object.keys(wf));
  const nodeFor = new Map(); // slot index -> the LoadImage that carries its picture
  const newLoadImage = (index) => {
    let id = `cd_ref_${index}`;
    for (let suffix = 1; used.has(id); suffix += 1) id = `cd_ref_${index}_${suffix}`;
    used.add(id);
    wf[id] = { class_type: 'LoadImage', inputs: { image: pictureFor(index) }, _meta: { title: `Reference ${index - start + 1}` } };
    return id;
  };

  for (const node of slotNodes) {
    for (const key of slotKeys(node)) {
      const index = Number(IMAGE_SLOT.exec(key)[2]);
      const name = pictureFor(index);
      if (!name) continue;
      const link = node.inputs[key];
      const loadImages = isLink(link) ? upstreamLoadImages(wf, link[0]) : [];
      if (loadImages.length) {
        for (const id of loadImages) wf[id].inputs.image = name;
        if (!nodeFor.has(index)) nodeFor.set(index, loadImages[0]);
        continue;
      }
      // Nothing to reuse on this slot: the picture gets a node of its own, shared by the slots
      // that read the same slot number.
      if (!nodeFor.has(index)) nodeFor.set(index, newLoadImage(index));
      node.inputs[key] = [nodeFor.get(index), 0];
    }
  }
  // A graph may declare more slots than the set has pictures. The empty ones are pointed at the
  // first picture rather than left holding the placeholder file the graph shipped with: her face
  // again is a true statement, a file that does not exist is a failed run.
  const first = nodeFor.get(start);
  let retargeted = false;
  if (first) {
    for (const node of slotNodes) {
      for (const key of slotKeys(node)) {
        const index = Number(IMAGE_SLOT.exec(key)[2]);
        if (pictureFor(index)) continue;
        node.inputs[key] = [first, 0];
        retargeted = true;
      }
    }
    if (retargeted) pruneOrphans(wf);
  }
  return wf;
}

// Everything the saved picture is made from, and nothing left over from a slot that no longer reads
// its own picture: an orphaned LoadImage still runs in ComfyUI, and its placeholder file may not exist.
function pruneOrphans(wf) {
  const sinks = Object.entries(wf).filter(([, node]) => /^(Save|Preview)/.test(node && node.class_type || ''));
  if (!sinks.length) return wf;
  const keep = new Set();
  const walk = (id) => {
    if (!id || keep.has(id) || !wf[id]) return;
    keep.add(id);
    for (const value of Object.values(wf[id].inputs || {})) if (isLink(value)) walk(value[0]);
  };
  for (const [id] of sinks) walk(id);
  for (const id of Object.keys(wf)) if (!keep.has(id)) delete wf[id];
  return wf;
}

// The latent is as big as the picture the graph is handed, rather than as big as a selector says.
function sizedFromPicture(wf, latent) {
  const linked = [latent.inputs.width, latent.inputs.height].filter(isLink);
  if (!linked.length) return false;
  return linked.some((link) => upstreamLoadImages(wf, link[0]).length > 0);
}

// guide: the uploaded face drawing, for a ControlNet workflow.
function inject(template, { prompt, seed, width, height, model, resolution, refs, images, guide, guideStrength }) {
  const wf = JSON.parse(JSON.stringify(template));
  if (images && images.length) wireImages(wf, images);
  const nodes = Object.entries(wf);

  let promptNode = null;
  for (const [, node] of nodes) {
    if (/^KSampler/.test(node.class_type) && Array.isArray(node.inputs.positive)) {
      promptNode = findTextNode(wf, node.inputs.positive[0]);
      if (promptNode) break;
    }
  }
  if (!promptNode) {
    const fallback = nodes.find(([, node]) => node.class_type === 'CLIPTextEncode');
    promptNode = fallback ? fallback[1] : null;
  }
  if (!promptNode) throw new Error('This workflow has no text prompt node I can fill.');
  promptNode.inputs[promptField(promptNode)] = prompt;

  for (const [, node] of nodes) {
    if (typeof node.inputs.seed === 'number') node.inputs.seed = seed;
    if (typeof node.inputs.noise_seed === 'number') node.inputs.noise_seed = seed;
    // An image-to-image graph sizes its latent from the picture it is given (a GetImageSize link
    // that reads a LoadImage): that link is the frame, so the number in the panel must not replace
    // it. A size that comes from the graph's own selector is the app's to set, as it always was.
    if (/^Empty.*Latent/.test(node.class_type) && 'width' in node.inputs && 'height' in node.inputs &&
        !sizedFromPicture(wf, node)) {
      node.inputs.width = width;
      node.inputs.height = height;
    }
    if (guide && node.class_type === 'LoadImage' && node.inputs.image === 'GUIDE') node.inputs.image = guide;
    if (guide && guideStrength !== undefined && node.class_type === 'QwenImageDiffsynthControlnet' && 'strength' in node.inputs) node.inputs.strength = guideStrength;
    if (node._meta && node._meta.title === 'Guide size') {
      node.inputs.width = width;
      node.inputs.height = height;
    }
  }
  return prune(wf);
}

// Keep only the nodes the final image depends on (a workflow may end on a preview instead of a save).
function prune(wf) {
  const outputs = Object.keys(wf).filter((id) => /^(SaveImage|PreviewImage)/.test(wf[id].class_type || ''));
  if (!outputs.length) return wf;
  const keep = new Set();
  const visit = (id) => {
    if (keep.has(id) || !wf[id]) return;
    keep.add(id);
    for (const value of Object.values(wf[id].inputs || {})) {
      if (Array.isArray(value) && typeof value[0] === 'string') visit(value[0]);
    }
  };
  outputs.forEach(visit);
  for (const id of Object.keys(wf)) if (!keep.has(id)) delete wf[id];
  return wf;
}

function explainError(body) {
  if (!body) return 'ComfyUI refused the job.';
  const lines = [];
  if (typeof body.error === 'string') lines.push(body.error);
  if (body.error && body.error.message) lines.push(body.error.message);
  if (body.error && body.error.details) lines.push(body.error.details);
  if (typeof body.message === 'string') lines.push(body.message);
  if (body.node_errors) {
    for (const [id, info] of Object.entries(body.node_errors)) {
      const name = info.class_type || `node ${id}`;
      for (const error of info.errors || []) lines.push(`${name}: ${error.message}${error.details ? ` (${error.details})` : ''}`);
    }
  }
  return lines.length ? lines.join(' | ') : 'ComfyUI refused the job.';
}

// Resolve only model-loader filenames, against the exact input's own ComfyUI choices.
// A graph may have been exported from a machine with flat model folders. Preserve explicit
// paths and exact choices; a bare filename is portable only when its basename is unique.
const MODEL_INPUTS = {
  CheckpointLoaderSimple: ['ckpt_name'], CheckpointLoader: ['ckpt_name'],
  UNETLoader: ['unet_name'], UnetLoader: ['unet_name'], DiffusionModelLoader: ['model_name', 'unet_name'],
  CLIPLoader: ['clip_name'], ClipLoaderGGUF: ['clip_name'], DualCLIPLoader: ['clip_name1', 'clip_name2'],
  TripleCLIPLoader: ['clip_name1', 'clip_name2', 'clip_name3'],
  QuadrupleCLIPLoader: ['clip_name1', 'clip_name2', 'clip_name3', 'clip_name4'],
  VAELoader: ['vae_name'], LoraLoader: ['lora_name'], LoraLoaderModelOnly: ['lora_name'],
};
function resolveModelPaths(workflow, info) {
  const edits = [];
  for (const [id, node] of Object.entries(workflow || {})) {
    const fields = node && MODEL_INPUTS[node.class_type];
    if (!fields || !node.inputs) continue;
    const inputs = info && info[node.class_type] && info[node.class_type].input || {};
    for (const field of fields) {
      const value = node.inputs[field];
      if (typeof value !== 'string' || !value) continue;
      const options = comboValues((inputs.required || {})[field] || (inputs.optional || {})[field]);
      if (!options.length || options.includes(value)) continue;
      const normal = (name) => name.replace(/\\/g, '/');
      const normalized = normal(value);
      let matches = options.filter((option) => normal(option) === normalized);
      if (!matches.length && !normalized.includes('/')) {
        matches = options.filter((option) => normal(option).split('/').pop() === normalized);
      }
      if (matches.length > 1) {
        const error = new Error(`Node ${id} (${node.class_type}) has more than one installed match for ${field} "${value}": ${matches.join(', ')}. Choose the intended path in the workflow editor.`);
        error.code = 'ambiguous_model';
        throw error;
      }
      if (matches.length === 1) edits.push([node.inputs, field, matches[0]]);
    }
  }
  // Do not partly rewrite the graph if another input is ambiguous.
  for (const [inputs, field, value] of edits) inputs[field] = value;
}

async function queue(workflow) {
  // Inventory is a safe GET; if unavailable, retain the original graph and let ComfyUI
  // validate it as before. Never retry the queue POST, whose acceptance may be uncertain.
  let info = null;
  try { info = await objectInfo(); } catch (_) { /* older or temporarily unavailable ComfyUI */ }
  if (info) resolveModelPaths(workflow, info);
  let res;
  try {
    res = await fetch(`${base()}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: CLIENT_ID }),
      // Allow a loaded ComfyUI instance time to accept a large workflow, but never resend this POST.
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    const detail = String(err && err.message || err || 'request failed');
    throw new Error(`Cannot reach ComfyUI at ${base()} or confirm the job was accepted. The prompt may already be queued; check ComfyUI before retrying. (${detail})`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(explainError(body));
  if (!body || !body.prompt_id) throw new Error('ComfyUI did not return a job id.');
  return body.prompt_id;
}

// Finds every image a ComfyUI-style payload lists, wherever it sits in the JSON.
function collectImages(payload) {
  const found = [];
  const seen = new Set();
  (function walk(value, key) {
    if (!value || typeof value !== 'object') return;
    if (key === 'images' && Array.isArray(value)) {
      for (const img of value) {
        if (img && typeof img.filename === 'string' && (img.type === 'output' || img.type === 'temp' || !img.type)) {
          const id = `${img.subfolder || ''}/${img.filename}`;
          if (!seen.has(id)) {
            seen.add(id);
            found.push({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' });
          }
        }
      }
      return;
    }
    for (const [childKey, child] of Object.entries(value)) walk(child, childKey);
  })(payload, '');
  return found;
}

// Returns { status: 'queued' | 'running' | 'done' | 'error', images, error }.
// A transient failure of the history/queue GET must not mark a still-running generation as failed.
async function job(promptId) {
  let history = {};
  try {
    const res = await getWithRetry(`${base()}/history/${encodeURIComponent(promptId)}`, 10000, 1);
    if (!res.ok) return { status: 'queued', images: [], error: null, transient: true };
    history = await res.json();
  } catch (_) {
    return { status: 'queued', images: [], error: null, transient: true };
  }
  const entry = history[promptId];

  if (entry) {
    const status = entry.status || {};
    if (status.status_str === 'error') {
      const failed = (status.messages || []).find((message) => message[0] === 'execution_error');
      const detail = failed && failed[1] ? `${failed[1].node_type || 'a node'}: ${failed[1].exception_message || 'failed'}` : 'Generation failed in ComfyUI.';
      return { status: 'error', images: [], error: detail.trim() };
    }
    const images = [];
    for (const output of Object.values(entry.outputs || {})) {
      for (const image of output.images || []) {
        if (image.type === 'output' || image.type === 'temp' || !image.type) images.push({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' });
      }
    }
    if (images.length || status.completed) return { status: 'done', images, error: null };
  }

  try {
    const queueResponse = await getWithRetry(`${base()}/queue`, 8000, 1);
    if (!queueResponse.ok) return { status: 'queued', images: [], error: null, transient: true };
    const queueState = await queueResponse.json();
    const running = (queueState.queue_running || []).some((item) => item[1] === promptId);
    return { status: running ? 'running' : 'queued', images: [], error: null };
  } catch (_) {
    return { status: 'queued', images: [], error: null, transient: true };
  }
}

async function view({ filename, subfolder, type }) {
  const qs = new URLSearchParams({ filename, subfolder: subfolder || '', type: type || 'output' });
  return getWithRetry(`${base()}/view?${qs}`, 30000, 1);
}

/**
 * The bytes of a rendered frame, as the data URL a chained run hands to the next shot as its
 * <Picture 1>. A run that edits frame N into frame N+1 has to read back what ComfyUI wrote, and
 * the browser is not in the loop: the server does it between two queued jobs.
 */
async function imageDataUrl(image) {
  if (!image || !image.filename) throw new Error('ComfyUI returned no image to chain from.');
  const res = await view(image);
  if (!res.ok) throw new Error(`Cannot read ${image.filename} back from ComfyUI (${res.status}).`);
  const type = String(res.headers.get('content-type') || 'image/png').split(';')[0];
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new Error(`${image.filename} came back empty from ComfyUI.`);
  return `data:${type};base64,${bytes.toString('base64')}`;
}

/**
 * How many pictures one job may attach. A graph with image-slot nodes takes a list; a graph
 * with plain LoadImage nodes takes one picture through the image binding, which is the one a
 * chained run wants anyway (the frame before this one).
 */
function imageCapacity(template) {
  // Slots are numbered: a graph with "images.image_0" on two encoders reads one picture twice,
  // while "images.image0" and "images.image1" is a graph that takes two.
  const indexes = new Set();
  let loadImages = 0;
  for (const node of Object.values(template || {})) {
    if (!node || !node.inputs) continue;
    if (/LoadImage/i.test(node.class_type || '')) loadImages += 1;
    for (const key of Object.keys(node.inputs)) {
      const slot = IMAGE_SLOT.exec(key);
      if (slot) indexes.add(Number(slot[2]));
    }
  }
  return indexes.size || loadImages;
}

async function interrupt() {
  const response = await fetch(`${base()}/interrupt`, { method: 'POST', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`ComfyUI interrupt failed (HTTP ${response.status}).`);
}

module.exports = {
  objectInfo, ping, assetCatalog, resolveModelPaths, inject, queue, job, view, imageDataUrl, imageCapacity,
  interrupt, base, mode, collectImages, takesImages, uploadImages, wireImages, pruneOrphans };
