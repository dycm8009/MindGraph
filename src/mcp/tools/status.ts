import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_status — Index health check.
 * Returns per-repo and aggregate stats.
 */
export function registerStatusTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_status',
    'Index health check: per-repo and aggregate statistics including files, nodes, edges, unresolved refs, and last sync time',
    {
      repo: z.string().optional().describe('Filter to specific repo'),
    },
    async ({ repo }) => {
      try {
        const statuses = ctx.store.getStatus(repo);

        if (statuses.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: repo
                ? `Repository "${repo}" not found. Use mindgraph_group_list to see available repos.`
                : 'No repositories indexed. Use mindgraph_repo_add to index a repository.',
            }],
          };
        }

        const repoReports = statuses.map((s) => ({
          repo_id: s.repo.id,
          name: s.repo.name,
          path: s.repo.path,
          layer: s.repo.layer,
          group: s.repo.groupId,
          indexed_at: s.repo.indexedAt,
          files: s.fileCount,
          nodes: s.nodeCount,
          edges: s.edgeCount,
          unresolved_refs: s.unresolvedCount,
        }));

        const aggregate = {
          total_repos: statuses.length,
          total_files: statuses.reduce((sum, s) => sum + s.fileCount, 0),
          total_nodes: statuses.reduce((sum, s) => sum + s.nodeCount, 0),
          total_edges: statuses.reduce((sum, s) => sum + s.edgeCount, 0),
          total_unresolved: statuses.reduce((sum, s) => sum + s.unresolvedCount, 0),
        };

        const result = {
          status: 'healthy',
          repos: repoReports,
          aggregate,
        };

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(result, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error getting status: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
