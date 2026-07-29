import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { degree, betweenness, pagerank } from 'graphology-metrics/centrality/index.js';
import type { MindGraphContext, NodeRecord } from '../server.js';
import { buildGraphology } from './graph-builder.js';

/**
 * mindgraph_god_nodes — Most-connected core abstractions.
 * Computes degree/betweenness/pagerank centrality and returns top N.
 */
export function registerGodNodesTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_god_nodes',
    'Find the most central "god" symbols (core abstractions) ranked by degree, betweenness, or pagerank centrality',
    {
      topN: z.number().optional().default(10).describe('How many top nodes to return'),
      metric: z.enum(['degree', 'betweenness', 'pagerank']).optional().default('degree').describe('Centrality metric'),
      repo: z.string().optional().describe('Filter to specific repo'),
    },
    async ({ topN, metric, repo }) => {
      try {
        const graph = buildGraphology(ctx, repo, false);

        if (graph.order === 0) {
          return {
            content: [{ type: 'text' as const, text: 'Graph is empty. Index a repository first.' }],
          };
        }

        // Compute centrality scores
        let scores: Record<string, number>;
        switch (metric) {
          case 'betweenness':
            scores = betweenness(graph, { normalized: true });
            break;
          case 'pagerank':
            scores = pagerank(graph);
            break;
          case 'degree':
          default:
            scores = degree(graph);
            break;
        }

        // Rank nodes by score
        const ranked = Object.entries(scores)
          .sort((a, b) => b[1] - a[1])
          .slice(0, topN);

        const godNodes = ranked.map(([nodeId, score], rank) => {
          const record = graph.getNodeAttribute(nodeId, 'record') as NodeRecord;
          const repoRecord = record ? ctx.store.getRepo(record.repoId) : null;

          // Compute in/out degree breakdown for context
          let inDegree = 0;
          let outDegree = 0;
          if (graph.hasNode(nodeId)) {
            inDegree = graph.inDegree(nodeId);
            outDegree = graph.outDegree(nodeId);
          }

          return {
            rank: rank + 1,
            name: record?.name ?? nodeId,
            qualified_name: record?.qualifiedName ?? null,
            kind: record?.kind ?? 'unknown',
            file: record?.filePath ?? null,
            repo: record?.repoId ?? null,
            layer: repoRecord?.layer ?? null,
            score: Number(score.toFixed(6)),
            in_degree: inDegree,
            out_degree: outDegree,
            total_connections: inDegree + outDegree,
            why_central: describeCentrality(metric, inDegree, outDegree),
          };
        });

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              metric,
              top_n: topN,
              total_nodes_analyzed: graph.order,
              god_nodes: godNodes,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error computing god nodes: ${message}` }],
          isError: true,
        };
      }
    },
  );
}

function describeCentrality(metric: string, inDegree: number, outDegree: number): string {
  switch (metric) {
    case 'betweenness':
      return 'Lies on many shortest paths between other symbols — a key connector/broker in the graph.';
    case 'pagerank':
      return 'Referenced by other well-connected symbols — high influence/importance.';
    case 'degree':
    default:
      if (inDegree > outDegree) {
        return `Widely depended upon (${inDegree} incoming vs ${outDegree} outgoing) — a foundational abstraction.`;
      }
      return `Highly connected (${inDegree} incoming, ${outDegree} outgoing) — touches many parts of the system.`;
  }
}
