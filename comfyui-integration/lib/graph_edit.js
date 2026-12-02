/*
 * Graph editing for ComfyUI API-format workflows.
 *
 * Every function is pure: it returns a new graph and never touches the one it
 * was given, so a failed edit can never leave the saved workflow half-written.
 * The same rules the LoRA helpers already used (allocate a free id, rewrite
 * every [node, slot] reference, refuse an unsafe removal) are generalised here
 * so the editor can add, remove, wire and validate any installed node.
 */
const { normalizeApiWorkflow } = require('./workflow_map');

const WIDGET_KINDS = new Set(['int', 'float', 'string', 'boolean', 'combo']);

function clone(graph) {
  return JSON.parse(JSON.stringify(normalizeApiWorkflow(graph)));
}

function nodeIds(graph) {
  return new Set(Object.keys(graph || {}));
}

function isLinkValue(value, ids) {
  return Array.isArray(value) && value.length === 2 &&
    (typeof value[0] === 'string' || Number.isInteger(value[0])) &&
    Number.isInteger(Number(value[1])) && Number(value[1]) >= 0 &&
    (!ids || ids.has(String(value[0])));
}

function linkTargets(graph, nodeId) {
  const ids = nodeIds(graph);
  const key = String(nodeId);
  const refs = [];
  for (const [id, node] of Object.entries(graph)) {
    for (const [field, value] of Object.entries((node && node.inputs) || {})) {
      if (isLinkValue(value, ids) && String(value[0]) === key) refs.push({ node: id, field, slot: Number(value[1]) });
    }
  }
  return refs;
}

/** Highest numeric id + 1; ids such as "459:451" are left alone. */
function nextId(graph) {
  const used = nodeIds(graph);
  const max = Math.max(0, ...[...used].map((id) => (/^\d+$/.test(id) ? Number(id) : 0)));
  let id = String(max + 1);
  while (used.has(id)) id = String(Number(id) + 1);
  return id;
}

function schemaNode(schema, classType) {
  return (schema && schema.nodes && schema.nodes[classType]) || null;
}

function inputSpec(schema, classType, field) {
  const node = schemaNode(schema, classType);
  if (!node) return null;
  return node.inputs.find((input) => input.name === field) || null;
}

function outputSpec(schema, classType, slot) {
  const node = schemaNode(schema, classType);
  if (!node) return null;
  return node.outputs.find((output) => output.slot === Number(slot)) || null;
}

function typeMatches(fieldType, outputType) {
  const left = String(fieldType || '').toUpperCase();
  const right = String(outputType || '').toUpperCase();
  if (!left || !right) return false;
  if (left === '*' || right === '*') return true;
  const accept = left.split(/[,\s|]+/).filter(Boolean);
  const give = right.split(/[,\s|]+/).filter(Boolean);
  return accept.some((type) => give.includes(type));
}

function label(graph, id) {
  const node = graph[String(id)];
  if (!node) return `#${id}`;
  const title = node._meta && node._meta.title;
  return `#${id} ${node.class_type}${title && title !== node.class_type ? ` · ${title}` : ''}`;
}

function defaultInputs(nodeSchema) {
  const inputs = {};
  for (const input of (nodeSchema && nodeSchema.inputs) || []) {
    if (input.section !== 'required' && input.section !== 'optional') continue;
    if (input.kind === 'combo') {
      if (input.default != null && input.default !== '') inputs[input.name] = input.default;
      continue;
    }
    if (WIDGET_KINDS.has(input.kind) && input.default !== undefined) inputs[input.name] = input.default;
  }
  return inputs;
}

/**
 * Add one node, complete on arrival: every widget input is filled from the
 * schema so the graph stays valid even before it is wired.
 */
function addNode(graph, { class_type, schema, title, id } = {}) {
  const classType = String(class_type || '').trim();
  const nodeSchema = schemaNode(schema, classType);
  if (!nodeSchema) throw new Error(`ComfyUI does not report a node class named "${classType}".`);
  const out = clone(graph);
  const nodeId = id != null ? String(id) : nextId(out);
  if (out[nodeId]) throw new Error(`Node id ${nodeId} is already used in this workflow.`);
  out[nodeId] = {
    class_type: classType,
    inputs: defaultInputs(nodeSchema),
    _meta: { title: String(title || nodeSchema.display_name || classType) },
  };
  return { workflow: out, nodeId, classType };
}

