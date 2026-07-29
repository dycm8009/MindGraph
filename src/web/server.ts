import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GraphStore } from '../graph/store.js';
import { GraphStoreAdapter } from '../graph/adapter.js';
import { GroupManager } from '../group/manager.js';
import { logger } from '../utils/logger.js';

export interface WebServerOptions {
  port: number;
  dbDir: string;
  host?: string;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface GraphNodeRow {
  id: string;
  name: string;
  qualified_name: string | null;
  kind: string;
  repo_id: string;
  layer: string | null;
  file_path: string;
  start_line: number | null;
  degree: number;
}

interface GraphEdgeRow {
  source_id: string;
  target_id: string;
  kind: string;
  provenance: string | null;
  confidence: string | null;
}

interface TraversalEntry {
  id: string;
  name: string;
  qualifiedName: string | null;
  kind: string;
  filePath: string;
  startLine: number | null;
  repoId: string;
  layer: string | null;
  edgeKind: string;
  edgeFile: string | null;
  edgeLine: number | null;
  confidence: string;
  depth: number;
}

interface ImpactEntry {
  id: string;
  name: string;
  qualifiedName: string | null;
  kind: string;
  filePath: string;
  startLine: number | null;
  repoId: string;
  layer: string | null;
  edgeKind: string;
  confidence: string;
  isCrossRepo: boolean;
  depth: number;
}

// Edge kinds that represent a dependency relationship (used for impact analysis
// when traversing incoming edges).
const DEPENDENCY_KINDS = [
  'calls',
  'imports',
  'includes',
  'extends',
  'implements',
  'instantiates',
  'uses',
  'overrides',
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const __dirname = dirname(fileURLToPath(import.meta.url));

function parseIntParam(value: string | null, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value == null) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function setCors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

function notFound(res: ServerResponse, message = 'Not found'): void {
  sendError(res, 404, message);
}

function repoLayer(adapter: GraphStoreAdapter, repoId: string): string | null {
  return adapter.getRepo(repoId)?.layer ?? null;
}

// ---------------------------------------------------------------------------
// Endpoint handlers
// ---------------------------------------------------------------------------

function serveIndex(res: ServerResponse): void {
  // Resolve relative to the compiled location (dist/web/server.js → dist/web/index.html).
  const candidates = [
    join(__dirname, 'index.html'),
    join(__dirname, '..', 'web', 'index.html'),
    join(__dirname, '..', '..', 'src', 'web', 'index.html'),
  ];

  for (const candidate of candidates) {
    try {
      const html = readFileSync(candidate, 'utf-8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
      });
      res.end(html);
      return;
    } catch {
      // Try the next candidate.
    }
  }

  sendError(res, 404, 'index.html not found');
}

function serveVendor(urlPath: string, res: ServerResponse): void {
  // Prevent path traversal.
  const safeName = urlPath.replace(/^\/vendor\//, '').replace(/\.\./g, '');
  const candidates = [
    join(__dirname, 'vendor', safeName),
    join(__dirname, '..', 'web', 'vendor', safeName),
    join(__dirname, '..', '..', 'src', 'web', 'vendor', safeName),
  ];

  for (const candidate of candidates) {
    try {
      const data = readFileSync(candidate);
      const ext = candidate.split('.').pop() ?? '';
      const mime = ext === 'js' ? 'application/javascript' : ext === 'css' ? 'text/css' : 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': `${mime}; charset=utf-8`,
        'Content-Length': data.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(data);
      return;
    } catch {
      // Try next candidate.
    }
  }

  sendError(res, 404, `Vendor asset not found: ${urlPath}`);
}

function handleRepos(adapter: GraphStoreAdapter, res: ServerResponse): void {
  const repos = adapter.getAllRepos().map((repo) => {
    const stats = adapter.concrete.getStats(repo.id);
    return {
      ...repo,
      nodeCount: stats.nodeCount,
      edgeCount: stats.edgeCount,
      unresolvedCount: stats.unresolvedCount,
    };
  });
  sendJson(res, 200, { repos });
}

function handleGraph(adapter: GraphStoreAdapter, params: URLSearchParams, res: ServerResponse): void {
  const limit = parseIntParam(params.get('limit'), 500, 5000);
  const repo = params.get('repo') ?? undefined;

  const db = adapter.concrete.raw;

  // Top N nodes by degree (in + out), optionally filtered to a repo.
  const nodeRows = (
    repo
      ? db
          .prepare(
            `SELECT n.id, n.name, n.qualified_name, n.kind, n.repo_id, r.layer,
                    n.file_path, n.start_line,
                    (SELECT COUNT(*) FROM edges e WHERE e.source_id = n.id) +
                    (SELECT COUNT(*) FROM edges e WHERE e.target_id = n.id) AS degree
             FROM nodes n
             JOIN repos r ON r.id = n.repo_id
             WHERE n.repo_id = ?
             ORDER BY degree DESC, n.name ASC
             LIMIT ?`,
          )
          .all(repo, limit)
      : db
          .prepare(
            `SELECT n.id, n.name, n.qualified_name, n.kind, n.repo_id, r.layer,
                    n.file_path, n.start_line,
                    (SELECT COUNT(*) FROM edges e WHERE e.source_id = n.id) +
                    (SELECT COUNT(*) FROM edges e WHERE e.target_id = n.id) AS degree
             FROM nodes n
             JOIN repos r ON r.id = n.repo_id
             ORDER BY degree DESC, n.name ASC
             LIMIT ?`,
          )
          .all(limit)
  ) as unknown as GraphNodeRow[];

  const nodes = nodeRows.map((n) => ({
    id: n.id,
    name: n.name,
    qualifiedName: n.qualified_name,
    kind: n.kind,
    repoId: n.repo_id,
    layer: n.layer,
    filePath: n.file_path,
    startLine: n.start_line,
    degree: Number(n.degree),
  }));

  // Edges where both endpoints are in the selected node set.
  let edges: Array<{
    source: string;
    target: string;
    kind: string;
    provenance: string;
    confidence: string;
  }> = [];

  if (nodes.length > 0) {
    const ids = nodes.map((n) => n.id);
    const placeholders = ids.map(() => '?').join(',');
    const edgeRows = db
      .prepare(
        `SELECT DISTINCT source_id, target_id, kind, provenance, confidence
         FROM edges
         WHERE source_id IN (${placeholders}) AND target_id IN (${placeholders})`,
      )
      .all(...ids, ...ids) as unknown as GraphEdgeRow[];

    edges = edgeRows.map((e) => ({
      source: e.source_id,
      target: e.target_id,
      kind: e.kind,
      provenance: e.provenance ?? 'static',
      confidence: e.confidence ?? 'EXTRACTED',
    }));
  }

  sendJson(res, 200, { nodes, edges });
}

function handleSearch(adapter: GraphStoreAdapter, params: URLSearchParams, res: ServerResponse): void {
  const query = params.get('q') ?? '';
  const kind = params.get('kind') ?? undefined;
  const repo = params.get('repo') ?? undefined;
  const limit = parseIntParam(params.get('limit'), 20, 200);

  if (!query.trim()) {
    sendJson(res, 200, { results: [] });
    return;
  }

  const results = adapter.searchNodes(query, kind, limit, repo);
  sendJson(res, 200, { results });
}

function handleNode(adapter: GraphStoreAdapter, id: string, res: ServerResponse): void {
  const node = adapter.getNodeById(id);
  if (!node) {
    notFound(res, `Node not found: ${id}`);
    return;
  }

  const incoming = adapter.getIncomingEdges(id);
  const outgoing = adapter.getOutgoingEdges(id);

  // Hydrate neighbor nodes (sources of incoming, targets of outgoing).
  const neighborIds = new Set<string>();
  for (const e of incoming) neighborIds.add(e.sourceId);
  for (const e of outgoing) neighborIds.add(e.targetId);

  const neighbors = new Map<
    string,
    {
      id: string;
      name: string;
      qualifiedName: string | null;
      kind: string;
      repoId: string;
      layer: string | null;
    }
  >();
  for (const nid of neighborIds) {
    const neighbor = adapter.getNodeById(nid);
    if (!neighbor) continue;
    neighbors.set(nid, {
      id: neighbor.id,
      name: neighbor.name,
      qualifiedName: neighbor.qualifiedName,
      kind: neighbor.kind,
      repoId: neighbor.repoId,
      layer: repoLayer(adapter, neighbor.repoId),
    });
  }

  const decorate = (edges: typeof incoming, peerKey: 'sourceId' | 'targetId') =>
    edges.map((e) => ({
      id: e.id,
      kind: e.kind,
      provenance: e.provenance,
      confidence: e.confidence,
      filePath: e.filePath,
      line: e.line,
      node: neighbors.get(e[peerKey]) ?? null,
    }));

  sendJson(res, 200, {
    node: {
      ...node,
      layer: repoLayer(adapter, node.repoId),
    },
    incoming: decorate(incoming, 'sourceId'),
    outgoing: decorate(outgoing, 'targetId'),
    counts: {
      incoming: incoming.length,
      outgoing: outgoing.length,
    },
  });
}

function handleStats(adapter: GraphStoreAdapter, params: URLSearchParams, res: ServerResponse): void {
  const repo = params.get('repo') ?? undefined;
  sendJson(res, 200, adapter.getGraphStats(repo));
}

/**
 * Generic BFS over incoming (callers) or outgoing (callees) `calls` edges.
 */
function traverseCalls(
  adapter: GraphStoreAdapter,
  startId: string,
  direction: 'in' | 'out',
  depth: number,
  limit: number,
): TraversalEntry[] {
  const results: TraversalEntry[] = [];
  const visited = new Set<string>([startId]);
  let frontier: Array<{ nodeId: string; currentDepth: number }> = [
    { nodeId: startId, currentDepth: 0 },
  ];

  while (frontier.length > 0 && results.length < limit) {
    const nextFrontier: Array<{ nodeId: string; currentDepth: number }> = [];

    for (const { nodeId, currentDepth } of frontier) {
      if (currentDepth >= depth) continue;

      const edges =
        direction === 'in'
          ? adapter.getIncomingEdges(nodeId, ['calls'])
          : adapter.getOutgoingEdges(nodeId, ['calls']);

      for (const edge of edges) {
        const peerId = direction === 'in' ? edge.sourceId : edge.targetId;
        if (visited.has(peerId)) continue;
        visited.add(peerId);

        const peer = adapter.getNodeById(peerId);
        if (!peer) continue;

        results.push({
          id: peer.id,
          name: peer.name,
          qualifiedName: peer.qualifiedName,
          kind: peer.kind,
          filePath: peer.filePath,
          startLine: peer.startLine,
          repoId: peer.repoId,
          layer: repoLayer(adapter, peer.repoId),
          edgeKind: edge.kind,
          edgeFile: edge.filePath,
          edgeLine: edge.line,
          confidence: edge.confidence,
          depth: currentDepth + 1,
        });

        if (results.length >= limit) break;
        if (currentDepth + 1 < depth) {
          nextFrontier.push({ nodeId: peer.id, currentDepth: currentDepth + 1 });
        }
      }
    }

    frontier = nextFrontier;
  }

  return results;
}

function handleCallers(
  adapter: GraphStoreAdapter,
  id: string,
  params: URLSearchParams,
  res: ServerResponse,
): void {
  const node = adapter.getNodeById(id);
  if (!node) {
    notFound(res, `Node not found: ${id}`);
    return;
  }
  const depth = parseIntParam(params.get('depth'), 1, 10);
  const limit = parseIntParam(params.get('limit'), 20, 500);
  const callers = traverseCalls(adapter, id, 'in', depth, limit);
  sendJson(res, 200, {
    target: { id: node.id, name: node.name, qualifiedName: node.qualifiedName },
    depthSearched: depth,
    callers,
  });
}

function handleCallees(
  adapter: GraphStoreAdapter,
  id: string,
  params: URLSearchParams,
  res: ServerResponse,
): void {
  const node = adapter.getNodeById(id);
  if (!node) {
    notFound(res, `Node not found: ${id}`);
    return;
  }
  const depth = parseIntParam(params.get('depth'), 1, 10);
  const limit = parseIntParam(params.get('limit'), 20, 500);
  const callees = traverseCalls(adapter, id, 'out', depth, limit);
  sendJson(res, 200, {
    target: { id: node.id, name: node.name, qualifiedName: node.qualifiedName },
    depthSearched: depth,
    callees,
  });
}

function handleImpact(
  adapter: GraphStoreAdapter,
  id: string,
  params: URLSearchParams,
  res: ServerResponse,
): void {
  const target = adapter.getNodeById(id);
  if (!target) {
    notFound(res, `Node not found: ${id}`);
    return;
  }

  const depth = parseIntParam(params.get('depth'), 2, 10);
  const includeCrossRepo = params.get('crossRepo') !== 'false';

  const entries: ImpactEntry[] = [];
  const visited = new Set<string>([target.id]);
  let frontier: Array<{ nodeId: string; currentDepth: number }> = [
    { nodeId: target.id, currentDepth: 0 },
  ];

  while (frontier.length > 0) {
    const nextFrontier: Array<{ nodeId: string; currentDepth: number }> = [];

    for (const { nodeId, currentDepth } of frontier) {
      if (currentDepth >= depth) continue;

      const incoming = adapter.getIncomingEdges(nodeId, DEPENDENCY_KINDS);
      for (const edge of incoming) {
        if (visited.has(edge.sourceId)) continue;
        visited.add(edge.sourceId);

        const source = adapter.getNodeById(edge.sourceId);
        if (!source) continue;

        const isCrossRepo = source.repoId !== target.repoId;
        if (isCrossRepo && !includeCrossRepo) continue;

        // Confidence degrades with depth (mirrors the MCP impact tool).
        const effectiveConfidence =
          currentDepth + 1 > 1 && edge.confidence === 'EXTRACTED' ? 'INFERRED' : edge.confidence;

        entries.push({
          id: source.id,
          name: source.name,
          qualifiedName: source.qualifiedName,
          kind: source.kind,
          filePath: source.filePath,
          startLine: source.startLine,
          repoId: source.repoId,
          layer: repoLayer(adapter, source.repoId),
          edgeKind: edge.kind,
          confidence: effectiveConfidence,
          isCrossRepo,
          depth: currentDepth + 1,
        });

        if (currentDepth + 1 < depth) {
          nextFrontier.push({ nodeId: source.id, currentDepth: currentDepth + 1 });
        }
      }
    }

    frontier = nextFrontier;
  }

  const byDepth: Record<string, { count: number; symbols: ImpactEntry[] }> = {};
  for (const entry of entries) {
    const key = `depth_${entry.depth}`;
    if (!byDepth[key]) byDepth[key] = { count: 0, symbols: [] };
    byDepth[key].count += 1;
    byDepth[key].symbols.push(entry);
  }

  sendJson(res, 200, {
    target: {
      id: target.id,
      name: target.name,
      qualifiedName: target.qualifiedName,
      repoId: target.repoId,
    },
    maxDepth: depth,
    totalAffected: entries.length,
    crossRepoImpacts: entries.filter((e) => e.isCrossRepo).length,
    affectedRepos: [...new Set(entries.map((e) => e.repoId))],
    affectedLayers: [
      ...new Set(entries.map((e) => e.layer).filter((l): l is string => l != null)),
    ],
    impactByDepth: byDepth,
  });
}

function handleFiles(adapter: GraphStoreAdapter, params: URLSearchParams, res: ServerResponse): void {
  const repo = params.get('repo') ?? undefined;
  const path = params.get('path') ?? undefined;
  const pattern = params.get('pattern') ?? undefined;
  const files = adapter.getFiles({ repo, path, pattern });
  sendJson(res, 200, { files });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

function route(adapter: GraphStoreAdapter, req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const params = url.searchParams;

  // Static frontend.
  if (path === '/' || path === '/index.html') {
    serveIndex(res);
    return;
  }

  // Static vendor assets (e.g. /vendor/vis-network.min.js).
  if (path.startsWith('/vendor/')) {
    serveVendor(path, res);
    return;
  }

  // API routes.
  if (path === '/api/repos') {
    handleRepos(adapter, res);
    return;
  }
  if (path === '/api/graph') {
    handleGraph(adapter, params, res);
    return;
  }
  if (path === '/api/search') {
    handleSearch(adapter, params, res);
    return;
  }
  if (path === '/api/stats') {
    handleStats(adapter, params, res);
    return;
  }
  if (path === '/api/files') {
    handleFiles(adapter, params, res);
    return;
  }

  // Parameterized routes: /api/<resource>/<id>
  const segments = path.split('/').filter(Boolean); // e.g. ['api', 'node', '<id>']
  if (segments.length === 3 && segments[0] === 'api') {
    const resource = segments[1];
    const id = decodeURIComponent(segments[2]);

    switch (resource) {
      case 'node':
        handleNode(adapter, id, res);
        return;
      case 'callers':
        handleCallers(adapter, id, params, res);
        return;
      case 'callees':
        handleCallees(adapter, id, params, res);
        return;
      case 'impact':
        handleImpact(adapter, id, params, res);
        return;
      default:
        break;
    }
  }

  notFound(res, `No route for ${req.method} ${path}`);
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export async function startWebServer(options: WebServerOptions): Promise<void> {
  const { port, dbDir, host = '127.0.0.1' } = options;

  const dbPath = resolve(join(dbDir, 'mindgraph.db'));
  const store = new GraphStore(dbPath);
  store.initialize();
  const adapter = new GraphStoreAdapter(store);
  // GroupManager is constructed for parity with the MCP runtime; the web API
  // currently reads through the adapter only.
  void new GroupManager(store, dbDir);

  const server = createServer((req, res) => {
    setCors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, `Method not allowed: ${req.method}`);
      return;
    }

    try {
      route(adapter, req, res);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Web request failed (${req.method} ${req.url}): ${message}`);
      if (!res.headersSent) {
        sendError(res, 500, message);
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => {
      logger.info(`MindGraph web server listening on http://${host}:${port}`);
      resolvePromise();
    });
  });

  const shutdown = () => {
    logger.info('Shutting down web server…');
    server.close(() => {
      try {
        store.close();
      } catch {
        // Ignore double-close errors.
      }
      process.exit(0);
    });
    // Force-exit if connections linger.
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
