'use strict';
/**
 * Analyze ComfyUI API-format workflows and apply user bindings
 * (prompt, negative, image, checkpoint, lora, sampler, scheduler, …).
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const WORKFLOWS = path.join(ROOT, 'workflows');
const USER_WF = path.join(WORKFLOWS, 'user');
const siteData = require('./site_data');

const BINDINGS_FILE = siteData.writable('workflow_bindings.json');

/** Classify a node by class_type for binding UI. */
const ROLES = [
  { role: 'positive_prompt', match: /CLIPTextEncode|TextEncode|Prompt|SmZCLIPTextEncode|CLIPTextEncodeSDXL/i, prefer: (n) => /positive|prompt/i.test((n._meta && n._meta.title) || '') },
  { role: 'negative_prompt', match: /CLIPTextEncode|TextEncode|Prompt/i, prefer: (n) => /negative/i.test((n._meta && n._meta.title) || '') },
  { role: 'checkpoint', match: /CheckpointLoader|UNETLoader|UnetLoader/i },
  { role: 'clip', match: /CLIPLoader|DualCLIPLoader/i },
  { role: 'vae', match: /VAELoader/i },
  { role: 'lora', match: /LoraLoader|LoraLoaderModelOnly/i },
  { role: 'sampler', match: /KSampler|SamplerCustom|KSamplerAdvanced|Sampler/i },
  { role: 'scheduler', match: /BasicScheduler|Scheduler|KarrasSignal/i },
  { role: 'latent', match: /EmptyLatent|EmptySD3Latent|EmptyImage/i },
  { role: 'load_image', match: /LoadImage/i },
  { role: 'save_image', match: /SaveImage|PreviewImage/i },
  { role: 'vae_decode', match: /VAEDecode/i },
  { role: 'controlnet', match: /ControlNet|DiffsynthControlnet/i },
];

function titleOf(node) {
  return (node && node._meta && node._meta.title) || node.class_type || '';
}

function isLinkValue(value, nodeIds) {
  return Array.isArray(value) && value.length === 2 &&
    (typeof value[0] === 'string' || (typeof value[0] === 'number' && Number.isInteger(value[0]))) &&
    Number.isInteger(Number(value[1])) && Number(value[1]) >= 0 &&
    (!nodeIds || nodeIds.has(String(value[0])));
}

function isApiNodeMap(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length &&
    Object.values(value).every((node) => node && typeof node === 'object' &&
      typeof node.class_type === 'string' &&
      (node.inputs === undefined || (node.inputs && typeof node.inputs === 'object' && !Array.isArray(node.inputs)))));
}

/** Accept either an exported API node map or the `{ prompt: nodeMap }` request envelope. */
function normalizeApiWorkflow(value) {
  const workflow = value && isApiNodeMap(value.prompt) ? value.prompt : value;
  if (!isApiNodeMap(workflow)) {
    throw new Error('ComfyUI API workflow JSON required. In ComfyUI choose Workflow → Export API; regular workflow JSON cannot be queued.');
  }
  return workflow;
}

function listInputFields(node, nodeIds) {
  const inputs = (node && node.inputs) || {};
  const fields = [];
  for (const [key, val] of Object.entries(inputs)) {
    const linked = isLinkValue(val, nodeIds);
    fields.push({
      key,
      linked,
      // The editor needs to know where a link comes from, not only that it is one.
      link: linked ? [String(val[0]), Number(val[1])] : null,
      value: linked ? null : val,
      type: linked ? 'link' : Array.isArray(val) ? 'array' : typeof val,
    });
  }
  return fields;
}

function fieldSource(node, field) {
  if (!field || field.linked) return null;
  const key = String(field.key || '').toLowerCase();
  const label = `${node.title || ''} ${node.class_type || ''}`.toLowerCase();
  const isText = field.type === 'string';
  if (isText && (/negative/.test(key) || (/negative/.test(label) && /text|prompt|caption/.test(key)))) return 'negative';
  if (isText && (/^(text|prompt|positive|positive_prompt|prompt_text|text_g|text_l|caption|prompt_g|prompt_l)$/.test(key) ||
      (/prompt/.test(key) && /text|prompt/i.test(node.class_type || '')))) return 'prompt';
  if (/^(seed|noise_seed|seed_value|seed_number)$/.test(key)) return 'seed';
  if (/^(width|image_width|latent_width)$/.test(key)) return 'width';
  if (/^(height|image_height|latent_height)$/.test(key)) return 'height';
  if (/^(steps|step_count|total_steps|sampling_steps|num_steps)$/.test(key)) return 'steps';
  if (/^(cfg|cfg_scale|guidance|guidance_scale|guidance_strength)$/.test(key)) return 'cfg';
  if (/^(sampler|sampler_name)$/.test(key)) return 'sampler_name';
  if (/^(scheduler|scheduler_name)$/.test(key)) return 'scheduler';
  if (/^(denoise|denoise_strength)$/.test(key)) return 'denoise';
  if (/^(ckpt_name|checkpoint_name|unet_name)$/.test(key)) return 'checkpoint';
  if (/loadimage/i.test(node.class_type || '') && key === 'image') return 'image_1';
  return null;
}

