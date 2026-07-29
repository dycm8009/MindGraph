import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_group_sync — Rebuild cross-repo links for a group.
 * Supports full re-index vs incremental sync.
 */
export function registerGroupSyncTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_group_sync',
    'Rebuild cross-repo links for a group (incremental by default, or full re-index)',
    {
      group: z.string().describe('Group name to sync'),
      full: z.boolean().optional().default(false).describe('Full re-index (true) vs incremental (false)'),
    },
    async ({ group, full }) => {
      try {
        // Verify group exists
        const groups = ctx.groupManager.listGroups();
        const target = groups.find((g) => g.name === group);
        if (!target) {
          const available = groups.map((g) => g.name).join(', ');
          return {
            content: [{
              type: 'text' as const,
              text: `Group "${group}" not found.${available ? ` Available groups: ${available}` : ' No groups configured.'}`,
            }],
          };
        }

        const report = await ctx.groupManager.syncGroup(group, full);

        const result = {
          group,
          mode: full ? 'full' : 'incremental',
          repos_processed: report.reposProcessed,
          edges_created: report.edgesCreated,
          edges_removed: report.edgesRemoved,
          duration_ms: report.durationMs,
          errors: report.errors,
          status: report.errors.length > 0 ? 'completed_with_errors' : 'success',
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
          content: [{ type: 'text' as const, text: `Error syncing group "${group}": ${message}` }],
          isError: true,
        };
      }
    },
  );
}
