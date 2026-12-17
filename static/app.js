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

function clearGraph() {
  const graph = state.instanceGraph;
  if (!graph) return;
  if (state.layout) {
    state.layout.kill();
    state.layout = null;
  }
  graph.clear();
  document.getElementById("details").classList.remove("visible");
  refreshClassButtons();
}

function refreshClassButtons() {
  const clearBtn = document.getElementById("clear-graph");
  if (clearBtn) clearBtn.disabled = !state.instanceGraph || state.instanceGraph.order === 0;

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

const SPARQL_PREFIXES = `PREFIX ex: <http://example.org/univerzita#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
`;

const SPARQL_EXAMPLES = [
  {
    name: "Students in Matematická analýza by Richard Kollár",
    query: `SELECT ?student ?rocnik ?predmet
WHERE {
  # Subquery narrows down the courses first, so the join with
  # students only runs over a handful of courses (much faster).
  {
    SELECT ?predmet ?nazov WHERE {
      ?vyucujuci ex:meno ?meno .
      FILTER(CONTAINS(?meno, "Richard Kollár"))
      ?vyucujuci ex:vyucuje ?predmet .
      ?predmet ex:nazov ?nazov .
      FILTER(STRSTARTS(?nazov, "Matematická analýza"))
    }
  }
  ?student ex:maZapisanyPredmet ?predmet ;
           ex:rocnik ?rocnik .
}
ORDER BY ?nazov ?rocnik ?student`,
  },
  {
    name: "Instances per class",
    query: `SELECT ?class (COUNT(?s) AS ?count)
WHERE { ?s a ?class . FILTER(STRSTARTS(STR(?class), STR(ex:))) }
GROUP BY ?class
ORDER BY DESC(?count)`,
  },
  {
    name: "Courses with the most students",
    query: `SELECT ?predmet ?nazov (COUNT(?student) AS ?students)
WHERE {
  ?student ex:maZapisanyPredmet ?predmet .
  ?predmet ex:nazov ?nazov .
}
GROUP BY ?predmet ?nazov
ORDER BY DESC(?students)
LIMIT 20`,
  },
  {
    name: "Teachers and what they teach",
    query: `SELECT ?vyucujuci ?predmet
WHERE {
  ?vyucujuci a ex:Vyucujuci ;
             ex:vyucuje ?predmet .
}
LIMIT 50`,
  },
  {
    name: "Guarantors and their programs",
    query: `SELECT ?garant ?program
WHERE { ?garant ex:garantuje ?program . }`,
  },
  {
    name: "Students per program and gender",
    query: `SELECT ?program ?pohlavie (COUNT(?s) AS ?n)
WHERE {
  ?s ex:studujeProgram ?program ;
     ex:pohlavie ?pohlavie .
}
GROUP BY ?program ?pohlavie
ORDER BY ?program ?pohlavie`,
  },
  {
    name: "Search courses by name",
    query: `SELECT ?predmet ?nazov
WHERE {
  ?predmet a ex:Predmet ; ex:nazov ?nazov .
  FILTER(CONTAINS(LCASE(?nazov), "matemat"))
}`,
  },
  {
    name: "Class hierarchy",
    query: `SELECT ?class ?parent
WHERE { ?class rdfs:subClassOf ?parent . FILTER(isIRI(?parent)) }`,
  },
  {
    name: "Neighbourhood of a course (CONSTRUCT)",
    query: `CONSTRUCT { ex:Predmet_22 ?p ?o }
WHERE { ex:Predmet_22 ?p ?o }`,
  },
  {
    name: "Are there 4th-year students? (ASK)",
    query: `ASK { ?s a ex:Student ; ex:rocnik ?r . FILTER(STR(?r) = "4") }`,
  },
];

function shortUri(uri) {
  for (const [prefix, ns] of [
    ["ex", state.schema.main_ns],
    ["rdf", "http://www.w3.org/1999/02/22-rdf-syntax-ns#"],
    ["rdfs", "http://www.w3.org/2000/01/rdf-schema#"],
    ["owl", "http://www.w3.org/2002/07/owl#"],
    ["xsd", "http://www.w3.org/2001/XMLSchema#"],
  ]) {
    if (uri.startsWith(ns)) return `${prefix}:${uri.slice(ns.length)}`;
  }
  return `<${uri}>`;
}

function renderTerm(term) {
  const td = document.createElement("td");
  if (!term) {
    td.className = "unbound";
    td.textContent = "—";
    return td;
  }
  if (term.type === "uri") {
    const span = document.createElement("span");
    span.className = "uri";
    const node = term.id && state.nodesById.get(term.id);
    if (node) {
      span.classList.add("inst");
      span.textContent = node.l;
      span.title = `${shortUri(term.value)} (${node.c}) — click to show in graph`;
      span.addEventListener("click", () => {
        addInstances([term.id]);
        showDetails(term.id);
      });
    } else {
      span.textContent = shortUri(term.value);
      span.title = term.value;
    }
    td.appendChild(span);
    return td;
  }
  td.textContent = term.value;
  if (term.lang || term.datatype) {
    const dt = document.createElement("span");
    dt.className = "dt";
    dt.textContent = term.lang ? ` @${term.lang}` : ` ${shortUri(term.datatype)}`;
    td.appendChild(dt);
  }
  return td;
}

function instanceIdsIn(result) {
  const ids = new Set();
  for (const row of result.rows || []) {
    for (const term of row) {
      if (term && term.id && state.nodesById.has(term.id)) ids.add(term.id);
    }
  }
  return [...ids];
}

function setupSparql() {
  const panel = document.getElementById("sparql");
  const toggle = document.getElementById("sparql-toggle");
  const textarea = document.getElementById("sparql-query");
  const examples = document.getElementById("sparql-examples");
  const runBtn = document.getElementById("sparql-run");
  const showBtn = document.getElementById("sparql-show");
  const status = document.getElementById("sparql-status");
  const results = document.getElementById("sparql-results");
  let lastIds = [];

  const STORAGE_KEY = "sparql-query";
  textarea.value = localStorage.getItem(STORAGE_KEY) || SPARQL_PREFIXES + "\n" + SPARQL_EXAMPLES[0].query;

  for (const [i, ex] of SPARQL_EXAMPLES.entries()) {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = ex.name;
    examples.appendChild(opt);
  }
  examples.addEventListener("change", () => {
    if (examples.value === "") return;
    textarea.value = SPARQL_PREFIXES + "\n" + SPARQL_EXAMPLES[Number(examples.value)].query;
    examples.value = "";
    run();
  });

  toggle.addEventListener("click", () => {
    const open = panel.classList.toggle("visible");
    toggle.textContent = open ? "Hide SPARQL" : "SPARQL";
    state.renderer?.refresh();
    if (open) textarea.focus();
  });

  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      run();
    } else if (e.key === "Tab") {
      e.preventDefault();
      textarea.setRangeText("  ", textarea.selectionStart, textarea.selectionEnd, "end");
    }
  });
  textarea.addEventListener("input", () => localStorage.setItem(STORAGE_KEY, textarea.value));

  runBtn.addEventListener("click", run);
  showBtn.addEventListener("click", () => {
    if (lastIds.length) addInstances(lastIds);
  });

  function setStatus(text, isError = false) {
    status.textContent = text;
    status.classList.toggle("error", isError);
  }

  async function run() {
    const query = textarea.value;
    localStorage.setItem(STORAGE_KEY, query);
    runBtn.disabled = true;
    setStatus("Running…");
    const started = performance.now();
    let result;
    try {
      const resp = await fetch("/api/sparql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      result = await resp.json();
    } catch (err) {
      result = { error: err.message };
    } finally {
      runBtn.disabled = false;
    }
    const ms = Math.round(performance.now() - started);

    results.innerHTML = "";
    lastIds = [];
    showBtn.disabled = true;

    if (result.error) {
      const div = document.createElement("div");
      div.className = "error";
      div.textContent = result.error;
      results.appendChild(div);
      setStatus("Error", true);
      return;
    }

    if (result.type === "ask") {
      const div = document.createElement("div");
      div.className = "ask";
      div.textContent = result.boolean ? "true" : "false";
      results.appendChild(div);
      setStatus(`ASK · ${ms} ms`);
      return;
    }

    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    for (const v of result.vars) {
      const th = document.createElement("th");
      th.textContent = `?${v}`;
      head.appendChild(th);
    }
    const tbody = table.createTBody();
    for (const row of result.rows) {
      const tr = tbody.insertRow();
      for (const term of row) tr.appendChild(renderTerm(term));
    }
    results.appendChild(table);

    lastIds = instanceIdsIn(result);
    showBtn.disabled = lastIds.length === 0;
    showBtn.textContent = lastIds.length ? `Show ${lastIds.length} in graph` : "Show results in graph";
    const n = result.rows.length;
    setStatus(`${n}${result.truncated ? "+ (truncated)" : ""} row${n === 1 ? "" : "s"} · ${ms} ms`);
  }
}

async function init() {
  const [schema, graph] = await Promise.all([
    fetch("/api/schema").then((r) => r.json()),
    fetch("/api/graph").then((r) => r.json()),
  ]);

  state.schema = schema;
  state.full = graph;
  state.nodesById = new Map(graph.nodes.map((n) => [n.id, n]));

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
  setupSparql();
  document.getElementById("clear-graph").addEventListener("click", clearGraph);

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

  window.__app = { schema, graph, state };
}

init().catch((err) => {
  console.error(err);
  document.getElementById("class-tree").textContent = "Failed to load: " + err.message;
});
