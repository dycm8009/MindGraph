import * as path from 'path';
import type { ParsedSymbol, ParsedEdge, UnresolvedReference, ParseResult } from './parser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single repository entry within a group configuration. */
export interface RepoConfig {
  id: string;
  path: string;
  layer?: string;
  subLayers?: string[];
  includePaths?: string[];
}

/** A cross-repo include mapping from the group config. */
export interface CrossRepoIncludeMapping {
  from: string; // repo id
  to: string; // repo id
  mapping: Record<string, string>; // prefix → target directory
}

/** The full group configuration (mirrors group_config.json). */
export interface GroupConfig {
  name: string;
  repos: RepoConfig[];
  crossRepoIncludes?: CrossRepoIncludeMapping[];
}

/** Per-repo parse result bundled with its repo config. */
export interface RepoParseResult {
  repoId: string;
  repoConfig: RepoConfig;
  parseResult: ParseResult;
}

export interface CrossRepoEdge extends ParsedEdge {
  provenance: 'cross-repo';
  confidence: 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS';
  fromRepo: string;
  toRepo: string;
}

export interface CrossRepoResolveResult {
  edges: CrossRepoEdge[];
  /** Cycles detected in the repo-level dependency graph. */
  cycles: string[][];
  /** References that remain unresolved after cross-repo resolution. */
  stillUnresolved: UnresolvedReference[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalizePath(p: string): string {
  return path.normalize(p);
}

// ---------------------------------------------------------------------------
// Cross-repo resolution
// ---------------------------------------------------------------------------

/**
 * Resolve references that span multiple repositories in a group.
 *
 * Algorithm (per SPEC §2.3):
 *  1. Build per-repo symbol tables (already done — passed in).
 *  2. Collect all unresolved references from every repo.
 *  3. For each unresolved ref, consult `cross_repo_includes` mappings to
 *     locate the target repo.
 *  4. Match by qualified name, header path, or namespace.
 *  5. Create cross-repo edge with provenance "cross-repo" and appropriate
 *     confidence.
 *  6. Detect cycles via DFS on the repo-level dependency graph.
 */
export function resolveCrossRepo(
  repoResults: RepoParseResult[],
  groupConfig: GroupConfig,
): CrossRepoResolveResult {
  const edges: CrossRepoEdge[] = [];
  const stillUnresolved: UnresolvedReference[] = [];

  // -----------------------------------------------------------------------
  // Build indexes across all repos
  // -----------------------------------------------------------------------

  // Symbol indexes per repo
  const symbolsByRepo = new Map<string, ParsedSymbol[]>();
  const symbolsByNameGlobal = new Map<string, { symbol: ParsedSymbol; repoId: string }[]>();
  const symbolsByQNameGlobal = new Map<string, { symbol: ParsedSymbol; repoId: string }[]>();
  const filesByRepo = new Map<string, Set<string>>(); // repoId → set of relative file paths
  const repoById = new Map<string, RepoConfig>();

  for (const rr of repoResults) {
    const { repoId, repoConfig, parseResult } = rr;
    repoById.set(repoId, repoConfig);
    symbolsByRepo.set(repoId, parseResult.symbols);

    const fileSet = new Set<string>();
    for (const sym of parseResult.symbols) {
      const relPath = normalizePath(path.relative(repoConfig.path, sym.filePath));
      fileSet.add(relPath);

      // Global name index
      const byName = symbolsByNameGlobal.get(sym.name) ?? [];
      byName.push({ symbol: sym, repoId });
      symbolsByNameGlobal.set(sym.name, byName);

      // Global qualified-name index
      const byQName = symbolsByQNameGlobal.get(sym.qualifiedName) ?? [];
      byQName.push({ symbol: sym, repoId });
      symbolsByQNameGlobal.set(sym.qualifiedName, byQName);
    }
    filesByRepo.set(repoId, fileSet);
  }

  // Build the cross-repo include mapping lookup
  const includeMappings = groupConfig.crossRepoIncludes ?? [];

  // Repo-level dependency graph for cycle detection
  const repoDeps = new Map<string, Set<string>>();
  for (const rr of repoResults) {
    repoDeps.set(rr.repoId, new Set());
  }

  // -----------------------------------------------------------------------
  // Resolve each repo's unresolved references
  // -----------------------------------------------------------------------

  for (const rr of repoResults) {
    const { repoId, repoConfig, parseResult } = rr;

    for (const ref of parseResult.unresolvedRefs) {
      let resolved = false;

      // ----- Strategy 1: Use explicit cross_repo_includes mappings -----
      if (ref.referenceKind === 'include') {
        for (const mapping of includeMappings) {
          if (mapping.from !== repoId) continue;

          for (const [prefix, targetDir] of Object.entries(mapping.mapping)) {
            if (ref.referenceName.startsWith(prefix)) {
              // The include path matches a known cross-repo prefix
              const targetRepoId = mapping.to;
              const targetRepo = repoById.get(targetRepoId);
              if (!targetRepo) continue;

              // Try to find the target file in the target repo
              const relativeInclude = ref.referenceName.slice(prefix.length);
              const targetFiles = filesByRepo.get(targetRepoId);

              if (targetFiles) {
                // Check if the file exists in the target repo
                const normalizedInclude = normalizePath(relativeInclude);
                if (targetFiles.has(normalizedInclude)) {
                  edges.push({
                    sourceId: ref.fromNodeId,
                    targetId: `file:${path.join(targetRepo.path, normalizedInclude)}`,
                    kind: 'includes',
                    filePath: ref.context,
                    line: 0,
                    col: 0,
                    provenance: 'cross-repo',
                    confidence: 'EXTRACTED',
                    fromRepo: repoId,
                    toRepo: targetRepoId,
                  });

                  // Record repo dependency
                  repoDeps.get(repoId)?.add(targetRepoId);
                  resolved = true;
                  break;
                }
              }

              // Even if we can't find the exact file, we know the repo
              // relationship exists — create an inferred edge
              if (!resolved) {
                edges.push({
                  sourceId: ref.fromNodeId,
                  targetId: `repo:${targetRepoId}`,
                  kind: 'includes',
                  filePath: ref.context,
                  line: 0,
                  col: 0,
                  provenance: 'cross-repo',
                  confidence: 'INFERRED',
                  fromRepo: repoId,
                  toRepo: targetRepoId,
                });
                repoDeps.get(repoId)?.add(targetRepoId);
                resolved = true;
              }
            }
          }
          if (resolved) break;
        }
      }

      // ----- Strategy 2: Match by qualified name across repos -----
      if (!resolved && (ref.referenceKind === 'call' || ref.referenceKind === 'type_ref')) {
        const refName = ref.referenceName;
        const baseName = refName.split('::').pop()!.split('.').pop()!;

        // Try qualified name match
        let candidates = symbolsByQNameGlobal.get(refName) ?? [];
        // Filter out same-repo matches (those should have been resolved locally)
        candidates = candidates.filter((c) => c.repoId !== repoId);

        // Fall back to base name
        if (candidates.length === 0) {
          candidates = (symbolsByNameGlobal.get(baseName) ?? []).filter(
            (c) => c.repoId !== repoId,
          );
        }

        if (candidates.length === 1) {
          const { symbol: target, repoId: targetRepoId } = candidates[0];
          const edgeKind =
            ref.referenceKind === 'call'
              ? 'calls'
              : ref.context.startsWith('inheritance')
                ? 'extends'
                : 'uses';

          edges.push({
            sourceId: ref.fromNodeId,
            targetId: target.id,
            kind: edgeKind,
            filePath: target.filePath,
            line: target.startLine,
            col: target.startCol,
            provenance: 'cross-repo',
            confidence: 'INFERRED',
            fromRepo: repoId,
            toRepo: targetRepoId,
          });

          repoDeps.get(repoId)?.add(targetRepoId);
          resolved = true;
        } else if (candidates.length > 1) {
          // Ambiguous — pick the first but mark as AMBIGUOUS
          const { symbol: target, repoId: targetRepoId } = candidates[0];
          const edgeKind =
            ref.referenceKind === 'call'
              ? 'calls'
              : ref.context.startsWith('inheritance')
                ? 'extends'
                : 'uses';

          edges.push({
            sourceId: ref.fromNodeId,
            targetId: target.id,
            kind: edgeKind,
            filePath: target.filePath,
            line: target.startLine,
            col: target.startCol,
            provenance: 'cross-repo',
            confidence: 'AMBIGUOUS',
            fromRepo: repoId,
            toRepo: targetRepoId,
          });

          repoDeps.get(repoId)?.add(targetRepoId);
          resolved = true;
        }
      }

      // ----- Strategy 3: Match by header filename across repos -----
      if (!resolved && ref.referenceKind === 'include') {
        const includeBase = path.basename(ref.referenceName);

        for (const otherRepo of repoResults) {
          if (otherRepo.repoId === repoId) continue;

          const otherFiles = filesByRepo.get(otherRepo.repoId);
          if (!otherFiles) continue;

          // Check if any file in the other repo matches the include basename
          for (const relFile of otherFiles) {
            if (path.basename(relFile) === includeBase) {
              edges.push({
                sourceId: ref.fromNodeId,
                targetId: `file:${path.join(otherRepo.repoConfig.path, relFile)}`,
                kind: 'includes',
                filePath: ref.context,
                line: 0,
                col: 0,
                provenance: 'cross-repo',
                confidence: 'INFERRED',
                fromRepo: repoId,
                toRepo: otherRepo.repoId,
              });

              repoDeps.get(repoId)?.add(otherRepo.repoId);
              resolved = true;
              break;
            }
          }
          if (resolved) break;
        }
      }

      if (!resolved) {
        stillUnresolved.push(ref);
      }
    }
  }

  // -----------------------------------------------------------------------
  // Cycle detection via DFS on repo-level dependency graph
  // -----------------------------------------------------------------------

  const cycles = detectCycles(repoDeps);

  return { edges, cycles, stillUnresolved };
}

// ---------------------------------------------------------------------------
// Cycle detection
// ---------------------------------------------------------------------------

/**
 * Detect cycles in the repo-level dependency graph using DFS.
 * Returns an array of cycles, where each cycle is an array of repo IDs.
 */
function detectCycles(graph: Map<string, Set<string>>): string[][] {
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];

  function dfs(node: string): void {
    visited.add(node);
    inStack.add(node);
    stack.push(node);

    const neighbors = graph.get(node) ?? new Set();
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor)) {
        dfs(neighbor);
      } else if (inStack.has(neighbor)) {
        // Found a cycle — extract it from the stack
        const cycleStart = stack.indexOf(neighbor);
        if (cycleStart >= 0) {
          const cycle = stack.slice(cycleStart);
          cycles.push([...cycle, neighbor]); // close the cycle
        }
      }
    }

    stack.pop();
    inStack.delete(node);
  }

  for (const node of graph.keys()) {
    if (!visited.has(node)) {
      dfs(node);
    }
  }

  return cycles;
}
