import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import louvain from 'graphology-communities-louvain';
import type { MindGraphContext, NodeRecord } from '../server.js';
import { buildGraphology } from './graph-builder.js';

interface CommunityMember {
  name: string;
  qualified_name: string | null;
  kind: string;
  file: string;
  repo: string;
}

/**
 * mindgraph_communities — Louvain community detection.
 * Loads the graph into graphology, runs Louvain, returns communities with members,
 * cross-community bridges, and layer distribution.
 */
export function registerCommunitiesTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_communities',
    'Detect communities (clusters of tightly-connected symbols) using Louvain community detection',
    {
      repo: z.string().optional().describe('Filter to specific repo'),
      resolution: z.number().optional().default(1.0).describe('Granularity (higher = more communities)'),
    },
    async ({ repo, resolution }) => {
      try {
        const graph = buildGraphology(ctx, repo, false);

        if (graph.order === 0) {
          return {
            content: [{ type: 'text' as const, text: 'Graph is empty. Index a repository first.' }],
          };
        }

        // Run Louvain community detection
        const communities = louvain(graph, { resolution });

        // Group nodes by community
        const byCommunity: Record<string, string[]> = {};
        for (const [nodeId, communityId] of Object.entries(communities)) {
          const key = String(communityId);
          if (!byCommunity[key]) byCommunity[key] = [];
          byCommunity[key].push(nodeId);
        }

        // Build community reports, sorted by size descending
        const communityEntries = Object.entries(byCommunity)
          .sort((a, b) => b[1].length - a[1].length);

        const communityReports: Array<{
          id: number;
          size: number;
          layer_distribution: Record<string, number>;
          members: CommunityMember[];
        }> = [];

        const nodeCommunity = new Map<string, number>();

        let idx = 0;
        for (const [, memberIds] of communityEntries) {
          const layerDist: Record<string, number> = {};
          const members: CommunityMember[] = [];

          for (const memberId of memberIds) {
            nodeCommunity.set(memberId, idx);
            const record = graph.getNodeAttribute(memberId, 'record') as NodeRecord;
            if (!record) continue;

            const repoRecord = ctx.store.getRepo(record.repoId);
            const layer = repoRecord?.layer ?? 'unknown';
            layerDist[layer] = (layerDist[layer] ?? 0) + 1;

            members.push({
              name: record.name,
              qualified_name: record.qualifiedName,
              kind: record.kind,
              file: record.filePath,
              repo: record.repoId,
            });
          }

          communityReports.push({
            id: idx,
            size: memberIds.length,
            layer_distribution: layerDist,
            // Show top members by limiting for readability
            members: members.slice(0, 25),
          });
          idx++;
        }

        // Find cross-community bridges: edges connecting different communities
        const bridges: Array<{ from: string; to: string; kind: string }> = [];
        const bridgeCount: Record<string, number> = {};
        graph.forEachEdge((edge, attrs, source, target) => {
          const sc = nodeCommunity.get(source);
          const tc = nodeCommunity.get(target);
          if (sc != null && tc != null && sc !== tc) {
            const key = `${Math.min(sc, tc)}-${Math.max(sc, tc)}`;
            bridgeCount[key] = (bridgeCount[key] ?? 0) + 1;
          }
        });

        const topBridges = Object.entries(bridgeCount)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([key, count]) => {
            const [a, b] = key.split('-');
            return { communities: `C${a} <-> C${b}`, edge_count: count };
          });

        const result = {
          total_communities: communityReports.length,
          resolution,
          total_nodes: graph.order,
          communities: communityReports,
          cross_community_bridges: topBridges,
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
          content: [{ type: 'text' as const, text: `Error detecting communities: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
