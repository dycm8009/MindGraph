/**
 * Generate an interactive graph visualization HTML (Graphify-style) from MindGraph DB.
 * Run: npx tsx scripts/gen-graph-html.ts
 */
import { GraphStore } from '../src/graph/store.js';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';

const DB_PATH = resolve(import.meta.dirname, '../tmp/e2e-db/mindgraph.db');
const OUTPUT = resolve(import.meta.dirname, '../tmp/e2e/graph.html');

const store = new GraphStore(DB_PATH);
const db = store.raw;

// ─── Extract god nodes (top connected symbols) ────────────────────────────────
console.log('Extracting graph data...');

// Get top nodes by degree (edges in + out)
const topNodes = db.prepare(`
  SELECT n.id, n.name, n.qualified_name, n.kind, n.repo_id, n.file_path, n.start_line,
         r.layer,
         (SELECT COUNT(*) FROM edges e WHERE e.source_id = n.id) +
         (SELECT COUNT(*) FROM edges e WHERE e.target_id = n.id) as degree
  FROM nodes n
  JOIN repos r ON n.repo_id = r.id
  WHERE n.kind IN ('class', 'struct', 'function', 'method', 'enum', 'namespace')
  ORDER BY degree DESC
  LIMIT 300
`).all() as any[];

const nodeIds = new Set(topNodes.map(n => n.id));

// Get edges between these nodes
const edges = db.prepare(`
  SELECT e.source_id, e.target_id, e.kind, e.provenance, e.confidence
  FROM edges e
  WHERE e.source_id IN (SELECT value FROM json_each(?))
    AND e.target_id IN (SELECT value FROM json_each(?))
  LIMIT 2000
`).all(JSON.stringify([...nodeIds]), JSON.stringify([...nodeIds])) as any[];

// Also get cross-repo edges involving these nodes
const crossEdges = db.prepare(`
  SELECT e.source_id, e.target_id, e.kind, e.provenance, e.confidence
  FROM edges e
  WHERE e.provenance = 'cross-repo'
    AND (e.source_id IN (SELECT value FROM json_each(?))
         OR e.target_id IN (SELECT value FROM json_each(?)))
  LIMIT 500
`).all(JSON.stringify([...nodeIds]), JSON.stringify([...nodeIds])) as any[];

// Merge edges (deduplicate)
const edgeSet = new Map<string, any>();
for (const e of [...edges, ...crossEdges]) {
  const key = `${e.source_id}->${e.target_id}:${e.kind}`;
  if (!edgeSet.has(key)) edgeSet.set(key, e);
}
const allEdges = [...edgeSet.values()];

// Collect any additional node IDs referenced by edges
for (const e of allEdges) {
  nodeIds.add(e.source_id);
  nodeIds.add(e.target_id);
}

