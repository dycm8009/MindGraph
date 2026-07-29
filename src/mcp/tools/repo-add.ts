import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_repo_add — Add a repository to a group.
 * Performs initial indexing and returns stats.
 */
export function registerRepoAddTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_repo_add',
    'Add a repository to a group and perform initial indexing',
    {
      group: z.string().describe('Group name'),
      path: z.string().describe('Absolute path to the repository'),
      layer: z.string().optional().describe('Layer tag (e.g. ui, business, engine, sdk)'),
      id: z.string().optional().describe('Repo identifier (auto-generated if omitted)'),
    },
    async ({ group, path, layer, id }) => {
      try {
        // Validate path exists
        const fs = await import('node:fs');
        if (!fs.existsSync(path)) {
          return {
            content: [{ type: 'text' as const, text: `Path does not exist: ${path}` }],
            isError: true,
          };
        }

        const result = await ctx.groupManager.addRepo(group, path, layer, id);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'added',
              group,
              repo_id: result.repoId,
              path,
              layer: layer ?? null,
              initial_index: {
                files: result.fileCount,
                nodes: result.nodeCount,
                edges: result.edgeCount,
              },
              next_steps: 'Run mindgraph_group_sync to resolve cross-repo edges if other repos are in this group.',
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error adding repo to group "${group}": ${message}` }],
          isError: true,
        };
      }
    },
  );
}