// A TextGenerate output connected directly to a positive encoder. We deliberately support
// only an unambiguous prompt literal or a single string primitive; unknown chains need mapping
// work rather than a silent overwrite of an encoder or a ShowText widget.
function detectPromptEnhancement(workflow) {
  const wf = normalizeApiWorkflow(workflow);
  const pairs = [];
  for (const [id, node] of Object.entries(wf)) {
    if (!/CLIPTextEncode/i.test(node.class_type || '') || /negative/i.test((node._meta && node._meta.title) || '')) continue;
    const link = node.inputs && node.inputs.text;
    if (!Array.isArray(link) || link.length !== 2 || Number(link[1]) !== 0) continue;
    const generator = wf[String(link[0])];
    if (generator && /^(?:TextGenerate|TextGenerateV2)$/i.test(generator.class_type || '')) pairs.push({ encoder: id, generator: String(link[0]) });
  }
  if (!pairs.length) return null;
  if (pairs.length !== 1) return { supported: false, reason: 'Multiple enhanced positive encoders need an explicit mapping.' };
  const pair = pairs[0], prompt = wf[pair.generator].inputs && wf[pair.generator].inputs.prompt;
  if (typeof prompt === 'string') return { supported: true, ...pair, inputNode: pair.generator, inputField: 'prompt' };
  if (Array.isArray(prompt) && prompt.length === 2 && Number(prompt[1]) === 0) {
    const source = wf[String(prompt[0])];
    if (source && /^PrimitiveString(?:Multiline)?$/i.test(source.class_type || '') && source.inputs && typeof source.inputs.value === 'string') {
      return { supported: true, ...pair, inputNode: String(prompt[0]), inputField: 'value' };
    }
  }
  return { supported: false, ...pair, reason: 'Connect the text generator prompt to a string value or a PrimitiveString node.' };
}

// Validated per-workflow override; generated graphs get a private copy of the selected
// string so editing it cannot change another consumer of the same primitive.
function validateSystemPromptOverride(workflow, value) {
  if (value == null) return null;
  const wf = normalizeApiWorkflow(workflow), enhancement = detectPromptEnhancement(wf);
  if (!enhancement || !enhancement.supported) throw new Error('System prompt selection requires a supported enhanced prompt workflow.');
  const generator = wf[enhancement.generator];
  if (!generator.inputs || !Object.hasOwn(generator.inputs, 'system_prompt')) throw new Error('This text generator has no system_prompt input.');
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.node !== 'string' || typeof value.text !== 'string') throw new Error('Choose a system prompt node and enter its text.');
  const validNode = (id) => {
    const node = wf[id];
    return id !== enhancement.inputNode && node && /^PrimitiveString(?:Multiline)?$/i.test(node.class_type || '') && node.inputs && typeof node.inputs.value === 'string';
  };
  if (!validNode(value.node)) throw new Error('Choose a valid system prompt string node, not the input prompt.');
  if (value.text.length > 64000) throw new Error('The system prompt must be at most 64000 characters.');
  const drafts = value.drafts == null ? {} : value.drafts;
  if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts) || Object.keys(drafts).length > 30) throw new Error('Invalid system prompt edits.');
  let total = 0;
  for (const [id, text] of Object.entries(drafts)) {
    if (!validNode(id) || typeof text !== 'string' || text.length > 64000) throw new Error('Invalid system prompt edit.');
    total += text.length;
  }
  if (total > 200000) throw new Error('System prompt edits exceed the size limit.');
  return { node: value.node, text: value.text, drafts: { ...drafts } };
}