/**
 * Remove a node. Without `bypass` a node that still feeds others is refused;
 * with it, every consumer is re-pointed at the removed node's own same-typed
 * upstream link, which is how "turn this stage off" is meant to behave.
 */
function removeNode(graph, { node, schema, bypass = false } = {}) {
  const out = clone(graph);
  const id = String(node);
  const target = out[id];
  if (!target) throw new Error(`There is no node ${id} in this workflow.`);
  const consumers = linkTargets(out, id);
  if (consumers.length && !bypass) {
    const list = consumers.slice(0, 6).map((ref) => `${label(out, ref.node)}.${ref.field}`).join(', ');
    throw new Error(`${label(out, id)} still feeds ${list}. Rewire those inputs first, or remove it with bypass.`);
  }
  const rewired = [];
  if (consumers.length) {
    for (const ref of consumers) {
      const consumer = out[ref.node];
      const wanted = inputSpec(schema, consumer.class_type, ref.field);
      const wantedType = wanted && wanted.linkType;
      const candidates = Object.entries(target.inputs || {})
        .filter(([, value]) => {
          if (!isLinkValue(value, nodeIds(out))) return false;
          const upstreamNode = out[String(value[0])];
          const upstreamOutput = upstreamNode && outputSpec(schema, upstreamNode.class_type, value[1]);
          return upstreamOutput && typeMatches(wantedType, upstreamOutput.type);
        });
      if (!candidates.length) {
        throw new Error(`${label(out, ref.node)}.${ref.field} cannot be reconnected past ${label(out, id)}: nothing upstream of it produces a matching type.`);
      }
      if (candidates.length > 1) {
        throw new Error(`${label(out, ref.node)}.${ref.field} cannot be reconnected past ${label(out, id)}: multiple upstream inputs have matching types. Rewire it manually.`);
      }
      const upstream = candidates[0];
      consumer.inputs[ref.field] = [String(upstream[1][0]), Number(upstream[1][1])];
      rewired.push({ node: ref.node, field: ref.field, from: [id, ref.slot], to: consumer.inputs[ref.field] });
    }
  }
  delete out[id];
  return { workflow: out, nodeId: id, rewired };
}

function reaches(graph, fromId, targetId, seen = new Set()) {
  const ids = nodeIds(graph);
  const visit = (id) => {
    if (id === targetId) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const node = graph[id];
    if (!node) return false;
    for (const value of Object.values(node.inputs || {})) {
      if (isLinkValue(value, ids) && visit(String(value[0]))) return true;
    }
    return false;
  };
  return visit(String(fromId));
}

/** Wire one output into one input, checking the type and refusing cycles. */
function connect(graph, { from, to, schema } = {}) {
  const out = clone(graph);
  const sourceId = String(from && from.node);
  const slot = Number(from && from.slot);
  const targetId = String(to && to.node);
  const field = String(to && to.field);
  const source = out[sourceId];
  const target = out[targetId];
  if (!source) throw new Error(`The output's node ${sourceId} is not in this workflow.`);
  if (!target) throw new Error(`The input's node ${targetId} is not in this workflow.`);
  if (sourceId === targetId) throw new Error('A node cannot feed itself.');
  const spec = inputSpec(schema, target.class_type, field);
  if (!spec) throw new Error(`${label(out, targetId)} has no input named "${field}".`);
  if (spec.kind !== 'link') throw new Error(`"${field}" is a setting, not a connection.`);
  const produced = outputSpec(schema, source.class_type, slot);
  if (schemaNode(schema, source.class_type) && !produced) {
    throw new Error(`${label(out, sourceId)} has no output ${slot}.`);
  }
  const producedType = produced ? produced.type : '';
  if (produced && !typeMatches(spec.linkType, producedType)) {
    throw new Error(`${label(out, sourceId)} outputs ${producedType}, but ${label(out, targetId)}.${field} needs ${spec.linkType}.`);
  }
  // reaches walks upstream: a cycle exists only when the proposed source already depends
  // on the target. The target depending on the source is normal (including a no-op rewire).
  if (reaches(out, sourceId, targetId)) {
    throw new Error(`That would make a loop: ${label(out, targetId)} already feeds ${label(out, sourceId)}.`);
  }
  const previous = target.inputs[field];
  target.inputs[field] = [sourceId, slot];
  return { workflow: out, previous: isLinkValue(previous) ? previous : null };
}

