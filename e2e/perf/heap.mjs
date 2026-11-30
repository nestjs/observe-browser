// Heap snapshots over CDP, and what grew between two of them: the objects
// in the second that were not in the first (V8 keeps an object's snapshot
// id for its life), grouped by type and constructor, with the path that
// keeps a few of each alive - from a GC root, over strong edges.

/** A parsed V8 heap snapshot of the page, after a full collection. */
export async function snapshot(cdp) {
  await cdp.send("Runtime.discardConsoleEntries");
  await cdp.send("HeapProfiler.collectGarbage");
  const chunks = [];
  const off = cdp.on("HeapProfiler.addHeapSnapshotChunk", ({ chunk }) => chunks.push(chunk));
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false, captureNumericValue: false }, 300_000);
  off();
  return parse(JSON.parse(chunks.join("")));
}

function parse(raw) {
  const meta = raw.snapshot.meta;
  const nf = meta.node_fields;
  const ef = meta.edge_fields;
  const N = nf.length;
  const E = ef.length;
  const types = meta.node_types[0];
  const edgeTypes = meta.edge_types[0];
  const at = (name) => nf.indexOf(name);
  const [T, NAME, ID, SIZE, EC, DET] = ["type", "name", "id", "self_size", "edge_count", "detachedness"].map(at);
  const [ET, EN, ETO] = ["type", "name_or_index", "to_node"].map((f) => ef.indexOf(f));
  const nodes = raw.nodes;
  const edges = raw.edges;
  const strings = raw.strings;
  const count = nodes.length / N;
  const firstEdge = new Uint32Array(count + 1);
  for (let i = 0, e = 0; i < count; i++) {
    firstEdge[i] = e;
    e += nodes[i * N + EC] * E;
    firstEdge[i + 1] = e;
  }
  const node = (i) => ({
    type: types[nodes[i * N + T]],
    name: strings[nodes[i * N + NAME]],
    id: nodes[i * N + ID],
    size: nodes[i * N + SIZE],
    detached: DET >= 0 ? nodes[i * N + DET] === 2 : false,
  });
  const edgesOf = function* (i) {
    for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += E) {
      const type = edgeTypes[edges[e + ET]];
      const raw = edges[e + EN];
      yield { type, name: type === "element" || type === "hidden" ? raw : strings[raw], to: edges[e + ETO] / N };
    }
  };
  return { count, node, edgesOf };
}

const groupOf = (n) => (n.type === "object" || n.type === "closure" || n.type === "native" ? `${n.type} ${n.name.split(" ")[0].slice(0, 60)}` : n.type);
/**
 * JavaScript objects only: the page's DOM (native), code V8 compiled or
 * optimised since, and the engine's own bookkeeping are not what a leak in
 * script is made of.
 */
const counted = (n) => !["native", "code", "synthetic", "hidden", "object shape"].includes(n.type);

function tally(snap) {
  const groups = new Map();
  let size = 0;
  for (let i = 0; i < snap.count; i++) {
    const n = snap.node(i);
    if (!counted(n)) continue;
    const g = groupOf(n);
    const row = groups.get(g) || { count: 0, size: 0 };
    row.count++;
    row.size += n.size;
    size += n.size;
    groups.set(g, row);
  }
  return { groups, size };
}

/**
 * How the live JavaScript objects changed from `before` to `after`, by
 * group: a bounded buffer that turned over nets to nothing, a leak shows as
 * a group that grew. For the groups that grew most, the paths that keep a
 * few of their new objects alive.
 */
export function diff(before, after, { top = 10, paths = 2 } = {}) {
  const a = tally(before);
  const b = tally(after);
  const rows = [];
  for (const g of new Set([...a.groups.keys(), ...b.groups.keys()])) {
    const x = a.groups.get(g) || { count: 0, size: 0 };
    const y = b.groups.get(g) || { count: 0, size: 0 };
    rows.push({ group: g, count: y.count - x.count, size: y.size - x.size });
  }
  rows.sort((p, q) => q.size - p.size);
  const grew = rows.slice(0, top);

  const old = new Set();
  for (let i = 0; i < before.count; i++) old.add(before.node(i).id);
  let detached = 0;
  const samples = new Map(grew.slice(0, 5).map((r) => [r.group, []]));
  for (let i = 0; i < after.count; i++) {
    const n = after.node(i);
    if (n.detached) detached++;
    if (!counted(n) || old.has(n.id)) continue;
    const list = samples.get(groupOf(n));
    if (list && list.length < 50) list.push(i);
  }

  // Shortest strong paths from the roots (node 0 is the synthetic root).
  const parent = new Int32Array(after.count).fill(-1);
  const via = new Array(after.count);
  parent[0] = 0;
  const queue = [0];
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    for (const e of after.edgesOf(i)) {
      if (e.type === "weak" || e.type === "shortcut" || parent[e.to] !== -1) continue;
      parent[e.to] = i;
      via[e.to] = e;
      queue.push(e.to);
    }
  }
  const pathTo = (i) => {
    const steps = [];
    for (let guard = 0; i !== 0 && parent[i] !== -1 && guard < 40; guard++) {
      const e = via[i];
      steps.push(`${e.type === "element" ? `[${e.name}]` : `.${e.name}`} (${groupOf(after.node(i))})`);
      i = parent[i];
    }
    return steps.reverse().slice(-10).join(" ");
  };
  for (const row of grew.slice(0, 5)) {
    if (row.size <= 0) continue;
    row.paths = samples.get(row.group).filter((i) => parent[i] !== -1).slice(0, paths).map(pathTo);
  }
  // Every type, the engine's own included: what the heap counter sees besides objects.
  const typeTotals = (snap) => {
    const m = {};
    for (let i = 0; i < snap.count; i++) {
      const n = snap.node(i);
      m[n.type] = (m[n.type] || 0) + n.size;
    }
    return m;
  };
  const ta = typeTotals(before);
  const tb = typeTotals(after);
  const types = Object.fromEntries(
    [...new Set([...Object.keys(ta), ...Object.keys(tb)])]
      .map((t) => [t, (tb[t] || 0) - (ta[t] || 0)])
      .sort((x, y) => y[1] - x[1]),
  );
  return { jsBytes: { before: a.size, after: b.size, grew: b.size - a.size }, grew, types, detachedNodes: detached };
}
