import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_node — Get detailed symbol info.
 */
export function registerNodeTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_node',
    'Get detailed information about a specific symbol including signature, docstring, visibility, and relationship counts',
    {
      symbol: z.string().optional().describe('Symbol name (qualified or simple)'),
      file: z.string().optional().describe('File path to disambiguate'),
      line: z.number().optional().describe('Line number to disambiguate'),
      includeCode: z.boolean().optional().default(false).describe('Include source code excerpt'),
    },
    async ({ symbol, file, line, includeCode }) => {
      try {
        if (!symbol && !file) {
          return {
            content: [{ type: 'text' as const, text: 'Error: provide either "symbol" or "file" (with optional "line") to look up a node.' }],
            isError: true,
          };
        }

        let node;
        if (symbol) {
          node = ctx.store.resolveSymbol(symbol, file, line);
        } else if (file) {
          // Find the node at the given file/line
          const nodesInFile = ctx.store.getNodesByFile(file);
          if (line != null) {
            node = nodesInFile.find(
              (n) => n.startLine != null && n.endLine != null && line >= n.startLine && line <= n.endLine,
            ) ?? nodesInFile.find((n) => n.startLine === line) ?? null;
          } else {
            node = nodesInFile[0] ?? null;
          }
        }

        if (!node) {
          return {
            content: [{
              type: 'text' as const,
              text: `Symbol not found: ${symbol ?? file}${line ? `:${line}` : ''}. Use mindgraph_search to find available symbols.`,
            }],
          };
        }

        const incoming = ctx.store.getIncomingEdges(node.id);
        const outgoing = ctx.store.getOutgoingEdges(node.id);
        const repoRecord = ctx.store.getRepo(node.repoId);

        const details: Record<string, unknown> = {
          id: node.id,
          name: node.name,
          qualified_name: node.qualifiedName,
          kind: node.kind,
          file: node.filePath,
          start_line: node.startLine,
          end_line: node.endLine,
          language: node.language,
          repo: node.repoId,
          layer: repoRecord?.layer ?? null,
          sub_layer: node.subLayer,
          signature: node.signature,
          docstring: node.docstring,
          visibility: node.visibility,
          return_type: node.returnType,
          template_params: node.templateParams,
          is_exported: node.isExported,
          is_virtual: node.isVirtual,
          is_abstract: node.isAbstract,
          is_static: node.isStatic,
          is_const: node.isConst,
          parent_id: node.parentId,
          callers_count: incoming.filter((e) => e.kind === 'calls').length,
          callees_count: outgoing.filter((e) => e.kind === 'calls').length,
          total_incoming_edges: incoming.length,
          total_outgoing_edges: outgoing.length,
        };

        // Optionally include source code
        if (includeCode && node.startLine != null && node.endLine != null) {
          try {
            const fs = await import('node:fs');
            const path = await import('node:path');
            const repoPath = repoRecord?.path ?? '';
            const fullPath = path.isAbsolute(node.filePath)
              ? node.filePath
              : path.join(repoPath, node.filePath);

            if (fs.existsSync(fullPath)) {
              const content = fs.readFileSync(fullPath, 'utf-8');
              const lines = content.split('\n');
              const start = Math.max(0, node.startLine - 1);
              const end = Math.min(lines.length, node.endLine);
              details.source_code = lines.slice(start, end).join('\n');
            }
          } catch {
            details.source_code = '(unable to read source file)';
          }
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(details, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error looking up node: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
