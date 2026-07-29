import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { bidirectional } from 'graphology-shortest-path';
import type { MindGraphContext, NodeRecord } from '../server.js';
import { buildGraphology } from './graph-builder.js';

/**
 * mindgraph_shortest_path — Conceptual shortest path (undirected).
 * Uses graphology-shortest-path over an undirected graph.
 */
export function registerShortestPathTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_shortest_path',
    'Find the conceptual shortest path (undirected) between two symbols, with edge types and confidence annotations',
    {
      source: z.string().describe('Start concept/symbol'),
      target: z.string().describe('End concept/symbol'),
      maxHops: z.number().optional().default(8).describe('Maximum hops'),
      repo: z.string().optional().describe('Filter to specific repo'),
    },
    async ({ source, target, maxHops, repo }) => {
      try {
        const sourceNode = ctx.store.resolveSymbol(source);
        if (!sourceNode) {
          return {
            content: [{ type: 'text' as const, text: `Source symbol "${source}" not found.` }],
          };
        }
        const targetNode = ctx.store.resolveSymbol(target);
        if (!targetNode) {
          return {
            content: [{ type: 'text' as const, text: `Target symbol "${target}" not found.` }],
          };
        }

        // Build undirected graph
        const graph = buildGraphology(ctx, repo, false);

        if (!graph.hasNode(sourceNode.id) || !graph.hasNode(targetNode.id)) {
          return {
            content: [{ type: 'text' as const, text: 'One or both symbols are not present in the graph (possibly filtered out by repo).' }],
          };
        }

        if (sourceNode.id === targetNode.id) {
          return {
            content: [{ type: 'text' as const, text: 'Source and target are the same symbol.' }],
          };
        }

        // Compute shortest path (undirected)
        const path = bidirectional(graph, sourceNode.id, targetNode.id);

        if (!path || path.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No path found between "${sourceNode.qualifiedName || sourceNode.name}" and "${targetNode.qualifiedName || targetNode.name}".`,
            }],
          };
        }

        if (path.length - 1 > maxHops) {
          return {
            content: [{
              type: 'text' as const,
              text: `Shortest path requires ${path.length - 1} hops, exceeding maxHops=${maxHops}. Increase maxHops to see it.`,
            }],
          };
        }

        // Build path details with edge annotations
        const steps: Array<{
          symbol: string;
          qualified_name: string | null;
          kind: string;
          file: string;
          repo: string;
          edge_to_next: string | null;
          confidence: string | null;
        }> = [];

        for (let i = 0; i < path.length; i++) {
          const nodeId = path[i];
          const record = graph.getNodeAttribute(nodeId, 'record') as NodeRecord;

          let edgeKind: string | null = null;
          let confidence: string | null = null;

          if (i < path.length - 1) {
            const nextId = path[i + 1];
            // Find an edge between these two nodes (undirected)
            const edge = graph.edge(nodeId, nextId) ?? graph.edge(nextId, nodeId);
            if (edge) {
              edgeKind = graph.getEdgeAttribute(edge, 'kind');
              confidence = graph.getEdgeAttribute(edge, 'confidence');
            }
          }

          steps.push({
            symbol: record?.name ?? nodeId,
            qualified_name: record?.qualifiedName ?? null,
            kind: record?.kind ?? 'unknown',
            file: record?.filePath ?? '',
            repo: record?.repoId ?? '',
            edge_to_next: edgeKind,
            confidence,
          });
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              source: sourceNode.qualifiedName || sourceNode.name,
              target: targetNode.qualifiedName || targetNode.name,
              hops: path.length - 1,
              path: steps,
              summary: steps.map((s, i) =>
                i < steps.length - 1
                  ? `${s.qualified_name || s.symbol} -[${s.edge_to_next ?? '?'}]-> `
                  : s.qualified_name || s.symbol,
              ).join(''),
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error finding shortest path: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
