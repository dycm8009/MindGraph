import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext, EdgeRecord, NodeRecord } from '../server.js';

interface NeighborEntry {
  name: string;
  qualified_name: string | null;
  kind: string;
  file: string;
  line: number | null;
  repo: string;
  relation: string;
  direction: 'incoming' | 'outgoing';
  confidence: string;
  provenance: string;
}

/**
 * mindgraph_neighbors — Direct neighbors of a symbol.
 * Returns neighbors grouped by relation type with edge metadata.
 */
export function registerNeighborsTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_neighbors',
    'Get direct neighbors of a symbol, grouped by relation type, with edge metadata (confidence, provenance)',
    {
      symbol: z.string().describe('Target symbol'),
      relation: z.string().optional().describe('Filter by edge type (e.g. calls, imports, extends)'),
      limit: z.number().optional().default(30).describe('Maximum neighbors'),
      file: z.string().optional().describe('Disambiguate by file'),
    },
    async ({ symbol, relation, limit, file }) => {
      try {
        const target = ctx.store.resolveSymbol(symbol, file);
        if (!target) {
          return {
            content: [{ type: 'text' as const, text: `Symbol "${symbol}" not found.` }],
          };
        }

        const kinds = relation ? [relation] : undefined;
        const incoming = ctx.store.getIncomingEdges(target.id, kinds);
        const outgoing = ctx.store.getOutgoingEdges(target.id, kinds);

        const neighbors: NeighborEntry[] = [];

        const addNeighbor = (edge: EdgeRecord, direction: 'incoming' | 'outgoing') => {
          const otherId = direction === 'incoming' ? edge.sourceId : edge.targetId;
          const node = ctx.store.getNodeById(otherId);
          if (!node) return;
          neighbors.push({
            name: node.name,
            qualified_name: node.qualifiedName,
            kind: node.kind,
            file: node.filePath,
            line: node.startLine,
            repo: node.repoId,
            relation: edge.kind,
            direction,
            confidence: edge.confidence,
            provenance: edge.provenance,
          });
        };

        for (const edge of incoming) addNeighbor(edge, 'incoming');
        for (const edge of outgoing) addNeighbor(edge, 'outgoing');

        // Apply limit
        const limited = neighbors.slice(0, limit);

        // Group by relation type
        const byRelation: Record<string, NeighborEntry[]> = {};
        for (const n of limited) {
          const key = `${n.relation} (${n.direction})`;
          if (!byRelation[key]) byRelation[key] = [];
          byRelation[key].push(n);
        }

        const result = {
          symbol: target.qualifiedName || target.name,
          total_neighbors: neighbors.length,
          returned: limited.length,
          relation_filter: relation ?? 'all',
          grouped_by_relation: Object.fromEntries(
            Object.entries(byRelation).map(([rel, entries]) => [
              rel,
              { count: entries.length, neighbors: entries },
            ]),
          ),
        };

        if (neighbors.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No neighbors found for "${target.qualifiedName || target.name}"${relation ? ` with relation "${relation}"` : ''}.`,
            }],
          };
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(result, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error finding neighbors: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
