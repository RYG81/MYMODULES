/*
 * The installed ComfyUI node catalogue.
 *
 * ComfyUI's /object_info is the authoritative list of node classes, their
 * inputs (with types, defaults, ranges and combo options) and their outputs.
 * The app used to read it only for model and LoRA filenames; this module keeps
 * the whole thing so the workflow editor can add, wire and validate nodes that
 * exist on the machine that will actually render.
 *
 * The catalogue is normalised once, cached next to the app's session data, and
 * served from the cache when ComfyUI is not running - an editor that only works
 * while ComfyUI is open is not much of an editor.
 */
const fsp = require('fs/promises');
const path = require('path');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const WIDGET_KINDS = new Set(['int', 'float', 'string', 'boolean', 'combo']);

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** ComfyUI writes widgets as [type, meta] and links as ["MODEL"] / ["LATENT"]. */
function normalizeInput(name, entry, section) {
  if (!Array.isArray(entry) || !entry.length) return null;
  const token = entry[0];
  const meta = isObject(entry[1]) ? entry[1] : {};
  const spec = { name, section, kind: 'link', linkType: String(token || ''), tooltip: meta.tooltip || '' };
  if (Array.isArray(token)) {
    spec.kind = 'combo';
    spec.options = token.map(String);
    spec.default = meta.default != null && spec.options.includes(String(meta.default)) ? String(meta.default) : spec.options[0];
    return spec;
  }
  const type = String(token || '').toUpperCase();
  if (type === 'COMBO') {
    spec.kind = 'combo';
    spec.options = Array.isArray(meta.options) ? meta.options.map(String) : [];
    spec.default = meta.default != null ? String(meta.default) : spec.options[0];
    return spec;
  }
  if (['INT', 'FLOAT', 'STRING', 'BOOLEAN'].includes(type)) {
    spec.kind = type.toLowerCase();
    if (type === 'STRING') {
      spec.multiline = Boolean(meta.multiline);
      spec.default = typeof meta.default === 'string' ? meta.default : '';
      return spec;
    }
    if (type === 'BOOLEAN') {
      spec.default = meta.default === true;
      return spec;
    }
    spec.default = Number.isFinite(Number(meta.default)) ? Number(meta.default) : (type === 'INT' ? 0 : 0);
    for (const key of ['min', 'max', 'step']) {
      if (Number.isFinite(Number(meta[key]))) spec[key] = Number(meta[key]);
    }
    return spec;
  }
  return spec;
}

function normalizeNode(classType, raw) {
  const definition = isObject(raw) ? raw : {};
  const input = isObject(definition.input) ? definition.input : {};
  const order = isObject(definition.input_order) ? definition.input_order : {};
  const inputs = [];
  for (const section of ['required', 'optional']) {
    const fields = isObject(input[section]) ? input[section] : {};
    const names = Array.isArray(order[section]) && order[section].length
      ? order[section].filter((name) => name in fields)
      : Object.keys(fields);
    for (const name of names) {
      const spec = normalizeInput(name, fields[name], section);
      if (spec) inputs.push(spec);
    }
  }
  const outputTypes = Array.isArray(definition.output) ? definition.output : [];
  const outputNames = Array.isArray(definition.output_name) ? definition.output_name : [];
  const outputs = outputTypes.map((type, slot) => ({
    name: String(outputNames[slot] || type || `output ${slot}`),
    type: String(type || ''),
    slot,
  }));
  return {
    class_type: classType,
    name: String(definition.name || definition.display_name || classType),
    display_name: String(definition.display_name || definition.name || classType),
    category: String(definition.category || ''),
    output_node: Boolean(definition.output_node),
    description: String(definition.description || ''),
    inputs,
    outputs,
  };
}

/** Pure: raw /object_info -> { class_type: normalised node }. */
function normalizeCatalog(info) {
  if (!isObject(info)) throw new Error('ComfyUI returned an invalid node inventory.');
  const nodes = {};
  for (const [classType, raw] of Object.entries(info)) {
    if (!classType || classType.startsWith('_')) continue;
    nodes[classType] = normalizeNode(classType, raw);
  }
  if (!Object.keys(nodes).length) throw new Error('ComfyUI reported no installed nodes.');
  return nodes;
}

