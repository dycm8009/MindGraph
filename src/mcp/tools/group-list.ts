import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_group_list — List configured repo groups.
 * Returns groups with repos, layers, and index status.
 */
export function registerGroupListTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_group_list',
    'List all configured repository groups with their repos, layers, and index status',
    {},
    async () => {
      try {
        const groups = ctx.groupManager.listGroups();

        if (groups.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: 'No repo groups configured. Use mindgraph_repo_add to add a repository to a group.',
            }],
          };
        }

        const formatted = groups.map((g) => ({
          name: g.name,
          repo_count: g.repos.length,
          repos: g.repos.map((r) => ({
            id: r.id,
            path: r.path,
            layer: r.layer ?? null,
            indexed: r.indexed,
            file_count: r.fileCount,
          })),
          cross_repo_links: g.crossRepoIncludes,
        }));

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              total_groups: formatted.length,
              groups: formatted,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error listing groups: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