function analyzeWorkflow(workflow) {
  const wf = normalizeApiWorkflow(workflow);
  const enhancement = detectPromptEnhancement(wf);
  const nodes = [];
  const byRole = {};
  const nodeIds = new Set(Object.keys(wf));

  for (const [id, node] of Object.entries(wf)) {
    const entry = {
      id: String(id),
      class_type: node.class_type,
      title: titleOf(node),
      fields: listInputFields(node, nodeIds),
      roles: [],
    };
    for (const role of ROLES) {
      if (role.match.test(node.class_type)) {
        entry.roles.push(role.role);
        if (!byRole[role.role]) byRole[role.role] = [];
        byRole[role.role].push(entry.id);
      }
    }
    nodes.push(entry);
  }

  const isTextField = (node, field) => !field.linked && field.type === 'string' &&
    (/text|prompt|caption/i.test(field.key) || /CLIPTextEncode|TextEncode/i.test(node.class_type));
  const textInputs = nodes.flatMap((node) => node.fields
    .filter((field) => isTextField(node, field))
    .map((field) => ({ node, field })));
  const positiveInputs = textInputs.filter(({ node, field }) =>
    !/negative/i.test(`${node.title} ${field.key}`));
  const negativeInputs = textInputs.filter(({ node, field }) =>
    /negative/i.test(`${node.title} ${field.key}`));
  const positive = positiveInputs.find(({ node }) => /positive|prompt/i.test(node.title)) || positiveInputs[0] || null;
  const negative = negativeInputs[0] || textInputs.find(({ node }) => positive && node.id !== positive.node.id &&
    /CLIPTextEncode|TextEncode/i.test(node.class_type)) || null;

  const auto = {
    positive_prompt: positive ? positive.node.id : null,
    positive_field: positive ? positive.field.key : 'text',
    negative_prompt: negative ? negative.node.id : null,
    negative_field: negative ? negative.field.key : 'text',
    checkpoint: null,
    checkpoint_field: null,
    clip: null,
    vae: null,
    lora: [],
    sampler: null,
    load_image: null,
    load_image_field: 'image',
    seed_node: null,
    width_node: null,
    height_node: null,
  };

  if (enhancement && enhancement.supported) {
    auto.positive_prompt = enhancement.inputNode;
    auto.positive_field = enhancement.inputField;
  }

  const ckpt = nodes.find((node) => /CheckpointLoader/i.test(node.class_type));
  const unet = nodes.find((node) => /UNETLoader|UnetLoader/i.test(node.class_type));
  const modelLoader = ckpt || unet;
  if (modelLoader) {
    auto.checkpoint = modelLoader.id;
    auto.checkpoint_field = modelLoader.fields.find((field) => /^(ckpt_name|unet_name|model_name)$/i.test(field.key))?.key ||
      modelLoader.fields.find((field) => !field.linked)?.key || null;
  }

  const clip = nodes.find((node) => /CLIPLoader/i.test(node.class_type));
  if (clip) auto.clip = clip.id;
  const vae = nodes.find((node) => /VAELoader/i.test(node.class_type));
  if (vae) auto.vae = vae.id;
  auto.lora = nodes.filter((node) => /LoraLoader/i.test(node.class_type)).map((node) => node.id);

  const sampler = nodes.find((node) => /KSampler|SamplerCustom/i.test(node.class_type)) ||
    nodes.find((node) => node.fields.some((field) => ['seed', 'noise_seed'].includes(field.key)) &&
      node.fields.some((field) => ['steps', 'step_count', 'total_steps'].includes(field.key)));
  if (sampler) {
    auto.sampler = sampler.id;
    auto.seed_node = sampler.id;
  }

  const latent = nodes.find((node) => /EmptyLatent|EmptySD3Latent|EmptyImage/i.test(node.class_type)) ||
    nodes.find((node) => node.fields.some((field) => field.key === 'width') && node.fields.some((field) => field.key === 'height'));
  if (latent) {
    auto.width_node = latent.id;
    auto.height_node = latent.id;
  }

  const loadImg = nodes.find((node) => /LoadImage/i.test(node.class_type));
  if (loadImg) auto.load_image = loadImg.id;

  const sampler_fields = sampler ? sampler.fields.filter((field) => !field.linked).map((field) => ({
    key: field.key,
    value: field.value,
  })) : [];

  const covered = new Set();
  const mark = (nodeId, field) => { if (nodeId != null && field) covered.add(`${nodeId}\u0000${field}`); };
  mark(auto.positive_prompt, auto.positive_field);
  mark(auto.negative_prompt, auto.negative_field);
  mark(auto.checkpoint, auto.checkpoint_field);
  if (auto.sampler != null) {
    for (const field of ['seed', 'noise_seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise']) mark(auto.sampler, field);
  }
  mark(auto.width_node, 'width');
  mark(auto.height_node, 'height');
  mark(auto.load_image, auto.load_image_field);
  for (const id of auto.lora) for (const field of ['lora_name', 'strength_model', 'strength_clip']) mark(id, field);
  const auto_input_mappings = [];
  const imageNodeIndex = new Map(nodes.filter((node) => /LoadImage/i.test(node.class_type)).map((node, index) => [node.id, index + 1]));
  for (const node of nodes) for (const field of node.fields) {
    let source = fieldSource(node, field);
    if (source === 'image_1' && imageNodeIndex.has(node.id)) source = `image_${imageNodeIndex.get(node.id)}`;
    if (source && !covered.has(`${node.id}\u0000${field.key}`)) {
      auto_input_mappings.push({ node: node.id, field: field.key, source });
    }
  }

  return {
    prompt_enhancement: enhancement,
    node_count: nodes.length,
    nodes,
    by_role: byRole,
    auto_bindings: auto,
    auto_input_mappings,
    sampler_fields,
    // What a LoRA can do here: the editor offers only the modes the wiring can carry, so the
    // click cannot land on "this workflow has no connected CLIP input" after the fact.
    lora: loraCapability(wf),
    class_types: [...new Set(nodes.map((node) => node.class_type))].sort(),
  };
}

