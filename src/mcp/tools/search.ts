import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_search — Quick symbol search across all indexed repositories.
 */
export function registerSearchTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_search',
    'Search for symbols by name across all indexed repositories',
    {
      query: z.string().describe('Symbol name or pattern to search'),
      kind: z.enum([
        'function', 'method', 'class', 'struct', 'interface',
        'type', 'variable', 'namespace', 'enum', 'macro',
      ]).optional().describe('Filter by symbol kind'),
      limit: z.number().optional().default(10).describe('Maximum results'),
      repo: z.string().optional().describe('Filter to specific repo id'),
    },
    async ({ query, kind, limit, repo }) => {
      try {
        const results = ctx.store.searchNodes(query, kind, limit, repo);

        if (results.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No symbols found matching "${query}"${kind ? ` of kind "${kind}"` : ''}${repo ? ` in repo "${repo}"` : ''}.`,
            }],
          };
        }

        const formatted = results.map((r) => {
          const repoRecord = ctx.store.getRepo(r.repoId);
          return {
            name: r.name,
            kind: r.kind,
            qualified_name: r.qualifiedName,
            file: r.filePath,
            line: r.startLine,
            repo: r.repoId,
            layer: repoRecord?.layer ?? null,
            signature: r.signature,
          };
        });

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(formatted, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Search error: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
