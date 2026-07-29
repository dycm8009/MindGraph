import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext, NodeRecord } from '../server.js';

interface ImpactEntry {
  name: string;
  qualified_name: string | null;
  kind: string;
  file: string;
  line: number | null;
  repo: string;
  layer: string | null;
  depth: number;
  confidence: string;
  edge_kind: string;
  is_cross_repo: boolean;
}

/**
 * mindgraph_impact — Blast radius analysis.
 * BFS from the target symbol following reverse edges (who depends on me),
 * grouped by depth level. Includes cross-repo impacts and confidence scores.
 */
export function registerImpactTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_impact',
    'Blast radius analysis: find all symbols affected by a change to the given symbol, grouped by propagation depth',
    {
      symbol: z.string().describe('Symbol to analyze impact for'),
      depth: z.number().optional().default(2).describe('Propagation depth'),
      file: z.string().optional().describe('Disambiguate by file path'),
      includeCrossRepo: z.boolean().optional().default(true).describe('Include cross-repo impacts'),
    },
    async ({ symbol, depth, file, includeCrossRepo }) => {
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

        // BFS following reverse edges (incoming edges = things that depend on this node)
        const impactEntries: ImpactEntry[] = [];
        const visited = new Set<string>([target.id]);
        let frontier: Array<{ nodeId: string; currentDepth: number }> = [
          { nodeId: target.id, currentDepth: 0 },
        ];

        // Edge kinds that represent dependency (reverse traversal)
        const dependencyKinds = ['calls', 'imports', 'includes', 'extends', 'implements', 'instantiates', 'uses', 'overrides'];

        while (frontier.length > 0) {
          const nextFrontier: Array<{ nodeId: string; currentDepth: number }> = [];

          for (const { nodeId, currentDepth } of frontier) {
            if (currentDepth >= depth) continue;

            const incomingEdges = ctx.store.getIncomingEdges(nodeId, dependencyKinds);

            for (const edge of incomingEdges) {
              if (visited.has(edge.sourceId)) continue;
              visited.add(edge.sourceId);

              const sourceNode = ctx.store.getNodeById(edge.sourceId);
              if (!sourceNode) continue;

              const isCrossRepo = sourceNode.repoId !== target.repoId;

              // Skip cross-repo if not requested
              if (isCrossRepo && !includeCrossRepo) continue;

              const sourceRepo = ctx.store.getRepo(sourceNode.repoId);

              // Confidence degrades with depth
              const baseConfidence = edge.confidence;
              const effectiveConfidence = currentDepth + 1 > 1 && baseConfidence === 'EXTRACTED'
                ? 'INFERRED'
                : baseConfidence;

              impactEntries.push({
                name: sourceNode.name,
                qualified_name: sourceNode.qualifiedName,
                kind: sourceNode.kind,
                file: sourceNode.filePath,
                line: sourceNode.startLine,
                repo: sourceNode.repoId,
                layer: sourceRepo?.layer ?? null,
                depth: currentDepth + 1,
                confidence: effectiveConfidence,
                edge_kind: edge.kind,
                is_cross_repo: isCrossRepo,
              });

              if (currentDepth + 1 < depth) {
                nextFrontier.push({ nodeId: sourceNode.id, currentDepth: currentDepth + 1 });
              }
            }
          }

          frontier = nextFrontier;
        }

        // Group by depth level
        const byDepth: Record<number, ImpactEntry[]> = {};
        for (const entry of impactEntries) {
          if (!byDepth[entry.depth]) byDepth[entry.depth] = [];
          byDepth[entry.depth].push(entry);
        }

        // Collect affected repos/layers
        const affectedRepos = new Set(impactEntries.map((e) => e.repo));
        const affectedLayers = new Set(
          impactEntries.map((e) => e.layer).filter((l): l is string => l != null),
        );
        const crossRepoCount = impactEntries.filter((e) => e.is_cross_repo).length;

        const result = {
          target: target.qualifiedName || target.name,
          target_repo: target.repoId,
          total_affected: impactEntries.length,
          max_depth: depth,
          cross_repo_impacts: crossRepoCount,
          affected_repos: [...affectedRepos],
          affected_layers: [...affectedLayers],
          impact_by_depth: Object.fromEntries(
            Object.entries(byDepth).map(([d, entries]) => [
              `depth_${d}`,
              {
                count: entries.length,
                symbols: entries,
              },
            ]),
          ),
        };

        if (impactEntries.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No downstream impact found for "${target.qualifiedName || target.name}" within depth ${depth}. This symbol may be a leaf node or only called dynamically.`,
            }],
          };
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(result, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error computing impact: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
