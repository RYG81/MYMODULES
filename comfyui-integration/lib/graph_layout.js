'use strict';

/**
 * Where the slates go.
 *
 * ComfyUI's API format is a node map with no coordinates, so a canvas has to invent them. This
 * module invents them the same way every time: rank each node by the longest path that reaches it
 * from a source, order the nodes inside a rank by the average position of their parents, and stack
 * them in columns. No randomness, no iteration to convergence, no dependency — the same graph
 * always produces the same picture, which is the only reason a saved layout can be trusted.
 *
 * The output is a layout record, not DOM: `{ nodes: { id: {x, y, w, h} }, bounds }`.
 */

const COLUMN = 300;      // horizontal pitch between ranks
const GAP = 26;          // vertical gap between two slates in the same column
const PAD = 48;          // margin around the whole picture
const WIDTH = 236;       // default slate width (docs/node-canvas-plan.md §3.2)
const MIN_HEIGHT = 58;

/** Natural ordering: "2" before "10", "459:451" after "20", non-numeric ids last. */
function compareIds(a, b) {
  const left = String(a);
  const right = String(b);
  const numeric = (value) => /^\d+$/.test(value);
  if (numeric(left) && numeric(right)) return Number(left) - Number(right);
  if (numeric(left) !== numeric(right)) return numeric(left) ? -1 : 1;
  return left.localeCompare(right);
}

function isLink(value, ids) {
  return Array.isArray(value) && value.length === 2 &&
    (typeof value[0] === 'string' || typeof value[0] === 'number') &&
    Number.isInteger(Number(value[1])) && ids.has(String(value[0]));
}

/**
 * How tall a slate will be, without a schema.
 *
 * The canvas measures its own slates and saves the real heights; this is the estimate used the
 * first time a graph is seen, before anything has been rendered. It only has to be good enough
 * that two auto-laid-out slates do not overlap.
 */
function estimateHeight(node, fields = 0) {
  const inputs = node && node.inputs ? Object.keys(node.inputs).length : 0;
  const rows = Math.max(inputs, fields);
  return MIN_HEIGHT + rows * 24;
}

/** Parents of each node, following every `[id, slot]` input link in the graph. */
function parentMap(graph) {
  const ids = new Set(Object.keys(graph || {}));
  const parents = new Map();
  for (const [id, node] of Object.entries(graph || {})) {
    const list = [];
    for (const value of Object.values((node && node.inputs) || {})) {
      if (isLink(value, ids) && String(value[0]) !== String(id)) list.push(String(value[0]));
    }
    parents.set(String(id), [...new Set(list)]);
  }
  return parents;
}

/**
 * Longest path from a source. A cycle (which a broken graph can contain) is cut at the edge that
 * would close it rather than being followed: the layout stays finite and the validator is the one
 * that complains, with the node it can point at.
 */
function rankNodes(ids, parents) {
  const rank = new Map();
  const visiting = new Set();
  const visit = (id) => {
    if (rank.has(id)) return rank.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const upstream = (parents.get(id) || []).filter((parent) => parents.has(parent));
    const value = upstream.length ? 1 + Math.max(...upstream.map(visit)) : 0;
    visiting.delete(id);
    rank.set(id, value);
    return value;
  };
  for (const id of ids) visit(id);
  return rank;
}

/**
 * Order inside a rank: two sweeps of barycentre (down towards the sinks, then back up), ties
 * broken by the natural id order so the result never depends on object key order.
 */
function orderRanks(columns, parents, children, seeds) {
  const index = new Map();
  for (const column of columns) column.forEach((id, position) => index.set(id, position));
  const sweep = (down) => {
    const order = down ? columns : [...columns].reverse();
    for (const column of order) {
      const scored = column.map((id, position) => {
        const relations = (down ? parents.get(id) : children.get(id)) || [];
        const known = relations.map((other) => index.get(other)).filter((value) => value != null);
        const barycentre = known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : position;
        return { id, barycentre, position };
      });
      scored.sort((a, b) => (a.barycentre - b.barycentre) || (a.position - b.position) || compareIds(a.id, b.id));
      column.splice(0, column.length, ...scored.map((entry) => entry.id));
      column.forEach((id, position) => index.set(id, position));
    }
  };
  sweep(true);
  sweep(false);
  return columns;
}

/**
 * @param {object} graph  API-format node map
 * @param {object} [options]
 * @param {object} [options.heights] measured slate heights, id → px
 * @returns {{nodes: Object<string,{x:number,y:number,w:number,h:number}>, bounds: {width:number,height:number}, cycles: string[]}}
 */
