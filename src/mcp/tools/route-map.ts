import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext, NodeRecord } from '../server.js';

interface RouteEntry {
  route: string;
  method: string | null;
  handler: string;
  handler_qualified_name: string | null;
  file: string;
  line: number | null;
  repo: string;
  layer: string | null;
  framework: string;
}

// Patterns for detecting route registrations across languages/frameworks
const ROUTE_PATTERNS: Array<{ framework: string; regex: RegExp; routeGroup: number; handlerGroup: number; methodGroup?: number }> = [
  // Express.js / Koa / Fastify (JS/TS)
  { framework: 'express', regex: /(?:app|router)\s*\.\s*(get|post|put|delete|patch|all|use)\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*(\w+)/g, routeGroup: 2, handlerGroup: 3, methodGroup: 1 },
  // Flask (Python)
  { framework: 'flask', regex: /@app\s*\.\s*route\s*\(\s*['"]([^'"]+)['"]\s*(?:,\s*methods\s*=\s*\[([^\]]+)\])?\s*\)\s*\ndef\s+(\w+)/g, routeGroup: 1, handlerGroup: 3 },
  // Django (Python)
  { framework: 'django', regex: /path\s*\(\s*['"]([^'"]*)['"]\s*,\s*(\w+)/g, routeGroup: 1, handlerGroup: 2 },
  // Spring (Java)
  { framework: 'spring', regex: /@(Get|Post|Put|Delete|Patch|Request)Mapping\s*\(\s*(?:value\s*=\s*)?["']([^"']+)["']/g, routeGroup: 2, handlerGroup: 0, methodGroup: 1 },
  // Gin / Echo (Go)
  { framework: 'gin', regex: /(?:r|router|group|e)\s*\.\s*(GET|POST|PUT|DELETE|PATCH|Handle)\s*\(\s*["']([^"']+)["']\s*,\s*(\w+)/g, routeGroup: 2, handlerGroup: 3, methodGroup: 1 },
  // Actix / Rocket (Rust)
  { framework: 'actix', regex: /#\[(get|post|put|delete|patch)\s*\(\s*"([^"]+)"\s*\)\]/g, routeGroup: 2, handlerGroup: 0, methodGroup: 1 },
  // C++ common patterns: registered commands, message handlers
  { framework: 'cpp-command', regex: /(?:REGISTER_COMMAND|RegisterCommand|ADD_COMMAND|addCommand)\s*\(\s*["']([^"']+)["']\s*,\s*(?:&?\w+(?:::\w+)*)/g, routeGroup: 1, handlerGroup: 0 },
  { framework: 'cpp-handler', regex: /(?:ON_MESSAGE|RegisterHandler|registerHandler|BindHandler)\s*\(\s*["']?(\w+)["']?\s*,\s*(?:&?\w+(?:::\w+)*)/g, routeGroup: 1, handlerGroup: 0 },
  // C++ route-like: HandleMessage, OnEvent patterns
  { framework: 'cpp-dispatch', regex: /(?:Handle|On|Process)(\w+)\s*\([^)]*\)\s*(?:override)?\s*\{/g, routeGroup: 1, handlerGroup: 0 },
];

/**
 * mindgraph_route_map — API/framework route mapping.
 * Detects route registrations and handler bindings across languages.
 */
export function registerRouteMapTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_route_map',
    'Map API routes and framework command/handler registrations to their handler symbols',
    {
      repo: z.string().optional().describe('Filter to specific repo'),
      pattern: z.string().optional().default('*').describe('Route pattern filter (glob)'),
    },
    async ({ repo, pattern }) => {
      try {
        const routes: RouteEntry[] = [];
        const repos = repo ? [ctx.store.getRepo(repo)].filter(Boolean) : ctx.store.getAllRepos();

        if (repos.length === 0) {
          return {
            content: [{ type: 'text' as const, text: repo ? `Repository "${repo}" not found.` : 'No repositories indexed.' }],
          };
        }

        for (const repoRecord of repos) {
          if (!repoRecord) continue;

          // Get all function/method nodes in this repo
          const allNodes = ctx.store.getAllNodes(repoRecord.id);
          const handlerNodes = allNodes.filter(
            (n) => n.kind === 'function' || n.kind === 'method',
          );

          // Strategy 1: Match known route patterns against signatures and docstrings
          for (const node of handlerNodes) {
            const signature = node.signature ?? '';
            const docstring = node.docstring ?? '';
            const text = `${signature}\n${docstring}`;

            for (const rp of ROUTE_PATTERNS) {
              rp.regex.lastIndex = 0;
              let match: RegExpExecArray | null;
              while ((match = rp.regex.exec(text)) !== null) {
                const route = match[rp.routeGroup] ?? '';
                const method = rp.methodGroup ? (match[rp.methodGroup]?.toUpperCase() ?? null) : null;

                routes.push({
                  route,
                  method,
                  handler: node.name,
                  handler_qualified_name: node.qualifiedName,
                  file: node.filePath,
                  line: node.startLine,
                  repo: node.repoId,
                  layer: repoRecord.layer,
                  framework: rp.framework,
                });
              }
            }
          }

          // Strategy 2: Look for nodes whose names suggest handlers
          const handlerPatterns = /^(handle|on|process|dispatch|route|serve|cmd_|command_)/i;
          for (const node of handlerNodes) {
            if (handlerPatterns.test(node.name)) {
              // Check if already captured
              const alreadyFound = routes.some(
                (r) => r.handler === node.name && r.file === node.filePath,
              );
              if (!alreadyFound) {
                // Infer route from name: handleUserLogin -> /user/login
                const inferredRoute = '/' + node.name
                  .replace(/^(handle|on|process|dispatch|route|serve)/i, '')
                  .replace(/([A-Z])/g, '/$1')
                  .toLowerCase()
                  .replace(/\/\//g, '/')
                  .replace(/^\/|\/$/g, '');

                routes.push({
                  route: inferredRoute || `/${node.name}`,
                  method: null,
                  handler: node.name,
                  handler_qualified_name: node.qualifiedName,
                  file: node.filePath,
                  line: node.startLine,
                  repo: node.repoId,
                  layer: repoRecord.layer,
                  framework: 'inferred',
                });
              }
            }
          }
        }

        // Apply pattern filter
        let filtered = routes;
        if (pattern && pattern !== '*') {
          const picomatch = (await import('picomatch')).default;
          const isMatch = picomatch(pattern);
          filtered = routes.filter((r) => isMatch(r.route));
        }

        // Deduplicate
        const seen = new Set<string>();
        filtered = filtered.filter((r) => {
          const key = `${r.route}:${r.handler}:${r.file}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

        if (filtered.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: `No routes found${repo ? ` in repo "${repo}"` : ''}${pattern !== '*' ? ` matching "${pattern}"` : ''}.`,
            }],
          };
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              total_routes: filtered.length,
              routes: filtered,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Error mapping routes: ${message}` }],
          isError: true,
        };
      }
    },
  );
}