function linkKey(value) {
  return isLinkValue(value) ? JSON.stringify([String(value[0]), Number(value[1])]) : '';
}

const LORA_NODE = /^LoraLoader/i;

/**
 * The two ends of the wiring a LoRA has to slot into.
 *
 * A LoRA is inserted *after* the last node of the chain it belongs to, so what is needed is not
 * "the sampler's model input" but "the deepest link that carries a MODEL". Workflows disagree
 * about who consumes the model: a KSampler takes it directly, the newer sampler API takes it
 * through a CFGGuider, denser graphs patch it with ModelSampling or SkipLayerGuidance nodes
 * first, and MiniMax's conditioning node takes the CLIP under a name no /TextEncode/ pattern
 * matches. So rather than guessing by class name, read every `model` and `clip` input in the
 * graph, drop the ones on LoRA loaders (those are the chain we are extending), and take the
 * link that sits furthest downstream. Two incomparable links mean the graph really does have
 * two branches, and that is worth an error rather than a guess.
 */
function chainEnds(workflow, includeClip = true) {
  const graph = workflow || {};
  const nodeIds = new Set(Object.keys(graph));
  const isLora = (node) => LORA_NODE.test((node && node.class_type) || '');
  // Upstream model/clip edges, so a link's depth can be measured through the chain.
  const upstream = new Map();
  for (const [id, node] of Object.entries(graph)) {
    if (!node || !node.inputs) continue;
    const parents = [];
    if (isLinkValue(node.inputs.model, nodeIds)) parents.push(String(node.inputs.model[0]));
    if (isLinkValue(node.inputs.clip, nodeIds)) parents.push(String(node.inputs.clip[0]));
    if (parents.length) upstream.set(String(id), parents);
  }
  const depthOf = (id, seen = new Set()) => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = upstream.get(id) || [];
    return parents.length ? 1 + Math.max(...parents.map((parent) => depthOf(parent, seen))) : 0;
  };
  const collect = (field) => {
    const links = [];
    for (const node of Object.values(graph)) {
      if (!node || !node.inputs || isLora(node)) continue;
      const value = node.inputs[field];
      if (isLinkValue(value, nodeIds)) links.push(value);
    }
    return [...new Map(links.map((link) => [linkKey(link), link])).values()];
  };
  const deepest = (links) => {
    const scored = links.map((link) => ({ link, depth: depthOf(String(link[0])) }));
    const max = Math.max(...scored.map((entry) => entry.depth));
    return { top: scored.filter((entry) => entry.depth === max).map((entry) => entry.link), depth: max };
  };
  const modelLinks = collect('model');
  if (!modelLinks.length) throw new Error('This workflow has no connected model input. Load a checkpoint or diffusion model before adding a LoRA.');
  const model = deepest(modelLinks);
  if (model.top.length !== 1) throw new Error('This workflow has multiple model branches. Select a single model branch before adding a LoRA.');
  if (!includeClip) return { model: model.top[0], clip: null };
  const clipLinks = collect('clip');
  if (!clipLinks.length) throw new Error('This workflow has no connected CLIP input. Use a model-only LoRA for this workflow.');
  const clip = deepest(clipLinks);
  if (clip.top.length !== 1) throw new Error('This workflow has multiple text-encoder CLIP branches. Use a model-only LoRA for this workflow.');
  return { model: model.top[0], clip: clip.top[0] || null };
}

