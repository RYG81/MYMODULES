/*
 * Second sampling pass.
 *
 * A second pass is the classic "hires fix": decode the first result, scale it,
 * encode it back, sample again with a lower denoise, decode that. Doing it by
 * hand is five nodes and four links; this module builds the whole chain from the
 * graph that is already there and can take it away again.
 *
 * Two shapes are supported, because the graphs in the wild come in two shapes:
 *  - a plain KSampler pass: the sampler is cloned (model, conditioning, sampler
 *    and scheduler settings come along for free) with a lower denoise;
 *  - a split-sampler pass (SamplerCustomAdvanced and friends): the sampler is
 *    cloned and its sigmas are re-pointed at a cloned scheduler with a lower
 *    denoise, so the second pass is a refinement rather than a second full run.
 *
 * Everything the recipe adds is titled "Pass 2 · ...", which is what makes the
 * removal path - and the pass count in the UI - possible without a sidecar file.
 */
const { normalizeApiWorkflow } = require('./workflow_map');

const MARK = 'Pass 2 · ';

const DECODE_CLASS = /VAEDecode|VaeDecode|VAEDecodeTiled/i;
const OUTPUT_CLASS = /^(SaveImage|PreviewImage)/;
const SCHEDULER_CLASS = /Scheduler|Sigmas/i;

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && (typeof value[0] === 'string' || Number.isInteger(value[0]));
}

function clone(graph) {
  return JSON.parse(JSON.stringify(normalizeApiWorkflow(graph)));
}

function report(catalog, classType) {
  return Boolean(catalog && catalog.nodes && catalog.nodes[classType]);
}

function freeId(graph) {
  const used = new Set(Object.keys(graph));
  const max = Math.max(0, ...[...used].map((id) => (/^\d+$/.test(id) ? Number(id) : 0)));
  let id = String(max + 1);
  while (used.has(id)) id = String(Number(id) + 1);
  return id;
}

function outputNodes(graph, catalog) {
  return Object.entries(graph).filter(([, node]) => {
    const known = catalog && catalog.nodes && catalog.nodes[node.class_type];
    if (known && known.output_node) return true;
    return OUTPUT_CLASS.test(node.class_type || '');
  });
}

function isMarked(node) {
  return Boolean(node && node._meta && String(node._meta.title || '').startsWith(MARK));
}

/** What passes does this graph already have? */
function detectPasses(graph, { catalog } = {}) {
  const nodes = normalizeApiWorkflow(graph);
  const marked = Object.entries(nodes).filter(([, node]) => isMarked(node)).map(([id]) => id);
  const outputs = outputNodes(nodes, catalog);
  const decodes = Object.entries(nodes).filter(([, node]) => DECODE_CLASS.test(node.class_type || '')).map(([id]) => id);
  // A split-sampler graph already samples in two stages inside one pass; say so,
  // otherwise "one pass" reads as a single call to the sampler.
  const split = Object.values(nodes).some((node) => /Split.*Sigmas|SigmasSplit/i.test(node.class_type || ''));
  return {
    pass_count: marked.length ? 2 : 1,
    second_pass: marked.length > 0,
    split,
    marked,
    outputs: outputs.map(([id]) => id),
    decodes,
  };
}

function upstreamOf(graph, node, field) {
  const value = node && node.inputs && node.inputs[field];
  if (!isLink(value)) return null;
  const source = graph[String(value[0])];
  return source ? { id: String(value[0]), slot: Number(value[1]), node: source } : null;
}

function findFirstPass(nodes, catalog) {
  for (const [outputId, output] of outputNodes(nodes, catalog)) {
    for (const field of Object.keys(output.inputs || {})) {
      const decodeRef = upstreamOf(nodes, output, field);
      if (!decodeRef || !DECODE_CLASS.test(decodeRef.node.class_type || '')) continue;
      if (isMarked(decodeRef.node)) continue;
      const samplerRef = upstreamOf(nodes, decodeRef.node, 'samples');
      if (!samplerRef) continue;
      return { outputId, outputField: field, decodeId: decodeRef.id, decode: decodeRef.node, samplerId: samplerRef.id, sampler: samplerRef.node };
    }
  }
  return null;
}

/** Pick the class to use for a step, falling back when one is not installed. */
function pickClass(catalog, preferred, fallback) {
  for (const candidate of preferred) if (report(catalog, candidate)) return candidate;
  return report(catalog, fallback) ? fallback : null;
}

