import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_repo_remove — Remove a repository from a group.
 * Cleans up nodes, edges, and files associated with the repo.
 */
export function registerRepoRemoveTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_repo_remove',
    'Remove a repository from a group and clean up its indexed data',
    {
      group: z.string().describe('Group name'),
      repo: z.string().describe('Repo id to remove'),
    },
    async ({ group, repo }) => {
      try {
        // Verify group exists
        const groups = ctx.groupManager.listGroups();
        const target = groups.find((g) => g.name === group);
        if (!target) {
          return {
            content: [{ type: 'text' as const, text: `Group "${group}" not found.` }],
          };
        }

        // Verify repo is in the group
        const repoEntry = target.repos.find((r) => r.id === repo);
        if (!repoEntry) {
          const available = target.repos.map((r) => r.id).join(', ');
          return {
            content: [{
              type: 'text' as const,
              text: `Repo "${repo}" not found in group "${group}".${available ? ` Repos in group: ${available}` : ''}`,
            }],
          };
        }

        const result = await ctx.groupManager.removeRepo(group, repo);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              status: 'removed',
              group,
              repo_id: repo,
              cleanup: {
                removed_nodes: result.removedNodes,
                removed_edges: result.removedEdges,
                removed_files: result.removedFiles,
              },
              note: 'Cross-repo edges referencing this repo have been removed. Run mindgraph_group_sync to re-validate remaining links.',
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error removing repo "${repo}" from group "${group}": ${message}` }],
          isError: true,
        };
      }
    },
  );
}
