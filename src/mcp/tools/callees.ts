import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

interface CalleeResult {
  name: string;
  qualified_name: string | null;
  kind: string;
  file: string;
  line: number | null;
  repo: string;
  layer: string | null;
  call_site_file: string | null;
  call_site_line: number | null;
  confidence: string;
  depth: number;
}

/**
 * mindgraph_callees — What does this symbol call?
 * Supports multi-depth traversal.
 */
export function registerCalleesTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_callees',
    'Find all symbols called by the given symbol, with call sites and optional multi-depth traversal',
    {
      symbol: z.string().describe('Target symbol name'),
      file: z.string().optional().describe('Disambiguate by file path'),
      limit: z.number().optional().default(20).describe('Maximum results'),
      depth: z.number().optional().default(1).describe('Depth of call tree to traverse'),
    },
    async ({ symbol, file, limit, depth }) => {
      try {
        const target = ctx.store.resolveSymbol(symbol, file);
        if (!target) {
          return {
            content: [{
              type: 'text' as const,
              text: `Symbol "${symbol}" not found. Use mindgraph_search to locate it.`,
            }],
          };
        }

        const results: CalleeResult[] = [];
        const visited = new Set<string>();
        let frontier: Array<{ nodeId: string; currentDepth: number }> = [
          { nodeId: target.id, currentDepth: 0 },
        ];

        while (frontier.length > 0 && results.length < limit) {
          const nextFrontier: Array<{ nodeId: string; currentDepth: number }> = [];

          for (const { nodeId, currentDepth } of frontier) {
            if (currentDepth >= depth) continue;

            const outgoingEdges = ctx.store.getOutgoingEdges(nodeId, ['calls']);

            for (const edge of outgoingEdges) {
              if (visited.has(edge.targetId)) continue;
              visited.add(edge.targetId);

              const calleeNode = ctx.store.getNodeById(edge.targetId);
              if (!calleeNode) continue;

              const calleeRepo = ctx.store.getRepo(calleeNode.repoId);

              results.push({
                name: calleeNode.name,
                qualified_name: calleeNode.qualifiedName,
                kind: calleeNode.kind,
                file: calleeNode.filePath,
                line: calleeNode.startLine,
                repo: calleeNode.repoId,
                layer: calleeRepo?.layer ?? null,
                call_site_file: edge.filePath,
                call_site_line: edge.line,
                confidence: edge.confidence,
                depth: currentDepth + 1,
              });

              if (results.length >= limit) break;

              if (currentDepth + 1 < depth) {
                nextFrontier.push({ nodeId: calleeNode.id, currentDepth: currentDepth + 1 });
              }
            }
          }

          frontier = nextFrontier;
        }

        if (results.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No callees found for "${target.qualifiedName || target.name}" within depth ${depth}.`,
            }],
          };
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              target: target.qualifiedName || target.name,
              total_callees: results.length,
              depth_searched: depth,
              callees: results,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error finding callees: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