/** Drop a link; a widget input falls back to its schema default. */
function disconnect(graph, { node, field, schema } = {}) {
  const out = clone(graph);
  const id = String(node);
  const target = out[id];
  if (!target) throw new Error(`There is no node ${id} in this workflow.`);
  const spec = inputSpec(schema, target.class_type, field);
  if (!spec) throw new Error(`${label(out, id)} has no input named "${field}".`);
  if (!(field in target.inputs)) return { workflow: out, restored: null };
  const previous = target.inputs[field];
  if (WIDGET_KINDS.has(spec.kind) && spec.default !== undefined) target.inputs[field] = spec.default;
  else delete target.inputs[field];
  return { workflow: out, previous, restored: WIDGET_KINDS.has(spec.kind) ? spec.default ?? null : null };
}

function coerceValue(spec, value) {
  if (spec.kind === 'combo') {
    const text = String(value);
    if (!spec.options.includes(text)) {
      throw new Error(`"${spec.name}" only accepts: ${spec.options.slice(0, 8).join(', ')}${spec.options.length > 8 ? '…' : ''}`);
    }
    return text;
  }
  if (spec.kind === 'boolean') {
    if (typeof value === 'boolean') return value;
    const text = String(value).toLowerCase();
    if (text === 'true') return true;
    if (text === 'false') return false;
    throw new Error(`"${spec.name}" is true or false.`);
  }
  if (spec.kind === 'int' || spec.kind === 'float') {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`"${spec.name}" must be a number.`);
    const rounded = spec.kind === 'int' ? Math.round(number) : number;
    if (spec.min != null && rounded < spec.min) throw new Error(`"${spec.name}" must be at least ${spec.min}.`);
    if (spec.max != null && rounded > spec.max) throw new Error(`"${spec.name}" must be at most ${spec.max}.`);
    return rounded;
  }
  return String(value == null ? '' : value);
}

function setValue(graph, { node, field, value, schema } = {}) {
  const out = clone(graph);
  const id = String(node);
  const target = out[id];
  if (!target) throw new Error(`There is no node ${id} in this workflow.`);
  const spec = inputSpec(schema, target.class_type, field);
  if (!spec) throw new Error(`${label(out, id)} has no input named "${field}".`);
  const alreadyLinked = isLinkValue(target.inputs[field], nodeIds(out));
  if (spec.kind === 'link' || alreadyLinked) {
    throw new Error(`"${field}" is connected; unlink it before typing a value.`);
  }
  const coerced = coerceValue(spec, value);
  target.inputs[field] = coerced;
  return { workflow: out, value: coerced };
}

function renameNode(graph, { node, title } = {}) {
  const out = clone(graph);
  const id = String(node);
  if (!out[id]) throw new Error(`There is no node ${id} in this workflow.`);
  const clean = String(title || '').trim().slice(0, 80);
  out[id]._meta = { ...(out[id]._meta || {}) };
  if (clean) out[id]._meta.title = clean;
  else delete out[id]._meta.title;
  return { workflow: out };
}

function reachableFromOutputs(graph, schema) {
  const ids = nodeIds(graph);
  const outputs = Object.entries(graph)
    .filter(([, node]) => {
      const known = schemaNode(schema, node.class_type);
      if (known && known.output_node) return true;
      return /^(SaveImage|PreviewImage)/.test(node.class_type || '');
    })
    .map(([id]) => id);
  const keep = new Set();
  const visit = (id) => {
    if (keep.has(id) || !graph[id]) return;
    keep.add(id);
    for (const value of Object.values(graph[id].inputs || {})) {
      if (isLinkValue(value, ids)) visit(String(value[0]));
    }
  };
  outputs.forEach(visit);
  return { outputs, keep };
}