function layoutGraph(graph, options = {}) {
  const ids = Object.keys(graph || {}).sort(compareIds).map(String);
  const heights = options.heights || {};
  if (!ids.length) return { nodes: {}, bounds: { width: 0, height: 0 }, cycles: [] };

  const parents = parentMap(graph);
  const children = new Map(ids.map((id) => [id, []]));
  for (const [id, list] of parents) for (const parent of list) {
    if (children.has(parent)) children.get(parent).push(id);
  }

  const rank = rankNodes(ids, parents);
  const depth = Math.max(0, ...ids.map((id) => rank.get(id) || 0));
  const columns = Array.from({ length: depth + 1 }, () => []);
  for (const id of ids) columns[rank.get(id) || 0].push(id);
  orderRanks(columns, parents, children);

  const height = (id) => {
    const measured = Number(heights[id]);
    return Number.isFinite(measured) && measured > 0 ? measured : estimateHeight(graph[id]);
  };

  // Stack each column, then centre it against the tallest one so the picture reads as a band
  // rather than as a staircase.
  const stacked = columns.map((column) => {
    let y = 0;
    return column.map((id) => {
      const box = { id, y, h: height(id) };
      y += box.h + GAP;
      return box;
    });
  });
  const tallest = Math.max(0, ...stacked.map((column) => column.reduce((sum, box, position) => (
    position === column.length - 1 ? sum + box.y + box.h : sum
  ), 0)));

  const nodes = {};
  stacked.forEach((column, index) => {
    const used = column.length ? column[column.length - 1].y + column[column.length - 1].h : 0;
    const offset = Math.round((tallest - used) / 2);
    for (const box of column) {
      nodes[box.id] = { x: PAD + index * COLUMN, y: PAD + offset + box.y, w: WIDTH, h: box.h };
    }
  });

  const width = PAD + depth * COLUMN + WIDTH + PAD;
  const heightTotal = PAD + tallest + PAD;
  return {
    nodes,
    bounds: { width, height: Math.max(MIN_HEIGHT + PAD * 2, heightTotal) },
    cycles: ids.filter((id) => (parents.get(id) || []).some((parent) => (rank.get(parent) || 0) >= (rank.get(id) || 0))),
  };
}

/**
 * Keep a stored layout honest: finite numbers, sane sizes, nothing pointing at a node that is not
 * in the graph any more. Junk never reaches the file.
 */
function sanitizeLayout(layout, ids = null) {
  const source = layout && typeof layout === 'object' ? layout : {};
  const known = ids ? new Set(Array.from(ids, String)) : null;
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };
  const nodes = {};
  let count = 0;
  for (const [id, box] of Object.entries(source.nodes || {})) {
    if (known && !known.has(String(id))) continue;
    if (count++ >= 500) break;
    nodes[String(id)] = {
      x: number(box && box.x, 0, -100000, 100000),
      y: number(box && box.y, 0, -100000, 100000),
      w: number(box && box.w, WIDTH, 180, 360),
      h: number(box && box.h, 0, 0, 4000),
      ...(box && box.collapsed ? { collapsed: true } : {}),
    };
  }
  const groups = [];
  let groupCount = 0;
  for (const group of Array.isArray(source.groups) ? source.groups : []) {
    if (groupCount++ >= 200) break;
    if (!group || typeof group !== 'object') continue;
    groups.push({
      id: String(group.id || `g${groupCount}`),
      title: String(group.title || '').slice(0, 120),
      x: number(group.x, 0, -100000, 100000),
      y: number(group.y, 0, -100000, 100000),
      w: number(group.w, 320, 80, 100000),
      h: number(group.h, 200, 80, 100000),
      colour: ['crimson', 'amber', 'cyan', 'grey'].includes(group.colour) ? group.colour : 'grey',
    });
  }
  const notes = [];
  let noteCount = 0;
  for (const note of Array.isArray(source.notes) ? source.notes : []) {
    if (noteCount++ >= 200) break;
    if (!note || typeof note !== 'object') continue;
    notes.push({
      id: String(note.id || `n${noteCount}`),
      x: number(note.x, 0, -100000, 100000),
      y: number(note.y, 0, -100000, 100000),
      w: number(note.w, 180, 120, 800),
      h: number(note.h, 120, 80, 800),
      text: String(note.text || '').slice(0, 2000),
    });
  }
  const view = source.view || {};
  return {
    view: {
      x: number(view.x, 0, -1000000, 1000000),
      y: number(view.y, 0, -1000000, 1000000),
      zoom: number(view.zoom, 1, 0.2, 2.4),
    },
    nodes,
    groups,
    notes,
  };
}

module.exports = {
  layoutGraph,
  estimateHeight,
  sanitizeLayout,
  parentMap,
  compareIds,
  COLUMN,
  WIDTH,
};