/**
 * What a LoRA can do to this workflow before anything is written: `model_clip` needs a live
 * CLIP chain, and every workflow needs one model chain. The editor reads this to offer only
 * the modes the graph can actually carry, instead of failing after the click.
 */
function loraCapability(workflow) {
  try {
    const ends = chainEnds(workflow, true);
    return { model_clip: true, model_only: true, model: ends.model, clip: ends.clip, reason: '' };
  } catch (error) {
    const message = String(error.message || error);
    if (/CLIP/i.test(message)) {
      try {
        chainEnds(workflow, false);
        return { model_clip: false, model_only: true, model: null, clip: null, reason: message };
      } catch (inner) {
        return { model_clip: false, model_only: false, model: null, clip: null, reason: String(inner.message || inner) };
      }
    }
    return { model_clip: false, model_only: false, model: null, clip: null, reason: message };
  }
}

function connectedAssetLinks(workflow, { includeClip = true } = {}) {
  return chainEnds(workflow, includeClip);
}

function validStrength(value, label) {
  const strength = Number(value);
  if (!Number.isFinite(strength) || Math.abs(strength) > 2) throw new Error(`${label} must be between -2 and 2.`);
  return strength;
}

function insertLoraNode(workflow, { name, strengthModel = 1, strengthClip = 1, mode = 'model_clip' } = {}) {
  const out = JSON.parse(JSON.stringify(normalizeApiWorkflow(workflow)));
  const loraName = String(name || '').trim();
  if (!loraName || loraName.length > 500) throw new Error('Choose a valid installed LoRA file.');
  const modelStrength = validStrength(strengthModel, 'Model strength');
  const modelOnly = mode === 'model_only';
  if (!modelOnly && mode !== 'model_clip') throw new Error('Choose whether to apply the LoRA to model only or to model and CLIP.');
  const clipStrength = modelOnly ? null : validStrength(strengthClip, 'CLIP strength');
  const { model, clip } = connectedAssetLinks(out, { includeClip: !modelOnly });
  if (clip && linkKey(model) === linkKey(clip)) throw new Error('This workflow uses an ambiguous shared model/CLIP output.');
  const used = new Set(Object.keys(out));
  const maxNumericId = Math.max(0, ...[...used].map((id) => /^[0-9]+$/.test(id) ? Number(id) : 0));
  let nodeId = String(maxNumericId + 1);
  while (used.has(nodeId)) nodeId = String(Number(nodeId) + 1);
  const modelKey = linkKey(model);
  const clipKey = clip ? linkKey(clip) : '';
  for (const [id, node] of Object.entries(out)) {
    if (id === nodeId || !node || !node.inputs) continue;
    for (const [field, value] of Object.entries(node.inputs)) {
      const key = linkKey(value);
      if (!key) continue;
      if (key === modelKey) node.inputs[field] = [nodeId, 0];
      else if (clipKey && key === clipKey) node.inputs[field] = [nodeId, 1];
    }
  }
  const inputs = {
    model: [String(model[0]), Number(model[1])],
    lora_name: loraName,
    strength_model: modelStrength,
  };
  if (!modelOnly) {
    inputs.clip = [String(clip[0]), Number(clip[1])];
    inputs.strength_clip = clipStrength;
  }
  out[nodeId] = {
    class_type: modelOnly ? 'LoraLoaderModelOnly' : 'LoraLoader',
    inputs,
    _meta: { title: `LoRA · ${loraName}` },
  };
  return { workflow: out, nodeId, mode: modelOnly ? 'model_only' : 'model_clip' };
}

function loraSettings(workflow, { nodeId, name, strengthModel, strengthClip, assets } = {}) {
  const out = JSON.parse(JSON.stringify(normalizeApiWorkflow(workflow)));
  const id = String(nodeId || '').trim();
  const node = out[id];
  if (!node || !/LoraLoader/i.test(node.class_type || '') || !node.inputs) throw new Error('Choose a LoRA node in this workflow.');
  const loraName = String(name || '').trim();
  if (!loraName || !Array.isArray(assets && assets.lora) || !assets.lora.includes(loraName)) throw new Error('Choose an installed LoRA file from the current ComfyUI asset list.');
  if (!Object.prototype.hasOwnProperty.call(node.inputs, 'lora_name')) throw new Error('This LoRA node has no editable asset name.');
  node.inputs.lora_name = loraName;
  if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength_model')) node.inputs.strength_model = validStrength(strengthModel, 'Model strength');
  if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength_clip')) node.inputs.strength_clip = validStrength(strengthClip, 'CLIP strength');
  node._meta = { ...(node._meta || {}), title: `LoRA · ${loraName}` };
  return { workflow: out, nodeId: id };
}

