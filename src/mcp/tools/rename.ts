import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

interface FileEdit {
  file: string;
  line: number | null;
  old_text: string;
  new_text: string;
  repo: string;
  source: 'graph' | 'text-search';
}

/**
 * mindgraph_rename — Coordinated multi-file rename (dry-run by default).
 * Finds all references to a symbol via graph edges + text search in files,
 * generates a list of required edits. Cross-repo aware.
 */
export function registerRenameTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_rename',
    'Coordinated multi-file rename: find all references to a symbol and generate the required edits (dry-run by default)',
    {
      symbol: z.string().describe('Symbol to rename'),
      newName: z.string().describe('New name for the symbol'),
      dryRun: z.boolean().optional().default(true).describe('Preview only (true) or apply edits (false)'),
    },
    async ({ symbol, newName, dryRun }) => {
      try {
        const target = ctx.store.resolveSymbol(symbol);
        if (!target) {
          return {
            content: [{ type: 'text' as const, text: `Symbol "${symbol}" not found.` }],
          };
        }

        const oldName = target.name;
        const edits: FileEdit[] = [];
        const seenLocations = new Set<string>();

        const addEdit = (file: string, line: number | null, repo: string, source: 'graph' | 'text-search') => {
          const key = `${file}:${line ?? '?'}`;
          if (seenLocations.has(key)) return;
          seenLocations.add(key);
          edits.push({
            file,
            line,
            old_text: oldName,
            new_text: newName,
            repo,
            source,
          });
        };

        // 1. The definition site itself
        addEdit(target.filePath, target.startLine, target.repoId, 'graph');

        // 2. All edges referencing this symbol (call sites, imports, etc.)
        const incoming = ctx.store.getIncomingEdges(target.id);
        for (const edge of incoming) {
          if (edge.filePath) {
            const edgeSourceNode = ctx.store.getNodeById(edge.sourceId);
            addEdit(edge.filePath, edge.line, edgeSourceNode?.repoId ?? target.repoId, 'graph');
          }
        }

        // 3. Outgoing edges where this symbol's file is referenced
        const outgoing = ctx.store.getOutgoingEdges(target.id);
        for (const edge of outgoing) {
          if (edge.filePath && edge.filePath !== target.filePath) {
            addEdit(edge.filePath, edge.line, target.repoId, 'graph');
          }
        }

        // 4. Text search across all indexed files for the symbol name
        const textMatches = ctx.store.searchTextInFiles(oldName);
        for (const match of textMatches) {
          addEdit(match.filePath, match.line, match.repoId, 'text-search');
        }

        // Sort edits by file then line
        edits.sort((a, b) => {
          const fileCmp = a.file.localeCompare(b.file);
          if (fileCmp !== 0) return fileCmp;
          return (a.line ?? 0) - (b.line ?? 0);
        });

        // Group by repo for cross-repo visibility
        const byRepo: Record<string, number> = {};
        for (const edit of edits) {
          byRepo[edit.repo] = (byRepo[edit.repo] ?? 0) + 1;
        }

        if (dryRun) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                mode: 'dry-run',
                symbol: target.qualifiedName || oldName,
                new_name: newName,
                total_edits: edits.length,
                affected_repos: byRepo,
                edits,
                note: 'Set dryRun=false to apply these edits. Edits are not applied in dry-run mode.',
              }, null, 2),
            }],
          };
        }

        // Apply edits (non-dry-run mode)
        const fs = await import('node:fs');
        const path = await import('node:path');
        let appliedCount = 0;
        const errors: string[] = [];

        // Group edits by file to apply in one pass per file
        const byFile: Record<string, FileEdit[]> = {};
        for (const edit of edits) {
          if (!byFile[edit.file]) byFile[edit.file] = [];
          byFile[edit.file].push(edit);
        }

        for (const [filePath, fileEdits] of Object.entries(byFile)) {
          try {
            // Resolve full path via repo
            const repoId = fileEdits[0].repo;
            const repoRecord = ctx.store.getRepo(repoId);
            const fullPath = path.isAbsolute(filePath)
              ? filePath
              : path.join(repoRecord?.path ?? '', filePath);

            if (!fs.existsSync(fullPath)) {
              errors.push(`File not found: ${fullPath}`);
              continue;
            }

            let content = fs.readFileSync(fullPath, 'utf-8');
            const lines = content.split('\n');

            // Apply line-specific edits (process from bottom to top to preserve line numbers)
            const sortedEdits = [...fileEdits]
              .filter((e) => e.line != null)
              .sort((a, b) => (b.line ?? 0) - (a.line ?? 0));

            for (const edit of sortedEdits) {
              const lineIdx = (edit.line ?? 1) - 1;
              if (lineIdx >= 0 && lineIdx < lines.length) {
                lines[lineIdx] = lines[lineIdx].replace(oldName, newName);
                appliedCount++;
              }
            }

            fs.writeFileSync(fullPath, lines.join('\n'), 'utf-8');
          } catch (fileErr: unknown) {
            const msg = fileErr instanceof Error ? fileErr.message : String(fileErr);
            errors.push(`Error editing ${filePath}: ${msg}`);
          }
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              mode: 'applied',
              symbol: target.qualifiedName || oldName,
              new_name: newName,
              edits_applied: appliedCount,
              errors,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error during rename: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