// Fetch any missing nodes
const missingIds = [...nodeIds].filter(id => !topNodes.find(n => n.id === id));
let extraNodes: any[] = [];
if (missingIds.length > 0) {
  extraNodes = db.prepare(`
    SELECT n.id, n.name, n.qualified_name, n.kind, n.repo_id, n.file_path, n.start_line,
           r.layer,
           (SELECT COUNT(*) FROM edges e WHERE e.source_id = n.id) +
           (SELECT COUNT(*) FROM edges e WHERE e.target_id = n.id) as degree
    FROM nodes n
    JOIN repos r ON n.repo_id = r.id
    WHERE n.id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(missingIds)) as any[];
}

const allNodes = [...topNodes, ...extraNodes];

// Get repo stats for legend
const repoStats = db.prepare(`
  SELECT r.id, r.name, r.layer, COUNT(n.id) as node_count
  FROM repos r LEFT JOIN nodes n ON n.repo_id = r.id
  GROUP BY r.id
`).all() as any[];

// Get community-like clustering by repo + kind
const stats = store.getStats();

console.log(`Nodes: ${allNodes.length}, Edges: ${allEdges.length}`);
console.log(`Repos: ${repoStats.map(r => `${r.id}(${r.layer}): ${r.node_count}`).join(', ')}`);

// ─── Generate HTML ────────────────────────────────────────────────────────────

const layerColors: Record<string, string> = {
  'foundation': '#4A90D9',
  'middleware': '#50C878',
  'application': '#FF8C42',
  'unknown': '#999999',
};

const kindShapes: Record<string, string> = {
  'class': 'diamond',
  'struct': 'diamond',
  'function': 'dot',
  'method': 'dot',
  'enum': 'triangle',
  'namespace': 'star',
  'typedef': 'square',
  'macro': 'square',
};

const visNodes = allNodes.map(n => ({
  id: n.id,
  label: n.name,
  title: `${n.qualified_name || n.name}\nkind: ${n.kind}\nrepo: ${n.repo_id} [${n.layer}]\nfile: ${n.file_path}:${n.start_line || '?'}\ndegree: ${n.degree}`,
  group: n.layer || 'unknown',
  color: {
    background: layerColors[n.layer] || layerColors['unknown'],
    border: '#333',
    highlight: { background: '#FFD700', border: '#333' },
  },
  shape: kindShapes[n.kind] || 'dot',
  size: Math.min(8 + Math.sqrt(n.degree) * 2, 40),
  font: { size: 10, color: '#333' },
}));

const visEdges = allEdges.map((e, i) => ({
  id: `e${i}`,
  from: e.source_id,
  to: e.target_id,
  title: `${e.kind} (${e.confidence})`,
  arrows: 'to',
  color: {
    color: e.provenance === 'cross-repo' ? '#E74C3C' : '#CCCCCC',
    highlight: '#E74C3C',
  },
  dashes: e.provenance === 'cross-repo',
  width: e.provenance === 'cross-repo' ? 2 : 0.5,
}));

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>MindGraph — Video Editor Stack Knowledge Graph</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/vis-network/9.1.6/vis-network.min.js"></script>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #1a1a2e; color: #eee; }
#header { padding: 16px 24px; background: #16213e; border-bottom: 1px solid #0f3460; display: flex; align-items: center; gap: 24px; flex-wrap: wrap; }
#header h1 { font-size: 18px; font-weight: 600; }
#header .stats { font-size: 12px; color: #aaa; }
#controls { display: flex; gap: 12px; align-items: center; margin-left: auto; }
#controls input { padding: 6px 12px; border-radius: 6px; border: 1px solid #0f3460; background: #1a1a2e; color: #eee; font-size: 13px; width: 200px; }
#controls select { padding: 6px 8px; border-radius: 6px; border: 1px solid #0f3460; background: #1a1a2e; color: #eee; font-size: 12px; }
#controls button { padding: 6px 14px; border-radius: 6px; border: none; background: #0f3460; color: #eee; cursor: pointer; font-size: 12px; }
#controls button:hover { background: #1a5276; }
#graph { width: 100%; height: calc(100vh - 60px); }
#legend { position: fixed; bottom: 20px; left: 20px; background: rgba(22,33,62,0.95); padding: 14px 18px; border-radius: 10px; border: 1px solid #0f3460; font-size: 12px; z-index: 10; }
#legend h3 { margin-bottom: 8px; font-size: 13px; }
#legend .item { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
#legend .dot { width: 12px; height: 12px; border-radius: 50%; }
#legend .line { width: 20px; height: 2px; }
#tooltip { position: fixed; display: none; background: rgba(22,33,62,0.97); border: 1px solid #0f3460; border-radius: 8px; padding: 12px 16px; font-size: 12px; max-width: 400px; z-index: 100; pointer-events: none; }
#tooltip .name { font-weight: 600; font-size: 14px; margin-bottom: 4px; }
#tooltip .meta { color: #aaa; line-height: 1.6; }
</style>
</head>
<body>
<div id="header">
  <h1>MindGraph</h1>
  <span class="stats">
    Kdenlive → MLT → FFmpeg &nbsp;|&nbsp;
    ${stats.nodeCount.toLocaleString()} nodes &nbsp;|&nbsp;
    ${stats.edgeCount.toLocaleString()} edges &nbsp;|&nbsp;
    ${stats.crossRepoEdgeCount.toLocaleString()} cross-repo &nbsp;|&nbsp;
    Showing top ${allNodes.length} by degree
  </span>
  <div id="controls">
    <input type="text" id="search" placeholder="Search symbols..." />
    <select id="layerFilter">
      <option value="all">All Layers</option>
      <option value="foundation">Foundation (FFmpeg)</option>
      <option value="middleware">Middleware (MLT)</option>
      <option value="application">Application (Kdenlive)</option>
    </select>
    <button onclick="resetView()">Reset</button>
    <button onclick="togglePhysics()">Physics: ON</button>
  </div>
</div>
<div id="graph"></div>
<div id="legend">
  <h3>Layers</h3>
  <div class="item"><div class="dot" style="background:#4A90D9"></div> Foundation (FFmpeg)</div>
  <div class="item"><div class="dot" style="background:#50C878"></div> Middleware (MLT)</div>
  <div class="item"><div class="dot" style="background:#FF8C42"></div> Application (Kdenlive)</div>
  <h3 style="margin-top:10px">Edges</h3>
  <div class="item"><div class="line" style="background:#CCC"></div> Intra-repo</div>
  <div class="item"><div class="line" style="background:#E74C3C; border-top: 2px dashed #E74C3C; height:0"></div> Cross-repo</div>
  <h3 style="margin-top:10px">Shapes</h3>
  <div class="item">◆ class/struct &nbsp; ● function/method &nbsp; ▲ enum &nbsp; ★ namespace</div>
</div>
<div id="tooltip"><div class="name"></div><div class="meta"></div></div>

<script>
const nodes = new vis.DataSet(${JSON.stringify(visNodes)});
const edges = new vis.DataSet(${JSON.stringify(visEdges)});

const container = document.getElementById('graph');
const data = { nodes, edges };
const options = {
  physics: {
    enabled: true,
    solver: 'forceAtlas2Based',
    forceAtlas2Based: { gravitationalConstant: -80, centralGravity: 0.01, springLength: 120, springConstant: 0.04 },
    stabilization: { iterations: 200 }
  },
  interaction: { hover: true, tooltipDelay: 100, navigationButtons: true, keyboard: true },
  nodes: { borderWidth: 1, shadow: true },
  edges: { smooth: { type: 'continuous', roundness: 0.2 }, selectionWidth: 2 },
};

const network = new vis.Network(container, data, options);

// Search
document.getElementById('search').addEventListener('input', function(e) {
  const q = e.target.value.toLowerCase();
  if (!q) { nodes.forEach(n => { nodes.update({id: n.id, hidden: false}); }); return; }
  nodes.forEach(n => {
    const match = n.label.toLowerCase().includes(q) || (n.title && n.title.toLowerCase().includes(q));
    nodes.update({id: n.id, hidden: !match, opacity: match ? 1 : 0.1});
  });
});

// Layer filter
document.getElementById('layerFilter').addEventListener('change', function(e) {
  const layer = e.target.value;
  nodes.forEach(n => {
    const show = layer === 'all' || n.group === layer;
    nodes.update({id: n.id, hidden: !show});
  });
  edges.forEach(ed => {
    const from = nodes.get(ed.from);
    const to = nodes.get(ed.to);
    edges.update({id: ed.id, hidden: !from || !to || from.hidden || to.hidden});
  });
});

// Tooltip on hover
const tooltip = document.getElementById('tooltip');
network.on('hoverNode', function(params) {
  const node = nodes.get(params.node);
  if (!node) return;
  const parts = (node.title || '').split('\\n');
  tooltip.querySelector('.name').textContent = parts[0] || node.label;
  tooltip.querySelector('.meta').innerHTML = parts.slice(1).join('<br>');
  tooltip.style.display = 'block';
  tooltip.style.left = (params.event.center.x + 20) + 'px';
  tooltip.style.top = (params.event.center.y + 80) + 'px';
});
network.on('blurNode', () => { tooltip.style.display = 'none'; });

// Controls
let physicsOn = true;
function togglePhysics() {
  physicsOn = !physicsOn;
  network.setOptions({physics: {enabled: physicsOn}});
  document.querySelector('#controls button:last-child').textContent = 'Physics: ' + (physicsOn ? 'ON' : 'OFF');
}
function resetView() {
  document.getElementById('search').value = '';
  document.getElementById('layerFilter').value = 'all';
  nodes.forEach(n => nodes.update({id: n.id, hidden: false, opacity: 1}));
  edges.forEach(e => edges.update({id: e.id, hidden: false}));
  network.fit();
}
</script>
</body>
</html>`;

writeFileSync(OUTPUT, html, 'utf-8');
console.log(`\nGraph HTML written to: ${OUTPUT}`);
console.log(`Open in browser to explore the knowledge graph.`);

store.close();
