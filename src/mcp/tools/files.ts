import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_files — Indexed file tree.
 * Returns file listing with language, symbol counts, and layer annotations.
 */
export function registerFilesTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_files',
    'List indexed files with language, symbol counts, and layer annotations. Supports tree/flat/grouped formats.',
    {
      path: z.string().optional().default('/').describe('Subtree root path prefix'),
      pattern: z.string().optional().default('*').describe('Glob filter pattern'),
      format: z.enum(['tree', 'flat', 'grouped']).optional().default('tree').describe('Output format'),
      repo: z.string().optional().describe('Filter to specific repo'),
    },
    async ({ path, pattern, format, repo }) => {
      try {
        const files = ctx.store.getFiles({ path, pattern, repo });

        if (files.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No indexed files found${path !== '/' ? ` under "${path}"` : ''}${repo ? ` in repo "${repo}"` : ''}.`,
            }],
          };
        }

        let output: string;

        switch (format) {
          case 'flat':
            output = formatFlat(files, ctx);
            break;
          case 'grouped':
            output = formatGrouped(files, ctx);
            break;
          case 'tree':
          default:
            output = formatTree(files, ctx);
            break;
        }

        return {
          content: [{ type: 'text' as const, text: output }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error listing files: ${message}` }],
          isError: true,
        };
      }
    },
  );
}

interface FileEntry {
  path: string;
  repoId: string;
  language: string | null;
  nodeCount: number;
  size: number | null;
}

function formatFlat(files: FileEntry[], ctx: MindGraphContext): string {
  const lines = files.map((f) => {
    const repoRecord = ctx.store.getRepo(f.repoId);
    const layer = repoRecord?.layer ? ` [${repoRecord.layer}]` : '';
    return `${f.path} (${f.language ?? 'unknown'}, ${f.nodeCount} symbols${layer})`;
  });
  return `Indexed files (${files.length}):\n${lines.join('\n')}`;
}

function formatGrouped(files: FileEntry[], ctx: MindGraphContext): string {
  const byRepo: Record<string, FileEntry[]> = {};
  for (const f of files) {
    if (!byRepo[f.repoId]) byRepo[f.repoId] = [];
    byRepo[f.repoId].push(f);
  }

  const sections: string[] = [];
  for (const [repoId, repoFiles] of Object.entries(byRepo)) {
    const repoRecord = ctx.store.getRepo(repoId);
    const layer = repoRecord?.layer ? ` (layer: ${repoRecord.layer})` : '';
    sections.push(`## ${repoId}${layer} — ${repoFiles.length} files`);
    for (const f of repoFiles) {
      sections.push(`  ${f.path} [${f.language ?? '?'}, ${f.nodeCount} symbols]`);
    }
    sections.push('');
  }

  return sections.join('\n');
}

function formatTree(files: FileEntry[], ctx: MindGraphContext): string {
  // Build a tree structure from file paths
  interface TreeNode {
    children: Map<string, TreeNode>;
    file?: FileEntry;
  }

  const root: TreeNode = { children: new Map() };

  for (const f of files) {
    const parts = f.path.split('/').filter((p) => p.length > 0);
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!current.children.has(part)) {
        current.children.set(part, { children: new Map() });
      }
      current = current.children.get(part)!;
    }
    current.file = f;
  }

  const lines: string[] = [];

  function render(node: TreeNode, prefix: string, isLast: boolean): void {
    const entries = [...node.children.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (let i = 0; i < entries.length; i++) {
      const [name, child] = entries[i];
      const last = i === entries.length - 1;
      const connector = last ? '└── ' : '├── ';
      const childPrefix = last ? '    ' : '│   ';

      if (child.file) {
        const lang = child.file.language ?? '?';
        lines.push(`${prefix}${connector}${name} [${lang}, ${child.file.nodeCount} sym]`);
      } else {
        lines.push(`${prefix}${connector}${name}/`);
      }

      if (child.children.size > 0) {
        render(child, prefix + childPrefix, last);
      }
    }
  }

  lines.push(`. (${files.length} files)`);
  render(root, '', true);

  return lines.join('\n');
}
