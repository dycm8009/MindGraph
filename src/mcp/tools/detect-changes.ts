import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { MindGraphContext, NodeRecord } from '../server.js';

const execFileAsync = promisify(execFile);

interface AffectedSymbol {
  name: string;
  qualified_name: string | null;
  kind: string;
  file: string;
  line: number | null;
  layer: string | null;
  downstream_count: number;
}

/**
 * mindgraph_detect_changes — Git-diff impact analysis.
 * Runs `git diff --name-only base head` in the repo, maps changed files to symbols,
 * then computes downstream impact for each affected symbol.
 */
export function registerDetectChangesTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_detect_changes',
    'Analyze the impact of git changes: maps changed files to affected symbols and computes downstream impact grouped by layer',
    {
      repo: z.string().describe('Which repo (id) to analyze'),
      base: z.string().optional().default('HEAD~1').describe('Git ref for diff base'),
      head: z.string().optional().default('HEAD').describe('Git ref for diff head'),
    },
    async ({ repo, base, head }) => {
      try {
        const repoRecord = ctx.store.getRepo(repo);
        if (!repoRecord) {
          return {
            content: [{ type: 'text' as const, text: `Repository "${repo}" not found. Use mindgraph_group_list to see available repos.` }],
          };
        }

        // Run git diff to get changed files
        let changedFiles: string[];
        try {
          const { stdout } = await execFileAsync(
            'git',
            ['diff', '--name-only', base, head],
            { cwd: repoRecord.path, maxBuffer: 10 * 1024 * 1024 },
          );
          changedFiles = stdout.split('\n').filter((f) => f.trim().length > 0);
        } catch (gitErr: unknown) {
          const msg = gitErr instanceof Error ? gitErr.message : String(gitErr);
          return {
            content: [{
              type: 'text' as const,
              text: `Git diff failed in ${repoRecord.path}: ${msg}. Ensure the repo is a valid git repository and refs "${base}" and "${head}" exist.`,
            }],
            isError: true,
          };
        }

        if (changedFiles.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No files changed between "${base}" and "${head}" in repo "${repo}".`,
            }],
          };
        }

        // Map changed files to symbols
        const affectedSymbols: AffectedSymbol[] = [];
        const allAffectedNodes: NodeRecord[] = [];

        for (const file of changedFiles) {
          // Try both relative and absolute path matching
          const nodes = ctx.store.getNodesByFile(file, repo);
          for (const node of nodes) {
            allAffectedNodes.push(node);
            const repoRec = ctx.store.getRepo(node.repoId);

            // Compute quick downstream count (depth 1)
            const incoming = ctx.store.getIncomingEdges(node.id, ['calls', 'imports', 'includes', 'extends', 'implements', 'uses']);

            affectedSymbols.push({
              name: node.name,
              qualified_name: node.qualifiedName,
              kind: node.kind,
              file: node.filePath,
              line: node.startLine,
              layer: repoRec?.layer ?? null,
              downstream_count: incoming.length,
            });
          }
        }

        // Group by layer
        const byLayer: Record<string, AffectedSymbol[]> = {};
        for (const sym of affectedSymbols) {
          const layer = sym.layer ?? 'unknown';
          if (!byLayer[layer]) byLayer[layer] = [];
          byLayer[layer].push(sym);
        }

        // Sort each layer's symbols by downstream impact
        for (const syms of Object.values(byLayer)) {
          syms.sort((a, b) => b.downstream_count - a.downstream_count);
        }

        const result = {
          repo,
          base,
          head,
          changed_files: changedFiles.length,
          affected_symbols: affectedSymbols.length,
          files: changedFiles,
          impact_by_layer: Object.fromEntries(
            Object.entries(byLayer).map(([layer, syms]) => [
              layer,
              {
                count: syms.length,
                top_affected: syms.slice(0, 15),
              },
            ]),
          ),
          highest_impact: affectedSymbols
            .sort((a, b) => b.downstream_count - a.downstream_count)
            .slice(0, 10),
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
          content: [{ type: 'text' as const, text: `Error detecting changes: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