/** Static checks: what ComfyUI would reject before it renders anything. */
function validate(graph, { schema, assets } = {}) {
  const errors = [];
  const warnings = [];
  const ids = nodeIds(graph);
  const push = (list, node, field, message) => list.push({ node: String(node), field: field || null, message });
  const hasSchema = Boolean(schema && schema.nodes);

  for (const [id, node] of Object.entries(graph)) {
    const nodeSchema = schemaNode(schema, node.class_type);
    if (!hasSchema) break;
    if (!nodeSchema) {
      push(warnings, id, null, `${node.class_type} is not installed in this ComfyUI.`);
      continue;
    }
    const known = new Set(nodeSchema.inputs.map((input) => input.name));
    for (const field of Object.keys(node.inputs || {})) {
      if (!known.has(field)) push(warnings, id, field, `"${field}" is not an input of ${node.class_type} any more.`);
    }
    for (const spec of nodeSchema.inputs) {
      const value = (node.inputs || {})[spec.name];
      if (value === undefined) {
        if (spec.section === 'required') push(errors, id, spec.name, `Required input "${spec.name}" is missing.`);
        continue;
      }
      if (isLinkValue(value, ids)) {
        const source = graph[String(value[0])];
        const produced = outputSpec(schema, source.class_type, value[1]);
        if (source && schemaNode(schema, source.class_type) && !produced) {
          push(errors, id, spec.name, `${label(graph, value[0])} has no output ${value[1]}.`);
        } else if (spec.kind === 'link' && produced && !typeMatches(spec.linkType, produced.type)) {
          push(errors, id, spec.name, `Needs ${spec.linkType} but ${label(graph, value[0])} outputs ${produced.type}.`);
        }
        continue;
      }
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && ids.has(String(value[0]))) continue;
      if (spec.kind === 'link' && !WIDGET_KINDS.has(spec.kind)) {
        push(errors, id, spec.name, `"${spec.name}" must be connected to a ${spec.linkType}.`);
        continue;
      }
      if (spec.kind === 'combo' && spec.options.length && !spec.options.includes(String(value))) {
        push(warnings, id, spec.name, `"${value}" is not in the installed list for this input.`);
      }
      if ((spec.kind === 'int' || spec.kind === 'float') && !Number.isFinite(Number(value))) {
        push(errors, id, spec.name, `"${spec.name}" must be a number.`);
      }
      if (assets && spec.kind === 'combo' && spec.options.length && nodeSchema.inputs.some((input) => input.name === spec.name) &&
          /(ckpt_name|unet_name|clip_name\d?|vae_name|lora_name)/.test(spec.name) && !spec.options.includes(String(value))) {
        push(errors, id, spec.name, `The file "${value}" is not installed in ComfyUI.`);
      }
    }
    for (const [field, value] of Object.entries(node.inputs || {})) {
      if (!isLinkValue(value)) continue;
      if (!ids.has(String(value[0]))) push(errors, id, field, `Links to node ${value[0]}, which does not exist.`);
      else if (String(value[0]) === String(id)) push(errors, id, field, 'A node cannot feed itself.');
    }
    const loop = Object.entries(node.inputs || {}).some(([field, value]) =>
      isLinkValue(value, ids) && reaches({ ...graph, [id]: { ...node, inputs: { ...node.inputs, [field]: undefined } } }, value[0], id));
    if (loop) push(errors, id, null, 'This node is part of a loop.');
  }

  if (hasSchema) {
    const { outputs, keep } = reachableFromOutputs(graph, schema);
    if (!outputs.length) push(errors, null, null, 'No output node (SaveImage / PreviewImage) is connected, so the graph would render nothing.');
    for (const id of ids) {
      if (!keep.has(id)) push(warnings, id, null, 'Not connected to an output: this node has no effect on the image.');
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

module.exports = {
  WIDGET_KINDS,
  addNode,
  removeNode,
  connect,
  disconnect,
  setValue,
  renameNode,
  validate,
  linkTargets,
  nextId,
  typeMatches,
  defaultInputs,
  reachableFromOutputs,
};