function addSecondPass(graph, { catalog, upscale = 1.5, denoise = 0.45, seedOffset = 1000, steps = null } = {}) {
  const out = clone(graph);
  if (detectPasses(out, { catalog }).second_pass) throw new Error('This workflow already has a second pass.');
  const first = findFirstPass(out, catalog);
  if (!first) {
    throw new Error('Could not find a decode fed by a sampler in this workflow, so a second pass cannot be inserted automatically.');
  }
  const scaleClass = pickClass(catalog, ['ImageScaleBy'], 'ImageScale');
  const encodeClass = pickClass(catalog, ['VAEEncode'], 'VAEEncode');
  if (!scaleClass || !encodeClass) throw new Error('This ComfyUI installation does not expose an upscale and a VAE encode node.');

  const added = [];
  const call = (bundle) => {
    const value = { nodeId: freeId(out), slot: 0, ...bundle };
    out[value.nodeId] = { class_type: value.class_type, inputs: value.inputs || {}, _meta: { title: value.title || `${MARK}${value.class_type}` } };
    added.push({ id: value.nodeId, class_type: value.class_type, title: out[value.nodeId]._meta.title });
    return value.nodeId;
  };

  const decodeOut = [first.decodeId, 0];
  const vae = first.decode.inputs && first.decode.inputs.vae;

  // 1. upscale the decoded first pass
  const scaleId = call({
    class_type: scaleClass,
    inputs: { image: decodeOut, upscale_method: 'lanczos', scale_by: Number(upscale) },
  });
  // 2. back into latent space
  const encodeId = call({
    class_type: encodeClass,
    inputs: { pixels: [scaleId, 0], ...(isLink(vae) ? { vae } : {}) },
  });

  // 3. clone the sampler, refining rather than restarting
  const samplerInputs = JSON.parse(JSON.stringify(first.sampler.inputs || {}));
  samplerInputs.latent_image = [encodeId, 0];
  if ('denoise' in samplerInputs) samplerInputs.denoise = Number(denoise);
  if ('seed' in samplerInputs) samplerInputs.seed = Number(samplerInputs.seed) + Number(seedOffset);
  if ('noise_seed' in samplerInputs) samplerInputs.noise_seed = Number(samplerInputs.noise_seed) + Number(seedOffset);
  if (steps != null) {
    if ('steps' in samplerInputs) samplerInputs.steps = Number(steps);
    if ('step_count' in samplerInputs) samplerInputs.step_count = Number(steps);
    if ('total_steps' in samplerInputs) samplerInputs.total_steps = Number(steps);
  }
  let schedulerId = null;
  if (!('denoise' in samplerInputs)) {
    // Split-sampler graphs take their schedule from a separate node: clone it.
    const sigmasField = Object.keys(samplerInputs).find((field) => isLink(samplerInputs[field]) &&
      SCHEDULER_CLASS.test((out[String(samplerInputs[field][0])] || {}).class_type || ''));
    if (!sigmasField) {
      throw new Error('This sampler takes no denoise setting and no scheduler link, so the second pass could not be softened.');
    }
    let sourceScheduler = out[String(samplerInputs[sigmasField][0])];
    let schedulerSlot = Number(samplerInputs[sigmasField][1]) || 0;
    // A splitter only hands one half of an existing schedule on; refining wants
    // the schedule itself, not a slice of it, so go one node further back.
    if (/Split/i.test(sourceScheduler.class_type || '')) {
      const inner = Object.values(sourceScheduler.inputs || {}).find((value) =>
        isLink(value) && SCHEDULER_CLASS.test((out[String(value[0])] || {}).class_type || ''));
      if (inner) {
        sourceScheduler = out[String(inner[0])];
        schedulerSlot = 0;
      }
    }
    const schedulerInputs = JSON.parse(JSON.stringify(sourceScheduler.inputs || {}));
    if ('denoise' in schedulerInputs) schedulerInputs.denoise = Number(denoise);
    if (steps != null && 'steps' in schedulerInputs) schedulerInputs.steps = Number(steps);
    schedulerId = call({ class_type: sourceScheduler.class_type, inputs: schedulerInputs, title: `${MARK}${sourceScheduler.class_type} · denoise ${denoise}` });
    samplerInputs[sigmasField] = [schedulerId, schedulerSlot];
  }
  const samplerId = call({
    class_type: first.sampler.class_type,
    inputs: samplerInputs,
    title: `${MARK}${first.sampler.class_type} · denoise ${denoise}`,
  });

  // 4. decode again and hand the output over to the new decode
  const decodeInputs = JSON.parse(JSON.stringify(first.decode.inputs || {}));
  decodeInputs.samples = [samplerId, 0];
  const decode2Id = call({ class_type: first.decode.class_type, inputs: decodeInputs, title: `${MARK}${first.decode.class_type}` });

  const output = out[first.outputId];
  const previous = output.inputs[first.outputField];
  output.inputs[first.outputField] = [decode2Id, 0];

  return {
    workflow: out,
    added,
    ids: { scaleId, encodeId, samplerId, decodeId: decode2Id, schedulerId },
    rewired: [{ node: first.outputId, field: first.outputField, from: previous, to: [decode2Id, 0] }],
    summary: { upscale: Number(upscale), denoise: Number(denoise), first_pass: { decode: first.decodeId, sampler: first.samplerId } },
  };
}

function removeSecondPass(graph) {
  const out = clone(graph);
  const passes = detectPasses(out);
  if (!passes.second_pass) throw new Error('This workflow has no second pass to remove.');
  const outputs = outputNodes(out);
  let restored = null;
  for (const [outputId, output] of outputs) {
    for (const [field, value] of Object.entries(output.inputs || {})) {
      if (!isLink(value)) continue;
      const decode = out[String(value[0])];
      if (!decode || !isMarked(decode)) continue;
      // Walk back through the marked chain to the decode that started it.
      let cursor = decode;
      let guard = 0;
      while (cursor && isMarked(cursor) && guard < 12) {
        const sampler = upstreamOf(out, cursor, 'samples');
        if (!sampler || !isMarked(sampler.node)) break;
        const encode = upstreamOf(out, sampler.node, 'latent_image');
        if (!encode || !isMarked(encode.node)) break;
        const scale = upstreamOf(out, encode.node, 'pixels');
        if (!scale || !isMarked(scale.node)) break;
        const upstream = upstreamOf(out, scale.node, 'image');
        if (!upstream) break;
        restored = { node: outputId, field, to: [upstream.id, upstream.slot] };
        break;
      }
      if (restored) break;
    }
    if (restored) break;
  }
  if (!restored) throw new Error('The second pass could not be traced back to its first pass.');
  out[restored.node].inputs[restored.field] = restored.to;
  for (const [id, node] of Object.entries(out)) if (isMarked(node)) delete out[id];
  return { workflow: out, restored };
}

module.exports = { addSecondPass, removeSecondPass, detectPasses, MARK, freeId };
