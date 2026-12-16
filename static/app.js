import { Graph, Sigma, FA2Layout, forceAtlas2 } from "./vendor/graph-libs.js";

const state = {
  schema: null,
  full: null,
  view: null,
  renderer: null,
  instanceGraph: null,
  layout: null,
  nodesById: null,
  byClass: null,
  classButtons: new Map(),
};

const PALETTE = ["#3388cc", "#e07b39", "#4caf50", "#9c27b0", "#e91e63", "#009688", "#ff9800", "#795548"];
const classColorCache = new Map();

function classColor(cls) {
  if (!classColorCache.has(cls)) {
    classColorCache.set(cls, PALETTE[classColorCache.size % PALETTE.length]);
  }
  return classColorCache.get(cls);
}

function buildClassTree(classes, onToggle) {
  const byId = new Map(classes.map((c) => [c.id, c]));
  const children = new Map();
  const roots = [];
  state.classButtons = new Map();

  for (const c of classes) {
    const parentId = c.parents[0];
    if (parentId && byId.has(parentId)) {
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(c.id);
    } else {
      roots.push(c.id);
    }
  }

  function renderNode(id) {
    const cls = byId.get(id);
    const li = document.createElement("li");

    if (cls.direct > 0) {
      const btn = document.createElement("button");
      btn.textContent = "⊕";
      btn.title = `Load ${cls.label} instances`;
      btn.addEventListener("click", () => onToggle(id));
      state.classButtons.set(id, btn);
      li.appendChild(btn);
      li.appendChild(document.createTextNode(" "));
    }

    li.appendChild(document.createTextNode(cls.label + " "));
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = `(${cls.total})`;
    li.appendChild(count);

    const kids = children.get(id);
    if (kids && kids.length) {
      const ul = document.createElement("ul");
      for (const kid of kids.sort()) ul.appendChild(renderNode(kid));
      li.appendChild(ul);
    }
    return li;
  }

  const ul = document.createElement("ul");
  for (const id of roots.sort()) ul.appendChild(renderNode(id));
  return ul;
}

function buildSchemaGraph(schema) {
  const graph = new Graph();

  // Only leaf classes (direct > 0) ever carry real edges — an organizational
  // superclass like StudijnaEntita has no instances of its own, so it would
  // always render as a disconnected node.
  for (const cls of schema.classes) {
    if (cls.direct === 0) continue;
    graph.addNode(cls.id, {
      label: `${cls.label} (${cls.total})`,
      size: Math.max(4, Math.sqrt(cls.total)),
      x: Math.random(),
      y: Math.random(),
      color: cls.param ? "#bbbbbb" : "#3388cc",
    });
  }

  for (const agg of schema.aggregates) {
    if (!graph.hasNode(agg.s) || !graph.hasNode(agg.o)) continue;
    const key = `${agg.s}->${agg.o}->${agg.p}`;
    if (!graph.hasEdge(key)) {
      graph.addEdgeWithKey(key, agg.s, agg.o, {
        label: agg.p,
        size: Math.max(1, Math.log10(agg.count)),
        color: "#ccc",
      });
    }
  }

  return graph;
}

function ensureInstanceView() {
  if (!state.instanceGraph) {
    state.instanceGraph = new Graph();
    state.renderer.setGraph(state.instanceGraph);
  }
  return state.instanceGraph;
}

function syncEdges(graph) {
  const { edges, props } = state.full;
  for (const [s, o, p] of edges) {
    if (!graph.hasNode(s) || !graph.hasNode(o)) continue;
    const key = `${s}->${o}->${p}`;
    if (graph.hasEdge(key)) continue;
    graph.addDirectedEdgeWithKey(key, s, o, {
      label: props[p],
      size: 1,
      color: "#ccc",
    });
  }
}

function restartLayout(graph) {
  if (state.layout) state.layout.kill();
  if (graph.order === 0) return;
  state.layout = new FA2Layout(graph, {
    settings: forceAtlas2.inferSettings(graph),
  });
  state.layout.start();
  setTimeout(() => state.layout && state.layout.stop(), 1500);
}

function isClassLoaded(classId) {
  const graph = state.instanceGraph;
  if (!graph) return false;
  const ids = state.byClass.get(classId) || [];
  return ids.some((id) => graph.hasNode(id));
}

function refreshClassButtons() {
  for (const [classId, btn] of state.classButtons) {
    const loaded = isClassLoaded(classId);
    btn.textContent = loaded ? "⊖" : "⊕";
    btn.title = loaded ? `Remove ${classId} instances` : `Load ${classId} instances`;
  }
}

function addInstances(ids, anchor) {
  const graph = ensureInstanceView();
  for (const id of ids) {
    if (graph.hasNode(id)) continue;
    const n = state.nodesById.get(id);
    const pos = anchor
      ? { x: anchor.x + (Math.random() - 0.5) * 0.1, y: anchor.y + (Math.random() - 0.5) * 0.1 }
      : { x: Math.random(), y: Math.random() };
    graph.addNode(id, {
      label: n.l,
      size: Math.max(2, Math.sqrt(n.d || 1)),
      x: pos.x,
      y: pos.y,
      color: classColor(n.c),
    });
  }
  syncEdges(graph);
  restartLayout(graph);
  refreshClassButtons();
}

function removeInstances(ids) {
  const graph = state.instanceGraph;
  if (!graph) return;
  for (const id of ids) {
    if (graph.hasNode(id)) graph.dropNode(id);
  }
  restartLayout(graph);
  refreshClassButtons();
}

