import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_graph_stats — Global graph statistics.
 * Node/edge counts by kind, confidence breakdown, layer distribution, cross-repo edges.
 */
export function registerGraphStatsTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_graph_stats',
    'Global graph statistics: node/edge counts by kind, confidence breakdown, layer distribution, and cross-repo edge count',
    {
      repo: z.string().optional().describe('Filter to specific repo'),
    },
    async ({ repo }) => {
      try {
        const stats = ctx.store.getGraphStats(repo);

        if (stats.totalNodes === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: repo
                ? `No data for repo "${repo}". It may not be indexed yet.`
                : 'Graph is empty. Index a repository first.',
            }],
          };
        }

        // Compute community count if available
        let communityCount: number | null = null;
        try {
          const rows = ctx.store.rawQuery(
            'SELECT COUNT(DISTINCT id) AS cnt FROM communities',
          );
          communityCount = (rows[0]?.cnt as number) ?? 0;
        } catch {
          communityCount = null;
        }

        const result = {
          repo_filter: repo ?? 'all',
          repo_count: stats.repoCount,
          total_nodes: stats.totalNodes,
          total_edges: stats.totalEdges,
          nodes_by_kind: stats.nodesByKind,
          edges_by_kind: stats.edgesByKind,
          confidence_breakdown: stats.confidenceBreakdown,
          layer_distribution: stats.layerDistribution,
          cross_repo_edge_count: stats.crossRepoEdgeCount,
          community_count: communityCount,
          avg_edges_per_node: stats.totalNodes > 0
            ? Number((stats.totalEdges / stats.totalNodes).toFixed(2))
            : 0,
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
          content: [{ type: 'text' as const, text: `Error computing graph stats: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