function workflowAssetKind(node, field) {
  const classType = String(node && node.class_type || '');
  const input = String(field || '');
  if (/CheckpointLoader/i.test(classType) && /^(ckpt_name|checkpoint_name)$/i.test(input)) return 'checkpoint';
  if (/UNETLoader|UnetLoader|DiffusionModelLoader/i.test(classType) && /^(unet_name|model_name)$/i.test(input)) return 'unet';
  if (/CLIPLoader/i.test(classType) && /^clip_name[1-4]?$/i.test(input)) return 'clip';
  if (/VAELoader/i.test(classType) && /^vae_name$/i.test(input)) return 'vae';
  return null;
}

function setWorkflowAsset(workflow, { nodeId, field, value, assets } = {}) {
  const out = JSON.parse(JSON.stringify(normalizeApiWorkflow(workflow)));
  const id = String(nodeId || '').trim();
  const input = String(field || '').trim();
  const node = out[id];
  const kind = workflowAssetKind(node, input);
  const filename = String(value || '').trim();
  if (!node || !node.inputs || !kind || !(input in node.inputs)) throw new Error('Choose an editable model input from a supported loader node.');
  if (!filename || !Array.isArray(assets && assets[kind]) || !assets[kind].includes(filename)) {
    throw new Error(`Choose an installed ${kind} file from the current ComfyUI asset list.`);
  }
  node.inputs[input] = filename;
  return { workflow: out, nodeId: id, field: input, kind, value: filename };
}

function removeLoraNode(workflow, nodeId) {
  const out = JSON.parse(JSON.stringify(normalizeApiWorkflow(workflow)));
  const key = String(nodeId || '').trim();
  const node = out[key];
  if (!node || !/LoraLoader/i.test(node.class_type || '')) throw new Error('Choose a LoRA node in this workflow.');
  const model = node.inputs && node.inputs.model;
  const clip = node.inputs && node.inputs.clip;
  if (!isLinkValue(model, new Set(Object.keys(out)))) throw new Error('This LoRA has no safe model link to restore.');
  const modelKey = linkKey([key, 0]);
  const clipKey = linkKey([key, 1]);
  for (const [id, other] of Object.entries(out)) {
    if (id === key || !other || !other.inputs) continue;
    for (const [field, value] of Object.entries(other.inputs)) {
      const ref = linkKey(value);
      if (ref === modelKey) other.inputs[field] = [String(model[0]), Number(model[1])];
      else if (ref === clipKey) {
        if (!isLinkValue(clip, new Set(Object.keys(out)))) throw new Error('This LoRA has no safe CLIP link to restore.');
        other.inputs[field] = [String(clip[0]), Number(clip[1])];
      }
    }
  }
  delete out[key];
  return { workflow: out, nodeId: key };
}

function loadBindingsStore() {
  try {
    return JSON.parse(fs.readFileSync(BINDINGS_FILE, 'utf8'));
  } catch {
    return { active: null, workflows: {} };
  }
}

