import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext, NodeRecord, EdgeRecord } from '../server.js';

interface CallerResult {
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
 * mindgraph_callers — Who calls this symbol?
 * Supports multi-depth traversal of the call chain.
 */
export function registerCallersTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_callers',
    'Find all symbols that call the given symbol, with call sites and optional multi-depth traversal',
    {
      symbol: z.string().describe('Target symbol name'),
      file: z.string().optional().describe('Disambiguate by file path'),
      limit: z.number().optional().default(20).describe('Maximum results'),
      depth: z.number().optional().default(1).describe('Call chain depth (1 = direct callers only)'),
      repo: z.string().optional().describe('Filter to specific repo'),
    },
    async ({ symbol, file, limit, depth, repo }) => {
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

        const results: CallerResult[] = [];
        const visited = new Set<string>();
        // BFS with depth tracking
        let frontier: Array<{ nodeId: string; currentDepth: number }> = [
          { nodeId: target.id, currentDepth: 0 },
        ];

        while (frontier.length > 0 && results.length < limit) {
          const nextFrontier: Array<{ nodeId: string; currentDepth: number }> = [];

          for (const { nodeId, currentDepth } of frontier) {
            if (currentDepth >= depth) continue;

            const incomingEdges = ctx.store.getIncomingEdges(nodeId, ['calls']);

            for (const edge of incomingEdges) {
              if (visited.has(edge.sourceId)) continue;
              visited.add(edge.sourceId);

              const callerNode = ctx.store.getNodeById(edge.sourceId);
              if (!callerNode) continue;

              // Apply repo filter
              if (repo && callerNode.repoId !== repo) continue;

              const callerRepo = ctx.store.getRepo(callerNode.repoId);

              results.push({
                name: callerNode.name,
                qualified_name: callerNode.qualifiedName,
                kind: callerNode.kind,
                file: callerNode.filePath,
                line: callerNode.startLine,
                repo: callerNode.repoId,
                layer: callerRepo?.layer ?? null,
                call_site_file: edge.filePath,
                call_site_line: edge.line,
                confidence: edge.confidence,
                depth: currentDepth + 1,
              });

              if (results.length >= limit) break;

              // Add to next frontier for deeper traversal
              if (currentDepth + 1 < depth) {
                nextFrontier.push({ nodeId: callerNode.id, currentDepth: currentDepth + 1 });
              }
            }
          }

          frontier = nextFrontier;
        }

        if (results.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No callers found for "${target.qualifiedName || target.name}" within depth ${depth}.`,
            }],
          };
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              target: target.qualifiedName || target.name,
              total_callers: results.length,
              depth_searched: depth,
              callers: results,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error finding callers: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
