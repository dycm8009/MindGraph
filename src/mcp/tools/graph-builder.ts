import Graph from 'graphology';
import type { MindGraphContext, NodeRecord } from '../server.js';

/**
 * Build a graphology Graph from the SQLite store on-the-fly.
 * Nodes carry their full NodeRecord as attributes; edges carry kind/confidence/provenance.
 *
 * @param ctx        MindGraph context
 * @param repo       Optional repo filter
 * @param directed   Whether to build a directed graph (default true)
 * @param edgeKinds  Optional whitelist of edge kinds to include
 */
export function buildGraphology(
  ctx: MindGraphContext,
  repo: string | undefined,
  directed = true,
  edgeKinds?: string[],
): Graph {
  const graph = new Graph({ type: directed ? 'directed' : 'undirected', multi: true });

  const nodes = ctx.store.getAllNodes(repo);
  const nodeIds = new Set<string>();

  for (const node of nodes) {
    if (graph.hasNode(node.id)) continue;
    graph.addNode(node.id, {
      record: node,
      name: node.name,
      qualifiedName: node.qualifiedName,
      kind: node.kind,
      repoId: node.repoId,
      filePath: node.filePath,
    });
    nodeIds.add(node.id);
  }

  const edges = ctx.store.getEdges(repo ? { repo } : undefined);
  const kindFilter = edgeKinds ? new Set(edgeKinds) : null;

  for (const edge of edges) {
    if (kindFilter && !kindFilter.has(edge.kind)) continue;
    // Only add edges whose endpoints both exist in the graph
    if (!nodeIds.has(edge.sourceId) || !nodeIds.has(edge.targetId)) continue;
    if (edge.sourceId === edge.targetId) continue; // skip self-loops

    try {
      graph.addEdge(edge.sourceId, edge.targetId, {
        kind: edge.kind,
        confidence: edge.confidence,
        provenance: edge.provenance,
      });
    } catch {
      // Ignore duplicate/invalid edges
    }
  }

  return graph;
}

/** Resolve a symbol to a node id, returning null if not found. */
export function resolveNodeId(ctx: MindGraphContext, symbol: string): NodeRecord | null {
  return ctx.store.resolveSymbol(symbol);
}