function toggleClass(classId) {
  const ids = state.byClass.get(classId) || [];
  if (isClassLoaded(classId)) {
    console.log(`removing ${ids.length} instances of ${classId}`);
    removeInstances(ids);
  } else {
    console.log(`loading ${ids.length} instances of ${classId}`);
    addInstances(ids);
  }
}

function neighborsOf(id) {
  const neighbors = new Set();
  for (const [s, o] of state.full.edges) {
    if (s === id) neighbors.add(o);
    else if (o === id) neighbors.add(s);
  }
  return [...neighbors];
}

function expand(id, maxNeighbors = 400) {
  let neighbors = neighborsOf(id);
  if (neighbors.length > maxNeighbors) {
    neighbors = neighbors
      .map((nid) => state.nodesById.get(nid))
      .sort((a, b) => b.d - a.d)
      .slice(0, maxNeighbors)
      .map((n) => n.id);
  }
  console.log(`expanding ${id}: ${neighbors.length} neighbors`);

  const graph = state.instanceGraph;
  const anchor =
    graph && graph.hasNode(id)
      ? { x: graph.getNodeAttribute(id, "x"), y: graph.getNodeAttribute(id, "y") }
      : undefined;
  addInstances(neighbors, anchor);
}

async function showDetails(nodeId) {
  const panel = document.getElementById("details");
  panel.classList.add("visible");
  panel.textContent = "Loading…";

  const detail = await fetch(`/api/node?id=${encodeURIComponent(nodeId)}`).then((r) => r.json());

  panel.innerHTML = "";

  const h4 = document.createElement("h4");
  h4.textContent = detail.label;
  panel.appendChild(h4);

  const clsLine = document.createElement("div");
  clsLine.className = "cls";
  clsLine.textContent = detail.cls;
  panel.appendChild(clsLine);

  function addSection(title, groups, formatValue) {
    const entries = Object.entries(groups);
    if (!entries.length) return;
    const section = document.createElement("section");
    const h5 = document.createElement("h5");
    h5.textContent = title;
    section.appendChild(h5);
    for (const [prop, values] of entries) {
      const p = document.createElement("div");
      p.className = "prop";
      p.textContent = values.length > 1 ? `${prop} (${values.length})` : prop;
      section.appendChild(p);
      const ul = document.createElement("ul");
      for (const v of values) {
        const li = document.createElement("li");
        li.textContent = formatValue(v);
        ul.appendChild(li);
      }
      section.appendChild(ul);
    }
    panel.appendChild(section);
  }

  addSection("Attributes", detail.literals, (v) => v);
  addSection("Relationships", detail.links, (id) => state.nodesById.get(id)?.l ?? id);
}

function setupSearch() {
  const input = document.getElementById("search-input");
  const results = document.getElementById("search-results");
  let debounceTimer = null;

  input.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    const q = input.value.trim();
    if (!q) {
      results.classList.remove("visible");
      results.innerHTML = "";
      return;
    }
    debounceTimer = setTimeout(async () => {
      const matches = await fetch(`/api/search?q=${encodeURIComponent(q)}`).then((r) => r.json());
      results.innerHTML = "";
      for (const m of matches) {
        const row = document.createElement("div");
        row.textContent = m.label + " ";
        const cls = document.createElement("span");
        cls.className = "cls";
        cls.textContent = `(${m.cls})`;
        row.appendChild(cls);
        row.addEventListener("click", () => {
          addInstances([m.id]);
          showDetails(m.id);
          results.classList.remove("visible");
          input.value = m.label;
        });
        results.appendChild(row);
      }
      results.classList.toggle("visible", matches.length > 0);
    }, 200);
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#search-box")) {
      results.classList.remove("visible");
    }
  });
}

async function init() {
  const [schema, graph] = await Promise.all([
    fetch("/api/schema").then((r) => r.json()),
    fetch("/api/graph").then((r) => r.json()),
  ]);

  state.schema = schema;
  state.full = graph;
  state.nodesById = new Map(graph.nodes.map((n) => [n.id, n]));

  // Assign class colors up front, in a fixed order, so a class's color never
  // depends on which class the user happens to load/expand first.
  for (const cls of [...schema.classes]
    .filter((c) => c.direct > 0)
    .sort((a, b) => a.id.localeCompare(b.id))) {
    classColor(cls.id);
  }
  state.byClass = new Map();
  for (const n of graph.nodes) {
    if (!state.byClass.has(n.c)) state.byClass.set(n.c, []);
    state.byClass.get(n.c).push(n.id);
  }

  const treeContainer = document.getElementById("class-tree");
  treeContainer.innerHTML = "";
  treeContainer.appendChild(buildClassTree(schema.classes, toggleClass));
  setupSearch();

  state.instanceGraph = new Graph();
  state.view = state.instanceGraph;

  const container = document.getElementById("graph-container");
  state.renderer = new Sigma(state.instanceGraph, container, { allowInvalidContainer: true });

  state.renderer.on("doubleClickNode", ({ node, preventSigmaDefault }) => {
    preventSigmaDefault();
    if (!state.nodesById.has(node)) return; // a schema-level class node, not a real instance
    expand(node);
  });

  state.renderer.on("clickNode", ({ node }) => {
    if (!state.nodesById.has(node)) return;
    showDetails(node);
  });

  console.log("schema stats:", schema.stats);
  console.log("full graph nodes/edges:", graph.nodes.length, graph.edges.length);

  // exposed for manual inspection during development
  window.__app = { schema, graph, state };
}

init().catch((err) => {
  console.error(err);
  document.getElementById("class-tree").textContent = "Failed to load: " + err.message;
});
