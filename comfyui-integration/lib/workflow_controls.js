'use strict';
// A deliberately small set of recognised widgets, never arbitrary graph inputs or links.
const groups = {
  CheckpointLoaderSimple: { ckpt_name: ['model', 'Checkpoint'] }, CheckpointLoader: { ckpt_name: ['model', 'Checkpoint'] },
  UNETLoader: { unet_name: ['model', 'Diffusion model'] }, UnetLoader: { unet_name: ['model', 'Diffusion model'] },
  DiffusionModelLoader: { model_name: ['model', 'Diffusion model'], unet_name: ['model', 'Diffusion model'] },
  CLIPLoader: { clip_name: ['model', 'Text encoder'] }, ClipLoaderGGUF: { clip_name: ['model', 'Text encoder (GGUF)'] }, DualCLIPLoader: { clip_name1: ['model', 'Text encoder 1'], clip_name2: ['model', 'Text encoder 2'] },
  TripleCLIPLoader: { clip_name1: ['model', 'Text encoder 1'], clip_name2: ['model', 'Text encoder 2'], clip_name3: ['model', 'Text encoder 3'] },
  QuadrupleCLIPLoader: { clip_name1: ['model', 'Text encoder 1'], clip_name2: ['model', 'Text encoder 2'], clip_name3: ['model', 'Text encoder 3'], clip_name4: ['model', 'Text encoder 4'] },
  VAELoader: { vae_name: ['model', 'VAE'] },
  LoraLoader: { lora_name: ['model', 'LoRA'], strength_model: ['model', 'Model strength'], strength_clip: ['model', 'Encoder strength'] },
  LoraLoaderModelOnly: { lora_name: ['model', 'LoRA'], strength_model: ['model', 'Model strength'] },
  KSampler: { steps: ['generation', 'Steps'], cfg: ['generation', 'CFG scale'], sampler_name: ['generation', 'Sampler'], scheduler: ['generation', 'Scheduler'], denoise: ['generation', 'Denoise'] },
  KSamplerAdvanced: { steps: ['generation', 'Steps'], cfg: ['generation', 'CFG scale'], sampler_name: ['generation', 'Sampler'], scheduler: ['generation', 'Scheduler'], denoise: ['generation', 'Denoise'] },
  KSamplerSelect: { sampler_name: ['generation', 'Sampler'] },
  BasicScheduler: { steps: ['generation', 'Steps'], scheduler: ['generation', 'Scheduler'], denoise: ['generation', 'Denoise'] },
  CFGGuider: { cfg: ['generation', 'CFG scale'] },
  FluxGuidance: { guidance: ['generation', 'Guidance'] },
};
const limits = { steps: [1, 10000, 1], cfg: [0, 100, 0.1], denoise: [0, 1, 0.01], guidance: [0, 100, 0.1], strength_model: [-20, 20, 0.05], strength_clip: [-20, 20, 0.05] };
function describe(graph, catalog = {}) {
  const controls = [];
  for (const [nodeId, node] of Object.entries(graph || {})) {
    const allowed = groups[node.class_type]; if (!allowed || !node.inputs) continue;
    const schema = catalog[node.class_type];
    for (const [field, [group, label]] of Object.entries(allowed)) {
      const value = node.inputs[field];
      if (value === undefined || Array.isArray(value) || !['number', 'string'].includes(typeof value)) continue;
      const spec = schema && Array.isArray(schema.inputs) ? schema.inputs.find((input) => input.name === field) : null;
      const control = { node: nodeId, field, group, label, title: node._meta && node._meta.title || node.class_type, value };
      if (typeof value === 'number' && limits[field]) {
        const [min, max, step] = limits[field];
        control.kind = 'number'; control.min = spec && Number.isFinite(spec.min) ? Math.max(min, spec.min) : min;
        control.max = spec && Number.isFinite(spec.max) ? Math.min(max, spec.max) : max;
        control.step = spec && Number.isFinite(spec.step) && spec.step > 0 ? spec.step : step;
        control.integer = field === 'steps' || (spec && spec.kind === 'int');
      } else if (typeof value === 'string') {
        control.kind = 'choice'; control.options = spec && spec.kind === 'combo' && Array.isArray(spec.options) ? spec.options : [];
      } else continue;
      controls.push(control);
    }
  }
  return controls;
}
function validate(graph, catalog, overrides) {
  if (!Array.isArray(overrides) || overrides.length > 100) throw new Error('Invalid workflow controls.');
  const available = new Map(describe(graph, catalog).map((c) => [`${c.node}\0${c.field}`, c]));
  const seen = new Set();
  return overrides.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid workflow control.');
    const key = `${entry.node}\0${entry.field}`, control = available.get(key);
    if (!control || seen.has(key)) throw new Error('Workflow control is unavailable or duplicated.');
    seen.add(key);
    if (control.kind === 'choice') {
      if (typeof entry.value !== 'string' || !control.options.includes(entry.value)) throw new Error(`${control.label}: choose an option installed in ComfyUI.`);
    } else if (typeof entry.value !== 'number' || !Number.isFinite(entry.value) || entry.value < control.min || entry.value > control.max || (control.integer && !Number.isInteger(entry.value))) {
      throw new Error(`${control.label}: choose a valid value between ${control.min} and ${control.max}.`);
    }
    return { node: control.node, field: control.field, value: entry.value };
  });
}
function apply(graph, overrides) {
  for (const item of overrides || []) {
    const node = graph[item.node];
    if (!node || !node.inputs || Array.isArray(node.inputs[item.field]) || !(item.field in node.inputs)) throw new Error('The workflow control no longer targets an editable input.');
    node.inputs[item.field] = item.value;
  }
  return graph;
}
module.exports = { describe, validate, apply };
