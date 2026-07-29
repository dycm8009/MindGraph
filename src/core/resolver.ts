import * as path from 'path';
import type { ParsedSymbol, ParsedEdge, UnresolvedReference, ParseResult } from './parser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ResolveOptions {
  /** Absolute root path of the repository being resolved. */
  rootPath: string;
  /** All files discovered by the scanner (absolute paths). */
  allFiles: string[];
  /** Additional include search paths (relative to rootPath). */
  includePaths?: string[];
}

export interface ResolvedEdge extends ParsedEdge {
  provenance: 'static' | 'inferred';
  confidence: 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS';
}

export interface ResolveResult {
  /** Edges that were successfully resolved to concrete node IDs. */
  resolvedEdges: ResolvedEdge[];
  /** References that could not be resolved within this repo. */
  stillUnresolved: UnresolvedReference[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Normalise a path for comparison (lowercase on case-insensitive FS). */
function normalizePath(p: string): string {
  return path.normalize(p);
}

/** Check whether a file path looks like a header file. */
function isHeaderFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ['.h', '.hpp', '.hxx', '.hh', '.inl'].includes(ext);
}

/** Get the basename without extension. */
function baseNameNoExt(filePath: string): string {
  return path.basename(filePath, path.extname(filePath));
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

/**
 * Resolve unresolved references within a single repository.
 *
 * Resolution strategies (in priority order):
 *  1. **Include resolution** – match `#include "path"` / `#include <path>`
 *     to actual files on disk using include search paths.
 *  2. **Call resolution** – match function-call references to known
 *     function/method symbols by name or qualified name.
 *  3. **Type resolution** – match type references to class/struct/enum/
 *     typedef symbols by name or qualified name.
 */
export function resolveReferences(
  parseResult: ParseResult,
  options: ResolveOptions,
): ResolveResult {
  const { rootPath, allFiles, includePaths = [] } = options;
  const { symbols, edges, unresolvedRefs } = parseResult;

  const resolvedEdges: ResolvedEdge[] = [];
  const stillUnresolved: UnresolvedReference[] = [];

  // -----------------------------------------------------------------------
  // Build lookup indexes
  // -----------------------------------------------------------------------

  // Symbol lookups by name and qualified name
  const symbolsByName = new Map<string, ParsedSymbol[]>();
  const symbolsByQualifiedName = new Map<string, ParsedSymbol[]>();

  for (const sym of symbols) {
    const byName = symbolsByName.get(sym.name) ?? [];
    byName.push(sym);
    symbolsByName.set(sym.name, byName);

    const byQName = symbolsByQualifiedName.get(sym.qualifiedName) ?? [];
    byQName.push(sym);
    symbolsByQualifiedName.set(sym.qualifiedName, byQName);
  }

  // File lookups for include resolution
  const filesByRelativePath = new Map<string, string>();
  const filesByBasename = new Map<string, string[]>();

  for (const absPath of allFiles) {
    const relPath = normalizePath(path.relative(rootPath, absPath));
    filesByRelativePath.set(relPath, absPath);

    const base = path.basename(absPath);
    const byBase = filesByBasename.get(base) ?? [];
    byBase.push(absPath);
    filesByBasename.set(base, byBase);
  }

  // Build a set of existing node IDs for validation
  const nodeIds = new Set(symbols.map((s) => s.id));
  // Also allow file: pseudo-nodes
  for (const f of allFiles) {
    nodeIds.add(`file:${f}`);
  }

  // -----------------------------------------------------------------------
  // 1. Resolve #include references
  // -----------------------------------------------------------------------

  const searchDirs = [
    '', // relative to root
    ...includePaths,
    'include',
    'src',
    'lib',
  ];

  for (const ref of unresolvedRefs) {
    if (ref.referenceKind !== 'include') {
      continue; // Handle non-include refs later
    }

    const includePath = ref.referenceName;
    let resolvedFile: string | undefined;

    // Strategy A: direct relative path match
    const directRel = normalizePath(includePath);
    if (filesByRelativePath.has(directRel)) {
      resolvedFile = filesByRelativePath.get(directRel);
    }

    // Strategy B: search through include directories
    if (!resolvedFile) {
      for (const dir of searchDirs) {
        const candidate = normalizePath(dir ? path.join(dir, includePath) : includePath);
        if (filesByRelativePath.has(candidate)) {
          resolvedFile = filesByRelativePath.get(candidate);
          break;
        }
      }
    }

    // Strategy C: match by basename (last resort, lower confidence)
    if (!resolvedFile) {
      const base = path.basename(includePath);
      const candidates = filesByBasename.get(base) ?? [];
      if (candidates.length === 1) {
        resolvedFile = candidates[0];
      } else if (candidates.length > 1) {
        // Prefer header files for includes
        const headers = candidates.filter(isHeaderFile);
        if (headers.length === 1) {
          resolvedFile = headers[0];
        }
      }
    }

    if (resolvedFile) {
      // Find the corresponding edge in the original edges list and upgrade it
      const existingEdge = edges.find(
        (e) =>
          e.kind === 'includes' &&
          e.sourceId === ref.fromNodeId &&
          e.targetId === `include:${includePath}`,
      );

      const confidence = resolvedFile && filesByRelativePath.has(normalizePath(includePath))
        ? 'EXTRACTED'
        : 'INFERRED';

      resolvedEdges.push({
        sourceId: ref.fromNodeId,
        targetId: `file:${resolvedFile}`,
        kind: 'includes',
        filePath: existingEdge?.filePath ?? rootPath,
        line: existingEdge?.line ?? 0,
        col: existingEdge?.col ?? 0,
        provenance: confidence === 'EXTRACTED' ? 'static' : 'inferred',
        confidence,
      });
    } else {
      // Could be a system include or cross-repo include — leave unresolved
      stillUnresolved.push(ref);
    }
  }

  // -----------------------------------------------------------------------
  // 2. Resolve call references
  // -----------------------------------------------------------------------

  for (const ref of unresolvedRefs) {
    if (ref.referenceKind !== 'call') {
      continue;
    }

    const callName = ref.referenceName;
    const baseName = callName.split('::').pop()!.split('.').pop()!;

    // Try qualified name first
    let candidates = symbolsByQualifiedName.get(callName) ?? [];

    // Fall back to base name
    if (candidates.length === 0) {
      candidates = (symbolsByName.get(baseName) ?? []).filter(
        (s) => s.kind === 'function' || s.kind === 'method',
      );
    }

    if (candidates.length === 1) {
      const target = candidates[0];
      resolvedEdges.push({
        sourceId: ref.fromNodeId,
        targetId: target.id,
        kind: 'calls',
        filePath: target.filePath,
        line: target.startLine,
        col: target.startCol,
        provenance: 'inferred',
        confidence: 'INFERRED',
      });
    } else if (candidates.length > 1) {
      // Ambiguous — record with AMBIGUOUS confidence, pick the first
      const target = candidates[0];
      resolvedEdges.push({
        sourceId: ref.fromNodeId,
        targetId: target.id,
        kind: 'calls',
        filePath: target.filePath,
        line: target.startLine,
        col: target.startCol,
        provenance: 'inferred',
        confidence: 'AMBIGUOUS',
      });
    } else {
      stillUnresolved.push(ref);
    }
  }

  // -----------------------------------------------------------------------
  // 3. Resolve type references
  // -----------------------------------------------------------------------

  for (const ref of unresolvedRefs) {
    if (ref.referenceKind !== 'type_ref') {
      continue;
    }

    const typeName = ref.referenceName;
    const baseName = typeName.split('::').pop()!;

    // Try qualified name first
    let candidates = (symbolsByQualifiedName.get(typeName) ?? []).filter((s) =>
      ['class', 'struct', 'enum', 'typedef', 'interface', 'type'].includes(s.kind),
    );

    // Fall back to base name
    if (candidates.length === 0) {
      candidates = (symbolsByName.get(baseName) ?? []).filter((s) =>
        ['class', 'struct', 'enum', 'typedef', 'interface', 'type'].includes(s.kind),
      );
    }

    if (candidates.length === 1) {
      const target = candidates[0];
      // Determine edge kind from context
      const edgeKind = ref.context.startsWith('inheritance') ? 'extends' : 'uses';
      resolvedEdges.push({
        sourceId: ref.fromNodeId,
        targetId: target.id,
        kind: edgeKind,
        filePath: target.filePath,
        line: target.startLine,
        col: target.startCol,
        provenance: 'inferred',
        confidence: 'INFERRED',
      });
    } else if (candidates.length > 1) {
      const target = candidates[0];
      const edgeKind = ref.context.startsWith('inheritance') ? 'extends' : 'uses';
      resolvedEdges.push({
        sourceId: ref.fromNodeId,
        targetId: target.id,
        kind: edgeKind,
        filePath: target.filePath,
        line: target.startLine,
        col: target.startCol,
        provenance: 'inferred',
        confidence: 'AMBIGUOUS',
      });
    } else {
      stillUnresolved.push(ref);
    }
  }

  // -----------------------------------------------------------------------
  // 4. Carry over already-resolved edges from the parse result
  // -----------------------------------------------------------------------

  for (const edge of edges) {
    // Skip include edges that we already re-resolved above
    if (edge.kind === 'includes' && edge.targetId.startsWith('include:')) {
      continue;
    }
    // Skip placeholder edges that reference pseudo-nodes
    if (edge.targetId.startsWith('type:') || edge.targetId.startsWith('import:')) {
      continue;
    }

    resolvedEdges.push({
      ...edge,
      provenance: 'static',
      confidence: 'EXTRACTED',
    });
  }

  return { resolvedEdges, stillUnresolved };
}