function saveBindingsStore(store) {
  fs.mkdirSync(path.dirname(BINDINGS_FILE), { recursive: true });
  fs.writeFileSync(BINDINGS_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function getBindings(workflowName) {
  const store = loadBindingsStore();
  const name = workflowName || store.active;
  if (!name) return { active: store.active, bindings: null, analysis: null };
  return {
    active: store.active,
    name,
    bindings: store.workflows[name] || null,
  };
}

function setActiveWorkflow(name) {
  const store = loadBindingsStore();
  store.active = name;
  saveBindingsStore(store);
  return store.active;
}

function saveBindings(workflowName, bindings) {
  const store = loadBindingsStore();
  store.workflows[workflowName] = bindings;
  store.active = workflowName;
  saveBindingsStore(store);
  return store.workflows[workflowName];
}

function clearBindings(workflowName) {
  const store = loadBindingsStore();
  delete store.workflows[workflowName];
  saveBindingsStore(store);
}

function resolveWorkflowPath(name) {
  if (!name) return null;
  const safe = String(name).replace(/\.\./g, '');
  if (safe.startsWith('user/')) return path.join(USER_WF, path.basename(safe));
  return path.join(WORKFLOWS, path.basename(safe));
}

async function loadWorkflowJson(name) {
  const file = resolveWorkflowPath(name);
  if (!file) throw new Error('No workflow name');
  const text = await fsp.readFile(file, 'utf8');
  return JSON.parse(text);
}

// This supplied multi-reference graph has five numbered slots; their LoadImage nodes are
// not in slot order and its size inputs are linked to the pose image. Keep those links.
function bundledDefaults(name) {
  if (name === 'minimax_h3_multi_ref_edit.api.json') return { positive_prompt: '32', positive_field: 'prompt', sampler: '38' };
  return null;
}

async function analyzeByName(name) {
  const wf = await loadWorkflowJson(name);
  const analysis = analyzeWorkflow(wf);
  // The slot-aware bundled map is intentionally minimal: do not offer heuristic LoadImage
  // mappings that would scramble the numbered references when the user saves the map.
  const stockBindings = bundledDefaults(name);
  if (stockBindings) analysis.auto_input_mappings = [];
  const existing = getBindings(name).bindings;
  const automatic = stockBindings || {
    ...analysis.auto_bindings,
    input_mappings: analysis.auto_input_mappings,
  };
  return {
    name,
    analysis,
    bindings: existing || automatic,
    is_auto: !existing,
  };
}

/**
 * Apply bindings + generation values onto a deep-copied workflow.
 */
function applyBindings(wf, bindings, values) {
  const out = JSON.parse(JSON.stringify(wf));
  const b = bindings || {};
  const v = values || {};
  const enhancement = detectPromptEnhancement(wf);
  const systemOverride = validateSystemPromptOverride(wf, b.enhancement_system_prompt);
  if (enhancement) {
    if (!enhancement.supported) throw new Error(`Unsupported enhanced prompt workflow: ${enhancement.reason}`);
    if (String(b.positive_prompt) !== enhancement.inputNode || b.positive_field !== enhancement.inputField) {
      throw new Error(`Enhanced prompt workflow requires positive prompt mapping #${enhancement.inputNode} · ${enhancement.inputField}. Update and save the workflow map.`);
    }
  }
  const nodeIds = new Set(Object.keys(out));

  function setInput(nodeId, field, value) {
    if (nodeId == null || field == null || value === undefined) return;
    const node = out[String(nodeId)];
    if (!node || !node.inputs || !(field in node.inputs)) return;
    const current = node.inputs[field];
    if (enhancement && isLinkValue(current, nodeIds)) return;
    if (typeof current === 'number' && typeof value !== 'number') {
      const number = Number(value);
      if (!Number.isFinite(number)) return;
      value = number;
    } else if (typeof current === 'boolean' && typeof value !== 'boolean') {
      const text = String(value).toLowerCase();
      if (text === 'true') value = true;
      else if (text === 'false') value = false;
      else return;
    } else if (typeof current === 'string' && typeof value !== 'string') {
      value = String(value);
    }
    node.inputs[field] = value;
  }

  // Prompt fields — TextEncodeQwen uses "prompt", CLIPTextEncode uses "text"
  function promptField(nodeId) {
    const node = out[String(nodeId)];
    if (!node || !node.inputs) return 'text';
    if ('text' in node.inputs) return 'text';
    if ('prompt' in node.inputs) return 'prompt';
    return 'text';
  }

  if (b.positive_prompt != null && v.prompt != null) {
    setInput(b.positive_prompt, b.positive_field || promptField(b.positive_prompt), v.prompt);
  }
  if (b.negative_prompt != null && v.negative != null) {
    setInput(b.negative_prompt, b.negative_field || promptField(b.negative_prompt), v.negative);
  }

  if (b.checkpoint != null && v.checkpoint != null) {
    setInput(b.checkpoint, b.checkpoint_field || 'ckpt_name', v.checkpoint);
  }
  if (b.clip != null && v.clip_name != null) {
    setInput(b.clip, b.clip_field || 'clip_name', v.clip_name);
  }
  if (b.vae != null && v.vae_name != null) {
    setInput(b.vae, b.vae_field || 'vae_name', v.vae_name);
  }

  // LoRAs: bindings.lora = [{ node, name_field, strength_model, strength_clip, name }]
  if (Array.isArray(b.lora) && v.loras) {
    b.lora.forEach((spec, i) => {
      const lora = v.loras[i];
      if (!lora) return;
      const nodeId = typeof spec === 'string' ? spec : spec.node;
      const nameField = (typeof spec === 'object' && spec.name_field) || 'lora_name';
      setInput(nodeId, nameField, lora.name);
      if (lora.strength_model != null) setInput(nodeId, 'strength_model', lora.strength_model);
      if (lora.strength_clip != null) setInput(nodeId, 'strength_clip', lora.strength_clip);
    });
  }

  if (b.sampler != null) {
    const sid = b.sampler;
    if (v.seed != null) {
      setInput(sid, 'seed', v.seed);
      setInput(sid, 'noise_seed', v.seed);
    }
    if (v.steps != null) setInput(sid, 'steps', v.steps);
    if (v.cfg != null) setInput(sid, 'cfg', v.cfg);
    if (v.sampler_name != null) setInput(sid, 'sampler_name', v.sampler_name);
    if (v.scheduler != null) setInput(sid, 'scheduler', v.scheduler);
    if (v.denoise != null) setInput(sid, 'denoise', v.denoise);
  }

  if (b.width_node != null && v.width != null) setInput(b.width_node, 'width', v.width);
  if (b.height_node != null && v.height != null) setInput(b.height_node, 'height', v.height);

  if (b.load_image != null && v.image_name != null) {
    setInput(b.load_image, b.load_image_field || 'image', v.image_name);
  }

  function literalValue(spec, current) {
    const raw = spec.value;
    if (typeof current === 'number') {
      const number = Number(raw);
      return Number.isFinite(number) ? number : undefined;
    }
    if (typeof current === 'boolean') {
      const value = String(raw).toLowerCase();
      if (value === 'true') return true;
      if (value === 'false') return false;
      return undefined;
    }
    if (Array.isArray(current) || (current && typeof current === 'object')) {
      try { return JSON.parse(String(raw)); } catch { return undefined; }
    }
    return String(raw == null ? '' : raw);
  }

  function mappedValue(spec) {
    const source = String(spec.source || 'workflow');
    if (source === 'workflow' || source === 'keep') return undefined;
    if (source === 'literal') return literalValue(spec, out[String(spec.node)]?.inputs?.[spec.field]);
    const fixed = {
      prompt: v.prompt,
      positive_prompt: v.prompt,
      negative: v.negative,
      negative_prompt: v.negative,
      seed: v.seed,
      width: v.width,
      height: v.height,
      steps: v.steps,
      cfg: v.cfg,
      sampler_name: v.sampler_name,
      scheduler: v.scheduler,
      denoise: v.denoise,
      checkpoint: v.checkpoint,
      model: v.model,
      resolution: v.resolution,
      image: v.image_name || (v.images && v.images[0]),
    };
    if (Object.prototype.hasOwnProperty.call(fixed, source)) return fixed[source];
    const imageSlot = /^image_(\d+)$/.exec(source);
    if (imageSlot) return v.images && v.images[Number(imageSlot[1]) - 1];
    return undefined;
  }

  // Generic bindings cover custom nodes and non-standard input names without modifying their graph links.
  if (Array.isArray(b.input_mappings)) {
    for (const spec of b.input_mappings) {
      if (!spec || spec.node == null || spec.field == null) continue;
      const value = mappedValue(spec);
      if (value !== undefined) setInput(spec.node, spec.field, value);
    }
  }

  // Arbitrary per-request field overrides: values.extras = [{ node, field, value }]
  if (Array.isArray(v.extras)) {
    for (const ex of v.extras) setInput(ex.node, ex.field, ex.value);
  }

  if (systemOverride) {
    let id = 'asb_system_prompt';
    for (let i = 1; Object.hasOwn(out, id); i += 1) id = `asb_system_prompt_${i}`;
    out[id] = JSON.parse(JSON.stringify(wf[systemOverride.node]));
    out[id].inputs.value = systemOverride.text;
    out[enhancement.generator].inputs.system_prompt = [id, 0];
  }
  return out;
}

function hasBindings(bindings) {
  if (!bindings || typeof bindings !== 'object') return false;
  return ['positive_prompt', 'negative_prompt', 'checkpoint', 'clip', 'vae', 'sampler', 'load_image', 'width_node', 'height_node']
    .some((key) => bindings[key] != null) ||
    (Array.isArray(bindings.lora) && bindings.lora.length > 0) ||
    (Array.isArray(bindings.input_mappings) && bindings.input_mappings.length > 0);
}

module.exports = {
  bundledDefaults,
  analyzeWorkflow,
  detectPromptEnhancement,
  validateSystemPromptOverride,
  analyzeByName,
  normalizeApiWorkflow,
  loadWorkflowJson,
  applyBindings,
  insertLoraNode,
  loraSettings,
  loraCapability,
  connectedAssetLinks,
  workflowAssetKind,
  setWorkflowAsset,
  removeLoraNode,
  hasBindings,
  getBindings,
  saveBindings,
  clearBindings,
  setActiveWorkflow,
  loadBindingsStore,
  resolveWorkflowPath,
  ROLES,
};
