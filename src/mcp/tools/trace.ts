import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext, NodeRecord, EdgeRecord } from '../server.js';

interface PathStep {
  symbol: string;
  qualified_name: string | null;
  kind: string;
  file: string;
  repo: string;
  edge_to_next: string | null;
  edge_confidence: string | null;
}

/**
 * mindgraph_trace — Shortest directed path between two symbols.
 * Uses BFS over directed edges filtered by allowed edge types.
 */
export function registerTraceTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_trace',
    'Find the shortest directed path between two symbols, traversing only specified edge types',
    {
      source: z.string().describe('Start symbol'),
      target: z.string().describe('End symbol'),
      maxDepth: z.number().optional().default(10).describe('Maximum hops'),
      edgeTypes: z.array(z.string()).optional().default(['calls', 'imports', 'extends']).describe('Edge kinds to traverse'),
    },
    async ({ source, target, maxDepth, edgeTypes }) => {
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

        if (sourceNode.id === targetNode.id) {
          return {
            content: [{ type: 'text' as const, text: 'Source and target are the same symbol.' }],
          };
        }

        // BFS over directed edges (outgoing)
        const allowedKinds = new Set(edgeTypes);
        const visited = new Set<string>([sourceNode.id]);
        // parent map: nodeId -> { parentId, edge }
        const parent = new Map<string, { parentId: string; edge: EdgeRecord }>();

        let frontier: string[] = [sourceNode.id];
        let found = false;
        let depthReached = 0;

        for (let d = 0; d < maxDepth && frontier.length > 0; d++) {
          const next: string[] = [];
          for (const nodeId of frontier) {
            const outgoing = ctx.store.getOutgoingEdges(nodeId);
            for (const edge of outgoing) {
              if (!allowedKinds.has(edge.kind)) continue;
              if (visited.has(edge.targetId)) continue;
              visited.add(edge.targetId);
              parent.set(edge.targetId, { parentId: nodeId, edge });
              if (edge.targetId === targetNode.id) {
                found = true;
                depthReached = d + 1;
                break;
              }
              next.push(edge.targetId);
            }
            if (found) break;
          }
          if (found) break;
          frontier = next;
        }

        if (!found) {
          return {
            content: [{
              type: 'text' as const,
              text: `No directed path found from "${sourceNode.qualifiedName || sourceNode.name}" to "${targetNode.qualifiedName || targetNode.name}" within ${maxDepth} hops using edge types [${edgeTypes.join(', ')}].`,
            }],
          };
        }

        // Reconstruct path
        const path: Array<{ node: NodeRecord; edge: EdgeRecord | null }> = [];
        let current: string | undefined = targetNode.id;
        while (current !== undefined) {
          const node = ctx.store.getNodeById(current);
          if (!node) break;
          const p = parent.get(current);
          path.unshift({ node, edge: p?.edge ?? null });
          current = p?.parentId;
        }

        const steps: PathStep[] = path.map((step, i) => ({
          symbol: step.node.name,
          qualified_name: step.node.qualifiedName,
          kind: step.node.kind,
          file: step.node.filePath,
          repo: step.node.repoId,
          edge_to_next: i < path.length - 1 ? path[i + 1].edge?.kind ?? null : null,
          edge_confidence: i < path.length - 1 ? path[i + 1].edge?.confidence ?? null : null,
        }));

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              source: sourceNode.qualifiedName || sourceNode.name,
              target: targetNode.qualifiedName || targetNode.name,
              path_length: depthReached,
              path: steps,
              summary: steps.map((s, i) =>
                i < steps.length - 1
                  ? `${s.qualified_name || s.symbol} -[${s.edge_to_next}]-> `
                  : s.qualified_name || s.symbol,
              ).join(''),
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error tracing path: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