function catalogInfo(nodes, fetchedAt, stale = false) {
  const list = Object.values(nodes);
  const categories = {};
  for (const node of list) {
    const key = node.category || 'other';
    categories[key] = (categories[key] || 0) + 1;
  }
  return {
    source: 'ComfyUI',
    fetched_at: fetchedAt || null,
    stale,
    count: list.length,
    categories,
    output_nodes: list.filter((node) => node.output_node).map((node) => node.class_type).sort(),
  };
}

async function readCache(cacheFile) {
  try {
    const parsed = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
    if (!isObject(parsed) || !isObject(parsed.nodes) || !Object.keys(parsed.nodes).length) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeCache(cacheFile, payload) {
  if (!cacheFile) return;
  try {
    await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
    await fsp.writeFile(cacheFile, JSON.stringify(payload), 'utf8');
  } catch {
    /* a read-only data directory only costs us the cache */
  }
}

/**
 * Fetch (or reuse) the catalogue.
 * fetchInfo() must return the raw /object_info object; it is only called when
 * the cache is missing or older than `maxAgeMs`, or when `refresh` is set.
 */
async function load({ cacheFile, fetchInfo, refresh = false, maxAgeMs = CACHE_TTL_MS, now = Date.now() } = {}) {
  const cache = await readCache(cacheFile);
  const fresh = cache && Number.isFinite(Number(cache.fetchedAt)) && now - Number(cache.fetchedAt) < maxAgeMs;
  if (cache && fresh && !refresh) {
    return { nodes: cache.nodes, ...catalogInfo(cache.nodes, cache.fetchedAt, false), cached: true };
  }
  if (typeof fetchInfo === 'function') {
    try {
      const nodes = normalizeCatalog(await fetchInfo());
      await writeCache(cacheFile, { fetchedAt: now, nodes });
      return { nodes, ...catalogInfo(nodes, now, false), cached: false };
    } catch (error) {
      if (cache) return { nodes: cache.nodes, ...catalogInfo(cache.nodes, cache.fetchedAt, true), cached: true, error: String(error.message || error) };
      throw error;
    }
  }
  if (cache) return { nodes: cache.nodes, ...catalogInfo(cache.nodes, cache.fetchedAt, true), cached: true };
  throw new Error('No node catalogue yet: start ComfyUI once so the installed nodes can be listed.');
}

/** Compact rows for the add-node picker. */
function search(catalog, { q = '', category = '', limit = 60, outputOnly = false } = {}) {
  const nodes = (catalog && catalog.nodes) || {};
  const needle = String(q || '').trim().toLowerCase();
  const rows = [];
  for (const node of Object.values(nodes)) {
    if (outputOnly && !node.output_node) continue;
    if (category && node.category !== category) continue;
    if (needle) {
      const haystack = `${node.class_type} ${node.display_name} ${node.category}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    rows.push({
      class_type: node.class_type,
      display_name: node.display_name,
      category: node.category,
      output_node: node.output_node,
      inputs: node.inputs.length,
      outputs: node.outputs.map((output) => output.type).join(' / '),
    });
  }
  rows.sort((a, b) => {
    if (needle) {
      const aStarts = a.class_type.toLowerCase().startsWith(needle) ? 0 : 1;
      const bStarts = b.class_type.toLowerCase().startsWith(needle) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
    }
    return a.class_type.localeCompare(b.class_type);
  });
  return { total: rows.length, rows: rows.slice(0, Math.max(1, Number(limit) || 60)) };
}

function schemaFor(catalog, classType) {
  return (catalog && catalog.nodes && catalog.nodes[classType]) || null;
}

module.exports = {
  load,
  normalizeCatalog,
  normalizeNode,
  normalizeInput,
  search,
  schemaFor,
  catalogInfo,
  CACHE_TTL_MS,
  WIDGET_KINDS,
};
