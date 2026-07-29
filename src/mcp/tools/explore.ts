import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext, NodeRecord, EdgeRecord } from '../server.js';

/**
 * mindgraph_explore — Primary semantic exploration tool.
 * Parses the query into symbol terms, finds matching nodes via FTS,
 * expands to callers/callees/related types, and formats as structured markdown.
 */
export function registerExploreTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_explore',
    'Primary semantic exploration: search symbols, expand relationships, and return structured markdown with code context',
    {
      query: z.string().describe('Natural language or symbol query'),
      maxFiles: z.number().optional().default(12).describe('Max files in response'),
      repo: z.string().optional().describe('Filter to specific repo'),
      layer: z.string().optional().describe('Filter to specific layer'),
    },
    async ({ query, maxFiles, repo, layer }) => {
      try {
        // Parse query into symbol terms (split on whitespace, camelCase boundaries)
        const terms = extractTerms(query);

        // Search for matching nodes
        let nodes: NodeRecord[] = [];
        for (const term of terms) {
          const results = ctx.store.searchNodes(term, undefined, 20, repo);
          nodes.push(...results);
        }

        // Deduplicate by id
        const seen = new Set<string>();
        nodes = nodes.filter((n) => {
          if (seen.has(n.id)) return false;
          seen.add(n.id);
          return true;
        });

        // Filter by layer if specified
        if (layer) {
          const repos = ctx.store.getAllRepos();
          const layerRepos = new Set(
            repos.filter((r) => r.layer === layer).map((r) => r.id),
          );
          nodes = nodes.filter((n) => layerRepos.has(n.repoId));
        }

        if (nodes.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No symbols found matching "${query}". Try a more specific symbol name or check that the repository is indexed (mindgraph_status).`,
            }],
          };
        }

        // Limit to top results
        const topNodes = nodes.slice(0, maxFiles);

        // Build structured markdown response
        const sections: string[] = [];
        sections.push(`# Exploration: "${query}"\n`);
        sections.push(`Found ${nodes.length} matching symbol(s). Showing top ${topNodes.length}.\n`);

        const filesSeen = new Set<string>();

        for (const node of topNodes) {
          const repoRecord = ctx.store.getRepo(node.repoId);
          const header = `## ${node.qualifiedName || node.name} (${node.kind})`;
          const meta: string[] = [];
          meta.push(`- **File**: ${node.filePath}:${node.startLine ?? '?'}`);
          meta.push(`- **Repo**: ${node.repoId}${repoRecord?.layer ? ` (layer: ${repoRecord.layer})` : ''}`);
          if (node.signature) meta.push(`- **Signature**: \`${node.signature}\``);
          if (node.visibility) meta.push(`- **Visibility**: ${node.visibility}`);
          if (node.docstring) meta.push(`- **Doc**: ${node.docstring.slice(0, 200)}`);

          // Expand relationships
          const incoming = ctx.store.getIncomingEdges(node.id);
          const outgoing = ctx.store.getOutgoingEdges(node.id);

          const callers = incoming.filter((e) => e.kind === 'calls');
          const callees = outgoing.filter((e) => e.kind === 'calls');
          const imports = outgoing.filter((e) => e.kind === 'imports' || e.kind === 'includes');
          const extenders = incoming.filter((e) => e.kind === 'extends' || e.kind === 'implements');

          if (callers.length > 0) {
            const callerNames = callers.slice(0, 8).map((e) => {
              const src = ctx.store.getNodeById(e.sourceId);
              return src ? `\`${src.qualifiedName || src.name}\`` : e.sourceId;
            });
            meta.push(`- **Called by** (${callers.length}): ${callerNames.join(', ')}${callers.length > 8 ? ' ...' : ''}`);
          }

          if (callees.length > 0) {
            const calleeNames = callees.slice(0, 8).map((e) => {
              const tgt = ctx.store.getNodeById(e.targetId);
              return tgt ? `\`${tgt.qualifiedName || tgt.name}\`` : e.targetId;
            });
            meta.push(`- **Calls** (${callees.length}): ${calleeNames.join(', ')}${callees.length > 8 ? ' ...' : ''}`);
          }

          if (imports.length > 0) {
            const importNames = imports.slice(0, 5).map((e) => {
              const tgt = ctx.store.getNodeById(e.targetId);
              return tgt ? `\`${tgt.name}\`` : e.targetId;
            });
            meta.push(`- **Imports**: ${importNames.join(', ')}`);
          }

          if (extenders.length > 0) {
            const extNames = extenders.slice(0, 5).map((e) => {
              const src = ctx.store.getNodeById(e.sourceId);
              return src ? `\`${src.qualifiedName || src.name}\`` : e.sourceId;
            });
            meta.push(`- **Extended/Implemented by**: ${extNames.join(', ')}`);
          }

          sections.push(`${header}\n${meta.join('\n')}\n`);
          filesSeen.add(node.filePath);
        }

        // Cross-repo relationships summary
        const crossRepoEdges = new Set<string>();
        for (const node of topNodes) {
          const edges = [...ctx.store.getIncomingEdges(node.id), ...ctx.store.getOutgoingEdges(node.id)];
          for (const edge of edges) {
            if (edge.provenance === 'cross-repo') {
              const other = edge.sourceId === node.id
                ? ctx.store.getNodeById(edge.targetId)
                : ctx.store.getNodeById(edge.sourceId);
              if (other && other.repoId !== node.repoId) {
                crossRepoEdges.add(`${node.repoId} → ${other.repoId} (${edge.kind})`);
              }
            }
          }
        }

        if (crossRepoEdges.size > 0) {
          sections.push(`## Cross-Repo Relationships\n`);
          for (const rel of crossRepoEdges) {
            sections.push(`- ${rel}`);
          }
          sections.push('');
        }

        // Files summary
        sections.push(`## Files (${filesSeen.size})\n`);
        for (const f of filesSeen) {
          sections.push(`- ${f}`);
        }

        return {
          content: [{ type: 'text' as const, text: sections.join('\n') }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error exploring "${query}": ${message}` }],
          isError: true,
        };
      }
    },
  );
}

/** Extract searchable terms from a natural language query. */
function extractTerms(query: string): string[] {
  // Split on whitespace and common separators
  const raw = query.split(/[\s,;.]+/).filter((t) => t.length > 0);

  const terms: string[] = [];
  for (const token of raw) {
    // Skip common English stop words
    if (/^(the|a|an|is|are|was|were|in|on|at|to|for|of|how|what|where|does|do|can|find|show|get|list)$/i.test(token)) {
      continue;
    }
    terms.push(token);

    // Also split camelCase / PascalCase into sub-terms
    const parts = token.replace(/([a-z])([A-Z])/g, '$1 $2').split(/\s+/);
    if (parts.length > 1) {
      terms.push(...parts.filter((p) => p.length > 2));
    }
  }

  // Deduplicate, preserve order
  return [...new Set(terms)];
}
